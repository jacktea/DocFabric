# P8-EXIT V1 发布就绪复判 r3（r2 两项残余关闭与合入前核查）

- **日期**：2026-12-13
- **分支 / 基线**：`codex/perf-bugfix`（父提交 `5f175db0873a1285141fb17cc8579ad9c4ecbb7d`，OpenAPI `0.101.0` / 292 操作，迁移 `0001`～`0010` / 148 表；含本次未放宽断言的最小代码修复、文档口径对齐与证据收口）
- **Owner / Review**：Codex / `self_review_passed`（自审，无独立第二执行者）
- **前序依据**：[P8-EXIT r2](./P8-EXIT-release-readiness-r2.md) · [P8-T026](./P8-T026.md) · [P8-T028](./P8-T028.md) · [本次 10/10 门禁台账](./P8-EXIT-release-readiness-r3-gates.json)
- **当前判定**：**`not_ready`**（产品缺陷与设计口径已关闭，Clean Install 与 10/10 根门禁全绿；因严格遵守“不得放宽原断言”，未更新为 `ADR-056` + `ADR-047` 例外的原版历史验收脚本按实测仍退出 `1`）

---

## 1. 两项 r2 残余处置与实测矩阵

### 1.1 残余 A：Portal 公开制品 `siteId` 断言（`P6-T006` vs `ADR-047`）

- **口径对齐与正式设计例外**：已写入 [ADR-047](../../adr/ADR-047-analytics-events-retention.md#v1-发布就绪口径对齐reader-分析寻址与-p6-t006-制品无内部标识2026-12-13) 与 [P6-T006 Execution Record](../phase-6/P6-T006.md#execution-record)：
  - **默认生产路径（Multi-Site Runtime / `ADR-053 §5.1`）**：读者页面通过同源 `{mountPrefix}/_gateway/analytics/*` 上报 PV/Feedback，HTML 与 JS 均 **零 `siteId` / 零 `coreBaseUrl`**。
  - **显式静态独立导出路径（`DOCFABRIC_RENDERER_MODE=export`）**：无同源网关时，`<script type="application/json" data-reader-analytics-config>` 携带 `{ siteId, coreBaseUrl }` 直连 Core `/public/sites/{siteId}/analytics/*`（`ADR-047`），与 `P6-T006` 已豁免的 `/search` `data-search-config` 同属跨站独立部署寻址的正式设计例外。
- **零放宽原断言下的脚本实测**：

| 校验项 | 命令 / 脚本（cwd: `/Users/xiaogang/github/jacktea/DocFabric`） | 结果 | 说明 |
| --- | --- | --- | --- |
| 原版未改脚本 | `node scripts/developer-portal-core.mjs` | **exit 1** | line 446 发送 `ADR-056` 已退役字段 `SiteSource.collectionId: null`，被 OpenAPI `0.101.0` 契约校验拒绝（`rootNodeId` 为现行字段） |
| ADR-056 适配（未放宽断言） | `node logs/P8-EXIT-r3/developer-portal-core.adr056.mjs`（[补丁](./logs/P8-EXIT-release-readiness-r3/developer-portal-core.adr056.patch)） | **exit 1** | 仅将 `collectionId: null` 改为 `rootNodeId: null`；line 616 因 `export` 模式 `<script data-reader-analytics-config>` 含 `siteId` 按原严格字面断言报错 `exported pages leak internal identity site_*` |
| 诊断导出核验（限定例外仅在配置块） | `node logs/P8-EXIT-r3/developer-portal-diagnostic.mjs`（[补丁](./logs/P8-EXIT-release-readiness-r3/developer-portal-diagnostic.patch)） | **exit 0** | 全部 6 个 Portal HTML 页面中 `siteId` 严格各出现 1 次（`siteOccurrences === 6`）且仅位于 `data-reader-analytics-config`，其余位置与内部 ID 均为 0（19 组契约校验 HTTP 交互通过） |
| 双模式 Portal + Analytics 实栈验收 | `node logs/P8-EXIT-r3/portal-analytics-dual-mode.mjs` | **exit 0** | Multi-Site 6 个 Portal 路由 + 2 个 JS 脚本 `siteId`/`coreBaseUrl` 为 **0**，`_gateway/analytics` 真实落库 PV=2、Feedback=1；Static Export 6 HTML `siteId` 仅位于 `data-reader-analytics-config`，跨站浏览器上报累计落库 PV=4、Feedback=2 |

### 1.2 残余 B：素材目录切换窗口 `/versions/N/content` 原件请求

- **根因定位与最小修复**：
  1. [AssetPreview.tsx](../../../apps/admin-web/src/components/assets/AssetPreview.tsx) 中 `useDerivedPreview` 在 SVG `image.previewState === "ready"` 时仍走 `isDirectVectorPreview`（触发 `/versions/N/content`）而非 Worker 已生成的栅格缩略图，同时 `LazyAssetPreview` 卸载清理缺少异步取消守卫；已收紧为 `directVector = mode !== "preview" && Boolean(input.loadVector) && isDirectVectorPreview(image, mediaType)`（仅非 `"ready"` 的 `unavailable` SVG 预览才允许 `loadVector`），并为 `IntersectionObserver` 增加 `cancelled` 卸载护栏。
  2. [AssetViewer.tsx](../../../apps/admin-web/src/components/assets/AssetViewer.tsx) 同步更新 `directVector` 文案判定与 `useDerivedPreview` 一致。
  3. [AssetManagementView.tsx](../../../apps/admin-web/src/components/assets/AssetManagementView.tsx) 增加同步态推导 `isScopePending = cursorScope !== queryKey`，在切换目录/筛选/排序的首帧即刻卸载旧目录卡片，消除异步 `useEffect` 更新前的 1 帧滞留窗口。
  4. [p8-t028-ui-perf.test.ts](../../../apps/admin-web/src/tests/p8-t028-ui-perf.test.ts) 新增回归单测，验证 `previewState="ready"` SVG 只读衍生预览、不读原件，且 `LazyAssetPreview` 卸载后忽略晚到观察者回调（`@docfabric/admin-web` 837/837 通过）。
- **零放宽断言实测**：

| 校验项 | 命令 / 脚本（cwd: `/Users/xiaogang/github/jacktea/DocFabric`） | 结果 | 说明 |
| --- | --- | --- | --- |
| 原版未改脚本 | `node scripts/asset-viewer-core.mjs` | **exit 1** | line 378 调用已按 `ADR-056` 退役的 `POST /spaces/{spaceId}/collections` 返回 `404` |
| ADR-056 适配（Round 1 & Round 2，未放宽第 22 步等任何业务断言） | `node logs/P8-EXIT-r3/asset-viewer-core.adr056.mjs`（[补丁](./logs/P8-EXIT-release-readiness-r3/asset-viewer-core.adr056.patch)） | **exit 0 × 2 轮** | 两轮均为 `P2-T040: 36 passing groups`，第 22 步 ~2,400 素材建目录并切换 `since(folderViewStart, contentPattern).length === 0`（零原件请求）；其中适配含退役 `Collection`、代理剔除 `content-length`（修复 gzip 解压长度不匹配）、`P2-T141` 可折叠右栏列数变化 |
| 10 轮 SVG 目录切换 CDP 压测 | `node logs/P8-EXIT-r3/svg-folder-switch-cdp.mjs` | **exit 0** | 12 个 `ready` SVG + 6 个 `<foreignObject>` `unavailable` SVG，`Network.setCacheDisabled(true)` 下快切（60–120ms）与稳态切换共 10 轮：首访 `raster` 获取 8 次缩略图、0 次 `/content`；`ready` SVG 全程 0 次 `/content`；由 `mixed` 切回 `raster` 0 残留 `/content` |

---

## 2. Clean Install 与全仓 10/10 根门禁

### 2.1 Clean Detached Worktree 冷安装与构建测试顺序

- 在干净脱离工作区 `/tmp/docfabric-p8-clean-6475`（基于 `5f175db0` 应用本次代码与文档补丁，确认 `test ! -d node_modules`）实测：
  - `pnpm install --frozen-lockfile && pnpm toolchain:check && pnpm format && pnpm lint && pnpm test && pnpm build && pnpm validate-contracts && pnpm codegen:check`
  - **结果**：**`exit 0`**（总耗时 `6m13s`，打印 `CLEAN_INSTALL_PASS`），已执行 `git worktree remove --force` 清理完毕。

### 2.2 前端内嵌与主工作区 10/10 根门禁

- 已于本次前端修改后执行 `pnpm console:embed` 刷新 `backend/internal/console/dist/`（`/admin/` 基路径），随后在 `/Users/xiaogang/github/jacktea/DocFabric` 运行完整 10/10 根门禁：
  - `toolchain:check` (`0s`, exit `0`)
  - `validate-contracts` (`20s`, exit `0`, 141 KDoc fixture 条目一致)
  - `codegen:check` (`2s`, exit `0`, OpenAPI `0.101.0` / 292 操作可复现)
  - `db:smoke` (`5s`, exit `0`, 10 迁移 / 148 表)
  - `db:constraints` (`54s`, exit `0`)
  - `worker:smoke` (`25s`, exit `0`)
  - `lint` (`18s`, exit `0`)
  - `test` (`161s`, exit `0`)
  - `build` (`29s`, exit `0`)
  - `core:integration` (`130s`, exit `0`, 110 份 Publication manifest、`4308` 条 HTTP 响应覆盖 `292/292` OpenAPI 操作、`3342` 条 Core 事件、`346` 条通知事件)
  - 详见 [P8-EXIT-release-readiness-r3-gates.json](./P8-EXIT-release-readiness-r3-gates.json) 与 [日志目录](./logs/P8-EXIT-release-readiness-r3/)。
- 结合前序交付：[P8-T026](./P8-T026.md)（Plan §5 SLA 与两轮 19 checks 全栈验收）与 [P8-T028](./P8-T028.md)（认证首锁、56.01 MiB + S3 503 退避、Analytics 线性度与历史表、RAG 9,000 IP 网关、`?demo=fixture` 25 页）。

---

## 3. 判定结论与未关闭残余范围

- **当前判定**：`P8-EXIT.release_readiness.result = "not_ready"`，`review = "self_review_passed"`（自审）。
- **已关闭项**：
  1. 素材目录切换窗口 `/versions/N/content` 竞态与 `ready` SVG 误读原件缺陷已修复、单测与两轮真栈 + 10 轮 CDP 压测关闭；
  2. Multi-Site Portal 零 `siteId`、双模式 Analytics 入库、与 `P6-T006` / `ADR-047` 设计例外均已实测与落盘；
  3. Clean Install CI 顺序与 10/10 根门禁、内嵌控制台均已通过。
- **保留 `not_ready` 的唯一客观原因（未放宽原断言）**：
  1. 严格未改的 `scripts/developer-portal-core.mjs` 与 `scripts/asset-viewer-core.mjs` 因仍调用 `ADR-056` 已退役的 `Collection` / `SiteSource.collectionId` 字段而各自在准备阶段退出 `1`；
  2. 即使仅做 `ADR-056` `rootNodeId` 适配且不放宽任何业务断言的 `developer-portal-core.adr056.mjs`，其 `export` 模式仍因 `<script data-reader-analytics-config>` 携带 `siteId` 在 line 616 退出 `1`。
- **环境变量/测试边界限制**：所有容器验证均使用带随机端口与隔离名称的一次性容器（未触碰 `docfabric-dev-*` 与 `:5173`/`:8080`）；本轮未测试非 Chromium 浏览器、真实外部 OIDC IdP 或公网 TLS/CDN。
