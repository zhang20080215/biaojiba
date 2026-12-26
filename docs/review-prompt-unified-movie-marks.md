你是一名资深全栈与云原生架构师，请对本项目（微信小程序「标记吧 / XiaoBiaoji」，基于微信云开发 CloudBase）当前分支 `refactor/unified-movie-marks`（提交范围 `c2939fd..325bcc4`）的「电影统一标记表重构」做一次严格、对抗性的 Code Review。

## 一、改造背景与目标
1. **现状痛点**：
   - 云数据库总用户数约 `58,694`，但 `Marks` 表已膨胀到 **7,508,909 行（750 万行）**。
   - 原因是历史设计按「人 × 榜单条目 `_id`」存标记，同一部电影出现在多个榜单时靠 `movie_alias` + `syncMarkAcrossThemes` / `batchUpdateMarks` / `importDoubanMarks` 做 5～15 倍扩散写入。
   - 导致：① 数据库调用占总配额 55%～88%（严重超免费额度）；② 每次上新电影榜单无法自动同步历史标记；③ 需维护 `buildMovieAlias` 重建 `movie_alias`。
2. **改造方案（方案 A：`user_movie_marks`，1 人 1 文档）**：
   - 新建集合 `user_movie_marks`，文档 `_id = openid`，结构：
     ```json
     {
       "_id": "<openid>",
       "marks":  { "<doubanId>": { "s": "w"|"i", "t": 1735171200000, "imp"?: "...", "ps"?: "i", "pt"?: 0 } },
       "legacy": { "<movieId>":  { "s": "w"|"i", "t": 1735171200000 } },
       "migrated": true,
       "migratedAt": 1735171200000,
       "updatedAt": 1735171200000
     }
     ```
   - 已通过 `tools/unified-marks/backfill-douban-ids.cjs` 回填旧电影集合 `doubanId`：`oscar_movies` 98/98、`oscar_anime_movies` 25/25、`imdb_movies` 243/261、`boxoffice_movies` 70/100（`movies` 251/251 与 `generic_theme_movies` 7485/7598 原有；非电影如游戏榜 `tgaGoty`/`ignTop100`、图书 `BookMarks`、景区/博物馆/省市仍留原表）。
   - **懒迁移 + 灰度开关**：复用 `app_config (key='ad_config')` 的 `grayForceIn.unified_movie_marks`（白名单）与 `grayRollout.unified_movie_marks`（0–100，默认 0）。命中灰度后首次进电影榜自动合并旧 `Marks` 写入 `user_movie_marks(migrated: true)`，不删除旧 `Marks`。

## 二、本次改动范围（`git diff c2939fd..325bcc4`）
- **核心模块与脚本**：
  - `tools/unified-marks/unifiedMarks.js`（并同步复制到以下 8 个云函数目录）
  - `tools/unified-marks/backfill-douban-ids.cjs`
  - `tools/test-unified-movie-marks.cjs`、`tools/test-mark-sync-cloud.cjs`、`tools/test-mark-timeline.cjs`
- **8 个云函数**：
  - `cloudfunctions/getThemeMovies/index.js`（+ `package.json` 锁 `sax: 1.8.1`）
  - `cloudfunctions/getMoviesData/index.js`
  - `cloudfunctions/syncMarkAcrossThemes/index.js`（+ `package.json` 锁 `sax: 1.8.1`）
  - `cloudfunctions/batchUpdateMarks/index.js`
  - `cloudfunctions/importDoubanMarks/index.js`
  - `cloudfunctions/getThemeHub/index.js`
  - `cloudfunctions/moviePersona/index.js`
  - `cloudfunctions/customList/index.js`
- **4 个客户端文件**（未新增前端 `utils/*.js` 文件）：
  - `utils/dataLoader.js`
  - `utils/markSync.js`
  - `pages/genericList/list/createListPage.js`
  - `pages/douban/list/list.js`

## 三、请重点审查以下高风险维度
1. **用户数据完整性与零丢数**：
   - 懒迁移时（并发首次打开两个榜单、或迁移前先触发写入/取消/豆瓣导入），是否存在竞态导致 `migrated: true` 覆盖掉未合并的旧数据或丢掉刚写的新标记？
   - 无 `doubanId` 的电影（如 18 部 IMDb、30 部票房榜、以及 `chinese_movies`/`annual_movies`/`chinese_award_movies`）和 `legacy` 字段在读写/取消/批量/「我的」进度汇总中是否闭环？
   - `legacy` 字段的 key 如果包含 `.`（点号）或特殊字符，在 `update({ ['legacy.' + lmid]: ... })` 下是否会被 MongoDB/CloudBase 当作嵌套路径导致写入异常？
2. **全仓遗漏检查**：
   - 除这 8 个云函数外，全仓是否还有其他直接读/写 `Marks` 的云函数或客户端页面（如猜电影自动标记、每日电影、年度报告、排行榜统计 `statsCache.js`、留存分析等）会因切流出现数据割裂或统计失真？
3. **老版本客户端兼容性（线上 1.0.75 / 1.0.77 与新版共存期）**：
   - 老版本客户端新增标记时仍会直接 `db.collection('Marks').add()` 再 fire-and-forget 调 `syncMarkAcrossThemes`，若网络抖动或顺序错乱，会不会出现状态漂移？
   - 老版本客户端的 `batchUpdateMarks` / `getThemeMovies(marksOnly:true)` / `getMoviesData(marksOnly:true)` 在灰度开启后行为是否完全兼容？
4. **豆瓣导入 & 撤销 (`importDoubanMarks`)**：
   - 灰度开启后，如果用户尚未 `migrated: true` 就直接点豆瓣导入，或者导入后用户手动改了某部片的状态再点「撤销导入」，`importDoubanEntriesToUnified` 与 `undoDoubanImportInUnified` 是否会误删/误还原用户后来手动修改的状态？
   - 豆瓣导入的 `counters.top250` / `counters.matched` 等统计字段在前端展示是否被破坏？
5. **性能、配额与极限边界**：
   - 单用户标记数极大（如豆瓣导入 3,000～10,000 部电影）时，`user_movie_marks` 单文档体积、`marksOnly` 返回包大小（微信云函数单次返回上限 1MB/6MB）、以及 `getThemeHub/summary` 内存计算是否会触发上限或超时？
   - `getThemeHub` 首页各榜单人气统计（`statsCache.js`）目前仍查旧 `Marks`，全量切流后新用户/新榜单的人气人数是否会停止增长？
6. **Node 16 兼容与回滚安全**：
   - 8 个云函数的依赖与语法是否兼容微信云开发 Node 16/18；如果灰度期间把 `grayRollout.unified_movie_marks` 切回 `0` 回滚，期间灰度用户的新标记会怎样？

## 四、输出要求
请按 **P0（阻断上线/数据风险）**、**P1（功能缺陷/边界隐患）**、**P2（优化建议）** 分级输出问题清单，每条必须给出：
1. 精确的文件路径与行号；
2. 可复现的故障场景；
3. 最小改动、可落地的修复建议。
