# P7-EXIT — Phase 7 Internal Knowledge & Access 阶段门禁 Evidence

- Date: 2026-11-09
- Branch / baseline: `codex/phase-7-internal-knowledge-access` @ `3987d9b`；工作树含 P7-T006 验收资产与 2026-11-09 状态文档同步改动，保留未 reset
- Owner / model: DeepSeek-V4.1-Flash
- Review: **自审，非独立审查**（无第二执行者）
- cwd: `/Users/xiaogang/github/jacktea/DocFabric`
- Environment: Go 1.25.5（`PATH=/Users/xiaogang/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.25.5.darwin-arm64/bin:$PATH`）、Node 24.12.0、pnpm 10.27.0、Docker 29.4.0、Playwright Chromium；一次性 PostgreSQL/RustFS/Meilisearch 由脚本自含
- Scope: Gate 判定与证据复核；未新增产品能力、未改契约/迁移/事件/生产代码、未改写历史证据

## Verdict

**Blocked / blocked_pending_decision。** 三项退出标准的运行期验证均通过（标准 2 仅限读者运行时），但 P7-T006 记录的两项契约/实现缺口经复核均构成**Gate 阻塞项**：官方 API 无法生成 restricted Publication，且 Publication V1 的 restricted policy 契约在 Phase 7 仍未落地；`RollbackPolicy.access.mode` 仍只接受 `public`，restricted comparison 的真实响应无法通过现行 Schema。Gate 不标 Done，Phase 8 不启动。修复需用户明确授权后另立任务，再复判本 Gate。

## Baseline / result inventory

| 项 | 开工基线 | 本次复核 |
|---|---|---|
| OpenAPI | 0.45.0 / 141 操作 / 91 路径 | 0.45.0 / 141 操作 / 91 路径（未变） |
| 迁移 / 表 | 36 / 99 | 36 / 99（未变） |
| 事件来源 / 写操作 | 40 / 54 | 40 / 54（未变） |
| fixture cases | 420 | 420（未变） |
| protocol cases | 1015 | 1015（未变） |

依赖复核：P4-EXIT、P5-EXIT、P6-EXIT 均为 Done；P7-T001～P7-T006 均为 Done / self_review_passed（自审，非独立审查）。P7-T001 的执行证据内联在 Issue Execution Record；P7-T002～P7-T006 有独立证据文件与日志。Gate 判定不引用 Issue 状态作为通过依据。

## Commands / cwd / exit codes

全部命令在 cwd `/Users/xiaogang/github/jacktea/DocFabric` 执行；日志在 `docs/issues/evidence/logs/P7-EXIT/`，完整台账见 [P7-EXIT-commands.json](P7-EXIT-commands.json)。

| 命令 | 退出码 | 结果 | 日志 |
|---|---|---|---|
| `pnpm toolchain:check` | 0 | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TS 5.9.3 | `toolchain-check.log` |
| `pnpm codegen:check` | 0 | 0.45.0 / 141 操作，生成物可复现 | `codegen-check.log` |
| `pnpm validate-contracts`（默认 shell Go 1.26.10） | 1 | `go: expected go1.25.5; found go1.26.10`；仅环境漂移，未计为通过 | `validate-contracts-default-go-fail.log` |
| `pnpm validate-contracts`（固定 Go 1.25.5） | 0 | 141 操作 / cases 420 / protocol 1015 / 36 迁移 / 投影契约 | `validate-contracts.log` |
| `pnpm lint` | 0 | Prettier、checkJs、gofmt、`go vet ./...` | `lint.log` |
| `pnpm test` | 0 | Node 81、admin-web 411、site-renderer 105；Go 全部包通过（缓存命中） | `test.log` |
| `pnpm build` | 0 | 全部 workspace + `go build ./...` | `build.log` |
| `pnpm db:smoke` | 0 | 36 有序迁移 / 99 表 / replay / drift 拒绝 | `db-smoke.log` |
| `pnpm db:constraints` | 0 | 空库与升级探针约束矩阵 | `db-constraints.log` |
| `pnpm server:smoke` | 0 | 配置、启动、health、401 分流、SIGTERM 0 | `server-smoke.log` |
| `pnpm worker:smoke` | 0 | claim/retry/死信/并发/优雅退出 | `worker-smoke.log` |
| `pnpm core:integration` | 0 | **2471 HTTP 响应 / 141 操作 / 1016 事件 / 40 来源 / 54 写操作 / 91 manifest** | `core-integration.log` |
| `node scripts/identity-access-joint-core.mjs` | 0 | **A1–A11、B0–B7、C1–C4、D1–D3、E1–E2 全 PASS；269 次运行期合同校验交换** | `identity-access-joint-core.log` |
| `node docs/issues/evidence/P7-T006-ui-check.mjs` | 0 | 管理端 fixture 状态、键盘、390px、0 page error | `ui-check.log` |
| `node scripts/reader-search-query-core.mjs` | 0 | 16 条 PASS；受限搜索 401/成员 200、head 绑定、回滚、503、浏览器旅程 | `reader-search-query-core.log` |
| Publication V1 restricted 形状检查 | 0（检查脚本本身） | `restricted` 无 `policy` → `invalid`；带 `policy` → `valid` | `publication-schema-restricted-check.log` |

环境说明：shell 默认 Go 1.26.10 与 `.go-version` 1.25.5 不一致；首跑 `validate-contracts` 因此 exit 1，已保留失败日志，随后所有 Go 相关命令均固定 1.25.5 并复跑。`pnpm toolchain:check` 本次通过；没有把默认 Go 下的运行算作通过。

## Exit criteria

### 标准 1 — Team/直接/继承/Document 例外的有效权限与最后管理员保护

**Pass。** 真实 PostgreSQL/HTTP 联合脚本 A1–A11：

- **A1/A5/A6/A7**：直接 + Team 来源叠加为最高角色；移除 Team 授权保留直接来源，移除直接授权保留 Team 来源；Team-only 成员无需直接 Project membership 即获得 `read`。
- **A2**：Space `inherit` 继承 Project 角色；`restricted` 切断继承并给出 `blockedReason=SPACE_RESTRICTED`，Space 直接 reviewer 补充后动作恢复。
- **A3**：Document `custom` 只保留成员例外；Project 管理员保留治理；Document 级 Team 目标 422。
- **A4**：组织 `administrator` 无 Project 来源时 `effectiveProjectRole=null`、`effectiveActions=[]`、`blockedReason=NO_PROJECT_ACCESS`，`getPermissions` 同形 404；组织角色不产生项目操作。
- **A8/A9/A10**：最后直接 Project 管理员、Team 来源的最后管理员、最后 Organization 管理员移除/降级均 409 `LAST_ADMINISTRATOR`，解释响应带 `lastAdministrator=true`。
- **A11**：移除 Organization membership 同事务级联 Team membership 与直接 Project/Space/Document 授权；目标解释/Project 读取同形 404。

`pnpm core:integration` 的权限/成员集成套件同时 exit 0；`TestPermissionsIntegration`、`TestOrganizationMembersIntegration` 等通过。

### 标准 2 — OIDC、Private Site SSR/Hybrid 的登录/过期/授权/403 与拒绝页零泄露

**运行期 Pass；产品发布路径 Blocked（见 Blocking Finding 1）。**

- **B0–B4**：单条条件 IdP 配置（`If-None-Match: *` 201、`If-Match` 200/412/428、secret 只写 `hasClientSecret`）；显式绑定仅组织成员；authorize → stub IdP → callback 303 + HttpOnly/SameSite=Lax cookie；session 200、logout 204 后旧 cookie 401；state 单次消费、`returnTo` 精确白名单、未绑定 `ACCOUNT_NOT_LINKED`、撤权 `ORGANIZATION_ACCESS_DENIED`、nonce/iss/aud/exp/`alg=none` `OIDC_TOKEN_INVALID`；过期/撤销会话 401。
- **B5**：受限运行期匿名/过期/撤销 401 `UNAUTHENTICATED`（`WWW-Authenticate: Bearer`、`no-store`）；组织成员无 Project 角色/跨 Project 403 通用 `FORBIDDEN`；viewer bearer 与 session 200；资源字节/SHA-256 等于固定制品；公开站点携带无效凭证仍 200；拒绝体仅 problem 五字段，不含站点名/标题/正文/路径/计数。
- **B6/B7**：受限 Publication 由真实 Worker 构建/激活；受限站点 Audience 报告为空；公开站点非 Public 内容仍需精确管理员风险确认（403/422 负例），确认本身不认证读者。
- **E1/E2**：真实 Astro private SSR 401/403/200；Chromium SSO 登录、受限搜索、撤销后下一页通用 403；390×844 无横向溢出、SSO 链接键盘可达、0 page error。
- Go 集成 `TestPublicReaderIntegration` 与 `TestReaderSearchIntegration` 在 `core:integration` 中通过；`reader-search-query-core.mjs` 再次覆盖受限匿名/无效凭证 401 与成员 200。

**限制**：上述受限运行期状态由 P7-T006 的合成 restricted Publication 行触发，官方 API 无法创建该状态；因此标准 2 只证明“读者运行时”，不证明“产品可发布受限站点”。不得把合成行当作产品发布路径。

### 标准 3 — 受限查询/权限收回与四角色/发布授权、Audience 分类分离

**Pass。**

- **C1–C4**：public 模式忽略凭证且既有 400/404/503、匿名 CORS 不变；restricted 模式无凭证 401、无 Project 角色 403、viewer 200；拒绝体无 `items/total/facets/高亮/建议词`；Team 授权移除/会话撤销在下一请求分别 403/401；查询固定数据库当前 `siteId`+`publicationId`，管理端 `docfabric_admin_v1` 草稿 needle 不参与、激活/回滚后旧 family 不命中；Meilisearch 停机 503 `SEARCH_UNAVAILABLE`、无旧结果、恢复自愈。
- **D1–D3**：四角色动作矩阵符合 ADR-010；构建/激活/回滚只允许 Project `administrator` 或显式 Site owner，editor/reviewer/viewer 403，组织管理员无 Project 来源 404；Audience 只作分类，公开站点非 Public 来源需精确管理员确认，确认不替代鉴权，受限站点 outsider 仍 403。
- `reader-search-query-core.mjs` 16 条 PASS，覆盖 head 绑定、回滚、WorkingCopy 零影响、503、拒绝零泄露与 `/search` 浏览器旅程。

## Blocking findings

### Finding 1 — restricted Publication 没有产品发布路径（Phase 7 policy contract 未落地）

- 文件/位置：
  - `backend/internal/core/publications.go:610`：`if draft.AccessMode != "public"` 将 restricted 草稿快照拒绝为 422 `/accessMode`。
  - `backend/internal/core/publications.go:1276`：manifest 的 `site.access` 硬编码 `{"mode":"public"}`，即使绕过门禁也不会写出 restricted。
  - `backend/internal/server/site_publications_integration_test.go:233-239`：predecessor 测试继续断言 restricted 快照 422。
  - `docs/adr/ADR-022-publication-snapshot-generation.md:25-28`：明确写着 restricted draft access mode 的 policy contract 属于 Phase 7，之前不能发明。
  - `packages/publication-schema/schema.json:154-176`：restricted 分支要求 `policy: {policyId, revision}`；`packages/publication-schema/README.md:72` 同样要求“固定 policyId/revision”。
  - `api/PROTOCOL.md:31`：`Public V1 has no restricted runtime policy`；`api/PROTOCOL.md:149`：restricted draft access mode 仍指向 “Phase 7 policy contract”。
  - `scripts/identity-access-joint-core.mjs:2283-2288`：P7-T006 通过直接 SQL 复制公开 Publication 并写入 `{"mode":"restricted"}`（无 `policy`）。按 Publication V1 的 restricted 分支，该 access 对象缺少必填 `policy`；用同一 validator 对 `{"mode":"restricted"}` 复现为 **invalid**（`publication-schema-restricted-check.log`：`must have required property 'policy'`）。P7-T004 的 Go 测试虽插入 `policy:{policyId:"prpolicy",revision:1}`，但同样是合成行，且该 policy 身份/版本没有产品语义或迁移/契约来源。
- 影响：官方 API 无法创建 restricted Publication；受限站点只能由测试 SQL 构造。P7-T006 的 B5/B6/E1/E2 因此只证明“给定一个受限 head 时读者运行时正确”，不证明“用户可以发布并运行私有站点”。这正是 Phase 7 的 Private Site 产品能力，不能以 fixture/合成行算作业务完成。另：P7-T006 使用的合成 manifest 本身不满足冻结的 Publication V1，不能作为合规发布制品。
- 所需输入 / 恢复条件（需用户授权后另立任务）：
  1. 由 ADR 修正案明确 Phase 7 的 restricted policy 契约：保留 `policyId/revision` 时，定义其固定身份/版本与 Project 角色模型的关系；或 additive 修订 Publication V1，使 Project 角色模型下的 restricted manifest 有正式、可验证的形状。不得在 Gate 内自行发明。
  2. `publications.go` 接受 `public|restricted`，manifest 按草稿写入正确 access（含约定的 policy）；公开站点的 Audience 风险门保持仅 public。
  3. 更新 predecessor 测试为 201 + manifest 断言；新增 API fixture/protocol 用例；必要时更新 OpenAPI/Publication schema 与 codegen。
  4. 修正 `scripts/identity-access-joint-core.mjs`：用官方 `createPublication` 路径创建 restricted Publication（删除 SQL 合成行），并纳入 Publication V1 校验。
  5. 重跑 P7-EXIT 三项标准后再判定 Gate。

### Finding 2 — `RollbackPolicy.access.mode` 仅接受 `public`

- 文件/位置：`api/openapi.yaml:6760-6787`，`RollbackPolicy.access.mode` 为 `{"const":"public"}`；`scripts/identity-access-joint-core.mjs:1911-1916` 明确跳过 restricted comparison 的响应合同校验，只在 `:3088` 做语义断言。
- 影响：`getSiteActivationComparison` / `getSiteRollbackComparison` 对 restricted 站点真实返回 `mode:"restricted"`，无法通过现行 OpenAPI 响应 Schema。发布契约不能描述 Phase 7 自己交付的受限站点，D2 的 rollback 合同验证在 restricted 路径上是不完整的。
- 所需输入 / 恢复条件（需用户授权）：将 `mode` additive 改为 `enum: [public, restricted]`（或等价 union），同步 OpenAPI 版本、codegen、`api/fixtures/cases.json` / `protocol.json` 与校验测试；重跑 `validate-contracts`、`core:integration`、联合脚本。不得用语义断言替代正式合同。

## Limitations / not verified

- 真实企业 IdP（discovery/JWKS/供应商差异）未联调；使用进程内 stub IdP（RS256）。
- 生产反向代理、TLS、CDN 缓存与真实 `no-store`/`Vary` 端到端未验证；私有 SSR 仅本地 standalone 进程。
- 非 Chromium 引擎（Firefox/WebKit）、屏幕阅读器、真实键盘/辅助技术组合未验证。
- 管理端权限/身份页用 fixture 完成状态映射；服务端权限、撤权、零泄露与发布授权由真实栈脚本证明，截图不作为权限证据。
- `core:integration` 的 Go 测试本轮命中缓存；逻辑与代码未变，但未强制 `-count=1`。Node/admin/site-renderer 测试为现场执行。
- P7-T006 旧证据记录 270 次合同校验交换，本轮联合脚本实际输出 269 次；差异为运行期计数漂移，PASS 集合与断言未减少，如实双录。
- P7-T006/handoff 记录的“76 路径”为 P6 时期旧值；现场按 `api/openapi.yaml` 的 `paths` 键计数为 **91**，操作数 141 不变。本 Gate 以现场计数为准，未改写 P7-T006 历史证据。
- 本轮联合脚本重写了 `P7-T006-private-search.png`；已保留 P7-T006 原图（sha256 `b0982be6…`），重跑图另存 `P7-EXIT-private-search-rerun.png`（sha256 `3e5e4916…`），其余三张截图字节未变。
- `reader-search-query-core.mjs` 现场重跑重写了 6 张 P4-T005 历史截图（`P4-T005-search-*.png`）；已从 HEAD 恢复原字节，未把重跑图计入 P7-EXIT 证据。重跑日志保留在 `logs/P7-EXIT/reader-search-query-core.log`。
- 未 push/merge/deploy；Phase 8 未启动。

## Review record

- 复核范围：依赖与 Issue 证据、三项退出标准、现场命令与日志、拒绝体零泄露、撤权即时性、索引/head 绑定、发布授权矩阵、两项缺口与 Publication V1 形状。
- 判定：**Blocked / blocked_pending_decision**；标准 1 Pass、标准 2 运行期 Pass/产品路径 Blocked、标准 3 Pass。无第二执行者，属自审，非独立审查。
- 恢复条件如上；未获明确授权不修改生产代码、OpenAPI、Publication schema、ADR 或测试断言。
- Next candidate: 由用户决定是否授权 restricted publication/policy 修复任务；修复并复跑后再判定 P7-EXIT。Phase 8 不启动。
