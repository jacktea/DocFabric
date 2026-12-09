# 列表三级循环与重排、标题多级编号、分栏布局块及 WPS 导入链接修复 — 实施计划

- 日期：2026-12-09
- 状态：**Done / `self_review_passed`（`P2-T144`～`P2-T149` 全部 Done，零数据库迁移与零新增 OpenAPI 路径，已完成连续两轮真实全栈联合验收与根级全量门禁；本地分支未 push，待用户明确调度合并/推送）**
- 关联文档：[ADR-067](../adr/ADR-067-heading-numbering-list-cycles-and-columns-block.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e31) · [联合验收证据](../issues/evidence/P2-T149.md) · [批次收口交接](../issues/handoffs/P2-E31-closeout-next-session.md)
- 批次编号：**`P2-E31`（`P2-T144`～`P2-T149`，共 6 个 Issue）**
- 建议特性分支：启动 `P2-T144` 时基于最新 `main`（当前 `93358ba2`）新建 `codex/editor-numbering-columns-wps`

---

## 1. 背景与已确认事实

1. **WPS `.docx` 链接丢失根因（经附件 `Word导入导出测试.docx` 实测确认）**：
   - 样本 `word/_rels/document.xml.rels` 中不含任何 `hyperlink` 关系；WPS 在 `word/document.xml` 中使用复杂域序列写入链接：
     `<w:fldChar w:fldCharType="begin"/>` → `<w:instrText xml:space="preserve"> HYPERLINK "https://www.baidu.com" </w:instrText>` → `<w:fldChar w:fldCharType="separate"/>` → `<w:r><w:rPr><w:rStyle w:val="11"/>...</w:rPr><w:t>百</w:t></w:r>` → `<w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/>` → `<w:r>...<w:t>度</w:t></w:r>` → `<w:fldChar w:fldCharType="end"/>`。
   - `word/styles.xml` 中 `styleId="11"` 为 `FollowedHyperlink`、`styleId="12"` 为 `Hyperlink`；`styles_parse.go` 当前仅判断 `st.ID == "Hyperlink"`。
   - 同时发现 `parse.go` 缺失 `<w:fldSimple>`、`<w:hyperlink>` 仅遍历直接 `r` 子节点、`r:id + w:anchor` 组合丢失锚点及 URL 大小写/空格规范化不足。
2. **列表三级循环样式（按用户参考图与规则确认）**：
   - 有序列表 3 层循环：第 1 层阿拉伯数字（`1. 2. 3.`）→ 第 2 层小写字母（`a. b.`）→ 第 3 层小写罗马数字（`i. ii.`）→ 第 4 层回到阿拉伯数字（`1. 2.`）……
   - 无序列表 3 层循环：第 1 层实心圆点（`•` / `disc`）→ 第 2 层空心圆点（`◦` / `circle`）→ 第 3 层实心方块（`▪` / `square`）→ 第 4 层回到实心圆点（`•`）……
3. **有序列表重排 & Heading 多级编号共存**：
   - 有序列表点击项前数字弹出下拉菜单：「开始新列表（重置为 1）」「修改编号值（自定义正整数）」「继续上一列表（首项且前驱为同级有序列表时显示）」；底层复用 `orderedList.attrs.start` 通过单事务拆分/更新/合并实现。
   - Heading 通过 `heading.attrs.{numbering, numberingStart}` 支持与有序列表共存并自动生成层级编号（`1 / 1.1 / 1.1.1`），点击标题编号弹出同款下拉菜单支持重排、自定义起始值、恢复自动续编与取消编号；同步编辑器、渲染器、TOC、读者端、Diff 与各格式导出。
4. **横向一维分栏容器块（`columns` / `column`）**：
   - 支持 2～6 栏（默认 2 栏），栏内允许放表格、图片、段落、列表、代码块、Callout 等合法块（满足两表格并排、三图片并排）；支持增删栏（删剩 1 栏自动解包）、拖拽调宽百分比、嵌套限制（禁分栏套分栏、禁表格套分栏、计入 3 层深度上限）、窄屏自动单列响应与全链路导入导出/Diff/AI 适配。

---

## 2. 交付拓扑与依赖 DAG

```text
P2-T143（Done）
  └──▶ P2-T144 [Done]   WPS Word (.docx) 复杂域/简单域超链接解析修复、样式名识别与 URL 规范化
         └──▶ P2-T145 [Done]   KDoc V1 契约扩展（heading 编号 attrs + columns/column）、三端校验器与代码生成
                ├──▶ P2-T146 [Done]   列表 3 层循环样式、有序列表点击重排与 Heading 多级编号及重排（编辑器 + 渲染器 + TOC/读者端）
                ├──▶ P2-T147 [Done]   分栏容器块（columns/column）编辑器交互、拖拽调宽与渲染器/读者端响应式布局
                └──▶ P2-T148 [Done]   HTML Codec、Diff 视图、AI 转换与 DOCX/Typst/EPUB/Markdown 全链路同步（依赖 T146 + T147）
                       └──▶ P2-T149 [Done]   P2-E31 全闭环联合验收与批次收口（WPS 样本导入 + 编辑器/读者端 Playwright + 导出往返 + 全门禁）
```

> **推进策略**：
> - `P2-T144` 零 Schema 变更，独立高优修复 WPS 导入丢链 Bug，首项直接标 `Ready`。
> - `P2-T145` 一次性完成全部 KDoc Schema 扩展、Go/TS 双端校验器对齐与 `pnpm codegen` / `kdoc-tiptap-codegen`，避免后续多次重跑代码生成。
> - `P2-T146` 与 `P2-T147` 彼此模块边界清晰（列表/标题编号 vs 分栏容器块），建议串行或清晰分文件推进并在 `P2-T148` 收拢外围转换链路，最后由 `P2-T149` 联合验收收口。
> - 全批次**零数据库迁移**，不重开既有历史 Gate。

---

## 3. Issue 拆解汇总（`P2-E31`）

| Issue ID | 标题 | 依赖 | 状态 | 核心交付物 | 主要验证门禁 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **[P2-T144](../issues/phase-2/P2-T144.md)** | WPS Word（`.docx`）复杂域/简单域超链接解析修复与 URL 规范化 | `P2-T143` | **Done** | `backend/internal/transfer/docx/{parse.go,styles_parse.go,parse_test.go}`：域状态机（`fldChar`+`instrText` 含跨 run/书签/开关）、`fldSimple`、`<w:hyperlink>` 递归解析与 `r:id+anchor`、`Hyperlink`/`FollowedHyperlink` 样式名去冗余、`normalizeImportedLinkHref` | `go test -v ./internal/transfer/docx/...`、根 `pnpm lint && pnpm test && pnpm build` |
| **[P2-T145](../issues/phase-2/P2-T145.md)** | KDoc V1 契约扩展（Heading 编号属性与 `columns`/`column` 分栏块）、三端校验与代码生成 | `P2-T144` | **Done** | `packages/kdoc-schema/schema.json` + README + fixtures、`backend/internal/kdoc/{kdoc.go,nesting.go}` + `scripts/kdoc-validator.mjs`（补 `maxItems`、`nested_columns`、`columns_in_table`、`ValidateIntegrity` 兼容）、`packages/kdoc-tiptap/`、`pnpm codegen` 与 `kdoc-tiptap-codegen` 产物 | `pnpm validate-contracts`、`pnpm codegen:check`、`kdoc-validator.test.mjs`、`@docfabric/kdoc-tiptap` 单测、`go test ./internal/kdoc/...` |
| **[P2-T146](../issues/phase-2/P2-T146.md)** | 列表 3 层循环样式、有序列表点击重排编号与 Heading 多级编号及重排 | `P2-T145` | **Done** | 共享标题多级编号计算与列表 3 层循环样式（`kdoc-renderer`、`site-renderer`）；`kdoc-editor` 可点击有序列表编号槽 + 下拉重排/自定义/续编、Heading 与有序列表共存切换、可点击标题编号重排/自定义、编辑态与读者端 TOC 编号同步 | `kdoc-renderer` / `kdoc-editor` / `admin-web` / `site-renderer` 单测与构建、Playwright 交互回归 |
| **[P2-T147](../issues/phase-2/P2-T147.md)** | 分栏容器块（`columns`/`column`）编辑器交互、拖拽调宽与双端响应式布局 | `P2-T145` | **Done** | `kdoc-editor` 注册 `columns`/`column`、`nestingPolicy.ts` 同步、`ColumnsNodeView` + 列拖拽调宽 + `ColumnPopToolbar`（增删栏/删剩 1 栏解包/比例预设）+ `NestedBlockHandles` 接入 + 斜杠/块菜单/Classic 工具栏入口；`kdoc-renderer` 与 `site-renderer` CSS Grid 响应式样式（含并排表格/图片防溢出、窄屏单列） | `kdoc-editor` / `kdoc-renderer` / `admin-web` / `site-renderer` 单测与构建、Playwright 1440/390 响应检查 |
| **[P2-T148](../issues/phase-2/P2-T148.md)** | 列表/标题编号与分栏块全链路同步（HTML Codec、Diff、AI 转换与四格式导入导出） | `P2-T146`, `P2-T147` | **Done** | `kdoc-renderer/src/{htmlCodec.ts,nestingNormalize.ts}`、`@docfabric/kdoc-diff`（对比、渲染与源码导出）、`backend/internal/transfer/{nesting_normalize.go,docx,typst,epub,markdown}`（3 层列表、标题编号、分栏块导出与往返解析）、`backend/internal/ai/{kdoc_conv.go,kdoc_translate.go,kdoc_stream.go}` 与 `search/text.go` 测试 | `kdoc-renderer` / `kdoc-diff` 单测、`go test ./internal/transfer/... ./internal/ai/... ./internal/search/...`、根全量门禁 |
| **[P2-T149](../issues/phase-2/P2-T149.md)** | `P2-E31` 全闭环联合验收与批次收口 | `P2-T148` | **Done** | 验收脚本 [`P2-T149-acceptance.mjs`](../issues/evidence/P2-T149-acceptance.mjs)、机读报告 [`P2-T149-report.json`](../issues/evidence/P2-T149-report.json)、证据 [`P2-T149.md`](../issues/evidence/P2-T149.md) 与收口交接 [`P2-E31-closeout-next-session.md`](../issues/handoffs/P2-E31-closeout-next-session.md)：真实 WPS `.docx` 导入验证、3 层循环列表 & 点击重排、Heading 多级编号重排 & TOC/读者端对齐、分栏并排双表/三图 & 调宽 & 390px 单列折行、四格式导出回归、明暗双主题 + axe 0、修复连续重排 `closeHistory` 缺陷与根级全量门禁 | 连续两轮浏览器/集成验收全绿（26/26 PASS）、`axe 0 critical/serious`、根级全门禁 exit `0` |

---

## 4. 关键技术风险与缓解措施

| 风险 | 影响 | 缓解措施 |
| :--- | :--- | :--- |
| 编辑态为有序列表/标题渲染自定义编号时写入 PM 管理的 `contentDOM` 属性 | 触发 ProseMirror `registerMutation → markDirty` 无限重绘卡死（历史上 `TabsNodeView` 踩坑） | 严格使用 `contenteditable="false"` 外置 DOM 或 ProseMirror Widget Decoration 渲染编号按钮，绝不向 `contentDOM` 内部写回 DOM 属性 |
| 拆分相邻 `orderedList` 后被 Markdown input rule / 列表操作意外自动合并 | 用户将第 3 项重排为 `1` 后编号被合并恢复为 `3` | 仅在用户显式点击「继续上一列表」或按 Backspace 跨列表删除时合并；input rule 仅在段首新输入时按需连接 |
| 宽表格或大图放入 `columns` 后撑破横向布局或产生整页横向滚动条 | 编辑态/读者端页面溢出 | 每列容器强制 `min-width: 0; overflow-wrap: anywhere;`，内部 `.kdoc-table-scroll` 独立横向滚动、图片 `max-width: 100%`；`<= 720px` 自动降级单列 |
| KDoc Schema 新增 `maxItems` 与新节点后 Go/TS 校验器错误消息或排序漂移 | `scripts/kdoc-validator.test.mjs` 与 `pnpm validate-contracts` 失败 | 在 `P2-T145` 同一步同步 `backend/internal/kdoc/kdoc.go`、`scripts/kdoc-validator.mjs`、`packages/kdoc-tiptap/src/nesting.mjs` 并以共享 fixture 矩阵双向锁死 |
| WPS 复杂域包含嵌套域（如超链接里套 `PAGEREF` 或 `IF`）或跨多个 run 拆分 `instrText` | 域状态机提前关闭或丢失 URL | 在 `P2-T144` 实现栈式域状态机（按 `begin`/`end` 配对入栈出栈），累积 `separate` 前所有 `instrText` 并仅在 `HYPERLINK` 指令解析成功时激活链接上下文 |
