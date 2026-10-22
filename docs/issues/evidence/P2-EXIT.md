# P2-EXIT — Editor & Admin Foundation 门禁复核与判定证据

- 日期：2026-10-22（Asia/Shanghai）
- Owner / model：ZCode (DeepSeek Flash)
- 实际 cwd：`/Users/xiaogang/github/jacktea/DocFabric`
- 分支 / 干净基线：`codex/phase-2-editor-admin` @ `5c53e470ed1e970a812ef05d1ede90ed7434dda7`（开工 `git status --short --branch` 干净；HEAD 即 P2-T015 本地提交）
- 准入：`P1-EXIT` 与 `P2-T001`～`P2-T015` 全部 `Done / self_review_passed`；开工前 `node docs/issues/evidence/P2-T015-audit.mjs` exit 0（27 个目标文件、1113 个历史文件、93 个其他 Issue、9 个 Gate、15 份迁移、85 张历史截图保护通过）。
- 判定性质：对 `P2-T001`～`P2-T015` 为**跨模型证据复核与关键实现抽查**（本模型未参与其实现）；对 P2-EXIT 判定材料自身为**单独自审，非独立审查**。

## 1. 退出标准逐条判定

| #   | 退出标准                                                                      | 判定                     | 摘要                                                                                                                                    |
| --- | ----------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Hub/Space/文档/资源/设置接入真实 Core API，编辑保存、冲突恢复、提审审阅可复验 | **Fail**                 | 文档、项目设置/版本、成员权限、概览、编辑器/审阅已真实闭环；Hub、Space、素材库/选择器、复用内容库/编辑器仍默认 Fixture，未接入真实 Core |
| 2   | block-first、上下文导航、五类 Audience、Locale 与安全冲突语义符合设计         | **Pass（有已登记限制）** | T005～T008 的编辑器、五类 Audience、精确修订与 409/412 语义有真实 Core 证据；追加 Locale 变体因契约缺口受控暂停                         |
| 3   | 适用加载/空/错/无权、键盘焦点与响应式实测；概览中未开放的后续模块明确标记     | **Pass（有已登记限制）** | T013/T014/T015 的共享状态、真实 401/掩码 404/viewer 403、`page.keyboard` 与三档溢出断言、未开放模块标记均有证据                         |

## 2. 退出标准 1 的真实 Core 接线矩阵

| 模块                         | 运行页面默认服务                            | 真实 Core UI 证据                                                                              | 判定     |
| ---------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------- |
| Project Hub / 组织项目中心   | `defaultProjectService`（无凭证的内存实例） | 无                                                                                             | **Fail** |
| Space 管理 / 内容结构 / 设置 | `DefaultSpaceService`（纯 fixture）         | 仅 T012 的 Space 权限面板可连接 `HttpPermissionService`；列表/概览/结构/设置仍为 fixture       | **Fail** |
| 文档管理列表                 | `HttpDocumentService`                       | T015 真实 Core 闭环：401 → 连接 → 列表 == 契约授权全集 → 新建 → 编辑 → 412 → 提审/批准/退回    | **Pass** |
| 素材库 / 素材选择器          | `FixtureAssetService`                       | 无页面级真实 Core；T009 的脚本只直接调用契约，未驱动素材库页面                                 | **Fail** |
| 复用内容库 / 独立编辑器      | `FixtureSnippetService`                     | 文档编辑器 Properties 的 snippet 引用面板使用 `HttpSnippetService`；库与独立编辑器仍为 fixture | **Fail** |
| 项目设置 / 产品版本          | `HttpProjectAdminService`                   | T011 真实 Core + 真实浏览器                                                                    | **Pass** |
| 成员与权限                   | `HttpPermissionService`                     | T012 真实 Core + 真实浏览器                                                                    | **Pass** |
| Project Overview             | `HttpOverviewService`                       | T014 真实 Core 聚合对账 + 真实浏览器                                                           | **Pass** |
| 文档编辑器 / 精确审阅        | `HttpEditorService`                         | T005～T008 真实 Core + 真实浏览器                                                              | **Pass** |

### 2.1 失败项的具体位置

1. **Hub 未接线**：`apps/admin-web/src/App.tsx:43` 直接调用 `defaultProjectService.listProjects`；`apps/admin-web/src/services/projectService.ts:302` 以无参构造导出单例，`apiBaseUrl` / `bearerToken` 均为 `null`。`setCredentials` 只有定义、没有调用者（`rg -n "setCredentials" apps/admin-web/src` 仅命中定义），也没有 Hub 连接对话框或真实 Core 浏览器断言。T002 证据只证明“服务层可发送 HTTP”，不证明 Hub 页面接入。
2. **Space 未接线**：`apps/admin-web/src/components/spaces/SpaceListView.tsx:35` 与 `SpaceDetailView.tsx:40` 均默认 `new DefaultSpaceService()`；`apps/admin-web/src/services/spaceService.ts` 没有 `fetch`、`Authorization` 或 `If-Match` 请求路径（`rg -n "fetch\\("` 无命中），列表、概览、内容结构、设置、归档全部只操作内存 fixture。T004 的 Issue 范围明确要求“基于 OpenAPI 0.11.0 契约适配 `listSpaces`、`getSpace`、`createSpace`、`updateSpace`、`archiveSpace`、`listCollections`、`createCollection`、`updateCollection`、`getPermissions`”，且验收要求“不能以 mock 代替适用业务验收”；T004 证据与自审未登记该页面级 fixture 边界。该限制只在 T005 证据第 4 条和 `apps/admin-web/README.md` 的“Project Hub、列表及 Space 入口仍使用前序 fixture 服务”中被动出现。
3. **素材库/选择器未接线**：`apps/admin-web/src/components/assets/AssetManagementView.tsx:32` 默认 `new FixtureAssetService()`；`AssetPickerModal.tsx:31` 同样默认 fixture；`WorkspaceSlot.tsx:156` 以 `<AssetManagementView currentProject={currentProject} />` 挂载，不注入 HTTP 服务。`HttpAssetService` 仅由 `asset-management.test.ts` 以 mock fetch 实例化，`admin-editor-core.mjs` 的 T009 段用 `contractFetch` 直接调用契约，未驱动素材库页面。T009 证据把“真实 Core 与 S3/PostgreSQL 集成”呈现为任务级真实集成，但未说明页面默认仍为 Fixture，构成证据口径缺陷。
4. **复用内容库/编辑器未接线**：`apps/admin-web/src/components/snippets/SnippetManagementView.tsx:84` 与 `SnippetEditorView.tsx:58` 默认 `new FixtureSnippetService()`；`WorkspaceSlot.tsx:186` 挂载管理视图时不注入服务。`HttpSnippetService` 只在 `DocumentEditor.tsx:69` 的编辑器中作为默认服务，并由 `snippet-management.test.ts` 以 mock fetch 实例化；`admin-editor-core.mjs` 的 T010 段同样用 `contractFetch` 直接调用契约，未驱动库/独立编辑器页面。T010 证据的“真实 Core 集成”因此是服务/契约级，不是页面级。
5. **Space 设置属于 Space 未接线的一部分**：`SpaceSettingsTab` 通过 `SpaceService.updateSpace` 写入 `DefaultSpaceService` 的 fixture 状态，未向真实 Core 发送 `updateSpace`。

### 2.2 已通过项的证据位置

- 文档闭环：`docs/issues/evidence/P2-T015.md` 的“真实 Core 端到端闭环”8 步；`admin-editor-core.mjs` 的 `PASS: P2-T015 documents list/create/edit loop/review loop/aggregation linkage/permissions` 系列。
- 项目设置/版本：`docs/issues/evidence/P2-T011.md` 与 `admin-editor-core.mjs` 的 `PASS: P2-T011 real Core ...` / `PASS: P2-T011 real browser ...`。
- 成员权限：`docs/issues/evidence/P2-T012.md` 与 `admin-editor-core.mjs` 的 `PASS: P2-T012 real Core effective permissions ...`。
- 概览：`docs/issues/evidence/P2-T014.md` 与 `admin-editor-core.mjs` 的 5 条 `PASS: P2-T014 ...`。
- 编辑器/审阅：`docs/issues/evidence/P2-T005.md`～`P2-T008.md` 与 `admin-editor-core.mjs` 的 T005/T007/T008 真实 Core PASS 行。

## 3. 退出标准 2 的复核

- **block-first**：T005 证据的 Tiptap/KDoc Adapter、稳定块 ID、`/` 与 `+` 插入菜单、块菜单、Bubble Menu；真实 Core 脚本的加载/编辑/Enter/保存 PASS。
- **上下文导航**：T005 证据的 Occurrence 段（默认 Primary、Space 目录 occurrence、切换不加载/复制草稿、根文档 Space root）；T007 的离开未保存提示。
- **五类 Audience**：T006 证据与真实 Core `Internal` 持久化；无 `Developer` 第五类。
- **Locale**：T006 展示同 identity 多语言变体、切换保护与受控缺口弹窗。OpenAPI 0.11.0 没有“为既有文档追加变体”的操作，任务按冻结规则暂停而不是发明私有端点；属于**补充验收项 S5**，不构成本 Gate 的 Fail。
- **安全冲突语义**：T007 的 1200ms 串行保存、412/409 保留本地输入、同批准基准比较、显式替换；T008 的精确不可变 Revision、批准不发布、退回理由必填、403/409/412 批注保留。真实 Core 脚本 PASS 行与 T005～T008 证据一致。

## 4. 退出标准 3 的复核

- **加载/空/错/无权**：T013 的共享 `ViewSkeleton`/`ViewErrorState`/`ViewEmptyState`/`ViewNoResults` 与 401/403 分流；T014 真实 401、局外人 masked 404、不可达 base 重试恢复；T015 真实 401、viewer 授权列表、受限空间文档掩码、UI/契约创建均 403。
- **键盘焦点**：T013 的 16 处手写浮层焦点移入/Tab 循环/Esc/焦点恢复、原生 dialog 基线、`page.keyboard` 断言；T014 的 Tab + Enter 激活待审动作；T015 的 Tab + Enter 激活“我的文档”快捷视图。
- **响应式**：T013/T014/T015 的 1280/1024/768 三档 `scrollWidth <= innerWidth` 实测断言；截图脚本 PASS。
- **未开放模块标记**：T014 的 FAQ（Phase 5）、API 定义（Phase 6）、发布站点 3 个固定槽位（Phase 3）、内容治理（Phase 8）、成员名册（Phase 7）均显式标记，未伪造计数或 `Publication #`。
- 已知限制（不改变本项判定）：侧边栏导航计数仍是 Shell 的静态演示数据（T014 证据已登记）；T015 的语言筛选仍为演示键位、批量操作为 T003 冻结的客户端演示、分页 UI 为客户端切片；T013 的 403 整页分支无真实触发场景（有单测覆盖、真实拒绝走治理横幅与按钮降级）。

## 5. 复验命令与结果

完整 cwd、退出码与关键输出见 [P2-EXIT-commands.json](P2-EXIT-commands.json)。以下均在仓库根执行：

| 命令                                                                          | 退出码 | 结果                                                                                                                                                         |
| ----------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `git status --short --branch` / `git rev-parse HEAD` / `git log -6 --oneline` | 0      | 工作树干净；HEAD `5c53e470...`；最近 6 条为 T015～T010 本地提交                                                                                              |
| `node docs/issues/evidence/P2-T015-audit.mjs`                                 | 0      | 见准入记录；截图脚本重摄产物恢复后用该审计确认历史文件未变（登记 Gate 结果前）；按固定基线设计，Gate 记录写入后该审计预期失效，不以其最终状态否定历史 exit 0 |
| `pnpm toolchain:check`                                                        | 0      | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TypeScript 5.9.3                                                                                                   |
| `pnpm lint`                                                                   | 0      | Prettier + tsc(checkJs) + gofmt/go vet 通过                                                                                                                  |
| `pnpm test`                                                                   | 0      | 根 Node 58/58、Go 测试、各 workspace 测试通过                                                                                                                |
| `pnpm build`                                                                  | 0      | admin-web、site-renderer、core-client、kdoc-tiptap、Go 构建通过                                                                                              |
| `pnpm validate-contracts`                                                     | 0      | OpenAPI 0.11.0、KDoc、Publication、Core Events、迁移与生成检查通过                                                                                           |
| `pnpm codegen:check`                                                          | 0      | 0.11.0 / 49 操作可复现                                                                                                                                       |
| `pnpm --dir apps/admin-web test`                                              | 0      | 122 pass / 0 fail                                                                                                                                            |
| `node scripts/admin-editor-core.mjs`                                          | 0      | 25 段 PASS；613 个请求/响应按 OpenAPI 0.11.0 校验                                                                                                            |
| `node scripts/admin-web-screenshots.mjs`                                      | 0      | 90 项 report 场景；72 张截图；P2-T015 的 4 张 PNG 与 report.json 因动态内容被重摄，已用 `git checkout --` 恢复到 HEAD，未作为本 Gate 的变更保留              |
| `git diff --check`                                                            | 0      | 无空白错误；截图恢复后工作树干净，随后仅追加本 Gate 的文档记录                                                                                               |

说明：根六项使用 shell 循环逐项执行，六个 `pnpm` 命令的退出码均为 0；循环最后一次条件判断返回 1，不代表任一检查失败。

## 6. 缺陷与归属

| 编号 | 缺陷                                                                                                                                                                  | 归属 Issue                        | 影响               |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------ |
| F1   | Hub 页面未接入真实 Core；`defaultProjectService` 无凭证，无连接 UI、无真实 Core 浏览器证据                                                                            | `P2-T002`                         | 退出标准 1         |
| F2   | Space 列表/概览/内容结构/设置/归档仍为 `DefaultSpaceService` fixture；`spaceService.ts` 无 HTTP 路径，T004 未实现其 Issue 明确要求的 OpenAPI 适配，且证据未登记该边界 | `P2-T004`                         | 退出标准 1         |
| F3   | 素材库与素材选择器默认 `FixtureAssetService`；`HttpAssetService` 仅单测 mock，真实 Core 脚本未驱动页面                                                                | `P2-T009`                         | 退出标准 1         |
| F4   | 复用内容库与独立编辑器默认 `FixtureSnippetService`；`HttpSnippetService` 仅编辑器 Properties 面板与单测 mock，真实 Core 脚本未驱动库页面                              | `P2-T010`                         | 退出标准 1         |
| F5   | T009/T010/T004 证据把契约级或 fixture 级验证表述为任务级“真实 Core 集成”，未明确页面默认模式，证据口径不完整                                                          | `P2-T009` / `P2-T010` / `P2-T004` | 可追溯性与后续验收 |

以上缺陷只登记，不越权修复；`P2-T002`/`P2-T004`/`P2-T009`/`P2-T010` 的历史 `Done / self_review_passed` 记录保持原字节，不回写、不重跑其固定审计。

## 7. 补充验收项（Gate 恢复条件）

- **S1（Hub）**：为 Hub 增加真实 Core 模式与共享 401/403 状态、连接对话框；用真实浏览器证明项目列表/新建/进入项目来自 `listProjects`/`createProject`/`getProject`。组织枚举没有 OpenAPI 操作，需明确以显式 `organizationId` 输入或后续正式契约扩展作为前置，不得用 fixture 组织名冒充。
- **S2（Space）**：新增 `HttpSpaceService`（只消费既有 `listSpaces`/`getSpace`/`createSpace`/`updateSpace`/`archiveSpace`/`listCollections`/`createCollection`/`updateCollection`/`getPermissions`），接线 Space 列表、概览、内容结构、设置与归档；保留 `?demo=fixture`；真实 Core 浏览器验证权限过滤、归档冻结与 412。
- **S3（Assets）**：将 `AssetManagementView`、`AssetPickerModal` 默认切到 `HttpAssetService`（保留 demo 开关），增加连接/401/403 状态；真实浏览器验证列表、上传/替换版本、AltText、选择器插入与 viewer 403。
- **S4（Snippets）**：将 `SnippetManagementView`、`SnippetEditorView` 默认切到 `HttpSnippetService`（保留 demo 开关）；真实浏览器验证库/独立编辑器、精确批准修订、消费者升级、归档冻结与 viewer 403。
- **S5（Locale，非阻断）**：正式契约增加“为既有文档追加 Locale 变体”操作后，补验创建/切换/缺失变体；当前受控暂停符合契约优先原则。
- **E1（证据口径）**：S1～S4 完成后，在对应 Issue 证据中明确页面默认模式、真实 Core 浏览器断言与 fixture 边界，避免再次把服务层/契约层验证表述为页面接入。

## 8. 结论

- 退出标准 1 **Fail**；退出标准 2、3 **Pass**。
- P2-EXIT **不能标记 Done**；Gate 状态登记为 **Blocked / not_passed**。
- 未修改业务代码、契约、迁移或生成物；未推送、合并、部署；未启动 Phase 3。
- Phase 3 交接提示词不准备；下一候选仅为 [P2-EXIT 修复交接](../handoffs/P2-EXIT-remediation-next-session.md)，由后续授权会话执行 S1～S4 后重新判定。
