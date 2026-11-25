# Next Session Handoff — P3-T041（读者端交互增强：可折叠文档树、Cmd/Ctrl+K 检索、Scrollspy 与 Lightbox）

## 当前进度摘要

- **`P3-T038`（站点模板与外观契约收口）**: 已 **Done**（`acd2f76b`，`docs/issues/evidence/P3-T038.md`）。
- **`P3-T040`（共享渲染器双模式代码高亮与 `site-renderer` 5 套模板布局重构）**: 已在隔离 worktree `/Users/xiaogang/github/jacktea/DocFabric-p3-t040`（分支 `codex/p3-t040`）本地提交并标记 **Done**（`self_review_passed`，证据 `docs/issues/evidence/P3-T040.md`）。
  - 完成了零 CDN 词法高亮 `@docfabric/kdoc-renderer`（`40/40` pass）与 `apps/site-renderer` 5 套模板、`html[data-mode]` 三态明暗切换、受控 `appearance`、动态主导航、升级版 `/{locale}/faq` 与 `homeMode = "first-doc"` 重构（`126/126` pass，全仓 `validate-contracts` / `lint` / `test` / `build` 退出码 `0`）。
- **分支与并发提醒（重要）**:
  - `P3-T040` 完成时，主工作区 `/Users/xiaogang/github/jacktea/DocFabric`（分支 `codex/site-templates-and-ux`）仍有 `P3-T039` 后端任务在并行执行（尚未合入/提交完成），因此 `P3-T040` 保留在分支 `codex/p3-t040` 本地提交。
  - 执行 `P3-T041` 前，请先检查 `git status` 与分支拓扑：建议基于最新包含 `codex/p3-t040` 的提交（或待 `P3-T039` 与 `codex/p3-t040` 合回 `codex/site-templates-and-ux` 之后）推进；若 `P3-T039` 亦已标注 **Done** 并合入，则在 `P3-T041` 完成后可协同直接解锁 `P3-T042`（Admin 站点外观设计器）及终验 `P3-T043`。

## 核心代码与契约锚点

- **Issue 规格与设计输入**:
  - `docs/issues/phase-3/P3-T041.md`
  - `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md`（§D6）
  - `docs/design/site-templates-spec.md`（§4）
  - 视觉样板：`docs/design/site-templates-prototype/`
- **`apps/site-renderer` 现有锚点**:
  - `apps/site-renderer/src/components/NavTree.astro`（桌面与移动抽屉共享文档树，需按 Folder vs 带 `children[]` 的父文档实施差异化展开/折叠语义，并保持桌面/抽屉 `id` 前缀隔离防 `duplicate-id-aria`）
  - `apps/site-renderer/src/layouts/ReaderLayout.astro`、`apps/site-renderer/src/components/Header.astro`（`data-test="search-entry"` 检索触发与 `#nav-drawer` 抽屉、`<head>` 与正文尾端脚本挂载位）
  - `apps/site-renderer/src/components/TOC.astro` & `apps/site-renderer/src/components/DocumentArticle.astro`（右侧目录与正文 H2–H4 标题及图片渲染区域）
  - `apps/site-renderer/src/pages/search.astro` & `apps/site-renderer/src/lib/search.ts` & `apps/site-renderer/src/lib/sameOriginGateway.ts`（现有 `/search` 页面、`/{mountPrefix}/_gateway/search` 同源网关与静态 manifest 搜索能力）
  - `apps/site-renderer/src/styles/reader.css`（双模式主题令牌已就绪，新增弹窗、树节点折叠态、Scrollspy 指示条、Lightbox 与 `#` 锚点复制需复用 `html[data-mode="light" | "dark"]` 变量）

## 非目标边界（P3-T041）

- 严禁修改 Core 后端数据库/OpenAPI（`backend/`）或 `apps/admin-web`（归 `P3-T042`）。
- 严禁绕过受限站点同源鉴权或让浏览器直连 Meilisearch；`multi-site`/`private` 运行时的 `Cmd/Ctrl+K` 检索必须请求同源 `/{mountPrefix}/_gateway/search` 并在 401/403 时显示需登录提示。
- 严格区分 **Folder（`NavigationGroup`）**（整行仅折叠，不可打开链接）与 **文档父节点（含非空 `children[]` 的 `NavigationPage`）**（左侧 `<a>` 打开父文档，右侧独立 `<button>` 折叠子树且绝不触发导航并保留焦点）。

---

## 下一会话可直接复制的启动提示词

```text
请执行 DocFabric 下一候选任务 **P3-T041**（读者端交互增强：可折叠文档树、`Cmd/Ctrl+K` 检索、Scrollspy 与 Lightbox，`P3-E10` / 依赖 `P3-T040` 已 Done）。我粘贴本提示词即授权将 `P3-T041` 从 `Planned` 复核转入 `Ready` → `In Progress` 并开始实现（**本地提交，不 push**）。

请先按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P3-T041` 条目 → `docs/issues/phase-3/P3-T041.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md`（§D6）→ `docs/design/site-templates-spec.md`（§4）→ `docs/issues/handoffs/P3-T041-next-session.md`（同步参照样板 `docs/design/site-templates-prototype/`）。

执行前请先核对仓库 Git 状态与分支：若 `codex/p3-t040` 尚未合并回 `codex/site-templates-and-ux` 或主目录仍有 `P3-T039` 并行改动，请在包含 `codex/p3-t040` 提交的独立 worktree/分支上推进，勿覆盖并行任务未提交改动；开始前先在 `registry.json` 与 `P3-T041.md` Execution Record 登记认领。

关键推进要求：
1. `NavTree.astro` + `#nav-drawer`：严格落地 Folder 仅折叠（整行 `<button>`）、父文档同行双控件（左侧 `<a>` 打开 + 右侧独立 `<button>` 折叠不跳转且保焦点）、`sessionStorage`（按 `mountPrefix` 隔离）持久化与活动页祖先自动展开，桌面/抽屉 `id` 去重防 `duplicate-id-aria`。
2. `Cmd/Ctrl+K` 全局快速搜索弹层：顶栏检索入口与快捷键呼出（输入控件聚焦时不拦截），`multi-site`/`private` 走同源 `/{mountPrefix}/_gateway/search`（401/403 提示登录不泄露结果），`export`/`fixture` 走客户端 manifest 检索；支持防抖、结果分组、↑/↓/Enter/Esc 键盘导航与焦点恢复，保留 `/search` 页兼容。
3. 右侧 TOC Scrollspy、`#` 标题锚点一键复制（含 `role="status"` 播报）及正文图片 `<dialog>`/高对比 Lightbox（Esc/遮罩关闭并恢复焦点），兼容浅/深双模式与 390px 移动端视口。
4. 补齐 `apps/site-renderer/src/tests/` 单测与回归验证，跑通 `pnpm --filter @docfabric/site-renderer lint && test && build` 及全仓校验（Go 命令前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"`）；完成后写入 `docs/issues/evidence/P3-T041.md`，自审转 `Done`，生成下一交接（若 `P3-T039` 亦已 Done 则明确提示协同进入 `P3-T042` / `P3-T043`）并本地提交（不 push）。
```
