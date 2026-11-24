# Next Session Handoff — P3-T043（站点模板与阅读体验真实栈全链路联合验收与 0060→0061 升级演练）

## 当前进度摘要（2026-11-24）

`P3-E10`（站点模板体系与阅读体验升级）前五项任务已全部在 **`codex/site-templates-and-ux`** 完成并合齐（**本地提交，尚未 push**）：

- **`P3-T038`**（OpenAPI `0.81.0` / Publication V3 `$defs.theme` 可选 `presetKey`、`darkTokens`、`appearance` 扩展 / 迁移 `0061_site_appearance.sql`）：**Done / `self_review_passed`**（[证据](../evidence/P3-T038.md)）。
- **`P3-T039`**（Core 5 套模板双模式 WCAG AA 色板、暗色 `brandPrimary` 对比度自适应、受控 `SiteAppearance` 与安全图片绑定、构建期资产精确版本冻结与 V3 写入）：**Done / `self_review_passed`**（[证据](../evidence/P3-T039.md)）。
- **`P3-T040`**（`@docfabric/kdoc-renderer` 零 CDN 词法语法高亮与双模式正文样式、`apps/site-renderer` 5 套模板布局、明暗三态切换、受控外观渲染、动态顶栏与无 API/FAQ 降级、FAQ 页升级及历史快照兼容）：**Done / `self_review_passed`**（[证据](../evidence/P3-T040.md)；原 `codex/p3-t040@2d0595d9` 已合并入 `codex/site-templates-and-ux`）。
- **`P3-T041`**（读者端交互增强：可折叠文档树〔Folder 仅折叠 / 父文档可打开可折叠〕、`Cmd/Ctrl+K` 同源/离线检索弹层、TOC Scrollspy + `#` 锚点复制、正文图片 Lightbox）：**Done / `self_review_passed`**（[证据](../evidence/P3-T041.md)；原 `codex/p3-t041@a1210c01` 已合并入 `codex/site-templates-and-ux`）。
- **`P3-T042`**（管理端「主题与模板」统一配置页签、5 模板卡片与保留/重置配色确认、受控外观表单与素材库 Logo/Favicon 选图、动态多模板实时预览、设置页裸输入清理与 `PreviewReader` 可折叠树对齐）：**Done / `self_review_passed`**（[证据](../evidence/P3-T042.md)；`admin-web` 589/589 tests、真实栈 Chromium + axe 18/18 PASS）。

> 分支说明：`codex/p3-t040` 与 `codex/p3-t041` 已于 `a76093b5` 合并回 `codex/site-templates-and-ux`（合并前所在独立 worktree 目录未删除也未修改），`P3-T043` 直接在 **`codex/site-templates-and-ux`** 推进即可（不自动 push，待用户单独授权合并/推送）。

## 核心代码与契约锚点

- **任务规格与验收标准**：`docs/issues/phase-3/P3-T043.md`、`docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md`、`docs/design/site-templates-spec.md` §1–§6、`docs/plans/site-templates-plan.md` §4–§5。
- **迁移与数据库升级演练**：
  - 迁移清单：`backend/migrations/manifest.json`（61 个迁移）；
  - 存量升级演练基线：在隔离 PostgreSQL 先执行 `0001..0060` 并写入历史 Site / `site_theme` / V1·V2·旧 V3 Publication（含已激活指针）后，应用 `0061_site_appearance.sql`（`site_theme.appearance jsonb NOT NULL DEFAULT '{}'::jsonb` + `core_site_appearance_shape()` 闭合触发器），校验历史快照逐字节不变且可直接继续渲染与回滚；
  - 既有一体化脚本参考：`scripts/p2-t085-retire-product-versions-e2e.mjs`（`0059→0060` 升级演练模板）、`scripts/p3-t036-links-excerpts-e2e.mjs`、`scripts/p3-t031-admin-slug-address-e2e.mjs`。
- **联合全栈闭环对象**：
  - 一次性隔离 PostgreSQL 17.2 + RustFS + Meilisearch + 真实 `docfabric-server` + `docfabric-worker` + 单一多站点 `apps/site-renderer`（2s resolve TTL + `/_internal/invalidate`）+ 生产 `apps/admin-web` + Chromium + `@axe-core/playwright`；
  - 端到端覆盖：
    1. 管理员在 Admin 依次切换与保存模板/Logo/Favicon/公告/外链/页脚/主色 → 生成快照、构建并激活 → 单多站点 Renderer **不重启** 即时呈现对应模板、冻结 Logo（且后续替换 Logo v2 不追写既有已激活快照）与主题色板；
    2. 5 套模板 × 浅/深模式 × 桌面 1440×900 / 移动 390×844（首页 / 文档页 / FAQ 页 / API 参考页）无横向溢出、无 console/page error、`@axe-core/playwright` 零 `critical/serious`；
    3. 读者端真实交互：Folder 仅折叠 / 父文档链接打开与独立折叠按钮不跳转、子文档进入自动展开祖先、`Cmd/Ctrl+K` 同源检索、TOC Scrollspy + `#` 锚点复制、正文图片 Lightbox + Esc 焦点恢复、明暗切换 `localStorage` 持久化；
    4. 受限站点隔离：401/403 零标题与资产泄露、`Cache-Control: no-store, private` + `Vary`、受管 HTML 零 `siteId`/`coreBaseUrl`、同源登录、`Cmd+K` 受限鉴权与撤权即时 403；
    5. 动态导航显隐（无 API / 无 FAQ 站隐藏对应入口并降级首页）与历史 V1/V2/旧 V3 快照回滚复用制品（SHA 逐字节不变、零新构建）。
- **工具链提醒**：Go 命令需前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"` 与 `GOTOOLCHAIN=local`；如在真实栈测试中重新构建 `site-renderer` 或嵌入 `console:embed`，请先确保 `pnpm --filter @docfabric/kdoc-renderer build` 已生成产物。

## 非目标边界

- 不在本任务扩大需求范围（如新增第 6 套模板、首页拖拽搭建器、自定义 CSS/JS 注入或 Phase 9 实时协同/AI）；
- 若联合验收暴露微小集成缺陷，可就地修复并补充回归测试，不得借机重构无关模块；
- **本地提交，不 push / 不合并 `main`**；不重开历史 `P0-EXIT`～`P8-EXIT` 门禁判定，V1 发布准备继续维持独立评估口径。

---

## 下一会话可直接复制的启动提示词

```text
请执行 DocFabric 下一候选任务 **P3-T043**（站点模板与阅读体验真实栈全链路联合验收与 `0060→0061` 升级演练；`P3-E10` 终结项，全部前置依赖 `P3-T039`、`P3-T040`、`P3-T041`、`P3-T042` 均已 Done 并合齐于 `codex/site-templates-and-ux`）。我粘贴本提示词即授权将 `P3-T043` 从 `Planned` 复核转入 `Ready` → `In Progress` 并开始执行（**本地提交，不 push**）。

请先按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P3-T043` 条目 → `docs/issues/phase-3/P3-T043.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md` → `docs/design/site-templates-spec.md` → `docs/plans/site-templates-plan.md` → `docs/issues/handoffs/P3-T043-next-session.md`。开始前先在 `registry.json` 与 `P3-T043.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线分支与 commit）。

核心执行与验证要求：
1. 编写并跑通真实隔离全栈联合验收脚本（参考 `scripts/p2-t085-retire-product-versions-e2e.mjs` 与 `scripts/p3-t042-admin-theme-browser.mjs`），覆盖：
   - 空库 `0001..0061` 初始化校验 + 存量库 `0001..0060` 写入历史数据后原地升级到 `0061_site_appearance.sql` 的无损兼容演练（历史快照与 `site_theme` 不丢失、可继续渲染与回滚）；
   - Admin 配置 5 套模板/Logo·Favicon/公告/外链/页脚/主色 → 快照构建激活 → 单多站点 Renderer 不重启即时切换、替换 Logo v2 不追写历史快照；
   - 5 套模板 × 浅/深 × 1440/390（首页/文档/FAQ/API 参考）无横向溢出且 `@axe-core/playwright` 零 `critical/serious`；
   - 读者端全交互（Folder 仅折叠 / 父文档可打开可折叠 / 子页自动展开祖先、`Cmd/Ctrl+K` 检索、Scrollspy + `#` 锚点复制、图片 Lightbox + Esc 焦点恢复、明暗切换）；
   - 受限站点零泄露（401/403、`no-store, private`、`Vary`、同源登录、`Cmd+K` 鉴权）、无 API/FAQ 降级、历史 V1/V2/旧 V3 回滚复用制品。
2. 如在联合验收中发现集成缺陷，就地修复并重跑全套验证；不得借机重构无关模块。
3. 跑通全仓门禁（前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`）：`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`、`pnpm lint`、`pnpm test`、`pnpm build`（全部退出码 0）。
4. 完成后写入 `docs/issues/evidence/P3-T043.md`，同步 `P3-T043.md` Execution Record、`registry.json`（先 `Review`，自审后 `Done`）、`docs/issues/phase-3/README.md` 与 `STATUS.md`（标志 `P3-E10` 收口，并按 `docs/README.md` 同步 `docs/design/site-templates-spec.md` 与 `docs/plans/site-templates-plan.md` 状态行），评估是否还有后续任务或进入分支合并/推送待授权说明，最后本地提交（不 push）。
```
