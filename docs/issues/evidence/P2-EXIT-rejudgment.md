# P2-EXIT — 第二轮联合门禁判定（S1～S4 修复后）

- 日期：2026-10-22（Asia/Shanghai）
- Owner / model：ZCode (DeepSeek Flash)
- 实际 cwd：`/Users/xiaogang/github/jacktea/DocFabric`
- 分支 / 基线：`codex/phase-2-editor-admin` @ `20a26320731267ca86ca78e02d0e8b6721133c71`（P2-EXIT 修复的本地提交；开工工作树干净；未推送/合并/部署）
- 第一轮判定：[P2-EXIT.md](P2-EXIT.md)（2026-10-22，Blocked / not_passed；退出标准 1 Fail）。该文件保持原字节，作为历史判定记录；本文件是修复后的重新判定。
- 判定性质：对 `P2-T001`～`P2-T015` 为**跨模型证据复核与关键实现抽查**（本模型未参与其实现）；对 P2-EXIT 判定材料自身为**单独自审，非独立审查**。

## 1. 准入与基线固定

| 命令                                                         | 退出码 | 结果                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git status --short --branch`                                 | 0      | `## codex/phase-2-editor-admin...origin/codex/phase-2-editor-admin [ahead 25]`；修复工作树待提交                                                                                                                                                                                                                                      |
| `git rev-parse HEAD`                                          | 0      | `245209ed117229dcd607b47a59cf198bb1a20b6c`（P2-EXIT 第一轮判定提交）                                                                                                                                                                                                                                                                  |
| `node docs/issues/evidence/P2-EXIT-remediation-audit.mjs`     | 0      | 42 个改动文件均在修复白名单内；1111 个历史文件逐字节保护；90 个历史截图条目、15 份迁移、契约/生成物未变；Gate 保持 Blocked/not_passed                                                                                                                                                                                                  |
| `node docs/issues/evidence/P2-T015-audit.mjs`                 | 1      | **唯一差异是 P2-EXIT 门禁条目**：固定基线期望 `Planned / not_started / owner:null`，实际为第一轮判定写入的 `Blocked / not_passed / owner:ZCode (DeepSeek Flash)`；`scope` 文本同步变化。用内存归一化逐项比较确认 94 个 Issue、其余 8 个 Gate 与基线完全一致，历史文件未被改写；该失效是交接文档预期的固定基线漂移。 |
| `pnpm lint`（提交前）                                        | 0      | Prettier + tsc(checkJs) + gofmt/go vet 通过                                                                                                                                                                                                                                                                                           |
| `git diff --check 245209e`                                    | 0      | 无空白错误                                                                                                                                                                                                                                                                                                                            |

修复变更按仓库惯例先提交为本地提交 `20a26320731267ca86ca78e02d0e8b6721133c71`（`fix(admin): wire Hub, Space, assets and snippets to real Core`），此后所有判定命令均以该 HEAD 为实际基线。准入条件 `P1-EXIT` 与 `P2-T001`～`P2-T015` 全部 `Done / self_review_passed` 已由 registry 与 15 份证据复核确认。

## 2. 退出标准逐条判定

| #   | 退出标准                                                                      | 判定                     | 摘要                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Hub/Space/文档/资源/设置接入真实 Core API，编辑保存、冲突恢复、提审审阅可复验 | **Pass（附 S6 非阻断缺陷）** | 五个模块的页面默认服务均已切到 HTTP，并以真实 Core + 真实浏览器复验；文档编辑器保存/412/提审/审阅保持 T005～T008/T015 闭环。新发现 D1（Space 结构页内嵌新建文档使用未共享凭证）登记为 S6 跟进项。 |
| 2   | block-first、上下文导航、五类 Audience、Locale 与安全冲突语义符合设计         | **Pass（有已登记限制）** | T005～T008 的实现未因本轮接线改变；真实 Core 脚本在新区线重跑全部编辑/自动保存/精确审阅断言通过。Locale 追加变体仍受契约缺口受控暂停（S5）。                                                        |
| 3   | 适用加载/空/错/无权、键盘焦点与响应式实测；概览中未开放的后续模块明确标记     | **Pass（有已登记限制）** | T013/T014/T015 的共享状态、401/403/掩码 404、`page.keyboard`、三档溢出与未开放模块断言在新区线重跑通过；S1～S4 新增真实 401/403/412/409 页面态。                                                   |

## 3. 退出标准 1 的真实 Core 接线矩阵

| 模块                         | 页面默认服务（无 `?demo`）                                                                        | 真实 Core 页面证据                                                                                                                                                                       | 判定 |
| ---------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Project Hub / 组织项目中心   | `HttpProjectService`（[App.tsx:32](../../../apps/admin-web/src/App.tsx)、显式 Organization ID）   | `PASS: S1 Hub — real 401 → connect ...`、`createProject ... getProject`、`foreign Organization ... masked`（`scripts/admin-editor-core.mjs:2967/3004/3042`）                              | Pass |
| Space 列表/概览/结构/设置/归档 | `HttpSpaceService`（`SpaceListView.tsx:45`、`SpaceDetailView.tsx:55`；列表与详情共享同一实例，`WorkspaceSlot.tsx:80`） | `PASS: S2 Space list ...`、`structure ...`（3 条）、`settings ... 412`、`permissions ... viewer 403`、`archive ... 409`（`admin-editor-core.mjs:3112`～`3406`）                          | Pass |
| 文档管理列表                 | `HttpDocumentService`（`DocumentManagementView.tsx:44`）                                          | T015 真实闭环 8 步：401→连接→列表==契约授权全集→新建（0 修订）→保存→412 保留本地输入→提审/批准/退回→viewer 403（`P2-T015.md` §2；`admin-editor-core.mjs` T015 段）                     | Pass |
| 素材库 / 素材选择器          | `HttpAssetService`（`AssetManagementView.tsx:53`、`AssetPickerModal.tsx:43`）                      | `PASS: S3 assets ...`（401/列表/AltText 412/上传 v1/替换 v2）、`picker ... exact assetId`、`viewer 403`（`admin-editor-core.mjs:3434`～`3697`）                                          | Pass |
| 复用内容库 / 独立编辑器      | `HttpSnippetService`（`SnippetManagementView.tsx:105`、`SnippetEditorView.tsx:66`）               | `PASS: S4 library/editor ...`、草稿 412、精确冻结/批准、消费者显式升级 #2、viewer 403、归档 409 且精确引用可读（`admin-editor-core.mjs:3772`～`4079`）                                   | Pass |
| 项目设置 / 产品版本          | `HttpProjectAdminService`（T011 起）                                                              | `PASS: P2-T011 real Core version registry ...` 与 `real browser ...`（重跑通过）                                                                                                        | Pass |
| 成员与权限                   | `HttpPermissionService`（T012 起）                                                                | `PASS: P2-T012 real Core effective permissions ...`（重跑通过）                                                                                                                          | Pass |
| Project Overview             | `HttpOverviewService`（T014 起）                                                                  | 5 条 `PASS: P2-T014 overview — ...`（重跑通过）                                                                                                                                          | Pass |
| 文档编辑器 / 精确审阅        | `HttpEditorService`（`DocumentEditor.tsx:69`、`RevisionReview.tsx:67`）                            | T005～T008 全部真实 Core PASS 行在新区线重跑通过；编辑器内的素材选择器与 Snippet 升级面板复用同一连接凭证（`DocumentEditor.tsx:80-97`）                                                  | Pass |

### 3.1 诚实口径（不得用 fixture/契约外数据冒充）

- Hub：团队、内容/站点/成员统计、最近访问/更新时间均显式“未提供”，`metricsAvailable=false`（`projectService.ts:46-57`、`ProjectHub.tsx:214`）。
- Space：描述、默认受众、负责人、slug、时间戳显示“未提供”；次级统计读取失败只影响计数，不让列表整体失败（`spaceService.ts:912-977`、`SpaceListView.tsx:280-346`）。
- 素材：字节数/尺寸/标签/上传者/更新时间不提供；引用聚合无契约操作，显式“引用信息未开放”，不伪造引用行（`assetService.ts:896-907`、`1111-1120`）。
- 复用内容：列表总数/状态/用法筛选无契约参数，库显示“已载入 N 项（契约未提供总数）”；引用反查失败显示“引用未提供”（`snippetService.ts:1195`、`SnippetManagementView.tsx:338/595`）。
- 文档：时间戳快捷视图读取前抛 `UNAVAILABLE_VIEW`，负责人筛选与时间戳显示“未开放”；摘要/负责人显示名不伪造（T015 证据 §2、`DocumentManagementView`）。
- 权限：Space 访问策略切换需要显式 `userId+role`，真实模式禁用并指向成员与权限页，不伪造目标成员（`spaceService.ts:1120-1170`）。
- 文档归档：按 Locale 在编辑器执行，内容结构页不做身份级归档（`spaceService.ts:1262-1268`）。

### 3.2 新发现缺陷 D1（S6 跟进项，非本 Gate 阻断）

- **位置**：`SpaceDetailView.tsx:55-90` 构造 `HttpDocumentService`/`HttpPermissionService` 时只使用本页 `credentials` 状态；`:537` 把 `documentService` 传给 `CreateDocumentModal`。列表连接后 `WorkspaceSlot.tsx:80-82` 只共享 `SpaceService` 实例，`SpaceDetailView` 的 `credentials` 仍为 `null`。
- **机制**：Hub→Project→Space 列表连接成功后进入详情，Space 自身操作使用已认证的共享 `SpaceService`；但“内容结构 → 新建文档”弹窗的 `documentService` 以空 headers 创建，打开时集合读取失败被静默吞掉，提交时 `createDocument` 收到 401；该弹窗没有连接入口（`CreateDocumentModal.tsx:47-68/136/193-201`）。
- **影响**：仅影响该内嵌入口；Space 列表/创建/改名 412/权限/归档、内容结构 membership 与集合、Documents 页新建（T015 已验证）均不受影响。属于“凭证共享未贯穿到子视图”的接线缺陷，不改变契约或领域语义。
- **归属/跟进**：`P2-T004` / `P2-T015`；建议把连接凭证提升到 `WorkspaceSlot`（或向详情传入预认证 document service），并补一条真实浏览器断言。登记为 **S6**，不阻断本 Gate；Phase 3 的 Site 任务不依赖该入口。
- **验证性质**：静态代码复核确定；本轮为只读判定，未修改业务代码，因此未单独构造浏览器断言。

## 4. 退出标准 2 的复核

- **block-first**：T005 的 Tiptap/KDoc Adapter、稳定块 ID、`/` 与 `+` 插入菜单、块菜单、Bubble Menu；真实 Core 脚本的加载/编辑/Enter/保存断言在新区线重跑通过。
- **上下文导航**：T005 的 Occurrence 段（默认 Primary、Space 目录 occurrence、切换不加载/复制草稿、根文档 Space root）；T007 的离开未保存提示。
- **五类 Audience**：`coreApiTypes.ts:89/113` 与契约枚举 `Public/Customer/Partner/Internal/Private` 一致；编辑器属性面板五选项、无 `Developer`；前端创建输入的小写值由 `documentService.ts:538-547` 映射。
- **Locale**：T006 展示同 identity 多语言变体、切换保护与受控缺口弹窗；OpenAPI 0.11.0 仍无“为既有文档追加变体”操作，按冻结规则暂停（`DocumentEditor.tsx:2066-2078`），保留为**补充验收项 S5**，不构成本 Gate Fail。
- **安全冲突语义**：T007 的 1200ms 串行保存、412/409 保留本地输入、同批准基准比较、显式替换；T008 的精确不可变 Revision、批准不发布、退回理由必填、403/409/412 批注保留。真实 Core 脚本重跑全部通过。

## 5. 退出标准 3 的复核

- **加载/空/错/无权**：T013 的共享 `ViewSkeleton`/`ViewErrorState`/`ViewEmptyState`/`ViewNoResults` 与 401/403 分流；T014 真实 401、局外人 masked 404、不可达 base 重试恢复；T015 真实 401、viewer 授权列表、受限空间文档掩码、UI/契约创建均 403；S1～S4 新增真实 401→连接、412、409 与 viewer 403 页面态。
- **键盘焦点**：T013 的 16 处手写浮层焦点移入/Tab 循环/Esc/焦点恢复、原生 dialog 基线、`page.keyboard` 断言；T014 的 Tab + Enter 激活待审动作；T015 的 Tab + Enter 激活“我的文档”快捷视图；新增 `CoreConnectDialog` 复用同一 `OverlayDialog` 焦点收敛。
- **响应式**：T013/T014/T015 的 1280/1024/768 三档 `scrollWidth <= innerWidth` 实测断言在新区线重跑通过；截图脚本 95 个 report 场景、72 张编辑器截图、无页面异常。
- **未开放模块标记**：T014 的 FAQ（Phase 5）、API 定义（Phase 6）、发布站点 3 个固定槽位（Phase 3）、内容治理（Phase 8）、成员名册（Phase 7）均显式标记，未伪造计数或 `Publication #`。
- **已登记限制（不改变判定）**：403 整页分支无真实触发场景（组件分支有单测，真实拒绝走治理横幅/按钮降级）；侧边栏导航计数仍是 Shell 静态演示数据；文档语言筛选仍为 T003 演示键位；批量操作为客户端演示；分页 UI 为客户端切片；直接进入 Project 路由时壳层项目名在连接前为 fixture 标签。以上均在对应证据登记，归属后续阶段或已在 S6/D1 说明。

## 6. 复验命令与结果

完整 cwd、退出码与关键输出见 [P2-EXIT-rejudgment-commands.json](P2-EXIT-rejudgment-commands.json)。均在仓库根执行：

| 命令                                      | 退出码 | 结果                                                                                                                                                                 |
| ----------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm toolchain:check`                     | 0      | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TypeScript 5.9.3                                                                                                           |
| `pnpm lint`                                | 0      | Prettier + tsc(checkJs) + gofmt/go vet 通过                                                                                                                          |
| `pnpm test`                                | 0      | 根 Node 与 Go 测试通过                                                                                                                                               |
| `pnpm build`                               | 0      | admin-web、site-renderer、core-client、kdoc-tiptap、Go 构建通过                                                                                                      |
| `pnpm validate-contracts`                  | 0      | OpenAPI 0.11.0、KDoc、Publication、Core Events、迁移与生成检查通过；契约零变更                                                                                       |
| `pnpm codegen:check`                       | 0      | 0.11.0 / 49 操作可复现                                                                                                                                               |
| `pnpm --dir apps/admin-web test`           | 0      | 126 pass / 0 fail                                                                                                                                                    |
| `node scripts/admin-editor-core.mjs`（第 1 次） | 1  | 在 T015 “the UI-created document must exist in the real Core”（脚本 2621 行）断言失败：点击创建后未等待 POST 完成即发起契约 GET，属测试时序竞态；未作为产品结论 |
| `node scripts/admin-editor-core.mjs`（第 2 次） | 0  | 47 条 PASS（其中 S1～S4 共 22 条）；983 次请求/响应按 OpenAPI 0.11.0 校验；无页面异常                                                                                |
| `node scripts/admin-web-screenshots.mjs`（第 1 次） | 1  | T013 空间列表断言遇到 Playwright 严格模式冲突：`getByRole('heading', {name:'知识空间'})` 同时匹配列表标题与瞬态详情错误标题；属测试选择器竞态                    |
| `node scripts/admin-web-screenshots.mjs`（第 2 次） | 0  | 95 个 report 场景（90 个历史冻结 + 5 个 P2-EXIT 演示）；72 张编辑器截图；无页面异常                                                                                  |
| `git checkout --` 4 张 T015 PNG + `report.json` | 0  | 截图脚本固定前缀重摄的冻结产物已恢复 HEAD，工作树干净                                                                                                                |
| `git diff --check`                         | 0      | 无空白错误                                                                                                                                                           |

两次中间失败均为测试脚本的时序/选择器竞态：同一 HEAD、未改任何代码重跑即 exit 0，且修复记录中已有两次 exit 0。如实登记，不据此判定产品缺陷；若后续复现，应把等待条件改为创建响应/行渲染与精确 heading。

## 7. 历史证据与修复口径

- 第一轮缺陷 F1～F5：Hub、Space、素材库/选择器、复用内容库/编辑器均已完成页面级真实接线（S1～S4）；T009/T010/T004 的“契约级验证被表述为任务级集成”由 [修复记录](P2-EXIT-remediation.md) §2 的页面默认服务表、§4 的真实浏览器证据与 §5 的已知限制显式补正（E1）。
- `P2-T002`/`P2-T004`/`P2-T009`/`P2-T010` 的历史 `Done / self_review_passed` 与证据保持原字节，未回写、未重跑其固定审计；`P2-EXIT.md` 第一轮判定保持原字节。
- `P2-T015-audit.mjs` 的 exit 1 是固定基线对 Gate 条目的预期漂移；它不否定 T015 完成时的 exit 0 记录。
- 本轮只修改 Gate 文档（本文件、commands、GATES/registry/STATUS、P3-T001 交接、固定基线审计）；未修改 `apps/`、`packages/`、`backend/`、`api/` 或业务/测试脚本。被判定的是已提交的修复基线 `20a2632`。

## 8. 结论

- 退出标准 1 **Pass**（附 S6/D1 非阻断跟进项）；退出标准 2 **Pass**（S5 Locale 契约缺口保留）；退出标准 3 **Pass**。
- P2-EXIT **Done / self_review_passed**（对本 Gate 材料为单独自审，非独立审查）。
- 不推送、不合并、不部署；不启动 Phase 3 任何工作。下一候选仅准备 [P3-T001 交接](../handoffs/P3-T001-next-session.md)。
