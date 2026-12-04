# P2-T122 下一会话交接 — `P2-E27` 画板契约与数据库前向迁移底座

- 生成时间：2026-12-04
- 当前基线：`codex/drawing-board-block`（基于 `main@0cf11eda`，含 `P2-T121` 交付提交前工作区）
- 批次状态：`P2-T121` 已 **Done**（`self_review_passed`）；**`P2-T122` 为 `Ready`（待用户授权开工）**，`P2-T123`～`P2-T126` 为 `Planned`

## 1. 当前进度摘要

- `P2-T121` 已完成私有包 `@drawing-board/designer@0.2.0` 的编译后 Vendored Tarball 接入（[`vendor/packages/drawing-board-designer-0.2.0.tgz`](../../../vendor/packages/drawing-board-designer-0.2.0.tgz)，零 `src/` 源码）及同步校验脚本 [`scripts/sync-drawing-board-tarball.mjs`](../../../scripts/sync-drawing-board-tarball.mjs)；
- 已完成单边界接入（仅 `apps/admin-web/package.json` 依赖）、`vite.config.ts` 的 `optimizeDeps.exclude`、`deploy/docker/backend.Dockerfile` 的 `COPY vendor ./vendor` 与离线 lockfile 容器阶段验证；
- 已通过 [`scripts/p2-t121-drawing-worker-smoke.mjs`](../../../scripts/p2-t121-drawing-worker-smoke.mjs) 在 Vite Dev 与 `DOCFABRIC_ADMIN_BASE=/admin/` 生产静态服务下验证 `<drawing-board-designer>` 懒加载及全部 5 个 DedicatedWorker（HTTP 200，零 404/console.error/pageerror）；
- 根级 `validate-contracts`、`codegen:check`、`lint`、`test`、`build` 全部 exit `0`（详见 [P2-T121 证据](../evidence/P2-T121.md)）。

## 2. `P2-T122` 关键代码与契约锚点

- **KDoc V1 契约**：`packages/kdoc-schema/schema.json`、`packages/kdoc-schema/fixtures/cases.json`、`scripts/kdoc-contract.mjs`、`scripts/kdoc-validator.mjs`、`backend/internal/kdoc/`、`packages/kdoc-tiptap/`、`scripts/kdoc-tiptap-codegen.mjs`。
- **Publication V3 契约**：`packages/publication-schema/schema-v3.json`、`packages/publication-schema/faq-payload-v3.schema.json`、`packages/publication-schema/fixtures/`、`scripts/publication-contract.mjs`、`scripts/faq-payload-contract.mjs`、`backend/internal/publicationcontract/`。
- **OpenAPI `0.95.0` 与 Codegen**：`api/openapi.yaml`（当前 `0.94.0` / `261` 操作）、`api/PROTOCOL.md`、`api/README.md`、`api/fixtures/{cases,protocol}.json`、`scripts/api-codegen.mjs`。
- **数据库前向迁移 `0002_drawings.sql`**：`backend/migrations/0001_core.sql`（**严禁改动，保持逐字节不变**）、`backend/migrations/manifest.json`、`backend/migrations/README.md`、`scripts/db-smoke.mjs`、`scripts/db-constraints.mjs`。
- **Core 最小 `501` 存根与豁免**：`backend/internal/core/drawings.go`（新建）、`backend/internal/server/server_test.go`、`scripts/core-integration.mjs`（`runtimePendingOperations` 闭集登记 5 个新操作）。

## 3. 非目标边界（`P2-T122`）

- 不在 `P2-T122` 中实现 Core 画板业务运行时（RustFS 三产物落盘、SVG 净化、文本抽取）或 Publication 制品打包（归 [P2-T123](../phase-2/P2-T123.md)）；
- 不修改 `packages/kdoc-renderer`、`packages/kdoc-editor` 节点视图、`apps/admin-web` 业务 UI 或 `apps/site-renderer`（归 [P2-T124](../phase-2/P2-T124.md)）；
- 不修改 `backend/internal/transfer/`、`search/`、`ai/` 业务逻辑（归 [P2-T125](../phase-2/P2-T125.md)）；
- 保持 `backend/migrations/0001_core.sql` 逐字节不变，且**不新增 `z_core_change` 触发器**（维持 `42` 触发器）。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T121 为 Done，P2-T122 为 Ready，P2-T123～P2-T126 为 Planned）
2. docs/issues/phase-2/P2-T122.md、docs/issues/handoffs/P2-T122-next-session.md 与 docs/issues/phase-2/README.md#p2-e27
3. docs/adr/ADR-064-drawing-board-block.md（§D1、§D2、§D5）、docs/design/drawing-board-block-spec.md（§2、§3）、docs/plans/drawing-board-block-plan.md（§3、§4）

请在当前分支 `codex/drawing-board-block` 上开始执行 P2-T122（画板契约与数据库前向迁移底座）：
1. 在 `packages/kdoc-schema/schema.json` 的 `#/$defs/block` 新增封闭块 `drawingBlock`（`drawingId`, `version >= 1`, 可选 `title`/`width`/`align`, `additionalProperties: false`），补齐正反夹具与 `cases.json`，确保 TS/Go 两端 KDoc validator 结论一致；
2. 在 `packages/publication-schema/schema-v3.json` 与 `faq-payload-v3.schema.json` 新增向后兼容可选 `drawings[]`（`bindings.drawings[]` 与顶层 `drawings[]`）及正反 fixtures；
3. 将 `api/openapi.yaml` 由 `0.94.0` 向后兼容升级至 `0.95.0`，新增 `Drawings` Tag 下 5 个操作与 `DRAWING_SCHEMA_INVALID`、`DRAWING_SVG_UNSAFE`、`DRAWING_PAYLOAD_TOO_LARGE` 错误码（同步 `api/PROTOCOL.md`、`api/README.md`、`api/fixtures/{cases,protocol}.json`），运行 `pnpm codegen` 同步所有生成物；
4. 保持 `backend/migrations/0001_core.sql` 逐字节不变，新增 `backend/migrations/0002_drawings.sql`（2 迁移 / 140 表 / 42 `z_core_change` 触发器），建表 `drawings`、`drawing_revisions`、`drawing_content_references`、归档守卫与 `core_drawing_references(jsonb)`，同步 `manifest.json`、`db-smoke.mjs` 与 `db-constraints.mjs`；
5. 在 `backend/internal/core/drawings.go` 挂载 5 个诚实 `501` 路由存根、在 `server_test.go` 校验绑定并在 `scripts/core-integration.mjs` 登记 `runtimePendingOperations` 闭集；
6. 运行 `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm lint`、`pnpm test`、`pnpm build` 与 Go 定向单测全部 exit 0，留存 `docs/issues/evidence/P2-T122.md` 与 `docs/issues/handoffs/P2-T123-next-session.md`，自审收口 `P2-T122`。
```
