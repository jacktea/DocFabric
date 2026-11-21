# 跨站点 Reader 受管入口与导航运行时（P3-T018）

- 状态：**Superseded by [ADR-055](../adr/ADR-055-author-centric-document-links-and-excerpts.md)**（2026-11-21）。`/_docfabric/follow|arrive`、handoff 与跨站运行时已退役，本文仅作历史归档；同源 `_gateway`、受限登录与站点运行时仍按各自 Spec 有效。
- 范围：公开与受限 Reader 的受管入口、目标导航、实时 serving／授权判定、候选冻结、Worker 固定绑定、Reader 投影、发布告警与本地 HTTPS 验证。
- 非范围：作者选择器与提交（P3-T019）、生产域名采购／DNS／证书签发、历史迁移、跨 Project、外链抓取。

## 1. 组成

| 组成 | 位置 | 说明 |
|---|---|---|
| 受管入口登记 | `site_entrypoints`（迁移 0045） | `site_id + host + base_path` 唯一；`verified` 与 `state=active` 才参与解析；旧域只撤销、不能改绑或复用。 |
| 运维登记命令 | [`backend/cmd/site-entrypoint`](../../backend/cmd/site-entrypoint/main.go) | `--site-id/--host/--base-path/--renderer-url/--priority/--verify`、`--revoke <id>`、`--list`。生产域名接入仍由部署方完成。 |
| 来源解析与导航 | [`cross_site_navigation.go`](../../backend/internal/core/cross_site_navigation.go) | 根路径 `{base_path}/_docfabric/follow/{handle}` 与 `{base_path}/_docfabric/arrive/{ticket}`；Host 取请求头，前缀取登记值。 |
| 内部冻结 | [`cross_site.go`](../../backend/internal/core/cross_site.go)／快照生成 | 每处跨站 occurrence 一个决定：`navigate`（不透明 handle＋目标访问模式）或 `text`（作者文字＋内部诊断）。 |
| 私有候选 | `publication_cross_site_candidates` | 编辑态正文、决定与 handle 索引只存服务端；不可更新／删除；`reader` 为不可变 Reader 字节。 |
| Reader 投影 | `publications.manifest`＋`PublicSitePublication.links` | 正文只保留作者文字与格式；`links` 只有 pointer＋64 位十六进制 handle（可选 runCount）。 |
| 交接 | `cross_site_handoffs` | 只存 ticket 的 SHA-256 摘要、来源／目标身份、60 秒 window、单次消费和受限来源的授权引用摘要。 |

OpenAPI 0.63.0 在 `PublicSitePublication` 上新增可选 `links`；两条受管路径仍由 `components.pathItems` 的 `x-docfabric-planned-path` 定义形状，操作数保持 171。

## 2. 请求顺序

`follow`（来源域）：

1. Host＋受管前缀匹配唯一 active／verified 入口，得到来源 Site；未登记、未验证、已撤销、编码逃逸、查询串、非 64 位小写十六进制 handle 都是同形 404。
2. 读取来源 `sites.current_publication_id`＋激活 head＋manifest 访问模式。停用、无 head、未知模式同形 404。
3. **先鉴权**：受限来源要求来源域当前会话／Bearer 的有效凭证，并实时核对 Organization 成员资格与 Project 角色；401／403 发生在任何 handle 查询之前。
4. 只在当前来源 Active 的候选 handle 索引中查找决定；来源回滚到不含该 handle 的制品即失效。
5. 重验目标 Site 的当前 Active、同 Project、文档／请求 Locale／锚点、访问模式和 active／verified 目标入口。公开来源→restricted 目标统一 404。
6. 生成 32 字节随机 ticket，只把摘要入库；303 `Location` 仅含 `https://<target-host><base_path>/_docfabric/arrive/<ticket>`。响应带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`。

`arrive`（目标域）：

1. Host＋受管前缀必须匹配 ticket 记录的 `target_entrypoint_id`；未知／撤销映射同形 404。
2. 校验 ticket 摘要、`issued_at <= now < expires_at`、未消费。
3. 重验来源当前 Active 仍是签发票据时的 Publication、handle 仍存在且目标身份一致。
4. 受限来源用服务端保存的凭证摘要重新查询会话／令牌是否仍有效，并重查组织成员与 Project 角色；浏览器不转交来源凭证。
5. 重验目标当前 Active；公开来源→已转 restricted 的目标同形 404；受限目标独立要求目标域会话并实时查权。
6. 从当前目标 head 取精确 route／锚点，向登记入口的 renderer 取页面；该请求只转发目标域凭证，不跟随重定向。
7. 成功取到目标页后才原子消费 ticket；已消费、并发竞争失败和重放都是同形 404。授权后的临时上游故障是 503，**不消费**，可用同一 ticket 重试。
8. 返回目标页 HTML（200）并在页尾注入只含服务端派生 route／锚点的 `history.replaceState`，使地址回到精确目标 route；响应仍是 `no-store`＋`no-referrer`。

## 3. 缓存、重定向与凭证边界

- 所有受管导航响应 `no-store`／`no-referrer`；不存在共享缓存键。
- `Location` 只由登记入口和随机 ticket 组成；不接受协议相对地址、查询串、用户提供的返回 URL、目标标题、route 或凭证。
- 目标页只从登记的 `renderer_url`＋当前 Active 的精确 route 取；作者正文中的 URL、`canonicalUrl`、slug 和 draft 都不参与。
- 浏览器跨域只带目标域自己的 cookie；来源域 cookie 因 host-only 不会发送到目标域。受限来源的授权上下文只在服务端以摘要重查。
- 读者字节只有作者文字、格式、来源块／行内位置和 64 位十六进制 handle；候选、诊断、目标 Site／Document／route、访问模式只在服务端。

## 4. 冻结、Worker 与告警

- 快照生成对每个 Document／FAQ／固定 Snippet 的 V2 正文做一个决定。目标当前 Active 只用于**内部诊断**；不写入读者制品，也不构成运行时保证。
- 冻结时已知不可导航的情况只保留作者文字并记录 `same_site`、`incompatible_access`、`locale_unavailable`、`anchor_unavailable`、`entry_unavailable`、`target_unpublished`、`target_stopped`、`entrypoint_unavailable`、`unavailable`，不阻断发布。
- 存在任何 `text` 决定时，构建警告增加 `cross_site_text_only`；按既有规则，带警告的候选不触发自动激活。
- Worker 从服务端候选与精确 Reader 字节重算：结构、来源闭包、投影一致性、handle 唯一性、资源摘要、`readerSha256`。任一不闭合即 `SNAPSHOT_INVALID`，不替换 Active。
- 发布历史健康只验证冻结内部绑定与读者投影，不重新查询目标 Active。

## 5. 本地受管 HTTPS 验证配置

[`scripts/cross-site-reader-core.mjs`](../../scripts/cross-site-reader-core.mjs) 启动一次性 PostgreSQL、RustFS、Meilisearch、真实 Core／Worker 进程，构建两个静态公开站点与两个 private SSR 受限站点，并用自签证书的本地反向代理模拟受管入口：

| Host（HTTPS，端口 8443） | 上游 |
|---|---|
| `source.public.test` | 来源公开静态构建 |
| `target.public.test` | 目标公开静态构建 |
| `source.internal.test` | 来源受限 SSR |
| `target.internal.test` | 目标受限 SSR |
| `old.source.public.test` | 撤销前的来源入口（随后撤销） |

代理把 `/_docfabric/` 请求连同原始 Host 转给 Core，其余请求转给对应 renderer；Chromium 通过 `--host-resolver-rules` 把测试域解析到本机并忽略自签证书错误。该配置只用于本地验证，不是生产部署模板。

部署侧必须保证：受管入口终止 TLS、保留 Host、在静态产物之前把 `{prefix}/_docfabric/` 交给 Core、目标 renderer 只经该入口可达，并为每个站点配置与登记一致的 `DOCFABRIC_MANAGED_PREFIX`（默认根路径）。

## 6. 未覆盖与后续

- 作者选择器、编辑、提审与真实作者预览属于 P3-T019。2026-11-16 P3-T019 已接通作者入口：`listCrossSiteDocumentTargets`（0.64.0）、`DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 授权写入开关、编辑器的跨站点块／行内引用与选择器、真实两站发布与受管跳转的联合验收；本节 §1–§5 的运行时语义不变。
- 登录续跳只实现 401；同入口相对登录续跳的 303 未启用。
- 生产域名采购、证书签发、DNS、旧站重定向与部署编排不在本项；生产启用写开关需单独安排。
- 跨 Project、外部链接抓取、历史 Publication 精确阅读与递归展开不实现。
- 跨站 FAQ 的读者投影与检索投影已按 V2 兼容；本项不以 Chromium 覆盖 FAQ 页面。
