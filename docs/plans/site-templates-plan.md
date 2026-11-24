# 站点模板体系、受控外观与读者端阅读体验升级 — 实施计划

- 日期：2026-11-24
- 状态：**Done（`P3-E10` 六项已全部交付并联合验收收口，2026-11-25；联合验收证据见 [P3-T043](../issues/evidence/P3-T043.md)）**
- 关联文档：[ADR-058](../adr/ADR-058-site-templates-appearance-and-reader-ux.md) · [功能规格](../design/site-templates-spec.md) · [离线视觉样板](../design/site-templates-prototype/)
- 拟定批次：`P3-E10`（`P3-T038`～`P3-T043`，共 6 项，不重开已关闭的 `P3-EXIT` 等历史门禁，不改写 V1 发布就绪独立评估口径）

---

## 1. 变更总览与依赖顺序

```text
P3-T038（契约与迁移收口：OpenAPI 0.81.0 + Publication V3 可选 theme.appearance + 5 套双模式预设目录 + 迁移 0061 + Codegen）
  ├──▶ P3-T039（Core 服务层：5 套双模式色板、SiteAppearance 校验与持久化、素材版本冻结与 Publication V3 写入）
  └──▶ P3-T040（共享渲染器与站点模板：kdoc-renderer 双模式代码高亮 + site-renderer 5 套模板布局、明暗三态、外观消费与动态降级）
         ├──▶ P3-T041（读者端交互增强：可折叠文档树〔Folder 仅折叠 / 父文档可打开可折叠〕、Cmd/Ctrl+K 同源检索、Scrollspy + 锚点复制、Lightbox）
         └──▶ P3-T042（管理端体验收口：「主题与模板」统一配置、模板切换配色保留/重置、动态多模板实时预览与设置页清理）
                （同时依赖 P3-T039 与 P3-T040）
                └──▶ P3-T043（全链路真实栈联合验收：空库 0001..0061 + 0060→0061 升级、5 套模板与降级态、Logo 冻结、V1/V2/V3 回滚、1440/390 & axe 0）
```

> **分支建议**：后续启动 `P3-T038` 实现时，建议基于最新干净主线/交付基线新建 `codex/site-templates-and-ux` 分支按依赖顺序推进。

---

## 2. 数据库前向迁移草案（`0061_site_appearance.sql`）

> 历史迁移 `0001`～`0060` 保持逐字节不变。正式 SQL 在 `P3-T038` 落地并通过 `pnpm db:smoke`（空库 + `0060→0061` 升级库）与 `pnpm db:constraints` 核验。

### 核心设计要点
1. 在 `site_theme` 表新增列：
   ```sql
   ALTER TABLE site_theme
     ADD COLUMN appearance jsonb NOT NULL DEFAULT '{}'::jsonb;
   ```
2. 新增严格闭合校验触发器函数 `core_site_appearance_shape()`（`BEFORE INSERT OR UPDATE ON site_theme FOR EACH ROW`）：
   - 校验 `appearance` 必须为 JSON object（`jsonb_typeof(NEW.appearance) = 'object'`）；
   - 顶层键白名单限定为：`colorMode`、`homeMode`、`contentWidth`、`brandSubtitle`、`logoAssetId`、`darkLogoAssetId`、`faviconAssetId`、`announcement`、`hero`、`headerLinks`、`footer`；
   - 校验关键枚举值（`colorMode ∈ {'light','dark','system'}`、`homeMode ∈ {'portal','first-doc'}`、`contentWidth ∈ {'standard','wide'}`）与数组长度上限（`headerLinks <= 5`、`hero.quickTopics <= 6`、`footer.columns <= 2`），防止直接 SQL 写入任意脚本、HTML 或非法类型；
   - 继续保留 `core_site_theme_shape()` 对 `overrides` 8 色键值对的既有约束不被削弱。
3. **存量站点零迁移负担**：既有 `site_theme` 行自动获得 `appearance = '{}'::jsonb`，未创建 `site_theme` 行的站点在读时与构建期按所选模板确定性补齐安全默认值。
4. **不可变历史留存**：`publications.manifest` 与 `publication_assets` 逐字节保留；历史 V1 / V2 / 旧 V3 快照不重写。

---

## 3. 契约版本与兼容规划

### 3.1 Publication Manifest V3 可选扩展（`packages/publication-schema/schema-v3.json`）
- 沿用 `P3-T037` 在 V3 中可选扩展 `children[]` 的策略，继续保持 `schema: "publication", version: 3` 不变（不引入 V4）：
- 在 `$defs.theme` 新增**可选**属性：
  - `presetKey`（string）
  - `darkTokens`（封闭 8 色暗色有效令牌对象，与浅色令牌同构）
  - `appearance`（冻结站点外观对象：含 `colorMode`、`homeMode`、`contentWidth`、`brandSubtitle`、已解析精确版本号的 `{ assetId, version, resourcePath }` Logo/Favicon 引用、`announcement`、`hero`、`headerLinks`、`footer`）
- V1（`schema.json`）、V2（`schema-v2.json`）保持逐字节不变；未包含 `appearance`/`darkTokens` 的旧 V3 快照继续 100% 通过校验。
- 新增 `packages/publication-schema/fixtures/v3/` 外观扩展正反 fixtures（验证非法 URL scheme、超限外链、非封闭额外键被拒绝，历史 V3 无 `appearance` 继续通过）。

### 3.2 OpenAPI `0.80.0` → `0.81.0`（增量非破坏）
- 新增 Schema：`SiteColorMode`、`SiteHomeMode`、`SiteContentWidth`、`SiteAppearance`、`SiteAppearanceAnnouncement`、`SiteAppearanceHero`、`SiteAppearanceLink`、`SiteAppearanceFooter`、`SiteAppearanceFooterColumn`；
- 扩展 `ThemePreset`：新增 `lightTokens`、`darkTokens`、`recommendedHomeMode`、`recommendedWidth`、`description`；
- 扩展 `SiteTheme` 与 `SiteThemeResolution` / `SiteThemeResolutionV2`：承载 `presetKey`、`overrides`、`appearance`、`darkTokens` 及 `activeAppearance`；
- 扩展 `ReplaceSiteTheme`：允许同时/单独传 `presetKey`、`overrides`、`appearance`（支持仅传 `{ overrides }` 的旧调用方向后兼容）。

---

## 4. 拟定 Issue 拆解（`P3-E10`）

| Issue ID | 标题 | 核心交付物 | 主要验证门禁 |
| --- | --- | --- | --- |
| **`P3-T038`** | 站点模板与外观契约收口（OpenAPI 0.81.0 / Publication V3 外观扩展 / 迁移 0061） | OpenAPI `0.81.0` + TS/Go codegen + 协议 fixtures、`schema-v3.json` 可选 `theme.appearance`/`darkTokens` 与 V3 fixtures、`0061_site_appearance.sql` + `manifest.json` | `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`（空库 + `0060→0061`）、`pnpm db:constraints` |
| **`P3-T039`** | Core 5 套模板色板、受控外观服务、素材冻结与 Publication V3 写入 | `site_theme.go` 5 套浅/深色板与暗色主色对比度适配、`SiteAppearance` 校验/Asset 同项目安全图片校验/强 ETag、`publications.go` 与 Worker 解析并冻结 Logo/Favicon 版本入 Manifest | `go test ./internal/core/... ./internal/worker/...` 与 `pnpm core:integration` 全绿 |
| **`P3-T040`** | 共享渲染器双模式代码高亮与 `site-renderer` 5 套模板布局重构 | `@docfabric/kdoc-renderer` 离线词法高亮；`site-renderer` 5 套模板独立骨架与浅/深/系统三态、外观与冻结 Logo 消费、动态顶栏与无 API/FAQ 降级、独立 FAQ 页 | `kdoc-renderer`、`site-renderer` `lint`/`test`/`build` 全 0 |
| **`P3-T041`** | 读者端交互增强：可折叠文档树、`Cmd/Ctrl+K` 检索、Scrollspy 与 Lightbox | `NavTree.astro` + 抽屉实现「Folder 仅折叠 / 父文档可打开也可折叠」与活动页祖先保护、`Cmd/Ctrl+K` 同源检索弹层（含受限站鉴权隔离与静态本地检索）、TOC Scrollspy + `#` 锚点复制、图片 Lightbox | `site-renderer` 单元与无障碍交互回归全绿 |
| **`P3-T042`** | 管理端「主题与模板」统一配置体验、动态模板预览与设置页清理 | `SiteThemeTab` 升级「主题与模板」（5 套布局卡片、切换保留/重置配色、受控外观与素材库选择器、动态多模板桌面/移动/暗色预览、412 保留输入与归档只读）；设置页移除裸文本 `themePreset` | `apps/admin-web` `lint`/`test`/`build` 全 0 |
| **`P3-T043`** | 站点模板与阅读体验真实栈全链路联合验收与 `0060→0061` 升级演练 | 隔离 PG/RustFS/Meili + 真实 Core/Worker/Admin/Renderer + Chromium：空库与升级演练、5 套模板与降级态、Logo 替换不追写旧快照、V1/V2/V3 回滚、可折叠树与 4 项交互、受限 401/403 零泄露、1440/390 & axe 0 | 真实栈全链路 Playwright + axe 0 违规 + 根级全项校验通过 |
