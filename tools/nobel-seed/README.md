# 诺贝尔文学奖书单（nobel）

收录 1901—2026 年历届诺贝尔文学奖得主代表作共 **121 部**（每人 1 部最广为人知且在豆瓣具完整封面与评分条目的中文/原版代表作），按获奖年份从新到旧排列（`rank 1` 为 2026 年得主安妮·卡森，配合 `orderDirection: 'asc'` 与 `showYear: true`）。

## 范围与口径

- 覆盖 1901—2026 年全部 119 届奖项（1914、1918、1935、1940—1943 年空缺；1904、1917、1966、1974 年为双人获奖）。
- 例外说明：
  - 2000 年得主因国内平台合规与豆瓣条目不可检索原因未收录。
  - 1974 年双人得主之一埃温德·约翰逊（Eyvind Johnson）在豆瓣无带评分的独立单行本条目，1974 年由同届得主哈里·马丁松（《荨麻开花》）代表。
- 走通用书单流水线（`enrichThemeBooks` → `generic_theme_books` → `getThemeBooks`），复用 `pages/genericBookList`、`BookMarks`，并通过云端 `theme_registry` 免发版注册。

## 人工核对与固定 `doubanId`

对易撞车或早期冷门译名固定了核实后的 `doubanId`：
- rank 22（2005 哈罗德·品特）：`4215064`《The Caretaker》
- rank 47（1979 奥德修斯·埃利蒂斯）：`3094711`《理所当然》
- rank 80（1947 安德烈·纪德）：`4246979`《窄门》（上海译文经典版）
- rank 91（1931 埃里克·阿克塞尔·卡尔费尔特）：`27591080`《荒原与爱情》
- rank 111（1910 保罗·海泽）：`30424117`《特雷庇姑娘》
- rank 115（1906 焦苏埃·卡尔杜奇）：`1024718`《青春诗》
- rank 119（1903 比约恩斯彻纳·比昂松）：`26630935`《挑战的手套》

## 文件说明

- `nobel.params.json`：`enrichThemeBooks` 灌库参数（`idStrategy: 'rank'`，`autoContinue: true`）。
- `nobel.registry.json`：`theme_registry` 云端注册配置（`cardId: 'nobel_books'`，`order: 145`）。
