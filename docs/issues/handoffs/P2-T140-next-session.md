# P2-T140 Next-Session Handoff — 读者端阅读网格统一与 5 套首页模板减噪

- **当前状态**：[`P2-T138`](../phase-2/P2-T138.md)（证据 [P2-T138.md](../evidence/P2-T138.md)）与 [`P2-T139`](../phase-2/P2-T139.md)（证据 [P2-T139.md](../evidence/P2-T139.md)）均已完成（`Done` / `self_review_passed`，自审），当前位于分支 `codex/ui-consistency-remediation`（已本地提交，未 push）。
- **下一可执行任务**：[`P2-T140`](../phase-2/P2-T140.md)（状态 **`Ready`**，依赖 `P2-T138` 已满足；待用户显式调度开工，完成后将解锁 [`P2-T141`](../phase-2/P2-T141.md)）。

## 1. 当前进度摘要

1. **Phase 0 底座与 Phase 1 管理端列表试点已完成**：
   - `P2-T138` 交付 `SummaryBar`、`ViewTabs`、`ContextBanner`、`AsyncState(inline)`、`CopyableId`、`ListPage` 双轨强类型、`packages/ui` 动效卫生与 `ui-hygiene-guard.mjs` / `ui-geometry-guard.mjs`。
   - `P2-T139` 已完成全部文档、FAQ（含 `350ms` 防抖 + `AbortController` 全文检索、`FaqAiJobsBanner` 入 `ContextBanner`）与发布站点列表态迁移及 `32px` 头部按钮收口，`ui-hygiene-guard.mjs` 允许清单已收窄至 5 项，全仓 `lint`/`test`/`build` 与三档视口几何 + `axe-core`（0 critical/serious）全绿。
2. **读者端几何守卫已就绪**：[ui-geometry-guard.mjs](../../../apps/admin-web/scripts/ui-geometry-guard.mjs) 已提供 `measureReaderPageGeometry` 与 `evaluateReaderGeometryBaseline`（校验阅读流容器 `left` / `width` 跨页对齐误差 `<= 4px`、正文宽度 `<= 760px`、搜索页唯一 `<h1>` 与 `scrollWidth <= clientWidth`）。
3. **`P2-T140` 聚焦读者端 `apps/site-renderer`**：零后端、零 Publication Manifest/Payload 数据结构变更，仅收敛渲染模板与样式层。

## 2. 关键代码与契约锚点

- **Issue 与设计规范**：
  - [docs/issues/phase-2/P2-T140.md](../phase-2/P2-T140.md)
  - [docs/plans/ui-consistency-remediation-plan.md](../../plans/ui-consistency-remediation-plan.md)（第 5 节、第 6.2 节、第 7 节、第 8 节 Phase 1-Reader）
  - [docs/design/decisions.md](../../design/decisions.md#addendum-2026-12-09--全站界面排版组件槽位与读者端阅读网格一致性收敛p2-e30--approved)（Addendum 2026-12-09 §5–§6）
- **核心代码位置**：
  - `apps/site-renderer/src/pages/[...slug].astro`（去掉 `faqIndex` `wide={true}`、移除 `.faq-eyebrow` 与 `.faq-hero` 重复大搜索框，保留即时过滤 + 跳转 `/search?kind=faq&q=...`）
  - `apps/site-renderer/src/pages/search.astro`（补齐唯一语义化 `<h1>` 并对齐标准阅读流容器）
  - `apps/site-renderer/src/pages/index.astro`（清除 `developer-portal` / `partner-portal` 的 `Publication V3` 与 `01/02` 编号、清除 `internal-knowledge` 的 `rN` 修订胶囊，保留 `first-doc` 与 1200px 宽画布）
  - `apps/site-renderer/src/components/Header.astro`、`apps/site-renderer/src/styles/reader.css`、`api.css`、`interactions.css`（移动端 CSS `truncate`、原生 `<select>` 样式统一、清理 `<= 11px` 碎字）
  - 几何验证辅助：`apps/admin-web/scripts/ui-geometry-guard.mjs`（`measureReaderPageGeometry` / `evaluateReaderGeometryBaseline`）

## 3. `P2-T140` 核心范围与非目标边界

- **核心范围**：
  1. 确立阅读流网格（`--content-max` 默认 `760px`）vs 宽画布网格（首页 Portal、API Catalog/Reference `1200px`）；FAQ 索引与详情去掉 `wide={true}`，居中标准宽度（不强加文档左树），清除 `.faq-eyebrow` 与 `.faq-hero` 重复搜索框。
  2. `search.astro` 补齐唯一 `<h1>`；5 套首页模板清理 `Publication V*`、`rN` 胶囊与 `01/02` 装饰序号。
  3. `Header.astro` 移动端使用 CSS `truncate` + `min-w-0` + 隐藏独立副标题 span（禁止字符串切词截断），统一原生语言 `<select>` 样式（保持 SSG 零 JS 兼容），清理 `reader.css`/`api.css` `0.625rem`/`0.6875rem`（10–11px）碎字。
  4. 覆盖 5 套模板 × 明暗模式 × `standard/wide` × `first-doc` × 404/401/403 回归测试，并使用 `measureReaderPageGeometry` / `evaluateReaderGeometryBaseline` + `axe-core` 完成浏览器实测。
- **非目标边界（严禁越界）**：
  - 严禁修改 Publication Manifest / FAQ Payload / API Payload 数据结构、后端或 OpenAPI；
  - 严禁修改任何管理端页面（归 `P2-T139` / `P2-T141` / `P2-T142`）。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T140（读者端阅读网格统一与 5 套首页模板减噪）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T140-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T140.md
- 前序证据：docs/issues/evidence/P2-T138.md
- 冻结决定：docs/design/decisions.md（Addendum 2026-12-09 §5–§6）
- 实施方案：docs/plans/ui-consistency-remediation-plan.md（第 5、6.2、7、8 节 Phase 1-Reader）

执行要求：
1. 在当前分支 codex/ui-consistency-remediation 继续推进（保留工作区已有改动，不自动 push）。
2. 收窄并居中 FAQ 索引/详情页（去掉 wide={true}，不强加无关文档左树），移除 .faq-eyebrow 与 .faq-hero 重复搜索框，保留页内即时过滤 + /search?kind=faq 跳转；在 search.astro 补齐唯一 semantic <h1>。
3. 清理 5 套首页模板中暴露给读者的 Publication V*、rN 修订胶囊与 01/02 装饰编号，保留 first-doc 直达与 API/Portal 1200px 宽画布；统一 Header.astro 移动端 CSS truncate 与原生 <select> 样式，清理 reader.css/api.css <= 11px 碎字。
4. 严禁修改 Publication 数据结构、后端、OpenAPI 或管理端页面。
5. 同步更新并运行 site-renderer 全部单测，使用 apps/admin-web/scripts/ui-geometry-guard.mjs 的 measureReaderPageGeometry / evaluateReaderGeometryBaseline 与 Playwright + axe-core 验证 5 模板 × 明暗 × 1440×900/1024×768/390×844（<= 760px、对齐 <= 4px、0 横向溢出、0 critical/serious），运行 pnpm --filter @docfabric/site-renderer lint/test/build 及根级 pnpm lint/test/build；完成自审并生成 evidence/P2-T140.md、更新 registry/README/STATUS 快照与下一交接文件，完成后在当前分支本地提交本次任务代码（不自动 push、不自动开工）。
```
