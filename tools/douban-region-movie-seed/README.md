# 豆瓣韩国电影 TOP200 / 日本电影 TOP250

主题 `doubanMovieKorea200`、`doubanMovieJapan250`，走电影通用流水线，卡片和页面配置走云端 `theme_registry`，不用发版。2026-11-07 已上线。

来源是豆瓣选电影的 `movie/recommend` 接口，`tags=电影,<地区>`，综合排序（`sort=T`）。这是筛选结果，不是豆瓣官方榜单。

| 主题 | 接口评分范围 | 入选门槛 | 部数 | 第一地区候选 |
|---|---|---|---|---|
| 韩国 | 7~10 | 7.5 分以上 | 200 | 283 |
| 日本 | 8~10 | 8 分以上 | 250 | 467 |

## 规则

- **韩国为什么是 7.5 分、200 部：** 评分 8~10 匿名只取到 139 部，不够 250，也不够 200。放宽到 7~10 后取到接口上限 500 部，再用 7.5 分挡掉综合排序里靠前的低分片。
- **地区取第一位：** 只收 `card_subtitle` 第一地区是韩国 / 日本的片子。`tags` 按「地区里含有」匹配，不筛的话《春光乍泄》《速度与激情7》《一一》都会进榜。被排除的条目在 `*.dropped.review.json`。
- **去掉非电影：** 韩国 tag 下有综艺、演唱会（《BLACKPINK的夏日日记》等），类型含真人秀 / 演唱会 / 音乐会 / 脱口秀的条目不收。
- **动画和特别篇照收：** 日本榜有 123 部动画，也有《胜者即是正义SP》《夏目友人帐 第六季 特别篇》这类豆瓣归为电影的特别篇，与其他榜单的口径一致。
- `originalTitle` 等于 `title`，配合 `idStrategy: title-year`，重新采集时排名变化不影响 `_id` 和用户标记。

## 上线步骤

```bash
node tools/douban-region-movie-seed/collect.js
node tools/validate-seed.js doubanMovie
```

1. `enrichThemeMovies` 跑 `*.params.json` 整份。本地 `pull.cjs invoke` 会报 -601008 超时，云函数照常接力，看 `count` 判进度，不要重发。
2. `getThemeMovies` 跑 `{"theme":"doubanMovieKorea200","audit":true,"summaryOnly":true}`，核对总数，缺封面、缺评分都应为 0。
3. 看完封面再往 `theme_registry` 写入 `*.registry.import.json`。

重新采集会覆盖本地名单，已上线后要先核对名单变化。

## 需要留意的封面

韩国第 123 位《蝙蝠》的海报是裸露上身的女性，日本第 32 位《未麻的部屋》的海报有内衣和 R-15 标记。两张都没有露骨部位，2026-11-07 确认保留。
