# 传统富文本模式、可嵌入编辑器与独立文档对比组件 — 实施计划

- 日期：2026-12-07
- 状态：**Planned（2026-12-07 经 `/grill-me` 对齐并立项：`P2-T132` 为 `Ready` 待授权开工，`P2-T133`～`P2-T137` 为 `Planned`）**
- 开发分支：**`codex/embeddable-editor-and-diff`**（基于已合入 `P2-E28` 的 `main@d8c90bfc` / `v1.0.2` 新建）
- 关联文档：[ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) · [功能规格](../design/embeddable-editor-and-standalone-diff-spec.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e29) · [首项交接](../issues/handoffs/P2-T132-next-session.md)
- 拟定批次：**`P2-E29`（`P2-T132`～`P2-T137`，共 6 个 Issue）**
- 契约与迁移边界：**零 OpenAPI 变更（保持 `0.95.0` / 266 操作）、零数据库迁移变更（保持 `0002` / 140 表）、零 KDoc V1 Core Schema 破坏性修改**。

---

## 1. 交付拓扑与依赖 DAG

```text
P2-T131（P2-E28 收口，Done，已合入 main@d8c90bfc）
  └──▶ P2-T132（HTML↔KDoc 双向编解码器 + 降级告警 + 统一 KdocResourceAdapter 与三策略）
         ├──▶ P2-T133（独立包 @docfabric/kdoc-diff：纯逻辑核心 + 自包含 CSS + React / Vanilla / Web Component + HTML 双版本输入）
         └──▶ P2-T134（@docfabric/kdoc-editor 传统富文本模式：ClassicToolbar / ClassicEditorShell / classic-standard & classic-full 预设 / variant 切换）
                └──▶ P2-T135（@docfabric/kdoc-editor 跨框架可嵌入化：去除外部对 Tailwind/@docfabric/ui 强依赖 + mountKdocEditor + <kdoc-editor> Shadow DOM）
                       └──▶ P2-T136（DocFabric admin-web 回接：6 处对比入口迁至 @docfabric/kdoc-diff + 块式/传统布局切换 + UI 边界对齐）
                              └──▶ P2-T137（全链路真实浏览器联合验收：独立外部宿主 React/Vanilla/WC E2E + 独立 Diff + 双向 HTML + admin-web 双模式 + axe 0 + 根全量门禁）
```

> **并行与串行建议**：
> - `P2-T133`（独立 `@docfabric/kdoc-diff`）与 `P2-T134`（传统富文本模式）均仅依赖 `P2-T132`，架构上彼此解耦；推荐按 `P2-T132 → P2-T133 → P2-T134 → P2-T135 → P2-T136 → P2-T137` 串行推进，每步保持根级 `lint`/`test`/`build` 绿灯。
> - `P2-T136` 同时依赖 `P2-T133`（迁移对比入口）与 `P2-T135`（可嵌入双模式编辑器收口），确保回接 `admin-web` 时一次性对齐最终包边界与样式体系。

---

## 2. Issue 拆解汇总（`P2-E29`）

| Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| :--- | :--- | :--- | :--- |
| **`P2-T132`** | HTML↔KDoc 双向编解码器与统一 `KdocResourceAdapter` 外部资源底座 | 纯逻辑 `htmlToKdoc`（封闭 Schema 清洗、稳定 `blockId`、R1–R3 嵌套归一化、结构化 `KdocHtmlImportWarning`）、`kdocToHtml` / `kdocToHtmlAsync`；`KdocResourceAdapter` 接口与三大内置策略（宿主上传、外部 URL、Base64 内联）及双轨图片引用支持（Core 仍保持 `asset-only`） | `kdoc-renderer` / `kdoc-editor` 新增全矩阵双向转换、XSS 剥离、降级告警与三策略资源单测；根 `validate-contracts`、`lint`、`test`、`build` |
| **`P2-T133`** | 独立可集成文档对比包 `@docfabric/kdoc-diff`（纯核心 + 自包含 UI + React/Vanilla/WC） | 新增 workspace 包 `packages/kdoc-diff`：迁移/收敛 `diff.ts`/`diffRender.ts`/`kdocToMarkdown.ts` 与 `KdocDiffView`（零 Tiptap 编辑运行时、零 `@docfabric/ui` 强依赖）、支持 `kdoc`/`tiptap`/`html` 双版本输入、自包含 `styles.css`、导出 `./core`、`./vanilla`（`mountKdocDiff`）与 `./web-component`（`<kdoc-diff>` Shadow DOM）；`kdoc-editor` 保留兼容薄重导出 | `packages/kdoc-diff` 独立 `lint`/`test`/`build` + 依赖红线断言（零 `@tiptap/react`/`@docfabric/ui`）+ happy-dom & 外部 HTML/URL/Base64 Diff 回归；根 `lint`/`test`/`build` |
| **`P2-T134`** | `@docfabric/kdoc-editor` 传统富文本模式（`ClassicToolbar` / `ClassicEditorShell` 与能力预设） | 从 `KdocEditor.tsx` 拆清 `BlockEditorShell` 与 `ClassicEditorShell`；实现顶部固定 `ClassicToolbar`、`classic-standard` 与 `classic-full` 预设、容器内 `nestingPolicy` 按钮实时禁用/提示、经典表格刚需快捷条与 `variant="block" \| "classic"` 无损切换 | `packages/kdoc-editor` 经典工具栏交互、嵌套禁令联动、双预设裁剪、键盘漫游焦点与 `variant` 无损切换单测；根 `lint`/`test`/`build` |
| **`P2-T135`** | 可嵌入 `@docfabric/kdoc-editor` 去耦合与跨框架适配（`mountKdocEditor` & `<kdoc-editor>`） | 剥离外部可嵌入路径对 `@docfabric/ui`/Tailwind 与 `KdocPreviewHost` 的强制依赖（自包含按钮/弹层/输入样式与 `--kdoc-editor-*` 令牌）；接入 `html` 输入与 `{ kdoc, html }` 输出；交付 `./vanilla`（`mountKdocEditor`）与 `./web-component`（`<kdoc-editor>` Shadow DOM 样式隔离）及打包产物验收 | 零 Tailwind 独立页面挂载测试（React + Vanilla + `<kdoc-editor>` Shadow DOM CSS 冲突免疫 + 外部 URL/Base64 图片 + JSON/HTML 往返）；根 `lint`/`test`/`build` |
| **`P2-T136`** | DocFabric `admin-web` 回接（迁移 `@docfabric/kdoc-diff`、块式/传统切换与 UI 边界对齐） | `apps/admin-web` 全部 6 处 `KdocDiffView` 引用迁至 `@docfabric/kdoc-diff`；Document / FAQ / Snippet 编辑器新增「块式 / 传统富文本」切换（含 `localStorage` 偏好记忆且不破坏批注/AI/草稿状态）；更新 `apps/admin-web/scripts/check-ui-boundaries.mjs` | `apps/admin-web` 全量单测（含 `p2-t101`、`p2-t112`、`p2-t065`、`p9-t005` 回归）、UI 边界检查脚本、明暗双主题与 1440/390 布局核验；根 `lint`/`test`/`build` |
| **`P2-T137`** | 传统富文本模式、可嵌入编辑器与独立文档对比全链路联合验收与批次收口 | 可复现验收脚本 `docs/issues/evidence/P2-T137-acceptance.mjs`、机读报告与证据：在“无 Tailwind / 带冲突全局 CSS 的独立外部宿主页（React / Vanilla / `<kdoc-editor>` / `<kdoc-diff>`）”+ 真实隔离 DocFabric 全栈连续两轮全绿验收（双模式编辑、HTML 降级告警、三类资源策略、独立 Diff 三视图/HTML 对比、admin-web 6 入口与双模式切换、1440/390 明暗、`axe` 0）+ 根级全量九项门禁 | 连续两轮浏览器 E2E 全部 PASS（0 fail / 0 unverified / 0 `pageerror` / `axe` 0）+ 根级九项门禁全 exit `0` + 批次收口交接 |

---

## 3. 工程治理与关键风险缓解

| 风险 | 影响 | 缓解措施 |
| :--- | :--- | :--- |
| `packages/kdoc-diff` 与 `packages/kdoc-editor` 循环依赖 | workspace 构建失败或打包膨胀 | 明确单向依赖图：共享纯 TS HTML 编解码与 `KdocResourceAdapter` 类型放在底层（`@docfabric/kdoc-renderer` 扩展子路径或 `packages/kdoc-diff/src/core` 下沉独立契约，确保 `kdoc-renderer` / `kdoc-tiptap` → `kdoc-diff` → `kdoc-editor` 严格无环），并在 `tests/boundary.test.ts` 用静态导入扫描锁死 |
| Shadow DOM 内 ProseMirror 选区/弹出层定位与事件重定向异常 | `<kdoc-editor>` 内部点击、复制粘贴或下拉菜单错位 | 弹层容器统一挂载于 Shadow Root 内部挂载点（而非 `document.body`），`domVisibility.ts` 与 `floatingPosition.ts` 兼容 `ShadowRoot`（`rootNode` 替代直接 `document` 查询），在 `P2-T135` 与 `P2-T137` 用真实 Chromium 实测选区、粘贴、弹窗与焦点恢复 |
| 解除 `@docfabric/ui` 依赖导致 `admin-web` 视觉割裂或 `check-ui-boundaries.mjs` 报错 | 管理端暗色主题对比度下降或 lint 失败 | 编辑器与对比组件内部样式全部通过 `--kdoc-editor-*` / `--kdoc-diff-*` 令牌驱动，并默认回退到 `--console-*` 变量；在 `P2-T136` 明确更新 `check-ui-boundaries.mjs` 的包级边界注释与断言 |
| 外部 `src`（URL / Base64）意外混入 DocFabric Core 保存链路 | 绕过 Project Asset 权限与生命周期管理 | 保持 `packages/kdoc-schema/schema.json` 与 Go `backend/internal/kdoc` 强制 `assetId` 不变；`admin-web` 始终强制 `imageSourceMode: "asset-only"`，并设专项负例测试验证含外部 `src` 无 `assetId` 的文档被 Core 写时校验拒绝（422） |
| `KdocEditor.tsx`（5159 行）重构引发既有 242+ 单测与嵌套交互回归 | 破坏 `P2-E28` 已收口能力 | `P2-T134` 严格采用“提取 `ClassicToolbar` + 拆出 `BlockEditorShell`/`ClassicEditorShell` 外壳、不动 `src/core/` 已验证内核”策略，每步运行全量 `kdoc-editor` 242+ 单测与嵌套矩阵回归 |
