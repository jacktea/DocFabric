# ADR-041 — Private Site 的运行时鉴权与 Hybrid SSR

- Status: Accepted（P7-T004 交付读取实现；P7-T005 在同一可选凭证与拒绝口径下交付受限搜索）
- Date: 2026-11-08
- Scope: `accessMode: restricted` 的读者端运行时鉴权、公开读取合同的可选凭证、Astro 静态/SSR 混合输出与缓存边界

## Context

[ADR-028](ADR-028-public-reader-serving.md) 把公开 Reader 定为构建期静态导出，并要求 `restricted` 发布在 Phase 7 前与未知站点同形 404。[P7-T001](../issues/phase-7/P7-T001.md) 交付 Organization/Project 角色与 Team 继承（ADR-039），[P7-T003](../issues/phase-7/P7-T003.md) 交付 OIDC/SSO 身份与会话（ADR-040）。P7-T004 需要让审核通过的受限发布对登录成员可用，同时保留公开站点的匿名静态行为、Publication 冻结语义和 403 零泄露。

根因约束：静态 HTML 一旦生成就无法按请求身份区分读者；若把受限内容预渲染进共享静态产物，会把受限内容交给任意访问者。受限内容只能在请求期拿到“已授权身份”后再从同一冻结制品渲染。

## Decision

1. **同一合同、可选凭证**：`getPublicSitePublication` 与 `getPublicSitePublicationResource` 保留匿名替代项 `{}`，并新增 `bearerAuth`/`cookieAuth` 替代项与 401/403。合同版本升至 0.43.0，操作数不变（136）。`scripts/openapi-contract.mjs` 仅对这两个操作放行“匿名 + 凭证”三选一和 401/403；`searchSite` 与其余 `getPublicSite*` 仍必须显式匿名。
2. **以 Manifest 冻结的访问模式为准**：运行时读取激活 head 的 `manifest.site.access.mode`。`public` 走原路径且完全忽略无效/过期凭证；`restricted` 才进入鉴权。未知模式与未知站点/无 head 同样返回 404，不泄露存在性。
3. **实时鉴权、无跨身份缓存**：每次受限请求重新解析 bearer/cookie 并重新查询 `organization_memberships` 与 `core_project_role(site.project_id, user)`。有效凭证缺失或失效为 401 `UNAUTHENTICATED`；凭证有效但 Organization 成员资格/Project 继承角色缺失为通用 403 `FORBIDDEN`。两者都不含 Site 名、标题、路由、计数、Audience/受限组或任何 Publication 内容。响应保持 `Cache-Control: no-store`，携带凭证时附加 `Vary: Cookie, Authorization`。
4. **内容仍是精确冻结制品**：受限读者只读取 `publications` 的不可变 manifest/effective-theme 行与激活 head 的校验制品；登录不打开 WorkingCopy、Revision、预览或草稿读取路径，`loadPublicHead` 的测验/摘要重验链不变。Audience、Collection 与“受限用户组”不参与授权。
5. **Hybrid 渲染**：公开构建保持 Astro `output: static` 与构建期同步；`DOCFABRIC_SITE_MODE=private` 时切换为 `output: server` + `@astrojs/node`（standalone）。中间件按请求把读者的 Cookie/Authorization 透传给 Core，成功后将同一封套与已验摘要的 FAQ/API payload 注入 `Astro.locals.source`，页面据此 SSR；`/publication/*` 子资源按请求代理并复用 Core 的摘要校验。拒绝页是固定的通用 HTML，不包含任何 Publication 派生内容。
6. **登录入口不暴露站点信息**：401 页面仅在配置了 `DOCFABRIC_ORGANIZATION_ID` 时给出组织 SSO 入口；403/404/503 一律通用文案。SSR 服务器不签发、不延长、不刷新凭证。
7. **公开站点行为不变**：匿名公开读取、错误集合、静态导出产物和 fixture 构建路径均保持原状；私有运行时仅在显式环境变量下启用。

## Consequences

受限站点获得与公开站点相同的冻结内容一致性，但每个页面请求需要一次激活 head读取、一次成员查询和必要的 payload/资源读取；不能用 CDN 共享缓存，部署侧必须让受限站点走 SSR 进程而不是静态产物。授权变化（移出 Organization、删除 Project/Team 授权、撤销会话或凭据）在下一个请求生效。错误响应无法完全隐藏“受限站点存在”这一点（登录后会得到 401/403 而非 404），这是可用性与零内容泄露之间的取舍；不含任何标题、路径或计数。

## Alternatives

- 将受限发布预渲染成静态 HTML：会把受限内容交给匿名访问者，拒绝。
- 另立站点级 ACL 或“受限用户组”：与 P7-T001 的角色/继承模型重复且违反 Audience 仅分类，拒绝。
- 在 SSR 进程中缓存 publication 或成员结果以提升吞吐：会产生跨身份复用与撤权延迟，拒绝。
- 用私有端点绕过 OpenAPI：违反 OpenAPI First，拒绝。

## Follow-ups

P7-T005 已在同一个可选凭证与拒绝口径下交付受限读者搜索：`searchSite` 保持匿名替代项并新增 bearer/session 可选凭证与 401 `UNAUTHENTICATED` / 403 通用 `FORBIDDEN`，契约 0.44.0、操作数仍 136；`public` 模式忽略凭证且既有 400/404/503 不变，`restricted` 模式在每次请求重查成员资格与 `core_project_role`，无有效凭证 401、无有效 Project 角色 403，拒绝体只有 problem 五字段（无标题/片段/计数/建议词）。查询仍只命中 reader 索引并绑定数据库当前 Publication head，管理端草稿索引永不参与；撤权/离组/会话撤销在下一请求生效。私有 SSR 的搜索页改为同源代理 `/api/v1/public/sites/{siteId}/search`，只转发读者 Cookie/Authorization 且全程 `no-store`。部署阶段仍需提供反向代理、TLS、SSO 回调白名单与 `no-store` 校验；P7-EXIT 验证 Hybrid 构建与真实 Core 联调。

### P7-T007 follow-up — 官方受限发布路径

P7-EXIT 把“官方 API 无法生成 restricted Publication”和“RollbackPolicy 仅接受 public”列为两项阻塞项；P7-T007 按方案 A 关闭两者。`createSitePublication` 现在接受 `accessMode: restricted` 草稿并写出 `site.access.mode=restricted` 的 manifest；Publication V1 的 restricted 分支只要求 `mode`，`policy` 保留为可选 metadata，**不授予访问、不形成站点 ACL**。访问判定仍是本 ADR 第 3 条的实时 Organization 成员 + Project 继承角色，运行时读取只看 `site.access.mode`。公开站点的 Audience 风险确认门保持仅 `public`。OpenAPI 0.46.0 将 `RollbackPolicy.access.mode` additive 扩为 `public | restricted`，使受限站点的 activation/rollback comparison 能通过正式 Schema；联合验收脚本不再用 SQL 合成 restricted 行，也不再以语义断言替代合同校验。
