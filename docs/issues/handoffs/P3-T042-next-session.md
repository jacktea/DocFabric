# Next Session Handoff — P3-T042（管理端「主题与模板」统一配置体验、动态模板预览与设置页清理）

## 当前进度摘要（2026-11-24）

- **`P3-T038`**（契约收口：OpenAPI `0.81.0` / Publication V3 可选 `theme.appearance` & `darkTokens` / 迁移 `0061`）：**Done / `self_review_passed`**（`codex/site-templates-and-ux`，本地提交已含于该分支）。
- **`P3-T039`**（Core 5 套模板色板、受控外观服务、素材冻结与 Publication V3 写入）：**Done / `self_review_passed`**，分支 **`codex/site-templates-and-ux@966c6b5d`**（`Antigravity`；`backend/` 全部改动在此，**尚未合回/推送**）。
- **`P3-T040`**（共享渲染器双模式高亮 + `site-renderer` 5 套模板布局）：**Done / `self_review_passed`**，分支 **`codex/p3-t040@2d0595d9`**（`Antigravity`，独立 worktree `/Users/xiaogang/github/jacktea/DocFabric-p3-t040`，**尚未合回/推送**）。
- **`P3-T041`**（读者端交互增强：可折叠文档树 / `Cmd+K` 同源检索弹层 / Scrollspy + `#` 锚点复制 / 图片 Lightbox）：**Done / `self_review_passed`**（本次交付，ZCode (GLM-5.4)），分支 **`codex/p3-t041`**（独立 worktree `/Users/xiaogang/github/jacktea/DocFabric-p3-t041`，基于 `codex/p3-t040@2d0595d9`，**尚未合回/推送**；含准备提交 `13600102`——把 `codex/p3-t040` 的 `registry.json` 折叠格式恢复为仓库约定的展开格式，JSON 语义与 `2d0595d9` 逐字段一致）。

## ⚠️ 分支拓扑与建议合并顺序（执行 P3-T042 前必读）

三条任务分支互相分叉（merge base 均为 `c6c33312`），`P3-T042` 同时消费 `P3-T039`（后端外观服务/色板目录）与 `P3-T040`（渲染器 5 套模板/明暗三态）的成果，建议先合并再开工：

1. `codex/p3-t040` → `codex/site-templates-and-ux`（fast-forward 不成立：两边各有 1 commit，会产生真合并）。`registry.json` 冲突仅剩 **P3-T040 单条目**（本分支侧已是展开格式 + Done 条目，对侧为 `owner: null` 的 Planned 条目，取本分支侧即可）；`docs/issues/phase-3/README.md` 第 115–119 行相邻行冲突，手工并排保留两边状态即可。
2. `codex/p3-t041` → `codex/site-templates-and-ux`（此时 `registry.json`/README 已含 P3-T040 Done，`P3-T041` 条目与 T041 行无冲突；`apps/site-renderer/**` 仅本分支改过，应自动合并）。
3. 或者在新的 `P3-T042` worktree 里以 `codex/site-templates-and-ux`（合并后）为基线建 `codex/p3-t042`。

> 注意：`codex/site-templates-and-ux` 的 `registry.json` 仍是 P3-T039 交付时的展开格式；合并时以**语义**为准（P3-T039/T040/T041 三条 Done + 各自 handoff/evidence 字段），不要整文件用某一侧覆盖。历史任务的 audit 均为时点快照，合并不触发重跑。

## 核心代码与契约锚点

- **Issue / 设计输入**：`docs/issues/phase-3/P3-T042.md`、`docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md` §D7、`docs/design/site-templates-spec.md` §5（管理端收口规范）、§6（1440/390 × 明暗 × 各页 axe 零 serious/critical）；视觉样板 `docs/design/site-templates-prototype/`。
- **后端（P3-T039 交付，在 `codex/site-templates-and-ux`）**：`backend/internal/core/site_theme.go`（5 套 `lightTokens`/`darkTokens` 预设目录、`SiteThemeResolutionV2`、`appearance` 校验/补全、素材版本冻结）、`publicationcontract/v3.go`、迁移 `0061_site_appearance.sql`；OpenAPI `0.81.0`（`getSiteTheme`/`replaceSiteTheme`/`resolveSiteTheme`，`presetKey`+`overrides`+`appearance`，强 ETag `If-Match`）。
- **Admin 侧（`apps/admin-web`）**：现有站点「主题」页签（`siteTheme.ts`、`SITE_TABS` 的 `id: "theme"` 深链需保持兼容）与「设置」页裸文本 `themePreset` 输入框（§5.3 要求移除并改为只读引导）。
- **渲染器对照（P3-T040/T041 交付）**：`apps/site-renderer/src/lib/site.ts` 的 `SITE_TEMPLATE_PRESETS` / `resolveSiteAppearance` / `resolveDualModeTheme` / `readerThemeStyle` 是预览窗应模拟的解析规则；`lib/navTree.ts`、`lib/quickSearch.ts`、`lib/readerInteractions.ts` 是读者端交互基线（预览不需复刻交互，但「主题与模板」页签的实时预览应反映模板骨架与明暗色板）。

## P3-T042 范围要点（Spec §5）

1. 「主题」页签升级为 **「主题与模板」**：5 套模板可视化卡片；存在 8 色自定义覆写（`overriddenCount > 0`）时切换模板需明确选择「保留当前自定义配色」或「重置为新模板默认色板」。
2. 受控外观配置区：明暗模式（`light/dark/system`）、首页模式（`portal/first-doc`）、阅读宽度（`standard/wide`）、品牌副标题、Logo/深色 Logo/Favicon（走项目素材库图片选择器，仅图片媒体类型）、公告条、Hero（`developer-portal` 额外 `cliCommand`）、顶栏外链 ≤5（安全 URL 校验）、页脚版权与 ≤2 列链接。
3. 8 色 Token 覆写与 WCAG 对比度报告沿用现有实现，补「深色模式自动适配提示」。
4. 动态实时预览窗：随模板切换骨架与明暗/桌面/移动视口（消费站点草稿标题与导航预览数据，可用 `getSitePreviews` 或站点草稿）。
5. 「设置」页清理：`themePreset` 裸输入框 → 只读标签 +「前往主题与模板调整 →」。
6. 权限与状态不变量：仅项目管理员/站点负责人可保存；普通成员只读；项目或站点归档全部禁用；412 `If-Match` 冲突保留本地输入 + 确认重载。

## 非目标边界

- 不改 `backend/`、`packages/kdoc-renderer`、`apps/site-renderer` 产品代码（读者端已在 T041 收口；如发现读者端缺陷，登记 follow-up 而非顺手改）。
- 不重开 P3-EXIT 等历史门禁；不提前实现 `P3-T043` 的真实栈联合验收与 `0060→0061` 演练。
- 零自定义 CSS/JS：外观只能通过受控 `SiteAppearance` + 8 色 `overrides` 表达，严禁任意样式注入。

## 验证基线（P3-T041 交付时）

- cwd `/Users/xiaogang/github/jacktea/DocFabric-p3-t041`（分支 `codex/p3-t041`）：`pnpm --filter @docfabric/site-renderer lint`=0 / `test`=0（**182/182**）/ `build`=0；按需 `node apps/site-renderer/src/tests/p3-t041-browser.scenario.ts` **48 PASS / 0 FAIL**（截图/报告在 gitignore 的 evidence 目录）；根 `validate-contracts` / `lint` / `test` / `build` 全 0（Go 前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`）。
- **坑**：`tools/codegen/manifest.json` 的 inputs 含 `pnpm-lock.yaml` 哈希——任何工作区依赖变更（含给子包加 devDependency）后必须重跑 `pnpm codegen`，否则 `validate-contracts` 失败（P3-T041 实测踩中）。
- `apps/site-renderer` 的新增 devDependency `happy-dom@21.0.4`（单测用），Admin 侧如需 DOM 级测试可复用同一版本。

---

## 下一会话可直接复制的启动提示词

```text
请执行 DocFabric 下一候选任务 **P3-T042**（管理端「主题与模板」统一配置体验、动态模板预览与设置页清理；`P3-E10` / 依赖 `P3-T039`、`P3-T040` 均已 Done）。我粘贴本提示词即授权将 `P3-T042` 从 `Planned` 复核转入 `Ready` → `In Progress` 并开始实现（**本地提交，不 push**）。

请先按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P3-T042` 条目 → `docs/issues/phase-3/P3-T042.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md`（§D7）→ `docs/design/site-templates-spec.md`（§5、§6）→ 本交接文件。

执行前必读分支拓扑（本文件上半部分）：`codex/p3-t040` 与 `codex/p3-t041` 尚未合回 `codex/site-templates-and-ux`（后者含 `P3-T039`@966c6b5d）。请先在包含三条分支成果的工作区/分支上推进（建议先把 `codex/p3-t040`、`codex/p3-t041` 依序合并回 `codex/site-templates-and-ux`——合并冲突面已在本交接写明：`registry.json` 的 P3-T040 条目单点 + `phase-3/README.md` 相邻行，以语义为准手工合并；若你无合并授权，则在基于 `codex/p3-t041` 新建 `codex/p3-t042` 分支推进并把后端成果以 cherry-pick/读取方式对照实现，合并决策留给用户）。开始前先在 `registry.json` 与 `P3-T042.md` Execution Record 登记认领。

关键推进要求：
1. 「主题」页签升级为「主题与模板」（保持 `SITE_TABS` 的 `id: "theme"` 深链兼容）：5 套模板可视化卡片；存在 8 色覆写（`overriddenCount > 0`）时切换模板弹「保留当前自定义配色 / 重置为新模板默认色板」选择。
2. 受控外观配置区：明暗模式 / 首页模式 / 阅读宽度 / 品牌副标题 / Logo·深色 Logo·Favicon（项目素材库图片选择器、仅安全图片类型）/ 公告条 / Hero（`developer-portal` 含 `cliCommand`）/ 顶栏外链 ≤5（安全 URL）/ 页脚版权与 ≤2 列。
3. 8 色 Token 覆写与对比度报告沿用现状，补「深色模式自动适配提示」；动态实时预览窗随模板/明暗/桌面移动视口切换。
4. 「设置」页移除裸文本 `themePreset` 输入框，改只读标签 + 跳转按钮；权限（管理员/站点负责人可写、成员只读、归档禁用）与 412 冲突保留草稿语义不变。
5. 补齐 `apps/admin-web` 单测与真实浏览器验证（1440/390 × 浅/深、axe 零 serious/critical、412 保留草稿、归档禁用），跑通 `pnpm --filter @docfabric/admin-web lint && test && build` 与全仓校验（Go 命令前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"`；注意任何依赖变更后须重跑 `pnpm codegen` 再 `validate-contracts`）。
6. 完成后写入 `docs/issues/evidence/P3-T042.md`，自审转 `Done`，生成交接 `docs/issues/handoffs/P3-T043-next-session.md`（真实栈联合验收 + `0060→0061` 升级演练，并汇总三分支合并状态），本地提交（不 push）。
```
