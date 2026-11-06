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

- 分支 `codex/phase-4-search` 现为 `c703e7b`：P2-T033/P2-T034 的编辑器与四端渲染交付已 ff 合并，工作区干净，`.zcode/` 已在本地 `.git/info/exclude`。
- `P4-T003-audit.mjs` 的 exit 0 已记录在 P4-T003 台账（其关闭时点）；在合并后的 tip 复跑会失败，因为冻结白名单不包含 P4-T003 之后的编辑器修复（`9902d6c`）与 P2-T034（`c703e7b`）。**不要为通过而放宽该历史审计。**
- 本项开工前新建 `docs/issues/evidence/P4-T004-audit.mjs`，以 `c703e7b` 为基线冻结启动状态（registry 只允许 P4-T004 漂移、迁移 27 份、OpenAPI 0.29.0 / 90 操作、共享渲染包与 P2-T034 交付物在位），并以其 exit 0 作为开工判定；台账双录（认领前通过、认领后按预期失败）。
- P4-T005 的读者搜索界面与 P4-T008 的首个文档闭环会复用 P2-T034 的共享渲染器与站点读者基线，因此本项从合并后的 tip 开工，避免后期再合并编辑器线。

## 分支

沿用 Phase 4 共享分支 `codex/phase-4-search`（P4-T001/P4-T002/P4-T003 已在其上完成，当前 tip `c703e7b` 含 P2-T033/P2-T034 编辑器交付）。不要新建分支，不要切回其它 phase 分支提交。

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
