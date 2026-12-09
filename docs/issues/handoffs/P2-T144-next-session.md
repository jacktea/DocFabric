# P2-T144 Next-Session Handoff — WPS Word（`.docx`）复杂域/简单域超链接解析修复与 URL 规范化

- **当前状态**：`P2-E31`（列表三级循环与重排、标题多级编号、分栏布局块及 WPS 导入链接修复）已完成立项规划、[ADR-067](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)、[实施计划](../../plans/editor-numbering-columns-and-wps-import-plan.md) 与 `P2-T144`～`P2-T149` 拆解登记。
- **下一可执行任务**：[`P2-T144`](../phase-2/P2-T144.md)（状态 **`Ready`**，依赖 `P2-T143` 已 Done；待用户显式授权启动，不自动开工）。

## 1. 当前进度摘要

1. **实测样本根因确认**：已解析用户提供的 WPS 样本 `Word导入导出测试.docx`，确认 WPS 在 `word/_rels/document.xml.rels` 中未写 `hyperlink` 关系，而是在 `word/document.xml` 中写入 OOXML 复杂域序列：
   - `<w:fldChar w:fldCharType="begin"/>` → `<w:instrText xml:space="preserve"> HYPERLINK "https://www.baidu.com" </w:instrText>` → `<w:fldChar w:fldCharType="separate"/>` → `<w:r><w:rPr><w:rStyle w:val="11"/>...</w:rPr><w:t>百</w:t></w:r>` → `<w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/>` → `<w:r>...<w:t>度</w:t></w:r>` → `<w:fldChar w:fldCharType="end"/>`。
   - `word/styles.xml` 中 `styleId="11"` 为 `FollowedHyperlink`、`styleId="12"` 为 `Hyperlink`；现有 `styles_parse.go` 仅判断 `st.ID == "Hyperlink"`。
2. **批次就绪**：已在 [registry.json](../registry.json) 登记 `P2-E31`（`P2-T144`～`P2-T149`），首项 `P2-T144` 为独立零 Schema 变更的 Bug 修复任务。

## 2. 关键代码与契约锚点

- **Issue 与设计文档**：
  - [docs/issues/phase-2/P2-T144.md](../phase-2/P2-T144.md)
  - [docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md](../../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md)（§D1）
  - [docs/plans/editor-numbering-columns-and-wps-import-plan.md](../../plans/editor-numbering-columns-and-wps-import-plan.md)
- **核心代码位置**：
  - `backend/internal/transfer/docx/parse.go`（`parseParagraphInlineChildren`、`parseRunNode`、`entries["word/_rels/document.xml.rels"]` 查找）
  - `backend/internal/transfer/docx/styles_parse.go`（`ResolveRunProps` 中 `inHyperlink` 字符样式过滤）
  - `backend/internal/transfer/import_model.go`（`IsSafeKDocLinkHref`）
  - `backend/internal/transfer/docx/parse_test.go`（新增表驱动回归用例）

## 3. `P2-T144` 核心范围与非目标边界

- **核心范围**：
  1. 在 `parse.go` 引入支持嵌套的 OOXML 复杂域状态机（`begin` / 跨 run 拼接 `instrText` / `separate` / 结果 run 透传 `activeLinkHref` 与 `inHyperlink` / `end`），解析 `HYPERLINK` 指令（引号/无引号 URL、`\l` 锚点、`\o`/`\t`/`\n`/`\m`/`\h` 开关与转义）。
  2. 补齐 `<w:fldSimple w:instr="...">` 解析；将 `<w:hyperlink>` 改为递归行内解析，支持嵌套 `<w:smartTag>`/`<w:customXml>`/`<w:sdt>`/`<w:ins>`、优先按关系命名空间读取 `r:id` 及 `r:id + w:anchor` 组合合并；`word/_rels/document.xml.rels` 查找容错大小写。
  3. 更新 `styles_parse.go` 的 `ResolveRunProps`，在 `inHyperlink == true` 时同时按 `st.ID` 与 `st.Name` 匹配 `Hyperlink` / `FollowedHyperlink`，去除多余紫字/下划线 mark。
  4. 新增安全 URL 规范化（去首尾空白、协议小写、`www.` 补 `https://`、路径空格 `%20` 编码），严格保持 `transfer.IsSafeKDocLinkHref` 安全拦截与 `ImportWarningLinkTargetUnresolved` 告警。
  5. 在 `parse_test.go` 补齐覆盖 WPS 样本同构结构及全部边界/安全反例的单测。
- **非目标边界（严禁越界）**：
  - 严禁修改 `packages/kdoc-schema/schema.json`、`api/openapi.yaml` 或任何数据库迁移（归 `P2-T145`）；
  - 严禁修改 `@docfabric/kdoc-editor`、`@docfabric/kdoc-renderer`、列表/标题编号或分栏块代码（归 `P2-T146`～`P2-T148`）。

## 4. 可直接复制的下一会话启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，认领并完成 P2-T144（WPS Word（.docx）复杂域/简单域超链接解析修复与 URL 规范化）。

参考起点：
- 交接文件：docs/issues/handoffs/P2-T144-next-session.md
- 目标 Issue：docs/issues/phase-2/P2-T144.md
- 架构决策与计划：docs/adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md（§D1）与 docs/plans/editor-numbering-columns-and-wps-import-plan.md

执行要求：
1. 检查当前 git 状态，保留工作区现有改动，基于当前 main 新建特性分支 codex/editor-numbering-columns-wps 推进（不自动 push）。
2. 在 backend/internal/transfer/docx/parse.go 实现支持嵌套的 OOXML 复杂域状态机（w:fldChar begin/separate/end + 跨 run 拼接 w:instrText 的 HYPERLINK 指令解析，支持引号/无引号 URL、\l 锚点与标准开关，兼容文本 run 间穿插 w:bookmarkStart/End），补齐 w:fldSimple 解析，重构 w:hyperlink 为递归行内解析（支持 r:id 命名空间优先、r:id+w:anchor 合并、w:smartTag/w:customXml/w:sdt/w:ins 穿透）并兼容 rels 路径大小写。
3. 在 backend/internal/transfer/docx/styles_parse.go 更新 ResolveRunProps，在 inHyperlink=true 时同时按 st.ID 与 st.Name 匹配 Hyperlink/FollowedHyperlink，避免 WPS 数字 styleId 产生冗余颜色/下划线 mark。
4. 新增安全 URL 规范化（去空白、协议小写、www. 补 https://、空格编码），仍严格通过 transfer.IsSafeKDocLinkHref 校验并拦截 javascript:/file:/data: 等危险协议产生 ImportWarningLinkTargetUnresolved。
5. 严禁修改 packages/kdoc-schema/schema.json、OpenAPI、数据库迁移或前端编辑器/渲染器代码。
6. 在 backend/internal/transfer/docx/parse_test.go 补齐覆盖 WPS 样本同构 XML 及全部正反边界的单测；运行 (cd backend && go vet ./internal/transfer/... && go test -v -count=1 ./internal/transfer/...) 与根级 pnpm lint && pnpm test && pnpm build（全 exit 0）；完成自审复核，更新 P2-T144 Execution Record、docs/issues/evidence/P2-T144.md、registry.json、phase-2/README.md、DEPENDENCIES.md、STATUS.md 快照，将 P2-T145 标为 Ready 并生成 docs/issues/handoffs/P2-T145-next-session.md（不自动开工）。
```
