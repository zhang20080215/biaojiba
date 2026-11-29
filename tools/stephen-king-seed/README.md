# 斯蒂芬·金作品集（stephenKing）

收录已核实出版的 **63 部简体中文版作品**，按原著首版年份升序排列。范围包含长篇、中短篇集、写作回忆录、合著及理查德·巴克曼笔名作品；这是已核实书目，不宣称穷尽所有简体出版物。

## 数据与接入

- `stephenKing.params.json`：通用书籍采集参数，每项固定豆瓣 ID，留存出版社、ISBN、中文出版时间和来源链接。
- `stephenKing.registry.json`：动态主题注册配置，复用 `pages/genericBookList`、`getThemeBooks` 和 `BookMarks`，无需修改前端或新增云函数。
- `year` 为原著年份，`publicationDate` 为所选简体版本出版时间，两者不可混用。
- 同原著不同译名合并，如《回到那一天》/《11/22/63》、《它》/《死光》、《奇梦集》/《噩梦集市》。黑暗塔八卷分别计数；不再将集内中篇拆成重复条目。

## 来源与核对

原著书目和年份参考作者官网：https://stephenking.com/works/ 。中文版本依据每项 `sourceUrl` 的豆瓣详情核对书名、作者、出版社与大陆 ISBN（9787 开头）。参考丛书目录：https://book.douban.com/series/37179 、https://book.douban.com/series/31968 。不收英文版、繁体版、套装重复版本、他人研究著作或纯影视改编。

## 上线与维护

已入库 `generic_theme_books` 并开启 `theme_registry` 的 `stephenKing` 条目，63 部均有云封面。已通过线上 `getThemeBooks`、`getThemeRegistry` 回读校验，以及 `node --test tools/test-theme-cold-start.cjs`（9 项）。未进行开发者工具或真机 UI 验证。

新增作品时先核对版本和豆瓣 ID，再入库；变更排序要按已有文档 ID 更新，不可假设 `_id` 始终等于 `theme_rank`。检查重复 ID、顺序、云封面后再开放入口。
