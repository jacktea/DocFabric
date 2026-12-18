# PDF 导出链路鲁棒性增强与故障隔离规格（PDF Export Robustness）

- 状态：`Done`（Phase 1 `P2-T150` 与 Phase 2 `P2-T151` 已于本地分支 `codex/p2-t150-pdf-export-robustness` 完成自审收口） · Triage Label: `ready-for-agent`
- 日期：2026-12-18
- 关联批次与任务：`P2-E32`（[P2-T150](../issues/phase-2/P2-T150.md) · [P2-T151](../issues/phase-2/P2-T151.md)）
- 关联架构决策：[ADR-061](../adr/ADR-061-document-import-export-and-typst-publishing.md) · [ADR-008](../adr/ADR-008-openapi-first.md) · [ADR-010](../adr/ADR-010-effective-permissions.md) · [ADR-065](../adr/ADR-065-nested-container-blocks-authoring-and-export.md) · [ADR-067](../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)
- 上游功能规格：[document-import-export-spec.md](document-import-export-spec.md)
- 触发背景：2026-12-18 线上空间 `s_06h74j97bcksrgq7`（220 篇文档）整库 PDF 导出（`trj_06h8gxyfxngbmckw`）因单篇文档 `d_06h74vevtpq5kk01` 中引用块 `b_imp_47` 段落末尾残留 `hardBreak`（`\\ \n` 经 `strings.TrimSpace` 后与 `]` 粘连成 `\]`），导致 Typst 在 `main.typ:13096:9` 报错 `unclosed delimiter`，致使整库 PDF 导出瘫痪（同一空间 DOCX 导出成功）。

---

## Problem Statement

通过对 `backend/internal/transfer/typst/`（`generator.go`、`compiler.go`、`template.typ`、`math.go`）及 `backend/internal/worker/transfer_jobs.go` 的代码走查，当前 PDF 导出链路存在 5 类结构性脆弱点，使“任意 1 篇文档 / 1 个冷门格式组合 / 1 张畸形资源”即可导致整库 PDF 导出全量失败：

1. **上下文敏感的 Typst Markup 裸字符串拼接与容器闭合不统一**
   - `generator.go` 大量采用 `fmt.Fprintf(..., "[%s]", strings.TrimSpace(...))` 拼装容器体。Typst Markup 对 `[`、`]`、`\`、`#`、`$`、`<`、`>` 与行首语法极度敏感，两个各自局部合法的规则交互即可破坏括号树。
   - 即便在 `blockquote` 将闭合调整为 `\n]` 并将换行切为 `#linebreak();` 后，`writeTaskList`、`writeTable`（表头与单元格输出）仍沿用无换行 `[%s]` 拼接；同时 `escapeTypstMarkup` 未转义 `.`，段落或容器首行出现 `"1. 文本"` 时仍会被 Typst 解析为有序列表。
2. **现存表格、标签索引与深嵌套边界隐患**
   - `writeTable` 未裁剪跨出 `table.header` 边界的 `rowspan`（`tableHeader` 单元格跨入正文行会直接触发 Typst `0.15.1` 编译报错），也未截断因前序 `rowspan` 占格导致的 `colspan` 网格碰撞。
   - `isLabelledBlockType` 漏掉了 `columns`（但 `writeBlock` 会为 `columns` 发出 anchor），且 `collectDirectBlockIDs` 会收集 `columns` 中被忽略的非 `column` 子块 ID，造成 `directBlock` 预索引与实际 `<blk-...>` 标签不一致，存在悬空引用风险。
   - `NormalizeKDocNesting` 目前仅在导入路径调用；历史脏数据或经 `snippetRef`/`documentRef` 展开后的多层嵌套可能超过 3 层，在 Typst 触发深度布局/递归异常；`template.typ` 的 `df-figure` 对 `avail.width` 也缺少最小宽度下限保护。
3. **普通图片、Mermaid 与封面图缺少生成前二进制与格式预检**
   - 当前仅 `drawingBlock` 对 SVG/PNG 做了预检。`prepareSandboxAsset` 对普通 `image`、`MermaidRenders`、`coverLogoPath` 与 `coverImagePath` 缺少统一的字节魔数与解码校验：WebP 转码失败时甚至静默放行损坏原始字节给 Typst，且对 PNG/JPEG/GIF/SVG 无完整性校验，也未拦截 Typst `0.15.1` 不支持的 AVIF/BMP/ICO/TIFF/HEIC 或扩展名与实际魔数不符的文件。
4. **单体 `main.typ` 编译无爆炸半径隔离、无共享沙箱降级且存在无效重试**
   - 整库全部文档正文直接拼进单个 `main.typ`，任意 1 篇文档的语法边界、损坏图片/SVG、第三方 `@preview/mitex` 运行时报错或损坏封面图都会让整库导出直接失败 `EXPORT_RENDER_FAILED`。
   - `Compiler.Compile` 每次调用都会新建沙箱目录并全量重写所有素材与附件；缺少编译期故障定位与降级机制。同时，`worker/transfer_jobs.go` 的 `classifyTransferError` 默认将渲染失败视为 `retryable = true`，导致确定性编译错误在 Worker 上空跑 `max_attempts = 3` 次浪费算力。
5. **缺少组合 Fuzz 与真实编译属性门禁**
   - `typst_test.go` 依赖手工构造的 fixture，无法穷举 KDoc 20+ 块类型、行内 Marks 叠加、容器多层嵌套与边界字符组合（如嵌套表格单元格内的列表/引用块 + 尾部 `hardBreak` + 行首数字序列）。

---

## Solution

在不推翻 [ADR-061](../adr/ADR-061-document-import-export-and-typst-publishing.md)、不新增基础设施与容器、不修改数据库迁移、不破坏 `docfabric-server` 零 shell distroless 安全边界，且严格守住 `ADR-010` 权限裁剪、单 Locale/已批准修订隔离和作者界面零内部技术术语暴露的前提下，建设四层防御体系：

```text
Phase 1（P2-T150）— 零契约生成加固与质量门禁
├─ 1. 安全容器闭合原语 + 修复表格/标签/行首/深嵌套现存 Bug
├─ 2. 普通图片/Mermaid/封面图前置魔数与解码校验 + ErrRenderFailed 不重试
└─ 3. 词法/括号/防注入不变式扫描器 + Go 原生 FuzzTypstGenerate + 多文档真编译属性测试
   ▼
Phase 2（P2-T151）— 契约同步、分文档隔离与故障注入闭环
├─ 4. OpenAPI 引擎中立告警枚举 (render_block_degraded / render_document_degraded) + 全栈同步
├─ 5. 按文档拆分为 docs/<idx>_<id>.typ（统一 --root 绝对路径，树骨架与集中 #pdf.attach 留 main.typ）
└─ 6. 共享沙箱 compileSession + Step 0 空壳预检 + 完整栈帧 / 带 probe_stubs.typ 的安全二分
      -> O(1) 行号映射块级降级 -> 文档级纯文本安全降级 + 熔断上限 + 220+ 篇大空间故障注入验收
```

---

## User Stories

1. 作为正在导出数百篇文档知识库为整本 PDF 手册的编辑或管理员，我希望即使库中个别文档存在极端公式、损坏图片或冷门排版嵌套，系统也能自动降级局部故障节点并成功交付完整 PDF 手册，而不是因单点故障令整库导出彻底失败。
2. 作为查看导出任务结果的作者，我希望当某篇文档或局部块发生兼容降级时，能在任务详情和告警提示中看到清晰、可理解的业务语言提示及受影响文档清单，且界面与导出卡片中不出现 `Typst`、`AST`、`S3` 等底层技术词汇。
3. 作为在段落末尾刻意通过 `Shift+Enter` 保留换行空行的作者，我希望导出 PDF 保持与编辑器和 Word 一致的换行留白视觉效果，而不是被后台静默删除段尾换行。
4. 作为使用受控权限空间的成员或管理员，我希望整库 PDF 导出在降级与探测过程中依然严格遵守实时有效权限裁剪：无权文档、`documentRef` 无权目标及未批准/缺失语种文档绝不因降级或标签占位而泄露标题、ID 或正文片段。
5. 作为导出已批准（`approved`）修订手稿的管理员，我希望任何自动降级只发生在“同一文档、同一版本、同一语种”的表现层安全降级内，绝不悄然回退为草稿内容或其他语言版本。
6. 作为在文档中嵌入或上传了损坏、截断或非标准格式图片/封面图的作者，我希望无效图片在导出生成前就被识别并安全降级为“图片不可用”占位卡片（封面图不可用时优雅省略），而不会导致整份 PDF 编译崩溃。
7. 作为在文档中添加跨文档链接（`documentLink`）和页内锚点跳转的作者，我希望即使目标文档中某个块或整篇文档被降级为简化展示，引用它的文档依然能够顺利编译且链接保持可跳转（不发生悬空标签错误）。
8. 作为使用附件（`attachment`）和复杂合并单元格表格的作者，我希望不会因为首篇引用附件的文档被降级而丢失全书嵌入附件，也不会因跨表头行合并或列合并碰撞导致整库编译中断。
9. 作为平台运维与系统管理员，我希望遇到确定性排版渲染错误时 Worker 能够一次识别并走完有界降级或立即终结，而不是无意义地空跑 3 次完整编译重试并撑爆沙箱磁盘 I/O 或超时租约。
10. 作为平台架构师，我希望当一次整库导出出现大量损坏文档（超出合理局部故障熔断阈值）时，系统能够判别为系统性异常并明确报错失败，而不是静默产出一本大面积退化为纯文本的伪成功 PDF。
11. 作为质量工程师，我希望本地与 CI 具备词法不变式扫描器、Go 原生 `FuzzTypstGenerate` 以及覆盖多块混合的确定性真实 `typst compile` 属性测试，在合入前自动捕获任何语法拼接或布局退化漏洞。

---

## Implementation Decisions

### Phase 1（P2-T150）：安全生成加固、媒体预检、不重试与 Fuzz 门禁

1. **安全容器闭合原语与字符归一化边界**
   - 在 `backend/internal/transfer/typst/generator.go` 引入并强制使用统一的容器闭合辅助原语（如 `writeBracketBlock`），彻底替代散落各处的 `fmt.Fprintf(..., "[%s]", strings.TrimSpace(...))`，覆盖 `blockquote`、`callout`、`steps`、`tabs`、`details`、`documentRef`、`columns`、`writeList`、`writeTaskList` 与 `writeTable`（含 `table.cell` 与普通单元格）。
   - 容器原语保证：自动处理前后换行隔离（`[\n...\n]`）并校验闭合边界不变量（输出到 `[...]` 内的正文不得以奇数个 `\` 结尾）。
   - 保持行内换行统一输出 `#linebreak();`，**明确不删除合法的段落末尾 `hardBreak`**，确保作者通过 `Shift+Enter` 编排的段落末尾留白与编辑器/Word 渲染一致。导出侧归一化仅清理无视觉语义的非法控制字符（`\x00`–`\x1f` 除 `\t`、`\n` 之外字符及非法 UTF-8 序列）。
   - 在 `escapeTypstMarkup` 中消除行首误触发 Typst 列表语法的风险（对 `.` 做可靠转义或针对行首 `数字 + . + 空格` 场景转义），避免正文 `"1. 文本"` 在容器或段落首行触发非预期有序列表解析。

2. **现存表格、标签与深嵌套隐患修复**
   - **表格边界防御（`writeTable`）**：
     - 当 `tableHeader` 行的单元格 `rowspan` 超出 `headerRowCount - rIdx` 时强制裁剪到表头区末尾，防止 `table.header` 跨入正文行触发 Typst `0.15.1` 编译报错；
     - 在布局占位计算与输出循环中，若某单元格 `colspan` 向右延伸碰到已被上一行 `rowspan` 占据的网格单元，立即截断该 `colspan` 至可用连续列宽，避免 Typst 网格碰撞错误。
   - **标签预索引一致性**：
     - 将 `"columns"` 补入 `isLabelledBlockType`，与 `writeBlock` 的 `emitBlockAnchor` 行为保持 100% 一致；
     - 使 `collectDirectBlockIDs` 仅收录渲染路径实际会输出锚点的块（跳过 `columns` 下非 `column` 异常子块及被剪枝的空节点），消除 `directBlock` 与实际发出 `<blk-...>` 之间的偏差。
   - **导出期内存态嵌套防御与模板宽度保护**：
     - 在导出渲染前的内存构造阶段对可能源自历史脏数据或经 `snippetRef`/`documentRef` 展开后产生的超深嵌套容器执行有界展平保护（仅作用于本次导出内存模型，绝不回写修改数据库中的源文档或修订）；
     - 在 `backend/internal/transfer/typst/template.typ` 的 `df-figure` 对 `avail.width` 增加安全下限保护（例如 `calc.max(24pt, ...)`），防止极窄多栏或深度嵌套单元格内计算负宽度或零宽框导致布局报错。

3. **普通图片、Mermaid 与封面图生成前二进制与格式预检**
   - 将 `prepareSandboxAsset` 升级为统一、严格的媒体预检与清洗入口，覆盖全部 `bundle.Assets`（`image`）、`MermaidRenders`、`CoverLogoAsset` 与 `CoverImageAsset`：
     - 基于实际文件字节魔数嗅探真实 MIME/类型，拒绝不受 Typst `0.15.1` 支持的格式（如 AVIF、BMP、ICO、TIFF、HEIC）；
     - 对 PNG/JPEG/GIF 执行标准库 `image.DecodeConfig` 校验（确保头合法且宽高均 `> 0`）；
     - 对 WebP 执行 `webp.Decode` 并重编码为 PNG（**解码或编码失败时明确判定资源不可用，严禁静默把损坏原始字节放行给 Typst**）；
     - 对 SVG 复用 `transfer.IsWellFormedSVG`（或严格 XML 根 `<svg>` 与闭合结构校验）；
     - 确保写入沙箱的相对路径扩展名与真实检测格式一致，修正“扩展名与实际魔数不符”导致的解析报错。
   - 预检失败时：普通 `image` 在生成期即降级为既有 `#df-card` 占位并写入 `ExportWarningImageUnavailable`（`image_unavailable`）；封面 Logo 或封面图预检失败时跳过该封面元素输出并写入 `image_unavailable`。全过程零 OpenAPI 契约变更，直接拦截大量媒体类编译崩塌。

4. **Worker 确定性渲染失败不重试**
   - 在 `backend/internal/transfer/typst` 定义确定性渲染失败哨兵错误 `ErrRenderFailed`（与瞬态 `ErrCompileTimeout` 及环境缺失 `ErrRendererUnavailable` 严格区分）。
   - 更新 `backend/internal/worker/transfer_jobs.go` 的 `classifyTransferError`：对 `errors.Is(err, typst.ErrRenderFailed)` 返回 `ErrorCodeRenderFailed` 与 **`retryable = false`**，消除确定性编译错误在 Worker 队列上无效空跑 `max_attempts = 3` 次的资源浪费。

5. **轻量级 Typst 词法 / 定界符 / 防注入不变式校验器**
   - 在 `backend/internal/transfer/typst` 测试套件中实现确定性词法扫描器（单次扫描 `< 1ms`），验证生成的 Typst 源码满足基础语法与安全不变式：
     - 跳过字符串字面量 `"..."`、注释与 `#raw(...)` 内容后，`[` / `]` 与 `(` / `)` 严格配对闭合；
     - 所有双引号字符串字面量与 `<label>` 均完整闭合；
     - 不存在 `\\` 误转义导致的尾部孤立 `\` 紧邻 `]`；
     - 正文字符中不存在未转义的 `#import` / `#include` / `#eval` 等注入指令。

6. **Go 原生 Fuzz 测试（`FuzzTypstGenerate`）**
   - 基于 `testing.F` 从输入字节流确定性构造合法但高度多样化的 KDoc 树与跨文档引用场景：
     - 覆盖全部 20+ 类块（`paragraph`、`heading` 1–6、`blockquote`、`callout`、`steps`、`tabs`、`details`、`columns`/`column`、`bulletList`、`orderedList`、`taskList`、`table` 含 `colspan`/`rowspan`/表头/空单元格、`codeBlock`、`mathBlock`、`mermaidBlock`、`image`、`drawingBlock`、`attachment`、`snippetRef`、`documentRef`、`apiRef`、`embed`、`divider`）；
     - 覆盖全行内节点（`text`、`hardBreak` 置首/中/尾、`inlineMath`、`mention`）与全 Marks（`bold`/`italic`/`underline`/`strike`/`code`/`highlight`/`textStyle`/`link`/`documentLink`）任意叠加，注入 `\`、`[`、`]`、`#`、`$`、`@`、`<`、`>`、`*`、`_`、`` ` ``、`1. `、`//`、`/*`、`""`、换行、控制字符与 Unicode/Emoji；
     - 覆盖合法多层交叉嵌套组合。
   - 断言对任意合法生成树：`Generate()` 绝不 panic，且生成的全部 Typst 源码文件必须 100% 通过词法/定界符/防注入不变式校验。将 Fuzz 命中的历史/新边界用例固化进回归单测集。

7. **确定性种子真实 `typst compile` 属性测试**
   - 针对词法扫描器无法捕获的语义/布局级问题（`mitex` 运行时报错、跨表头 `rowspan`、布局宽度收窄不收敛、真实交叉 `<label>` 引用），新增基于固定随机种子的真实 `typst compile` 属性测试：
     - 单次构造 30～50 篇多组合随机文档合编 1 份多文档 PDF，覆盖复杂合并表、公式、图/画板、段尾 `hardBreak`、行首 `1. ` 与跨文档链接；
     - 断言真实 `typst compile` 成功输出合法 `%PDF-`；环境未安装 `typst` 时沿用仓库既有 `t.Skip` 逻辑，在 CI / worker 容器环境实测执行。

---

### Phase 2（P2-T151）：契约同步、分文档隔离、共享沙箱降级与故障注入验收

8. **引擎中立契约与作者界面术语隔离（遵循 ADR-008 与 `AGENTS.md`）**
   - 在 `api/openapi.yaml` 的 `ExportWarningCode`（同步 `x-enum-varnames`）向后兼容增量新增 2 个引擎中立枚举值（**禁止使用 `typst_*` 命名**）：
     - `render_block_degraded`（`x-enum-varname`: `ExportWarningRenderBlockDegraded`）——文档内部分高风险内容块在 PDF 排版生成期间因兼容问题被简化降级展示；
     - `render_document_degraded`（`x-enum-varname`: `ExportWarningRenderDocumentDegraded`）——文档正文在 PDF 排版生成期间因兼容问题降级为纯文本安全展示。
   - **不修改 `PdfOptions` 契约**：`PdfOptions` 维持纯表现层选项定义（不对外暴露 `strictMode`）；`StrictMode bool` 仅保留为 Go 内部 `typst.Options` 字段供 CI / Fuzz / 回归测试强制零降级验证使用。本次**零数据库迁移变更**。
   - **兼容 `ExportBundle.AddWarning` 合并语义与防泄露**：`ExportBundle.AddWarning` 按 `code` 合并同一导出中的告警并仅保留首条 `message`。因此 `ExportWarning.message` 必须使用面向作者的通用摘要（严禁拼接底层编译堆栈、沙箱文件路径或未授权文档标题），精确的 `documentId`、`blockIdx` 与编译器诊断详情仅写入 Worker 结构化日志 `slog.Warn`。
   - **全栈同步清单**：
     - `api/openapi.yaml`、`api/fixtures/cases.json`；
     - Go & TS 生成契约：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`；
     - Admin-Web 校验与中文标签：`apps/admin-web/src/services/transferService.ts`（`KNOWN_EXPORT_WARNING_CODES`）与 `apps/admin-web/src/components/transfer/transferLabels.ts`（`exportWarningLabel` 穷尽 `switch`：例如 `"部分内容块因 PDF 排版兼容问题已简化展示"`、`"部分文档正文因 PDF 排版兼容问题已降级为纯文本展示"`，严禁出现 `Typst`/`AST`/`Schema` 等内部术语）及对应单元测试。

9. **按文档拆分源码文件、统一 `--root` 路径与树骨架集中化**
   - `Generate` 将每篇文档正文内容输出为 `SourcePackage.Files` 中的独立文件 `docs/<idx>_<sanitizedDocId>.typ`（记录顶层块行号区间映射 `lineRange -> blockIdx` 供 O(1) 块级故障定位）。
   - 每个 `docs/*.typ` 顶部显式声明 `#import "/template.typ": *`，并在该文档用到公式时显式 `#import "@preview/mitex:0.2.7": mitex, mi`（因为 Typst `#include` 不继承调用方作用域的 `#import`）。
   - **统一 `--root` 根绝对路径**：模板导入与所有媒体/附件引用统一采用以 `/` 开头的沙箱根路径（`"/template.typ"`、`"/assets/..."`、`"/attachments/..."`），消除根级 `template.typ` 与子目录 `docs/*.typ` 的路径解析基准撕裂。
   - **树骨架与 `#pdf.attach` 集中留存 `main.typ`**：
     - 空间 `folder` 标题、文档间 `#pagebreak(weak: true)`、文档级 `#heading(level: depth)` 与 `<doc-...>` 标签继续由 `main.typ` 按树顺序生成，随后以 `#include "/docs/<idx>_<sanitizedDocId>.typ"` 引入文档正文，保证任一文档正文降级绝不破坏目录层级、连续章节编号和 `<doc-...>` 锚点；
     - 全库去重后的 `#pdf.attach(...)` 统一提升到 `main.typ` 顶层输出，避免首篇引用附件的文档降级后导致整书丢失附件。
   - **测试平滑迁移**：为 `SourcePackage` 提供结构化文档索引（如 `DocFiles`）与组合读取 helper（如 `CombinedTypst() string`），平滑适配 `typst_test.go`、`nested_matrix_test.go`、`numbering_columns_test.go` 中既有的 `MainTypst` 源码断言。

10. **共享沙箱 `compileSession`、跨文档 Label Stub 与有界分级降级**
    - **共享沙箱与单一总预算**：
      - 引入覆盖单次 `ExportPDF` 生命周期的 `compileSession`：模板、静态素材、附件与初始 `docs/*.typ` 仅写入同一个临时沙箱目录一次；后续探测、二分与降级仅原地覆写轻量的 `probe.typ`、`main.typ` 或单个目标 `docs/*.typ`，杜绝百 MB 级重复磁盘写。
      - `ExportPDF` 顶层统一以 `c.cfg.Timeout`（默认 `5m`，受 `DOCFABRIC_EXPORT_TIMEOUT` 配置）建立总 deadline 上下文覆盖 Fast + Fallback + 终版编译；禁止在降级循环中每次重新套用 5 分钟超时导致超越 Worker `15m` 租约。
    - **Fast Path**：
      - 执行一次全库 `typst compile`，成功则直接返回，**零额外耗时**。
      - 若返回 `ErrRendererUnavailable` 或 `ErrCompileTimeout`，**绝不进入 Fallback**（超时代表整体规模/环境问题而非单篇语法故障，二分探测只会雪上加霜）。
      - 若 `opts.StrictMode == true`，直接返回 `ErrRenderFailed`（`retryable=false`）。
    - **Fallback Step 0（空壳预检）**：
      - 构造仅包含模板、封面与空目录（不含任何 `#include "/docs/..."`）的空壳 `probe_shell.typ` 试编；
      - 若空壳失败且配置了 `cover-image` / `cover-logo`，先逐个剥离封面图片后重试空壳；若剥离后空壳通过，记入 `image_unavailable` 告警并继续；若空壳仍失败，判定为模板/字体/环境系统性故障，立即返回 `ErrRenderFailed`（`retryable=false`）。
    - **Fallback Step 1（完整 Stack Trace 定位 + 带 Stub 的安全二分隔离）**：
      - 保持 Typst 默认 `human` 诊断输出（不使用会丢帧的 `--diagnostic-format short`），扫描完整 stderr stack trace 提取所有命中的 `docs/*.typ` 与行号（穿透 `mitex` 或 `template.typ` 内部报错栈顶帧）；
      - 若存在未直接定位的坏文档，对剩余文档集执行二分排查；**每次子集或单文档试编必须生成并 `#include "/probe_stubs.typ"`**，为当前子集外全部文档/目录/块声明 `#metadata("stub") <doc-...>` / `<sec-...>` / `<blk-...>` 占位标签，彻底杜绝跨文档 `#link(<...>)` 触发 `missing label` 造成的“假阳性雪崩”。
    - **Fallback Step 2（单文档 O(1) 块级降级 → 文档级纯文本安全兜底）**：
      - 对锁定的坏文档，优先依据 stderr 行号与该文档 `lineRange -> blockIdx` 映射表 O(1) 精准定位报错顶层块；无法映射时按危害成本序（`mathBlock`/`inlineMath` → `image`/`drawingBlock`/`mermaidBlock` → `table` → 深层容器）最多 4 步试剥离，以单文档包裹页（含 `probe_stubs.typ`）验证编译是否通过；
      - 块级降级输出中性 `#df-card` 提示与安全纯文本摘要（走 `typstString` 免疫 Markup 错误），并**原位保留原块及全部嵌套子块的 `#metadata("blk") <blk-...>` 锚点**，写入 `render_block_degraded` 告警；
      - 若块级降级仍无法通过单文档试编，则对该文档执行**文档级纯文本安全渲染**：严格仅从权限裁剪后的 `ResolvedBlocks` 提取纯文本（对 `Unavailable` 块/引用只保留中性占位文本，绝不读取原始未授权输入），全部经 `typstString` 放入安全正文模板，并在文档标题下保留被全库引用的 `<blk-...>` 占位标签（`<doc-...>` 由 `main.typ` 骨架保持），写入 `render_document_degraded` 告警。
    - **Fallback Step 3（硬预算、熔断与终版整库编译）**：
      - **预算约束**：Fallback 阶段总预算 `min(remainingDeadline, 90s)`；单次试编子进程上限 `15s`；最大排查轮次 `16` 轮；
      - **坏文档熔断上限**：`maxDegradedDocs = min(20, max(5, totalDocs/10))`（单篇导出上限为 `1`）；一旦需要降级的文档数超出该上限，立即中止降级并返回 `ErrRenderFailed`（`EXPORT_RENDER_FAILED`，`retryable=false`），绝不交付大面积退化为纯文本的伪成功 PDF；
      - 使用更新后的 `docs/*.typ` 执行终版全库编译，将 PDF 与合并去重后的 `warnings` 交付返回；单篇 PDF 导出同样适用块级→文档级安全降级（受同套 `StrictMode` 与预算控制）。

---

## Testing Decisions

好测试只验证外部可观察行为、编译契约、权限与 Locale 不变量及有界降级行为，不把私有实现细节写死在断言中。本方案收敛为 **4 条测试接缝**：

1. **接缝 1 — Typst 生成器不变式与 Fuzz 接缝（`backend/internal/transfer/typst`）**
   - 验证所有容器闭合 helper、行首 `1. `、表格 `rowspan`/`colspan` 裁剪、`columns` 标签一致性、媒体魔数/解码预检与不可用降级；
   - 运行轻量级词法/定界符/防注入不变式扫描器与 `FuzzTypstGenerate`，覆盖全部 KDoc 块与边界组合，断言零 panic 与 100% 语法不变式成立。
2. **接缝 2 — 真实 `typst compile` 属性与故障注入/隔离降级接缝**
   - 确定性种子多文档（30～50 篇）真实编译属性测试输出合法 `%PDF-`（无 `typst` 二进制时 `t.Skip`，容器/CI 实测）；
   - 多故障注入套件验证：坏 `mitex` 运行时公式（绕过 `isSupportedMitexLatex` 白名单）、损坏图片/SVG、损坏封面图、跨文档 `#link(<blk-...>)` 指向被降级块或被降级文档、单篇坏文档不连累 219 篇正常文档、坏文档超过熔断阈值时终止失败（不产伪成功 PDF）、`StrictMode=true` 零容忍、以及降级全程零权限泄露/零替换 Locale/零用草稿替已批准版本。
3. **接缝 3 — OpenAPI 契约、Codegen 与 Admin-Web 告警映射接缝**
   - 校验新增枚举 `render_block_degraded` / `render_document_degraded` 在 `api/openapi.yaml`、`api/fixtures/cases.json`、`backend/internal/coreapi`、`packages/core-client`、`apps/admin-web/src/services/transferService.ts` 与 `transferLabels.ts` 全链路一致且作者侧中文标签零暴露内部引擎术语；
   - 验证 `PdfOptions` 未引入 `strictMode` 等非表现层字段。
4. **接缝 4 — Worker 异步 PDF 导出闭环接缝（`backend/internal/worker`）**
   - 验证 `ErrRenderFailed` 经 `classifyTransferError` 映射为 `EXPORT_RENDER_FAILED` + `retryable=false`（单次终结不触发 3 次空跑），`ErrCompileTimeout` 保持瞬态可重试策略，以及带降级 `warnings` 的导出任务成功落库、制品可鉴权下载且无泄露。

---

## Out of Scope / Deferred

1. **KDoc → JSON 由 `template.typ` 递归渲染（原 RFC Phase 3）**：列为 `Deferred / 暂不立项`。现有 `generator.go`（1,933 行）+ `template.typ`（682 行）已承担精确列宽、多级标题编号与三模板样式，迁移为 Typst 脚本解释全库 JSON 收益远低于递归限制与性能风险。
2. **清理段落末尾合法 `hardBreak`**：明确不做。避免破坏作者通过 `Shift+Enter` 制造的段尾换行排版意图与跨格式一致性。
3. **在 OpenAPI `PdfOptions` 暴露 `strictMode`**：明确不做。`PdfOptions` 维持纯表现层配置，严格校验开关仅内部测试使用。
4. **非 PDF 格式与数据库迁移**：不改动 DOCX / EPUB / Markdown 导出格式语义；不新增任何 PostgreSQL 迁移；不改动 `docfabric-server` 零 shell distroless 镜像；不涉及读者端公开站点导出。

---

## Task Breakdown

批次 `P2-E32` 收敛为 2 个高内聚、垂直闭环的 Issue（初始状态均为 `Planned` / triage: `ready-for-agent`，按顺序推进）：

| Issue | 阶段 | 职责摘要 | 前置依赖 |
| :--- | :--- | :--- | :--- |
| [P2-T150](../issues/phase-2/P2-T150.md) | Phase 1 | 安全生成原语收口、表格/标签/行首/嵌套 Bug 修复、媒体前置预检、`ErrRenderFailed` 不重试，以及词法不变式/`FuzzTypstGenerate`/确定性真编译属性门禁（零契约变更） | 无（基线依赖 [P2-T149](../issues/phase-2/P2-T149.md)） |
| [P2-T151](../issues/phase-2/P2-T151.md) | Phase 2 | OpenAPI 引擎中立枚举扩展与全栈同步、按文档拆分 `docs/*.typ`、共享沙箱 `compileSession` 与有界隔离降级引擎、220+ 篇大空间故障注入验收与批次收口 | [P2-T150](../issues/phase-2/P2-T150.md) |
