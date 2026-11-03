# P2-T029 自审记录（同模型，非独立审查）

- 复核范围：本 Issue 的完整 diff —— KDoc Schema/fixtures/README/MIGRATION、kdoc-tiptap 生成物与 Adapter、Go 内嵌 schema、OpenAPI 0.26.0 与 api fixtures、编辑器（`extensions.ts`/`blockFormat.ts`/`DocumentEditor.tsx`/`editor.css`/`PreviewReader.tsx`）、单测与走查段、证据/台账/固定审计、registry/STATUS/Issue 文件。
- 复核方式：逐文件读 diff + 在最终工作区复跑验证命令 + 与冻结基线（AGENTS.md 的 KDoc/发布语义）逐项对照。**本项为同一模型自审，不声称独立审查。**

## 逐项复核

1. **契约面方向正确**：与 P2-T032 相反，本项必须改契约。复核 `git diff` 确认 schema/fixtures/cases.json/kdoc-tiptap 生成物/schema.gen.go/openapi.yaml/api fixtures/manifest 全部在范围内，且固定审计显式断言这些文件已变更。
2. **仍是 V1**：`schema.json#/properties/version/const == 1`；`backend/internal/kdoc/migration.go` 与 `packages/kdoc-schema/migration/cases.json` 逐字节未改；`backend/migrations/` 仍 27 份；无 source-schema/转换步骤。扩展是加法式（新 mark、可选 attrs），旧文档不需要迁移也不会被补默认值。
3. **封闭性**：textStyle attrs `additionalProperties:false`；color 只有 6 位 hex pattern（`#fff`/颜色名/rgb 全拒）；fontSize integer 10..72（小数/越界拒）；align 封闭 enum；indent 1..6（0 与 7 拒）。没有引入任意 CSS/令牌/fontFamily/letterSpacing。反例 fixtures 与两端校验器一一对应（Ajv 与 Go 解释器共用同一断言；`kdoc-validator.test.mjs` 的 Go 复算断言通过）。
4. **缺省不落盘**：paragraph attrs 可选（`required` 不含 attrs），heading 仍要求 attrs（level）。Adapter 用 codegen 的 `attrsRequired` 区分：paragraph 空 attrs 不输出 `attrs:{}`，codeBlock 等必填节点保持 `attrs:{}`。复核旧文档往返：无新 attrs 的 paragraph/heading 往返 JSON 逐字段相等（单测"旧文档向后兼容"）。
5. **唯一保存边界**：`toKdocInput` = JSON 深拷贝 → 单元格 display-only 剥离 → paragraph/heading null/0 排版剥离 → textStyle null 属性与空 mark 剥离。未新增第二条写入路径；autosave/手动保存/提审仍共用。空 textStyle mark 无任何样式属性，删除不丢语义。
6. **编辑器语义**：`textStyle` 只用于编辑期 `<span style>` 显示，序列化走 marks.attrs；色板为封闭 8 色、字号为 7 档预设（无 `<input type="color">`）；改一项时保留另一项（PM 同类型 mark 会被替换，已显式合并）；块菜单对齐/缩进仅对 paragraph/heading 出现，`left`/0 写 null；Tab 兜底在列表/表格分支之后，触顶/触底返回 false（焦点可离编辑器），未破坏 P2-T024 表格 Tab 导航与 P2-T019 列表 sink/lift（单测与历史走查同时验证）。
7. **类型与渲染**：`KDocMark` 改为 type 判别联合，`link` 分支收窄读 href（PreviewReader 行为不变）；块级 style 用 CSS 字符串（PM DOMOutputSpec 不支持对象）；`pnpm lint`/`tsc` 与 admin build 全过。
8. **OpenAPI**：仅版本 0.25.0 → 0.26.0 + description + 2 条 KDoc 承载用例；操作数 90、路径 58 不变；`api-codegen check` 复现。未新增 HTTP 接口，未改 Publication/事件/迁移。
9. **Publication 语义**：未改 publication schema；注入格式的 `airplm/normal.json` 经 `createPublicationValidator` 仍 valid。快照"整体携带 KDoc"的既有语义不变。
10. **证据口径**：screenshots 为 fixture 页面内存保存，未声称跨 reload 或真实 Core 通过；fixture 预览按种子重载，格式保留未验证；站点 Renderer 渲染属 Non-goals。历史 PNG 逐字节恢复、`report.json` 历史 `sizeBytes` 保持基值，仅新增 3 条 P2-T029 条目。
11. **命令复核（最终工作区）**：admin-web test 284/284、admin-web lint 0、admin-web build 0、根 lint 0、validate-contracts 0（0.26.0/90）、根 test 0、screenshots 0（107 张 0 页面异常）、fixed audit 0（关闭提交后运行）。

## 自审发现与处置

| # | 级别 | 发现 | 处置 |
| --- | --- | --- | --- |
| S1 | 中（已修，产品缺陷） | 块级 `style` 用对象传给 ProseMirror，DOMOutputSpec 只接受字符串，实测 style 被清空（对齐/缩进在编辑器中不可见） | 改为构建 CSS 字符串；走查实测 `text-align`/`margin-left` 生效 |
| S2 | 中（已修，产品缺陷） | Adapter 因 paragraph 新增 attrs 属性而给旧形态输出 `attrs:{}`，改变既有序列化形状 | codegen 元数据增 `attrsRequired`，空 attrs 仅在 schema 必填时输出 |
| S3 | 低（已修，类型） | `KDocMark` 联合类型使 PreviewReader 的 `mark.attrs?.href` 失去收窄 | 改为 type 判别联合并分支收窄；渲染行为不变 |
| S4 | 低（已修，走查方法） | P2-T021 历史断言写死旧块菜单条目 | 按新菜单更新为 12 项；产品行为变更本身是交接要求 |
| S5 | 低（已登记，不修） | Tab 缩进改变正文 Tab 默认焦点移动（6 档内无法用 Tab 离开） | 按交接要求实现；触顶返回 false 让焦点可离开，登记为键盘可达性取舍，未做屏幕阅读器实测 |
| S6 | 低（已登记，不修） | textStyle 空 `attrs` 结构合法但无语义 | 共享关键字子集不含 anyOf/minProperties；编辑器不产生空 mark、保存边界丢弃，README 明确"至少一项才有语义" |

## 结论

范围、差异与验证证据一致；契约扩展为 V1 内加法式，旧文档与迁移边界可逐字节复核；Publication/事件/HTTP 操作面未扩大。同意标记 Done / self_review_passed（自审，非独立审查）。
