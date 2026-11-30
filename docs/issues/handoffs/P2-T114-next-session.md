# P2-T114 Handoff — next candidate

- 生成时间：2026-11-30
- 基线分支与提交：`codex/document-import-export`，`P2-T112` 已收口（`37b8b300`）；本项为用户直报**插入任务**，交付顺序在 `P2-T113` 之前（registry 已让 `P2-T113` 依赖本项）
- 下一待执行任务：**[`P2-T114`](../phase-2/P2-T114.md)**（导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- `P2-E24` 阶段 1（`P2-T103`～`P2-T108`）与阶段 2 前四项（`P2-T109`～`P2-T112`）全部 `Done` / `self_review_passed`；`P2-T113`（阶段 2 联合验收）为 `Ready`，本项收口后顺延执行。
- 用户以两份实测 PDF 样张（中文《整洁架构》19 页 / 英文 Clean Architecture 22 页）直报三类问题，本项一次性收口：排版偏密、**文内锚点链接不可点击**、模板硬编码中文。

## 2. 关键设计与代码锚点

- **文内锚点失效根因（已定位，直接照此修）**
  - 编辑器文内链接 = `link` mark 且 `href = "#<blockId>"`：`packages/kdoc-editor/src/core/blockHighlight.ts:92`（`href === '#' + targetId`）、`snippetCopy.ts:415,441`（`#` 前缀内部锚点重写）。
  - Typst 生成器 `case "link"` 只放行 `isSafeExternalHref`（http/https/mailto，`backend/internal/transfer/typst/generator.go:949-953` 与 `:1095-1100`），`#` 锚点被整体丢弃 → 纯文本不可点。
  - 文档间 `documentLink` 正常路径可复用：`LookupLinkTarget`/`resolveLinkLabel`/`blockLabel`/`claimLabel`（`generator.go:954-962,968-1007`）、`transfer.ResolvedBlock` 直连块索引 `directBlock`（`generator.go:98-100,981-995`）、块标签落点 `generator.go:389`（heading）与 `:610-613`（`#metadata("blk") <blk-…>` 锚点）。
  - **硬约束**：只对「目标块标签已在本次导出声明」的锚点生成 `#link(<…>)`，否则降级纯文本；typst 对未知 label 是编译错误，悬空 label 会毁掉整本导出。
- **排版参数位置**：`template.typ:177-178`（字号/leading/spacing/justify）、`:208`（H1 后间距）、`:220-223`（页边距）；实测基线距用 `pdftotext -bbox-layout` 量化（当前 14.13pt / 10pt = 1.41×，目标 ≥1.5×）。
- **locale 文案位置**：`template.typ:282`（页脚「第 X 页 / 共 Y 页」）、`:289`（目录标题「目录」）；生成器已持有 bundle locale 可透传。
- **字体事实**：思源黑体 = Noto Sans CJK SC（Adobe/Google 同源字体两个发布名），worker 镜像 `fonts-noto-cjk` 已含思源黑体/思源宋体 .ttc、DejaVu、JetBrains Mono；新增字体 = 放进 `DOCFABRIC_TYPST_FONT_DIR`（`--font-path`）+ 模板 family 名，无需改代码；验证用 `typst fonts` 与编译告警。
- **验证钩子**：`typst_test.go` 的 `TestRealTypstCompileIfAvailable`（宿主有 typst 即跑）与 `DOCFABRIC_TYPST_DUMP_DIR`（导出生成的 .typ 源码）；注解断言用 `mutool show` / `qpdf` 检查 GoTo/`/Dest`。
- **回归面**：文档间 `documentLink` 内跳、TOC 页码、PDF 书签树、`X-DocFabric-Export-Warnings`；Markdown/docx 引擎对 `#` 锚点的行为只需核对不劣化（`markdown/export.go:493` 附近）。

## 3. 非目标边界（Non-goals for P2-T114）

- 零契约变更：不改 `api/openapi.yaml`、fixtures、生成物、迁移与 `DOCFABRIC_TYPST_*` 配置面。
- 不改 Core/Worker 业务逻辑与导入链路；不重排 Admin UI。
- 内容侧 underline 收敛属编校治理，不在本项（可在交付回复给用户建议）。
- 未获授权不得 `git push` 或自动开启 `P2-T113`。

## 4. 收尾与本地提交要求（必须遵守，用户 2026-11-29/11-30 明确）

- 任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：
  - `git add` 范围 = 本任务代码 + `docs/issues/phase-2/P2-T114.md` Execution Record + `docs/issues/evidence/P2-T114.md` + 下一任务 handoff + `registry.json` + `STATUS.md` 快照条目 + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行（共享台账无法切分时可单独 docs 提交并注明）；
  - 提交信息用 `feat(p2-t114): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
  - 交付回复中报告 commit SHA（含 handoff 提交）与下一任务启动提示词。
- 生成 `P2-T113-next-session.md` 更新或后续 handoff 时，必须把同样的「任务完成后本地提交本次任务代码」要求写入其启动提示词，保证该规则随 handoff 逐任务传播。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T114 为 Ready，依赖 P2-T104 与 P2-T105 均已 Done；注意本项插入在 P2-T113 之前）
2. docs/issues/phase-2/P2-T114.md 与 docs/issues/handoffs/P2-T114-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D1、D4）、docs/design/document-import-export-spec.md（§2 导出格式矩阵与告警）、docs/plans/document-import-export-plan.md（§1、§4）
4. backend/internal/transfer/typst/generator.go（:949-962 link 分支、:968-1007 resolveLinkLabel、:98-100/981-995 directBlock 索引）、backend/internal/transfer/typst/template.typ（:177-178 排版参数、:208、:282、:289）、backend/internal/transfer/resolver.go（:353-376 recordDocumentLink）
5. packages/kdoc-editor/src/core/blockHighlight.ts:90-92 与 snippetCopy.ts（确认 href="#<blockId>" 约定）

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T114「导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案」（用户直报：文内链接不可点击、排版偏密、英文 PDF 出现中文页脚/目录标题）。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T114.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 修复文内锚点：link mark 的 href 以 # 开头时映射为同文档内部跳转，仅当目标块标签已在本次导出声明（复用 directBlock/claimLabel 判定）才生成 #link(<…>)，否则降级纯文本；绝不产生悬空 label（typst 编译错误）；文档间 documentLink 跳转不回归；
3. 排版调优：justify: true、leading 0.85~0.9em、spacing 1.2em、正文 10.5pt 或边距 22mm（拍板其一）、H1 后间距 0.6em、可选 cjk-latin-spacing auto；用 pdftotext -bbox-layout 实测基线距 ≥1.5×字号、每行 ≤44 汉字；
4. locale 文案：英文页脚 Page X of Y、目录标题 Contents，中文不回归；字体栈黑体/宋体二选一拍板并记录（思源黑体=Noto Sans CJK SC 事实写入模板注释或 ADR-061 增补）；核对 Markdown/docx 引擎对 # 锚点不劣化；
5. 验证：真实 typst 编译（中/英 × 单篇/整库矩阵，宿主或 worker 容器均可，可用 DOCFABRIC_TYPST_DUMP_DIR 与 mutool/qpdf 断言内部跳转注解）、go test ./internal/transfer/...（PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin）与根级 validate-contracts/codegen:check/lint/test/build 全 exit 0；环境不可用项如实记录为未验证；
6. 任务完成后本地提交本次任务的代码（硬性要求）：按任务范围 git add（本任务代码 + P2-T114 Issue Execution Record + evidence + registry.json + STATUS.md 快照条目 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 feat(p2-t114): ... 风格提交并在正文记录验证命令与退出码；绝不 git add -A，不 push、不合并；提交后 git status 必须干净，并在交付回复中报告 commit SHA；
7. 按 Review → 自审 → Done 收口，同步 P2-T114 Execution Record、registry.json、docs/issues/evidence/P2-T114.md，并更新 P2-T113 的交接（其启动提示词必须同样包含「任务完成后本地提交本次任务代码」要求；保持 P2-T113 Ready 待授权，不自动开工、不 push）。
```
