# 下一会话提示词 — P7-EXIT 阻塞项修复（restricted publication policy + 官方发布路径）

在 `/Users/xiaogang/github/jacktea/DocFabric`，仅处理 **P7-EXIT 的两项阻塞项修复**。当前注册表中 P7-EXIT 为 `Blocked / blocked_pending_decision`；标准 1/3 已 Pass，标准 2 仅读者运行期 Pass。本任务的目标是修复两项契约/实现缺口、复跑 P7-EXIT，而不是先重复判定 Gate。新会话应先登记并认领一个修复 Issue（建议 `P7-T007`），完成后再按 `GATES.md#p7-exit` 三项标准复判。

## 必须读取

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md` Phase 7、`docs/issues/README.md`、`registry.json`、`DEPENDENCIES.md`、`docs/issues/phase-7/README.md`。
- `docs/issues/GATES.md#p7-exit`、`docs/issues/evidence/P7-EXIT.md`、`docs/issues/evidence/P7-EXIT-commands.json`、`docs/issues/evidence/logs/P7-EXIT/`。
- `docs/issues/phase-7/P7-T004.md`、`P7-T005.md`、`P7-T006.md` 及 `docs/issues/evidence/P7-T004.md`～`P7-T006.md`；重点读取 P7-T006 的 “Contract / implementation gaps found” 与 Limitations。
- ADR-022（Publication snapshot generation）、ADR-028（public reader）、ADR-041（Private Site runtime）、ADR-010、ADR-025、ADR-039、ADR-040、ADR-042。
- `packages/publication-schema/schema.json`、`packages/publication-schema/README.md`、`scripts/publication-contract.mjs`、`scripts/publication-contract.test.mjs`、`api/PROTOCOL.md`、`api/openapi.yaml`、`api/fixtures/cases.json`、`api/fixtures/protocol.json`。
- `backend/internal/core/publications.go`、`backend/internal/server/site_publications_integration_test.go`、`backend/internal/core/publication_public.go`、`backend/internal/core/publication_private.go`、`scripts/identity-access-joint-core.mjs`、`scripts/reader-search-query-core.mjs`。

## 当前基线与禁止事项

- 分支 `codex/phase-7-internal-knowledge-access`，基线 `3987d9b`；工作树含 P7-T006 验收资产与 2026-11-09 状态文档同步改动，须保留，不得 reset/覆盖。
- P7-T001～P7-T006 均 Done / self_review_passed；P7-EXIT 为 Blocked。Phase 7 交付为本地提交/工作树，未 push/merge/deploy。
- 本任务**只能**做修复两项阻塞项所需的 additive 契约/实现变更；不新增第五类角色、Team ACL、Collection ACL、受限用户组、JIT/SCIM；不改冻结的 Revision/Publication 历史制品；不改 Admin/Reader 搜索投影隔离规则。
- 不得改写历史证据（P7-T006 与 P7-EXIT 第一轮日志/截图）；新一轮证据放 `docs/issues/evidence/logs/P7-EXIT-r2/` 与 `docs/issues/evidence/P7-EXIT-r2.md`，旧文件保留。
- 未获明确授权不 commit/push/merge/deploy。当前分支保持本地。

## 开工决定：restricted policy 的表达方式

当前冲突是：Publication V1 `packages/publication-schema/schema.json:154-176` 的 restricted 分支要求 `policy:{policyId,revision}`，而 ADR-041 的运行时模型是“Organization 成员 + Project 继承角色”，没有 policy 对象/表。必须先选定一种正式表达，不能悄悄绕过：

- **方案 A（推荐，默认）**：additive 修订 Publication V1，使 restricted 允许 `{"mode":"restricted"}`；`policy` 若保留则改为可选 metadata，且明确“policy 不授予访问，访问由 ADR-041 实时 Project 角色判定”。同步 `packages/publication-schema/README.md`、examples/fixtures、validator tests 与 ADR-022/041 修正案。优点：不发明 policy 身份，不新增表/ACL，符合 ADR-041。
- **方案 B**：保留必填 `policyId/revision`，在 ADR 中定义“Project 成员策略”的固定身份/版本语义，并在每个 restricted manifest 写入该 policy。优点：不改 schema 必填形状；缺点：需要定义 policy 生命周期与版本，容易变成事实上的站点 ACL，需更严格的 ADR 论证。

除非用户在本会话开始时另行指定 B，**按方案 A 执行**；在 ADR 修正案中写明选择与理由。不要把 `policy` 当作授权依据，也不要用 SQL 合成行。

## 实施步骤

1. **登记与认领**
   - 新建 `docs/issues/phase-7/P7-T007.md`（用 `ISSUE-TEMPLATE.md`），建议标题“restricted publication policy contract and official publishing path”，Specification `execution`。
   - 在 `registry.json` 的 `issues` 增加 P7-T007：`phase: 7`、`epic: P7-E02`、`status: In Progress`、`depends_on: ["P7-T006"]`、`owner`、`review: not_started`、`path: phase-7/P7-T007.md`。
   - 在 P7-EXIT 的 `depends_on` 增加 `P7-T007`；Gate 保持 `Blocked`，不提前改 Done。
   - 同步 `DEPENDENCIES.md` 与 `docs/issues/phase-7/README.md`。

2. **ADR / 契约**
   - ADR-022 增加修正案：Phase 7 已交付受限运行时；snapshot gate 接受 `public|restricted`；manifest `site.access` 写入草稿的实际 mode；公开站点的 Audience 风险门保持仅 public。
   - ADR-041 增加 follow-up：restricted Publication 由官方 `createPublication` 生成；访问仍按 Organization 成员 + Project 继承角色实时判定；Publication V1 的 `policy` 处理按方案 A/B。
   - `packages/publication-schema/schema.json`：按方案 A 调整 restricted 分支（允许 `{"mode":"restricted"}`；如保留 `policy`，改为可选且不作为 ACL）；同步 `packages/publication-schema/README.md` 第 72 行附近的“必须携带固定 policyId/revision”表述。
   - `api/PROTOCOL.md`：删除/修正 “Public V1 has no restricted runtime policy” 与 “restricted draft access mode (Phase 7 policy contract)” 的旧表述，记录新的正式行为。
   - `api/openapi.yaml` `RollbackPolicy.access.mode`：additive 改为 `enum: [public, restricted]`；OpenAPI 版本按仓库惯例升到 **0.46.0**；不要新增操作。
   - 重新生成 codegen 产物（`pnpm codegen`），同步 `tools/codegen/manifest.json`、`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`backend/internal/codegenspike/replay.gen.go` 等生成物。

3. **后端发布路径**
   - `backend/internal/core/publications.go:610`：接受 `draft.AccessMode` 为 `public|restricted`（draft schema 已是该 enum），不再以 `/accessMode` 拒绝 restricted。
   - `backend/internal/core/publications.go:1276`：manifest `site.access` 使用 `draft.AccessMode`，不得硬编码 `public`；按方案 A/B 写入/省略 `policy`。
   - Audience 风险门保持 `if draft.AccessMode == "public"`；restricted 不应要求公开风险确认。
   - 确认 `publication_private.go` / `publication_public.go` 对 restricted manifest 的运行时读取不变；公开站点行为回归。
   - `backend/internal/server/site_publications_integration_test.go:233-239`：把 restricted 快照的 422 断言改为 201，并断言返回/manifest 的 `site.access.mode=restricted`、无 Audience 确认、公开路径仍 201；补充失败路径（例如非法 mode/归档/权限）如适用。

4. **测试与 fixture**
   - 新增/扩展 Go 集成测试：官方 `createPublication` 生成 restricted Publication → 真实 Worker 构建/激活 → 匿名 401、非成员 403、viewer 200、资源读取；不得用 SQL 合成行。
   - `api/fixtures/cases.json` / `protocol.json`：为 restricted snapshot/rollback comparison 增加适用用例；`RollbackPolicy` restricted 响应必须通过正式 Schema。同步 `scripts/openapi-contract.mjs` / `api-protocol.mjs` 中任何 const/枚举断言与计数。
   - `scripts/publication-contract.test.mjs`：按方案 A/B 更新 restricted schema 断言；保留 public/无效用例；Publication V1 校验必须能接受官方生成的 restricted manifest。

5. **联合脚本改为官方路径**
   - `scripts/identity-access-joint-core.mjs`：删除两处 SQL 合成 restricted 行（约 `1967-1982` 与 `2283-2288`）；改为 `setAccessMode(site,"restricted")` 后直接 `createPublication`（官方操作），用返回的 `publicationId` 创建/等待真实 Worker 构建并激活。
   - 用 `createPublicationValidator`（`scripts/publication-contract.mjs`）校验官方返回/manifest；确保 restricted manifest 为 Publication V1 valid。
   - `RollbackPolicy` restricted comparison 改为完整合同校验；删除 `scripts/identity-access-joint-core.mjs:1911-1916` 的跳过逻辑与 `:3088` 的语义替代断言。
   - 保持 A1–A11、C1–C4、D1–D3、E1–E2 断言不放宽；B5/B6/E1/E2 必须由官方路径产生的 restricted Publication 触发。
   - 注意：脚本会重写 `docs/issues/evidence/screenshots/P7-T006-*.png` 与 `P4-T005-search-*.png`；运行前备份，运行后恢复历史截图或另存为 r2 证据，不能改写旧证据。

6. **文档与状态**
   - P7-T007 Execution Record 记录实际改动、命令、退出码、日志、未验证项；先 Review，再自审后 Done（注明“自审，非独立审查”）。
   - 同步 `registry.json`、`STATUS.md`、`DEPENDENCIES.md`、`docs/issues/phase-7/README.md`、根 README。
   - 不要在第一轮 P7-EXIT 证据上覆写；新增 `docs/issues/evidence/P7-EXIT-r2.md`、`P7-EXIT-r2-commands.json`、`logs/P7-EXIT-r2/`。

## 验证命令

cwd `/Users/xiaogang/github/jacktea/DocFabric`；Go 固定 `.go-version` 1.25.5。shell 默认 Go 漂移时使用：

```bash
export PATH=/Users/xiaogang/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.25.5.darwin-arm64/bin:$PATH
```

必须现场复跑并记录：

```bash
pnpm toolchain:check
pnpm codegen:check
pnpm validate-contracts
pnpm lint
pnpm test
pnpm build
pnpm db:smoke
pnpm db:constraints
pnpm server:smoke
pnpm worker:smoke
pnpm core:integration
node scripts/identity-access-joint-core.mjs
node docs/issues/evidence/P7-T006-ui-check.mjs
node scripts/reader-search-query-core.mjs
```

预期读数（实际以现场为准，不要复制旧数字）：OpenAPI 0.46.0 / 141 操作 / 91 路径；迁移 36 / 表 99 不变；事件 40 来源 / 54 写操作不变；fixture cases / protocol 计数按新增用例更新；`core:integration` 的 141 操作覆盖与 91 manifest 不下降；联合脚本 A–E 全 PASS，且 restricted Publication 不再来自 SQL 合成行。

## 复判 P7-EXIT

P7-T007 Done 后，重新按 `GATES.md#p7-exit` 判定：

1. Team/直接/继承/Document 例外与最后管理员保护：应维持 Pass。
2. OIDC、Private Site SSR/Hybrid 登录/过期/授权/403、拒绝页零泄露：必须由**官方 restricted Publication 路径**重验；不再以合成行作为产品路径。
3. 受限查询/撤权、四角色/发布授权与 Audience 分类分离：应维持 Pass；restricted rollback comparison 必须通过正式 OpenAPI Schema。

两项阻塞项关闭、所有命令 exit 0、无新增缺口后，才把 P7-EXIT 标 `Done / self_review_passed`（注明自审，非独立审查），同步 `GATES.md#p7-exit`、`registry.json`、`STATUS.md`、`DEPENDENCIES.md`。若仍有缺口，保持 Blocked 并记录恢复条件；不自动进入 Phase 8。

## 不要做

- 不要用 SQL 合成 restricted Publication 作为验收证据。
- 不要绕过 `createPublication` 或新增私有端点。
- 不要删除/重写 P7-T006/P7-EXIT 第一轮历史证据。
- 不要放宽拒绝体五字段、撤权即时性、head 绑定、Audience 分类或最后管理员断言。
- 不要 push/merge/deploy，除非用户明确授权。
