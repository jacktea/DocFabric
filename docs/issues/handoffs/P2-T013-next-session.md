# 下一会话提示词 — P2-T013（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T013 — 共享状态、键盘焦点与响应式**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

T012 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中。**以现场 HEAD 为新任务实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T012-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT / P2-T002 均 Done（T005～T012 亦已 Done，可一并复核）且前序 P2-T012 审计 exit 0 后才开始修改。开工后不改写或重跑 T012 历史审计；新建固定实际 HEAD 的 T013 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T013.md`。
- `docs/issues/evidence/P2-T012.md`、`P2-T012-review.md`、`P2-T012-commands.json`。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 关联原型：响应式与共享交互状态，选定 ID `6e31a1ecf5be41b091a4796604065458`（含明确纠正）。逐页核对共享状态（加载/空/错/鉴权）在各已交付页面的现状与差距。
- 既有交付全景（本任务为横向整合，不新增业务能力）：T002 Shell/Hub、T003 文档管理、T004 空间四页、T005–T008 编辑器/自动保存/审阅、T009 素材库、T010 Snippet、T011 版本/设置、T012 成员与有效权限（`services/permissionService.ts`、`components/members/`）。
- 前端测试与验证基建：`pnpm --dir apps/admin-web test`（97 项）、`scripts/admin-web-screenshots.mjs`（静态场景 + `scripts/admin-editor-browser.mjs` Playwright 场景，always-capture 前缀现为 `P2-T012-`，开工前确认 T012 的 7 张截图已在库，再把前缀切到 `P2-T013-`）、`scripts/admin-editor-core.mjs`（真实 Core 376 次契约校验交换）。
- 既有模式：各视图的 loading/error/连接 Core API 对话框（如 `components/versions/VersionManagementView.tsx` 的 `CoreConnectDialog`）、`EditorDialog` 焦点恢复、`aria-*` 状态区。

## 细化与范围

T013 目前保持 `Planned / outline / owner=null / review=not_started`。读取依赖证据并完成 Refinement Before Ready，补齐实际模块/接口、权限/失败/状态验收和命令；复核后才转为 `execution`，`Planned → Ready → In Progress`，登记 Owner 和实际 HEAD。

- **核心实现范围（以已批准设计与既有页面为准细化）**：
  1. 共享状态组件：各模块复用的加载/首个空态/无结果/错误重试/鉴权拒绝展示，收敛为公共实现并随已交付页面接入（不重写业务逻辑，不做视觉重设计）。
  2. 对话框与键盘焦点：Tab 顺序、焦点锁定（focus trap）、Esc 关闭、关闭后焦点恢复、报错与字段的 aria 关联——以 `EditorDialog` 为基础核实所有弹窗（新建/编辑/确认/连接）实测可达。
  3. 响应式：≥1280 / 1024 / ≤768 三档实测；密集表格（文档列表、版本注册表、权限矩阵、授权表）在窄屏保持可访问（横向滚动或合理降列），不允许单字竖排。
  4. 与真实交互的交汇：共享状态在真实 Core 路径下验证（403/404/412/网络错误如实呈现），不以静态原型代替。
- **业务不变量**：
  - 不引入新领域模型/新契约操作；Shell 导航、Project 内无组织切换器等冻结决议不受影响。
  - 键盘/焦点/响应式必须真实浏览器实测（Headless Chrome 断言），截图不能证明焦点路径。
  - 仅做本地提交，不推送、不合并、不部署、不跨 Issue 执行。

## 验证、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 专项测试：前端单测（共享状态渲染矩阵、焦点工具函数、响应式断言）、真实 Core 集成（如涉及错误路径在 `scripts/admin-editor-core.mjs` 追加段）、Headless Chrome 自动化与键盘焦点断言（沿用 `scripts/admin-editor-browser.mjs`，键盘用 `page.keyboard` 实测 Tab/Esc，截图沿用 always-capture 前缀机制）。
- 审计检查：新建 `docs/issues/evidence/P2-T013-audit.mjs`，保护所有历史文件、迁移与截图。
- 完成后先进行自审（单独自审，非独立审查），再转为 Done，并准备 P2-T014 交接。
