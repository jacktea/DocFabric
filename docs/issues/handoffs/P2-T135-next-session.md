# P2-T135 Next-Session Handoff — 可嵌入 `@docfabric/kdoc-editor` 去耦合与跨框架适配（`mountKdocEditor` & `<kdoc-editor>`）

- **当前状态**：`P2-T134` 已完成（`Done` / `self_review_passed`），交接基线处于分支 `codex/embeddable-editor-and-diff` @ `b44f26804e9ab708c023cb4062f8f0aaacf6fd7b`（保留工作区既有 `P2-T132`、`P2-T133` 与 `P2-T134` 未提交改动，未 push）。
- **下一候选任务**：[`P2-T135`](../phase-2/P2-T135.md)（状态 `Ready`，依赖 `P2-T134` 已满足；待用户显式授权启动，不自动开工）。

## 1. 当前进度摘要

1. **`P2-T132`（`Done`）**：已在 `@docfabric/kdoc-renderer` 交付 `htmlToKdoc` / `kdocToHtml` 封闭 Schema 双向编解码、`KdocResourceAdapter`（`host-asset` / `external-url` / `data-url` 三策略）及 `packages/kdoc-editor` 双轨图片编校。
2. **`P2-T133`（`Done`）**：已新建独立 workspace 包 `@docfabric/kdoc-diff`（`./core` 零 React/DOM/`@tiptap/*`、React、`./vanilla` `mountKdocDiff`、`./web-component` `<kdoc-diff>` Shadow DOM、`./styles.css`）。
3. **`P2-T134`（`Done`）**：已将 `KdocEditor` 拆分为 `BlockEditorShell` 与 `ClassicEditorShell` + `ClassicToolbar`（`classic-standard` / `classic-full` 预设、`stickyHeader`、视口响应式「更多」折叠、`nestingPolicy` 三态约束、只读态禁用、表格行列快捷键与无损 `block` ↔ `classic` 运行期切换）；`@docfabric/kdoc-editor` `265/265`、`@docfabric/admin-web` `720/720` 及全仓根级门禁均 exit `0`。

## 2. 关键代码与契约锚点

- **Issue 与架构规格**：
  - [docs/issues/phase-2/P2-T135.md](../phase-2/P2-T135.md)
  - [docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md](../../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)（§D3–D5）
  - [docs/design/embeddable-editor-and-standalone-diff-spec.md](../../design/embeddable-editor-and-standalone-diff-spec.md) §6
  - [docs/plans/embeddable-editor-and-diff-plan.md](../../plans/embeddable-editor-and-diff-plan.md)
- **前置包与兄弟参考实现**：
  - 编辑器入口：[packages/kdoc-editor/package.json](../../../packages/kdoc-editor/package.json)、[packages/kdoc-editor/src/index.ts](../../../packages/kdoc-editor/src/index.ts)、[packages/kdoc-editor/src/react/KdocEditor.tsx](../../../packages/kdoc-editor/src/react/KdocEditor.tsx)、[packages/kdoc-editor/src/core/services.ts](../../../packages/kdoc-editor/src/core/services.ts)、[packages/kdoc-editor/src/core/styles.css](../../../packages/kdoc-editor/src/core/styles.css)、[packages/kdoc-editor/src/core/theme.css](../../../packages/kdoc-editor/src/core/theme.css)
  - 同源 `./vanilla` 与 `./web-component` 模式参考：[packages/kdoc-diff/src/vanilla/index.ts](../../../packages/kdoc-diff/src/vanilla/index.ts)、[packages/kdoc-diff/src/web-component/index.ts](../../../packages/kdoc-diff/src/web-component/index.ts)、[packages/kdoc-diff/tests/](../../../packages/kdoc-diff/tests/)
  - 工具链注意：`apps/admin-web/scripts/check-ui-boundaries.mjs` 与 `docs/design/admin-ui-migration-inventory.json` 会检查新 `.tsx` 与 Tailwind/CSS 边界；根命令须前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"` 以匹配 Go `1.25.5`。

## 3. `P2-T135` 核心范围与非目标边界

- **核心范围**：
  1. 在 `packages/kdoc-editor` 扩展多格式输入输出契约（`valueFormat="kdoc" | "tiptap" | "html"`），对接 `@docfabric/kdoc-renderer` `htmlToKdoc` / `kdocToHtml`（HTML 导入透传 `onImportWarnings`）。
  2. 为所有非核心能力（文档引文 / Snippet / AI 写作 / 划词批注 / 画板 / 媒体上传与预览）建立可选独立插槽/Provider 契约与缺失能力自动降级禁用规则。
  3. 补齐独立 `./styles.css` 与 `--kdoc-editor-*` / `--console-*` fallback token，隔离 `@docfabric/ui` 可选样式，支持 React 18/19、`./vanilla`（`mountKdocEditor`）与 `./web-component`（`<kdoc-editor>` Shadow DOM + 事件）。
  4. 完善 `packages/kdoc-editor` 边界测试、`valueFormat` 往返与降级告警、Vanilla / `<kdoc-editor>` 生命周期及全仓文档示例。
- **非目标边界**：
  - 严禁修改 `apps/admin-web` 业务页面（留待 `P2-T136` / `P2-T137`）。
  - 严禁修改 Go 后端、`api/openapi.yaml`、`packages/kdoc-schema` 或数据库迁移。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/embeddable-editor-and-diff 上认领并完成 P2-T135（可嵌入 @docfabric/kdoc-editor 去耦合与跨框架适配：mountKdocEditor & <kdoc-editor>）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T135-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T135.md
- 架构与规格：docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md §D3-D5、docs/design/embeddable-editor-and-standalone-diff-spec.md §6、docs/plans/embeddable-editor-and-diff-plan.md
- 参考同构实现：packages/kdoc-diff/src/vanilla/index.ts 与 packages/kdoc-diff/src/web-component/index.ts

执行要求：
1. 确认处于分支 codex/embeddable-editor-and-diff，保留全部既有未提交改动，不要 push。
2. 扩展 @docfabric/kdoc-editor 支持 valueFormat="kdoc" | "tiptap" | "html" 与 onImportWarnings、可选扩展能力插槽自动降级、自包含 ./styles.css 与导出清单，并交付 ./vanilla（mountKdocEditor）与 ./web-component（<kdoc-editor> Shadow DOM）。
3. 严禁修改 apps/admin-web 业务页面、后端代码、OpenAPI 或数据库迁移。
4. 补充 boundary / valueFormat / vanilla / web-component 测试；运行 pnpm --filter @docfabric/kdoc-editor lint/test/build、pnpm --filter @docfabric/admin-web test 及根级 validate-contracts / codegen:check / lint / test / build（前置 PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"，全 exit 0）；完成自审复核，更新 P2-T135 Execution Record、evidence/P2-T135.md、registry.json、phase-2/README.md、STATUS.md 快照，将 P2-T136 标为 Ready 并生成 docs/issues/handoffs/P2-T136-next-session.md（不自动开工 P2-T136）。
```
