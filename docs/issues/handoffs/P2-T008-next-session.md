# 下一会话提示词 — P2-T008（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T008 — 精确修订审阅与差异**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

T007 Review 候选 `7880573`，自审修复 `ea950ec49398781468733a82947e7157fa21a606`；随后有 Done/证据/本交接关闭提交。**以现场 HEAD 为新任务实际基线**，不把早期候选当作开工 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T007-audit.mjs
```

确认分支正确、保护已有修改、固定实际 HEAD，且 P1-EXIT / P2-T005 和当前 T006/T007 均 Done，前序审计 exit 0 后才修改。开工后不改写或重跑 T007 历史审计；新建固定实际 HEAD 的 T008 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T008.md`。
- `docs/issues/evidence/P2-T007.md`、`P2-T007-review.md`、`P2-T007-commands.json`；P2-T005 / T006 与 P1-EXIT 的交付和复核证据。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md` 和 `screens/document-editor-v2.md`。原型 `8dc9c4d65ee340aaa13d9ce165f2ce5e`（修订审阅与差异）、`2a1a373c9e1b44b6a5c595b7ebe21bdc`（编辑器）及纠正。
- `api/openapi.yaml` 0.11.0、`api/PROTOCOL.md`、ADR-015/016/017/018/019，WorkingCopy/Revision/Editorial 与权限契约。
- `apps/admin-web/src/components/editor/`、`src/editor/`、`src/services/editorService.ts`、`src/fixtures/editorFixture.ts`、`src/tests/`；`scripts/admin-editor-core.mjs` 和 `scripts/admin-editor-browser.mjs`。

T005 已有确认后保存→冻结精确 Revision→submit、只读历史；T006 已有 Properties、合法引用和 Locale 切换（追加 Locale 变体仍因正式契约缺口暂停）。T007 已有 1200ms 串行自动保存、离线重连/重入恢复、同批准基准双栏块/行差异、显式完整替换、代际和迟到响应保护。缓存按服务/Organization/Project/principal/Document/Locale 隔离，各页 writer、每次写入独立 entryId；未消费的其他页缓存保留。T007 的 WorkingCopy 比较不等于完整 Revision 审阅。

## 细化与范围

T008 保持 Planned / outline / owner=null / review=not_started。读取依赖证据并完成 Refinement Before Ready，补齐实际模块/接口、权限/失败/状态验收和命令；复核后才 execution、Planned → Ready → In Progress，登记 Owner 和实际 HEAD。

只实现提审、历史、只读修订差异、批准/退回与过期审核状态。审核固定 Document+Locale+不可变 Revision，不把当前 WorkingCopy 当作审核目标，后续草稿编辑不能改变审核快照。批准不发布，不改变 Site Active Publication；WorkingCopy 保存不生成 Revision。使用正式 actions、独立 draft/editorial ETag 与幂等键；无权和过期上下文拒绝且保留输入。不得破坏 T007 缓存/同基准比较/并发/二次丢弃确认；不实现站点发布、AI/实时协同，不补造缺失契约。

## 验证、自审与本地提交

根六项 `pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`；专项 `pnpm --dir apps/admin-web test`、`node scripts/admin-editor-core.mjs`、`node scripts/admin-web-screenshots.mjs`，加 T008 固定基线审计。实测精确目标、后续草稿变化、过期审核、权限拒绝、批准不发布、幂等重试，以及加载/空/错/只读/键盘焦点/响应式。真实 Core 业务验收与 fixture 视觉证据分开；39 张前序 + 5 张 T007 图片与历史 report 不覆盖。

记录 cwd、命令、退出码、失败/未验证项和证据。实现完成先 Review 并本地候选提交，再单独自审（明确“自审，非独立审查”）；通过后 Done，同步 Issue Execution Record、registry、STATUS，必要时同步 ADR/fixture。只准备下一任务提示词，不自动启动。
