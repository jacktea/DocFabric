# P2-T105 Handoff — next candidate

- 生成时间：2026-11-29
- 基线分支与提交：`codex/document-import-export`（当前包含 `P2-T103` 与 `P2-T104` 本地未提交改动；基线提交为 `1ba95fec`）
- 下一待执行任务：**[`P2-T105`](../phase-2/P2-T105.md)**（Typst PDF 出版引擎与 `worker` 离线容器升级），当前在 [registry.json](../registry.json) 处于 **`Ready`** 状态，等待新会话用户授权启动

## 1. 当前进度摘要

- **`P2-T103` 已完成（`Done` / `self_review_passed`）**：OpenAPI `0.88.0` / 迁移 `0066` / Codegen / 协议 fixtures / 7 个 Core 处理器 501 最小接线，证据 [P2-T103.md](../evidence/P2-T103.md)。
- **`P2-T104` 已完成（`Done` / `self_review_passed`）**：纯 Go 导出转换引擎落地于 `backend/internal/transfer/...`，证据 [P2-T104.md](../evidence/P2-T104.md)：
  - `backend/internal/transfer/`（`bundle.go`、`resolver.go`、`filename.go`）：存储解耦的 `ExportBundle` / `ExportNode` / `ExportAsset` / `ResolvedBlock` 领域模型、实时权限裁剪与可读子文档上浮、空目录剪枝、跨平台 120 字符清洗与同层去重、`snippetRef` 精确已批准修订展开与防环上限、`documentRef` 无权中性占位、`documentLink` 同包映射。
  - `backend/internal/transfer/markdown/`：全 20 类 KDoc 块 + 全 inline marks 序列化，单篇无图 `.md` / 含图或整库 `.zip`。
  - `backend/internal/transfer/docx/`：纯 Go 7 部件 OOXML `.docx` 生成器 + 基础 LaTeX → OMML 转换器及降级告警。
  - 验证：`go vet ./internal/transfer/...`、`go test -v -count=1 ./internal/transfer/...` 与根级 `pnpm lint && pnpm test && pnpm build` 全部 exit `0`。

## 2. 关键设计与代码锚点

- **复用 `P2-T104` 既有导出引擎（禁止重复造树/解析器）**
  - `backend/internal/transfer/bundle.go` & `resolver.go`：`ExportBundle`、`ExportNode`（含 `OrderedDocs`、`Children`、`ResolvedBlocks`、`HeadingAnchors`、`LinkTargets`）、`BuildSingleDocumentBundle`、`BuildSpaceBundle`、`ExportAsset`、`WarningCodes()`。
  - Typst 生成器应直接消费 `transfer.ExportBundle` 与 `transfer.ResolvedBlock`，复用已完成权限裁剪、`snippetRef`/`documentRef` 静态展开、资源去重与 `documentLink` 集合判断的结果。
- **设计依据与契约锚点**
  - [ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md) D1、D4
  - [document-import-export-spec.md](../../design/document-import-export-spec.md) §2.4、§2.5
  - [document-import-export-plan.md](../../plans/document-import-export-plan.md) §1、§4（`P2-T105` 行）、§5（Typst 离线确定性风险）
  - `api/openapi.yaml`：`PdfOptions`、`PdfPaperSize`、`ExportWarningCode`（含 `math_degraded` / `image_unavailable` 等）、`ExportRendererUnavailableProblem`（`503 EXPORT_RENDERER_UNAVAILABLE`）
- **容器与 Worker 配置锚点**
  - `deploy/docker/backend.Dockerfile`：保持 `server` 目标为 `gcr.io/distroless/static-debian12`（零 shell / 零 `typst`）；仅将 `worker` 目标升级为固定摘要的 `debian:bookworm-slim`（uid `65532`），在构建期校验 SHA-256 安装静态 `typst` CLI、内置 Noto Sans/Serif CJK + 等宽字体与离线 `mitex` 包缓存（`TYPST_PACKAGE_CACHE_PATH`）。
  - `deploy/compose.yaml` 与 `backend/internal/worker/config.go`：新增 `DOCFABRIC_TYPST_BIN`、`DOCFABRIC_TYPST_FONT_DIR`、`DOCFABRIC_TYPST_PACKAGE_CACHE`、`DOCFABRIC_EXPORT_TIMEOUT`（默认 `5m`）。

## 3. 非目标边界（Non-goals for P2-T105）

- 不改 `api/openapi.yaml`、`api/PROTOCOL.md`、任何 fixtures 或生成物。
- 不在本任务中开放自定义 Typst 模板代码编辑能力。
- 不在本任务中接入 Core HTTP Handler（`POST /documents/{documentId}/export*`、`POST /spaces/{spaceId}/export-jobs`）、Worker `transfer.job.v1` 队列消费或 Admin-Web UI（分归 `P2-T106` 与 `P2-T107`）。
- 严禁把 `typst` 或 shell 装进 `docfabric-server` 镜像；严禁自动开始 `P2-T106` 或 `git push`。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T105 为 Ready、依赖 P2-T103 为 Done，且 P2-T104 已 Done）
2. docs/issues/phase-2/P2-T105.md 与 docs/issues/handoffs/P2-T105-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D1、D4）、docs/design/document-import-export-spec.md（§2.4、§2.5）、docs/plans/document-import-export-plan.md（§1、§4、§5）
4. backend/internal/transfer/bundle.go、backend/internal/transfer/resolver.go 与 api/openapi.yaml 中的 PdfOptions / ExportRendererUnavailableProblem
5. deploy/docker/backend.Dockerfile、deploy/compose.yaml 与 backend/internal/worker/config.go

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T105「Typst PDF 出版引擎与 worker 离线容器升级」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T105.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 新增 backend/internal/transfer/typst/（generator.go、template.typ、compiler.go、math.go 及单测）：直接消费 transfer.ExportBundle，覆盖全 20 类 KDoc 块与 inline marks（Typst 特殊字符严格转义防注入）、支持 PdfOptions（paperSize、封面/Logo/副标题、页眉页脚与第 X 页/共 Y 页、章节自动编号、真实页码 #outline() 与 PDF 书签、按树深度偏置标题层级、同册跨文档 documentLink 转为内部锚点 #link(<...>) 跳转）、集成离线 mitex 与复杂公式安全降级告警（math_degraded）；
3. 实现沙箱化 typst compile 调用器（临时目录 --root 隔离、--font-path、TYPST_PACKAGE_CACHE_PATH、超时控制、缺失二进制时返回可识别 ErrRendererUnavailable 对应 EXPORT_RENDERER_UNAVAILABLE）；
4. 仅升级 deploy/docker/backend.Dockerfile 的 worker 目标为固定摘要 debian:bookworm-slim（uid 65532，构建期 SHA-256 校验安装 typst、Noto CJK/等宽字体与离线 mitex），保持 server 目标 distroless/static-debian12 零改动；同步 deploy/compose.yaml 与 backend/internal/worker/config.go（DOCFABRIC_TYPST_BIN / DOCFABRIC_TYPST_FONT_DIR / DOCFABRIC_TYPST_PACKAGE_CACHE / DOCFABRIC_EXPORT_TIMEOUT）；
5. 运行 `cd backend && go test -v ./internal/transfer/typst/... ./internal/worker/...`、Dockerfile 双目标构建与断网 PDF 编译验证，以及根级 `pnpm lint && pnpm test && pnpm build`（PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin）；如本地环境缺工具或网络条件受限无法实测部分项，必须如实记录为未验证；
6. 按 Review → 自审 → Done 收口，同步 P2-T105 Execution Record、registry.json、docs/issues/evidence/P2-T105.md，并生成 P2-T106-next-session.md（保持 P2-T106 为 Planned/待 P2-T105 完成后的 Ready 状态并等待授权，不自动开工、不 push）。
```
