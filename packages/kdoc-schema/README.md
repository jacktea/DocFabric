# KDoc V1 JSON Schema

[schema.json](schema.json) 是 P0-T004 交付的正式正文合同，采用 [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/json-schema-core)。`$id` 是稳定标识符，不承诺该地址提供在线下载；验证从仓库读取，无网络解析。KDoc 独立于 Tiptap，不能把编辑器 JSON 直接持久化到领域正文。

根只允许 `schema: "kdoc"`、`version: 1`、`type: "document"`、`content: []` 四个字段，全部必填；空文档合法。title、slug、owner、Audience、Space、Locale、产品版本、审批/保存状态属于外围业务实体，不存入 KDoc。

## 节点与父子结构

所有对象均封闭（`additionalProperties: false`）；不支持的节点、属性和结构直接失败，不静默删除或降级。所有块（包括容器项、表格行/单元格）必须有 `type`、`id`。根和 inline 节点无块 ID。ID 是 1～128 个 ASCII 字符，首字符为字母/数字，其余为字母/数字/`_`/`-`，作为不透明标识，不限定 UUID 或绑定数据库主键方案。

以下 `block` 专指可独立放入正文流的 19 类节点：heading、paragraph、blockquote、codeBlock、divider、bulletList、orderedList、taskList、image、attachment、table、callout、steps、tabs、details、snippetRef、documentRef、apiRef、embed。容器项只能出现在对应父节点下。`inline` 为 text / hardBreak / mention。

| 节点                    | content                       | attrs                                                            |
| ----------------------- | ----------------------------- | ---------------------------------------------------------------- |
| document                | 0..N block；仅根可用          | 不允许                                                           |
| heading                 | 0..N inline                   | 必填 `level`，整数 1..6                                          |
| paragraph               | 0..N inline                   | 不允许                                                           |
| blockquote              | 1..N block                    | 不允许                                                           |
| codeBlock               | 0..N 无 Marks 的 text         | attrs 必填；`language` 可省略，提供时为 1..64 个字母/数字/`_+.-` |
| divider                 | 不允许                        | 不允许                                                           |
| bulletList              | 1..N listItem                 | 不允许                                                           |
| orderedList             | 1..N listItem                 | 必填 `start`，正整数                                             |
| listItem                | 1..N block，支持嵌套列表      | 不允许                                                           |
| taskList                | 1..N taskItem                 | 不允许                                                           |
| taskItem                | 1..N block                    | 必填布尔 `checked`                                               |
| image                   | 不允许                        | 必填 `assetId`；可选字符串 `altText`                             |
| attachment              | 不允许                        | 必填 `assetId`                                                   |
| table                   | 1..N tableRow                 | 不允许                                                           |
| tableRow                | 1..N tableCell / tableHeader  | 不允许                                                           |
| tableCell / tableHeader | 1..N block                    | 不允许                                                           |
| callout                 | 1..N block                    | 必填 `kind`，info / tip / warning / danger                       |
| steps                   | 1..N step                     | 不允许                                                           |
| step                    | 1..N block                    | 不允许                                                           |
| tabs                    | 1..N tab                      | 不允许                                                           |
| tab                     | 1..N block                    | 必填非空字符串 `label`                                           |
| details                 | 1..N block                    | 必填非空字符串 `summary`                                         |
| snippetRef              | 不允许                        | 必填 `snippetId`、`revision`                                     |
| documentRef             | 不允许                        | 必填 `documentId`；可选 `blockId`                                |
| apiRef                  | 不允许                        | 必填 `apiDefinitionId`；可选非空字符串 `operationId`             |
| embed                   | 不允许                        | 必填 `provider`、`resourceId`，见白名单                          |
| text                    | 不允许；必填非空字符串 `text` | 不允许；可选 `marks` 数组                                        |
| hardBreak               | 不允许                        | 不允许                                                           |
| mention                 | 不允许                        | 必填 `userId`（ID 形式，目标存在性/可见性另检）                  |

`attrs` 列“不允许”的节点不能传空 attrs；叶节点不能传空 content。空段落用 `content: []`，不使用空 text；容器内空白用一个空 paragraph 表达。所有正整数不超过 9007199254740991，以确保 JSON 跨语言精确。表格不接受任意 HTML、合并属性或 CSS；此结构 Schema 不检查行宽相同。渲染/编辑器支持的表格语义、最大文档大小、递归深度和资源配额需要后续消费者的明确校验，不能把本 Schema 通过视为这些检查通过。

## Marks 与安全边界

仅 text 可有 Marks：`bold`、`italic`、`underline`、`strike`、`code`、`highlight` 使用 `{ "type": "bold" }` 等封闭对象；`link` 使用 `{ "type": "link", "attrs": { "href": "https://example.org" } }`。V1 highlight 使用消费者的受控默认样式，不接受颜色/CSS/任意 attrs。Marks 顺序不定义样式优先级；Schema 不负责合并重复 Marks，Adapter 必须无损处理或显式拒绝，不能静默丢弃未知结构。

link 的结构白名单为小写 `http://`、`https://`、`mailto:` 或 `#块ID`，拒绝协议相对地址、javascript/data、空白、尖括号、双引号和反斜线。该检查不是完整 URL 可达性、跳转/下载安全或授权验证；后续链接消费者仍需按用途解析并安全渲染。跨文档内部引用使用 documentRef，不持久化站点路由 URL。

Embed 首批白名单为 `youtube`（11 位字母/数字/`_`/`-` 的资源 ID）和 `vimeo`（1..12 位正十进制数字的字符串 ID）。这是本 Schema 任务落实的最小受控模型，此前 ADR 未指定供应商。只保存 provider + resourceId，不接受 URL、iframe、HTML、脚本、任意参数；后续 Renderer 需从受控映射生成目标并应用嵌入策略，Schema 不证明外部资源可用或有访问权。扩展白名单须显式更新合同与验证。

不存在 html/rawHTML/通用扩展节点，不能把任意 HTML 当作结构。text 和 codeBlock 可保存字面量 `<script>` 等普通文字；Renderer 必须转义文字，不能将其交给 innerHTML。这里未实现 Renderer，也未证明运行时防注入。

## 引用、修订与素材解析

- 所有实体引用使用上述 ID 词法，不能用 URL 替代。documentRef 的 `blockId` 是目标 Document 内的块定位；operationId 是 API 定义中的精确操作标识，不是平台端点或产品版本。API 是 Project 独立来源，不套用文档/FAQ 编校流程；此 Schema 不嵌入 OpenAPI 内容。
- snippetRef 使用 `{ "snippetId": "snippet-1", "revision": 3 }`，revision 是精确正整数修订号，拒绝省略、字符串、latest、范围和小数。服务必须验证该修订确属目标 Snippet、已批准且调用者有权使用；客户端不能通过 `approved: true` 声明批准。新修订不改写旧引用；显式升级仅改消费者 WorkingCopy 并重新提审（ADR-001 / 004）。
- image / attachment 保存 assetId，禁止 src/url/assetVersionId。KDoc 表达素材 identity；image 的 altText **省略**表示采用解析时素材默认值，**空字符串**表示显式空覆写，**非空字符串**表示上下文覆写；null 非法。默认 AltText 不复制进 image。
- Publication 构建解析时，服务将 assetId 绑定具体 Asset 版本，并快照有效 AltText（引用覆写优先，否则解析时默认值）；替换素材、编辑默认值不能追写历史 Publication。精确版本及有效文本的 Manifest 字段由 P0-T007 定义，尚未交付，不能把 KDoc 当作已解析发布快照（ADR-001 / 003）。
- Schema 检查 ID 字段是否提供、字段类型和嵌套结构，不证明实体实际存在、归属/Locale 一致、已批准、无循环引用、引用权限、归档限制或发布资格；这些由后续业务校验负责。Document ID / Snippet 修订号 / API DefinitionRevision / 产品版本 / Publication 各自独立。

## 稳定 ID 与验证链路

同一块在保存、移动、修改、Adapter 往返时保留 ID，新块/复制块获得新 ID；不能按数组位置重建。JSON Schema 可强制 ID 存在及词法，不能比较跨保存稳定性或递归树中 ID 唯一性。最小检查脚本的 `duplicateBlockIds` 补检单文档重复块 ID（包括嵌套项）；`compileKDoc` 只提供结构校验，调用者不得把它当作完整领域 validator。跨版本稳定性和往返仍待 P0-T005 / Adapter 消费者验证。

从仓库根运行：

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm test
pnpm validate-contracts
```

根脚本 [kdoc-contract.mjs](../../scripts/kdoc-contract.mjs) 使用精确固定的 Ajv 8.17.1、[2020-12 实现](https://ajv.js.org/json-schema.html#draft-2020-12-breaking)及 strict 模式校验/编译正式 Schema，不启用类型转换、填默认值或删除属性；验证不改输入。[valid.json](examples/valid.json) 与 [invalid.json](examples/invalid.json) 是本项最小正反样例，后者故意非法，拒绝才是成功。根 `test` 额外覆盖完整节点/Marks、非法属性/父子结构、引用、AltText 和 Embed 边界。

本目录为纯 JSON/说明，无 JS/TS 源码、子包或构建制品；真实最小检查在根工具入口，故未添加占位 manifest。build 目前仍 NOT_APPLICABLE（exit 2）。P0-T005 尚未执行：其四份完整 fixture、可消费 TS/Go validator 与跨语言一致性另行交付；P0-T006 迁移框架、UI/Adapter、业务授权/审批、Publication、OpenAPI、运行骨架与 CI 也不属于本项。

依据：[P0-T004](../../docs/issues/phase-0/P0-T004.md)、[父计划](../../docs/plans/PHASE-0.md#p0-t004-定义-kdoc-v1-json-schema)、[ADR-001](../../docs/adr/ADR-001-kdoc-stable-contract.md)、[ADR-003](../../docs/adr/ADR-003-publication-manifest.md)、[ADR-004](../../docs/adr/ADR-004-working-copy-revision.md)、[ADR-008](../../docs/adr/ADR-008-openapi-first.md)。
