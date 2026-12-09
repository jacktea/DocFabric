# P2-T145 Next-Session Handoff — KDoc V1 契约扩展（Heading 编号属性与 `columns`/`column` 分栏块）、三端校验与代码生成

- **当前状态**：`P2-T144`（WPS `.docx` 复杂域/简单域超链接解析修复与 URL 规范化）已在分支 `codex/editor-numbering-columns-wps` 完成并通过自审（`Done / self_review_passed`，证据 [P2-T144.md](../evidence/P2-T144.md)）。
- **下一可执行任务**：[`P2-T145`](../phase-2/P2-T145.md)（状态 **`Ready`**，依赖 `P2-T144` 已 Done；待用户显式授权启动，不自动开工）。

## 1. 当前进度摘要

1. **`P2-T144` 已收口**：
   - `backend/internal/transfer/docx/parse.go` 已落地段落级栈式 OOXML 复杂域状态机（`begin`/`separate`/`end`、跨 run 拼接 `instrText`、嵌套域不早关外链、穿插书签保持 `link` mark）、`parseHyperlinkFieldInstr`（引号/无引号 URL、`\l` 锚点、标准开关与转义）、`w:fldSimple` 解析、`<w:hyperlink>` 递归穿透（`r:id` 命名空间优先、`r:id + w:anchor` 合并、`smartTag`/`customXml`/`sdt`/`ins`）、`lookupZipEntry` 大小写容错，以及 `normalizeImportedLinkHref` 安全规范化与危险协议拦截告警。
   - `backend/internal/transfer/docx/styles_parse.go` 的 `ResolveRunProps` 已支持在 `inHyperlink == true` 时同时按 `st.ID` 与 `st.Name` 匹配 `Hyperlink` / `FollowedHyperlink`。
   - `backend/internal/transfer/docx/parse_test.go` 已补齐覆盖 WPS 同构样本与全部正反边界的单测，Go 1.25.5 `transfer` 全包与根级 `pnpm lint && pnpm test && pnpm build` 全绿（本地分支未 push）。
2. **`P2-T145` 就绪**：当前分支 `codex/editor-numbering-columns-wps` 可直接承接 `P2-T145`（KDoc V1 Schema 扩展、Go/TS 三端写时校验器对齐、共享 Fixture 矩阵与确定性代码生成）。

## 2. 关键代码与契约锚点

- **Issue 与设计文档**：
  - [docs/issues/phase-2/P2-T145.md](../phase-2/P2-T145.md)
  - [docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)（§D3、§D4）
  - [docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md](../../adr/ADR-065-nested-container-blocks-authoring-and-export.md)（§D1 写时嵌套规则）
  - [docs/plans/editor-numbering-columns-and-wps-import-plan.md](../../plans/editor-numbering-columns-and-wps-import-plan.md)（§2、§3、§4）
- **核心契约与校验位置**：
  - `packages/kdoc-schema/schema.json`、`packages/kdoc-schema/README.md`、`packages/kdoc-schema/fixtures/cases.json`
  - `backend/internal/kdoc/kdoc.go`（`supportedKeywords` 补 `maxItems`）、`backend/internal/kdoc/nesting.go`（`STRUCTURAL_CONTAINERS`、`nested_columns`、`columns_in_table`、`ValidateIntegrity` 兼容）、`backend/internal/kdoc/kdoc_test.go`
  - `scripts/kdoc-validator.mjs`、`scripts/kdoc-validator.test.mjs`、`scripts/kdoc-tiptap-codegen.mjs`
  - `packages/kdoc-tiptap/src/nesting.mjs`、`packages/kdoc-tiptap/src/index.ts`、`packages/kdoc-tiptap/src/generated/{validator.js,nodes.ts}`
  - `pnpm codegen` 产物（`api.gen.go`、`packages/core-client/src/schema.gen.ts`、`backend/internal/kdoc/schema.gen.go`、`tools/codegen/manifest.json`、`backend/internal/codegenspike/replay.gen.go`）

## 3. `P2-T145` 核心范围与非目标边界

- **核心范围**：
  1. 在 `packages/kdoc-schema/schema.json` 的 `heading.attrs` 增补可选 `numbering`（boolean）与 `numberingStart`（integer `1..9007199254740991`）；新增 `columns`（入 `$defs.block.oneOf`，`attrs.gap` `0..64`，`content` 为 `column[]` `minItems: 2, maxItems: 6`）与 `column`（不入顶层 `block.oneOf`，`attrs.width` `10..90`，`content` 为 `block[]` `minItems: 1`），并更新 `packages/kdoc-schema/README.md`。
  2. 在 `backend/internal/kdoc/kdoc.go` 与 `scripts/kdoc-validator.mjs` 对齐支持 `maxItems`（错误消息 `must have at most <N> items`），在三端（`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap/src/nesting.mjs`、`packages/kdoc-tiptap/src/index.ts`、`backend/internal/kdoc/nesting.go`）将 `columns` 加入 `STRUCTURAL_CONTAINERS` 并实现 `nested_columns`、`columns_in_table` 写时约束（`ValidateIntegrity` 保持历史兼容），允许 `columns` 内嵌 `table`/`image`/列表/`callout` 等合法块。
  3. 刷新 `packages/kdoc-schema/fixtures/` 正反用例矩阵并同步运行 `pnpm codegen` 与 `node scripts/kdoc-tiptap-codegen.mjs write`。
- **非目标边界（严禁越界）**：
  - 不新增或修改 OpenAPI REST 路径、操作或任何数据库迁移；
  - 不在本任务实现 `@docfabric/kdoc-editor` UI、`@docfabric/kdoc-renderer` 渲染、`@docfabric/kdoc-diff` 或 `backend/internal/transfer/` 转换逻辑（归 `P2-T146`～`P2-T148`）。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，在分支 codex/editor-numbering-columns-wps 上认领并完成 P2-T145（KDoc V1 契约扩展、三端校验与代码生成）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T145-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T145.md
- 架构决策与计划：docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md（§D3、§D4）、docs/adr/ADR-065-nested-container-blocks-authoring-and-export.md（§D1）与 docs/plans/editor-numbering-columns-and-wps-import-plan.md

执行要求：
1. 检查当前 git 状态并确认位于 codex/editor-numbering-columns-wps 分支（保留工作区已有变更，不自动 push）。
2. 在 packages/kdoc-schema/schema.json 扩展 heading.attrs（可选 numbering / numberingStart）并新增 columns（入 $defs.block.oneOf，gap 0..64，minItems 2 / maxItems 6）与 column（width 10..90，content block[] minItems 1），同步更新 packages/kdoc-schema/README.md。
3. 在 backend/internal/kdoc/kdoc.go 与 scripts/kdoc-validator.mjs 对齐新增 maxItems 关键字校验（must have at most <N> items），并在 scripts/kdoc-validator.mjs、packages/kdoc-tiptap/src/{nesting.mjs,index.ts}、backend/internal/kdoc/nesting.go 同步将 columns 纳入 STRUCTURAL_CONTAINERS 及写时嵌套规则（nested_columns、columns_in_table，放行 columns 内嵌 table/image 等合法块，ValidateIntegrity 保持兼容）。
4. 补齐 packages/kdoc-schema/fixtures/ 正反用例并登记 cases.json；运行 pnpm codegen 与 node scripts/kdoc-tiptap-codegen.mjs write 同步全部生成产物。
5. 严禁修改 OpenAPI 路径/操作、数据库迁移或编辑器/渲染器/transfer 业务逻辑。
6. 运行 pnpm validate-contracts && pnpm codegen:check、node --test scripts/kdoc-validator.test.mjs、@docfabric/kdoc-tiptap lint/test/build、(cd backend && go test -v ./internal/kdoc/...) 与根级 pnpm lint && pnpm test && pnpm build（注意前置 /Users/xiaogang/sdk/go1.25.5/bin 到 PATH，全 exit 0）；完成自审复核，更新 P2-T145 Execution Record、evidence/P2-T145.md、registry.json、phase-2/README.md、DEPENDENCIES.md、STATUS.md 快照，将 P2-T146 与 P2-T147 标为 Ready 并生成下一交接文件（不自动开工）。
```
