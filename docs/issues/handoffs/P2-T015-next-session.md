# 下一会话提示词 — P2-T015（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T015 — 管理端文档闭环验收**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备 P2-EXIT 门禁判定的新会话提示词（P2-T015 是 Phase 2 最后一个 Issue，Done 后全部 15 项齐备），不自动执行 Gate 或其他 Backlog。

## Git 基线与准入

T014 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中。**以现场 HEAD 为新任务实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T014-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT 与 P2-T001～P2-T014 全部 Done（14 项 + 本项共 15/15）且前序 P2-T014 审计 exit 0 后才开始修改。开工后不改写或重跑 T014 历史审计；新建固定实际 HEAD 的 T015 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T015.md`、[GATES.md](../GATES.md) 的 [P2-EXIT](../GATES.md#p2-exit) 联合退出标准。
- 依赖证据：`docs/issues/evidence/P2-T001.md`～`P2-T014.md` 及各自 `-review.md`；重点 T014（概览聚合口径与偏差记录）、T013（共享状态/焦点/响应式基建）、T007/T008（自动保存与精确审阅语义）。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 关联原型：文档管理 `1bfebb39ecba44d7bc775b4dd6c84205`、文档编辑器 `2a1a373c9e1b44b6a5c595b7ebe21bdc`、响应式与共享交互状态 `6e31a1ecf5be41b091a4796604065458`。
- 既有交付全景（本任务是横向闭环验收，不新增业务能力）：T002 Shell/Hub、T003 文档管理（fixture 列表服务）、T004 空间四页、T005–T008 编辑器/自动保存/审阅（真实 HTTP 双服务）、T009 素材、T010 Snippet、T011 版本/设置、T012 成员与有效权限、T013 共享状态、T014 概览真实聚合（`overviewService`）。

## 细化与范围（Refinement Before Ready 后转为 execution）

T015 目前保持 `Planned / outline / owner=null / review=not_started`。先读全部依赖证据补齐规格，复核后 `Planned → Ready → In Progress`，登记 Owner 与实际 HEAD。

- **核心范围（以既有交付为准，验收而非新功能）**：
  1. 以真实 Core API 走通端到端闭环：登录连接 → Hub 进入项目 → 概览聚合 → 空间/文档创建 → 编辑保存（含 412 冲突不丢输入）→ 提审 → 精确修订审阅（批准/退回）→ 概览待审聚合联动。全程断言权限生效（administrator 写路径 + viewer 只读 403/过滤）。
  2. 已知口径缺口须如实处理：文档管理聚合列表（T003）当前为 fixture 服务——评估是否以既有 OpenAPI `listProjectDocuments` 补真实 HTTP 实现（参照 `overviewService`/`VersionManagementView` 双服务模式），或将 fixture 边界如实记录为限制；不得把 fixture 通过当成业务集成完成。
  3. 共享状态（T013）与概览聚合（T014）在闭环各环节的实际表现复核；键盘焦点与响应式三档沿用 `page.keyboard` 实测，不得只用截图替代功能验证。
  4. `scripts/admin-editor-core.mjs` 追加 T015 闭环段；`scripts/admin-editor-browser.mjs` always-capture 前缀届时为 `P2-T014-`，开工前确认 4 张 T014 截图在库后切到 `P2-T015-`。
- **业务不变量**：不引入新领域模型/新契约操作；WorkingCopy 保存不生成 Revision、批准不发布、归档冻结、权限过滤与同形 404 等冻结决议在闭环中逐项复核；仅本地提交。
- **注意**：闭环脚本使用一次性真实 PostgreSQL/RustFS/Core（沿用 `admin-editor-core.mjs` 基建）；闭环断言的项目 id 与前端 fixture 项目 id（`project-airplm`）一致是既有脚本的关键前提，勿破坏。

## 验证、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 专项：前端单测（如有新增逻辑）、`node scripts/admin-web-screenshots.mjs`、`node scripts/admin-editor-core.mjs`（含 T015 闭环段）、Headless Chrome 键盘/响应式断言。
- 审计：新建 `docs/issues/evidence/P2-T015-audit.mjs`，保护所有历史文件、迁移与截图；完成后先自审（单独自审，注明非独立审查）再转 Done，并准备 P2-EXIT 门禁判定提示词。
