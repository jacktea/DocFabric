# ADR-074 — 高频读按页批量组装、对象 I/O 移出数据库事务、GET 以单个强 ETag 重验证

- Status: **Accepted**（2026-12-12，Wave 1 `P8-E05` / `P8-T015`，依据 [全系统整改计划](../plans/system-audit-remediation-plan.md) 审计编号 `B-P0-4`、`B-P0-5`、`B-P0-6`、`B-P1-3` 立项；自审收口，非独立审查）
- Date: 2026-12-12
- Scope: OpenAPI `0.100.0`（292 操作不变，零路径、零迁移）；`backend/internal/core` 的高频读路径与对象存储调用点。不改数据库表结构，不改 Worker 队列模型，不改 `admin-web` 组件。

---

## Context

[ADR-073](ADR-073-stateless-keyset-list-pagination.md) 把列表游标换成无状态 Keyset，但留下了三类成本：

1. **按行发语句**：`getDocument` 为了给一篇文档定位，加载它所在 Space 的整棵树；`listFaqs` 是 1+5N，`listApiDefinitions`、批注提及候选、两类回收站、Snippet 引用、治理与健康、删除预检都按行或按引用逐条查询。语句数随数据量线性增长，单次请求可到上百条往返。
2. **事务内对象 I/O**：上传素材、保存画板、导入、构建制品与站点预览都把对象存储的 `Put` / `Delete` 放在打开的数据库事务里，读取与导出把 `Get` 放在事务里。对象存储慢或阻塞时，每个请求握着一条连接和一个事务等待，连接池被拖满后与对象存储无关的请求也排队。
3. **没有条件读**：36 个 `GET` 在 `200` 上返回强 `ETag`，却只有公开站点资源应答 `If-None-Match`；内容寻址字节也一律 `no-store`。

---

## Decision

### 1. 读路径：按页批量，不按行

- **`getDocument` 的树放置**只取定位所需的祖先链：一条递归 CTE 取「目标节点的祖先链、链上各节点的在先兄弟、在先隐藏文档的隐藏链后代」，仍交给 `projectVisibleSpaceTree` 单一实现求 `ancestorPath` 与 `position`。处理函数固定 5 条语句，与 Space 内文档总数无关；隐藏父文档上浮、可见兄弟稠密编号等放置语义不变，与 Space 树端点逐主体对照钉住。
- **`hasUnapprovedChanges`** 改读迁移 `0007` 的 `document_working_copies.has_unapproved_changes` 投影列，不再对每行做 `w.body IS DISTINCT FROM dr.body` 的双遍 TOAST 解压。该投影由 `0001` 的 `rotate_document_approval_context()` 在审批指针变化时连带重算，不存在陈旧窗口。
- **页内批量**：FAQ、API 定义及其修订、批注提及候选、批注收件箱、Space / FAQ / API 定义回收站都用 `ANY($1)` 按页一次取回再在 Go 内组装；单条读（`getFaq`、`getApiDefinition`）复用同一批查询，两种入口不会漂移。
- **`snippetReferences`** 收敛为一条 SQL：strict 模式 jsonpath 精确匹配 `type=snippetRef` 与 `attrs.snippetId`，权限可读谓词下推到同一条语句。strict 模式与 Go 的 `snippetOccurrences` 逐条一致（lax 模式会重复上报嵌套节点）。
- **引用关系批查**：治理、健康与三类删除预检按目标集合一次取回引用者，去掉循环单查与重复解析。
- **发布历史与激活候选**不再逐构建下载并解压归档来得出 `artifactStatus`，改由构建与制品的已提交元数据得出；激活路径保留全量归档校验，但读取移到事务外（见第 2 节）。列表接口剥离 `manifest` 与 `effective_theme` 大列。
- **`createPublication`** 按批次 `ANY($1)` 预取修订、素材、绘图与摘录；Space 树兄弟重排改为单条 `UNNEST` 批量更新。
- **只读 Markdown 导出与导入 `Stats`** 走 metadata-only 解析器：按已提交元数据命名图片、附件与绘图，不下载对象字节；Markdown 导出自带 Mermaid 源码，不再读取渲染缓存里的 PNG。

### 2. 对象读：提交之后

命中对象存储的读通过 `deferredRead` 把读取推迟到事务提交、连接归还之后：处理函数在事务内完成鉴权并读出对象键与已提交摘要，框架在提交后调用读取函数，存储失败或字节与摘要不符时返回 `503 STORAGE_UNAVAILABLE`。鉴权与存在性答案不受存储可用性影响。

### 3. 对象写：两遍执行

`projectOperation` 对会写对象的操作运行两遍：

1. **验证事务**——处理函数完整运行一遍，`put` / `removeObject` / `verifyObject` 只记录决定，随即回滚；不执行清理、提交后通知与中止钩子。
2. **事务外 I/O**——`writeObjects` 依次完成校验读、`Put`、`Delete`，全程不持有连接。
3. **权威事务**——处理函数在既有锁协议（`P8-T010`）下再运行一遍并提交。它只能采纳第 2 步已写入的对象，键不一致即 `errStagedObjectsChanged`：本次操作作废、未采纳对象被删除并从头重试，上限 16 次，超过返回 `409 RESOURCE_CONFLICT`。

两条不变量：

- **对象先于元数据**（沿用 ADR-017 的失败语义）：元数据只在字节已在存储中之后提交。必需对象写失败返回 `503 STORAGE_UNAVAILABLE` 且不留元数据；权威事务失败时删除未被采纳的对象，已提交元数据引用的键被保留（并发请求可能存入了同一个键）。
- **两遍是同一个决定**：实体 ID 由 `plannedID` 在验证遍预生成、两遍复用，对象键因此一致；上传体与导入图片只读取一次，两遍看到同一份字节。

`putBestEffort` 服务于「缺失应降级为告警」的对象（导入图片）：写失败不中止操作，权威遍收到 `errObjectNotStored`，导入结果带 `image_unavailable`，不重试、不留 Asset 行。

会话没有 `objects` 状态的调用方（运行自己事务的管理侧 MCP 工具、Worker）保持原的事务内写入。

**未采用：暂存键加重命名、或 outbox 异步补写。** 前者依赖对象存储的原子重命名或等价的拷贝成本；后者需要新表，并把「对象先于元数据」改成最终一致，超出本任务「零迁移」的边界。两遍执行零 Schema 变更，代价是处理函数多运行一遍短事务（见 Consequences）。

### 4. 条件 GET：只认单个强 ETag 的精确匹配

`If-None-Match` 的整个值等于该响应的强 `ETag` 时应答 `304`；标签列表、弱标签 `W/"…"`、通配符 `*`、其他标签、空值或不带该头，一律返回完整的 `200`。不做前缀或成员解析：管理端只需要「我手上这份是否仍然有效」，精确匹配的实现面最小，也不会因解析差异把「曾经匹配」误判成「仍然匹配」。

`304` 只带 `ETag` 与 `Cache-Control`，没有 `Content-Type` 和消息体。

**鉴权先于 `304`。** JSON 读的判定发生在处理函数之后：处理函数已执行完与 `200` 相同的鉴权、归档与读取，`304` 只是把「再次发送表示」省掉。匿名仍是 `401`，无权或不存在的资源仍是掩码 `404`，撤销授权后持有旧标签仍是 `404`。持有标签不能让调用方探知无权资源是否存在或是否变化。

操作清单属于契约：`backend/internal/core/testdata/conditional_get.json` 持有 35 个 JSON 读与 6 个字节读，契约测试与 Go 测试双向钉住 OpenAPI 文档与服务端的 `conditionalGET` 集合。

### 5. ETag 口径与缓存头

- JSON 读沿用各自的强 `ETag`（表示 + principal + 权限代数）。
- 内容寻址字节——素材版本内容、画板修订 SVG、构建制品内容、站点预览资产内容——的标签是 `"<sha256>"`，取自已提交的行；匹配时不读对象存储。
- 画板修订 Schema 的表示含可变的当前标题，素材预览的表示含可变的预览状态：二者的标签分别覆盖标题与预览状态（`sha256(schemaSha256 + "\x00" + title)`、`sha256(json(image) + "\x00" + receipt)`），只重验证、不缓存。
- 缓存头只对内容寻址且不含主体专属字段的字节表示输出 `private, max-age=31536000, immutable`；其余全部保持 `no-store`。共享缓存被 `private` 排除，`immutable` 仅在内容确实由摘要寻址时成立。

**未采用：遵循 RFC 9110 的完整条件请求语法与共享缓存。** 管理端表示绑定 principal 与权限代数，不能被共享缓存存储；列表、弱标签与通配符在管理端没有调用方，按完整语法实现只增加出错面。

---

## Consequences

- 高频读的语句数不再随数据量增长。实测（`TestP8T015Integration`，真实 PostgreSQL）：`getDocument` 固定 5 条（Space 内 1 → 300 篇）；`listFaqs` 9、`listSpaceTrash` 16、`listProjectFaqTrash` 15、`snippetReferences` 6、`getDocumentHealth` 12、`getProjectGovernance` 13、`createPublication` 28、删除文档 17、树重排 22，在 10 与 100 行 / 目标 / 兄弟下相同。
- 对象存储被阻塞 2 秒期间，上传、下载与导出请求持有的连接数为 0、`pg_stat_activity` 中无其事务，同一单连接池上的并发读在 1.5 秒内得到 `200`（同上套件）。管理侧 MCP 的 `get_document` / `get_faq` 执行期间对象存储读取次数为 0。
- 写操作的处理函数运行两遍，鉴权与校验语句因此翻倍；两遍都是短事务且不含对象 I/O，其成本远低于原先在事务内等待对象存储。验证遍的告警日志可能与权威遍重复。
- 只读 Markdown 导出不再校验对象字节：对象丢失或损坏时，导出仍按已提交元数据命名引用，而旧行为会下载、校验并降级为「不可用」。ZIP 与 DOCX 导出仍下载字节并校验。
- 已删除的旧对象不恢复：`removeObject` 在权威事务打开前执行，权威事务失败时对象已删而行仍在，与原事务内删除失败时的结果相同。
- 并发写入同一个内容寻址键时，未被采纳的对象按「已提交元数据是否引用该键」决定去留；两个请求都在对方提交前清理的窄窗口仍可能删掉对方刚采纳的对象，属已知残留风险。
- `resolvePinnedFunnel` 与 `loadNavigationSubtree` 仍按来源或导航条目数发语句；管理侧 MCP 写工具的上传与 Worker 进程内的对象 I/O 仍在事务内。均未在本任务处理。

---

## Follow-ups

- `P8-T016` / `P8-T017`：`admin-web` 接入条件读（携带 `If-None-Match`、处理 `304`）与服务端分页筛选。
- `P8-T022` / `P8-T023`（Wave 4）：Worker 进程内的对象 I/O 与队列模型；管理侧 MCP 写工具上传移出事务可随同处理。
- 导航解析按条目数发语句的消除，以及并发同键清理窗口的收窄，尚未立项。
- **2026-12-20 阶段 0 收口更新**：`resolvePinnedFunnel`、`loadNavigationSubtrees` 与导航预览的 `spaces.lifecycle` / 文档集合均已改为批量查询；经核实，`mcp_admin.go` 已接入 `errObjectsStaged` 两遍事务，`worker/{publication_builds,asset_previews,transfer_jobs,transfer_import_jobs}.go` 对象 I/O 均在 DB 事务外执行。并发同键清理窗口保持现状观察。
