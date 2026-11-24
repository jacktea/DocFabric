# P3-T039 下一会话交接与启动提示词

> 用法：在新会话中直接粘贴下方「下一会话启动提示词」代码块即可授权并启动 `P3-T039`。也可另开会话或后续按依赖启动同批可并行的 `P3-T040`（`P3-T039` 与 `P3-T040` 均仅依赖 `P3-T038`）。

## 当前进度摘要

- **分支与基线**：`codex/site-templates-and-ux`（`P3-T038` 契约/迁移交付提交 `acd2f76b` 及交接收尾，本地提交未 push；`main@b0831e83` 已合并 `codex/retire-product-versions` 并推送 `origin/main`）。
- **前置任务状态**：
  - `P3-T038`（`acd2f76b`，**Done / `self_review_passed`**，[证据](../evidence/P3-T038.md)）：已完成 OpenAPI `0.81.0`（186 操作、9 个封闭外观 Schema、增量扩展 `ThemePreset` / `SiteTheme` / `ReplaceSiteTheme` / `SiteThemeResolution` / `SiteThemeResolutionV2`）及 TS/Go codegen；已完成 Publication V3 `$defs.theme` 可选 `presetKey`、`darkTokens`、`appearance` 扩展与 V3 正反 fixtures（不升 V4、V1/V2/FAQ 不变）；已完成前向迁移 `0061_site_appearance.sql`（`site_theme.appearance jsonb NOT NULL DEFAULT '{}'::jsonb` + `core_site_appearance_shape()` 闭合触发器，`0001..0060` 逐字节不变）并通过 `validate-contracts`、`codegen:check`、`db:smoke`（空库 + `0060→0061`）、`db:constraints`、`lint`、`build`、`test` 全套门禁。

## 下一任务（P3-T039）代码锚点与实施提醒

- **目标文档**：按 `AGENTS.md` 分层阅读协议加载 `docs/issues/registry.json`（`P3-T039`）→ `docs/issues/phase-3/P3-T039.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md` → `docs/design/site-templates-spec.md` → `docs/plans/site-templates-plan.md`。
- **关键代码锚点**：
  - `backend/internal/core/site_theme.go`：将共享单一 `themeBaseline` 升级为 `help-center`、`developer-portal`、`internal-knowledge`、`partner-portal`、`blank` 各自独立的 WCAG AA `lightTokens` 与 `darkTokens`（保留未识别预设的冻结基线回退与 `recognized: false`）；实现自定义 `brandPrimary` 暗色对比度自适应计算（≥ 4.5:1）；实现 `SiteAppearance` 校验与 `site_theme(site_id,overrides,appearance,metadata_version)` 读写及原子 `replaceSiteTheme`（兼容仅传 `{ overrides }`、原子切 `presetKey` 同步 `sites.draft.themePreset`、强 `If-Match` 412、归档 409、权限 403、审计记录）。
  - `backend/internal/core/publication_activation.go`：`siteThemeResolutionV2()` 扩展返回 `darkTokens`、`appearance` 与已激活快照 `activeAppearance`。
  - `backend/internal/core/assets.go`、`backend/internal/core/sites.go`：复用资产表检查 `logoAssetId` / `darkLogoAssetId` / `faviconAssetId` 同 `Project` 归属、未软删与安全图片 MIME 白名单（`image/png`, `image/jpeg`, `image/webp`, `image/svg+xml`, `image/x-icon`）。
  - `backend/internal/core/publications.go`（`publicationTheme()` 与快照构建）：读取草稿外观与主题，构建期解析绑定的外观资产当前精确最新 `version` 加入 `manifest.assets[]` 与 `theme.appearance`（资产软删则发出非阻断告警并降级省略，不追写历史快照），写入 `theme.darkTokens` 与 `theme.appearance`，并通过 `publicationcontract.ValidateV3()` 自检。
  - `backend/internal/publicationcontract/v3.go` & `backend/internal/worker/publication_builds.go`：补充 Go 侧 V3 对可选 `theme.darkTokens` 与 `theme.appearance` 冻结资产引用的契约核验与 Worker 打包校验，确保 V1 / V2 / 旧 V3 回滚零回归。
  - `backend/internal/server/site_theme_integration_test.go`（及发布集成测试）：覆盖 5 套模板色板、暗色 `brandPrimary` ≥ 4.5:1、权限 403、归档 409、并发 412、非法 URL / 超限外链 / 跨项目或非图片 Asset 422、Logo 替换版本不追写旧快照、V1/V2/旧 V3 回滚回归。
- **Go 工具链提示**：仓库要求 `Go 1.25.5`（调用 `go` / `pnpm toolchain:check` / `pnpm validate-contracts` / `pnpm core:integration` 时请显式前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"`）。
- **非目标**：不实现 `@docfabric/kdoc-renderer`、`apps/site-renderer`（归 `P3-T040` / `P3-T041`）或 `apps/admin-web` UI（归 `P3-T042`）。

---

## 下一会话启动提示词（可直接复制使用）

```markdown
执行 **P3-T039**（Core 5 套模板色板、受控外观服务、素材冻结与 Publication V3 写入，`P3-E10` / 依赖 `P3-T038` 已 Done）。用户粘贴本提示词即授权将 `P3-T039` 从 `Planned` 复核转入 `Ready` → `In Progress`，继续在当前分支 `codex/site-templates-and-ux`（已含 `P3-T038` 交付 `acd2f76b` 与当前最新 `HEAD`）推进，**本地提交，不 push**。

按 `AGENTS.md` 分层阅读协议加载：`docs/issues/registry.json` 的 `P3-T039` 条目 → `docs/issues/phase-3/P3-T039.md` → `docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md` → `docs/design/site-templates-spec.md` → `docs/plans/site-templates-plan.md` → `docs/issues/handoffs/P3-T039-next-session.md`。先在 `registry.json` 与 `P3-T039.md` Execution Record 登记认领（Owner、开始状态 `In Progress`、基线 `codex/site-templates-and-ux@<HEAD>`）。

## 上游基线提醒

1. `P3-T038`（`acd2f76b`，`docs/issues/evidence/P3-T038.md`）已完成 OpenAPI `0.81.0`（186 操作、`coreapi/api.gen.go` & `@docfabric/core-client` 重生）、Publication V3 `$defs.theme` 可选 `presetKey`/`darkTokens`/`appearance` 扩展（保持 V1/V2/FAQ 逐字节不变）及前向迁移 `0061_site_appearance.sql`（`site_theme.appearance` + `core_site_appearance_shape()` 闭合触发器）。
2. 全仓 Go 命令（含 `go test`、`core:integration`、`validate-contracts`、`lint`、`build`）均须显式前置 `PATH="/Users/xiaogang/.go/go1.25.5/bin:$PATH"` 以匹配 `.go-version`（`Go 1.25.5`）。
3. 严守任务边界：本项仅实现 Knowledge Core、Go `publicationcontract` 与 build Worker 及后端集成测试；不改动 `@docfabric/kdoc-renderer`、`apps/site-renderer`（`P3-T040`/`P3-T041`）或 `apps/admin-web`（`P3-T042`）。

## 推进要求

1. 在 `backend/internal/core/site_theme.go` 与 `publication_activation.go` 落实 `ADR-058` / `site-templates-spec.md` §2.2–§3：为 5 套模板配置各自独立的 WCAG AA `lightTokens` 与 `darkTokens`（保留未识别预设回退兼容），实现自定义 `brandPrimary` 暗色亮度自适应算法（对比度 ≥ 4.5:1），实现受控 `SiteAppearance` 全字段与 URL/长度/数组上限校验、`logoAssetId`/`darkLogoAssetId`/`faviconAssetId` 同 `Project` 且未软删安全图片 MIME 校验、原子 `replaceSiteTheme`（支持单独或组合更新 `presetKey`/`overrides`/`appearance`，同步 `sites.draft.themePreset`，兼容仅传 `{ overrides }`，严格 `If-Match` 412、权限 403、归档 409 与审计记录），并在 `resolveSiteTheme` / `resolveSiteThemeV2` 返回预设目录、当前 `appearance`、有效双模式色板与激活态对比基线。
2. 在 `backend/internal/core/publications.go`、`backend/internal/publicationcontract/v3.go` 与 `backend/internal/worker/publication_builds.go` 实现构建期资产精确版本解析与冻结写入（加入 `manifest.assets[]` 与 `theme.appearance`，软删告警降级省略不追写历史快照），写入 V3 `theme.darkTokens` 与 `theme.appearance`，保证 V1 / V2 / 旧 V3 快照读取与回滚零回归。
3. 在 `backend/internal/server/` 补全并跑通后端集成测试与全套验证：`cd backend && go build ./... && go vet ./... && go test -count=1 ./internal/core/... ./internal/worker/... ./internal/publicationcontract/...`、`pnpm core:integration`、`pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`、`pnpm build`（全部退出码 0）。
4. 完成后将实测工作目录、命令、退出码与观测结果写入 `docs/issues/evidence/P3-T039.md`，同步 `P3-T039.md` Execution Record、`registry.json`（先 `Review`，自审后 `Done`）与 `docs/issues/phase-3/README.md`；生成下一候选任务（若 `P3-T040` 尚未实施则为其生成 `docs/issues/handoffs/P3-T040-next-session.md`，否则为 `P3-T042` 生成交接文件）并在交付末尾附上可直接复制的启动提示词，最后本地提交（不 push）。
```
