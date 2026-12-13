# V1 合并前历史脚本对齐与发布就绪终判（下一会话启动提示词）

`P8-EXIT` r3 已完成两项 r2 残余的实际代码修复、正式设计例外落盘、Clean Worktree 安装构建、`pnpm console:embed`、双模式 Analytics/Portal 实测与 10/10 根门禁；`codex/perf-bugfix` 保持本地分支状态（未 push / 未合并 `main` / 未开始 `P9-E01`）。由于本轮严格不修改/放宽 `scripts/developer-portal-core.mjs` 与 `scripts/asset-viewer-core.mjs` 的既有断言，`P8-EXIT.release_readiness.result` 仍按原版脚本退出码诚实登记为 `not_ready`。

## 当前进度摘要

- **素材目录原件竞态（已修复闭环）**：[AssetPreview.tsx](file:///Users/xiaogang/github/jacktea/DocFabric/apps/admin-web/src/components/assets/AssetPreview.tsx)、[AssetViewer.tsx](file:///Users/xiaogang/github/jacktea/DocFabric/apps/admin-web/src/components/assets/AssetViewer.tsx) 与 [AssetManagementView.tsx](file:///Users/xiaogang/github/jacktea/DocFabric/apps/admin-web/src/components/assets/AssetManagementView.tsx) 已修复 `previewState === "ready"` SVG 误读原件与目录切换 1 帧滞留窗口；新增单测后 837/837 通过；`ADR-056` 适配且未放宽业务断言的 `asset-viewer-core` 连跑两轮 36/36 全过，10 轮 SVG 目录切换 CDP 压测（含 60–120ms 快切与无缓存校验）实测 0 次 `ready` 原件请求、0 残留原件请求。
- **Portal `siteId` 与 `ADR-047` 口径（已正式对齐例外）**：[ADR-047](file:///Users/xiaogang/github/jacktea/DocFabric/docs/adr/ADR-047-analytics-events-retention.md) 与 [P6-T006](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-6/P6-T006.md) 已登记默认 Multi-Site 同源 `_gateway/analytics`（HTML/JS 零 `siteId`/`coreBaseUrl`）与显式静态 `export` 模式 `<script data-reader-analytics-config>` 正式例外；真实双模式端到端实测通过。
- **Clean Install 与根门禁（全绿）**：独立 Clean Detached Worktree 冷安装/格式/lint/test/build/contracts/codegen 全过；`pnpm console:embed` 已刷新；主仓 10/10 根门禁全部退出码 `0`（详见 [r3 复判报告](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/P8-EXIT-release-readiness-r3.md) 与 [r3 门禁台账](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/P8-EXIT-release-readiness-r3-gates.json)）。

## 契约与代码锚点

- 门禁与复判证据：[P8-EXIT-release-readiness-r3.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/P8-EXIT-release-readiness-r3.md) · [P8-EXIT-release-readiness-r3-gates.json](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/P8-EXIT-release-readiness-r3-gates.json)
- 历史脚本待适配差量参考：[developer-portal-core.adr056.patch](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/logs/P8-EXIT-release-readiness-r3/developer-portal-core.adr056.patch) · [developer-portal-diagnostic.patch](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/logs/P8-EXIT-release-readiness-r3/developer-portal-diagnostic.patch) · [asset-viewer-core.adr056.patch](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/logs/P8-EXIT-release-readiness-r3/asset-viewer-core.adr056.patch)
- 待用户拍板的历史脚本：
  - [scripts/developer-portal-core.mjs](file:///Users/xiaogang/github/jacktea/DocFabric/scripts/developer-portal-core.mjs)（行 446 仍用退役 `SiteSource.collectionId: null`；行 616 未按 `ADR-047`/`P6-T006` 例外排除 `export` 模式的 `<script data-reader-analytics-config>`）
  - [scripts/asset-viewer-core.mjs](file:///Users/xiaogang/github/jacktea/DocFabric/scripts/asset-viewer-core.mjs)（行 378 仍调已退役 `POST /spaces/{spaceId}/collections`；`/api` 本地代理未删 `content-length`）

## 非目标边界

- 未经用户明确授权，**不得** push、合并 `codex/perf-bugfix` 到 `main`、打发布 tag、部署镜像或开启 `P9-E01`（`Deferred`）。
- 若未获明确授权修改上述两条历史验收脚本，**不得**自行放宽原断言。

## 可直接复制使用的下一会话启动提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 的 codex/perf-bugfix 分支基于 P8-EXIT r3 复判收尾执行 V1 合并前最终转正核查（仅在明确授权范围执行，不自动 push / 合并 main / 部署 / 开始 P9-E01）：

先读：AGENTS.md → STATUS.md → docs/issues/registry.json 中 P8-EXIT.release_readiness 条目 → docs/issues/GATES.md#p8-exit → docs/issues/evidence/P8-EXIT-release-readiness-r3.md → docs/issues/handoffs/V1-merge-and-release-next-session.md。

请按用户明确授权执行二选一（以本轮指令为准，若未在指令中指定则先向用户确认一次）：
A) 授权同步更新两套历史验收脚本（docs/issues/evidence/logs/P8-EXIT-release-readiness-r3/*.patch）：
   1. 将 scripts/developer-portal-core.mjs 迁移至 ADR-056（SiteSource.rootNodeId: null）并按 ADR-047 与 P6-T006 正式设计例外显式剥离并校验 `<script data-reader-analytics-config>` 后继续执行严格零泄露断言，再补充 Multi-Site 模式下 0 siteId / 0 coreBaseUrl 校验；
   2. 将 scripts/asset-viewer-core.mjs 迁移至 ADR-056 统一树、修复本地静态代理 gzip 的 content-length 转发并适配 P2-T141 可折叠右栏可见范围校验（第 22 步零原件断言保持零放宽）；
   3. 在一次性隔离容器环境重跑更新后的 scripts/developer-portal-core.mjs 与 scripts/asset-viewer-core.mjs（绝不触碰 docfabric-dev-* 与 :5173/:8080）及 10/10 根门禁；全绿后将 P8-EXIT.release_readiness.result 更新为 ready 并本地提交。
B) 若用户仅裁决以 ADR-047/ADR-053 §5.1 Multi-Site 证据 + r3 实测为准直接合入 main：核对 codex/perf-bugfix 与 main 差异及升级停机窗口说明后，按用户后续明确指令执行本地合并前准备。
```
