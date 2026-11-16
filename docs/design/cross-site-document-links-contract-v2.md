# 跨站点文档引用正式合同 V2（P3-T017）

- 状态：**合同已交付**，2026-11-16。实现依据 [ADR-049 D1–D6](../adr/ADR-049-cross-site-document-links.md#人工决策)。
- 范围：正式 KDoc／Publication／FAQ payload／OpenAPI 形状、内部冻结绑定、读者投影、版本与静态部署兼容。运行时解析、域名接入、作者入口、历史迁移与部署不属于本项。
- 写入：**默认关闭**。本项只交付读取兼容和严格拒绝；写开关与作者交互由 [P3-T019](../issues/phase-3/P3-T019.md) 在隔离环境开启。

## 1. 合同清单

| 边界 | 合同 | `$id` / 版本 | 消费者 | 分发 |
|---|---|---|---|---|
| 编校正文 | [schema-v2.json](../../packages/kdoc-schema/schema-v2.json) | `…/kdoc/v2/schema.json`，`version: 2` | 编辑器、Core、Worker、预览、Reader 严格读端 | 是（作为制品内部正文） |
| Publication 读者制品 | [reader-v2.schema.json](../../packages/publication-schema/reader-v2.schema.json) | `…/publication/v2/schema.json`，`version: 2` | Reader、静态构建、SSR、搜索投影 | 是（仅投影字节） |
| FAQ 读者 payload | [faq-payload-v2.schema.json](../../packages/publication-schema/faq-payload-v2.schema.json) | `…/publication-faq-payload/v2/schema.json`，`version: 2` | FAQ Reader 与资源下载 | 是（仅投影字节） |
| 发布候选内部绑定 | [candidate-v2.schema.json](../../packages/publication-schema/candidate-v2.schema.json) | `…/publication-candidate/v2/schema.json`，`version: 2` | Core 预检、Worker | **否**，服务端私有 |
| 导航交接内部记录 | [handoff-v1.schema.json](../../packages/publication-schema/handoff-v1.schema.json) | `…/cross-site-handoff/v1/schema.json`，`version: 1` | 受管入口／落点运行时 | **否**，服务端私有 |
| 管理查询与导航形状 | [OpenAPI 0.63.0](../../api/openapi.yaml) `components.pathItems` | `x-docfabric-planned-path` | P3-T018／P3-T019 实现 | 是（仅合同形状） |

KDoc V2 是 V1 的严格超集：除根 `version` 与新增的块／mark 外，所有 V1 定义逐字段保留。Publication Reader V2 复用完整 V1 Manifest，不复制或重写正文 schema。

## 2. 正式形状

### 2.1 KDoc V2

- 块 `crossSiteDocumentRef`：`{ type, id, attrs }`；`attrs` 封闭，必填 `siteId`、`documentId`、`label`，可选 `blockId`。`label` 是作者维护的显示文字，不能为空；块 ID 仍是正文块身份。
- 行内 mark `crossSiteDocumentLink`：`{ type, attrs }`；`attrs` 封闭，必填 `occurrenceId`、`siteId`、`documentId`，可选 `blockId`。文本 runs 保留作者文字与其余格式 mark。
- 两个新节点都不接受 `projectId`、标题、slug、域名、路由、URL、Publication／Revision 或访问模式。Project 由来源 Site 推导，目标身份只由 `siteId` + `documentId` 表达。
- 语义校验（TS／Go 共享）：同一 `occurrenceId` 必须是同一块内、同一目标、连续的非空文本 runs；同一位置不能叠加 `link`、`documentLink`、`crossSiteDocumentLink`；块引用自带来源块 ID，行内引用以首个 mark 的 JSON Pointer 定位。
- 现有站内 `documentRef` / `documentLink` 的封闭 attrs、块 ID 和 occurrence 规则不变；跨站类型不是站内类型的通配扩展。

### 2.2 Publication Reader V2 与 FAQ payload V2

```json
{ "schema": "publication", "version": 2,
  "manifest": { "...": "exact Publication V1 manifest" },
  "links": [{ "pointer": "/documents/0/body/content/5/content/1/content/0",
              "handle": "<64 hex>", "runCount": 2 }] }
```

- `manifest` 必须是完整、合法的 Publication V1 快照；V2 只外加不透明入口集合，不携带目标身份、诊断、访问模式或路由。
- `links.pointer` 只允许 Document／固定 Snippet 的投影位置；FAQ 的入口在 FAQ payload V2 的同形 `links` 中，位置以 `/answer/...` 开头。`runCount` 只在格式化文本跨多个 runs 时出现。
- 每个 handle 是 32 字节随机值的 64 位小写十六进制，不能编码 Site、Document、Revision、路由、claim 或凭证。
- 投影正文把块引用替换为仅含作者 `label` 的段落（沿用来源块 ID），并移除行内跨站 mark、保留其余 marks 和作者文字。投影结果 `version: 1`，是派生读取视图，不是自动保存内容。

### 2.3 发布候选内部绑定 V2

```json
{ "schema": "publication-candidate", "version": 2,
  "projectId": "…", "siteId": "…", "publicationId": "…",
  "readerSha256": "<64 hex>",
  "sources": [{ "kind": "document|faq|snippet", "id": "…", "revision": 1,
                "requestLocale": "en", "body": { "...": "KDoc V1 或 V2" },
                "links": [ { "pointer": "…", "target": { "siteId": "…", "documentId": "…", "blockId": "…" },
                             "outcome": "navigate", "handle": "<64 hex>", "targetAccess": "public|restricted" } ] }] }
```

- `sources` 与 Manifest 的 Document、FAQ、固定 Snippet 条目逐一闭合：`kind + id + revision + requestLocale` 必须精确匹配，缺项、多项或重复都拒绝。FAQ 的 `body` 是 FAQ 答案正文，不是 V1 payload 外壳。
- 每处新增引用恰好一个冻结决定：`pointer`、`sourceBlockId`、可选 `occurrenceId` 和 `target` 必须与正文扫描结果逐项相等；正文中的每处引用也必须恰好被一个决定覆盖。
- `outcome: "navigate"` 必须带唯一 `handle` 和 `targetAccess`；`outcome: "text"` 必须带 `diagnostic`，且 `same_site` 只在目标 Site 等于来源 Site 时出现，`navigate` 不得用于同站。
- 公开来源不得向 restricted 目标输出 `navigate`；该组合只能是文字加内部告警，读者制品中不出现入口。
- `readerSha256` 固定本候选对应的 Reader 字节；Manifest 的每个 asset／API／FAQ 资源路径、字节摘要和未列资源都必须精确匹配。候选和内部决定不可通过普通资源端点下载。

### 2.4 导航交接记录 V1

- 记录包含 `ticketDigest`、`issuedAt`、`expiresAt`、`projectId`、`source`、`target`；有效期不超过 60 秒，且必须 `issuedAt <= now < expiresAt`。
- `source` 区分 `public` 与 `restricted`；restricted 还必须有服务端 `authorizationRef`，该引用只用于平台侧重查来源授权上下文，不能序列化到浏览器。
- `target` 只有 `siteId` + `entrypointId`；记录不接受 cookie、Bearer、任意返回 URL、目标标题、内容路由、slug 或凭证。
- 合同只验证记录形状与时间边界。HMAC 验签、来源／目标 Active 重验、单次消费和重放拒绝属于 P3-T018 运行时。

### 2.5 OpenAPI 形状（0.62.0 计划形状；0.63.0 读取封套）

P3-T018 未把三条计划路径注册为 `/api/v1` 操作：两条受管路径由受管入口在站点根路径实现（[运行时说明](cross-site-reader-runtime.md)），操作数保持 171。0.63.0 只做 additive 读取：`PublicSitePublication.links` 使用 `PublicationReaderLink` 暴露 Reader V2 的 pointer／handle，警告枚举增加 `cross_site_text_only`。

`components.pathItems` 中的三条计划路径以 `x-docfabric-planned-path` 标记，未注册到实际 `paths`，因此操作数仍为 171：

| 计划路径 | 操作 | 实现任务 | 合同要点 |
|---|---|---|---|
| `/projects/{projectId}/cross-site-document-targets` | `listCrossSiteDocumentTargets` | P3-T019 | 服务端先按 Project、目标 Site 与 Document 有效读取权、消费站点排除过滤，再分页；缺失／隐藏／跨 Project 统一不可用。 |
| `/_docfabric/follow/{handle}` | `followCrossSiteDocumentLink` | P3-T018 | 来源 Host／受管前缀先确定来源 Site，先鉴权再查句柄；303 只带目标受管入口和不透明交接，`no-store`、`no-referrer`。 |
| `/_docfabric/arrive/{ticket}` | `redeemCrossSiteDocumentHandoff` | P3-T018 | 目标 Host／前缀服务端绑定；重验来源和当前目标 Active；受限目标自行要求目标域会话；登录续跳只允许同入口相对路径。 |

诊断 schema 是掩码／可见两种封闭变体：不可见目标只有 `{source, code: "unavailable"}`；具体原因要求来源诊断权与目标 Site／Document 双重读取权。导航失败只有 `code` + `traceId`，不允许目标标题或内容路由。OpenAPI 的 `Location` 模式不接受协议相对地址、查询串、任意返回 URL 或非 64 位十六进制句柄。

## 3. ADR-049 决定对应

| 决定 | 合同落点 |
|---|---|
| D1 显式 Site + Document 跟随 Active；同站只留文字和告警 | KDoc V2 三元组身份；candidate `navigate` 禁止同站，`text` 要求 `same_site`；既有 `documentRef` / `documentLink` 原样保留。 |
| D2 公开来源不披露 restricted 目标；管理详情双读权 | candidate `binding_policy`；Reader V2 无目标字段；OpenAPI `CrossSiteMaskedDiagnostic` / `CrossSiteVisibleDiagnostic`。 |
| D3 同请求 Locale + 目标显式回退；跟随目标 Active 产品版本 | candidate `requestLocale` 与 Manifest 条目 Locale 闭合；Reader V2 只复用目标 Manifest 已物化结果；诊断含 `locale_unavailable`。 |
| D4 稳定受控入口、目标受管 origin／前缀 | Reader V2 只有不透明 handle；handoff V1 只有 `entrypointId`；OpenAPI 两条受管路径和 Location 模式。 |
| D5 冻结时文字加告警，运行时通用失败 | candidate `outcome/text` + `diagnostic`；不可用告警不阻断发布；OpenAPI 失败不带目标详情。 |
| D6 新语法＋安全投影，旧正文原样读取 | 独立 `kdoc/v2` 与 `publication/v2`、`faq-payload/v2`；严格旧读端拒绝；投影去掉内部字段。 |

## 4. 版本策略、旧读端与部署顺序（X11）

1. **旧严格读端拒绝新字节。** V1 KDoc、Publication V1、FAQ payload V1 的封闭结构不认识 `version: 2`，必须在结构层失败，不降级、不忽略新字段。交叉部署时新语法不得提交到只升级了写入端的服务。
2. **消费端先升级。** 顺序为：严格解析／校验（Core、Worker、预览、Reader／SSR、搜索投影）先具备 V2 或“V1+V2”读取能力，再开启写入；本项只交付读取能力，写入口保持关闭。
3. **写入关闭的失败行为。** 所有正文写入口只接受 KDoc V1：V2 正文直接拒绝；已存储 V2 内容的评审／批准等编辑迁移也拒绝，避免在写开关缺失时改动内部绑定。兼容读取可用于展示和导出；移除引用后的 V1 投影可保存，但不得作为自动保存回写。
4. **停写回退。** 回退前先停写；回退版本仍需保留 V1 与 V2 读取能力，否则已写内容不可读。V1 Revision、Publication、FAQ payload 和资源摘要保持原字节，不做历史重写。
5. **服务端私有制品不分发。** candidate V2 与 handoff V1 只服务端持有；Reader 字节和资源摘要必须通过 `readerSha256` 与逐资源摘要核对后才可分发。
6. **禁止隐式迁移。** 不存在 V1→V2 自动升级或 V2→V1 自动保存。V2→V1 仅限受控文字／格式投影；作者显式移除引用并保存由 P3-T019 的写开关路径完成。

## 5. 验证入口

- `node scripts/cross-site-publication.test.mjs`：共享正反 fixtures、候选闭包、投影一致性、handoff 边界、OpenAPI 形状，并把同一矩阵交给 Go `publicationcontract` 包复算，要求 TS／Go 结论一致。
- `pnpm validate-contracts`：根合同检查、V1 KDoc／Publication fixture、OpenAPI、codegen，以及新增跨站合同校验。
- `pnpm test`：全部脚本、workspace 与 Go 测试；`pnpm build` 构建全部消费端。
- X09／X11 证据见 [P3-T017 证据](../issues/evidence/P3-T017.md)。
