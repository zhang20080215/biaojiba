# 电影统一标记表重构 Code Review

**建议阻断发布。** 当前版本即使把灰度设为 0%，也会让未入组用户失去跨榜同步。入组后，首次迁移可能覆盖已确认的写入，撤销导入可能删掉用户后来手动改过的标记，个人电影进度还会被全部过滤。建议在解决下列 P0 前保留原线上函数。

| 评审项 | 范围与结果 |
| --- | --- |
| 分支与版本 | `refactor/unified-movie-marks`，`c2939fd..325bcc4`，27 个变更文件。除标明基线外，行号均指 `325bcc4` |
| 覆盖范围 | 8 个云函数、4 个客户端文件、回填脚本、测试变更，以及全仓 `Marks`、`loadMarks`、单条与批量入口的调用链 |
| 证据 | 共享源文件与 8 份部署副本哈希一致。下文以 `tools/unified-marks/unifiedMarks.js` 定位共同逻辑。Node 24.16.0 执行 `node --test --test-reporter=spec tools/test-*.cjs`，420 项通过，0 项失败 |
| 验证边界 | 使用本地代码、合成数据、实际 SDK 序列化器及模拟数据库。未调用生产服务、运行回填或部署。用户量与回填覆盖率来自评审说明。旧版按说明和基线代码推演，未取得 1.0.75 / 1.0.77 安装包实测 |

## P0 · 阻断上线或存在数据风险

### P0-01　灰度为 0% 也破坏现有跨榜同步

- **定位**　`cloudfunctions/syncMarkAcrossThemes/index.js:45-49,69-98`、`cloudfunctions/batchUpdateMarks/index.js:54-59,89-131,155`、`tools/test-mark-sync-cloud.cjs:68-76`。基线同名单条入口第 51–62 行、批量入口第 46、116 行仍展开别名。
- **复现**　未入组用户的同一影片在 A、B 两榜均为已看。单条在 A 取消，只删除 A，B 仍为已看。批量改为想看也只改传入的条目。此后入组时，残留 B 还能把已取消的影片带回 A。修改后的测试将仅更新 A 设为通过条件，模拟配置实际未开启灰度。
- **最小修复**　灰度未命中时保留基线的单条、批量别名展开和返回字段。单独测试未入组电影、入组电影、真实非电影前缀三条分支。旧链路退役前继续维护别名索引。

### P0-02　两个首次请求会相互覆盖，异常也可能触发整文档重建

- **定位**　`cloudfunctions/getThemeMovies/index.js:53-71`、`cloudfunctions/getMoviesData/index.js:109-127`、`tools/unified-marks/unifiedMarks.js:54-58,125-140,245-256,379-394`。
- **复现（本地模拟）**　A、B 同时读到未迁移快照。A 迁移完成后用户新增一片，B 随后用旧快照 `set`，新增消失且 `migrated=true`。两个首写都收到 `updated=0` 时也会各自 `set`，并发写两部只剩一部。另可模拟已有文档更新抛出通用 `errCode=-1`，代码把它当成缺文档，拿本批数据覆盖全部历史。SDK 也用 -1 表示未知错误。
- **最小修复**　用共享迁移入口。先准备旧表快照，提交事务内重读用户文档，已完成则返回最新值，未完成则合并最新变更并提交。所有电影写入口遵守同一迁移状态。首建用唯一键插入，冲突后重读重试。只识别明确的缺文档结果，未知异常向上抛出，禁止用零更新数推断可安全覆盖。

### P0-03　迁移前取消会复活，批量还可能报告空操作成功

- **定位**　`cloudfunctions/syncMarkAcrossThemes/index.js:48-66`、`cloudfunctions/batchUpdateMarks/index.js:67-80`、`tools/unified-marks/unifiedMarks.js:215-239,365-396`。
- **复现**　旧表 A、B 都指向同一豆瓣 ID，用户尚未迁移。从自建影单取消 A，单条只清旧表 A，且忽略清理失败。首次进电影榜时 B 恢复已看。换成批量取消，统一文档不存在时不创建记录，旧表也未改，仍返回成功。历史重复行中若较新行为 `unwatched`，合并先跳过它，较旧的已看也会复活。
- **最小修复**　在取消前完成迁移，再原子删除规范键及关联旧键。若必须允许迁移前取消，保留带操作版本的删除记录，合并时参与新旧比较，确认迁移完成后再清理。历史同一条目先选最新行，再解释取消状态。

### P0-04　旧客户端和新版缺豆瓣 ID 的新增仍依赖异步补写

- **定位**　`pages/genericList/list/createListPage.js:744-745,769-781`、`pages/douban/list/list.js:669-670,695-705`、`utils/markSync.js:41-64,73-83`、`cloudfunctions/getMoviesData/index.js:109-116`、`cloudfunctions/syncMarkAcrossThemes/index.js:45-66`。
- **复现**　已迁移用户用旧版新增，或新版首次标记无 ID 的 IMDb 影片。旧表 `add` 成功后立即断网，页面已记录成功，异步同步失败。恢复网络后统一读忽略旧表，用户找不到标记。若新增请求迟于随后的取消到达，服务端又按接收时间写回新增。即使使用 `save`，耗时超过 1.5 秒后再调用 `sync` 也会发第二次请求。
- **最小修复**　新版所有电影新增和修改都等待 `markSync.save`，无 ID 时传 `movieId`，保存成功后不再补发。对仍能使用旧版的账户保留兼容读写或暂缓切流。兼容期对直写增量做带版本的对账，覆盖删除及乱序，不能仅按到达时间覆盖。

### P0-05　回滚或配置读取失败会让同一用户读写两套数据

- **定位**　`tools/unified-marks/unifiedMarks.js:30-32,93-118`、`cloudfunctions/getMoviesData/index.js:105-116`、`cloudfunctions/batchUpdateMarks/index.js:44-57`、`cloudfunctions/syncMarkAcrossThemes/index.js:45-69`。
- **复现**　用户已迁移，在新表取消 A、新增 B。移出白名单并降到 0%，缓存过期后旧表显示 A、缺 B。此时新增 C，再次放量时因已迁移而跳过合并，C 不可见。记录通常仍在各自表中。各函数独立缓存配置 3 分钟，配置读取失败还会回旧表约 30 秒，正常放量时也有分流窗口。白名单优先，单改百分比无法关闭白名单。
- **最小修复**　将开关限定为控制新用户进入迁移流程，已迁移账户按持久化状态固定读写源。配置不可用时先确认账户状态，无法确认时拒绝写入并允许重试。若必须回旧表，先暂停相关写入，按别名反向同步增删改并核对，保留榜外影片和撤销元数据，再切换。

### P0-06　批量写和两条读取路径没有绑定调用者身份

- **定位**　`cloudfunctions/batchUpdateMarks/index.js:30-45,75-79`、`cloudfunctions/getMoviesData/index.js:135-139,155-164,177-181`、`cloudfunctions/getThemeMovies/index.js:80-102,142-148`。可参考 `cloudfunctions/customList/index.js:678-685,707`。
- **复现（离线契约检查）**　在单元测试中令上下文身份与请求中的账号不一致。上述函数仍把请求中的账号交给数据库层，读操作还可能触发迁移。此问题在基线已有，改造后影响扩展到整个用户文档和榜外导入记录。
- **最小修复**　所有私有读写使用 `cloud.getWXContext().OPENID`，请求账号仅用于一致性检查。保留不请求标记时只返回公开条目的行为。缺身份或不一致时禁止读写私有数据，测试断言无私有数据库调用。

### P0-07　导入早于迁移会降级原记录，撤销无法恢复

- **定位**　`cloudfunctions/importDoubanMarks/index.js:257-273`、`tools/unified-marks/unifiedMarks.js:222-230,403-432,448-464`、`cloudfunctions/importDoubanMarks/logic.js:62-84`。
- **复现（本地模拟）**　旧表已看时间为 100，未迁移即导入时间为 101 的想看。导入只查新表，按新增记录批次 J。迁移按时间保留想看，撤销 J 会删除该片，旧已看不再被读取。反过来，旧想看时间晚于豆瓣已看日期，导入声称成功，迁移后又退回想看。豆瓣标记日期不能代表本次导入的提交顺序。
- **最小修复**　首个导入页先确保迁移完成，再按原有规则执行“已看不降级，想看可升级”。以事务内前值记录撤销信息，分开保存业务日期及写入版本。加入两种时间顺序的导入、迁移、撤销回归。

### P0-08　手动改标后仍保留导入批次，撤销会误删

- **定位**　`tools/unified-marks/unifiedMarks.js:353-363,417-430,438-465`、`tools/test-unified-movie-marks.cjs:34-48,125-157`。
- **复现（SDK 序列化实测）**　批次 J 新增已看，用户手动改为想看。实测 `@cloudbase/database` 1.4.1 和 1.4.3 都将普通对象更新展开成 `marks.1292052.s` 和 `marks.1292052.t`，原有 `imp=J` 仍在。将真实更新指令应用于内存文档后，撤销返回 `removed=1, kept=0`，手动想看被删。现有模拟器直接替换对象，掩盖了差异。即使修了替换语义，撤销读取后、提交前的手动修改仍可能被覆盖。
- **最小修复**　更新单片时用 `_.set(val)` 替换整个条目，清除旧 `imp/ps/pt`。本地已验证会生成整项赋值。导入和撤销在事务内复核批次及版本，冲突后重算，跳过已修改条目并准确计入保留数。

### P0-09　跨灰度的导入任务会撤错表并标记为已撤销

- **定位**　`cloudfunctions/importDoubanMarks/index.js:218-234,257-285,319-333`、`tools/unified-marks/unifiedMarks.js:225-238`。
- **复现**　在旧表完成导入，随后入组并迁移。迁移只保留状态与时间，未带旧 `importId`、原状态及原时间。撤销按当前开关查新表，零命中也把任务标为 `undone`。导入两页之间切流还可能让同一任务分散在两张表。
- **最小修复**　任务创建时记录存储版本，分页与恢复沿用它，运行中任务结束前推迟账户迁移。对可撤销历史任务迁移其归属和前值，或按任务日志在当前权威表补偿。全部分片核对成功后再结束任务。

### P0-10　个人电影进度迁移后全部消失

- **定位**　`cloudfunctions/getThemeHub/index.js:151-166`、`tools/unified-marks/unifiedMarks.js:278-284`、`cloudfunctions/getThemeHub/logic.js:12-15,18-29`、`utils/hubPage.js:1286-1288`。
- **复现（本地直接调用）**　给一部电影合成一条已看，传给 `logic.summarize` 得到 `{total:1,done:0,wish:0}`。合成行缺少 `openid`，被 `validMark` 全部拒绝，汇总还会省略全零行。仅在服务端为该行补上当前用户身份后，结果变成 `done:1`。同样影响 `legacy`。
- **最小修复**　在 `summary` 内为合成行附加上下文身份后再汇总，保留通用校验，不向客户端回传额外身份字段。加一条同时包含已看、想看、无 ID 和旅行标记的集成测试。

### P0-11　Node 16 全新安装时有 5 个云函数无法加载

- **定位**　`cloudfunctions/getMoviesData/package.json:7`、`cloudfunctions/batchUpdateMarks/package.json:7`、`cloudfunctions/importDoubanMarks/package.json:6`、`cloudfunctions/moviePersona/package.json:7`、`cloudfunctions/customList/package.json:7-8`。对照 `cloudfunctions/getThemeMovies/package.json:13-14`、`cloudfunctions/getThemeHub/package.json:6-7`、`cloudfunctions/syncMarkAcrossThemes/package.json:12-13`。
- **复现（本地实测）**　按 4 组相同依赖在独立临时目录全新安装，逐个加载 8 个入口。前五个通过 `xml2js` 解析到 `sax@2.0.0`，Node 16.20.2 在模块初始化时报 `ReferenceError: WritableStream is not defined`，尚未执行灰度判断。Node 18.20.8 全部加载成功，但该 sax 版本声明要求 Node ≥22。风险来自重新安装时的依赖解析，不能据此认定线上已部署版本故障。
- **最小修复**　在上述五个函数同样固定 `sax@1.8.1` 并检查实际依赖树。临时目录固定后两个运行时均为 8/8 加载通过。将单条写函数的 `wx-server-sdk: latest` 固定为验证过的版本，本次解析为 4.0.3。部署前加冷启动检查及云端读写冒烟。

## P1 · 功能缺陷与边界隐患

### P1-01　把单榜结果当成全用户标记缓存

- **定位**　`utils/dataLoader.js:7-34,159-181,196-208`、`cloudfunctions/getMoviesData/index.js:110-116,177-181`、`cloudfunctions/getThemeMovies/index.js:54-59,142-148`。
- **复现（本地模拟）**　用户在 IMDb 有一部仅该榜收录的已看。先加载 IMDb，再全量打开没有该片的豆瓣榜，最后返回有条目缓存的 IMDb。三次加载只发两次请求，标记数量为 1、0、0。全量请求只返回当榜合成行，客户端却以 `openid:movie` 共享 10 分钟。旅行、游戏也用此桶，能互相覆盖。旧客户端即便拿到正确的单榜 `movieId`，跨榜复用时仍有风险。
- **最小修复**　按主题和数据范围隔离缓存，仅明确声明全量的响应可跨榜复用，旅行、游戏另分桶。升级缓存版本，淘汰不含新回填 ID 的 24 小时旧条目。旧包无法配合时保留原读契约，验证连续打开不同榜单及返回路径。

### P1-02　豆瓣海报绕过统一读取

- **定位**　`pages/douban/share/share.js:70-88,190-204`、`utils/dataLoader.js:439-440`。对照 `pages/genericList/share/share.js:293-316`。
- **复现**　迁移后新增一部已看并取消一部旧已看，打开豆瓣海报。海报仍从旧表组装已看数、封面与状态，和列表相反。
- **最小修复**　改用 `DataLoader.loadMoviesData('douban', openid, true)` 同时取条目与标记，再调用现有 `processMarks`。验证列表、海报预览和导出的已看集合相同。

### P1-03　无 ID 影片、自建影单和后续补 ID 会形成两个互相冲突的键

- **定位**　`cloudfunctions/customList/index.js:208-214,258-266,678-691`、`pages/genericList/list/createListPage.js:894-908`、`cloudfunctions/batchUpdateMarks/index.js:60-71`、`tools/unified-marks/unifiedMarks.js:68-76,270-274,350-372`、`cloudfunctions/getThemeMovies/index.js:97-103,142-148`。
- **复现（本地模拟）**　自建条目 `cm_1292052` 无公共榜映射，批量只传 `movieIds`，写入 `legacy.cm_1292052`。随后单条取消传豆瓣 ID，只删 `marks.1292052`，合成时回退旧键，仍显示已看。IMDb、票房榜后补 ID 也有此问题。另一个边界是整榜无有效豆瓣 ID 时，全量读旧表、电影批量写新表、仅标记读取又走新表。
- **最小修复**　单条、批量和迁移共用解析器，识别可信的 `cm_<数字>`，批量携带并校验已知映射。补 ID 时按版本合并并原子清理旧键，取消覆盖关联旧键。按主题类型决定读源，不能用榜内是否存在一部带 ID 的电影判断。

### P1-04　映射失败被缓存并永久标为已迁移，点号键写读不对称

- **定位**　`tools/unified-marks/unifiedMarks.js:146-180,221-239,245-256,271-274,351-371`、`cloudfunctions/fetchMovies/index.js:330-335`、`cloudfunctions/customList/index.js:230-239`。
- **复现**　令 IMDb 映射翻页失败，函数捕获异常后缓存残图 10 分钟。旧记录落入 `legacy` 并完成迁移，映射恢复后不会重试，其他榜仍看不到。另以 `A.B` 为无 ID 条目，本地 SDK 将更新展开成 `legacy.A.B.s` 等路径，内存应用得到嵌套对象，按 `legacy['A.B']` 读取为空。实际生产特殊键数量未核实。
- **最小修复**　返回映射完整性，失败时不缓存残图、不提交迁移完成标志。对确无 ID 条目使用统一、可逆的安全键编码，例如带固定前缀的 UTF-8 Base64URL，覆盖点号、美元前缀等情况。迁移、更新、删除、读取与扁平输出同步切换，存量键提供兼容读取和修复任务。

### P1-05　大账户仅刷新标记就会超包，失败时页面显示空标记

- **定位**　`tools/unified-marks/unifiedMarks.js:292-329`、`cloudfunctions/getThemeMovies/index.js:54-57,73-75`、`cloudfunctions/getMoviesData/index.js:110-113,128-130`、`utils/dataLoader.js:166-192`。
- **复现（本地测量）**　用 8 位豆瓣 ID、13 位时间、已看状态生成下表数据。统一文档每条均带 32 字符批次号及 `ps/pt`，无旧键。响应是 `{success:true,movies:[],marks:toFlatMarks(...),listVersion:null}` 的 UTF-8 JSON，未计额外链路封装。按 [CloudBase 响应大小说明](https://docs.cloudbase.net/error-code/EXCEED_MAX_RESPONSE_SIZE)，小程序链路限制 1 MB，云函数为 6 MB。1 万条已超前者。请求抛错时普通榜保留初始空数组，业务失败返回的空数组还可能被缓存。
- **最小修复**　优先按当前榜 ID 集合投影或复用现有单榜合成路径，配合 P1-01 隔离缓存。确需全量则分页并按字节限流。仅成功响应可更新缓存，失败保留上次可用结果并提示重试。给文档大小和整批撤销请求设预警，实测目标环境写入再决定分片。

| 影片数 | 用户文档 JSON 字节 | 用户文档 BSON 字节 | 仅标记响应字节 |
| ---: | ---: | ---: | ---: |
| 3,000 | 324,129 | 297,118 | 393,057 |
| 8,000 | 864,129 | 792,118 | 1,048,057 |
| 10,000 | 1,080,129 | 990,118 | 1,310,057 |

文档体积使用 `bson@4.7.2.calculateObjectSize` 估算。单文档存储、单次更新、函数返回和小程序链路分别受限。本次确认了响应超限风险，未验证目标实例的存储硬上限或实机超时。

### P1-06　豆瓣导入统计丢失，重试还可能重复累计

- **定位**　`cloudfunctions/importDoubanMarks/index.js:150-158,187,237-246,257-272,289-301`、`cloudfunctions/importDoubanMarks/logic.js:55-60`、`pages/doubanImport/index.js:148-161`、`pages/doubanImport/index.wxml:79-96`。
- **复现**　一页包含一部 TOP250 已看和一部榜外片。新分支查了 facts，却设置 `matched=2, unmatched=0`，不累加 `top250`。页面显示 TOP250 为 0，榜外提示消失。前端没有直接展示 `matched`。若同页成功后响应丢失，重发相同游标还会再次累加已读和跳过数。
- **最小修复**　复用原有榜单归属统计，分开报告“写入个人库”和“命中榜单”。复核允许导入榜外片的界面说明。以任务、状态、起始游标为幂等键，原子提交分页结果与计数，重复请求直接返回已提交结果。

### P1-07　新表参与人数不进入首页人气和运营分析

- **定位**　`cloudfunctions/getThemeHub/index.js:114-115`、`cloudfunctions/getThemeHub/statsCache.js:141`、`cloudfunctions/getThemeHub/legacyStats.js:14-27`、`cloudfunctions/analyzeCoreUsage/index.js:134-135,424-425`、`cloudfunctions/analyzeMarks/index.js:13-15`、`cloudfunctions/analyzeRetention/index.js:74-77,94,152`。
- **复现**　新用户只在新表标记一部新榜影片，触发下一轮人气重算。实际计数使用注入的 `legacyStats`，旧表没有对应行，人数不增长。旧用户清空新表标记，旧参与人数仍可能保留。全量切换后仅新表产生的变化不会进入热门增量、使用量和留存分析，旧版残余写入仍可能改变数字。
- **最小修复**　先在离线统计中按账户选择权威来源，用豆瓣 ID 和旧键投影榜单成员，按榜单与用户去重。复用每日快照，重建新榜基线，切换日前后的留存标注口径变化。不要把两表人数直接相加。

### P1-08　先写后读时，自建列表和画像看不到刚保存的标记

- **定位**　`cloudfunctions/customList/index.js:682-691`、`cloudfunctions/moviePersona/index.js:221-259`、`cloudfunctions/getThemeHub/index.js:151-164`、`tools/unified-marks/unifiedMarks.js:379-384`。
- **复现**　入组后从猜电影批量标记或直接导入，用户文档为 `migrated:false`。尚未进正式榜单时，自建影单、个人汇总、画像都只读旧表。迁移后画像又只遍历 `marks`，原可由 `movie_facts.movieIds` 找回的旧键已看片被漏掉。若有 1 万个不同已看 ID，补元数据最多需约 200 轮串行查询，部分失败还会静默忽略。
- **最小修复**　让首写先完成迁移，各消费端复用权威读取入口。画像将已看旧键送回已有 `markIds` 解析路径，元数据查询限并发并记录缺失数，避免用不完整结果覆盖正常快照。

### P1-09　回填可能把同名不同片绑定为同一部

- **定位**　`tools/unified-marks/backfill-douban-ids.cjs:105-117,130-159,167-182`、`tools/unified-marks/unifiedMarks.js:222-230`。
- **复现（合成样例）**　参考库只含 1990 年某片，目标是同名 2020 年翻拍片。精确和相邻年份均不匹配，仍因片名唯一命中旧片。若同名同年有两个 ID，后读者覆盖前者。再次运行会跳过已有数字 ID，无法自纠。迁移时两部片的独立状态会合成一条。覆盖率不能证明匹配正确，未核验线上是否已有错配。
- **最小修复**　按片名和年份存候选集合，自动写入仅限唯一且无冲突的强匹配。年份冲突、相邻年份和仅片名命中输出复核清单。为已回填数据生成可追溯的旧值、候选、命中原因报告，纠错后再按旧记录重新合并受影响用户。

### P1-10　未知状态在新表变成删除

- **定位**　`cloudfunctions/syncMarkAcrossThemes/index.js:21-23,36-52`、`cloudfunctions/batchUpdateMarks/index.js:32-41,67-79`、`tools/unified-marks/unifiedMarks.js:34-39,353-373`。
- **复现**　已有已看记录时，客户端误传非空拼写错误的状态。入口未拒绝，编码器返回空字符串，执行删除并报告成功。单条请求遗漏状态也会被当作取消。
- **最小修复**　入口显式区分支持的写入状态、约定的取消值和非法值，缺字段或未知枚举返回参数错误。共享写入函数再校验一次，禁止把编码失败解释为删除。

## P2 · 优化与防回归

### P2-01　迁移与个人汇总仍有可避免的大范围读取

- **定位**　`tools/unified-marks/unifiedMarks.js:17-28,146-179`、`cloudfunctions/getMoviesData/index.js:28-41,118-121`、`cloudfunctions/getThemeMovies/index.js:13-26,62-66`、`cloudfunctions/getThemeHub/index.js:12-23,33-57,157-171`。
- **复现**　冷实例遇到第一次迁移或无法直接解析的批量操作，按评审给出的集合规模，映射至少约 13 次分页读取，旧表另做 count 和每 100 行一个并发请求。已迁移用户访问汇总仍扫描本人旧电影行以服务非电影主题。汇总按榜单成员投影，不会为每个榜单完整遍历用户新文档。实际超时取决于历史行数、缓存和云端配置。
- **最小修复**　先收集待解析的去重 ID，按来源分批查映射，旧记录用稳定游标和有限并发。汇总按非电影条目范围读取旧表。记录冷启动、查询页数、响应字节和 P95 耗时，分别验证重度用户及普通用户。

### P2-02　现有测试未覆盖真实读写契约，八份副本缺少自动校验

- **定位**　`tools/test-unified-movie-marks.cjs:34-48,59-89,125-157,175-206`、`tools/test-mark-sync-cloud.cjs:68-76`、`tools/test-mark-timeline.cjs:111-117`、`tools/unified-marks/unifiedMarks.js:475-495`。
- **复现**　现有测试在上述汇总归零、撤销误删和灰度关闭回归都存在时仍全部通过。首写实际可能先更新再创建，测试从第二批才计写次数。兼容测试对两种响应都调用新版客户端处理器，没有运行基线客户端或跨榜缓存流程。
- **最小修复**　增加 SDK 指令级模拟、并发屏障、基线客户端夹具和完整云函数入口测试。把源文件同步到 8 个部署目录后按内容校验一致性，检查依赖锁定和双运行时入口加载。

## 全仓调用链核对

| 入口 | 核对结果与验证重点 |
| --- | --- |
| 旧版单条与批量 | 已入组、已迁移且映射完整时，旧版无 `supportsUnifiedMarks` 的两条 `marksOnly` 路径能按榜合成真实 `movieId`，批量只传 `movieIds` 也能解析公共榜条目。此结论不覆盖跨榜缓存、漏发补写、无映射条目及未迁移取消，见 P0-01、03、04 和 P1-01、03 |
| 猜电影、每日选片 | `pages/guess/clue/index.js:161-166`、`pages/guess/grid/index.js:247-259`、`pages/pick/index.js:263-273` 均走批量函数。猜电影成功后还需主动清会话缓存，选片和自建片的 ID 按 P1-03 验证 |
| 豆瓣导入返回列表 | `pages/doubanImport/index.js:165-169` 仅置脏并清首页摘要，`pages/douban/list/list.js:113-115,433-439` 可能复用旧会话。导入、撤销成功和部分写入后调用 `invalidateMarksCache`，与 `utils/markTimeline.js:62-66` 一致 |
| 每日电影、年度回顾 | `cloudfunctions/syncDailyLog/index.js:487-502` 写 `DailyLogs`，`cloudfunctions/importDoubanMarks/annualReview.js:474-495` 按年度获取豆瓣记录。未发现这两条路径直接读写旧电影标记。画像另见 P1-08 |
| 暂未打包的三个旧榜 | `project.config.json:40-43` 排除旧页面。`pages/annual/list/list.js:694-715`、`pages/chinese/list/list.js:300-321`、`pages/chinese-awards/list/list.js:368-392` 仍直写旧表，`pages/annual/share/share.js:121` 和 `pages/chinese/share/share.js:121` 还读旧表。`cloudfunctions/getMoviesData/index.js:60-69` 能选这三张表，但统一映射和汇总电影集合未包含它们。重新开放前补映射、注册汇总和统一读写 |
| 非电影 | `cloudfunctions/getCities/index.js:32-40`、`cloudfunctions/getProvinces/index.js:32-40`、`cloudfunctions/getMuseums/index.js:32-40`、`cloudfunctions/getScenicSpots/index.js:32-40` 仍读旧表，符合分流目标。书籍走 `BookMarks`。游戏依赖 `cloudfunctions/getThemeMovies/index.js:11,94-102` 的主题集合及共享模块第 50–52 行的前缀判断，新增游戏主题时同步验证 |

## 建议发布顺序与验收条件

1. **先保住现有行为。** 在隔离环境恢复未入组路径和身份校验，固定依赖并同步副本。用基线客户端跑单条、批量、取消和两榜往返，0% 时与基线结果一致。
2. **验证迁移和撤销。** 在首次读取、首写、取消、分页导入和撤销之间插入并发屏障，注入更新失败、配置失败、映射缺页和重复回包。断言已确认写入不丢，删除不复活，用户手动改动优先，任务计数不重记。
3. **做跨入口对账。** 对同一测试账户比较列表、个人进度、海报、自建清单、画像和人气快照。覆盖无 ID、补 ID、点号键、旧缓存、榜外片、游戏与旅行。用 3,000、8,000、10,000 条分别测真机回包、云端写入和撤销耗时。
4. **再部署并小范围验证。** 先部署全部 8 个相互依赖的云函数，再发客户端。切流前验证白名单进入、移出、停止新增迁移和反向对账，明确何时可以安全回旧表。在此之前，降到 0% 只能作为停止放量的措施，不能承诺恢复原数据视图。
