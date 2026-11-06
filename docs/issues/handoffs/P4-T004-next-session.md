# 下一会话提示词 — P4-T004（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T004 — 读者 Publication 索引与切换**。本提示词在用户授权后执行；一次只完成 `P4-T004` 一项任务，不自动遍历 Phase 4 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 27 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（Phase 4 与冻结规则 9）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit`。
2. 读取本项与前置：[P4-T004 规格](../phase-4/P4-T004.md)、[P4-T001 规格](../phase-4/P4-T001.md) 与其 [证据](../evidence/P4-T001.md)、[P4-T002 规格](../phase-4/P4-T002.md) 与其 [证据](../evidence/P4-T002.md)、[P4-T003 规格](../phase-4/P4-T003.md) 与其 [证据](../evidence/P4-T003.md)/[自审](../evidence/P4-T003-review.md)。
3. **必读实现契约**：
   - [ADR-030](../../adr/ADR-030-search-projection-isolation.md)（读者投影隔离、无 spaceId、按 publicationId 切换与隔离）。
   - `packages/search-projection-schema/manifest.json` — 读者侧 `delivery.indexWrite.reader`、`queryEntry.httpContract`（待在 P4-T004/P4-T005 中推进）。
   - `reader-document.schema.json`、`fixtures/` 中读者侧用例。
   - `backend/internal/search/`（读者索引身份 `docfabric_reader_v1`）。
4. 先现场检查 Git 状态并复跑本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-T004-audit.mjs
```

`P4-T004-audit.mjs` **exit 0 才可开工**。认领后 registry 推进会使它按预期失败（冻结基线行为，参见台账的双录惯例）；开工判定用**认领前**的那次运行，并在台账中如实登记两次。

### 2026-11-06 基线更新（P2-T034 合并后）

- 分支 `codex/phase-4-search` 现为 `6d843ec`（P2 交付 `c703e7b` 已 ff 合并，随后是集成记录）：P2-T033/P2-T034 的编辑器与四端渲染交付已进入本线，工作区干净，`.zcode/` 已在本地 `.git/info/exclude`。
- `P4-T003-audit.mjs` 的 exit 0 已记录在 P4-T003 台账（其关闭时点）；在合并后的 tip 复跑会失败，因为冻结白名单不包含 P4-T003 之后的编辑器修复（`9902d6c`）与 P2-T034（`c703e7b`）。**不要为通过而放宽该历史审计。**
- 本项开工前新建 `docs/issues/evidence/P4-T004-audit.mjs`，以开工现场 HEAD 为基线（至少包含 `6d843ec`，通常为本提示词的后续提交），冻结启动状态（registry 只允许 P4-T004 漂移、迁移 27 份、OpenAPI 0.29.0 / 90 操作、共享渲染包与 P2-T034 交付物在位），并以其 exit 0 作为开工判定；台账双录（认领前通过、认领后按预期失败）。
- P4-T005 的读者搜索界面与 P4-T008 的首个文档闭环会复用 P2-T034 的共享渲染器与站点读者基线，因此本项从合并后的 tip 开工，避免后期再合并编辑器线。

## 开工顺序（新会话）

1. 现场核验：`git status --short --branch`、`git rev-parse HEAD`、`git log -4 --oneline`；期望分支 `codex/phase-4-search`，HEAD 为 `6d843ec` 或其后继，工作区干净。
2. 按上节读规格、契约与前置证据；**不要**把已过期的 `P4-T003-audit.mjs` 当作本项门槛，也不要用放宽白名单的方式让它变绿。
3. 细化本项：把 `docs/issues/phase-4/P4-T004.md` 从 outline 改成 execution——写清正式文件、读者文档字段来源、事件到 site/publication 的定位、幂等/重试/失败语义、逐项验收与命令；同步 registry 后从 Planned 转 Ready。
4. 新建 `docs/issues/evidence/P4-T004-audit.mjs`，以开工现场 HEAD 为基线（至少包含 `6d843ec`），冻结启动状态（registry 只允许 P4-T004 漂移；27 份迁移；OpenAPI 0.29.0 / 90 操作；共享渲染包与 P2-T034 交付物在位），先跑 **exit 0** 并登记台账。
5. 实现顺序建议：读者文档 Schema/`indexId` additive + ADR-030 addendum → `backend/internal/search` 读者文档构建与索引写入 → `backend/internal/worker` 消费者与路由 → 单元/集成测试 → 真实栈脚本与证据。
6. 验证与收尾：`pnpm lint` / `pnpm test` / `pnpm build` / `pnpm validate-contracts`、`go test ./...`，以及真实 PostgreSQL + RustFS + Meilisearch + Core + Worker 集成；更新 Issue 执行记录、registry、`STATUS.md`、evidence 与 commands ledger；自审后再标记 Done。

## 已核实的实现事实（避免重复踩坑）

- 读者索引 uid `docfabric_reader_v1`；逻辑键 `rdr:<siteId>:<publicationId>:<documentId>:<locale>`；正文/标题/路由/精确修订取自 `publications.manifest`（JSONB）；入口 gate 为 `sites.current_publication_id` + `site_activation_heads.build_id` 属于该 Publication 的成功构建。
- Meilisearch 主键值不允许 `:`（P4-T002 已实证）：预计需要给 reader schema 增加可选 `indexId` 双射（`rdr-<len>-...`）、把 manifest 的 `primaryKey` 改为 `indexId`，并在 ADR-030 追加 addendum；`documentKey` 逻辑身份保持字节不变。
- 触发事件只有 `publication_activation`（`publication-activate` / `publication-auto-activate`）、`publication_rollback`、`site_deactivation`；其余候选/无关事件确认但零写入。
- 合同文本写 `sites.serving_state='active'`，实际列值为 `'serving'` / `'deactivated'`；按实际词汇实现并在 ADR/manifest 更正，不能按 `'active'` 查询。
- 幂等收件箱可复用 `search_projection_inbox`，consumer 用新 id（如 `reader-search-projection-v1`）；若确需新迁移，必须同步 manifest、迁移计数与审计。
- 本项不交付查询 API/页面（P4-T005）、指标（P4-T006）、系统重建矩阵（P4-T007）；预期 OpenAPI 0.29.0 / 90 与 27 份迁移不变。

## 分支

沿用 Phase 4 共享分支 `codex/phase-4-search`（P4-T001/P4-T002/P4-T003 已在其上完成，当前 tip `6d843ec` 含 P2-T033/P2-T034 编辑器交付）。不要新建分支，不要切回其它 phase 分支提交。

## 任务边界（严格）

- 交付：读者 Publication 索引与切换。按精确站点 Publication 建立读者投影，与激活/回滚关联当前查询上下文。草稿/未激活候选绝不进入当前读者结果；激活/回滚后不会读到混合 Publication，失败保留有效上下文。
- 不交付：读者侧公开搜索 API 与交互页面（P4-T005）、指标口径实现（P4-T006）、系统性重建/重试矩阵（P4-T007）。
- 保持管理端与读者端的物理隔离，不破坏已有管理端搜索功能。

## 必须保持的产品语义

1. 读者侧索引 `docfabric_reader_v1` 物理隔离。
2. 读者文档不含 `spaceId` 或编校态，仅索引 Active Publication 包含的内容。
3. 激活/回滚严格原子生效，绝不读到混合版本内容。
4. 浏览器端不得直接访问搜索引擎（保持 `browserAccess.direct = false`）。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-T004-audit.mjs` exit 0。
- [ ] 读者索引与切换功能完备，草稿/未激活候选不泄露。
- [ ] 激活与回滚上下文一致，无混合版本。
- [ ] 全量根命令与 smoke 测试全部通过。
- [ ] 未 push/merge/deploy；未启动后续任务。
