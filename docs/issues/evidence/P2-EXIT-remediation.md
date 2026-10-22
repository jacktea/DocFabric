# P2-EXIT 修复（S1～S4）— 真实 Core 接线证据

- 日期：2026-10-22（Asia/Shanghai）
- 任务：仅执行 [P2-EXIT 修复交接](../handoffs/P2-EXIT-remediation-next-session.md) 的 S1～S4；不启动 Phase 3。
- 实际 cwd：`/Users/xiaogang/github/jacktea/DocFabric`
- 分支 / 基线：`codex/phase-2-editor-admin` @ `245209ed117229dcd607b47a59cf198bb1a20b6c`
- 工作树：开工 `git status --short --branch` 干净；HEAD 即 P2-EXIT 判定后的本地提交，未推送。
- 结论性质：**单独自审，非独立审查**。`P2-EXIT` 保持 **Blocked / not_passed**，等待重新门禁判定；本记录不把 Gate 标为 Done。

## 1. 准入与基线固定

| 命令                                                         | 退出码 | 结果                                                                                                                                                       |
| ------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git status --short --branch`                                 | 0      | `## codex/phase-2-editor-admin...origin/codex/phase-2-editor-admin [ahead 25]`，无未提交改动                                                               |
| `git rev-parse HEAD`                                          | 0      | `245209ed117229dcd607b47a59cf198bb1a20b6c`                                                                                                                 |
| `node docs/issues/evidence/P2-T015-audit.mjs`                 | 1      | **唯一差异是 P2-EXIT 门禁条目**：固定基线期望 `Planned / not_started / owner:null`，实际为判定会话写入的 `Blocked / not_passed / owner:ZCode`。Issue 注册表其余任务、文件字节与迁移保护断言未报告差异；该失效是交接文档预期的“后序变更使固定审计失效”，本修复不重写其历史证据。 |

历史 `P2-T001`～`P2-T015` 的 Done / self_review_passed、证据与固定审计均未改写；本轮新增独立审计 `P2-EXIT-remediation-audit.mjs` 固定本修复基线。

## 2. 修复范围与页面默认模式（对应 E1）

| 模块                         | 页面默认服务（无 `?demo`）                | 契约演示入口                  | 证据                                                                 |
| ---------------------------- | ----------------------------------------- | ----------------------------- | -------------------------------------------------------------------- |
| Project Hub                  | `HttpProjectService`                      | `#/org?demo=fixture`          | S1 真实浏览器：401 → 显式 Organization ID 连接 → 列表/新建/进入项目 |
| Space 列表/概览/结构/设置/归档 | `HttpSpaceService`                        | `?demo=fixture`               | S2：列表/概览/结构/改名/412/viewer 403/归档冻结                      |
| 素材库 / 素材选择器          | `HttpAssetService`                        | `?demo=fixture`               | S3：列表/AltText/上传 v1/替换 v2/选择器插入/viewer 403/412           |
| 复用内容库 / 独立编辑器      | `HttpSnippetService`                      | `?demo=fixture`               | S4：库/编辑器保存/提审/批准/显式升级/viewer 403/归档冻结             |

所有真实模式均使用共享的 `CoreConnectDialog` 与共享 401/403 视图状态；凭证只存于页面内存，不写入浏览器存储。`?demo=fixture` 的离线演示入口保留，并新增 5 张独立演示截图（不覆盖任何历史截图）。

### 2.1 S1 — Hub

- 默认真实模式；`App.tsx` 不再以无凭证 `defaultProjectService` 加载项目中心。
- 连接对话框显式输入 **Organization ID**（OpenAPI 0.11.0 无组织枚举操作），UI 如实说明该缺口，不使用演示组织名。
- 列表 = `listProjects`（分页读取全部授权项目）；新建 = `createProject`（`Idempotency-Key`）；进入项目 = `getProject`，URL 与非 ASCII 项目名按百分号解码解析。
- 真实浏览器：未连接 401 → 连接 → 卡片数 == 契约授权列表 → 新建行出现 → 进入项目时观察到 `GET /projects/{projectId}` 200 → 外来组织不泄露项目名。
- 契约无口径的统计/团队/时间戳显式显示“未提供”；团队筛选与更新时间/内容/站点排序禁用。

### 2.2 S2 — Space

- 新增 `HttpSpaceService`，只消费既有 OpenAPI 0.11.0 操作。除交接枚举的 Space/Collection/权限操作外，内容结构页复用既有 `listSpaceDocuments`、`getDocument`、`updateDocument`（文档不属于新契约，未新增任何操作）。
- 列表统计来自真实读取：Space 数、集合数（逐 Space `listCollections`）、文档数（`listProjectDocuments` 授权集合）。真实契约没有描述/默认受众/负责人/slug/时间戳字段，全部显式“未提供”。
- 结构页：同一 Document identity 在两个 Collection 中只对应一个身份（契约读取 1 条、membership 2 个），两个 occurrence 行分别标注 ★主集合/次级归属；移除 membership 后身份仍为 draft（不归档），Primary 自动落到剩余集合且最多 1 个；恢复 membership 使用同一 `updateDocument`。
- 设置：名称保存携带 `If-Match`；先用契约写入外部改名，再提交过期 UI 保存 → 真实 412，且不覆盖外部值；静默刷新保留错误提示与最新 ETag 后可正常改名。
- 权限：`getPermissions` 提供真实模式与当前主体来源；契约不枚举成员名册/直接授权/文档级例外，列表为空并显式说明。`PermissionUpdate` 必填 `userId+role`，因此访问策略切换在真实模式禁用并指向成员与权限页（T012 的显式用户 ID 路径），不伪造目标成员。
- 归档：UI 归档后只读横幅出现；`PATCH /spaces/{id}` 与 `createCollection` 均为 409。归档 Projects 的写冻结仍由既有测试覆盖。
- 真实浏览器 viewer：可读列表，但 `createSpace` 在 UI 与契约均 403。

### 2.3 S3 — 素材库与选择器

- 默认 `HttpAssetService`；新增共享 401/403 状态与连接对话框。
- 诚实口径：Asset 契约没有字节数/尺寸/标签/上传者/更新时间；当前版本元数据通过既有 `getAssetVersion` 单独读取。引用聚合没有契约操作，`getCitations` 返回空并由 UI 标注“引用信息未开放”，不伪造引用行。
- 上传/替换读取浏览器所选文件的精确字节（base64）；不再发送固定占位内容。替换追加不可变 v2，v1 历史字节保留。
- 编辑器素材选择器在真实模式使用与编辑器相同的凭证与 `HttpAssetService`，插入精确 `assetId`；不会把 fixture assetId 写入真实 KDoc。
- AltText 编辑使用所选 Asset 的强 ETag；外部并发修改后 UI 保存得到真实 412，且不覆盖外部值。
- viewer 可读库，但 AltText 写入在 UI 与契约均 403。

### 2.4 S4 — 复用内容库与独立编辑器

- 默认 `HttpSnippetService`；库与独立编辑器均增加共享 401/403 状态与连接对话框。
- 只消费既有 10 个 Snippet 操作：创建、草稿保存（`If-Match`）、冻结精确修订、显式批准精确修订、归档（`If-Match`）、引用反查。
- 契约列表没有总数与状态/用法查询参数：库在载入的授权页内派生筛选，并显式标注“已载入 N 项（契约未提供总数）”；引用反查失败显示“引用未提供”，不冒充“未被引用”。
- 真实浏览器：库读取→UI 创建→独立编辑器自动保存→过期草稿 412 保留本地输入→提审冻结 #1→显式批准（不产生 publication 表）→契约批准 #2 后消费者面板显式升级到精确 #2→viewer 保存 403→归档后写入 409、精确引用仍可读。
- 编辑器提示的“重新加载服务器草稿”逻辑与精确修订语义保持 T010 冻结行为。

## 3. 修复过程中发现并修复的接线缺陷

以下缺陷由本轮真实浏览器证据暴露，不是历史证据改写：

1. Space 列表进入详情时未共享连接，详情页重新以无凭证服务加载并显示 401。现由 `WorkspaceSlot` 在列表/详情之间共享同一 `SpaceService` 实例。
2. 素材/复用内容连接对话框在连接后未关闭，遮罩拦截后续操作。现所有新接线在连接成功后关闭。
3. `ArchiveSpaceModal` 在早退之后调用 Hook，`isOpen` 从 false→true 触发 React #310 并白屏。现 Hook 在早退前调用并传 `active: isOpen`。
4. 素材创建/替换与 Snippet 创建未发送契约必填 `Idempotency-Key`，真实 Core 代理拒绝请求。现服务在调用方未提供时生成 `crypto.randomUUID()`。
5. 编辑器连接后，素材选择器与 Snippet 引用面板仍使用无凭证实例。现两者与编辑器共享同一组连接凭证。
6. 独立编辑器 401 早退分支未渲染连接对话框，点击“连接 Core API”无反应。现连接对话框在错误态与正常态均渲染。
7. Space 设置成功/412 提示被表示刷新 effect 清除；412 时整页 loading 还会卸载设置页。现静默刷新并保留提示。
8. 新建文档弹窗在关闭状态仍读取集合，真实模式产生无凭证悬挂请求。现仅在打开时读取并处理错误。
9. Snippet 库错误时同时渲染内联错误与共享拒绝态，出现两个“连接 Core API”入口。现共享拒绝态独占首次错误。
10. 演示模式路由未贯穿 Snippet 库→编辑器与返回路径。现保留 `?demo=fixture`。
11. 非 ASCII/空格项目名在 hash 中被百分号编码，刷新/深链无法按名称解析。现解析前 `decodeURIComponent`。
12. `HttpSpaceService.listSpaces` 的次级统计读取失败不会使可见 Space 列表失败；不可用计数显示“未提供”。

## 4. 验证命令与结果

完整 cwd、退出码与关键输出见 [P2-EXIT-remediation-commands.json](P2-EXIT-remediation-commands.json)。均在仓库根执行：

| 命令                                       | 退出码 | 结果                                                                                                                         |
| ------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `pnpm toolchain:check`                      | 0      | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TypeScript 5.9.3                                                                   |
| `pnpm lint`                                 | 0      | Prettier + tsc(checkJs) + gofmt/go vet 通过                                                                                  |
| `pnpm test`                                 | 0      | 根 Node 与 Go 测试通过                                                                                                       |
| `pnpm build`                                | 0      | admin-web、site-renderer、core-client、kdoc-tiptap、Go 构建通过                                                              |
| `pnpm validate-contracts`                   | 0      | OpenAPI 0.11.0、KDoc、Publication、Core Events、迁移与生成检查通过                                                            |
| `pnpm codegen:check`                        | 0      | 0.11.0 / 49 操作可复现                                                                                                       |
| `pnpm --dir apps/admin-web test`            | 0      | 126 pass / 0 fail（新增 4 项 HTTP 服务/失败路径测试）                                                                        |
| `node scripts/admin-editor-core.mjs`        | 0      | 22 段新增 S1～S4 PASS；990 次请求/响应按 OpenAPI 0.11.0 校验；无页面异常                                                     |
| `node scripts/admin-web-screenshots.mjs`    | 0      | 95 个 report 场景（90 个历史冻结 + 5 个新增 P2-EXIT 演示）；72 张编辑器截图；无页面异常                                       |
| `node docs/issues/evidence/P2-EXIT-remediation-audit.mjs` | 0 | 固定本修复基线；历史文件字节、90 个历史截图条目、15 份迁移与契约生成物保护通过 |

截图说明：脚本的 `P2-T015-` 前缀会重摄 4 张 T015 PNG 与 report 条目；运行 exit 0 后已 `git checkout --` 恢复这 4 张 PNG，并将 `report.json` 恢复为历史 90 条 + 5 条新增 P2-EXIT 条目（逐条断言历史条目未变）。真实态截图不复用于权限/并发证据；权限与并发由 Core 脚本的 401/403/412/409 断言证明。

## 5. 未验证项与已知限制

- 未推送、未合并、未部署；未启动 Phase 3；未调用外部执行模型。
- 本记录为**单独自审**，没有第二执行者独立审查。
- Space 访问策略切换与直接授权增删在真实模式禁用：`PermissionUpdate` 必填 `userId+role`，而契约没有成员名册；显式用户 ID 的可写路径仍在 T012 的成员与权限页。
- 文档归档在内容结构页禁用：归档按 Locale 由文档编辑器 `applyEditorialAction` 执行，内容结构页不做身份级归档；移除 membership 与归档的区别由 S2 真实证据与既有单测共同保证。
- 素材归档与素材引用聚合没有 OpenAPI 0.11.0 操作，界面显式标注未开放；不得把“未引用”当作“未聚合”的替代。
- Snippet 列表总数/状态/用法筛选在契约层不可用，库在载入页内派生并明确标注。
- 核心脚本曾在一次中间运行中遇到 T011 既有编辑器归档按钮被本地草稿恢复状态阻塞；已通过清理恢复缓存并强制重挂载编辑器稳定该段，最终连续运行 exit 0。该现象属既有演示恢复流程的状态耦合，不改变归档语义。
- 历史 T002/T004/T009/T010 的 Done 记录未回写；本修复证据是本轮新增的独立记录，不能替代重新门禁判定。

## 6. 结论

- S1～S4 的页面级真实 Core 接线、失败路径与浏览器证据已完成并通过最终验证。
- `P2-EXIT` **不标记 Done**，registry / GATES 保持 **Blocked / not_passed**；需按 [P2-EXIT 提示词](../handoffs/P2-EXIT-next-session.md) 重新逐条判定，只有退出标准 1 也 Pass 才可改判。
- 下一候选仅为重新判定 P2-EXIT；Phase 3 仍未启动。
