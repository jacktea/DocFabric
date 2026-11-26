# Search Projection Isolation V1

管理端与读者端搜索投影的**隔离合同**。当前版本 `schema: "search-projection", version: 1`。
本包只有 JSON 合同与用例，没有编译产物、没有运行时依赖、不建占位 package。

- [manifest.json](manifest.json)：隔离元数据（索引身份、键命名空间、查询边界、事件分类、权限上下文、重建定位）
- [admin-document.schema.json](admin-document.schema.json)：管理投影 Document 文档（`projection: "admin"`）
- [admin-faq-document.schema.json](admin-faq-document.schema.json)：管理投影 FAQ 文档（`kind: "faq"`，P5-T005）
- [admin-api-document.schema.json](admin-api-document.schema.json)：管理投影 API 定义文档（`kind: "api_contract"`，P6-T007）
- [reader-document.schema.json](reader-document.schema.json)：读者投影 Document 文档（`projection: "reader"`）
- [reader-faq-document.schema.json](reader-faq-document.schema.json)：读者投影 FAQ 文档（`kind: "faq"`，P5-T005）
- [reader-api-document.schema.json](reader-api-document.schema.json)：读者投影 API 定义文档（`kind: "api_contract"`，P6-T007）
- [admin-chunk.schema.json](admin-chunk.schema.json)：管理投影语义分块文档（`projection: "admin_chunk"`，键前缀 `admc:`，P9-T007）
- [reader-chunk.schema.json](reader-chunk.schema.json)：读者投影语义分块文档（`projection: "reader_chunk"`，键前缀 `rdrc:`，P9-T007）
- [fixtures/cases.json](fixtures/cases.json)：共享用例矩阵，每条钉住完整诊断

契约背后的决策见 [ADR-030](../../docs/adr/ADR-030-search-projection-isolation.md)，
上游冻结方向见 [ADR-005](../../docs/adr/ADR-005-search-projection.md) 与
[最终设计决定](../../docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)规则 9。

## 交付边界

本包**不**证明搜索已实现。以下为逐项投递状态：

| 内容                   | 状态                        | 承接              |
| ---------------------- | --------------------------- | ----------------- |
| Meilisearch 索引写入   | 已交付（管理 + 读者消费者） | P4-T002 / P4-T004 |
| 管理端搜索 HTTP 操作   | 已交付                      | P4-T003           |
| 读者端索引与激活切换   | 已交付                      | P4-T004           |
| 读者端搜索 HTTP 与 UI  | 已交付（P4-T005）           | P4-T005           |
| 指标口径与实现         | 已交付（ADR-031）           | P4-T006           |
| 重建/重试/权限变更矩阵 | 已交付                      | P4-T007           |
| FAQ 进入两套投影       | 已交付（管理 + 读者）       | P5-T005           |
| API 定义进入两套投影   | 已交付（管理 + 读者）       | P6-T007           |

合同已冻结的运行时边界：`browserAccess.direct: false`（浏览器与静态渲染端只经
Core 服务端入口，索引凭证 server-only）、读者侧 `queryEntry.httpContract` 自
P4-T005 起为匿名操作 `searchSite`（`GET /public/sites/{siteId}/search`）。读者
查询的 head 绑定、404/503 同形与拒绝零泄露必须由 P4-T005 的真实集成运行证明，
不能用本包或根 `validate-contracts` 通过来声称。

## 物理隔离

| 维度        | 管理投影                                                                                                                                                 | 读者投影                                                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 索引 uid    | `docfabric_admin_v1`                                                                                                                                     | `docfabric_reader_v1`                                                                                                                                                |
| 文档 Schema | `admin-document.schema.json`（`kind:document`）+ `admin-faq-document.schema.json`（`kind:faq`）+ `admin-api-document.schema.json`（`kind:api_contract`） | `reader-document.schema.json`（`kind:document`）+ `reader-faq-document.schema.json`（`kind:faq`）+ `reader-api-document.schema.json`（`kind:api_contract`）          |
| 键命名空间  | `adm:`（Document）/ `admf:`（FAQ）/ `adma:`（API）                                                                                                       | `rdr:`（Document）/ `rdrf:`（FAQ）/ `rdra:`（API）                                                                                                                   |
| 键内容      | `adm:<projectId>:<documentId>:<locale>` / `admf:<projectId>:<faqId>:<locale>` / `adma:<projectId>:<apiDefinitionId>`                                     | `rdr:<siteId>:<publicationId>:<documentId>:<locale>` / `rdrf:<siteId>:<publicationId>:<faqId>:<locale>` / `rdra:<siteId>:<publicationId>:<apiDefinitionId>:<locale>` |
| 真源        | Core 可访问业务内容                                                                                                                                      | Site 的精确 Active Publication（Manifest V1/V2/V3）                                                                                                                  |
| 重建单元    | Project                                                                                                                                                  | Site + Publication                                                                                                                                                   |
| 触发事件    | 内容/结构/API 类 16 种 kind                                                                                                                              | 仅激活/回滚/停用 3 种 kind                                                                                                                                           |

两侧没有共享索引、共享文档形状或共享查询入口（`isolation.shared*` 全为 `false`，
`crossIndexWrites: "forbidden"`）。`projection` 是精确判别器：把管理文档交给读者
Schema 只会得到一条确定性诊断 `document declares projection 'admin' but is validated
as 'reader'`，而不是一组互不相关的结构错误。

## 管理投影

`editorialState` 必须是四态之一：`draft`、`in_review`、`approved`、`archived`。
正文文本代表编辑者当前正在编辑的内容（WorkingCopy，包括尚未提审的草稿），因此
保存草稿即改变可检索文本。审批上下文精确且与数据库约束一致：

- `in_review` 必须有 `reviewRevision`；
- `approved` 必须有 `approvedRevision`；
- `draft`/`archived` 两者可为 `null`（合同不额外发明状态机约束）。

`documentKey` 内嵌 `projectId` 与 `documentId`，供查询期把命中行合成到 Core 有效权限
（Space 授权 + Document 例外）。索引**不含** ACL、角色或权限快照：权限在查询期解析，
撤权立即生效，陈旧索引永不授权。

**引擎键（P4-T002 additive 扩展）**：Meilisearch 的主键值只能包含
`[A-Za-z0-9_-]`，冒号命名空间无法直接作为主键值。因此合同新增**可选**字段
`indexId`，作为 `documentKey` 的双射长度前缀编码
（`adm-<len(projectId)>-<projectId>-<len(documentId)>-<documentId>-<locale>`），
索引写入一律携带它；`documentKey` 仍是合同逻辑身份（历史 V1 文档不携带
`indexId` 依然合法）。校验器在 `indexId` 出现时强制其等于规范派生，Go 端
（`backend/internal/search`）与 Node 端使用同一规则。

## 读者投影

只接受来自精确 Active Publication 的 Manifest 条目：`publicationId`、`siteId`、
`documentId`、精确 `revision`、`locale`/`actualLocale`/`localeFallback`、`title`、`route`、
`audience` 与正文文本。不接受编校态、WorkingCopy 版本、Space 归属、Project 归属或
任何权限字段——这些字段在读者文档里属未认领字段，直接失败。

`localeFallback` 必须等于 `actualLocale !== locale`：回退结果不得呈现为已翻译，
已翻译结果也不得声称回退（与 Publication Manifest 的告警语义一致）。

**引擎键（P4-T004 additive 扩展）**：与管理员侧同因同解。可选字段 `indexId` 是
`documentKey` 的双射长度前缀编码
（`rdr-<len(siteId)>-<siteId>-<len(publicationId)>-<publicationId>-<len(documentId)>-<documentId>-<locale>`），
读者索引的主键为 `indexId`；`documentKey` 保持逻辑身份，历史 V1 文档不携带
`indexId` 依然合法，校验器在出现时强制规范派生。

## 事件分类（全量封闭）

`manifest.json` 的 `eventClassification` 必须覆盖 Core Events V1 的**全部** 40 个
target kind，且每个 kind 恰好一个归属：

- `trigger`：触发该侧重索引（管理 16 种（8 Document/结构 + 6 FAQ 编校 + 2 API 定义），读者 3 种，两侧不相交）；
- `permission`：只改变查询期有效权限，**不**触发重索引（管理侧 3 种授权事件）；
- `candidate`：候选态，永不使读者内容可检索（快照/构建/自动激活意向/预览/风险确认）；
- `irrelevant`：与该投影无关。

新增 Core 事件 kind 必须显式表态，否则校验失败。`permissions-update` 是 `permission`
归属唯一允许的操作；其他非触发 kind 不得声明操作，防止消费方从未声明的操作反推触发。

## FAQ 文档类型（P5-T005 additive）

FAQ 是**同一索引内的第二种文档类型**，不是第二套投影：两边各自新增一份封闭
Schema，以 `kind` 判别；索引 uid、查询入口、权限上下文与重建单元不变。FAQ 属
Project，因此管理文档用 `faqId` 代替 `spaceId`/`documentId`，读者文档用 `faqId`
代替 `documentId`。键族独立（`admf:` / `rdrf:`），即使一个 Document 与一个 FAQ
的 identity 字符串相同也不会共享主键；引擎键分别是
`admf-<len(projectId)>-<projectId>-<len(faqId)>-<faqId>-<locale>` 与
`rdrf-<len(siteId)>-<siteId>-<len(publicationId)>-<publicationId>-<len(faqId)>-<faqId>-<locale>`。

管理 FAQ 覆盖四编校态，正文取 WorkingCopy 的 question + answer 纯文本；`faqCategoryIds`
是活动分类归属（分类名不进入检索文本，归档由 assignment delete 事件承载）。读者
FAQ 只来自当前 serving manifest `faqs[]`：revision/route/Audience/Locale 结果取
manifest，正文取 sha256 校验后的 payload，分类 id 归一为不透明 `cat-<12 hex>`
过滤键。FAQ 编校/分类关联事件在管理侧是 trigger，在读者侧仍为 irrelevant；读者
族只由 activation/rollback/deactivation 重建。

## API 定义文档类型（P6-T007 additive）

API 定义是**同一索引内的第三种文档类型**，以 `kind: "api_contract"` 判别。
管理文档覆盖 `api_definitions` 加最新 `api_definition_revisions`（`lifecycle`
`active|archived`，无 `editorialState`），键 `adma:<projectId>:<apiDefinitionId>`
（三段、locale-neutral，不产生 locale 副本），引擎键
`adma-<len(projectId)>-<projectId>-<len(apiDefinitionId)>-<apiDefinitionId>`。
读者文档只来自当前 serving manifest `apis[]` 与 sha256 校验后的
`publication_api_payloads`，键
`rdra:<siteId>:<publicationId>:<apiDefinitionId>:<locale>`；`revision` 是精确
`definitionRevision`，`locale`/`actualLocale`/`localeFallback` 来自 payload。

ADR-037 的派生 `ApiDefinitionContract`（Operation/Schema/示例）**永不索引**：
管理正文只有定义 `name`/`description`，读者正文只有冻结 payload `title`/`description`。
投影前校验 payload path/sha256/大小与 identity（project/definition/revision/apiVersion/
locale/title），不符即整批拒绝。`api_definition` 与 `api_definition_revision` 在管理侧
是 trigger，在读者侧仍 irrelevant；读者族仍只由 activation/rollback/deactivation 重建。

## 重建可定位性

`rebuild.tables` 必须全部是冻结迁移中真实存在的表；表名漂移立即失败。两侧
`neverReads` 交叉互斥：管理侧重建立不读 `publications`/`publication_builds`/
`site_activation_heads`/`publication_faq_payloads`，读者侧重建不读
`document_working_copies`/`document_variants`/`document_revisions` 以及全部 FAQ
编校表（`faqs`/`faq_variants`/`faq_working_copies`/`faq_revisions`/
`faq_category_assignments`）。管理侧 FAQ 真源是 WorkingCopy，读者侧 FAQ 真源是
当前 manifest 与不可变 `publication_faq_payloads`。因此任何"重建顺手读错真源"的
实现都会与合同冲突。

## 校验

[Node 检查](../../scripts/search-projection-contract.mjs) 用 Ajv strict/allErrors/ownProperties
编译两份 Schema（关闭未知字段），再做跨字段补检：键内嵌身份等于正文、编校态与审批指针
一致、Locale 回退自洽，以及三项合同级不变量（跨投影拒收、事件分类全量互斥、重建表真实存在）。
校验不改输入，返回 verdict 与按 JSON Pointer 排序的 path/code/message。

根 `pnpm validate-contracts` 真实执行该检查器；`pnpm test` 覆盖契约单测与 42 条共享用例矩阵，
包括未注册 fixture 必须失败、边界值（revision 0 / `9007199254740992` / 非整数）、空标题与
空正文的差异、以及输入不可变。fixture 清单由 `searchProjectionFixtureFiles` 导出并被根 toolchain 的未认领内容检查使用：目录中多出一个未登记到 `cases.json` 的文件会直接失败，不存在目录豁免。

本包不承诺与 Go 搜索投影 validator 的完整输出等价；Go 端
（`backend/internal/search`）已用同一 `cases.json` 矩阵运行 `ValidateAdmin` /
`ValidateReader`，并以 `go test` 比较完整诊断。未来新增第三端须沿用同一做法。

Schema 只证明结构与快照内部自洽。它不证明索引存在、不证明查询已实现、不证明权限已生效，
也不证明任何计数不泄露——那些必须由 P4-T003/T005 的真实集成运行证明。

V1 关闭未知字段。改变必需字段、键语义或接受集合须显式版本化并同步消费者与用例，
不默默放宽验证。数据模型变更需要新增 Schema 版本，不允许就地修改 V1。
