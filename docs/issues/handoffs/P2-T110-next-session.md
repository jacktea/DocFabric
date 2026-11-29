# P2-T110 Handoff — 纯 Go 导入解析引擎（阶段 2 第二项）

- 生成时间：2026-11-29
- 基线分支与提交：`codex/document-import-export`（`P2-T103`～`P2-T109` 已完成并**本地提交**，未 push）
- 下一待执行任务：**[`P2-T110`](../phase-2/P2-T110.md)**（纯 Go 导入解析引擎：`goldmark` MD / 对称 ZIP 建树 / OOXML `.docx`），在 [registry.json](../registry.json) 处于 **`Ready`**，等待新会话用户授权启动

## 1. 当前进度摘要

阶段 1 `P2-E24` 已收口（`P2-T103`～`P2-T108`，全部 `Done` / `self_review_passed`）。阶段 2 `P2-E25` 首项 `P2-T109` 已完成（`Done` / `self_review_passed`，自审）：

| 交付    | 事实                                                                                                                                                          |
| :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenAPI | **`0.89.0` / 242 操作 / 177 路径 / 790 contract cases / 1802 protocol cases / 50 sequences**                                                                  |
| 迁移    | **不变**（66 份 / 133 表；`0066` 已预留导入全部列与约束）                                                                                                     |
| 生成物  | `backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`backend/internal/codegenspike/replay.gen.go`、`tools/codegen/manifest.json` |
| 运行时  | 4 个导入处理器存在但如实返回 `501`；**策略先行**（`Editor+`、归档 `409`、不可见 `404`）已真实生效                                                             |
| 门禁    | `validate-contracts` / `codegen:check` / `db:smoke` / `db:constraints` / `core:integration` / `lint` / `test` / `build` 全部 exit `0`                         |

`P2-T109` 证据：[P2-T109.md](../evidence/P2-T109.md)。它冻结了 `P2-T110` 必须实现的**全部输出形状**，因此 `P2-T110` 应当先读契约再写解析器，不要自行发明数据结构。

## 2. 关键契约与代码锚点（`P2-T110` 直接依赖）

### 2.1 必须产出的契约形状（`api/openapi.yaml` 已冻结）

- `SpaceImportPreviewRequest`（multipart：`file`、`fileName`、可空 `contentSha256`）。
- `SpaceImportPreview` = `SingleDocumentImportPreview` | `ArchiveImportPreview`（`mode` 判别）。
- `SingleDocumentImportPreview`：`mode/format/suggestedTitle/body/images[]/warnings[]/sourceSha256/byteSize`。
- `ArchiveImportPreview`：`mode/state/format/tree[]/documentCount/folderCount/imageCount/linkStats/warnings[]/blockingErrors[]/sourceSha256/byteSize/previewJobId/expiresAt`，且 `state=ready ⇒ blockingErrors 为空 ∧ previewJobId/expiresAt 非空`。
- `ImportTreeNode`：`path/kind(folder|document)/title/depth(1..10)/directoryFolded/entryPath/documentCount/byteSize/children[]`；`path` 的正则已拒绝绝对路径与 `..`。
- `ImportImageRef`：`kind(embedded|external|local)/sourceRef/altText/mediaType/byteSize/placeholderAssetId/resolvedAssetId`。
  - **关键**：KDoc V1 的 `image.attrs.assetId` 必填，所以预检正文里**必须**用 `placeholderAssetId`（确定性、预览专用、绝不指向真实 Asset）填充该 attr；`P2-T111` 提交时替换为真实 `assetId`。`P2-T110` 只负责生成占位 ID 并把它写进 `body` 与 `images[]`，两处必须一致。
- `ImportLinkStats`：`relativeTotal/resolved/unresolved/external`。
- `ImportWarningCode`（19 项封闭枚举）与 `ImportBlockingCode`（5 项封闭枚举）——**只能**使用这些值，新增语义必须先改契约。
- `ImportFormat`：`markdown | docx | archive_markdown`。

### 2.2 现有代码锚点

- `backend/internal/transfer/markdown/export.go`、`zip.go`：阶段 1 的 Markdown **导出**（KDoc → MD/ZIP）。`P2-T110` 的导入解析器必须与它形成往返闭环，**目录类文档折叠规则必须对称**（导出：`<name>/<name>.md`；导入：目录下同名 `.md` 或 `index.md`/`README.md` 折叠为 document 节点）。
- `backend/internal/transfer/docx/`：OOXML **写**端（`writer.go`、`zip.go`、`styles.go`、`omml.go`）。`P2-T110` 新增 `parse.go`/`styles_parse.go` 时，样式名、编号定义、`gridSpan`/`vMerge` 表示法必须与写端一致，否则往返测试无从对齐。
- `backend/internal/transfer/filename.go`：跨平台文件名清洗与同层去重（导出侧）。导入侧的标题/路径归一化要复用同一规则，避免出现"导出清洗后导入不认"的往返失败。
- `backend/internal/kdoc`：`Validate`（写语义）与 `ValidateIntegrity`（存量语义）、块 ID 唯一性、`documentLink` occurrence 连续性。**所有解析产物必须过 `kdoc.Validate`。**
- `packages/kdoc-schema/schema.json`：KDoc V1 封闭 Schema（20 类块 + 9 类 mark）。`image` 只认 `assetId`；`documentLink.attrs` 必填 `occurrenceId` + `documentId`，可选 `blockId`。
- `backend/internal/core/import.go`：4 个处理器当前返回 `501`。`P2-T110` **不改**这里（落盘归 `P2-T111`），但要在 `backend/internal/transfer/importcmd`（或 `transfer/markdown`、`transfer/docx`）中提供可直接被 `P2-T111` 调用的纯函数 API。

### 2.3 `core:integration` 的 runtime-pending 豁免（`P2-T110` 不必动，`P2-T111` 必须删）

`scripts/core-integration.mjs` 里有一个**闭集**豁免：

```js
const runtimePendingOperations = [
  "previewSpaceImport",
  "commitSpaceImport",
  "previewDocumentImport",
  "applyDocumentImport",
];
```

它要求这 4 个 operationId 必须由正式契约声明，其余任何未抓包操作仍会让门禁失败。`P2-T110` 只写解析引擎、不接 HTTP，所以这条豁免继续有效；**`P2-T111` 接线后必须删除豁免并补真实 2xx 抓包**，否则等于长期放水。

## 3. 非目标边界（Non-goals for P2-T110）

- 不接数据库、不写 `document_transfer_jobs`、不上传 RustFS、不入图片 Asset、不建 Space 树节点（全部归 `P2-T111`）。
- 不实现 `If-Match` 覆盖草稿（归 `P2-T111`）。
- 不改 OpenAPI/协议/fixtures/生成物（`0.89.0` 已冻结；若发现契约缺口，先记录冲突并暂停，不自行扩契约）。
- 不改 `apps/admin-web`（归 `P2-T112`）。
- 不新增数据库迁移。
- 未获授权不 `git push`、不合并、不自动开启 `P2-T111`。

## 4. 收尾与本地提交要求（必须遵守，用户 2026-11-29 明确，逐任务传播）

任务收尾（标记 Done）时必须在当前分支 `codex/document-import-export` **本地提交本次任务的全部代码与文档**，提交后 `git status` 必须干净：

- `git add` 范围 = 本任务代码/测试 + `P2-T110` Issue Execution Record + `docs/issues/evidence/P2-T110.md` + 下一任务 `docs/issues/handoffs/P2-T111-next-session.md` + `docs/issues/registry.json` + `STATUS.md` 快照条目 + `spec`/`plan`/`DEPENDENCIES`/phase-2 README 状态行；
- 提交信息用 `feat(p2-t110): ...` 风格，正文记录验证命令与退出码；**绝不 `git add -A`**，不 `git push`、不合并、不改写历史；
- 交付回复中报告 commit SHA 与下一任务启动提示词。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-T110 为 Ready，依赖 P2-T109 已 Done）
2. docs/issues/phase-2/P2-T110.md 与 docs/issues/handoffs/P2-T110-next-session.md
3. docs/adr/ADR-061-document-import-export-and-typst-publishing.md（D1、D5）、docs/design/document-import-export-spec.md（§3.2～§3.4）、docs/plans/document-import-export-plan.md（§4 T110 行）
4. api/openapi.yaml 的导入段（SpaceImportPreviewRequest/SpaceImportPreview/SingleDocumentImportPreview/ArchiveImportPreview/ImportTreeNode/ImportImageRef/ImportLinkStats/ImportWarningCode/ImportBlockingCode）与 docs/issues/evidence/P2-T109.md
5. backend/internal/transfer/ 现有导出实现（markdown/export.go、markdown/zip.go、docx/*、filename.go、bundle.go）与 backend/internal/kdoc（Validate/ValidateIntegrity）
6. packages/kdoc-schema/schema.json（20 类块 + 9 类 mark）与 packages/kdoc-schema/fixtures/

任务目标：在当前分支 codex/document-import-export 上正式认领并完成 P2-T110「纯 Go 导入解析引擎（goldmark MD / 对称 ZIP 建树 / OOXML .docx）」。

执行要求：
1. 开始前将 docs/issues/registry.json 与 docs/issues/phase-2/P2-T110.md 状态更新为 In Progress 并登记 Owner 与基线；
2. 在 backend/internal/transfer/markdown/ 新增导入解析器（goldmark + GFM 扩展）：Markdown → KDoc V1，支持 YAML frontmatter 标题提取、GFM Alert → callout、$$…$$ → mathBlock、$…$ → inlineMath、本地/外链图片占位（placeholderAssetId + ImportImageRef）与任意 HTML 剥离告警，所有块生成整树唯一稳定 blockId 并通过 kdoc.Validate；
3. 在 backend/internal/transfer/markdown/ 新增 ZIP 解析器：绝对路径/`..` 穿越拦截、压缩≤100MB/解压≤300MB/膨胀比≤20:1/文件≤2000/文档≤500 五道防线、忽略 __MACOSX/`.DS_Store`/隐藏系统文件、与 P2-T104 导出规则严格对称的目录折叠（`<name>/<name>.md` 或 `index.md`/`README.md` → document 节点，其余目录 → folder 节点）、以及加上目标 parent 后总深度 >10 层直接 IMPORT_TREE_DEPTH_EXCEEDED、同包相对 .md 链接两阶段解析为 documentLink（悬空降级为纯文本 + link_target_unresolved 告警）；
4. 在 backend/internal/transfer/docx/ 新增 OOXML 解析器：word/document.xml + styles.xml（Heading1..6 样式继承）+ numbering.xml（多级列表）+ document.xml.rels（超链接与 r:embed 图片）+ word/media/*，还原对齐/缩进/加粗/斜体/下划线/删除线/高亮/字色/行内代码/表格 gridSpan+vMerge+底色/基础 m:oMath 文本，并对批注、修订追踪、文本框、宏、页眉页脚、艺术字生成结构化 ImportWarning（不得静默崩溃或产出非法 KDoc）；
5. 产出必须严格匹配 P2-T109 冻结的契约形状（见交接文件 §2.1），特别是 image.attrs.assetId 用 placeholderAssetId 占位且与 images[] 一致；不得改 OpenAPI/协议/fixtures/生成物，不得接数据库/HTTP/Worker；
6. 编写往返测试：用 backend/internal/transfer/markdown 与 docx 的导出产物反向导入，断言树结构、块序列、图片引用与链接目标一致；另加恶意 ZIP（路径穿越、ZIP Bomb、11 层超深）、HTML 注入、重复 blockId 与 .docx 不支持元素的负例；
7. 跑通 PATH 前置 /Users/xiaogang/sdk/go1.25.5/bin、GOTOOLCHAIN=local 下的 `cd backend && go test -v ./internal/transfer/...` 以及根级 `pnpm validate-contracts && pnpm codegen:check && pnpm lint && pnpm test && pnpm build`，全部 exit 0；不新增数据库迁移；
8. 任务完成后本地提交本次任务的代码（硬性要求）：按任务范围 git add（代码/测试 + P2-T110 Execution Record + docs/issues/evidence/P2-T110.md + P2-T111 handoff + registry.json + STATUS.md 快照 + spec/plan/DEPENDENCIES/phase-2 README 状态行），以 feat(p2-t110): ... 风格提交并在正文记录验证命令与退出码；绝不 git add -A，不 push、不合并；提交后 git status 必须干净，并在交付回复中报告 commit SHA；
9. 按 Review → 自审 → Done 收口，同步 P2-T110 Execution Record、registry.json、docs/issues/evidence/P2-T110.md，并生成下一项 P2-T111-next-session.md（保持 P2-T111 Ready 待授权，其启动提示词必须包含本地提交要求）。
```
