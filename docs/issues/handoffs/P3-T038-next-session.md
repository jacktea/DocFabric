# P3-T038 下一会话交接提示词

> 用法：在确认当前工作区立项文档与样板改动已妥善收纳后，在新会话中粘贴以下提示词即可启动 `P3-E10` 首项任务 `P3-T038`。建议基于干净基线新建 `codex/site-templates-and-ux` 分支推进，不 push。

---

执行 **P3-T038**（站点模板与外观契约收口：`OpenAPI 0.81.0` / `Publication V3` 外观扩展 / 前向迁移 `0061`，`P3-E10` / Phase 3 退出后扩展）。按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P3-T038` 条目 → `docs/issues/phase-3/P3-T038.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md` → `docs/design/site-templates-spec.md` → `docs/plans/site-templates-plan.md`。先在 `registry.json` 与 `P3-T038.md` Execution Record 登记认领（Owner、开始状态、基线），不 push。

## 已冻结边界（勿重开拍板）

1. **OpenAPI `0.80.0` → `0.81.0`（增量非破坏）**：
   - 新增封闭受控 Schema：`SiteColorMode`（`light | dark | system`）、`SiteHomeMode`（`portal | first-doc`）、`SiteContentWidth`（`standard | wide`）、`SiteAppearance`、`SiteAppearanceAnnouncement`、`SiteAppearanceHero`、`SiteAppearanceLink`、`SiteAppearanceFooter`、`SiteAppearanceFooterColumn`；
   - 扩展 `ThemePreset` 增加 `lightTokens`、`darkTokens`、`recommendedHomeMode`、`recommendedWidth`、`description`，保留既有 `tokens` 向后兼容；
   - 扩展 `SiteTheme`、`ReplaceSiteTheme`（支持可选 `presetKey`、`overrides`、`appearance`，保持仅传 `{ overrides }` 的旧调用方兼容）、`SiteThemeResolution` 与 `SiteThemeResolutionV2`。
2. **Publication V3 可选扩展（不升 V4）**：
   - 保持 `packages/publication-schema/schema.json`（V1）、`schema-v2.json`（V2）与 `faq-payload` schema **逐字节不变**；
   - 在 `packages/publication-schema/schema-v3.json` 的 `$defs.theme` 中新增**可选**字段 `presetKey`、`darkTokens`、`appearance`（`additionalProperties: false`），确保不含新字段的旧 V3 快照继续 100% 通过校验，同时校验安全 URL 协议、外链上限与冻结资产精确版本引用；
   - 新增 V3 外观正反 fixtures 并扩展 `scripts/publication-contract.mjs`。
3. **前向迁移 `0061_site_appearance.sql`（历史 `0001`～`0060` 逐字节不变）**：
   - 在 `site_theme` 新增 `appearance jsonb NOT NULL DEFAULT '{}'::jsonb`；
   - 新增 `core_site_appearance_shape()` 闭合触发器校验顶层允许键、关键枚举及数组上限，保留既有 `core_site_theme_shape()` 8 色校验不受削弱；
   - 更新 `backend/migrations/manifest.json`、`db-smoke` 与 `db-constraints`。

## 关键锚点

- `api/openapi.yaml`、`api/PROTOCOL.md`、`api/README.md`、`api/fixtures/{cases,protocol}.json`
- Codegen 产物：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`
- `packages/publication-schema/schema-v3.json`、`packages/publication-schema/fixtures/`、`scripts/publication-contract.mjs`、`scripts/publication-fixture.mjs`
- `backend/migrations/0061_site_appearance.sql`、`backend/migrations/manifest.json`、`backend/migrations/README.md`、`scripts/db-*.mjs`

## 验证与收尾

- 仓库根运行：`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`（空库 `0001..0061` + `0060→0061` 存量升级）、`pnpm db:constraints`。
- 注意本项聚焦契约、迁移与生成物；若 `api.gen.go` 变更引起既有 Core 文件编译断点，仅在明确边界下做最小衔接，完整 Core/Renderer/Admin 实现分别归 `P3-T039`～`P3-T042`。
- 完成后记录实测命令与退出码到 `docs/issues/evidence/P3-T038.md`，更新 `P3-T038.md` Execution Record 与 `registry.json`（先 Review，自审后 Done），本地提交不 push。
