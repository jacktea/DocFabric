# P2-T121 下一会话交接 — `P2-E27` 画板内容块与私有组件集成首项启动

- 生成时间：2026-12-04
- 规划基线：`main@0cf11eda`（现有契约事实：OpenAPI `0.94.0` / 198 操作、数据库迁移 v1.0 squashed 基线 `0001_core.sql` 共 1 迁移 / 137 表 / 42 `z_core_change` 触发器）
- 批次状态：`P2-E27`（`P2-T121`～`P2-T126`）已完成立项规划落盘；**`P2-T121` 为 `Ready`（待用户授权开工）**，`P2-T122`～`P2-T126` 为 `Planned`

## 1. 当前进度与已冻结三项产品边界

用户已明确拍板以下边界，后续各任务严禁偏离：

1. **私有包分发（Vendored Compiled Tarball）**：从 `/Users/xiaogang/github/jacktea/drawing-board` 打包 `@drawing-board/designer`（`"files": ["dist"]`，纯编译后 ESM + `.d.ts` + DedicatedWorker 产物，**不含源码**，~1.29 MB）放入 `vendor/packages/drawing-board-designer-0.2.0.tgz`；**仅在 `apps/admin-web` 声明依赖并动态懒加载**，`kdoc-schema`、`kdoc-tiptap`、`kdoc-renderer`、`kdoc-editor`、`site-renderer` 及 `site-renderer.Dockerfile` 全程零私有包依赖；`backend.Dockerfile` 补齐 `COPY vendor ./vendor`。
2. **业务范围与 KDoc 模型**：`drawingBlock` 作为 KDoc V1 通用基础块，统一在 **Document、Snippet、FAQ** 三类编辑器开放；KDoc 只存轻量的 `(drawingId, version, title?, width?, align?)`，绝不内嵌 `ViewSchema` JSON；画板源数据与生成物脱离素材库（`assets`）存入项目级独立表 `drawings` / `drawing_revisions` / `drawing_content_references`（三产物：`schema.json` + 净化 `svg` + 可选导出 `png`），全展示端统一通过 `<img src="...">` 渲染静态 SVG。
3. **AI 边界**：一期不集成 `@drawing-board/ai-plugin`，不接入外部业务模型树协调器（注入 `modelElements = []`），不新增独立画板管理台账页。

## 2. 关键代码与契约锚点

- **源私有包仓**：`/Users/xiaogang/github/jacktea/drawing-board/packages/designer/package.json`（`exports`：`.` / `./svg` / `./v2-layout`；外部依赖仅 `@antv/x6`、`tslib`）与 `/Users/xiaogang/github/jacktea/drawing-board/tools/pack-consumer-smoke.mjs`（DedicatedWorker 触发模式与 `importMermaidAsync` 用法）。
- **Admin-Web 构建与容器接线**：`apps/admin-web/package.json`、`apps/admin-web/vite.config.ts`、`scripts/console-embed.mjs`、`deploy/docker/backend.Dockerfile`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`。
- **静态边界守卫**：`apps/admin-web/scripts/check-ui-boundaries.mjs`（所有 `.tsx` 须登记至 `docs/design/admin-ui-migration-inventory.json`）。

## 3. 非目标边界（`P2-T121`）

- 不修改 `packages/kdoc-schema/schema.json`、`packages/publication-schema/`、`api/openapi.yaml` 或新增数据库迁移（归 `P2-T122`）；
- 不修改 `packages/kdoc-renderer`、`packages/kdoc-editor`、`apps/site-renderer` 或 `deploy/docker/site-renderer.Dockerfile`；
- 不新增生产页面或业务 API，仅完成私有包 Tarball 接入、同步脚本、Vite 8 / `/admin/` DedicatedWorker 浏览器冒烟与 Dockerfile 接线；
- 启动前若当前位于 `main`，请向用户确认或按规则新建 `codex/drawing-board-block` 分支后开展。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T121 为 Ready，P2-T122～P2-T126 为 Planned）
2. docs/issues/phase-2/P2-T121.md 与 docs/issues/phase-2/README.md#p2-e27
3. docs/adr/ADR-064-drawing-board-block.md、docs/design/drawing-board-block-spec.md、docs/plans/drawing-board-block-plan.md
4. 参考源仓打包与接线文件：/Users/xiaogang/github/jacktea/drawing-board/packages/designer/package.json、/Users/xiaogang/github/jacktea/drawing-board/tools/pack-consumer-smoke.mjs、apps/admin-web/vite.config.ts、deploy/docker/backend.Dockerfile

请开始执行 P2-T121（Vendored 私有包接入、Vite 8 / `/admin/` DedicatedWorker 冒烟与 Docker 接线）：
1. 如当前不在特性分支 `codex/drawing-board-block`，请按仓库规则基于当前授权基线新建/确认分支后开始；
2. 编写 `scripts/sync-drawing-board-tarball.mjs`，从 `/Users/xiaogang/github/jacktea/drawing-board` 构建并打包 `@drawing-board/designer` 为纯编译产物 `vendor/packages/drawing-board-designer-0.2.0.tgz`（校验不含 `src/` 源码）；
3. 仅在 `apps/admin-web/package.json` 接入 `file:../../vendor/packages/drawing-board-designer-0.2.0.tgz` 并更新 `pnpm-lock.yaml`；在 `apps/admin-web/vite.config.ts` 配置 `optimizeDeps: { exclude: ["@drawing-board/designer"] }`；在 `deploy/docker/backend.Dockerfile` 补齐 `COPY vendor ./vendor`（不得触碰 `site-renderer.Dockerfile` 与 `packages/*` 依赖）；
4. 编写浏览器冒烟测试分别在 Vite Dev（5173）与 `pnpm console:embed`（`DOCFABRIC_ADMIN_BASE=/admin/`）下懒加载 `@drawing-board/designer`，真实触发 `importMermaidAsync` 与 `toSvg()`，验证 5 个 DedicatedWorker 脚本均返回 200 且无 404/console.error/pageerror；
5. 运行 `pnpm validate-contracts`、`pnpm codegen:check`、`pnpm lint`、`pnpm test`、`pnpm build` 全部 exit 0，留存 `docs/issues/evidence/P2-T121.md` 与 `docs/issues/handoffs/P2-T122-next-session.md`，自审收口 `P2-T121`。
```
