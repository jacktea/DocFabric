# 管理端文档导入导出（Markdown / Word `.docx` / Typst PDF）— 功能规格（Spec）

- 状态：**Implemented / Done — 已完成 `/grill-me` 拍板与 `/plan` 批准立项（2026-11-29），规划为阶段 1 `P2-E24`（`P2-T103`～`P2-T108`）与阶段 2 `P2-E25`（`P2-T109`～`P2-T113` + 2026-11-30 插入项 `P2-T114`）。阶段 1 `P2-E24`（`P2-T103`～`P2-T108`）已全数收口并完成真实栈联合验收与 `0065→0066` 升级演练。阶段 2 已完成五项：`P2-T109` 导入契约收口（OpenAPI `0.89.0` / 242 操作 / 790 cases / 1802 protocol cases，4 个导入端点、27 个 Schema、5 个导入错误码与 19 项降级告警分类、零迁移变更；`Done` / `self_review_passed`）、`P2-T110` 纯 Go 导入解析引擎（`goldmark` MD / 对称 ZIP 建树与防线 / OOXML `.docx` 解析；`Done` / `self_review_passed`）、`P2-T111` Core 两步预检/落盘与 Worker 批量 ZIP 建树（`Done` / `self_review_passed`，自审）、`P2-T112` Admin-Web 两步导入向导与文档 `KdocDiffView` 覆盖对比 UI（`Done` / `self_review_passed`，自审）以及 `P2-T114` 导出 PDF 排版调优、文内锚点跳转修复与模板 locale 文案（`Done` / `self_review_passed`，自审；仅余 `P2-T113`）；阶段 2 收口项 `P2-T113`（阶段 2 文档导入全闭环与双向往返真实栈联合验收）已完成（`Done` / `self_review_passed`，自审，连续两轮真实栈全绿；证据 [P2-T113.md](../issues/evidence/P2-T113.md)、机读报告 [P2-T113-report.json](../issues/evidence/P2-T113-report.json)），**管理端文档导入导出体系（阶段 1 `P2-E24` + 阶段 2 `P2-E25`）全部收口**。
- 关联决策：[ADR-061](../adr/ADR-061-document-import-export-and-typst-publishing.md)
- 实施计划：[document-import-export-plan.md](../plans/document-import-export-plan.md)
- 交付顺序：**阶段 1（`P2-E24`：底座 + 全格式导出闭环）→ 阶段 2（`P2-E25`：全格式导入闭环）**

---

## 1. 总体边界与产品不变量

1. **仅限管理端与 Document 实体**：本次导入导出严格限定在管理端（`apps/admin-web` + Core/Worker API），面向 Space 下的 `Document`（含 `DocumentVariant`）；不涉及读者端公开站点导出，不包含 FAQ 与 OpenAPI 定义。
2. **严守 KDoc V1 封闭合同**：导入产出的每一篇正文必须 100% 通过 `backend/internal/kdoc`（KDoc V1 Schema + 全树唯一稳定 `blockId` + `documentLink` occurrence 补检）；严禁引入任意 HTML、未知节点或外部图片 URL（`image` 节点仅允许 `assetId`）。
3. **编校与发布隔离**：导入新建或覆盖仅写入 `draft` 状态 `WorkingCopy`，**绝不自动提交审核、自动批准、改写既有不可变 `Revision` 或影响已激活站点 `Publication`**；在已有文档上导入覆盖必须校验 `If-Match` 乐观锁并发基线。
4. **权限实时裁剪与零泄露**：
   - 导入仅限 `Editor+`（`Editor` / `Admin`），`Viewer`/`Reviewer` 返回 `403`，Project 或所属 Space 归档时返回 `409 ARCHIVED` 并禁用入口；
   - 单篇导出允许所有对目标文档有读权限的成员（含 `Viewer` / `Reviewer`）；整库导出仅限 `Editor+`（防止只读成员一键批量拖库）；**已归档 Project / Space 允许导出**用于归档留存；
   - 整库导出按调用者实时有效 Space/Document 权限裁剪文档树，**无权访问的文档静默跳过且绝不出现在告警列表、目录页或跳过计数中**。
5. **零新增基础设施**：复用 PostgreSQL 17.2 + RustFS + Meilisearch；`docfabric-server` 保持零 shell distroless，Typst 与离线字体/`mitex` 仅内置于 `docfabric-worker`。

---

## 2. 导出能力规格（阶段 1：`P2-E24`）

### 2.1 三格式对称导出矩阵

| 导出范围 | Markdown | Word（`.docx`） | PDF（Typst） | 执行路径 |
| --- | --- | --- | --- | --- |
| **单篇文档**（当前草稿 / 已批准 / 指定历史 Revision） | 无图直出 `.md`；含图自动打包 `.zip`（`<name>.md` + `assets/`） | 单篇 `.docx`（原生 Heading 大纲 + OMML 基础公式） | 单篇出版级 `.pdf` | MD/Word：`server` 同步直出；PDF：`worker` 异步（前端短轮询自动下载） |
| **整库 / 子树**（整个 Space 或选定 `rootNodeId`） | 结构化 `.zip`（含相对图片与同包相对链接） | 结构化 `.zip`（多篇 `.docx` 按树结构组织） | **整本合集 `.pdf`**（封面、页眉页脚、章节编号、真实页码目录、书签、跨文档内部跳转） | `worker` 异步任务 → RustFS 暂存 24h → 鉴权下载 |

### 2.2 整库 ZIP 目录对称规范

- 纯 Space `folder` 节点 → 在 ZIP 中创建对应目录 `<folderName>/`；
- **目录类文档（拥有至少一个可见子文档的 `document` 节点）** → 创建同名目录 `<docName>/`，并将该文档本身放置于同名目录内（如 `<docName>/<docName>.md` 或 `<docName>/<docName>.docx`），其子文档置于同一 `<docName>/` 目录下；
- 叶子文档 → 直接放置于父目录下（`<docName>.md` 或 `<docName>.docx`）；
- 文件名清洗规则：替换 `/ \ : * ? " < > |` 与控制字符为 `-`，去除首尾空白与 `.`，长度截断 ≤ 120 字符，同层重名自动追加 ` (2)`、` (3)` 后缀，保证跨 macOS / Windows / Linux 解压安全无覆盖。

### 2.3 整库版本、单一 Locale 与告警语义

- **必选参数**：目标 `locale`（单一语言，如 `zh-CN` / `en`）、内容模式 `contentMode`（`approved` 仅已批准修订 | `latest_draft` 最新草稿内容）。
- **缺失跳过规则**：
  - `contentMode = approved` 时，仅收录在目标 `locale` 存在已批准修订的文档；缺少目标语种或尚未批准的文档跳过，并向发起人记录结构化告警（`missing_locale` / `no_approved_revision`），**绝不静默混入草稿或回退到其他语言**；
  - `contentMode = latest_draft` 时，收录在目标 `locale` 存在草稿或修订的文档；缺少目标语种时跳过并记 `missing_locale`；
  - 若整棵树在裁剪后没有任何可导出文档，任务失败并返回可理解提示 `EXPORT_EMPTY_SCOPE`（不生成空书/空包）；
  - 裁剪后不含任何可见文档的空 `folder` 自动剪枝不建空目录/空章节。
- **权限零泄露**：调用者无权读取的文档静默排除，不计入 `skippedCount`，不写入 `warnings[]`。

### 2.4 Typst 出版级 PDF 规范与可配项

- **内置 1 套出版级技术手册模板**，正文固定单字族无衬线黑体 `Noto Sans CJK SC`（思源黑体，配 `DejaVu Sans` 兜底，不与宋体混排；worker 镜像已预装 `Noto Sans/Serif CJK`、等宽代码字体与离线 `mitex` 公式包）。
- **导出弹窗可配置项**（`pdfOptions`）：
  - `paperSize`：`A4`（默认）| `Letter`
  - `includeCover`：`boolean`（整库默认 `true`，单篇默认 `false`）
  - `coverTitle`：string（默认 Space 或子树根节点名，≤ 120 字符）
  - `coverSubtitle`：string（可选，默认 Project 名，≤ 200 字符）
  - `coverLogoAssetId`：可选项目素材库图片 ID（校验归属本项目且为支持栅格/SVG 图片格式）
  - `includeToc`：`boolean`（整库默认 `true`，单篇默认 `false`）
  - `tocDepth`：`1..4`（默认 `3`）
  - `numberSections`：`boolean`（章节自动编号，整库默认 `true`，单篇默认 `false`）
  - `headerText` / `footerText`：可选自定义页眉/页脚文案（如版权/密级说明，≤ 120 字符，默认页脚与目录标题随目标 `locale` 输出：`zh` 为 `第 X 页 / 共 Y 页` 与 `目录`，其余如 `en` 为 `Page X of Y` 与 `Contents`）
- **核心排版特性**：
  - 正文 `10.5pt`、四周边距 `22mm`、两端对齐（`justify: true`）、行距 `0.85em`（基线距 ≥1.5× 字号）、段间距 `1.2em`、`cjk-latin-spacing: auto`、H1 后间距 `0.6em`；
  - 封面页独立无页眉页脚，正文从第 1 页或目录后清晰分页；
  - 目录由 Typst 原生 `#outline()` 生成，携带**精确真实页码、可点击跳转**及 **PDF 左侧 Outline 书签树**；
  - 章节层级按 Space 树深度自动映射与偏移（避免子文档 H1 压过父章节层级），支持跨文档 `documentLink` 及同文档 `#<blockId>` 锚点重写为 PDF 内部 `#link(<doc-...>)` / `#link(<blk-...>)` 页码跳转链接（目标缺失时中性降级为纯文本、零悬空 label）；
  - 代码块自动软换行防溢出页面边距，长表格支持跨页重复表头（`table.header(repeat: true)`）。

### 2.5 KDoc 20 类块在三格式中的静态映射矩阵

| KDoc 节点 / Mark | Markdown 导出 | Word（`.docx`）导出 | Typst PDF 导出 |
| --- | --- | --- | --- |
| `heading` (1..6) | `#`～`######` | `Heading1`～`Heading6` 原生大纲样式 | `=`～`======` + 稳定 `<blk-...>` 标签（按树深度偏置） |
| `paragraph` / `align` / `indent` | 标准段落 | 标准段落（保留对齐与左缩进） | 标准段落（保留对齐与缩进） |
| `bold` / `italic` / `underline` / `strike` / `code` / `highlight` / `textStyle` | 标准 MD 行内语法（颜色/下划线按规范标注或自然降级） | 原生 `<w:rPr>`（加粗/斜体/下划线/删除线/等宽/高亮/字色字号） | Typst 原生行内样式（`#strong`/`#emph`/`#underline`/`#strike`/`#raw`/`#highlight`/`#text`） |
| `bulletList` / `orderedList` / `taskList` | `- ` / `1. ` / `- [x] `（保留嵌套与 `start`） | `numbering.xml` 多级有序/无序列表 + `☑`/`☐` 复选框 | Typst 原生列表 + 复选符号 |
| `blockquote` | `> ` 嵌套引用 | 左侧缩进 + 左灰竖条段落框 | 左侧竖线缩进引用块 |
| `codeBlock` | 围栏代码块 ```` ```lang ```` | 浅灰底色 + 细边框 + 等宽字体单格容器 | 浅灰圆角代码块 + 语言角标 + 自动断行 |
| `divider` | `---` | 段落底边框水平线 | `#line(length: 100%)` |
| `table`（含合并/列宽/底色/边框透明度） | 简单表出 GFM 表格；含合并单元格降级为规范 Markdown 表格并记录告警 | 原生 `<w:tbl>` + `gridSpan`/`vMerge` + 单元格底色（透明度按白底合成）+ 四边边框 | 原生 `#table(...)` + `colspan`/`rowspan` + `fill` + `stroke` + `table.header(repeat: true)` |
| `callout`（info/tip/warning/danger） | GFM Alert 语法 `> [!NOTE]` / `[!TIP]` / `[!WARNING]` / `[!CAUTION]` | 左侧彩色粗竖条 + 浅色底单格表 + 标题 | 带语义色边条与底色的圆角 Callout 块 |
| `steps` / `step` | 规范有序步骤块（编号小节） | 编号步骤容器（保留步骤内子块） | 带步骤编号圆标与竖向引导线的 Steps 排版 |
| `tabs` / `tab` | 顺序展开每个 Tab（`#### [Tab: label]` + 正文） | 顺序展开，每个 Tab 带加粗标签小标题 | 顺序展开，带标签页眉条的分节块 |
| `details` | 顺序展开（`> **摘要**: summary` + 正文） | 展开显示摘要标题 + 缩进正文框 | 展开显示摘要框 + 正文 |
| `image`（`assetId` + `altText` + `width`/`height`/`align`） | 写入 `assets/<file>` 并输出 `![alt](./assets/<file>)` | 嵌入真实图片二进制（`word/media/*`）+ 按页宽等比约束 + 对齐 | 嵌入临时沙箱本地图片 + 按尺寸与对齐渲染 + 可选图注 |
| `attachment` | 链接卡片描述（含文件名与大小提示） | 附件信息提示框（文件名/类型/大小） | 附件信息卡片（文件名/类型/大小） |
| `mathBlock` / `inlineMath` | `$$...$$` / `$...$` | 纯 Go 转 Word 原生 OMML（`<m:oMath>`）；复杂宏降级等宽公式框并告警 | 离线 `mitex` 转矢量数学排版；极端宏降级等宽源码框并告警 |
| `snippetRef` | 按绑定精确已批准修订展开正文（缺失/越权输出占位并告警） | 同左 | 同左 |
| `documentRef` | 调用者有权读目标块时展开为引用块；无权/缺失输出中性占位（防泄露） | 同左 | 同左（带引用卡片边框） |
| `documentLink` | 目标在本次导出内 → 相对 `.md` 路径；不在 → 保留作者文字 | 目标在本次导出内（单篇内锚点）转书签链接；跨文件保留作者文字 | 目标在本次整库导出内 → `#link(<doc-...>)` PDF 内部页码跳转；不在 → 保留作者文字 |
| `apiRef` / `embed` / `mention` | 受控文本/链接摘要（`embed` 输出白名单外部 URL，`mention` 输出显示名或 `@user`） | 受控信息卡片 / 可点击链接 | 受控信息卡片 / 可点击链接 |

---

## 3. 导入能力规格（阶段 2：`P2-E25`）

### 3.1 支持格式与入口语义

| 导入入口 | 支持格式 | 写入语义 | 权限与状态守卫 |
| --- | --- | --- | --- |
| **新建入口**（空间顶栏 / 目录树节点菜单 / 文档管理页） | 单篇 `.md`、带图目录树 Markdown `.zip`、Word `.docx` | 创建新 Document（及 ZIP 目录树中的 Folder / 嵌套 Document），初始状态为 `draft` WorkingCopy；需填写新建必填表单信息（目标 Space / 父节点 / 默认 Locale 等） | `Editor+`；归档返回 `409 ARCHIVED` |
| **文档内入口**（文档编辑页工具栏） | 单篇 `.md`、Word `.docx` | **覆盖当前文档目标 Locale 的草稿 WorkingCopy**；必须先经 `KdocDiffView` 预览差异，提交时携带 `If-Match` 乐观锁 ETag | `Editor+`；归档 `409`；并发过期 `412` 复用冲突弹窗 |

### 3.2 统一两步确认流

1. **Step 1：上传预检（Preview）**
   - 前端上传文件至预检端点；
   - **单篇预检**（`server` 同步）：返回规范化后的标题建议、合法 KDoc V1 正文、内嵌/外链图片清单、结构化降级与跳过告警列表（`warnings[]`），覆盖模式同时返回当前草稿版本 ETag 供前端渲染 `KdocDiffView`；
   - **Markdown ZIP 预检**（`server` 解析目录结构并将原 ZIP 暂存 RustFS，有效期 **1 小时**）：返回完整待建节点树预览（标注 `folder` / `document` / 合并为目录类文档的节点）、总文档数、待上传图片数、同包相对链接解析统计、以及错误/告警项（超深度 > 10 层、路径非法、超限文件等）。存在阻断性错误（如超最大深度或 ZIP Bomb）时禁止提交确认。
2. **Step 2：确认落盘（Commit / Apply）**
   - 单篇新建：填写必填表单元数据 + 可选目标素材目录 + 是否抓取外链图片开关 → 同步落库返回新建文档并可一键跳转编辑页；
   - 单篇覆盖：确认 Diff 后携带 `If-Match` 应用 → 刷新编辑器草稿（不生成 Revision，不自动提审）；
   - ZIP 批量导入：确认后由 `docfabric-worker` 异步按父到子顺序建树、上传图片并重写同包 `documentLink`，任务抽屉展示实时进度、最终创建数与告警报告。

### 3.3 Markdown ZIP 双向对称树与链接规则

- **目录折叠规则**：若目录 `foo/` 下存在 `foo.md`（优先匹配同名，忽略大小写）、或 `index.md` / `README.md`，则该目录直接映射为「带子文档的 `document` 节点」（正文取自该文件），其余同级 `.md` 与子目录作为其子节点；若目录内无上述入口文件，则映射为纯 Space `folder` 节点（空纯目录在预检提示并可自动跳过）。
- **同包相对链接重写**：两阶段解析——阶段 1 为所有待建文档预分配 `documentId` 与标题锚点映射；阶段 2 将指向同包内其他 `.md` 文件的相对路径链接（如 `[安装](./install.md#prereq)`）自动重写为合法 KDoc `documentLink` mark；指向不存在文件的相对链接降级为纯文本并记入告警。
- **ZIP 安全防线**：拒绝绝对路径与 `..` 路径穿越；硬性校验压缩包大小（默认 ≤ `100 MB`）、总解压大小（默认 ≤ `300 MB`）、膨胀比（≤ `20:1`）、总文件数（≤ `2,000`）与总文档数（≤ `500`）；忽略 `__MACOSX/`、`.DS_Store`、隐藏系统文件。

### 3.4 图片入库、SHA-256 去重与外链抓图

- **本地与内嵌图片**：ZIP 相对路径引用的本地图片与 `.docx` 内 `word/media/*` 嵌入图片，校验格式白名单（PNG/JPEG/WebP/GIF/SVG）与单图大小上限，上传至目标 Project 素材库（可选目标素材目录）；**同项目内按字节流 SHA-256 去重**，命中已有活跃 Asset 直接复用其 `assetId`，避免反复导入产生冗余素材。
- **Markdown 外部 `https://` 图片**：预检与确认表单提供「自动转存外部图片到素材库」复选框（默认勾选）；启用时复用 [asset_import.go](../../backend/internal/core/asset_import.go) SSRF 防护与大小校验抓取转存（同时参与 SHA-256 去重），单张超时或失败不阻断整次导入，安全降级为带 alt 文案的普通超链接并记入 `warnings[]`；关闭开关时直接降级为超链接并提示。

---

## 4. 配额上限、制品生命周期与审计

| 控制项 | 默认值（支持环境变量配置） | 超限/过期行为 |
| --- | --- | --- |
| 单篇导入文件上限（`.md` / `.docx`） | `20 MB` | `413` / `422` 清晰提示 |
| 批量 Markdown ZIP 上限 | 压缩 `100 MB` / 解压 `300 MB` / `500` 篇文档 / `2000` 文件 | 预检拒绝并标明具体原因 |
| 整库导出文档上限 | `1,000` 篇文档 / Typst 编译超时 `5 min` | 超限拒绝或超时标 `failed` |
| 导出制品留存期（RustFS） | `24 小时` | Worker 定时删除对象并将任务置 `expired`，下载返回 `410 GONE` |
| 批量导入预检暂存包留存期 | `1 小时` | 超时自动清理，确认接口返回 `410 GONE` 提示重新上传 |
| 审计日志 | 写入 Core 审计事件（记录任务 ID、方向、格式、范围、操作人、文档数与状态；不落盘文档正文） | 符合既有审计规范 |

---

## 5. 无障碍、响应式与状态完备性验收标准

- 所有新增弹窗（导出配置弹窗、两步导入向导、Diff 覆盖对比弹窗）与任务抽屉须完整覆盖：`loading` / `streaming-progress` / `empty` / `error`（403/409/412/410/413/503）/ 取消 / 过期态；
- 在 `1440×900` 与 `390×844` × 浅/深双主题下保持 0 横向溢出与 WCAG AA 对比度合规；
- `@axe-core/playwright` 扫描 0 `critical` / `serious` 违规；弹窗支持键盘导航、`Escape` 关闭并将焦点恢复至原触发控件。
