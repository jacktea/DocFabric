# 下一会话提示词 — P4-T005（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T005 — 读者搜索 API 与界面**。本提示词在用户授权后执行；一次只完成 `P4-T005` 一项任务，不自动遍历 Phase 4 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 27 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（Phase 4 与冻结规则 9）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit`。
2. 读取本项与前置：[P4-T005 规格](../phase-4/P4-T005.md)、[P4-T004 规格](../phase-4/P4-T004.md) 与其 [证据](../evidence/P4-T004.md)/[自审](../evidence/P4-T004-review.md)/[台账](../evidence/P4-T004-commands.json)、[P4-T003 证据](../evidence/P4-T003.md)（管理查询的权限裁剪/503 语义）、[P4-T001 证据](../evidence/P4-T001.md)。
3. **必读实现契约**：
   - [ADR-030](../../adr/ADR-030-search-projection-isolation.md) 全文，尤其 P4-T004 Addendum（读者 gate、`serving_state='serving'`、`indexId`、切换窗口与查询期责任）。
   - `packages/search-projection-schema/manifest.json` 读者投影：`queryEntry.httpContract` 仍为 `not-delivered-in-p4-t001`、`deferredTo.reader=["P4-T005"]`；读者 `index.primaryKey="indexId"`。
   - `packages/search-projection-schema/reader-document.schema.json`（封闭字段集；无 ACL/Space/编校态）。
   - `backend/internal/search/reader_project.go`（`LoadServingPublication` 是查询期必须复用的 gate 逻辑）、`meili.go`（读者索引身份/可过滤属性）。
   - `backend/internal/core/publication_public.go`（公开读取的 gate 与 404/503 语义，查询必须同形）。
4. 先现场检查 Git 状态并复跑本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-T005-audit.mjs
```

`P4-T005-audit.mjs` **exit 0 才可开工**；认领后 registry 推进按台账双录惯例如实登记。

### 2026-11-06 基线更新（P4-T004 交付后）

- 分支 `codex/phase-4-search`；P4-T004 的交付物按用户限制**未 commit**，`git status` 会显示 `backend/internal/search/reader_*`、`backend/internal/worker/reader_projection.go`、`cmd/reader-search-rebuild`、`scripts/reader-search-core.mjs`、契约/证据等改动。**不要 reset、覆盖或清理这些交付物**。
- 以现场 `git rev-parse HEAD`（当前 `6597103`）为基线新建 `docs/issues/evidence/P4-T005-audit.mjs`：冻结 P4-T004 交付物在位（读者索引/消费者/重建/17 条矩阵/真实栈证据）、registry 只允许 P4-T005 漂移、27 份迁移、OpenAPI 0.29.0 / 90 操作 / 58 路径、共享渲染包与 P2-T034 交付物在位；把 P4-T004 交付文件与本项新增文件加入 owned 集合。若调度方决定先把 P4-T004 提交，则改用提交后的 tip 为基线。
- **不要**放宽 `P4-T003-audit.mjs` 或 `P4-T004-audit.mjs` 的历史白名单；它们在当前基线/后续交付后可能按预期失败，只登记、不作门槛。

## 开工顺序（新会话）

1. 现场核验：`git status --short --branch`、`git rev-parse HEAD`、`git log -4 --oneline`；期望分支 `codex/phase-4-search`，P4-T004 交付物在位。
2. 按上节读规格、契约与前置证据；**不要**用放宽历史审计的方式让任何门槛变绿。
3. 细化 `docs/issues/phase-4/P4-T005.md`（outline→execution）：写清正式文件、查询参数/响应 Schema、权限与 gate 语义、逐项验收、失败/空/加载/错误状态、命令；同步 registry 后从 Planned 转 Ready。
4. 新建 `P4-T005-audit.mjs`（基线见上），先跑 exit 0 并登记台账，再认领。
5. 实现顺序建议：OpenAPI 加法式新增读者搜索操作 + codegen/fixtures → `backend/internal/core` 查询 handler（查询期 gate + Meilisearch 查询）→ 读者 UI（复用 P2-T034 共享渲染器/站点读者基线）→ 单元/契约测试 → 真实栈脚本与证据。
6. 验证与收尾：`pnpm lint` / `test` / `build` / `validate-contracts` / `codegen:check`、四项 smoke、`pnpm core:integration`、`go test ./...`，以及真实 PostgreSQL + RustFS + Meilisearch + Core + Worker 的查询集成与浏览器验收；更新 Issue 执行记录、registry、`STATUS.md`、evidence、commands ledger；自审后再标记 Done。

## 已核实的实现事实（避免重复踩坑）

- 读者索引 uid `docfabric_reader_v1`，主键 `indexId`；文档字段由 `reader-document.schema.json` 封闭；filterable：`siteId`、`publicationId`、`documentId`、`locale`、`kind`、`audience`；searchable：`title`、`bodyText`。
- 读者 gate 必须**查询期实时读取数据库**：`sites.serving_state='serving'`、`current_publication_id` 非空、`site_activation_heads.build_id` 属于该 Publication 的成功构建、Publication 属于该 Site；公开读取对非 public access / 停用 / 未知站点返回同形 404，对 gate 半成立返回 503。查询 handler 必须复用 `search.LoadServingPublication`（或同构逻辑），并把 `siteId` + 当前 `publicationId` 固定进 Meilisearch filter；**绝不信任索引里的 publicationId**。
- 索引切换窗口：激活/回滚时先整 family 原子写入，再删其他 family；删除失败时旧 family 可能短暂残留。查询期 head 绑定是“绝不混合”的最终保证，必须以真实运行证明。
- `publications.manifest` 的 `site.access.mode` 当前只允许 `public`；restricted 运行时鉴权属 Phase 7。读者查询不得因 `audience` 或 access 模式自行扩权；非 public 应与公开读取同形不可见。
- Snippet 精确修订、fallback 语义已固化在读者文档：`locale` 是目标 Locale，`actualLocale` 是实际内容 Locale，`localeFallback` 必须等于两者不等；查询展示不得把回退说成已翻译。
- 管理端查询（P4-T003）的 503 `SEARCH_UNAVAILABLE`、拒绝路径零计数/零标题泄露、非成员 404 同形是读者查询必须对齐的诚实故障语义。
- Meilisearch v1.55 的 filter 删除必须用 `POST /indexes/{uid}/documents/delete`；`DELETE /documents` 会忽略 filter 并清空索引（P4-T004 实测）。
- 本项预期新增 OpenAPI 操作（读者搜索）并 bump 版本/操作数/路径/cases/codegen；不要新增数据库迁移（查询只读索引 + 现有 gate 表）；迁移应保持 27 份。
- UI 选定原型：站内搜索 `814def0976a1498d853548dcf39cbefb`（以原型索引与最终决定为准）；必须核对加载/空/错误/无权限状态、键盘焦点与响应式。浏览器不得直连 Meilisearch（`browserAccess.direct=false`）。
- 不交付：指标口径/实现（P4-T006）、系统性重建/重试/权限变更矩阵（P4-T007）、首个文档闭环与联合验收（P4-T008）。

## 分支

沿用 Phase 4 共享分支 `codex/phase-4-search`。不要新建分支，不要切回其它 phase 分支提交。P4-T004 交付物未 commit；先确认调度方是否要求本地提交，未获授权不要 push/merge/deploy。

## 任务边界（严格）

- 交付：读者搜索 API 与界面。查询必须绑定当前站点 Active Publication，且与公开读取的 gate/404/503 同形。
- 不交付：指标（P4-T006）、系统矩阵（P4-T007）、联合验收（P4-T008）。
- 保持管理端与读者端索引/查询物理隔离，不破坏已交付的管理端搜索与读者索引投递。

## 必须保持的产品语义

1. 读者仅检索当前 Site 的 Active Publication；草稿、未激活快照/构建、受限预览永不进入结果。
2. 权限/可见性在查询期解析；陈旧索引永不授权；拒绝路径不得泄露标题、片段、高亮、facets 或计数。
3. 激活/回滚严格原子生效；查询绑定数据库当前 head，绝不返回混合 Publication 内容。
4. 浏览器端不得直接访问搜索引擎；索引凭证 server-only。
5. Audience 只是分类，不是授权；公开站点非 Public 来源的管理员风险确认语义不得被查询绕过。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-T005-audit.mjs` exit 0。
- [ ] 读者查询只返回当前 head，切换/回滚后无混合；停用/无 head/非 public 与公开读取同形。
- [ ] 草稿/未激活候选不泄露；拒绝路径零标题/计数泄露；Meili 故障诚实 503。
- [ ] 全量根命令、smoke、core:integration 与真实查询/浏览器集成全部通过。
- [ ] 未 push/merge/deploy；未启动后续任务。
