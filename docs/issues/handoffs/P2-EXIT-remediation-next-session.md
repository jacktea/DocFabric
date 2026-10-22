# 下一会话提示词 — P2-EXIT 修复（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-EXIT 修复**，关闭 2026-10-22 门禁判定登记的补充验收项 S1～S4。沿用已授权共用分支 `codex/phase-2-editor-admin`；不新建逐项分支；不推送、合并、部署或派发外部执行模型；**不开启 Phase 3 任何工作**。

## 开工前必读

1. `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`。
2. [GATES.md](../GATES.md#p2-exit) 的 P2-EXIT 当前 **Blocked / not_passed** 记录与 [P2-EXIT 判定证据](../evidence/P2-EXIT.md)、[命令台账](../evidence/P2-EXIT-commands.json)。
3. `docs/design/decisions.md`（2026-10-17 冻结基线）、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
4. 本修复不新增产品规则；只把已批准的页面接到既有 OpenAPI 0.11.0 操作，并保留明确 fixture 演示入口。

## Git 基线与准入

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
node docs/issues/evidence/P2-T015-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD。`P2-EXIT` 当前为 `Blocked / not_passed`；`P2-T001`～`P2-T015` 仍为 Done，不因本修复改写其历史证据或重跑其固定审计（后序变更使其失效是预期行为）。本修复的变更单独记录新证据与审计。

## 修复范围（对应 P2-EXIT 补充验收项）

### S1 — Hub 真实 Core（归属 P2-T002）

- 现状：`apps/admin-web/src/App.tsx` 使用无凭证的 `defaultProjectService`；`DefaultProjectService` 的 HTTP 分支只在 `apiBaseUrl` 与 `bearerToken` 非空时启用，但没有任何 `setCredentials` 调用或 Hub 连接 UI。
- 目标：Hub 默认真实 Core 模式（可用 `?demo=fixture` 保留演示），增加共享 401/403 状态与连接对话框；项目列表、新建项目、进入项目分别走既有 `listProjects`/`createProject`/`getProject`。
- 组织枚举缺口：OpenAPI 0.11.0 没有组织列表操作。不得发明私有端点；连接对话框以**显式 Organization ID**（或可证明来自身份的同源配置）作为输入，并在 UI 如实说明。若必须扩展契约，按 AGENTS 暂停并报告，不绕过。
- 真实 Core 浏览器证据：连接 → 列表 == 契约读取；新建 → 行出现；进入项目 → 正确 projectId；401/403/404 不泄露无权限项目。

### S2 — Space 列表/概览/内容结构/设置/归档真实 Core（归属 P2-T004）

- 现状：`SpaceListView.tsx`/`SpaceDetailView.tsx` 默认 `DefaultSpaceService`；`spaceService.ts` 没有 HTTP 路径。T012 只让 Space 权限面板可连接 `HttpPermissionService`。
- 目标：新增 `HttpSpaceService`，只消费既有 OpenAPI 0.11.0 操作：`listSpaces`、`getSpace`、`createSpace`、`updateSpace`、`archiveSpace`、`listCollections`、`createCollection`、`updateCollection`、`getPermissions`（如权限 tab 需要）。接线列表、概览、内容结构、设置、归档；保留 `?demo=fixture`。
- 语义：同文档多 occurrence 不复制、Primary 0..1 可空、移除 membership ≠ 归档、Collection 无 ACL、归档冻结写、If-Match 412、同形 404、权限过滤。不得用 fixture 数字冒充真实统计。
- 真实 Core 浏览器证据：连接 → 列表/概览/结构/设置来自契约；新建空间/集合、改名、归档、412、viewer 403/掩码；空间归档后写拒绝。

### S3 — 素材库与素材选择器真实 Core（归属 P2-T009）

- 现状：`AssetManagementView.tsx`、`AssetPickerModal.tsx` 默认 `FixtureAssetService`；`HttpAssetService` 已存在但只被单测 mock 使用，真实 Core 脚本只直接调用契约。
- 目标：两个视图默认真实 Core（保留 demo 开关），增加共享 401/403 状态与连接对话框；编辑器在真实模式下打开素材选择器时必须使用同一个 HTTP 服务，避免把 fixture assetId 写进真实 KDoc。
- 真实 Core 浏览器证据：列表、默认 AltText 编辑、上传/替换生成不可变 v2、历史 v1 字节保留、选择器插入精确 assetId/version、viewer 403、412。

### S4 — 复用内容库与独立编辑器真实 Core（归属 P2-T010）

- 现状：`SnippetManagementView.tsx`、`SnippetEditorView.tsx` 默认 `FixtureSnippetService`；`HttpSnippetService` 只在 `DocumentEditor` 的 Properties/引用面板使用。
- 目标：库与独立编辑器默认真实 Core（保留 demo 开关），增加共享 401/403 状态与连接对话框；只消费既有 Snippet 10 个操作。
- 语义：只固定精确已批准修订、无 latest 浮动引用、显式升级只改消费者草稿并重新提审、批准不发布、归档冻结、精确修订不可变、viewer 403、412/409 前置条件。
- 真实 Core 浏览器证据：库列表 == 契约读取；独立编辑器保存/提审/批准/归档；消费者显式升级；无效/未批准修订 422；viewer 403。

## 非目标

- 不新增契约操作、Schema、迁移或生成物（S1 的组织枚举缺口如确需扩展，先暂停报告，不在本修复中擅自加）。
- 不实现 Phase 3 发布、Phase 4 搜索、Phase 5 FAQ、Phase 7 Team/OIDC、Phase 9 AI/协同。
- 不改写 `P2-T001`～`P2-T015` 的历史证据、固定审计或状态；不把 fixture 截图当作真实 Core 证据。
- 不推送、合并、部署；不调用外部执行模型。

## 验证与交付

- 根六项：`pnpm toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check`。
- `pnpm --dir apps/admin-web test`（新增服务/视图单测，覆盖 401/403/412/422、fixture 与 HTTP 同口径）。
- `node scripts/admin-editor-core.mjs`：为 S1～S4 增加真实 Core + Playwright 浏览器段；每个模块至少覆盖连接前 401、连接后真实读取、一个写操作、一个拒绝路径。总请求/响应仍按 OpenAPI 0.11.0 校验。
- `node scripts/admin-web-screenshots.mjs`：新增/更新对应 fixture 演示截图时保留历史冻结产物；真实态截图不得替代权限/并发证据。
- 新建 `docs/issues/evidence/P2-EXIT-remediation.md` 与命令台账；记录实际 cwd、命令、退出码、失败与修复、未验证项。
- 完成后先 Review，再单独自审（无第二执行者时注明“自审，非独立审查”），更新 `STATUS.md`、`registry.json` 与本修复证据；**不要**自行把 P2-EXIT 改回 Done，需重新执行 Gate 判定。

## 重新判定 P2-EXIT

S1～S4 全部完成并通过真实 Core 浏览器证据后，按 [P2-EXIT 提示词](P2-EXIT-next-session.md) 重新逐条判定。只有退出标准 1 也 Pass，才允许把 `P2-EXIT` 从 Blocked 改为 Done，并准备 Phase 3 首个交接；否则继续 Blocked 并登记剩余缺陷。
