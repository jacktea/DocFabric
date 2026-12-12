# `@docfabric/kdoc-markdown` — 共享 KDoc → Markdown 语法核心

本包是 **TypeScript 侧唯一的 KDoc → Markdown 语法核心**，被读者端 `@docfabric/kdoc-renderer`（`/llms.txt`、单页 `.md`、阅读页「复制为 Markdown」）与编辑器源码 Diff `@docfabric/kdoc-diff`（`KdocDiffView` 的「源码」视图）共同复用。它只负责语法基元与容器块展开，不解析 KDoc、不读取宿主上下文、不依赖 DOM，也不产出最终导出制品。

正式合同仍是 [KDoc V1 Schema](../kdoc-schema/schema.json) 与 [Core OpenAPI](../../api/openapi.yaml)；服务端 Go `backend/internal/transfer/markdown` 仍是**导入导出（Word/PDF/ZIP 制品）的唯一权威实现**。

## 1. 包边界

| 层               | 位置                                            | 职责                                                                                                                                                                     |
| ---------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 语法核心（本包） | `packages/kdoc-markdown/src/`                   | Markdown 转义/围栏/缩进/mark 顺序；`callout`/`details`/`tabs`/`steps` 容器展开；`underline` 自然降级                                                                     |
| 读者端序列化     | `packages/kdoc-renderer/src/markdown.ts`        | 解析宿主上下文（图片/附件/Snippet/文档引用/API/嵌入）、标题编号、excerpt 展开；调用本包输出读者 Markdown                                                                 |
| 编辑器源码 Diff  | `packages/kdoc-diff/src/core/kdocToMarkdown.ts` | 确定性源码视图（未解析引用显示为 `kdoc://`/`::snippet[...]` 等）、块元数据注释；五个容器构造复用本包，输出与读者端逐字节一致                                             |
| 导出权威实现     | `backend/internal/transfer/markdown`            | 同步 Markdown / Word / Typst PDF / 整库 ZIP 的唯一序列化路径；遵守 [ADR-061](../../docs/adr/ADR-061-document-import-export-and-typst-publishing.md) 的静态降级与告警规则 |
| v1.2 占位        | `packages/site-sdk`、`packages/theme-default`   | 站点 Context Help SDK 与默认主题的规划目录；只有边界 README，无实现                                                                                                      |

## 2. 已收口的共享语法

| KDoc 结构         | 规范 Markdown 形态                                        | 说明                                                                                                |
| ----------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `callout`         | `> [!NOTE]`/`[!TIP]`/`[!WARNING]`/`[!CAUTION]` + 引用正文 | `info→NOTE`、`tip→TIP`、`warning→WARNING`、`danger→CAUTION`；不附加本地化标签，保证两个包逐字节一致 |
| `details`         | `> **summary**` + `> ` 引用正文                           | 静态展开；summary 空白时使用界面语种兜底（zh「详情」/ en「Details」）                               |
| `tabs`/`tab`      | 每个 Tab 展开为 `#### label` 小节                         | 导出/阅读不做交互，顺序静态展开                                                                     |
| `steps`/`step`    | 普通有序列表 `1. `，步骤间空行                            | 与读者端一致，不再使用 `:::steps` 私有围栏                                                          |
| `underline`       | 自然降级为作者文本                                        | Markdown 无原生下划线；禁止注入 `<u>`（读者端与源码 Diff 一致）                                     |
| inline marks      | `**`/`*`/`~~`/反引号/`==`                                 | 共用 `MARK_ORDER`；`code` 的围栏按最长反引号 run 升长                                               |
| 表格              | GFM 表格 + `\|` 转义                                      | 共享 `escapeTableCellPipes`                                                                         |
| 代码/数学/Mermaid | ` ```lang ` / `$$…$$` / ` ```mermaid `                    | 共享 `codeFenceFor`                                                                                 |

未列入上表的块（标题编号、图片/附件解析、Snippet/文档引用、excerpt、API/Embed、columns、源码 Diff 元数据）仍由各自包按宿主职责处理；本包不复制这些业务语义。

## 3. 与后端 `transfer/markdown` 的规则边界

- 服务端是**唯一产出正式导出制品**的代码路径，前端不生成「最终导出文件」。
- 两端对同一 KDoc 结构产出不同 Markdown 时，**以正式合同 + 服务端实现 + 其单元测试为准**；本包是读者端/源码 Diff 的共享语法实现，不反向定义导出契约。
- 服务端必须覆盖 KDoc V1 全部 20 类顶层块与全部 inline marks，并遵守 ADR-061 D3/D4：`snippetRef` 展开精确已批准修订、`documentRef` 无权时中性占位、`tabs`/`details` 静态展开、`documentLink` 在导出集合内重写为相对路径。
- 规范化文件名、目录对称与同层去重（` (2)` 后缀）、空目录剪枝都是服务端导出器的职责，不在本包实现。
- 本包不承诺任何 KDoc Schema 扩展；修改 KDoc V1 需要独立 ADR 与合同变更。

## 4. 对齐验证

- `packages/kdoc-markdown/tests/containers.test.ts`：钉住五个容器构造与语法基元的期望输出。
- `packages/kdoc-diff/tests/markdownAlignment.test.ts`：同一 KDoc 输入分别经 `renderKdocToMarkdown` 与 `kdocToMarkdown` 序列化，断言 `callout`/`details`/`tabs`/`steps`/`underline` **逐字节一致**（含 `includeBlockIds` 时仅多出源码元数据注释）。
- 读者端既有 `packages/kdoc-renderer/tests/markdown.test.ts` 保持原断言不变，证明收口未改变对外 Markdown 语义。
