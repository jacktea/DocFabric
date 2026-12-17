# Publication Manifest V1

[schema.json](schema.json) 是正式 JSON Schema 2020-12 合同；当前版本为
`schema: "publication", version: 1`。它是 Renderer 的固定输入，不是业务数据库
DTO、Site 草稿或发布状态机。全对象封闭，未知字段/版本失败，不隐式迁移。
KDoc 正文离线引用[既有 V1 Schema](../kdoc-schema/schema.json)，不复制或改写 KDoc。
纯 JSON 合同无编译产物，不建占位 package。

| 字段           | 合同                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| publicationId  | 本次不可变快照身份，与产品版本/API 版本/内容修订分离                                                                                                  |
| site           | Site / Project 身份、显示名、独立 access 策略快照                                                                                                     |
| theme          | 名称、受控颜色与字体 token；无 HTML、CSS、JS 注入                                                                                                     |
| locales        | default、非空 targets、显式 missingTranslation：hide 或 fallback-to-default                                                                           |
| productVersion | 精确 productVersionId / label；null 表示没有产品版本筛选上下文，不表示 latest                                                                         |
| navigation     | 每目标 Locale 一棵树；group/page，page 以种类与 identity 指向本快照可见内容，路由来自目标记录                                                         |
| documents      | documentId、唯一所属 spaceId、精确正整数 revision、Locale 结果、Audience、title、route、KDoc body、逐块 bindings                                      |
| snippets       | snippetId、精确 revision、实际 locale、KDoc body 与其 bindings；支持多个精确修订，拒绝循环展开                                                        |
| faqs           | Project 独立来源占位：scope=project、projectId、faqId、精确 revision、Locale/Audience/title/route 与固定 payload                                      |
| apis           | Project 独立来源占位：scope=project、projectId、apiDefinitionId、精确 definitionRevision、独立 apiVersion、Locale/Audience/title/route 与固定 payload |
| assets         | assetId + 精确正整数 version、resource 与固定 defaultAltText；同一素材允许引用不同版本                                                                |
| resolution     | hidden 中逐 identity/target 记录 missing_approved_translation 告警与隐藏；archivedSpaces 记录归档排除告警                                             |

所有修订/版本号在 1..9007199254740991 内，沿用 KDoc 精确整数边界。ID 为受限 opaque
标识，不是存储 URL；Locale 为 BCP47 形状标签（不宣称完成 IANA 注册校验，大小写须由
生产者规范化，本合同按原字符串比较）。route 是以 / 开头的分段路径，生产者应把
Locale/产品上下文编码到快照唯一的路由中；不接受 query、fragment、转义路径或外链。

resource/payload 固定制品包内相对 path、SHA-256 和 mediaType，禁止绝对路径、URL、
遍历或 latest 查询。消费方必须校验字节摘要并按媒体类型安全消费；这不是 Core 存储
地址，不包含凭证。FAQ/API payload 目前只定义不可变交付封套，未定义完整正文协议、
API operation 校验或实现导入/提审；未来消费方须有对应 payload 合同，不能猜测业务
数据库结构。T007 examples 中的路径/摘要仍是**说明值**；T008 的
[AirPLM 完整 fixture](fixtures/airplm/README.md)另交付匹配字节与摘要的离线资源包。

## 固定引用与 AltText

P2-T048 扩展 `bindings.documents[]`，Document、Snippet 与固定 FAQ payload 共用形状。块引用保持三字段。行内条目额外携带 `occurrenceId`，此时 `blockId` 是来源文本块 ID。每处连续引用恰有一个条目；查找固定目标路由、Revision 和正文沿用 `(documentId, targetLocale)`，可选目标锚点由源 mark 给出。历史 Manifest 与 FAQ payload 保持 V1 并按原字节读取。实施顺序见 [ADR-048](../../docs/adr/ADR-048-inline-document-links.md)。

每个 Document/Snippet 的 bindings 均包含 assets/snippets/documents/apis 四个数组。
每个 KDoc image/attachment/snippetRef/documentRef/apiRef 块恰有一个匹配 binding，
以 blockId 定位；其他块不能伪造绑定，绑定不能悬空或重复。

- Asset binding 固定 assetId/version/altText；image 的 altText 是 KDoc 引用覆写值
  （包括显式空串），缺省才采用该 Asset 版本快照的 defaultAltText。attachment
  保留同样的有效文本字段供可访问性适配。替换素材或改默认文本不回写旧包。
- Snippet binding 的 snippetId/revision 必须与 KDoc 完全一致，并指向本快照中指定
  locale 的精确 Snippet 正文；不重新选择修订。升级只影响消费者草稿并重新提审。
- Document binding 固定 documentId/targetLocale，在本快照内解析精确 revision；
  KDoc 指定 blockId 时目标块也须存在。不让 Renderer 补查 Core/latest。
- API binding 固定 apiDefinitionId/definitionRevision/targetLocale，匹配独立 API
  快照。KDoc operationId 的真实存在由后续 API payload 合同/业务验证；本项不证明。

Document identity 去重按 documentId + target Locale，每 identity 只属一个 Space；
FAQ/API 按自身 identity + target Locale 去重，绝不进入 Space Document 池。Snippet
与 Asset 的 key 包含精确修订/版本，允许不同消费者仍固定不同历史依赖。

## Locale 与访问边界

Document/FAQ 的每个已选择 identity 在每个 target 必须有一份可见结果或 hidden
记录。默认 missingTranslation=hide，缺少目标语言已批准变体时必须告警并隐藏，
hidden 没有正文、标题或可导航路由。显式 fallback-to-default 时可回退；若默认语言
也无可用已批准变体，仍告警隐藏。可见结果总包含 locale.target/actual/fallback：
正常 actual=target 且 fallback=false；回退必须 actual=default、不同于 target 且
fallback=true。fallback=true **代表未翻译告警**，不可呈现为已翻译，也不能因构建
成功抹除告警。archivedSpaces 是解析排除告警，其 Document 不得同时进入输出。
是否存在缺失变体/已归档 Space，由 Phase 3 真实解析证明，本合同只核对结果自洽。

API 也记录目标/实际语言及回退结果，但有效 Definition Revision 独立于
Document/FAQ 批准流程；不添加 approved 或 reviewState 字段。API 缺失输出与完整
Locale 选择流程待其业务合同；这里不把 API 伪装成已批准文档。

Audience 仅为 Public/Customer/Partner/Internal/Private 分类，不能替代鉴权。
site.access.mode=public 表达匿名配置；restricted 只要求 `mode`，可选 `policy`
仅作历史 metadata 保留（Phase 7 方案 A：`policy` 不授予访问、不形成站点 ACL），
实际身份与访问判定由 ADR-041 的 Organization 成员 + Project 继承角色在每次请求
实时完成。Manifest 不能单独授权请求，也不能由 restricted 或 Audience 推导具体
ACL。公开 Site 含非 Public 分类在 Schema 中可表达，**不表示已通过管理员风险
确认**；Phase 3 检查管理员确认、来源权限及构建/激活/回滚执行者资格，Phase 7
承接受限站点的鉴权增强与官方发布路径。不得把 role/approved/riskConfirmed
等调用方声称当成授权证据。

## 校验、消费与兼容

[Node 检查](../../scripts/publication-contract.mjs) 先用 Ajv strict/allErrors/ownProperties
编译 Publication + 正式 KDoc Schema，再用既有 KDoc validator 核对每份正文的重复块
ID，并检查快照 identity/路由/资源路径一致性、Locale/隐藏结果、导航、逐块依赖和
Snippet 无环。校验不改输入。返回 verdict 与 path/code/message；路径遵循 JSON
Pointer 转义及既有数字 token/UTF-8 顺序。Publication 的 Schema 消息来自固定 Ajv，
未承诺与尚不存在的 Go Publication validator 等价；嵌入 KDoc 仍沿用现有 49 条双端
矩阵及精确诊断，KDoc/迁移实现逐字节保留。未来新增第二端须以共享用例比较完整输出。

根 `pnpm validate-contracts` 真实编译并检查四份最小正反例；
`pnpm test` 覆盖非法结构、悬空/重复引用、Locale、边界与输入保护。例子：
[正常及默认隐藏](examples/valid.json)、[显式回退](examples/fallback.json)、
[浮动修订反例](examples/invalid.json)、[悬空 Asset 版本反例](examples/invalid-reference.json)。
这些是 T007 合同例子；T008 另交付 [AirPLM 完整 Publication fixture](fixtures/airplm/README.md)。
根 validate-contracts 还执行 `scripts/publication-fixture.mjs`，校验三份完整 Manifest、
真实资源摘要与全部预期输出；缺输入、错误预期或未认领内容均失败。没有新增 Go
Publication validator；嵌入 KDoc 的现有双端验证在根 test 中复用。

Schema 只证明结构，补检只证明输入快照内部一致性。不证明实体/资源字节存在、
同 Project/Space 的真实归属、批准、来源权限、风险确认、归档状态或发布原子性。
固定包必须在业务验证后交付，Renderer 按同一包解析正文/导航/主题/素材，不能以业务
数据库查询兜底。任意 HTML 禁令继承 KDoc；普通文本仍需转义。

V1 关闭未知字段，改变必需字段、引用含义或接受集合须显式版本化、迁移/兼容评审并
同步消费者及用例，不默默放宽验证。当前无 Publication 历史迁移。
构建候选、激活指针、历史制品的生命周期见
[ADR-003](../../docs/adr/ADR-003-publication-manifest.md)；Manifest 不含可变状态。

## Publication V2 与冻结摘录（P3-T032 / P3-T033）

按 [ADR-055](../../docs/adr/ADR-055-author-centric-document-links-and-excerpts.md)，
[schema.json](schema.json)（V1）保持逐字节不变，供历史 Publication 继续读取；
[schema-v2.json](schema-v2.json) 是完整 V1 字段加顶层 `excerpts[]` 的新写合同：

- `excerpts[]` 条目以 `(sourceBlockId, sourceLocale)` 标识：`sourceBlockId` 是来源 `documentRef` 块 ID，`sourceLocale` 是该来源文档条目的目标语言。同一块被多个目标语言发布时各冻结一次；历史单语言 fixture 可省略 `sourceLocale`。`available` 可用时携带 `target { documentId, revision, locale, title, blockId, content }`，不可用条目不携带目标身份、标题、revision 或隐藏计数。
- `content` 沿用 KDoc V1 块定义，不新增语言版本；每个 `documentRef` 必须恰有一个可用或不可用条目。摘录 content 必须是文本承载块子树（不含 `image`/`attachment`/`snippetRef`/`documentRef`/`apiRef`/`embed`），其中 `link`/`documentLink` mark 已降为文字。
- `bindings.documents[]` 只包含已解析目标；悬空 `documentLink` 没有 binding，读者渲染作者文字。跨站点 Reader V2、FAQ payload V2、candidate V2 与 handoff V1 已整体退役。

[scripts/publication-contract.mjs](../../scripts/publication-contract.mjs) 同时编译 V1/V2：V1 保持原有严格 binding 校验，V2 增加摘录覆盖、唯一性、目标身份、来源语言与无回退 locale 校验；manifest 内实体正文按“结构 + 重复块 ID + 文档链接 occurrence”完整性校验（不套用发布后才加入的 `documentRef.blockId` 写规则，历史正文仍可读取）。[fixtures/excerpts-v2/](fixtures/excerpts-v2/) 覆盖可用/不可用、悬空链接、缺失/孤儿摘录与不可用条目携带 target 的反例，并验证 V1/V2 可被同一读取器接受。FAQ payload 保持 V1，第一版 FAQ/Snippet 不产生可用摘录（片段正文中的 `documentRef` 写目标无关的 `available:false` 条目以满足 V2 闭合）。

## Publication V3 与 FAQ Payload V3（P2-T080 / ADR-057）

按 [ADR-057](../../docs/adr/ADR-057-retire-product-versions-and-publication-v3.md)，项目级产品版本（`ProjectVersion`）正式退役；[schema.json](schema.json)（V1）、[schema-v2.json](schema-v2.json)（V2）与 [faq-payload.schema.json](faq-payload.schema.json)（FAQ V1）保持**逐字节不变**，仅用于读取与回滚历史已冻结制品：

- **Publication Manifest V3**（[schema-v3.json](schema-v3.json)）：`schema: "publication", version: 3`，完整继承 V2 的 `excerpts[]` 闭合规则与嵌套导航，**彻底移除顶层 `productVersion` 与 `$defs.productVersion`**；对象继续封闭（`additionalProperties: false`），携带 `productVersion`（含 `null`）直接判失败。
- **FAQ Payload V3**（[faq-payload-v3.schema.json](faq-payload-v3.schema.json)）：`schema: "faq-payload", version: 3`，完整继承 V1 FAQ payload 结构并**彻底移除 `applicableProductVersionIds`**；直接跳过 `version: 2` 以与 Publication V3 版本号对齐并规避历史上已退役的 ADR-049 跨站 `faq-payload v2` 外层封套。
- **V1/V2/V3 读写矩阵**：新构建写入唯一使用 Publication V3 + FAQ Payload V3；只读消费与回滚路径接受 `Publication version ∈ {1, 2, 3}`（`version == 3` 绑定 `faq-payload v3`，`version ∈ {1, 2}` 绑定 `faq-payload v1`），对历史 V1/V2 残留的产品版本字段静默忽略。
- **`generatedAt` 可选时间锚点（ADR-068）**：V3 新增可选顶层 `generatedAt`（RFC3339），由 Core 快照生成时写入，作为读者端 `sitemap.xml` 的 `<lastmod>` 锚点；历史 V3 快照缺少该字段时继续可读，读者端省略 `<lastmod>`，不升级 V4、不改变必需字段。
- **`$defs.asset` 可选 `name` 与 `byteSize`**：V3 新增可选 `name`（非空字符串）与 `byteSize`（非负整数），供站点预览与发布读者端渲染与编辑器/PDF 一致的附件卡片；历史 V3/V2/V1 快照缺少该字段时继续可读并优雅退化。
- **离线验证与 Fixtures**：[fixtures/v3/](fixtures/v3/) 覆盖 V3 合法 manifest 与携带 `productVersion`（`null` 及对象）反例；[fixtures/airplm/reader-v3.json](fixtures/airplm/reader-v3.json) 与 [fixtures/airplm/faq/airplm-faq-r1-en.json](fixtures/airplm/faq/airplm-faq-r1-en.json) 验证 V3 manifest + FAQ V3 payload + SHA-256 一致性。

## Publication V3 站点模板与受控外观可选扩展（P3-T038 / ADR-058）

按 [ADR-058](../../docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md)，`schema: "publication", version: 3` 保持不变（不升级 V4），[schema.json](schema.json)（V1）、[schema-v2.json](schema-v2.json)（V2）与 FAQ Payload Schema 保持**逐字节不变**。仅在 [schema-v3.json](schema-v3.json) 的 `$defs.theme` 中新增三个**可选**属性：

- `presetKey`：所选模板标识（与 `sites.draft.themePreset` 对齐）；
- `darkTokens`：封闭 8 色深色有效令牌对象（`brandPrimary`、`pageBackground`、`bodyText`、`bodyLink`、`sidebarBackground`、`mutedText`、`borderDivider`、`containerBackground`，全部 8 键必填且为 6 位 hex 色值）；
- `appearance`：封闭受控站点外观对象（`colorMode`、`homeMode`、`contentWidth`、`brandSubtitle`、已解析精确版本号的 `{ assetId, version, resourcePath }` 冻结 `logo`/`darkLogo`/`favicon` 引用、`announcement`、`hero`、`headerLinks`〔≤ 5〕、`footer`〔≤ 2 列 × ≤ 6 项〕），强制安全 URL 协议（仅允许 `/` 非 `//` 相对路径或 `http(s)://`）并由 [publication-contract.mjs](../../scripts/publication-contract.mjs) 校验外观资产引用必须在 `manifest.assets[]` 中解析到同一精确 `(assetId, version)` 与 `resourcePath`。
- 不含上述可选字段的历史 V3 快照与历史 V1/V2 快照继续 100% 通过校验。[fixtures/v3/](fixtures/v3/) 新增 `valid-appearance.json` 与 5 条反例（`javascript:` URL、超限 `headerLinks`、`darkTokens` 缺键、未知额外字段、悬空资产版本引用）。
