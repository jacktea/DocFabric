# P7-EXIT r2 — Phase 7 Internal Knowledge & Access 阶段门禁复判 Evidence

- Date: 2026-11-09
- Branch / baseline: `codex/phase-7-internal-knowledge-access` @ `3987d9b` 加 P7-T007 工作树交付；历史 P7-EXIT 第一轮证据保留未覆写
- Owner / model: DeepSeek-V4.1-Flash
- Review: **自审，非独立审查**（无第二执行者）
- cwd: `/Users/xiaogang/github/jacktea/DocFabric`
- Environment: Go 1.25.5（`PATH=/Users/xiaogang/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.25.5.darwin-arm64/bin:$PATH`）、Node 24.12.0、pnpm 10.27.0、Docker 29.4.0、Playwright Chromium；一次性 PostgreSQL/RustFS/Meilisearch 由脚本自含
- Scope: 按 [GATES.md#p7-exit](../GATES.md#p7-exit) 三项标准复判；依赖 P7-T007 关闭两项阻塞项。未新增产品能力，未改写第一轮历史证据

## Verdict

**Done / self_review_passed（自审，非独立审查）。** 三项退出标准均 Pass；P7-EXIT 第一轮的两项阻塞项均已由正式契约与官方实现关闭：

1. **restricted Publication 产品发布路径**：`createSitePublication` 接受 `accessMode: restricted`，manifest 写入实际 `site.access.mode`；Publication V1 的方案 A restricted 形状（只要求 `mode`，`policy` 可选 metadata 且不授权）通过官方 validator；联合脚本与真实栈 Go 测试均由官方路径创建 restricted Publication，并由真实 Worker 构建/激活。
2. **`RollbackPolicy.access.mode`**：OpenAPI 0.46.0 additive 扩为 `public | restricted`；restricted 站点的 activation/rollback comparison 在 `core:integration` 与联合脚本中通过正式 Schema 校验，不再使用语义替代断言。

## Blocking findings closure

| 第一轮阻塞项                                                                                         | 关闭证据                                                                                                                                                                                                                                                              | 状态                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Finding 1：官方 API 拒绝 restricted 快照且硬编码 manifest public；Publication V1 要求未定义的 policy | `backend/internal/core/publications.go` 门接受 `public                                                                                                                                                                                                                | restricted`，manifest 取 `draft.AccessMode`；`packages/publication-schema/schema.json`restricted 只要求`mode`；`site_publications_integration_test.go` 422→201 + manifest/Internal/无风险确认断言；`zzzz_public_reader_integration_test.go` 官方快照 → 真实 Worker 构建/激活 → 401/403/200/资源；联合脚本删除两处 SQL 合成行并校验 Publication V1 | **Closed** |
| Finding 2：`RollbackPolicy.access.mode` 仅 `const public`                                            | `api/openapi.yaml` 0.46.0 `enum: [public, restricted]`；codegen 同步；`cases.json`/`protocol.json` 新增 restricted comparison 用例；`core:integration` 以 LIVE_CONTRACT 校验真实 restricted comparison；联合脚本 `activate/rollback/ownerRollback` 改 `call` 全量校验 | **Closed**                                                                                                                                                                                                                                                                                                                                        |

## Exit criteria

### 标准 1 — Team/直接/继承/Document 例外的有效权限与最后管理员保护

**Pass。** 联合脚本本轮现场复跑 A1–A11 全 PASS：

- A1/A5/A6/A7：直接 + Team 多来源叠加、移除 Team 保留直接、移除直接保留 Team、Team-only 成员获得 `read`。
- A2：Space `inherit` 继承 Project 角色；`restricted` 切断继承并给出 `SPACE_RESTRICTED`，直接 Space 补充后恢复。
- A3：Document `custom` 仅保留成员例外；Project 管理员治理；Document 级 Team 目标 422。
- A4：组织 `administrator` 无 Project 来源时 `effectiveProjectRole=null`、`effectiveActions=[]`、`NO_PROJECT_ACCESS`；`getPermissions` 同形 404。
- A8/A9/A10：最后直接/Team/组织管理员移除或降级均 409 `LAST_ADMINISTRATOR`。
- A11：移除 Organization membership 同事务级联 Team membership 与直接授权；目标/Project 同形 404。

`pnpm core:integration` 的权限/成员套件同步 exit 0。

### 标准 2 — OIDC、Private Site SSR/Hybrid 的登录/过期/授权/403 与拒绝页零泄露

**Pass（产品发布路径已修复）。** B0–B7、E1–E2 全 PASS：

- **官方 restricted Publication**：`prepareRestrictedPublication` 先 `setAccessMode(site,"restricted")`，再 `createSitePublication`（201），用官方 `getSitePublication` 取 manifest，`createPublicationValidator` 判 `{verdict:"valid",issues:[]}`，断言 `site.access.mode=restricted` 且无 `policy`；随后真实 Worker `createPublicationBuild` → `waitBuild` → `activateSitePublication`。不再复制/改写 publication 行，不使用 SQL 合成。
- **B0–B4**：condition IdP 配置（`If-None-Match: *` 201、`If-Match` 200/412/428、secret 只写）；显式绑定仅组织成员；authorize → stub IdP → callback 303 + HttpOnly/SameSite=Lax cookie；session 200、logout 204 后旧 cookie 401；state 单次消费、`returnTo` 精确白名单、未绑定 `ACCOUNT_NOT_LINKED`、撤权 `ORGANIZATION_ACCESS_DENIED`、nonce/iss/aud/exp/`alg=none` `OIDC_TOKEN_INVALID`；过期/撤销会话 401。
- **B5**：受限运行期匿名/过期/撤销 401 `UNAUTHENTICATED`（`WWW-Authenticate: Bearer`、`no-store`）；组织成员无 Project 角色/跨 Project 403 通用 `FORBIDDEN`；viewer bearer 与 session 200；资源字节/SHA-256 等于固定制品；公开站点携带无效凭证仍 200；拒绝体仅 problem 五字段。
- **B6/B7**：官方 restricted 快照/构建/激活后 Audience 报告为空且不需要公开风险确认；公开站点非 Public 内容仍需精确管理员风险确认（403/422 负例），确认本身不认证读者。
- **E1/E2**：真实 Astro private SSR 401/403/200；Chromium SSO 登录、受限搜索、撤销后下一页通用 403；390×844 无横向溢出、SSO 链接键盘可达、0 page error。

### 标准 3 — 受限查询/权限收回与四角色/发布授权、Audience 分类分离

**Pass。** C1–C4、D1–D3 全 PASS：

- **C1–C4**：public 模式忽略凭证且既有 400/404/503、匿名 CORS 不变；restricted 模式无凭证 401、无 Project 角色 403、viewer 200；拒绝体无 `items/total/facets/高亮/建议词`；Team 授权移除/会话撤销在下一请求分别 403/401；查询固定数据库当前 `siteId`+`publicationId`，管理端 `docfabric_admin_v1` 草稿 needle 不参与、激活/回滚后旧 family 不命中；Meilisearch 停机 503 `SEARCH_UNAVAILABLE`、无旧结果、恢复自愈。本轮 restricted 搜索的站点 head 来自官方 restricted Publication。
- **D1–D3**：四角色动作矩阵符合 ADR-010；构建/激活/回滚只允许 Project `administrator` 或显式 Site owner，editor/reviewer/viewer 403，组织管理员无 Project 来源 404；Audience 只作分类，公开站点非 Public 来源需精确管理员确认，确认不替代鉴权，受限站点 outsider 仍 403。
- **合同校验**：`getSiteActivationComparison`/`getSiteRollbackComparison` 的 restricted 响应由 `call` 全量 OpenAPI 校验（274 次交换）；`core:integration` 的 `LIVE_CONTRACT` 同时校验真实 restricted comparison。`reader-search-query-core.mjs` 16 条 PASS（其 restricted head 仍为 P7-T005 的合成 head，仅作搜索授权回归，不作为官方发布路径证据；官方路径由 C1–C4 与 Go 测试覆盖）。

## Baseline / result inventory

| 项                | 第一轮基线                  | r2 结果                         |
| ----------------- | --------------------------- | ------------------------------- |
| OpenAPI           | 0.45.0 / 141 操作 / 91 路径 | **0.46.0 / 141 操作 / 91 路径** |
| 迁移 / 表         | 36 / 99                     | 36 / 99（未变）                 |
| 事件来源 / 写操作 | 40 / 54                     | 40 / 54（未变）                 |
| fixture cases     | 420                         | **421**                         |
| protocol cases    | 1015                        | **1016**                        |

## Commands / cwd / exit codes

全部命令在 cwd `/Users/xiaogang/github/jacktea/DocFabric` 执行；日志在 `docs/issues/evidence/logs/P7-EXIT-r2/`，完整台账见 [P7-EXIT-r2-commands.json](P7-EXIT-r2-commands.json)。

| 命令                                             | 退出码 | 结果                                                                                            |
| ------------------------------------------------ | ------ | ----------------------------------------------------------------------------------------------- |
| `pnpm toolchain:check`                           | 0      | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TS 5.9.3                                              |
| `pnpm codegen:check`                             | 0      | 0.46.0 / 141 操作，生成物可复现                                                                 |
| `pnpm validate-contracts`                        | 0      | cases 421 / protocol 1016 / 36 迁移                                                             |
| `pnpm lint`                                      | 0      | Prettier、checkJs/tsc、gofmt、`go vet ./...`                                                    |
| `pnpm test`                                      | 0      | 根 Node、admin-web、site-renderer、Go 全部通过                                                  |
| `pnpm build`                                     | 0      | 全部 workspace + `go build ./...`                                                               |
| `pnpm db:smoke`                                  | 0      | 36 迁移 / 99 表 / replay / drift 拒绝                                                           |
| `pnpm db:constraints`                            | 0      | 空库与升级探针约束矩阵                                                                          |
| `pnpm server:smoke`                              | 0      | 配置、启动、health、401 分流、SIGTERM 0                                                         |
| `pnpm worker:smoke`                              | 0      | claim/retry/死信/并发/优雅退出                                                                  |
| `pnpm core:integration`                          | 0      | **2478 响应 / 141 操作 / 1026 事件 / 40 来源 / 54 写操作 / 93 manifest**                        |
| `node scripts/identity-access-joint-core.mjs`    | 0      | **A1–A11、B0–B7、C1–C4、D1–D3、E1–E2 全 PASS；274 次合同校验交换；官方 restricted Publication** |
| `node docs/issues/evidence/P7-T006-ui-check.mjs` | 0      | 管理端 fixture 状态、键盘、390px、0 page error                                                  |
| `node scripts/reader-search-query-core.mjs`      | 0      | 16 条 PASS；受限搜索 401/成员 200、head 绑定、回滚、503、浏览器旅程                             |

## Evidence paths / limitations

- [P7-T007 证据](P7-T007.md)、[P7-T007 台账](P7-T007-commands.json)、`docs/issues/evidence/logs/P7-T007/`。
- 本轮日志 `docs/issues/evidence/logs/P7-EXIT-r2/`、台账 [P7-EXIT-r2-commands.json](P7-EXIT-r2-commands.json)。
- 历史证据保留：第一轮 [P7-EXIT.md](P7-EXIT.md)、[P7-EXIT-commands.json](P7-EXIT-commands.json)、`logs/P7-EXIT/` 未改写。联合脚本重写 `P7-T006-private-search.png` 后已恢复历史字节（sha256 `b0982be6…`），重跑图另存 `P7-EXIT-r2-private-search.png`（sha256 `fbdfb8dc…`）；`P4-T005-search-*.png` 六张已从预跑备份恢复。
- 未验证：真实企业 IdP（discovery/JWKS/供应商差异）、生产反代/TLS/CDN 与真实 `no-store`/`Vary` 端到端、非 Chromium/屏幕阅读器；管理端权限/身份页为 fixture 状态映射，截图不证明权限；`reader-search-query-core.mjs` 的 restricted head 为 P7-T005 合成 head，仅作搜索授权回归；`core:integration` 的 Go 测试以 `-count=1` 执行，`pnpm test` 的 Go 包可能命中缓存。
- 未 push/merge/deploy；Phase 8 未启动。

## Review record

- 复核范围：第一轮两项 Blocking Finding 的关闭证据、三项退出标准的现场日志、官方 restricted Publication 的快照/构建/激活链、Publication V1 与 RollbackPolicy 合同校验、拒绝体零泄露、撤权即时性、head 绑定、发布授权矩阵、历史证据保护与截图恢复。
- 判定：**Done / self_review_passed（自审，非独立审查）**；标准 1/2/3 均 Pass，无剩余阻塞项。
- Next: Phase 8 仍不自动启动；下一候选按注册表与用户调度决定。
