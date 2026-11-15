# P8-EXIT — V1 发布准备复核

2026-11-15（Asia/Shanghai），Codex 受命在 `/Users/xiaogang/github/jacktea/DocFabric` 复核分支 `codex/phase-7-internal-knowledge-access` 的候选 `fdd941bb20530bad8b3d493370bacb89498baaff`。开工暂存区为空。此前的 `.gitignore` 修改及未跟踪 `.agents/`、`logs/` 保留。验证从该提交建立干净的 detached worktree，使用冻结锁文件安装和固定 Go 1.25.5、Node 24.12.0、pnpm 10.27.0。运行栈使用一次性 PostgreSQL、RustFS、Meilisearch。命令台账记录实际 cwd、退出码、日志和测试前置条件。 [命令台账](P8-EXIT-release-commands.json)

## 发布判定

**V1 未就绪。** 候选在仓库 CI 要求的根 lint 上失败。独立的根 TypeScript 检查也失败。两个干净 checkout 进一步确认，冻结安装后直接运行根构建和根测试都缺少工作区包产物。预构建包后的成功结果可用于业务复验，干净候选工程门禁仍未通过。 [CI](../../../.github/workflows/ci.yml) · [工程原始结果节选](logs/P8-EXIT-release-readiness/quality.log)

| 阻塞 | 候选上的复现 | 恢复条件 |
| --- | --- | --- |
| 根 lint / TypeScript | `pnpm lint` 退出 1，Prettier 指向 `pnpm-lock.yaml`，后续步骤未执行。直跑根 `tsc` 在预构建前后均退出 2，`scripts/kdoc-render-consistency.mjs` 同样 10 处类型错误。 | 在另行授权的候选上修复并跑完整根 lint，确认后续 TypeScript、Go 及各包检查。 |
| 干净安装后的根测试与构建 | 冻结安装分别退出 0。根 `pnpm test` 退出 1，运行期缺少工作区包的编译入口。根 `pnpm build` 退出 2，管理包先于其依赖构建而缺少类型声明。仓库 CI 在 test / build 前没有单独构建 workspace 包。P5-EXIT 曾记录相同类别的首跑失败，本次用正式锁文件从干净 checkout 复现。 | 修正依赖产物准备顺序后，从干净 checkout 按仓库 CI 的顺序重跑。复核用的 `pnpm -r --filter "./packages/*" run build` 成功后，根构建与根测试均退出 0。 [P5-EXIT](P5-EXIT.md#首轮失败和证据边界) |

## 前置证据复核

注册表与各项执行记录一致，P5/P6/P7-EXIT 及 P8-T001～T006 均为 Done。P8-EXIT 原本三项本地退出标准的记录见上次 Gate 报告。 [P8-EXIT 退出判定](P8-EXIT.md) · [原命令台账](P8-EXIT-commands.json)

| 依赖 | 历史证据与候选核对 |
| --- | --- |
| P5-EXIT | 历史真实管理端覆盖分类、精确修订及真实 412 后保留输入，管理搜索 fixture 证明交互接线。候选用 Core FAQ 套件核对分类、编校、旧 payload 及双索引，用独立 FAQ 发布旅程核对 Worker、快照与读者。静态站既有分发或停用后的文件撤回仍缺目标环境证据。 [结论](P5-EXIT.md) · [台账](P5-EXIT-commands.json) |
| P6-EXIT | r4 的 204/409 删除补充与 Revision 不可变性一致，ADR-038 和 `traceId` 的历史问题已关闭。候选核对定义导入、精确 Revision、Reader 与索引。定义 Owner/Team、端点级差异和约束脚本未直接断言 payload UPDATE/DELETE 触发器均沿用已登记边界。 [r4 结论和台账](P6-EXIT.md) |
| P7-EXIT | 第一轮受限快照只能合成、回滚比较拒绝 restricted 均记作历史阻塞。以 r2 及候选官方 API、真实 Worker、正式 Publication Schema、Astro SSR 和 stub IdP/Chromium 复验权限、拒绝零泄露、检索、撤权和回滚比较。 [第一轮](P7-EXIT.md) · [r2](P7-EXIT-r2.md) · [r2 台账](P7-EXIT-r2-commands.json) |
| P8-T001 / T002 | 核对治理 ETag 与 UTC 派生、当前坏链与冻结快照的区分。候选复跑真实写入、权限、并发及 Publication 不变性。编辑器两块专用旧 UI 证据来自 fixture；HTTP/业务不变量以真实 Core 为准。外链按 ADR-045 标记未校验。 [T001](P8-T001.md) · [台账](P8-T001-commands.json) · [T002](P8-T002.md) · [台账](P8-T002-commands.json) |
| P8-T003 | 项目治理 summary、排序、过滤、游标及权限由候选 Core 重跑。继承初次 fixture 边界，真实 Chromium 补证登录、掩码、错误重试、窄屏和精确提审对话框至打开及取消。治理入口的实际确认提交仍缺专项证据。 [T003](P8-T003.md) · [台账](P8-T003-commands.json) |
| P8-T004 / T005 | 核对 Reader PV/UV、反馈改票、UTC 日、零分母、滚动 90 天及长期聚合。在候选复跑真实 Core、读者和保留期 CLI。完结 UTC 日的最后一段明细等 Worker 落入日表，按 ADR-047 记录。 [T004](P8-T004.md) · [台账](P8-T004-commands.json) · [T005](P8-T005.md) · [台账](P8-T005-commands.json) · [ADR-047](../../adr/ADR-047-analytics-events-retention.md) |
| P8-T006 | 核对治理/Analytics 真实联调、发布回滚、搜索撤权、素材历次失败及最终证据。追溯表 52 个批准模板和 10 条冻结规则逐行匹配，运行证据文件可读。行中的历史真实和 fixture 证据按各自覆盖范围使用。 [T006](P8-T006.md) · [台账](P8-T006-commands.json) · [追溯表](../TRACEABILITY.md) |

## 本地退出标准与候选证据

1. **治理与不可变性通过。** 真实 Core 复验治理 ETag、权限与排序，以及当前坏链漂移。已批准指针、历史 Revision、manifest、构建计数和活动 head 保持一致。Chromium 验证加载、空态、掩码、390px 和打开/取消精确复核。取消后编校、发布、Outbox、审计与统计指纹一致。 [集成日志](logs/P8-EXIT-release-readiness/integration.log)
2. **访问、反馈、搜索指标和保留期通过。** 两个 UTC 桶的 PV / 日 UV 分别为 2/1、4/2；零结果为 1/3，有帮助为 2/3，零分母返回 `null`。真实 private SSR 同源和公开静态不同 origin 下的 PV/UV、改票、键盘和 390px 通过。保留期 CLI 覆盖 90 天分界、长期聚合、dry-run、重跑与旧命令先聚合后删除。 [集成日志](logs/P8-EXIT-release-readiness/integration.log)
3. **证据追溯及跨阶段验收已复核。** 52 个模板与 10 条规则逐行匹配。隔离库 44 迁移 / 120 表，真实 Core 测试 46 套件、3,056 个 HTTP 响应覆盖 171 操作、102 个 manifest、1,145 组事件与配对审计。工作副本并发和发布失败时的事务原子性来自真实数据库；Chromium 验证显式激活、回滚、键盘及窄屏。FAQ 旅程 22 PASS / 27 次合同校验，受限发布 273 次合同校验，API 搜索 15 PASS / 123 次合同校验。Developer Portal 静态导出及素材目录断言的结果见下文。 [集成日志](logs/P8-EXIT-release-readiness/integration.log) · [逐行核对](logs/P8-EXIT-release-readiness/traceability.log)

契约验证和生成复现均通过，OpenAPI 0.57.0 / 171 操作 / 529 cases / 1210 protocol / 41 事件来源 / 60 写操作。冻结安装、四项基础设施 smoke、管理端 lint、Go vet 通过。主工作树没有参与构建或运行隔离服务。 [工程日志](logs/P8-EXIT-release-readiness/quality.log)

### 跨阶段复验发现

- **Developer Portal 公开制品检查失败。** 加隔离 OIDC 临时密钥后，原始 `scripts/developer-portal-core.mjs` 退出 1。公开 API 目录和详情的六个 HTML 文件均包含 `data-reader-analytics-config` 的站点标识 `siteId`。它来自 P8-T004 的共享 Reader 布局，用于调用 ADR-047 的公开统计 API。P6-T006 面向 Portal 页面设有内部标识检查，当前制品触发原断言。诊断脚本只在检查用字符串里遮掉该标签内的站点标识值，其余 ID 检查、Chromium 断点/键盘和 r2 不改线上 r1 全通过。原始失败继续作为发布缺口。既有官方受限站拒绝页和搜索的零泄露检查通过。恢复条件是明确两个范围对公开 Portal HTML 中站点标识的共同约定，并按正式结论重跑原始导出检查和 Analytics 跨域链路。 [P6-T006](../phase-6/P6-T006.md) · [ADR-047](../../adr/ADR-047-analytics-events-retention.md) · [ReaderLayout](../../../apps/site-renderer/src/layouts/ReaderLayout.astro) · [诊断差异](logs/P8-EXIT-release-readiness/api-portal-diagnostic.patch) · [集成日志](logs/P8-EXIT-release-readiness/integration.log)
- **素材目录原件请求断言未稳定通过。** 原始 `scripts/asset-viewer-core.mjs` 两次在约 2,400 条素材的文件夹用例观测到一次 `/versions/1/content`，退出均为 1。仅增加 Chromium 网络诊断的第三轮保留原断言，36 组通过，目录未发出原件请求，因此未取得失败请求的发起栈。此前通过的精确版本查看、下载、并发替换、PDF、键盘和草稿恢复仍有候选证据。目录需定位偶发读取来源并用原断言稳定复验。 [P2-T040 证据](P2-T040.md) · [诊断差异](logs/P8-EXIT-release-readiness/asset-browser-diagnostic.patch) · [集成日志](logs/P8-EXIT-release-readiness/integration.log)

## 残余缺口

- 治理 390px 面包屑仍显示内部路由名 `governance`。治理入口的确认提审、FAQ/API 独立排行旅程仍缺专项实测。旧 FAQ Owner 未落到契约，API Definition Owner/Team 和端点级差异沿用 P6 的范围记录。 [P8 原退出判定](P8-EXIT.md#未通过与未验证) · [FAQ Owner](../phase-5/P5-T003.md) · [P6](P6-EXIT.md#6-阻塞项与遗留)
- 组织/项目切换、部分 Space 页面及 API 管理失败态包含 fixture 证据。实时权限、并发和发布事务使用真实集成结果，跨浏览器、屏幕阅读器、真实触屏、WCAG 完整审计及生产数据规模仍无本次运行证据。 [追溯表](../TRACEABILITY.md)
- 企业 IdP、目标 TLS/反代/CDN、静态文件下线与生产数据环境待目标环节验证。当前 restricted 旅程使用 stub IdP，公开静态导出走本机不同 origin。 [P7 r2](P7-EXIT-r2.md#evidence-paths--limitations) · [P5 证据边界](P5-EXIT.md#首轮失败和证据边界)

## 执行记录

- `2026-11-15T21:24:58+08:00`，验证和范围检查已记录，登记 **Review / self_review_pending**。
- `2026-11-15T21:26:27+08:00`，核对退出标准、证据类型、命令退出码、待解决项、保护路径和暂存范围，登记 **Done / self_review_passed（自审）**，发布判定 **V1 未就绪**。 [自审记录](logs/P8-EXIT-release-readiness/review.log)
