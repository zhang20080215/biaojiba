# Letterboxd Top 500 灌库说明（letterboxd500）

走通用主题流水线（`enrichThemeMovies` → 共享集合 `generic_theme_movies` → `getThemeMovies` 读取）。
数据源：https://letterboxd.com/official/list/letterboxds-top-500-films/ （通过 `tools/letterboxd500-seed/collect-letterboxd500.cjs` 分页抓取 `embed.letterboxd.com`，共 5 页，每页 100 部，按 Letterboxd 会员平均评分排序）。**共 500 部，第 1 名在前**，最近抓取时间 **2026-12-26**（相对 2026-07 快照：新进榜 24 部、离榜 24 部、排名变化 459 部，详见 `letterboxd500.diff.json`）。

`letterboxd500.json` 每条含：`rank`（1-500 连续编号）、`year`、`title` / `originalTitle`（英文原名，灌库时豆瓣按「英文名+年份」匹配并订正为简体中文名；已自动继承历史手工校对的 `doubanId`）。

## 增量更新步骤

1. **增量灌库（保留老电影 `_id` 不错位用户标记）**：
   - `enrichThemeMovies` 云端测试，粘贴 `letterboxd500.params.json` 整份（`idStrategy: "rank"`、`forceRefresh: false`、`autoContinue: true`）。
   - 476 部在榜老片只更新 `rank`，不重查豆瓣、不重下封面；仅 24 部新进榜电影会查豆瓣并上传封面。
2. **清理 24 部离榜旧文档**（`enrichThemeMovies` 不会自动删除离榜记录，**仅删 `generic_theme_movies` 里的榜单文档，不要删用户 `Marks`**）：
   - 按 `letterboxd500.diff.json` 中的 `removed` 列表清理对应离榜记录，随后用 `checkThemeRankGaps` 确认 `theme: "letterboxd500"` 无缺失/重复 `rank`，再用 `getThemeMovies` 测 `{ "theme": "letterboxd500" }` 确认 `movies.length === 500`。
3. **补同步新封面到 COS**（若已启用 `cosCoverBase`）：
   - 运行一次 `syncCoversToCos` 增量补齐 24 张新封面即可（未同步前新版客户端也会自动回退 `cloud://`，不会裂图）。

## 核对提醒

- 2026 新进榜冷门/新片（如 `La Bola Negra`、`Club Kid`、`Baththa`、`Iron Boy`、`Dorothy`、`The Odyssey`、`Dune: Part Three`）灌库后建议检查 `enrichThemeMovies` 日志中的 `matchWarnings` / `unmatchedMovies`，必要时手动补 `doubanId` 单条修正。
