# ADR-061 — 管理端文档导入导出体系（Markdown / Word `.docx` / Typst PDF）

- Status: **Accepted**（2026-11-29 用户通过 `/grill-me` 逐项拍板核心边界与技术选型，并经 `/plan` 批准两阶段立项 `P2-E24` 与 `P2-E25`）
- Date: 2026-11-29
- Scope: 管理端全格式文档导出（单篇 Markdown / Word `.docx` / Typst PDF、整库带目录 Typst PDF 与整库对称结构 Markdown / Word ZIP）与全格式导入（单篇 Markdown、带图目录树 Markdown ZIP、Word `.docx` 两步预检确认、新建文档/建树与 `If-Match` + Diff 预览覆盖草稿）、纯 Go 原生引擎与 `docfabric-worker` 内嵌离线 Typst/CJK/`mitex` 容器策略、统一异步任务与制品留存（RustFS）及角色/归档权限边界
- Amends: [ADR-006](ADR-006-optimistic-editing.md)、[ADR-054](ADR-054-console-embedding-and-deployment-packaging.md)
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-011](ADR-011-space-lifecycle.md)、[ADR-017](ADR-017-asset-versions.md)、[ADR-018](ADR-018-snippet-revisions-references.md)、[ADR-048](ADR-048-inline-document-links.md)、[ADR-055](ADR-055-author-centric-document-links-and-excerpts.md)、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)

---

## Context

DocFabric 已完成 Phase 0～8 全部主干、空间统一树（`P2-E18`）、内容两级删除与回收站（`P2-E20`）、工作区治理与多视图结构化 Diff（`P2-E21`～`P2-E23`）以及 Phase 9 AI 一期（`P9-E02`～`P9-E04`）。在实际生产交付与企业迁移场景中，管理端迫切需要完备的文档导入导出能力：

1. **生产级离线交付**：客户与交付团队需要将单篇文档导出为 Markdown / Word / PDF，更需要将整个知识空间（Space 或子树）导出为**带封面、页眉页脚、章节自动编号、多级真实页码目录、PDF 书签大纲与跨文档内部跳转链接的整本 PDF 手册**，以及结构对称的 Word / Markdown 压缩包。
2. **存量文档迁移与更新**：团队需要将外部 Markdown 单篇、带图片和目录树的 Markdown ZIP 仓库、以及既有 Word（`.docx`）文件导入新建到 Space，或在已有文档上以安全可控的方式覆盖更新草稿。
3. **严守平台核心不变量与极简运维基线**：
   - 不引入新语言工具链（如 Rust/Python）或新增独立微服务容器，保持 [deploy/compose.yaml](../../deploy/compose.yaml) 三件套（PG 17.2 / RustFS / Meilisearch）+ 三应用（`server` / `worker` / `renderer`）拓扑；
   - 不污染 `docfabric-server` 的 `distroless/static-debian12` 零 shell 安全镜像；
   - 严守 KDoc V1 封闭合同（零任意 HTML、稳定唯一 `blockId`、图片只认 `assetId` 禁外部 URL `src`）、`WorkingCopy`/`Revision` 分离、`If-Match` 乐观锁、Space/Document 权限裁剪与受限文档零泄露。

---

## Decision

### D1. 全 Go 原生转换引擎 + 仅 `docfabric-worker` 内嵌离线 Typst

1. **Markdown 与 Word（`.docx`）采用纯 Go 原生实现（`backend/internal/transfer/`）**：
   - Markdown：采用 `goldmark`（GFM 扩展）结合受控 KDoc V1 解析/序列化器，全量覆盖 KDoc 20 类块与全部 inline marks；
   - Word（`.docx`）：基于 Go 标准库 `archive/zip` + `encoding/xml` 自研面向 KDoc V1 封闭子集的 OOXML 读写器。导出产出标准 7 部件包，覆盖 Heading 1–6 大纲样式、多级列表、合并单元格（`gridSpan`/`vMerge`）与边框底色、代码块灰底框、Callout 彩条表、图片嵌入，以及**纯 Go LaTeX → Word 原生可编辑 OMML（`<m:oMath>`）基础转换器**（不支持的复杂宏安全降级为等宽公式块并记入告警）；导入解析 `document.xml`/`styles.xml`/`numbering.xml`/`rels`/`word/media/*` 并生成结构化降级报告。
2. **PDF 引擎采用离线 Typst，严格隔离在 `docfabric-worker`**：
   - `deploy/docker/backend.Dockerfile` 中 `server` 目标保持 `distroless/static-debian12`（零 shell / 零外部进程）不变；
   - 仅 `worker` 目标调整为固定摘要的 `debian:bookworm-slim`（non-root uid `65532`），构建期校验 SHA-256 内置单二进制 `typst` CLI、离线 Noto Sans/Serif CJK 与等宽字体、以及离线 `mitex` 包（用于将 KDoc LaTeX 数学公式转为 Typst 矢量数学排版；极端宏降级为等宽源码块并告警）。运行时零公网下载依赖，执行 `typst compile` 时强制 `--root` 临时沙箱目录隔离与严格超时上限。
   - 若本地开发或裁剪部署未提供 `typst` 二进制，任务返回可识别错误码 `EXPORT_RENDERER_UNAVAILABLE`，不影响系统其余核心功能与 Markdown/Word 导出。

### D2. 混合同步 / 异步执行模型与 RustFS 制品留存

1. **执行路径划分**：
   - **同步直出（`docfabric-server`）**：单篇导出 Markdown（`.md` 或含图 `.zip`）、单篇导出 Word（`.docx`）、以及单篇导入预检（`.md` / `.docx`）均由 `server` 纯 Go 同步完成，毫秒级响应。
   - **异步队列（`docfabric-worker`）**：凡涉及 Typst 编译（单篇 PDF、整库 PDF）、整库 ZIP 导出（Word ZIP / Markdown ZIP）及 Markdown ZIP 批量导入，统一通过 `document_transfer_jobs` 表 + `outbox_events`（事件类型 `transfer.job.v1`）交由 `docfabric-worker` 异步执行并汇报 `progress_current / progress_total`。
2. **RustFS 留存与下载鉴权**：
   - 导出制品存于 RustFS 专用前缀 `transfer/exports/...`，默认保留 **24 小时**；批量导入预检临时上传包存于 `transfer/imports/...`，未确认默认保留 **1 小时**；由 Worker 周期性清理任务自动回收并置为 `expired`。
   - 制品下载统一走 Core 鉴权接口（`GET /api/v1/transfer-jobs/{jobId}/artifact`），**仅任务发起人或项目管理员**在实时校验仍具备项目访问权后方可流式下载；过期返回 `410 GONE`，绝不签发无鉴权公开链接。

### D3. 管理端三格式对称导出、目录规则与防泄露语义

1. **范围与三格式对称（仅管理端，仅 Document，不含 FAQ/API）**：
   - **单篇导出**：PDF / Word（`.docx`）/ Markdown（无图直出 `.md`，含图打包 `.zip` 并内嵌 `assets/` 相对路径引用）；支持导出当前草稿 `WorkingCopy` 或指定已批准 / 历史 `Revision`。
   - **整库导出（整个 Space 或任意 `rootNodeId` 子树）**：整本带目录 PDF / Word 压缩包（`.zip`）/ Markdown 压缩包（`.zip`）。
2. **整库 ZIP 目录对称规则**：
   - 纯 Space `folder` 创建对应目录；
   - 目录类文档（拥有子文档的 `document` 节点）创建同名目录，并将自身文档置于该同名目录下（如 `快速开始/快速开始.md`、`快速开始/快速开始.docx`）；普通叶子文档直接置于父目录。
   - 跨平台非法文件名字符规范化并执行同层去重后缀，防止目录穿越与同名覆盖。
3. **整库单一 Locale、版本选项与零泄露裁剪**：
   - 整库导出指定单一目标 `locale` 与内容模式：`approved`（仅已批准修订）或 `latest_draft`（最新草稿内容）。
   - 选 `approved` 时，缺失已批准修订或缺失目标语种的文档自动跳过，并记入结构化导出告警清单（绝不静默降级为草稿）；裁剪后无子文档的空目录自动剪枝。
   - **受限文档零泄露**：严格按调用者实时有效 Space/Document 权限（[ADR-010](ADR-010-effective-permissions.md)）裁剪文档树，无权限文档**静默跳过且绝不进入告警清单或目录计数**。

### D4. Typst 出版级模板与 KDoc 静态降级规范

1. **内置 1 套出版级技术手册模板 + 轻量弹窗定制**：
   - 导出弹窗支持配置：封面主标题（默认 Space/子树名）、副标题（默认 Project 名）、可选封面 Logo（选项目素材库图片，经权限校验嵌入）、自定义页眉页脚文案、纸张尺寸（`A4` / `Letter`），以及封面、目录、章节自动编号独立开关（整库默认全开，单篇默认关封面/目录）。
   - 整库 PDF 必须产出：封面页、页眉页脚、按树层级连续的章节自动编号、多级目录（带精确真实页码 + PDF 左侧 Outline 书签）、以及将命中本次导出集合的跨文档 `documentLink` 重写为 PDF 内部锚点跳转。
2. **KDoc 引用与交互块静态解析**：
   - `snippetRef`：展开绑定的精确已批准修订内容（防循环递归深度上限）；
   - `documentRef`：若调用者对目标文档有读权限且目标块存在，展开为内联引用块；无权、已删或块缺失时渲染中性占位（严防越权泄露）；
   - `tabs` 按标签顺序平铺展开、`details` 强制展开、`apiRef` / `embed` 渲染受控信息卡片；`attachment` 在 Markdown/DOCX/EPUB 中渲染元数据卡片，在 Typst PDF 中同时通过原生 `#pdf.attach` 内嵌附件文件字节（仅无可用字节时降级为 `attachment_metadata_only`）。

### D5. 导入两步确认流、双向对称建树与图片安全入库

1. **统一两步确认流与乐观锁覆盖**：
   - **新建入口（Space / 文档列表）**：上传 `.md` / `.docx` / Markdown `.zip` → 预检展示待建目录树、图片统计、降级项与超深/非法文件拦截 → 填写新建必填表单信息与可选素材目录/外链抓图开关 → 确认创建 `draft` 状态文档（绝不自动提审或发布）。
   - **文档内入口（覆盖已有草稿）**：上传 `.md` / `.docx` → 预检产出合法 KDoc V1 正文与降级报告 → 复用 `KdocDiffView` 展示当前草稿与导入内容差异 → 携带当前草稿 `If-Match` ETag 确认覆盖（期间他人已保存则返回 `412` 并沿用既有冲突保留与二次确认语义，严禁静默覆盖）。
2. **Markdown ZIP 双向对称映射**：
   - ZIP 内目录包含同名 `<目录名>.md` 或 `index.md` / `README.md` 时，合并为带子文档的 `document` 节点（与导出规则形成无损往返闭环）；纯目录映射为 Space `folder`；
   - 自动将同批次 ZIP 内的相对 `.md` 链接（含 `#heading` 锚点）两阶段解析并重写为合法的 KDoc `documentLink` mark；
   - 严格执行 ZIP Bomb 防护（压缩体积、总解压字节、文件数、膨胀比、路径穿越拦截）与 Space 最大树深度（`10` 层）预检阻断。
3. **图片入库、SHA-256 去重与外链抓图**：
   - 遵循 KDoc V1 冻结约束（`image` 仅允许 `assetId`）：ZIP 本地图片与 `.docx` 内嵌图片自动上传为 Project Asset（可选目标素材目录，同项目内按内容 SHA-256 哈希去重复用已有 Asset，避免冗余存储）。
   - Markdown 外部 `https://` 图片在预检提供可选开关（默认开启）：复用 [asset_import.go](../../backend/internal/core/asset_import.go) SSRF 防护与大小白名单转存为 Project Asset；单张抓取失败或关闭开关时，安全降级为普通超链接并记入降级报告，不阻断整次导入。

### D6. 角色权限矩阵与归档边界

| 能力                                   |     `Viewer`     |    `Reviewer`    | `Editor` | `Admin` | 已归档 Project / Space   |
| -------------------------------------- | :--------------: | :--------------: | :------: | :-----: | ------------------------ |
| 单篇导出（MD / Word / PDF）            | 允许（按读权限） | 允许（按读权限） |   允许   |  允许   | **允许**（归档留存）     |
| 整库导出（PDF / Word ZIP / MD ZIP）    | **禁止（403）**  | **禁止（403）**  |   允许   |  允许   | **允许**（归档留存）     |
| 导入（单篇新建 / 批量 ZIP / 覆盖草稿） | **禁止（403）**  | **禁止（403）**  |   允许   |  允许   | **禁止（409 ARCHIVED）** |

### D7. 两阶段交付顺序

为优先满足生产交付刚需，按两阶段独立闭环推进：

- **阶段 1（`P2-E24`：`P2-T103`～`P2-T108`）**：底座 + 全格式导出闭环（单篇 MD / Word / PDF + 整库带目录 Typst PDF + 整库 MD / Word ZIP + 真实栈联合验收）。
- **阶段 2（`P2-E25`：`P2-T109`～`P2-T113`）**：全格式导入闭环（单篇 MD / MD ZIP 双向建树 / Word `.docx` 两步预检导入与 `If-Match` + Diff 覆盖草稿 + 往返真实栈联合验收）。

---

## Consequences

### Positive

- **生产刚需先行闭环**：阶段 1 即可交付企业级带目录 PDF 手册、Word 与 Markdown 导出，无需等待导入全部完工。
- **运维极简、安全隔离**：不增加容器数量，不引入 Redis/Chromium/Rust 工具链，`docfabric-server` 继续保持零 shell distroless；Typst 编译与字体全部离线沙箱运行。
- **架构契合度高**：严格沿用 KDoc V1、`space_nodes` 统一树、`If-Match` 乐观锁、`KdocDiffView`、Asset SHA-256 与 SSRF 防护既有契约，零破坏历史功能。

### Trade-offs & Risks

- **自研 OOXML `.docx` 覆盖边界**：现实中外部 Word/WPS 文件样式高度复杂（批注、修订追踪、浮动文本框、宏、复杂 OMML）。通过封闭支持集 + 结构化预检降级报告明确透明告知用户，不做不可控黑盒猜测。
- **`worker` 镜像体积增量**：引入 Typst 静态二进制与 Noto CJK 字体预计使 `worker` 镜像增大约 120–160MB，但远小于无头 Chromium（400–600MB+）且运行时内存占用低一个数量级。
- **超大知识库导出资源控制**：通过单次任务文档上限（默认 1000 篇）、并发槽位隔离、Typst 编译超时（默认 5 分钟）与 RustFS 24h 自动回收控制资源风险。

---

## Alternatives Considered

1. **无头 Chromium + Paged.js / 两遍合成方案做 PDF**：否决。镜像体积大（400–600MB+）、大文档内存高（1–2GB）、需要新增或膨胀浏览器容器并处理无头浏览器 SSRF 风险；而 Typst 离线单二进制在千页技术手册、多级真实页码目录、书签与内存占用上具有显著优势。
2. **引入 Rust 工具链（`docx-rs`）或 Pandoc CLI 读写 `.docx`**：否决。引入第三套语言工具链会增加全仓构建与 CI 维护成本，且 `docx-rs` 同样不原生覆盖 OMML；Pandoc 对 KDoc 定制块偏黑盒且镜像膨胀显著。面向封闭 KDoc 20 类块的纯 Go OOXML 实现更轻、更可控。
3. **将全部单篇导出也强制走 Worker 异步或在 `server` 内嵌 Typst**：前者会劣化单篇 MD/Word 毫秒级体验；后者会破坏 `server` 零 shell distroless 安全边界。采用“轻量单篇 MD/Word 同步 + Typst/整库/批量异步”的混合架构兼顾性能与安全。

---

## Follow-ups

- 功能规格：[docs/design/document-import-export-spec.md](../design/document-import-export-spec.md)
- 实施计划：[docs/plans/document-import-export-plan.md](../plans/document-import-export-plan.md)
- Phase 2 任务目录：[docs/issues/phase-2/README.md](../issues/phase-2/README.md#p2-e24)
- 首项就绪任务与交接提示词：[P2-T103](../issues/phase-2/P2-T103.md) · [P2-T103-next-session.md](../issues/handoffs/P2-T103-next-session.md)

---

## 2026-12-15 修订

- **移除大 ZIP 导入 100/300/512 MiB 硬限制并实现全链路流式导入**：
  - 压缩包上限与总解压上限改由环境变量 `DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES` 与 `DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES` 控制（默认 `0` 表示不限制）；同时保留对单篇 `.md`（20 MiB）、单张图片（8 MiB）、文档数（500）、文件数（`DefaultMaxZipFiles = 4000`）、目录树深度（10 层）及 `20:1` ZIP Bomb 膨胀比的安全校验。
  - Core `readImportMultipart` 在 `archive_upload` 场景直接流式写入临时文件并同步计算 SHA-256，结合 `ParseArchiveReader(..., SkipImageBytes: true)`（仅抽取前 64 KiB 嗅探图片头与大小）和 `putFile`（超过 64 MiB 自动触发 S3 Multipart Upload）暂存到 RustFS，请求结束清理临时文件；Worker `runImportJob` 通过 `GetStream` 流式下载落盘并借助 `ImportImagePipeline.SetImageLoader` + `ParsedArchive.ReadImageBytes` 单张解压上传，峰值图片内存随单图上界受控。
  - `docfabric doc sync` CLI 移除 100/512 MiB 拒绝逻辑，目录打包改为写临时 ZIP 文件并通过 `io.Pipe()` + `DoMultipartStream`（无固定 60s 请求超时）流式上传；`apps/admin-web`（`transferService.ts` / `ImportSpaceWizardModal.tsx`）将浏览器端 `.zip` 上传建议上限提升至 `2 GiB` 并提示更大归档使用 `docfabric CLI`。
- **整库 ZIP 导出与大制品下载流式化**：
  - `source.Loader` 在异步 `export_space_markdown_zip` / `export_space_docx_zip` 场景启用 `LazyAssets = true`（通过 `StatMeta` 预检并绑定按需 `OpenStream` 校验流），`markdown.ExportSpaceZipToWriter` 与 `docx.ExportSpaceZipToWriter` 将整库归档流式写入 Worker 临时文件后经 `PutStream` 上传（超过 64 MiB 自动分片）。
  - Core `GET /api/v1/transfer-jobs/{jobId}/artifact` 对超过 `inlineResourceVerifyLimit`（32 MiB）的导出制品经 `StatMeta` + `GetStream` + `sha256VerifyReadCloser` 直接流式响应，不再经 `storage.Get` 整包读入内存。
