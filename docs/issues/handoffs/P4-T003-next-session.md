# 下一会话提示词 — P4-T003（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T003 — 管理端搜索 API 与页面**。本提示词在用户授权后执行；一次只完成 `P4-T003` 一项任务，不自动遍历 Phase 4 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 27 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（Phase 4 与冻结规则 9）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit`。
2. 读取本项与前置：[P4-T003 规格](../phase-4/P4-T003.md)、[P4-T001 规格](../phase-4/P4-T001.md) 与其 [证据](../evidence/P4-T001.md)、[P4-T002 规格](../phase-4/P4-T002.md) 与其 [证据](../evidence/P4-T002.md)/[自审](../evidence/P4-T002-review.md)；Phase 4 概览 `docs/issues/phase-4/README.md`。
3. **必读实现契约（P4-T002 交付，本项的形状来源）**：
   - [ADR-030](../../adr/ADR-030-search-projection-isolation.md)（含 **2026-11-02 补记**：引擎键 `indexId`、消费者组合语义、投递状态与 filterable attributes）。
   - `packages/search-projection-schema/manifest.json` — 管理侧 `queryEntry.httpContract` 仍为 `not-delivered-in-p4-t001`、`deferredTo.admin=["P4-T003"]`；`delivery.indexWrite.admin=true`、consumer `admin-search-projection-v1`。**本项交付查询后必须同步该字段与校验器，并保持事件分类逐项不变。**
   - `admin-document.schema.json`（含可选 `indexId` 引擎键）、`fixtures/cases.json`（15 条）、`scripts/search-projection-contract.mjs`（`adminEngineKey` 导出、delivery/分类/引擎键断言）。
   - `backend/internal/search/`（索引身份 `docfabric_admin_v1`、主键 `indexId`、filterable attributes `projectId/spaceId/documentId/locale/editorialState`、`project.go` 真源读取口径）与 `backend/internal/worker/search_projection.go`（v1 写入形状）。
4. 读取权限与查询先例：`backend/internal/core/permissions.go`、`permissions_guard.go`（有效权限合成：Project membership + Space grant + Document 例外，`permission_generation`）、`documents.go`（权限过滤列表的 cursor/snapshot 模式）、`coreapi`（生成接口）与 `api/openapi.yaml` 当前 **0.24.0 / 89 操作 / 57 路径**。
5. 读取 UI 基线：`docs/design/REVIEW-INDEX.md`（管理端搜索 `ce18655b44aa48dd935183fc8eae0953`）、`docs/design/STATE-ACCEPTANCE-MATRIX.md`（"管理搜索"行）、`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`；`apps/admin-web` 既有搜索/空态/错误态与键盘焦点先例（P2/P3 页面证据）。**原型纠正：管理端搜索页面不展示索引/同步类技术说明。**
6. 先现场检查 Git 状态并复跑本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-T002-audit.mjs
```

`P4-T002-audit.mjs` **exit 0 才可开工**。认领后 registry 推进会使它按预期失败（冻结基线行为，参见 P4-T001/P4-T002 台账的双录惯例）；开工判定用**认领前**的那次运行，并在台账中如实登记两次。

## 分支

沿用 Phase 4 共享分支 `codex/phase-4-search`（P4-T001/P4-T002 已在其上完成）。不要新建分支，不要切回其它 phase 分支提交。

## 任务边界（严格）

- 交付：**管理端搜索查询**——additive OpenAPI 操作（Project 范围、按查询期 Core 有效权限裁剪的检索：标题/摘要/highlight/分页/聚合/计数，拒绝路径零计数泄露；类型/Locale/编校态/适用产品版本等适用过滤；中文检索由真实 Meilisearch 验证）；管理端搜索页面（按选定原型，含加载/空/错/无权限状态、键盘焦点、响应式；页面不展示索引/同步技术说明）。
- 不交付：读者侧搜索（P4-T004/T005）、指标口径实现（P4-T006）、重建/重试/权限变更完整矩阵（P4-T007）、联合验收（P4-T008）。
- 加法式契约：OpenAPI 版本推进（0.24.0→下一 additive 版本）并同步 **OpenAPI fixture、codegen（`pnpm codegen:check`）、`api-protocol.mjs` 断言、admin-web core client**；`manifest.json` 的 `queryEntry.httpContract`/`deferredTo.admin` 与 `delivery.queryHandler` 同步为已交付，Node/Go 校验器与单测同改；历史 fixture 逐字节保留（`P4-T002-audit.mjs` 会冻结）。
- 迁移：本项**不预设**需要新迁移。若确需（如查询快照/幂等表），追加 0028 并同步 `backend/migrations/manifest.json`（27→28）、`db-smoke`/`db-constraints` 表数、迁移测试清单与固定审计；不得修改既有 27 份迁移。
- 浏览器侧不得出现 Meilisearch 索引名或凭证；查询必须经 Core server（`browserAccess.direct=false` 的合同扫描保持 0 违规）。

## 必须保持的产品语义（本项最易出错的五条）

1. **权限只在查询期解析**：不得把 ACL 烘焙进索引；查询时用 Core 有效权限合成（Project membership + Space grant + Document 例外 + `permission_generation`）过滤 `documentKey` 内嵌的 `projectId/spaceId/documentId`。撤权立即生效；陈旧索引永不授权。
2. **拒绝路径零泄露**：无权限/不可见的标题、摘要、命中片段与**计数**都不得返回；拒绝与不存在同形（404/空结果语义按既有 API 先例，不得泄露存在性）。
3. **管理侧覆盖全部编校态**：`draft`/`in_review`/`approved`/`archived` 都可检索；正文文本来自 WorkingCopy（索引里已经是），不得用已批准修订替代。
4. **索引身份**：索引 `docfabric_admin_v1`、主键 `indexId`（`adm-<len>-<projectId>-<len>-<documentId>-<locale>`），`documentKey` 是逻辑身份；过滤器使用 `formatId` 与既有 `adminEngineKey` 派生规则，不得发明第二套键。
5. **读者隔离**：不触碰 `docfabric_reader_v1` 或读者合同；管理查询不得返回发布相关内容。

## 验收标准落点（开工细化时写进 Issue 的 execution 规格）

- **每次查询验证用户权限**：每个请求在 Core 事务内重新合成有效权限（不用缓存权限位）；权限变更（grant/revoke/custom）后同一查询立即变化；无权限 Space/Document 的标题、片段、计数零泄露（正反例）。
- **结果计数和过滤一致**：`estimatedTotalHits`/分页与过滤（类型/Locale/编校态/版本）口径一致；过滤不改变权限裁剪结论；中文查询命中与 highlight 在真实 Meilisearch 上验证（记录版本与设置）。
- **界面无虚构索引节点/性能保证**：页面不展示索引名、同步状态、响应时间保证或技术说明；空/错/加载/无权限状态与原型一致；键盘焦点与响应式实测。
- **失败与限制**：Meilisearch 不可达时的 API 行为（诚实错误、不返回半成品/零计数冒充成功）与页面错误态；未验证项如实登记。

## 验证要求

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。Go PATH 用 `bash -c 'export PATH=$HOME/.go/go1.25.5/bin:$PATH; ...'` 显式前置（登录 shell 会重排 PATH；P3-EXIT/P4 曾因此首跑失败，需双录）。
- 四 smoke：`pnpm db:smoke`、`pnpm db:constraints`、`pnpm server:smoke`、`pnpm worker:smoke`。
- `pnpm core:integration`（既有业务不回归；OpenAPI 操作数随新增操作更新断言）。
- **新增/扩展真实集成**：一次性 PostgreSQL + RustFS + 真实 Meilisearch + 真实 Core server + 真实 Worker（可复用 `scripts/admin-search-core.mjs` 的容器/引导模式，但查询验收应**另建场景**：四态检索、权限裁剪正反例、计数一致、中文/highlight/分页/过滤、拒绝零泄露、Meili 不可达错误态）。环境不可用须如实登记，不得以假通过替代。
- UI：Playwright 实测选定原型页面（加载/空/错/无权限、键盘焦点、响应式），截图与 journey 证据按既有惯例落盘；交付前用 visual-judge 做单一视觉验收门（不要自己先看页面图再送审）。
- 异步命令持久独立日志到 `docs/issues/evidence/logs/P4-T003/`；台账 `docs/issues/evidence/P4-T003-commands.json` 每项记录实际 cwd、命令、退出码、结果与日志路径，**超时不算通过**。
- 完成后标记 Review →（无第二执行者时）标注"自审"的自审 → Done，并同步 Issue Execution Record、registry（status/specification/owner/review）、`STATUS.md` 与 Phase 4 README。
- 新增固定审计 `docs/issues/evidence/P4-T003-audit.mjs`（模式照 `P4-T002-audit.mjs`：固定基线字节比对、允许文件白名单、registry 仅目标 Issue 漂移、契约/迁移计数断言、台账 cwd 与退出码校验、历史文件受保护、**钉住 OpenAPI 新操作与 manifest 查询交付状态**）。
- 完成后**准备 P4-T004 交接提示词**（`docs/issues/handoffs/P4-T004-next-session.md`），不自动开始。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-T003-audit.mjs` exit 0。
- [ ] OpenAPI 新操作 additive、fixture/codegen 同步、`manifest.json` 查询交付状态与校验器一致；事件分类逐项不变。
- [ ] 每次查询重新合成权限；撤权后立即生效；无权限标题/片段/计数零泄露（真实运行证据）。
- [ ] 计数与过滤口径一致；中文/highlight/分页在真实 Meilisearch 上验证。
- [ ] 页面与原型一致（无索引/同步技术说明）、四态齐全、键盘焦点与响应式实测、visual-judge 通过。
- [ ] 未触碰读者侧（`docfabric_reader_v1` 不创建）、未实现指标/重建矩阵。
- [ ] 迁移若新增则 0028 与全部计数断言同步；否则 27 份逐字节不变。
- [ ] 未 push/merge/deploy；未启动 P4-T004。
