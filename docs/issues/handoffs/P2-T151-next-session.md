# P2-T151 交接提示词 — Phase 2：PDF 导出分文档隔离、有界自动降级引擎、引擎中立告警契约与故障注入验收

- 生成时间：2026-12-18
- 前置已完成任务：[`P2-T150`](../phase-2/P2-T150.md)（**Done / `self_review_passed`** 自审，无独立第二执行者），证据 [`P2-T150.md`](../evidence/P2-T150.md)
- 分支与基线：`codex/p2-t150-pdf-export-robustness`（基于 `main@6ba9acb76d3182ae5ce286a53bf76ba5ddf4adc2`；仅本地，未 push、未合并、未打 tag）
- 下一优先候选：[`P2-T151`](../phase-2/P2-T151.md)（当前已在 [`registry.json`](../registry.json) 解锁为 `Ready`，未认领；**等待用户明确调度授权后再开工**）

---

## 1. P2-T150 进度摘要

- 已完成 `P2-E32` Phase 1 的零契约、零迁移 PDF 安全生成加固与门禁基线：
  1. [`backend/internal/transfer/typst/generator.go`](../../../backend/internal/transfer/typst/generator.go)：收口 `writeBracketBlock` 覆盖全部 10 类容器；保留合法段尾 `#linebreak();` 并清理非法控制字符与无效 UTF-8；修补行首 `"1. "` 有序列表误转义（含换行后与相邻拆分节点）；修复 `table.header` 跨边界 `rowspan` 裁剪与碰撞 `colspan` 截断；抑制 `table.header` 内部重复 `<blk-...>` 标签并对对齐 `collectDirectBlockIDs`；将 `"columns"` 补入 `isLabelledBlockType` 并排除非 `column` 子块；实现非破坏性导出内存态深嵌套展平 `normalizeResolvedBlocksForExport`；升级 `prepareSandboxAsset` 对全部 `bundle.Assets`、`MermaidRenders`、`Drawings` 与封面资源做魔数嗅探、编码完整性校验、WebP 重编 PNG（失败绝不放行坏字节）及扩展名修正。
  2. [`backend/internal/transfer/typst/template.typ`](../../../backend/internal/transfer/typst/template.typ)：为 `df-figure` 与 `df-cover-image-frame` 增加 `calc.max(24pt, ...)` 最小宽度下限。
  3. [`backend/internal/transfer/typst/compiler.go`](../../../backend/internal/transfer/typst/compiler.go) 与 [`backend/internal/worker/transfer_jobs.go`](../../../backend/internal/worker/transfer_jobs.go)：定义 `typst.ErrRenderFailed`，在 `classifyTransferError` 映射为 `ErrorCodeRenderFailed` + `retryable = false`。
  4. 测试与门禁：新增 [`invariant_test.go`](../../../backend/internal/transfer/typst/invariant_test.go)（`< 1ms` Typst 词法/防注入/标签闭包/禁止重复表头标签扫描器）、[`fuzz_test.go`](../../../backend/internal/transfer/typst/fuzz_test.go)（`FuzzTypstGenerate` 30s 跑完 21,254 次执行 0 失败；40 篇混合文档真实 `typst compile` 属性测试通过）及 8 项 [`typst_test.go`](../../../backend/internal/transfer/typst/typst_test.go) 回归测试 + [`transfer_jobs_test.go`](../../../backend/internal/worker/transfer_jobs_test.go) `TestClassifyTransferError`。
  5. 全部要求门禁以退出码 `0` 通过（`go test -v -count=1 ./internal/transfer/... ./internal/worker/...`、`go test -fuzz=FuzzTypstGenerate -fuzztime=30s`、`pnpm lint && pnpm test && pnpm build`、`node --test scripts/architecture-invariants.test.mjs`）；零 OpenAPI/数据库迁移/前端变更。

---

## 2. 代码、文档与契约锚点

| 锚点 | 说明 |
| :--- | :--- |
| [`docs/design/pdf-export-robustness-spec.md`](../../design/pdf-export-robustness-spec.md) | 完整规格：Phase 2 详见 `Implementation Decisions` #8～#10 与 `Testing Decisions` 接缝 2、3、4 |
| [`docs/issues/phase-2/P2-T151.md`](../phase-2/P2-T151.md) | 下一阶段执行规格（已解锁 `Ready`，未认领） |
| [`backend/internal/transfer/typst/generator.go`](../../../backend/internal/transfer/typst/generator.go) | 已完成安全闭合原语、表格裁剪、标签对齐、深嵌套展平与媒体预检；Phase 2 将在此基础上拆分 `docs/<idx>_<id>.typ`、统一 `/` 根路径与收集 `lineRange -> blockIdx` |
| [`backend/internal/transfer/typst/compiler.go`](../../../backend/internal/transfer/typst/compiler.go) | `ErrRenderFailed`、`ErrCompileTimeout`、`ErrRendererUnavailable` 与沙箱编译入口；Phase 2 将引入 `compileSession`、`probe_stubs.typ` 与有界降级引擎 |
| [`backend/internal/transfer/typst/invariant_test.go`](../../../backend/internal/transfer/typst/invariant_test.go) · [`fuzz_test.go`](../../../backend/internal/transfer/typst/fuzz_test.go) | Phase 1 已就绪的词法不变式与 Fuzz 门禁；Phase 2 拆分 `docs/*.typ` 时须同步确保 `SourcePackage` 与全部分片文件满足不变式与 `CombinedTypst()` 平滑测试适配 |
| [`backend/internal/worker/transfer_jobs.go`](../../../backend/internal/worker/transfer_jobs.go) | 异步导出执行与错误分类；Phase 2 核查结构化诊断日志（`documentId` / `blockIdx` 入 `slog.Warn`）与通用防泄露告警透传 |
| [`api/openapi.yaml`](../../../api/openapi.yaml) · `apps/admin-web/src/services/transferService.ts` · `apps/admin-web/src/components/transfer/transferLabels.ts` | Phase 2 须增量新增引擎中立枚举 `render_block_degraded` / `render_document_degraded` 并全栈 codegen/UI 同步（禁用 `typst_*` 命名与暴露内部术语） |

---

## 3. 非目标与红线边界（不可违反）

- 不在 OpenAPI `PdfOptions` 中对外暴露 `strictMode`（仅 Go 内部 `typst.Options.StrictMode` 供内部回归/Fuzz 强制零降级验证使用）。
- 不新增任何 PostgreSQL 迁移；不改动 `docfabric-server` distroless 镜像；不重开历史 `P2-EXIT` 或 `P8-EXIT`。
- 任何降级与探测（含文档级纯文本安全降级）严格基于权限裁剪后的 `ResolvedBlocks`，**绝不泄露**无权文档、`documentRef` 无权目标、未批准修订或缺失语种的内容与标题；作者侧 `ExportWarning.message` 与降级 `#df-card` 严禁暴露 `Typst` / `AST` / `S3` / 沙箱文件路径等内部技术细节。
- 不删除合法段尾 `hardBreak`；未经用户明确授权，不执行 `git push`、合并主干、打 tag 或生产部署。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作（当前分支 codex/p2-t150-pdf-export-robustness）。先按 docs/README.md 的分层阅读协议阅读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P2-T150/P2-T151 条目、docs/issues/phase-2/P2-T151.md、docs/issues/evidence/P2-T150.md、docs/issues/handoffs/P2-T151-next-session.md 与 docs/design/pdf-export-robustness-spec.md。

背景：P2-E32 Phase 1（P2-T150）已收口为 Done / self_review_passed（自审，仅本地分支未 push/合并）：generator.go 已收口安全闭合原语 writeBracketBlock、保留合法段尾 #linebreak();、修复行首 1. 转义、修复 table.header rowspan/colspan 裁剪与重复表头内标签抑制、对齐 columns 锚点、实现内存态深嵌套展平与全媒体预检降级；template.typ 已为 df-figure/df-cover-image-frame 加最小宽度下限；compiler.go/worker/transfer_jobs.go 已落地 ErrRenderFailed -> retryable=false；invariant_test.go、fuzz_test.go（30s 21,254 execs 0 失败）、40 篇多文档真编译属性测试与全仓门禁均已通过。P2-T151 已在 registry.json 解锁为 Ready（未认领）。本机 Go 命令须前置 PATH="$HOME/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local（Go 1.25.5），本机已安装 typst 0.15.1 且 mitex 0.2.7 缓存于用户缓存目录。

请先确认用户已明确调度执行 P2-T151 后再认领开工（登记 Owner、Baseline、status=In Progress），一次只完成 P2-T151：
1) 依据 ADR-008 增量扩展 api/openapi.yaml 的 ExportWarningCode（render_block_degraded / render_document_degraded，严禁 typst_* 命名且不在 PdfOptions 暴露 strictMode），同步 api/fixtures/cases.json、codegen 与 apps/admin-web transferService.ts / transferLabels.ts。
2) 按文档拆分 docs/<idx>_<sanitizedDocId>.typ（显式 #import "/template.typ": * 与按需 mitex、记录 lineRange -> blockIdx），所有资源改用 / 根路径，树骨架与去重 #pdf.attach 保留在 main.typ，提供 CombinedTypst() 等 helper 平滑迁移既有测试。
3) 实现共享沙箱 compileSession（唯一顶层 timeout、Step 0 空壳剥离坏封面、Step 1 完整 stack trace + 带 probe_stubs.typ 的安全二分、Step 2 O(1) 块级降级并原位保留 <blk-...> -> 基于权限裁剪后 ResolvedBlocks 的文档级纯文本安全降级、Step 3 预算 min(remaining,90s)/15s/16轮 与坏文档熔断 min(20,max(5,totalDocs/10))），并在 Worker slog.Warn 记录详细诊断而 ExportWarning 仅返回通用防泄露摘要。
4) 补全 220+ 篇大空间多故障注入、熔断、严格模式、权限/Locale/Approved 不变量真编译验收测试，跑通 validate-contracts、codegen:check、core:integration、worker:smoke、go test、Fuzz、lint/test/build 与 architecture-invariants，按 Review -> 自审 -> Done 收口。
```
