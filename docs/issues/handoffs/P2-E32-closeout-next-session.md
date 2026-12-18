# P2-E32 批次收口交接 — PDF 导出链路鲁棒性增强与故障隔离（P2-T150 & P2-T151）

- 生成时间：2026-12-18
- 已完成任务：
  - [`P2-T150`](../phase-2/P2-T150.md)（Phase 1：**Done / `self_review_passed`** 自审 · [`evidence/P2-T150.md`](../evidence/P2-T150.md)）
  - [`P2-T151`](../phase-2/P2-T151.md)（Phase 2：**Done / `self_review_passed`** 自审 · [`evidence/P2-T151.md`](../evidence/P2-T151.md)）
- 分支与基线：`codex/p2-t150-pdf-export-robustness`（基于 `main@6ba9acb76d3182ae5ce286a53bf76ba5ddf4adc2`；**仅本地工作区/分支，未执行 `git push`、合并主干或打 tag**）
- 下一动作：Epic `P2-E32` 规划的两阶段均已本地完成并经自审与全仓门禁验证。下一步等待用户审查差异、授权推送/合并分支，或另行调度其他独立 Backlog 任务（不自动认领其他 `Planned` / `Ready` 条目）。

---

## 1. P2-E32 批次进度摘要

- **Phase 1（`P2-T150`）**：完成零契约/零迁移的 PDF 安全生成加固，包括统一 `writeBracketBlock` 闭合原语、保留合法段尾 `#linebreak();`、修复行首有序列表转义、`table.header` 跨边界 `rowspan`/`colspan` 裁剪与重复表头内 `<blk-...>` 抑制、非破坏性内存态深嵌套展平、全媒体魔数/结构预检降级、`template.typ` 最小宽度下限、`ErrRenderFailed` 非重试分类，以及词法不变式/Fuzz/40 篇多文档真编译属性测试。
- **Phase 2（`P2-T151`）**：
  1. **契约与前端全栈对齐**：[`api/openapi.yaml`](../../../api/openapi.yaml) 在 `ExportWarningCode` 增量新增引擎中立值 `render_block_degraded` 与 `render_document_degraded`（保持 `info.version: 0.104.0`、零 DB 迁移、`PdfOptions` 不暴露 `strictMode`），同步刷新 `cases.json`、Go/TS Codegen 及 `apps/admin-web`（`transferService.ts` / `transferLabels.ts` 穷尽文案且零暴露 `Typst`/`AST`/`Schema` 术语）。
  2. **按文档分片与 `/` 根路径规范**：[`generator.go`](../../../backend/internal/transfer/typst/generator.go) 将多文档正文拆分至 `docs/<idx>_<sanitizedDocId>.typ`（显式 `#import "/template.typ": *`、按需 `@preview/mitex:0.2.7`、`BlockLineRange` 行号索引），全包资源切换为 `/` 根路径，树骨架与全库去重 `#pdf.attach(...)` 保留在 `main.typ`，并暴露 `SourcePackage.CombinedTypst()` helper。
  3. **共享沙箱 `compileSession` 与有界降级引擎**：[`compiler.go`](../../../backend/internal/transfer/typst/compiler.go) 实现单一顶层 timeout 控制的共享 `tmpDir` 沙箱、Fast Path 守卫（`StrictMode`/`ErrCompileTimeout`/`ErrRendererUnavailable`）、Step 0 空壳剥离坏封面、Step 1 `human` stderr 栈追踪 + 带 `probe_stubs.typ` 防假阳性二分、Step 2 `lineRange -> blockIdx` 块级安全降级（原位保留 `<blk-...>`）与基于权限裁剪后 `ResolvedBlocks` 的文档级纯文本安全降级、Step 3 `min(remaining, 90s)` / `15s` / `16` 轮预算及 `min(20, max(5, totalDocs/10))` 坏文档熔断，并在 [`transfer_jobs.go`](../../../backend/internal/worker/transfer_jobs.go) 通过 `slog.Warn` 记录内部详细诊断而对作者侧保持防泄露通用摘要。
  4. **大空间验收与全仓门禁通过**：[`robustness_isolation_test.go`](../../../backend/internal/transfer/typst/robustness_isolation_test.go) 与 [`transfer_jobs_test.go`](../../../backend/internal/worker/transfer_jobs_test.go) 覆盖 225 篇多故障注入真实 `typst compile`、熔断、严格模式、权限/Locale/Approved 不变量及 Worker DB 闭环；全部 Go 测试、30s Fuzz（22,679 execs 0 失败）、`validate-contracts`、`codegen:check`、`core:integration`、`worker:smoke`、`lint`/`test`/`build` 与 `architecture-invariants.test.mjs` 均已通过。

---

## 2. 关键代码、契约与文档锚点

| 锚点 | 说明 |
| :--- | :--- |
| [`docs/design/pdf-export-robustness-spec.md`](../../design/pdf-export-robustness-spec.md) | 架构设计与验收规格（当前状态 `Done`） |
| [`docs/issues/evidence/P2-T150.md`](../evidence/P2-T150.md) · [`docs/issues/evidence/P2-T151.md`](../evidence/P2-T151.md) | Phase 1 / Phase 2 完整实现决策与门禁验证台账 |
| [`api/openapi.yaml`](../../../api/openapi.yaml) · [`api/fixtures/cases.json`](../../../api/fixtures/cases.json) | `ExportWarningCode`（`render_block_degraded` / `render_document_degraded`）与响应夹具 |
| [`apps/admin-web/src/services/transferService.ts`](../../../apps/admin-web/src/services/transferService.ts) · [`transferLabels.ts`](../../../apps/admin-web/src/components/transfer/transferLabels.ts) | Admin Web 告警解析白名单与作者侧脱敏文案 |
| [`backend/internal/transfer/typst/generator.go`](../../../backend/internal/transfer/typst/generator.go) | 分文档拆分、`BlockLineRange`、`/` 根路径与块/文档安全降级生成器 |
| [`backend/internal/transfer/typst/compiler.go`](../../../backend/internal/transfer/typst/compiler.go) | 共享沙箱 `compileSession`、Step 0~3 有界降级与熔断控制 |
| [`backend/internal/worker/transfer_jobs.go`](../../../backend/internal/worker/transfer_jobs.go) | `slog.Warn` 结构化诊断与 `ErrRenderFailed` 非重试防泄露分类 |
| [`backend/internal/transfer/typst/robustness_isolation_test.go`](../../../backend/internal/transfer/typst/robustness_isolation_test.go) | 225 篇多故障注入、熔断、严格模式与权限/Locale/Approved 不变量验收测试 |

---

## 3. 非目标与审查边界

- 本次收口仍保持本地未提交/未推送状态（分支 `codex/p2-t150-pdf-export-robustness`）；未经用户明确授权，**不得**执行 `git push`、合并到 `main`、打 tag 或生产发布。
- 本次复核为单一执行模型的自审（`self_review_passed`）；如需独立第二方审查（例如使用独立评审会话审核 `git diff main...HEAD`）后再合并，可直接使用下方提示词。
- 不得把 `P2-E32` 之外的 `Planned` / `Ready` 任务（如 `P8-E10`）当成自动续跑目标。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作（当前分支 codex/p2-t150-pdf-export-robustness，基于 main@6ba9acb76d3182ae5ce286a53bf76ba5ddf4adc2，目前仅本地改动未 push/合并）。

请先阅读 AGENTS.md、STATUS.md、docs/issues/registry.json 中 P2-T150/P2-T151 条目、docs/issues/evidence/P2-T150.md、docs/issues/evidence/P2-T151.md 与 docs/issues/handoffs/P2-E32-closeout-next-session.md：
1) P2-E32（P2-T150 + P2-T151）已在本地完成并标为 Done / self_review_passed（自审），未做独立第二方审查，也未提交/推送或合并主干。
2) 若我本次明确指令执行“独立复核 / 提交 / 合入 main”中的哪一项，请仅按我的明确指令执行：先核对 git status 与完整 diff（重点审查 ADR-008/010/061 边界与作者 UI 防泄露），再根据授权决定是否整理提交、复跑门禁或合入主干；未经明确授权不要 push 或自动认领 Backlog 其他任务。
```
