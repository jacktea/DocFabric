# P2-E35 批次收口交接说明

- Epic: [`P2-E35`](../phase-2/README.md#p2-e35)（`P2-T164`～`P2-T168` 全部 **Done / `self_review_passed`（自审）**）
- Branch: `codex/kdoc-sdk-extraction`（基于 `main@586f528c` / `v1.0.12`，本地提交完备，未 push / 未合并 `main` / 未打 tag / 未发布 npm 或 Go tag）
- Date: 2026-12-21
- ADR / Spec / Plan:
  - [`ADR-081`](../../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)
  - [`reusable-kdoc-transfer-and-editor-sdk-spec.md`](../../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)
  - [`reusable-kdoc-transfer-and-editor-sdk-plan.md`](../../plans/reusable-kdoc-transfer-and-editor-sdk-plan.md)

## 1. 批次完成总览

| Issue | 主题 | 状态 | 证据 |
| --- | --- | --- | --- |
| `P2-T164` | PR 0：工具链升级至 Go `1.27.5`（`go 1.27.0`）与 Docker 构建基线同步 | `Done` / `self_review_passed`（自审） | [`P2-T164.md`](../evidence/P2-T164.md) |
| `P2-T165` | PR 1：`schema.gen.go` 职责拆分与 `backend/internal/transfer` 剥离 `coreapi` 依赖 | `Done` / `self_review_passed`（自审） | [`P2-T165.md`](../evidence/P2-T165.md) |
| `P2-T166` | PR 2：独立 Go 子模块 `pkg/go.mod` 与工程链条适配、`pkg/kdoc` 迁移及 `ExtractIndex` / `ApplyBlockOps` | `Done` / `self_review_passed`（自审） | [`P2-T166.md`](../evidence/P2-T166.md) |
| `P2-T167` | PR 3：`pkg/transfer` 迁移、`kdoc://` Markdown 双向映射与跨平台 Typst 加固 | `Done` / `self_review_passed`（自审） | [`P2-T167.md`](../evidence/P2-T167.md) |
| `P2-T168` | PR 4：前端编辑器/Diff SDK 独立打包、桌面增强与 `@docfabric/kdoc-diff` 块级可视化合并 | `Done` / `self_review_passed`（自审） | [`P2-T168.md`](../evidence/P2-T168.md) |

## 2. 交付与关键锚点

- **Go 共享子模块 `github.com/jacktea/DocFabric/pkg`**（`pkg/go.mod`、`go.work`、`CGO_ENABLED=0` 全绿、零 PG/sql/S3/HTTP/`coreapi`/`oapi-codegen`/`nullable` 依赖）：
  - `pkg/kdoc/`：`Document`/`Block` 别名、纯 KDoc V1 `schema.gen.go`、`ExtractIndex`（被 `backend/internal/search/text.go` 反向复用）、分层 `ApplyBlockOps`。
  - `pkg/transfer/`：完整保留多文档导出、`Resolver`/`MermaidResolver`/`DrawingResolver`/`CollectUniqueMermaidDiagrams`、`docx`/`epub`/`nativepkg`/`.dfpkg`/`typst`/`markdown`（`BlockIDFilter`、`UseKDocURIs`、`kdoc://doc|asset` 双向映射与 `docfabric://asset` 解析兼容、跨平台 `sandboxEnvForOS` 与 `FontPaths`/`PackageCacheDir`）。
- **前端 SDK 5 包 + 可选单包 Bundle**：
  - `packages/kdoc-{markdown,tiptap,renderer,diff,editor}`：均已补齐 `"files": ["dist", "README.md"]`、展平 `@import` 的 `dist/styles.css`（及 `kdoc-editor/dist/theme.css`）与随包携带的 20 个 KaTeX `.woff2` 字体文件；`kdoc-renderer` 已补声明 runtime 依赖 `mermaid: "12.4.0"`。
  - `scripts/build-kdoc-styles.mjs` 与 `scripts/pack-editor-sdk.mjs`（根命令 `pnpm pack:editor-sdk [--bundle]`）生成零 `workspace:*` 离线 `.tgz` 与 `manifest.json`。
  - 图片协议白名单：`allowLoopbackHttp`（仅 `localhost`/`127.0.0.1`/`[::1]`/`::1`）与 `allowedImageSchemes`（强制拦截 `javascript:`/`vbscript:`/`file:`）贯穿 `kdoc-renderer`/`kdoc-editor`/`kdoc-diff`。
  - 编辑器桌面增强：`replaceDocument(next, { preserveSelection, addToHistory, emitUpdate })`、`scrollToBlock(blockId, { highlightMs })`、`ignoredShortcuts` 与去重 `onHostShortcut`（覆盖 `Mod-k`、`extensions.ts`、`ClassicToolbar.tsx`）。
  - Diff 合并能力：`mode?: "review" | "merge"`（默认 `"review"`）、`decisions`、`onDecisionChange` 与纯函数 `mergeKdocDiff`（通过 KDoc V1 强校验与 ID/occurrenceId 去重）。
- **未改动红线**：`api/openapi.yaml`（`0.108.0` / `331` 操作）、`backend/migrations/0001..0019`、`packages/kdoc-schema/schema.json`、`apps/admin-web` 默认交互行为及历史 Gate（`P0-EXIT`～`P8-EXIT`）全部保持不变。

## 3. 下一阶段待调度事项（未经授权不自动执行）

1. **分支集成与发布动作（需用户明确授权）**：
   - 将 `codex/kdoc-sdk-extraction` 推送远程 / 提 PR / 合并 `main` 并核验远程 GitHub Actions；
   - 按需打 Go 子模块 tag `pkg/v0.x.y`；
   - 按需发布 5 个 `@docfabric/kdoc-*` 前端包至私有 npm Registry（或向外部宿主分发 `pnpm pack:editor-sdk --bundle` 产物）；
   - 在真实 Windows/Linux 桌面 WebView2/WKWebView 与真实自定义协议处理器（如 Gota `mygo://`）中端到端复核 Typst 子进程与图片解码。
2. **DocFabric 自身演进下一优先批次**：`v1.2-B` 企业身份与细粒度安全（尚未立项，见 [`P8-E11-closeout-next-session.md`](P8-E11-closeout-next-session.md)）；`P9-E01`（Yjs 实时协同）继续维持 `Deferred`。

## 4. 可直接复制的下一会话启动提示词

```text
DocFabric 的 P2-E35（P2-T164～P2-T168，ADR-081）已在分支 codex/kdoc-sdk-extraction 全部本地完成并自审收口（Done / self_review_passed），尚未 push、合并 main 或打 tag。

请先按 AGENTS.md 读取：
1. AGENTS.md、STATUS.md
2. docs/issues/handoffs/P2-E35-closeout-next-session.md
3. docs/issues/evidence/P2-T168.md

在获得我的明确授权前，请勿执行 git push、合并、打 tag、发布 npm 或启动新批次；先汇报当前分支提交历史与可选下一步（① 合并 codex/kdoc-sdk-extraction 至 main 并跑 CI / 发布 pkg/v0.1.0 或前端 SDK 包；② 立项 DocFabric v1.2-B 企业身份与细粒度安全；③ 在外部消费方 gota 仓库联调复用 pkg 与 @docfabric/kdoc-editor-bundle）。
```

## 5. 代码审查整改（2026-12-21 追加）

- 双轴审查发现已整改：`mergeKdocDiff` 无条件 KDoc V1 校验并移除规格外 options；`safeImageSrc` 复用 `isSafeRenderImageSrc` 策略；`allowedImageSchemes` 仅硬拦截 `javascript:`/`vbscript:`/`file:`；`<kdoc-diff>`/`<kdoc-editor>` 补齐 `allowed-image-schemes` 等观测属性；`pkg/kdoc` 重复逻辑收敛；`scripts/pack-editor-sdk.mjs` 拆分为 `scripts/editor-sdk/`；ADR-081/实施计划/registry/STATUS 状态漂移已修正。
- 证据边界：Docker 构建、`pnpm core:integration`、仓库外 Vite+Playwright 冒烟历史仅有叙述性记录，现按**未验证**处理；本次整改实际执行的 lint/test/build 与打包复验见 [`P2-E35-review-fixes.md`](../evidence/P2-E35-review-fixes.md)。
- 未改写历史：`P2-T164`/`P2-T165` 仍同处提交 `d9372c91`；下一候选 `v1.2-B` 尚未立项，仍待用户调度。
