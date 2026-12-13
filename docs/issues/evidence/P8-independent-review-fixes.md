# Evidence — P8 Wave 0～5 独立评审修复（合并阻断项与同类缺陷）

- 来源: 2026-12-13 对 `codex/perf-bugfix` @ `b157c802` 的独立评审（10/10 根门禁可复现；判定 1 个 P0 + 3 个 P1 回归未修复前不可合并）。本文件记录其后按用户指令「进行修复」完成的修复、验证、未修项与环境事故。
- Owner / model: ZCode（GLM）
- Review: `self_review_passed`（自审，非独立审查；修复后独立复审登记于 [P8-T027](../phase-8/P8-T027.md)）
- 基线: `codex/perf-bugfix` @ `b157c802aa8f54532d3d904f636c7228a10c9dbb`
- 工作目录: `/Users/xiaogang/github/jacktea/DocFabric`
- 关联 Issue: [P8-T010](../phase-8/P8-T010.md)（组织行锁）、[P8-T016](../phase-8/P8-T016.md)（`http.ts`）、[P8-T019](../phase-8/P8-T019.md)（`kdoc-diff`）、[P8-T021](../phase-8/P8-T021.md)（演示 Fixture 懒加载与 `DataTable` memo）、[P8-T023](../phase-8/P8-T023.md)（AI 翻译任务）、[P8-T026](../phase-8/P8-T026.md)（验收覆盖面）
- 契约与迁移: 零 OpenAPI 变更、零迁移变更；`ai_jobs.checkpoint_payload` 新增可选字段 `sourceFingerprint`（Worker 内部断点载荷，非契约）。

## 1. 结论摘要

- **合并阻断项全部修复并有红→绿证据**：P0（三个 AI 弹窗在真实登录会话下白屏）与 3 个 P1（ACL 写入锁升级死锁、`http.ts` 中止竞态、`kdoc-diff` 嵌套展开不刷新）。
- **同类 P2 一并修复 4 项**：翻译看护不绑定 attempt、翻译断点不绑源内容、`DataTable` memo 失效两处；renderer 转发 IP 仅澄清信任前提（评审结论在该点需要纠正，见 §5）。
- **真实浏览器对照**：修复前构建在真实会话下打开三个弹窗均 `#root` 被清空（`Uncaught Error: demo services requested before loadDemoServices()`）；修复后三个弹窗全部正常打开；新增根错误边界的错误页、哈希导航恢复与「重新加载」均实测通过。
- **根门禁 10/10 退出码 `0`**（补充修复前后各一轮有效运行，见 §4）。
- 上一轮评审结论「未修复前不可合并」中的阻断项已消除；是否合并仍待用户授权，且本轮为自审。

## 2. 修复清单与回归证据

| # | 级别 | 现象 | 根因 | 修复 | 回归证据（红 → 绿） |
| --- | --- | --- | --- | --- | --- |
| 1 | P0 | 真实登录会话下打开「AI 整篇文档处理」「从其他语言 AI 译入」「AI 生成 OpenAPI 入门指南」，`Uncaught Error: demo services requested before loadDemoServices()`，React 卸载整棵树，页面全白 | `P8-T021` 把演示 Fixture 改为懒加载后，三个弹窗仍以无守卫的 `useMemo(() => demoServices().x(), [])` 取兜底服务；`P8-T026` 只修了 `AppRoot` 两处 | 三个弹窗改为 `demoServicesReady() ? demoServices().x() : new HttpXxxService()`；新增 `@docfabric/ui` `ErrorBoundary`，`App` 根以 `ConsoleErrorBoundary` 包裹（错误页「页面渲染出错」+ 错误信息 +「重新加载」，`hashchange` 自动重置） | [`p8-review-fixes.test.ts`](../../../apps/admin-web/src/tests/p8-review-fixes.test.ts)：SSR 渲染三个真实弹窗（真实会话/演示会话 × 传/不传服务）、`demoServices()` 守卫源码扫描与登记表、App 接线断言；`packages/ui/tests/components-interactive.test.ts` 的 `ErrorBoundary` 用例；真实浏览器对照见 §3 |
| 2 | P1 | 同组织并发执行 14 类写「权限派生表」（或直接 `UPDATE organizations`）的操作，除创建组织成员外 13 类均 `7/8 → 500`（`40P01`） | `P8-T010` 把组织行锁降为 `FOR SHARE`；ACL 触发器 `advance_organization_permissions()` 需要排他锁，两个各持 `FOR SHARE` 的事务在触发器处互等。`P8-T026` 只修了组织成员一处 | `projectSession.markAclMutation()`：凡写触发表或 `UPDATE organizations` 的事务，从第一把组织行锁起取 `FOR UPDATE`（已持 `FOR SHARE` 的先升级），保持原锁序；读路径保持 `FOR SHARE`。覆盖建项目、项目/空间/文档授权与模式、团队创建与成员替换、组织成员、组织资料、彻底删除文档、清空回收站 | [`acl_mutations_integration_test.go`](../../../backend/internal/server/acl_mutations_integration_test.go)（14 场景 × 8 并发 + 120 路全混合）：修复前 **191 个 `500`**（另 7 个客户端超时），全混合耗时 `1m35.7s`；修复后 **14/14 全成功**，全混合 `3.17s`、`200:72 201:24 204:8 412:16`、`0` 个 5xx |
| 3 | P1 | (a) 在途读的最后一个消费者中止后，条目要到微任务才移除，StrictMode 重新挂载的消费者 join 到已废弃条目，请求永不完成；(b) 写入提交前已在途的旧读在写后回填 TTL 缓存 | 在途表条目的废弃时机与缓存回填未区分「读是否发起于本次失效之后」 | 读代数 `ReadEpoch`（全局 + 按 scopeKey）：已中止或跨代的在途条目不可 join，跨代条目的响应不回填缓存 | `p8-review-fixes.test.ts` 两条可控 `fetch` 回归：废弃条目不会被重新 join；写前在途的旧读不回填缓存、也不被写后的读 join。评审复现脚本在 StrictMode 下由异常恢复为 `fetch次数=2` |
| 4 | P1 | callout 内的页签切换、片段引用展开后，容器块行不刷新 | `P8-T019` 的行级 `React.memo` 比较器只枚举表格/代码折叠的展开键，未覆盖嵌套页签与片段 | 渲染期记录每个块实际读取过的展开状态依赖（`renderTrackingStateDependencies` + `WeakMap`），比较器按记录逐项比较 | [`packages/kdoc-diff/tests/react.test.ts`](../../../packages/kdoc-diff/tests/react.test.ts) unified/split 两条：修复前 `0/2`，修复后 `2/2`；kdoc-diff 全量 `30/30` |
| 5 | P2 | 翻译任务被另一个 attempt 接管后，旧实例不中止上游调用，心跳还会续新实例的租约 | 看护只认 `status='cancelled'`，不校验 `attempts` | 翻译批次复用 `runCrossEntityChat`（绑定 `attempts`），取消检查与心跳间隔改为包级变量便于测试 | `TestAIJobTranslateWatcherStopsTakenOverAttempt`：旧语义 `FAIL`（等满 3s 超时），修复后 `PASS`（`0.18s`） |
| 6 | P2 | 源草稿在重试等待期间被编辑后，续传会把旧译文按位置套到新内容 | 断点单元键是位置序号 `u<N>`，而每次重试重新读取源（`basis=working_copy`） | 断点新增 `sourceFingerprint`（标题 + 正文哈希）；不一致（含升级前的无指纹断点）从第一批重译，已计费批次不回滚 | `TestAIJobTranslateCheckpointRestartsWhenSourceChanges`：关闭指纹校验时上游调用序列 `[b0 b1 b1 b2 b2]`（`FAIL`）；修复后 `[b0 b1 b1 b2 b0 b1 b2]`（`PASS`），暂存稿为「[DE] Changed Title / Changed paragraph text」；源未变化时仍从断点续传、不重复请求第 1 批 |
| 7 | P2 | 通知页两列、站点列表与重定向表的 `DataTable` 行 memo 失效 | 列 `useMemo` 依赖不全（cell 闭包引用了不在依赖里的动作与状态）；`getRowProps` 写成内联箭头函数 | 动作走 ref、补全依赖；`getRowProps` 提升为模块级函数 | `p8-review-fixes.test.ts` 两条源码扫描 |
| 8 | P2 | renderer 取 `X-Forwarded-For` 首跳作为客户端 IP | 评审建议「配置可信代理后校验直连 peer」；Astro standalone 下 `clientAddress` 本身来自 XFF，拿不到套接字对端，该建议在此层不可实现 | 仅在 `resolveForwardedClientIp` 注释中写明信任前提；行为未改 | 不适用（无行为变更）；遗留处置见 [P8-T027](../phase-8/P8-T027.md) 第 4 项 |
| 9 | 流程 | `TestConcurrentOrganizationMemberCreateDoesNotDeadlock`（`P8-T026` 新增）从未被门禁运行 | `core:integration` 的 `-run` 是显式正则白名单，新测试未加入 | 白名单加入该测试与新的并发矩阵；`worker:smoke` 名单加入第 5、6 项两条测试 | `core:integration` 日志出现 15 条 `ACL CONCURRENCY` 标记（14 场景 + 全混合）；`worker:smoke` 断言两条 `--- PASS` |

补充说明：

- 第 2 项的修复只改变锁模式，不改变锁顺序：ACL 写入恢复 `P8-T010` 之前的 `FOR UPDATE`，只读路径继续享受 `FOR SHARE` 的读并发。
- 第 6 项「源未变化则续传」由同一测试的前两次尝试覆盖；计费口径未变（完成的批次逐批计费，重启后重新计费属预期）。

## 3. 真实浏览器对照（一次性隔离全栈）

- 环境：一次性 PostgreSQL 17.2 + RustFS + Meilisearch v1.55 + 回环 mock LLM，`server` 由当前源码编译，`/admin/` 下内嵌管理端构建；真实 `identity-bootstrap` 建管理员后用**真实登录表单**登录；组织与项目两级 AI 开关经正式接口打开。退出即清理，未触碰开发栈。
- 修复前/修复后两种管理端构建在仓库外的副本树中产出，经 `go build -overlay` 叠到内嵌目录，主工作区未被临时改动；服务端返回的 `index.html` 与副本树构建逐字节一致（sha256 核对）。
- 错误边界的崩溃由副本树内的临时探针触发（带 `reviewCrash=1` 查询参数时让工作区组件抛错），探针不进入仓库。

| 状态 | 操作 | 结果 |
| --- | --- | --- |
| 修复前 | 编辑器 → AI 文档助手 → 全文重写 / 改写 | `#root` 子节点 `0`、正文长度 `0`、`window.error: Uncaught Error: demo services requested before loadDemoServices()`，截图整页空白 |
| 修复前 | AI 文档助手 → 从其他语言 AI 译入 en | 同上 |
| 修复前 | API 定义详情 → AI 生成入门指南 | 同上 |
| 修复后 | AI 生成入门指南 | 弹窗「AI 生成 OpenAPI 入门指南」：三步流程、锁定修订 #1、目标空间、`GET /reviews` 接口与开始按钮均加载；无报错 |
| 修复后 | 全文重写 / 改写 | 弹窗「AI 整篇文档处理（en）」：操作、指令框、知识库开关、开始按钮齐全；无报错 |
| 修复后 | 从其他语言 AI 译入 en | 弹窗「从其他语言 AI 译入「en」」：方向 `zh-CN → en`、来源变体与内容版本正确；无报错 |
| 错误边界 | 进入带崩溃探针的路由 | 显示「页面渲染出错 / 控制台在显示当前页面时发生内部错误，未保存的编辑可能丢失。」+ 错误信息 +「重新加载」，不再白屏 |
| 错误边界 | 哈希导航到正常路由 | 同一次页面加载内完整恢复（项目壳与 FAQ 页正常渲染） |
| 错误边界 | 再次进入崩溃路由 → 点击「重新加载」 | 错误页重现；点击后整页刷新（页面加载标记丢失），因地址仍带探针参数而再次显示错误页，符合预期 |

限制：内嵌浏览器（Chromium）单一环境；坐标点击偶发不下发（自动化工具问题），均以「效果是否出现」为判据重试并记录点击次数；未跑 axe；LLM 为 mock，未验证真实模型下的生成结果。

## 4. 根门禁与包级测试

Go 使用仓库钉死的 `go1.25.5`（`GOTOOLCHAIN=local`），Node `v24.12.0` / pnpm `12.21.0`，cwd `/Users/xiaogang/github/jacktea/DocFabric`。

| 门禁 | 第 1 轮（断点修复前） | 第 3 轮（最终代码） |
| --- | --- | --- |
| `toolchain:check` | `0` / 1s | `0` / <1s |
| `validate-contracts` | `0` / 20s | `0` / 21s |
| `codegen:check` | `0` / 2s | `0` / 1s |
| `lint` | `0` / 22s | `0` / 19s |
| `test` | `0` / 279s | `0` / 167s |
| `build` | `0` / 30s | `0` / 31s |
| `db:smoke` | `0` / 6s | `0` / 6s |
| `db:constraints` | `0` / 56s | `0` / 58s |
| `core:integration` | `0` / 128s | `0` / 129s |
| `worker:smoke` | `0` / 22s | `0` / 24s |

第 3 轮 `test` 的包级计数：根 `334/334` 与 `158/158`、`admin-web` `829/829`、`site-renderer` `258/258`、`kdoc-diff` `30/30`、`ui` `13/13` 及其余包全绿；`tsc --noEmit`、`go build ./...`、`go vet`、`gofmt -l` 均通过。

**第 2 轮无效（环境事故，非代码问题）**：为做浏览器对照，我把 `apps/admin-web` 与 `packages` 复制到 `/tmp` 副本树，并把副本树的 `node_modules` 做成指向主工作区的符号链接后执行 `pnpm build`。pnpm 把副本树当成工作区根，透过链接把主工作区 `node_modules/.pnpm/node_modules/**` 的 **490 条提升链接**改写为指向副本树；删除副本树后这些链接悬空，第 2 轮 `lint` 以类型解析错误（`Cannot find module 'react' / 'type-fest' / 'd3-selection'`）失败。处置：逐条把这 490 条链接改回主工作区并核对目标存在，全仓 `node_modules` 悬空链接归零，`pnpm lint` 恢复 `0`，锁文件无变化，随后重跑第 3 轮。开发栈进程（`:5173` / `:8080`）全程未中断。

## 5. 未修复项与对评审结论的纠正

未修复项已登记于 [P8-T027](../phase-8/P8-T027.md)（`Planned`，共 9 项）：迁移 `0007` 的升级锁窗口、两处预存在的锁序窗口、T026 锁等待断言仅 2 次瞬时采样、renderer 转发 IP 的部署前提、`includeBody` 默认值的契约声明、`P8-T023` 未勾选的双实例接管提交竞态、修复后的独立复审、T026 未断言的出口指标（补断言或降级声明）、`P8-T013`/`P8-T017`/`P8-T021`/`P8-T024` 等全部未勾的验收项（逐项核对）。

对上一轮评审结论的纠正：

1. **T026 证据口径**：原文「Plan §5 全部定量 SLA 实测达标」夸大——Analytics 增量/历史表上限、RAG 限流绕过、Fencing 提交竞态、`DataTable` 18/18 零重渲染、`demo` 模式与 50MB 构建均无断言；总览「≤ 6」只计聚合端点，锁等待仅 2 次瞬时采样。已在 [P8-T026.md §9](./P8-T026.md#9-独立评审口径修正2026-12-13) 写入口径修正、把对应验收项改回未勾选，补验收登记于 [P8-T027](../phase-8/P8-T027.md) 第 8 项。


2. **renderer 转发 IP**：「配置可信代理后校验直连 peer」在 Astro standalone 层不可实现——`clientAddress` 即 `X-Forwarded-For` 首跳，应用层拿不到真实套接字对端。本轮只澄清前提；真正的加固需要自定义 Node 启动器注入对端地址，属单独的设计改动。
3. **ACL 死锁的覆盖面**：评审只点名了若干入口，实际逐类并发后 13/14 类入口都会 `500`，只有组织成员一处被 `P8-T026` 修过。修复按「写触发表或 `UPDATE organizations` 的事务一律取排他锁」的统一规则落地，而非逐点打补丁。
4. **T026 的并发回归测试此前不在门禁内**：`TestConcurrentOrganizationMemberCreateDoesNotDeadlock` 不在 `core:integration` 的 `-run` 白名单，门禁从未运行它。

## 6. 限制与未验证

- 本轮为自审，无独立第二审查。
- `P8-T023` 的验收项「双实例接管后旧实例**提交**被 Fencing 拒绝」仍未单独构造竞态，复选框保持未勾选。
- 主工作区内嵌的控制台构建目录 `backend/internal/console/dist` 仍是 2026-12-12 的旧构建（被 git 忽略，未刷新）；`build` 门禁只执行 `go build ./...`，不校验内嵌控制台是否与源码同步，发布前需执行 `pnpm console:embed`。
- 新的 ACL 并发矩阵与两条 Worker 测试只在一次性 PostgreSQL 上运行，未在开发栈或生产形态环境重跑。
