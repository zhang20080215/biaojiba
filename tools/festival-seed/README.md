# 历届柏林金熊奖 / 历届威尼斯金狮奖 灌库说明（goldenBear / goldenLion）

走电影通用流水线（`enrichThemeMovies` → `generic_theme_movies` → `getThemeMovies`），卡片和页面配置走云端 `theme_registry`，**不用发版**。

数据源：维基百科「金熊奖」「金狮奖」，用英文词条交叉核对。

| 主题 | 范围 | 部数 | 未颁奖 / 不收录 |
|---|---|---|---|
| `goldenBear` | 1951–2026 | 88 | 1970 未颁奖 |
| `goldenLion` | 1949–2026 | 70 | 1953、1956、1969–1979 未颁奖；1946–48 的前身奖不收 |

字段：`rank` 新到旧连续编号，`edition` 届数，`year` **获奖年**（页面显示「第N届 · YYYY年」），`title` 名单片名（灌库时被豆瓣片名覆盖，原值留在 `sourceTitle`），`originalTitle` 原名，`doubanId`。

- 金熊届数 = 年份 − 1950。金狮 1949–1972 = 年份 − 1939，1980 起 = 年份 − 1943（词条 1949=10、1968=29、1980=37、2026=83）。
- 同年多片各占一个 `rank`、共用届数：金熊 1951（5 部）、1978（3 部），1963/1980/1983/1985/1990/1993/2002 各 2 部；金狮 1959/1962/1980/1993/1994 各 2 部。
- 名单刻意不带 `director`/`country`，由豆瓣详情补齐。这样导演用大陆译名，也不会把维基的「中华民国」写进页面。两份原始记录在 `*.source.json`。
- 《刑事法庭》同时得了 1950 金狮和 1951 金熊，两个名单各有一条，属正常。

## 灌库

1. **确认名单里每条都有 `doubanId`**（目前 158 条齐全）：`collect-wiki.js` 会列出缺的条目。缺 id 的条目走云函数搜索，搜不到时可能兜底成同名片（《亲密关系》搜到的是 1996 年的 The Evening Star），且不报错。在 `manual-ids.json` 里补上后重跑：

   ```bash
   node tools/festival-seed/collect-wiki.js
   ```

2. 灌库：`enrichThemeMovies` 云端测试，粘 `goldenLion.params.json` / `goldenBear.params.json` 整份（`autoContinue:true` 会自动接力）。
3. 云数据库 `theme_registry` 导入 `*.registry.import.json`（单行 JSON），确认字段完整。`publishedAt` 决定「最新上线」的排序，现为实际上线日 2026-11-07。
4. 验收：`getThemeMovies` 跑 `{"theme":"goldenLion","audit":true,"summaryOnly":true}`，金狮 `total` 应为 70、金熊 86（缺两部，见下）。个别老片在豆瓣没有评分属正常（如 1978《电梯》、1955《鼠》）。缺封面就跑 `{"theme":"goldenLion","backfillCovers":true,"autoContinue":true,"startFrom":0}`。
5. 错配审计：把 `getThemeMovies` 的返回存成文件，`node tools/audit-theme-match.js goldenLion <dump.json>`。

## 豆瓣 ID 是怎么来的

`resolve-douban.js` 本地解析，人工裁定写 `manual-ids.json`（键为「年份|原名」），复核表见 `review.md`。

- 本机搜索接口跑几十条就 403，本机详情接口跑约 90 条就 400，所以加了 `--via-cloud`：搜索走线上只读的 `searchMovieByTitle`。这条路没有导演和别名，只比片名、原名、年份。
- 2026-11-05 用 Wikidata 的 P4529（豆瓣电影 ID）独立核对，能比对的 136 条有 135 条一致。唯一不一致的是《离去的女人》：Wikidata 把它标成了《来自远方》的条目，这里的 26844993（拉夫·迪亚兹，226 分钟）是对的。
- 《失翼灵雀》（1969 拍成，1990 公映获奖）和《主题》（1979 拍成，1987 获奖）都是禁映片，年份差超过自动判定的上限，人工通过。
- 中文词条 1983《富贵之家》的原文片名误写成 Wetherby（那是 1985《不速之客》），以英文词条的 Ascendancy 为准。

## 需要留意的两条

1997《性书大亨》（1298989）、2001《亲密》（1299348）：豆瓣对未登录用户隐藏这两部的正片条目，搜索接口和 Wikidata 都查不到，id 是用登录账号查到后写进 `manual-ids.json` 的。2026-11-07 灌库时这两条确实报「详情请求失败」，重试无效，匿名详情接口拿不到；要收录就得登录豆瓣取封面和评分，手工补文档。金熊暂以 86 部上线（第 27、31 位空缺），其余 156 条不受影响。

## 手工改过的片名

2021《倒霉性爱，发狂黄片》线上显示为《倒霉性爱》（`goldenBear_6`），原名存在 `sourceTitle`。名单文件不用改：重灌同一份名单时，`sourceTitle` 等于名单片名就不会覆盖。但 `forceRefresh` 和 `checkDoubanTitles` 的 apply 模式会写回豆瓣片名，跑过后要再改一次。

## 每年更新

金熊 2 月、金狮 9 月揭晓。跑 `collect-wiki.js --refresh` + `resolve-douban.js`，再把新的 params 整份灌一次：`rank` 整体后移时，云函数按原名+年份认身份，老条目的 `_id` 和用户标记不变。
