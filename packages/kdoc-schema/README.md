# KDoc V1 JSON Schema

[schema.json](schema.json) 是 P0-T004 交付的正式正文合同，采用 [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/json-schema-core)。`$id` 是稳定标识符，不承诺该地址提供在线下载；验证从仓库读取，无网络解析。KDoc 独立于 Tiptap，不能把编辑器 JSON 直接持久化到领域正文。

根只允许 `schema: "kdoc"`、`version: 1`、`type: "document"`、`content: []` 四个字段，全部必填；空文档合法。title、slug、owner、Audience、Space、Locale、产品版本、审批/保存状态属于外围业务实体，不存入 KDoc。

## 节点与父子结构

所有对象均封闭（`additionalProperties: false`）；不支持的节点、属性和结构直接失败，不静默删除或降级。所有块（包括容器项、表格行/单元格）必须有 `type`、`id`。根和 inline 节点无块 ID。ID 是 1～128 个 ASCII 字符，首字符为字母/数字，其余为字母/数字/`_`/`-`，作为不透明标识，不限定 UUID 或绑定数据库主键方案。

以下 `block` 专指可独立放入正文流的 24 类节点：heading、paragraph、blockquote、codeBlock、divider、bulletList、orderedList、taskList、image、attachment、table、callout、steps、tabs、details、columns、snippetRef、documentRef、documentInclude、apiRef、embed、mathBlock、mermaidBlock、drawingBlock。顶层分段容器 `section` 仅允许出现在根 `document.content` 与普通 `block` 混排，**不列入** `$defs/block`（天然禁止嵌套 `section` 或落入其他容器内部）。容器项（`listItem`、`taskItem`、`tableRow`、`tableCell`、`tableHeader`、`step`、`tab`、`column`）只能出现在对应父节点下。`inline` 为 text / hardBreak / mention / inlineMath。

| 节点                    | content                                  | attrs                                                                                                                                                                                                                                                               |
| ----------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| document                | 0..N section / block；仅根可用           | 不允许                                                                                                                                                                                                                                                              |
| section                 | 1..N block；仅根 `document.content` 可用 | 不允许                                                                                                                                                                                                                                                              |
| heading                 | 0..N inline                              | 必填 `level`，整数 1..6；可选 `align`（left/center/right/justify）、`indent`（整数 1..6）、`numbering`（布尔，启用多级自动编号）、`numberingStart`（正整数 1..9007199254740991，自定义当前层级起始编号）                                                            |
| paragraph               | 0..N inline                              | attrs 可省略；可选 `align`、`indent`（同上）                                                                                                                                                                                                                        |
| blockquote              | 1..N block                               | 不允许                                                                                                                                                                                                                                                              |
| codeBlock               | 0..N 无 Marks 的 text                    | attrs 必填；`language` 可省略，提供时为 1..64 个字母/数字/`_+.#-`；可选布尔 `wrap`（省略表示不自动换行）、`title`（≤ 200 字符，代码块名称）、`collapsed`（布尔，省略表示展开）、`height`（整数 px 80..2000，仅影响交互视口高度；PDF/DOCX 导出始终展开显示全部内容） |
| divider                 | 不允许                                   | 不允许                                                                                                                                                                                                                                                              |
| bulletList              | 1..N listItem                            | 不允许                                                                                                                                                                                                                                                              |
| orderedList             | 1..N listItem                            | 必填 `start`，正整数                                                                                                                                                                                                                                                |
| listItem                | 1..N block，支持嵌套列表                 | 不允许                                                                                                                                                                                                                                                              |
| taskList                | 1..N taskItem                            | 不允许                                                                                                                                                                                                                                                              |
| taskItem                | 1..N block                               | 必填布尔 `checked`                                                                                                                                                                                                                                                  |
| image                   | 不允许                                   | 必填 `assetId`；可选字符串 `altText`；可选显示 attrs `width`/`height`（整数 px 1..2000）与 `align`（left/center/right）                                                                                                                                             |
| attachment              | 不允许                                   | 必填 `assetId`                                                                                                                                                                                                                                                      |
| table                   | 1..N tableRow                            | attrs 可省略；可选外框 `borderStyle`（none/solid/dashed/dotted）、`borderWidth`（整数 1..8 px）、`borderColor`（6 位 hex）、`borderOpacity`（整数 1..100）                                                                                                          |
| tableRow                | 1..N tableCell / tableHeader             | 不允许                                                                                                                                                                                                                                                              |
| tableCell / tableHeader | 1..N block                               | 可选 `colspan`/`rowspan`（整数 1..1000）、`colwidth`（每跨列一个解析值的整数 px 数组 1..2000）、`backgroundColor`（6 位 hex）、`backgroundOpacity`（整数 1..100）与边框 `borderStyle`/`borderWidth`（1..8）/`borderColor`/`borderOpacity`                           |
| callout                 | 1..N block                               | 必填 `kind`，info / tip / warning / danger                                                                                                                                                                                                                          |
| steps                   | 1..N step                                | 不允许                                                                                                                                                                                                                                                              |
| step                    | 1..N block                               | 不允许                                                                                                                                                                                                                                                              |
| tabs                    | 1..N tab                                 | 不允许                                                                                                                                                                                                                                                              |
| tab                     | 1..N block                               | 必填非空字符串 `label`                                                                                                                                                                                                                                              |
| details                 | 1..N block                               | 必填非空字符串 `summary`                                                                                                                                                                                                                                            |
| columns                 | 2..6 column                              | attrs 可省略；可选 `gap`（整数 px 0..64）                                                                                                                                                                                                                           |
| column                  | 1..N block；仅 columns 下可用            | attrs 可省略；可选 `width`（整数百分比权重 10..90，省略为等宽）                                                                                                                                                                                                     |
| snippetRef              | 不允许                                   | 必填 `snippetId`、`revision`                                                                                                                                                                                                                                        |
| documentRef             | 不允许                                   | 必填 `documentId`；可选 `blockId`                                                                                                                                                                                                                                   |
| documentInclude         | 不允许                                   | 必填 `documentId`；可选 `blockId`（省略为整篇展开）、正整数 `revision`（省略为实时最新）、`headingOffset`（整数 0..5，省略为 0）                                                                                                                                    |
| apiRef                  | 不允许                                   | 必填 `apiDefinitionId`；可选非空字符串 `operationId`                                                                                                                                                                                                                |
| embed                   | 不允许                                   | 必填 `provider`、`resourceId`，见白名单                                                                                                                                                                                                                             |
| mathBlock               | 不允许                                   | 必填字符串 `latex`；可选 `align`（left/center/right，省略表示 center）                                                                                                                                                                                              |
| mermaidBlock            | 不允许                                   | 必填字符串 `code`；可选 `align`（left/center/right，省略表示 center）                                                                                                                                                                                               |
| drawingBlock            | 不允许                                   | 必填 `drawingId`（ID）、正整数 `version`（>= 1）；可选 `title`（<= 200 字符）、`width`（整数 px 1..2000）、`align`（left/center/right，省略表示 center）                                                                                                            |
| text                    | 不允许；必填非空字符串 `text`            | 不允许；可选 `marks` 数组                                                                                                                                                                                                                                           |
| hardBreak               | 不允许                                   | 不允许                                                                                                                                                                                                                                                              |
| mention                 | 不允许                                   | 必填 `userId`（ID 形式，目标存在性/可见性另检）                                                                                                                                                                                                                     |
| inlineMath              | 不允许                                   | 必填非空字符串 `latex`                                                                                                                                                                                                                                              |

`attrs` 列“不允许”的节点不能传空 attrs；叶节点不能传空 content。空段落用 `content: []`，不使用空 text；容器内空白用一个空 paragraph 表达。所有正整数不超过 9007199254740991，以确保 JSON 跨语言精确。表格不接受任意 HTML 或 CSS；此结构 Schema 不检查行宽相同，也不检查合并单元格的 map 一致性（见下节）。渲染/编辑器支持的表格语义、最大文档大小、递归深度和资源配额需要后续消费者的明确校验，不能把本 Schema 通过视为这些检查通过。

- **写时容器嵌套约束（P2-T127 / P2-T145 / P2-T178）**：结构容器集合 `STRUCTURAL_CONTAINERS = { details, tabs, callout, steps, table, blockquote, columns }`（普通列表与顶层分段容器 `section` 均不计入深度），最大嵌套深度为 `3`；写时校验拒绝 `nested_table`（表格内嵌表格）、`nested_tabs`（标签页内嵌标签页）、`nested_columns`（分栏内嵌分栏）、`columns_in_table`（表格内嵌分栏）与 `max_nesting_depth`（深度 ≥ 4），同时放行 `columns` 内嵌 `table`/`image`/列表/`callout` 等合法块。`ValidateIntegrity` 保持排除写时嵌套约束以兼容历史快照。

## Marks 与安全边界

仅 text 可有 Marks：`bold`、`italic`、`underline`、`strike`、`code` 使用 `{ "type": "bold" }` 等封闭对象；`link` 使用 `{ "type": "link", "attrs": { "href": "https://example.org" } }`。`highlight`（P2-T033，V1 内加法式扩展）可选携带 `attrs`：`color` 只接受 6 位十六进制颜色（与 `textStyle.color` 同 pattern），`opacity` 只接受整数 1..100；**无 `attrs` 的旧 highlight 仍合法**，语义是消费者受控默认样式（本仓库编辑器/读者为黄色），`opacity` 省略 = 100。Marks 顺序不定义样式优先级；Schema 不负责合并重复 Marks，Adapter 必须无损处理或显式拒绝，不能静默丢弃未知结构。

`textStyle` 是 P2-T029 增补的文字级格式 mark（V1 内加法式扩展，`version` 仍为 1）：`{ "type": "textStyle", "attrs": { "color": "#b91c1c", "fontSize": 20 } }`。`attrs` 本身必填，内部两个属性均可省略：`color` 只接受 6 位十六进制颜色（`^#[0-9a-fA-F]{6}$`，大小写均可，拒绝 `#fff`、颜色名、`rgb()` 与任何 CSS 函数），`fontSize` 只接受整数像素（10..72，拒绝小数、单位字符串、`em`/`rem`/`%`）；其他属性（`fontFamily`、`letterSpacing`、`lineHeight` 等）一律 `unexpected property` 失败。`textStyle` 与既有 Marks 可叠加（KDoc 不定义样式优先级，Renderer 自行决定），但至少应给出 `color` 或 `fontSize` 之一才有语义——结构上不禁止空 `attrs`，编辑器不得产生空 mark。codeBlock 的 `codeText` 仍不允许任何 Marks，这条既有约束不因 `textStyle` 改变。

`documentLink`（P2-T048）为 KDoc V1 的 text mark，封闭 attrs 为 `occurrenceId`、`documentId`、可选 `blockId`（目标锚点）。一处 occurrence 是单个文本块内相邻 text runs 的同目标链接，拆合格式时保留 ID；禁止与任意其他链接重叠。TS/Go 与 Adapter 在结构校验后执行 occurrence 补检。Core 默认关闭新语法写入，按 ADR-048 的启用顺序开启。详见 [ADR-048](../../docs/adr/ADR-048-inline-document-links.md)。

## 图片显示 attrs（width/height/align）

`image` 可选携带显示 attrs（P2-T030，V1 内加法式扩展，`version` 仍为 1）：
`width`/`height` 是整数 CSS 像素（1..2000，拒绝 0、负数、小数、字符串单位与
`%`），`align` 取 `left` / `center` / `right`（图片没有 `justify` 语义；其他
取值 `unexpected property` 失败）。三者都只影响呈现，不参与素材解析：assetId
仍是唯一字节引用（ADR-017 不动摇，`src`/`srcset`/URL 依旧非法），altText 三
态语义不变，替换素材产生新版本、旧 Publication 固定旧版本的口径也不因显示
attrs 改变。缺省即当前行为——不给 `width`/`height` 时渲染端按图片固有尺寸自
适应（编辑器取最大宽度约束），不给 `align` 时为左置。单边尺寸合法：只给一
边时另一维按图片固有宽高比自适应；合同不感知固有比例，因此成对给出时不校验
是否守恒比例，渲染端按给定值呈现。`align: "left"` 是缺省语义的合法持久形态
（编辑器不产生，仅合同不禁止）；显示 attrs 随 KDoc 整体进入 Publication 快
照，Publication Schema 无需单独字段。

## 表格单元格显示 attrs（colspan/rowspan/colwidth/backgroundColor）

`tableCell` 与 `tableHeader` 可选携带显示 attrs（P2-T031，V1 内加法式扩展，
`version` 仍为 1；attrs 键本身可选——旧表格完全没有 attrs，必须保持逐字节
合法）：`colspan`/`rowspan` 是整数 1..1000（合并跨度；0、负数、小数、1001 及
以上失败），`colwidth` 是非空整数数组（每项 1..2000 CSS px，拒绝空数组、0、
负数、小数、字符串与 `null` 项——KDoc 只存"每跨列一个已解析宽度"的形态，
prosemirror-tables 的 null 项表示未定宽，属于编辑器侧状态、永不落盘），
`backgroundColor` 只接受 6 位十六进制颜色（与 `textStyle.color` 同
pattern，拒绝 `#fff`、颜色名与任何 CSS 函数）。四者都只影响呈现。

**合并态 map 一致性边界（执行时定案）**：Schema 只约束数值域，不校验
colspan/rowspan/colwidth 与行列结构的 map 一致性——`colspan: 1000` 配一行
一格在结构上合法。合并完整性由编辑器命令保证（prosemirror-tables 的
mergeCells/splitCell/fixTabs 命令不变量），共享矩阵用典型合并形态
（rowspan 跨行 + colspan 跨列混合）作覆盖；消费者不得把 Schema 通过当作
map 一致性证明，渲染端对越界合并的行为（溢出、折叠）属于渲染约定。
`backgroundColor` 同样只是呈现属性：不改文档结构、不进入素材解析，随 KDoc
整体进入 Publication 快照，Publication Schema 无需单独字段。

## 文字背景与表格边框（P2-T033）

`highlight` 与表格的边框/透明度是 2026-11-05 取色器规范的 V1 内加法式扩展（P2-T033，`version` 仍为 1）：

- **文字背景**：`highlight.attrs.color`（6 位 hex）+ `highlight.attrs.opacity`（整数 1..100）。两者都可省略；省略 `attrs` 的旧 mark 仍走消费者受控默认样式。渲染端把 `opacity` 作为背景 alpha（`rgba()`），不影响文字本身。
- **单元格底色透明度**：`tableCell`/`tableHeader.attrs.backgroundOpacity`（整数 1..100），只与同一格的 `backgroundColor` 一起使用；只给透明度不给颜色时透明度量没有可作用的对象，渲染端应按"无底色"处理。省略 = 100。
- **单元格边框**：`borderStyle`（`none`/`solid`/`dashed`/`dotted`）、`borderWidth`（整数 1..8 CSS px）、`borderColor`（6 位 hex）、`borderOpacity`（整数 1..100）。一组 attrs 统一作用于四条边，不做分边。缺省（四个都省略或整个 attrs 省略）表示继承渲染端既有默认边框；显式 `borderStyle: "none"` 表示"明确不画边框"，与未设置区分，是合法持久形态。
- **表格外框**：`table.attrs` 携带同四件套，只画表格自身外框；与单元格边框同时存在时各自独立呈现，互不覆盖。`table.attrs` 可省略，旧表格（完全没有 attrs 键）逐字节合法。

**相邻单元格冲突（执行时定案）**：渲染端按 CSS `border-collapse: collapse` 的确定性规则处理——更宽的边框优先；等宽时 `solid > dashed > dotted > none`；仍相同按文档序（靠上/靠左的格优先）。编辑器批量设置会把同一组 attrs 写到选区内的每一格，因此常规操作呈现统一边框。透明度只影响颜色通道，不参与宽度/样式冲突比较。

**文字颜色不透明**：`textStyle.color` 保持 6 位 HEX，不增加 alpha；文字透明度会直接损害可读性与对比度，"透明度"只落在文字背景、单元格底色与边框上。深色主题下的对比度由主题/渲染约定负责，合同不新增约束。

## 块级对齐与缩进

`paragraph` 与 `heading` 可选块级排版 attrs（P2-T029）：`align` 取 `left` / `center` / `right` / `justify`，`indent` 取整数 1..6 档。缺省即 `left` 与“无缩进”；`indent: 0` 不是合法压缩表示（省略才是），避免同一语义有两种持久形态。KDoc 只保存档位，不保存像素、缩进单位或 CSS：消费者把第 n 档渲染为固定步长（本仓库编辑器取 `2em × n`），档位到视觉的映射属于渲染约定，不进入合同。对齐/缩进只作用于段落与标题自身的排版，不改变块所属容器、列表层级或表格结构；`codeBlock`、列表、表格、引用等块没有这两个 attrs。

link 的结构白名单为小写 `http://`、`https://`、`mailto:` 或 `#块ID`，拒绝协议相对地址、javascript/data、空白、尖括号、双引号和反斜线。空白按 [ECMA-262 WhiteSpace + LineTerminator 的精确集合](https://tc39.es/ecma262/#sec-white-space)写成显式字符类：ECMA-262 的 `\s` 与 Go RE2 的 `\s` 定义不同（如 U+00A0），显式集合让 Ajv（ECMA）与 Go（RE2）行为一致；对 Ajv 的接受语言逐字符等价，不改变合同。该检查不是完整 URL 可达性、跳转/下载安全或授权验证；后续链接消费者仍需按用途解析并安全渲染。跨文档内部引用使用 documentRef，不持久化站点路由 URL。

Embed 首批白名单为 `youtube`（11 位字母/数字/`_`/`-` 的资源 ID）和 `vimeo`（1..12 位正十进制数字的字符串 ID）。这是本 Schema 任务落实的最小受控模型，此前 ADR 未指定供应商。只保存 provider + resourceId，不接受 URL、iframe、HTML、脚本、任意参数；后续 Renderer 需从受控映射生成目标并应用嵌入策略，Schema 不证明外部资源可用或有访问权。扩展白名单须显式更新合同与验证。

不存在 html/rawHTML/通用扩展节点，不能把任意 HTML 当作结构。text 和 codeBlock 可保存字面量 `<script>` 等普通文字；Renderer 必须转义文字，不能将其交给 innerHTML。这里未实现 Renderer，也未证明运行时防注入。

## 引用、修订与素材解析

- 所有实体引用使用上述 ID 词法，不能用 URL 替代。documentRef 的 `blockId` 是目标 Document 内的块定位；operationId 是 API 定义中的精确操作标识，不是平台端点或产品版本。API 是 Project 独立来源，不套用文档/FAQ 编校流程；此 Schema 不嵌入 OpenAPI 内容。
- snippetRef 使用 `{ "snippetId": "snippet-1", "revision": 3 }`，revision 是精确正整数修订号，拒绝省略、字符串、latest、范围和小数。服务必须验证该修订确属目标 Snippet、已批准且调用者有权使用；客户端不能通过 `approved: true` 声明批准。新修订不改写旧引用；显式升级仅改消费者 WorkingCopy 并重新提审（ADR-001 / 004）。
- image / attachment 保存 assetId，禁止 src/url/assetVersionId。KDoc 表达素材 identity；image 的 altText **省略**表示采用解析时素材默认值，**空字符串**表示显式空覆写，**非空字符串**表示上下文覆写；null 非法。默认 AltText 不复制进 image。
- Publication 构建解析时，服务将 assetId 绑定具体 Asset 版本，并快照有效 AltText（引用覆写优先，否则解析时默认值）；替换素材、编辑默认值不能追写历史 Publication。精确版本及有效文本的 Manifest 字段由 P0-T007 定义，尚未交付，不能把 KDoc 当作已解析发布快照（ADR-001 / 003）。
- Schema 检查 ID 字段是否提供、字段类型和嵌套结构，不证明实体实际存在、归属/Locale 一致、已批准、无循环引用、引用权限、归档限制或发布资格；这些由后续业务校验负责。Document ID / Snippet 修订号 / API DefinitionRevision / 产品版本 / Publication 各自独立。

## 稳定 ID 与验证链路

同一块在保存、移动、修改、Adapter 往返时保留 ID，新块/复制块获得新 ID；不能按数组位置重建。JSON Schema 可强制 ID 存在及词法，不能比较跨保存稳定性或递归树中 ID 唯一性。[P0-T005](../../docs/issues/phase-0/P0-T005.md) 交付的共享 validator（TS 端 [scripts/kdoc-validator.mjs](../../scripts/kdoc-validator.mjs)，Go 端 `backend/internal/kdoc`）对同一 Schema 实现两层检查：结构层（Ajv strict / 同一 Schema 的封闭关键字子集解释器，含 `block`/`inline`/`mark` 等 oneOf 的分支判别降噪，错误带 JSON Pointer 路径）与语义补检层（仅在结构通过后报告整树重复块 ID 及其路径）。它不校验实体存在、归属、批准、权限或循环引用；跨保存稳定性与 Adapter 往返仍待消费者验证。

验证链路（从仓库根）：

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm test        # 含 go test ./... 与 TS/Go 对同一 fixture 矩阵的一致性断言
pnpm build       # go build ./...（backend 现有真实 Go 源码）
pnpm validate-contracts
```

诊断路径为 JSON Pointer，字段名中的 `~` 和 `/` 分别转义为 `~0` 和 `~1`。两端使用同一确定性排序：数字 token 优先，按整数值比较（字符串比较避免精度损失或溢出），同值按原 token 的 UTF-8 字节比较；其他 token 按 UTF-8 字节比较，短前缀优先。共享矩阵现有 157 条（含 `P2-T145` 增补的 14 条 Heading 编号属性与分栏块正反例及 `P2-T178` 增补的 16 条 `section` 与 `documentInclude` 正反例），含根/嵌套特殊字段名、Unicode、前导零、大整数及混合字段名回归；这只规定诊断行为，不扩大可接受的 KDoc 结构。

根 [kdoc-contract.mjs](../../scripts/kdoc-contract.mjs) 使用精确固定的 Ajv 8.17.1、[2020-12 实现](https://ajv.js.org/json-schema.html#draft-2020-12-breaking)及 strict 模式校验/编译正式 Schema，不启用类型转换、填默认值或删除属性；验证不改输入。[kdoc-validator.mjs](../../scripts/kdoc-validator.mjs) 运行共享 fixture 矩阵：四份基线 fixture 与 [cases.json](fixtures/cases.json) 登记的参数化正反例逐条断言精确结论与归一化错误；Go 端经 `go test ./...` 复算同一矩阵，TS 测试再逐条比对两端结论与错误一致。`cases/` 下未登记的文件会被拒绝（防孤儿内容）。

[valid.json](examples/valid.json) 与 [invalid.json](examples/invalid.json) 是 P0-T004 的最小正反样例；[fixtures/](fixtures/) 是 P0-T005 的完整矩阵，其中 [invalid-document.json](fixtures/invalid-document.json) 故意非法，拒绝才是成功。

P0-T006 已增加 [迁移边界约定](MIGRATION.md)：两端显式 current version=1，`migrate(vN → current)` 对合法 V1 无损复制、对不支持版本明确失败；当前非法结构沿用 validator 的精确诊断。成功输出不与输入共享可变容器，失败正文为 null。23 条共享迁移 fixture 与 103 条 validator fixture 共同覆盖版本边界、输入保护及诊断兼容；两端报告由根 test / validate-contracts 真实比较。

## V1-only 与 documentRef 语义（P3-T032）

按 [ADR-055](../../docs/adr/ADR-055-author-centric-document-links-and-excerpts.md)，KDoc 只有 [schema.json](schema.json) 这一种版本语言；P3-T017 的 `schema-v2.json`、`crossSiteDocumentRef` 块与 `crossSiteDocumentLink` mark 以及 Go/TS V2 生成物已删除。正文不保存 `siteId`、站点标题、slug、URL、Publication 或 Revision。

`documentRef` 仍使用 `{ documentId, blockId }`，但语义层要求 `blockId` 非空：它表达“引用另一文档的某个块/段落”，整篇文档卡片不再进入作者入口。结构 Schema 为兼容已存正文仍把 `blockId` 标为可选，`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap` Adapter 与 Go `backend/internal/kdoc` 在该层拒绝缺失；共享矩阵新增 `invalid-document-ref-missing-block.json` 固定这条规则。块 ID 唯一性与 `documentLink` occurrence 规则不变。

本目录仍是纯 JSON/说明，无 JS/TS 源码、子包或构建制品；validator 和 migration 在根 `scripts/`（TypeScript checkJs 检查的 MJS）与 `backend/`（Go），由根工具发现和调度。UI/Adapter、实际历史版本转换、业务授权/审批、Publication、OpenAPI、数据库 Migration、运行骨架与 CI 不属于已交付范围。

依据：[P0-T004](../../docs/issues/phase-0/P0-T004.md)、[P0-T005](../../docs/issues/phase-0/P0-T005.md)、[父计划](../../docs/plans/PHASE-0.md#p0-t004-定义-kdoc-v1-json-schema)、[ADR-001](../../docs/adr/ADR-001-kdoc-stable-contract.md)、[ADR-003](../../docs/adr/ADR-003-publication-manifest.md)、[ADR-004](../../docs/adr/ADR-004-working-copy-revision.md)、[ADR-008](../../docs/adr/ADR-008-openapi-first.md)。
