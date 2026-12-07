# Next Session Handoff — P2-T133（独立可集成文档对比包 `@docfabric/kdoc-diff`）

- Created: 2026-12-07
- Target Issue: [`P2-T133`](../phase-2/P2-T133.md)（Phase 2 / `P2-E29`，当前状态 **`Ready`**，待用户明确授权启动）
- Development Branch: `codex/embeddable-editor-and-diff`（已合入 `P2-T132` 交付，本地未 push）
- Upstream Baseline: `P2-T132` Done / `self_review_passed`（证据 [`P2-T132.md`](../evidence/P2-T132.md)）；OpenAPI `0.95.0`（266 操作）、数据库迁移 `0002`（140 表 / 42 `z_core_change`）。

## 1. 当前进度摘要

- **`P2-T132` 已完成并收口**：
  - 在 `@docfabric/kdoc-renderer` 落地了零 React、零 Tiptap 编辑运行时、零 `@docfabric/ui` 依赖的共享纯逻辑底座：
    - `htmlToKdoc`、`kdocToHtml`、`kdocToHtmlAsync`、`kdocToHtmlDetailedAsync` 与 9 类结构化 `KdocHtmlImportWarning`（含纯 TS HTML 解析器 `htmlParser.ts` 与 `P2-E28` 同源嵌套展平 `nestingNormalize.ts`）；
    - 统一 `KdocResourceAdapter` 与三大内置策略工厂（`createHostUploadResourceAdapter` 含并发去重/`AbortSignal`/`release()`、`createExternalUrlResourceAdapter`、`createInlineBase64ResourceAdapter` 2 MiB 光栅限制防 SVG）及 `createResourceAdapterFromPreviewHost` 桥接；
    - `@docfabric/kdoc-renderer` 与 `@docfabric/kdoc-editor` 均已支持双轨图片模式（默认 `asset-only` 不变，外部集成支持 `external-allowed`），且负例测试已实证 `scripts/kdoc-validator.mjs` 与 `backend/internal/kdoc` 依然拒绝无 `assetId` 的纯 `src` 图片。
  - 根级 `validate-contracts` / `codegen:check` / `lint` / `test` / `build` 全部 exit `0`。

## 2. 本项（`P2-T133`）代码与契约锚点

- 共享编解码与资源底座（直接消费）：
  - `packages/kdoc-renderer/src/htmlCodec.ts`（`htmlToKdoc`, `kdocToHtml`, `kdocToHtmlAsync`, `KdocHtmlImportWarning`）
  - `packages/kdoc-renderer/src/resourceAdapter.ts`（`KdocResourceAdapter`, `createExternalUrlResourceAdapter`, `createInlineBase64ResourceAdapter`, `createHostUploadResourceAdapter`, `createResourceAdapterFromPreviewHost`）
  - `packages/kdoc-renderer/src/index.ts`（及子路径 `@docfabric/kdoc-renderer/html`、`@docfabric/kdoc-renderer/resource`）
- 待迁入 `@docfabric/kdoc-diff` 的既有权威实现（之后在 `kdoc-editor` 保留薄重导出）：
  - `packages/kdoc-editor/src/core/diff.ts`
  - `packages/kdoc-editor/src/core/diffRender.ts`
  - `packages/kdoc-editor/src/core/kdocToMarkdown.ts`
  - `packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx`
- 既有测试参考（迁移后须保持零回归）：
  - `packages/kdoc-editor/tests/core/diff.test.ts`
  - `packages/kdoc-editor/tests/core/diffRender.test.ts`
  - `packages/kdoc-editor/tests/core/diffStyles.test.ts`
  - `packages/kdoc-editor/tests/core/kdocToMarkdown.test.ts`
  - `packages/kdoc-editor/tests/react/kdocDiffView.test.ts`
- `admin-web` 边界检查参考（本项不动 `admin-web`，但可参照其检查规则）：
  - `apps/admin-web/scripts/check-ui-boundaries.mjs`

## 3. 核心规则与非目标边界

- **依赖红线**：`packages/kdoc-diff` 必须严禁依赖 `@tiptap/react`、`@tiptap/pm`、`@docfabric/ui`、Tailwind 运行时、`apps/admin-web` 或 `window.location`；`react`/`react-dom` 声明为可选 `peerDependencies: ">=18.2.0 <20"`，且 `./core` 子路径必须可在纯 Node（无 DOM / 无 React）环境独立运行。
- **子路径与形态**：导出 `.`（React `KdocDiffView`）、`./core`（纯逻辑 Diff/HTML 渲染与 `normalizeDiffInput`）、`./vanilla`（`mountKdocDiff`）、`./web-component`（`<kdoc-diff>` Shadow DOM 隔离）与 `./styles.css`（`--kdoc-diff-*` 令牌回退 `--console-*` 与独立亮/暗色板）。
- **向后兼容**：`@docfabric/kdoc-editor/core` 与 `@docfabric/kdoc-editor/react` 保留指向 `@docfabric/kdoc-diff` 的薄重导出，确保 `apps/admin-web` 在 `P2-T136` 迁移前零破坏。
- **非目标**：本任务不改造 `apps/admin-web` 业务页面（归 `P2-T136`）、不实现 `ClassicToolbar` / `<kdoc-editor>`（归 `P2-T134`～`P2-T135`）、不修改后端代码/OpenAPI/数据库迁移。
- **注意 `scripts/toolchain.mjs`**：新增 workspace 包 `packages/kdoc-diff` 时，须确保 `package.json` 具备完整 `lint` / `format` / `build` / `test` 脚本，并同步 `pnpm-workspace.yaml`（如使用通配符 `packages/*` 则核验构建顺序 `kdoc-renderer` / `kdoc-tiptap` → `kdoc-diff` → `kdoc-editor`）。

## 4. 下一会话可直接复制使用的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/embeddable-editor-and-diff 上认领并完成 P2-T133（独立可集成文档对比包 @docfabric/kdoc-diff）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T133-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T133.md
- 架构与规格：docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md §D1/§D5、docs/design/embeddable-editor-and-standalone-diff-spec.md §2/§6/§7、docs/plans/embeddable-editor-and-diff-plan.md

执行要求：
1. 确认当前处于特性分支 codex/embeddable-editor-and-diff，保留全部已有交付，不要 push。
2. 新建 workspace 包 packages/kdoc-diff（含 package.json、tsconfig.json、README.md、src/core/、src/react/、src/vanilla/、src/web-component/、src/styles.css、tests/）：
   - 将 packages/kdoc-editor 中的 diff.ts / diffRender.ts / kdocToMarkdown.ts 与 KdocDiffView 迁移至 @docfabric/kdoc-diff，剥离 @docfabric/ui 与 KdocPreviewHost 强制依赖；
   - 新增 normalizeDiffInput(side, options) 支持 kdoc / tiptap / html（调用 @docfabric/kdoc-renderer 的 htmlToKdoc 并透传 onImportWarnings）及向后兼容 { label, blocks }；
   - diffRender 接入统一 KdocResourceAdapter（支持外部图片 URL / Base64 直显与旧版 resolveAssets / previewHost 兼容）；
   - 交付 ./core（零 React 纯 TS）、.（React）、./vanilla（mountKdocDiff）、./web-component（<kdoc-diff> Shadow DOM 隔离）与自包含 ./styles.css；
   - 在 @docfabric/kdoc-editor/core 与 @docfabric/kdoc-editor/react 保留薄重导出，确保现有测试与 admin-web 零破坏。
3. 严禁修改 apps/admin-web 业务页面、后端代码、OpenAPI 或数据库迁移；新增 packages/kdoc-diff/tests/boundary.test.ts 静态锁死零 @tiptap/react/@tiptap/pm/@docfabric/ui/apps/admin-web/window.location 依赖。
4. 运行 packages/kdoc-diff 独立 lint/test/build、kdoc-editor 与 admin-web 对比回归测试及根级 validate-contracts / codegen:check / lint / test / build（全 exit 0）；完成自审复核，更新 P2-T133 Execution Record、evidence/P2-T133.md、registry.json、STATUS.md 快照，将 P2-T134 标为 Ready 并生成 docs/issues/handoffs/P2-T134-next-session.md（不自动开工 P2-T134）。
```
