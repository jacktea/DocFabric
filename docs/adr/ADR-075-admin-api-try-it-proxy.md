# ADR-075 — 管理端 API 契约在线调试执行代理（Try It）与多层结构阅读

Status: Accepted（2026-12-14 用户确认方案 B 与管理端开放范围，修订 ADR-037；自审）。
Extends / Amends: [ADR-037](ADR-037-read-only-derived-contract.md) · [ADR-071](ADR-071-outbound-webhooks-and-notifications.md).

## Context

1. [ADR-037](ADR-037-read-only-derived-contract.md) 原先将管理端 API 契约阅读器限定为完全静态只读，禁止 Try It、请求代理与密钥输入。
2. 实际使用中，开发与编校人员在管理端查看 API 定义时，需要：
   - 独立滚动的左右分栏，避免长列表点击后必须滑回顶部查看详情；
   - 在接口详情原地直接查看请求体与各状态码响应的完整嵌套 Schema 字段树与 JSON 示例，而不是仅显示不可点击的 Schema 名称；
   - 在管理端直接对目标接口发起可控的在线调试执行（Try It）。

## Decision

1. **修订 ADR-037 边界（仅限管理端）**：
   - 开放管理端「接口」页签的在线调试执行（Try It）能力；读者端发布站点（`site-renderer`）暂保持无服务端代理的静态只读展示（同步升级嵌套 Schema 展开与锚点跳转）。
2. **新增服务端受控代理端点（OpenAPI `0.103.0` additive）**：
   - `POST /api-definitions/{apiDefinitionId}/revisions/{revision}/try-it`（`operationId: executeApiDefinitionTryIt`）。
   - **鉴权与作用域**：要求有效的管理端登录态（Cookie + CSRF 校验或非 `read_only` Bearer 令牌）且对所属项目具备读权限（匿名 `401`、`read_only` 令牌 `403`、非项目成员或跨组织同形 `404`、无效/缺失修订 `422`/`404`）。
   - **零数据库写入与事务外执行**：Phase 1 短事务校验主体、权限与修订存在性后立即回滚释放连接，随后在事务外通过 SSRF 安全客户端发起目标 HTTP 请求；不持久化请求参数、密钥、Token、请求体或响应内容，不写入 `core_change` 事件。
   - **SSRF 与请求边界防护**：
     - 复用 [ai/ssrf.go](../../backend/internal/ai/ssrf.go) 的 `ValidateWebhookTargetURL` 与 `NewSSRFSafeHTTPClient`：强制仅允许 `http`/`https`，拒绝 userinfo/fragment/控制字符，禁止自动跟随重定向，在拨号阶段绑定解析 IP 防 DNS 重绑定，默认阻断元数据地址（`169.254.169.254` / `fd00:ec2::254`）、回环与私网地址（可通过部署环境变量 `DOCFABRIC_API_TRY_IT_ALLOW_LOOPBACK` / `DOCFABRIC_API_TRY_IT_ALLOW_PRIVATE` 在本地开发显式开启，默认均 `false`）。
     - 过滤危险/逐跳请求头（`Host`、`Content-Length`、`Connection`、`Keep-Alive`、`Proxy-*`、`TE`、`Trailer`、`Transfer-Encoding`、`Upgrade`、`Forwarded`、`X-Forwarded-*`）。
     - 限制请求体上限（`1 MiB`）、响应体读取上限（`512 KiB` 并标记 `bodyTruncated`）与请求超时（默认 `15s`，上限 `30s`）。
     - 上游任意 HTTP 状态码与可预期传输/SSRF 诊断（`SSRF_BLOCKED`、`TIMEOUT`、`REDIRECT_REJECTED`、`UPSTREAM_UNREACHABLE`）均封装在 `200 ApiTryItResult` 中返回，与 DocFabric 自身的 `401`/`403`/`404`/`422` 清晰隔离。
3. **契约模型兼容性**：
   - 保持 `ApiDefinitionContract` 与 Publication V3 Schema 不变，不破坏已有快照与校验和；前端基于既有 `contract.schemas` 递归构建嵌套字段树与确定性 JSON 示例（含循环引用折断）。

## Consequences

- 管理端 `ApiContractReader` 移除“不提供 Try It”限制，保留“仅管理端实时代理调试、凭证仅存当前浏览器会话内存不落库”提示。
- 需要严格执行 `pnpm codegen` 与 `pnpm validate-contracts` 维持 OpenAPI 契约、Go/TS 生成物及协议夹具同步。

## Alternatives Considered

- **纯前端浏览器直连 `fetch`**：零后端改动但受目标服务 CORS 与浏览器受限 Header（`Cookie`/`User-Agent` 等）阻塞，无法满足内部 API 调试诉求；因此采用受控服务端代理（方案 B）。
- **同时向读者端公开站点开放服务端代理**：公开匿名站点开放代理风险面过大，本次按用户决策仅开放给已鉴权的管理端。

## Follow-ups

- 如未来需向读者端开放 Try It，须另行设计站点级允许域名白名单、限流配额与公开滥用防护，不得直接复用无域名限制的管理端代理。
