# KDoc / Markdown 规范边界

本目录没有可执行转换实现，也没有 package 元数据；它是 **KDoc ↔ Markdown 规范语法对齐边界的说明文档**，用于固定"哪一端是权威实现、哪一端只是同一语法的展示/参考实现"。

正式合同：[KDoc V1 Schema](../kdoc-schema/schema.json) 与 [Core OpenAPI](../../api/openapi.yaml)。语法边界变更以这两份合同为准，不以本文件为准。

## 1. 权威实现与服务端边界

- **导入导出的权威实现是服务端 Go**：`backend/internal/transfer/markdown`（`P2-T104` 交付）。
- **服务端是唯一产出正式导出制品的代码路径**：`exportDocument`（同步 Markdown / Word）与整库 ZIP 导出都由它序列化，结果进入 HTTP 字节流或 RustFS 制品后由 Core 鉴权下载；前端不生成"最终导出文件"。
- 服务端实现必须覆盖 KDoc V1 全部 20 类顶层块与全部 inline marks，并遵守 [ADR-061](../../docs/adr/ADR-061-document-import-export-and-typst-publishing.md) D3/D4 的静态降级与告警规则（`snippetRef` 展开精确已批准修订、`documentRef` 无权时中性占位、`tabs`/`details` 静态展开、`documentLink` 在导出集合内重写为相对路径）。
- 规范化文件名、目录对称与同层去重（` (2)` 后缀）、空目录剪枝都是服务端导出器的职责，不在本目录实现。

## 2. 前端参考实现的定位

- `packages/kdoc-editor/src/core/kdocToMarkdown.ts` 仍是**编辑器侧参考实现**：服务端开发者对照它理解既有语法习惯（标题层级、列表标记、Callout 的 GFM Alert 写法、代码围栏语言标注、表格 GFM 输出、`$$…$$` / `$…$` 数学标记）。
- 它不是导出制品来源，也不参与导出契约校验；`P2-T104` 不得通过调用前端代码或复制其运行时来"实现"服务端导出。
- 差异处理规则：当两端对同一 KDoc 结构产出不同 Markdown 时，**以正式合同 + 服务端实现 + 其单元测试为准**；前端若需要跟随，另立任务修改 `kdoc-editor` 与其测试，不在导出任务中顺手改编辑器行为。

## 3. 规范语法对齐清单（服务端必须与前端一致的部分）

| KDoc 结构                             | 规范 Markdown 形态                                       | 说明                                                            |
| ------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `heading` 1–6                         | `#` ～ `######`                                          | 层级不偏移；整库导出由服务端按树深度另行偏置，不改变单篇语法    |
| 段落与 `align`/`indent`               | 标准段落                                                 | Markdown 无对齐语义时自然降级，不改写文本                       |
| `bold`/`italic`/`strike`/`code`       | `**`/`*`/`~~`/反引号                                     | 嵌套顺序沿用前端既有写法                                        |
| `underline`/`highlight`/`textStyle`   | 规范标注或自然降级                                       | Markdown 无原生下划线/颜色；降级必须记入告警而不是静默丢弃      |
| `bulletList`/`orderedList`/`taskList` | `- `/ `1. `/ `- [x] `                                    | 保留嵌套与 `start`；任务项使用 GFM 复选框                       |
| `blockquote`                          | `> ` 嵌套                                                | —                                                               |
| `codeBlock`                           | ` ```lang ` 围栏                                         | 语言标注保持原值                                                |
| `divider`                             | `---`                                                    | —                                                               |
| `table`                               | GFM 表格                                                 | 合并单元格无法表达时降级并记 `table_merged_cells_flattened`     |
| `callout`                             | GFM Alert `> [!NOTE]`/`[!TIP]`/`[!WARNING]`/`[!CAUTION]` | info→NOTE、tip→TIP、warning→WARNING、danger→CAUTION             |
| `steps`/`step`                        | 规范编号小节                                             | 与前端参考实现保持同形                                          |
| `tabs`/`tab`                          | 顺序展开（带标签小标题）                                 | 导出不做交互，静态展开                                          |
| `details`                             | 展开摘要 + 正文                                          | 导出强制展开                                                    |
| `image`                               | `![alt](./assets/<file>)`                                | 仅 `assetId` 引用；导出把素材写入 `assets/`，绝不输出外部 `src` |
| `attachment`                          | 链接/信息卡片描述                                        | 文件名与大小提示，不内嵌二进制                                  |
| `mathBlock`/`inlineMath`              | `$$…$$` / `$…$`                                          | 复杂宏在 Word/PDF 侧降级并告警，Markdown 保留源码               |
| `snippetRef`/`documentRef`            | 展开正文或中性占位                                       | 越权/缺失绝不泄露目标内容                                       |
| `documentLink`                        | 集合内相对 `.md` 路径；集合外保留作者文字                | 单篇导出退化为文内锚点或作者文字                                |
| `apiRef`/`embed`/`mention`            | 受控文本/链接摘要                                        | `embed` 只允许白名单外部 URL                                    |

## 4. 与导出契约的关系

- 语法边界的**可验证出口**是服务端 `backend/internal/transfer/...` 的单元测试（`P2-T104`），不是本目录。
- 导出 HTTP 契约（媒体类型、`Content-Disposition`、`X-DocFabric-Export-Warnings`、错误码）见 [api/PROTOCOL.md](../../api/PROTOCOL.md#p2-t103--文档导出与传输任务契约0880)；本目录不重复定义协议。
- 本文件不承诺任何 KDoc Schema 扩展；修改 KDoc V1 需要独立 ADR 与合同变更。
