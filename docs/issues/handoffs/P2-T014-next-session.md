# 下一会话提示词 — P2-T014（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T014 — Project Overview 与真实聚合**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务（P2-T015 或 P2-EXIT，按依赖判定）的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

T013 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中。**以现场 HEAD 为新任务实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T013-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT / P2-T003 / P2-T004 / P2-T011 均 Done（T005～T013 亦已 Done，可一并复核）且前序 P2-T013 审计 exit 0 后才开始修改。开工后不改写或重跑 T013 历史审计；新建固定实际 HEAD 的 T014 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T014.md`。
- `docs/issues/evidence/P2-T013.md`、`P2-T013-review.md`、`P2-T013-commands.json`。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 关联原型：项目总览，选定 ID `48767a8c08654052b7a7f1d3e6bee3e4`（本地语义修正版 `local-project-overview-reviewed.png`，含明确纠正：最多 3 个固定 Site、"发布站点"区域标题、查看全部入口、我的待审、内容治理入口；不显示 API 运行监控与全局 Published 状态）。逐卡核对聚合口径与未开放状态。
- 既有交付全景（本任务把锁定占位 WorkspaceSlot 的 overview 路由替换为真实聚合页）：T002 Shell/Hub、T003 文档管理（`documents/DocumentManagementView`、`DocumentTable`、状态机）、T004 空间四页（`spaces/SpaceListView` 及 Tab）、T005–T008 编辑器/自动保存/审阅（`editor/`、`editorService`、`EditorSession`）、T009 素材库（`assetService`）、T010 Snippet（`snippetService`）、T011 版本/设置（`projectAdminService`）、T012 成员与有效权限（`permissionService`）、T013 共享状态/焦点/响应式（`components/common/` 的 `ListStates`/`OverlayDialog`/`dialogA11y`——**聚合页的加载/空/错/鉴权态与弹窗必须复用这套公共实现，不得再手写**）。
- 前端测试与验证基建：`pnpm --dir apps/admin-web test`（107 项）、`scripts/admin-web-screenshots.mjs`（静态场景 + `scripts/admin-editor-browser.mjs` Playwright 场景，always-capture 前缀现为 `P2-T013-`，开工前确认 T013 的 5 张截图已在库，再把前缀切到 `P2-T014-`）、`scripts/admin-editor-core.mjs`（真实 Core 384 次契约校验交换）。
- 既有模式：数据真实化参考 `VersionManagementView`（Fixture/HTTP 双服务 + `?demo=fixture`）与 `MembersPermissionsView`（连接 Core API 对话框）；概览聚合优先复用既有 service，不新造契约。

## 细化与范围

T014 目前保持 `Planned / outline / owner=null / review=not_started`。读取依赖证据并完成 Refinement Before Ready，补齐实际模块/接口、权限/失败/状态验收和命令；复核后才转为 `execution`，`Planned → Ready → In Progress`，登记 Owner 和实际 HEAD。

- **核心实现范围（以已批准设计与既有页面为准细化）**：
  1. Project Overview 真实聚合：替换 `WorkspaceSlot` 的 `SHELL_LOCKED` 锁定占位（保留其为占位的设计来源声明移入证据，不在页面保留假数据）。按状态矩阵"Project总览"行装配：最多 3 个固定 Site（V1 站点模块未开放——用明确"未开放"状态，不用伪数据）、我的待审（来自真实审阅数据/审阅 service 的待审集合）、内容治理入口（Phase 8 未开放则显式占位）、查看全部入口。
  2. 聚合口径：只聚合已冻结能力（文档/FAQ/API/素材/复用内容/空间/版本/成员各计数与待审摘要），Collection 无 ACL、Publication 状态属于 Site 的冻结决议不受影响；不显示 API 运行监控、全局 Published 内容状态。
  3. 共享状态接入：加载骨架/首个空态/错误重试/403 拒绝态一律用 T013 公共组件；键盘焦点与响应式三档随页面实测（T013 已有基建直接沿用）。
  4. 与真实交互的交汇：真实 Core 路径验证聚合数据（403/404/412/网络错误如实呈现），`scripts/admin-editor-core.mjs` 追加段。
- **业务不变量**：
  - 不引入新领域模型/新契约操作；聚合来自既有 OpenAPI 0.11.0 操作，缺口径的卡片如实"未开放"，不发明统计。
  - 键盘/焦点/响应式必须真实浏览器实测（Headless Chrome 断言）。
  - 仅做本地提交，不推送、不合并、不部署、不跨 Issue 执行。
- **注意**：`WorkspaceSlot` 的 overview 占位含 `SHELL_LOCKED` 声明与若干冻结标注，替换时保留 P0-T016 冻结约束的证据链接（证据文档），并确认没有测试/审计脚本断言该占位文本必须存在（`state-matrix-invariants.test.ts`、`hub-and-shell-invariants.test.ts` 与审计脚本白名单需同步核对）。

## 验证、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 专项测试：前端单测（聚合口径纯函数、未开放状态不伪数据断言）、真实 Core 集成（`scripts/admin-editor-core.mjs` 追加段）、Headless Chrome 自动化与键盘焦点断言（沿用 `scripts/admin-editor-browser.mjs`，键盘用 `page.keyboard` 实测 Tab/Esc，截图沿用 always-capture 前缀机制）。
- 审计检查：新建 `docs/issues/evidence/P2-T014-audit.mjs`，保护所有历史文件、迁移与截图。
- 完成后先进行自审（单独自审，非独立审查），再转为 Done，并准备下一候选交接。
