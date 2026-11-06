# P2-T033 自审记录（self-review）

- 日期：2026-11-06
- 审查者：ZCode (deepseek-v4.1-flash) — **同一执行模型自审，非独立审查**
- 范围：`3780250` 基线以来的工作区差异（含 2026-11-05 已存在的合同内取色器改动）与 P2-T033 新增改动

## 审查清单

| 项                                   | 结论    | 证据/说明                                                                                                                       |
| ------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------- |
| KDoc 版本仍为 1；迁移边界未动        | Pass    | `migration.go`、`migration/cases.json`、27 份 SQL 未在 diff；`pnpm validate-contracts` migration 23 cases TS/Go agreement       |
| 新 attrs 全可选、封闭对象            | Pass    | `schema.json` 四类 attrs 均 `required: []` / `additionalProperties:false`；非法枚举/越界/额外属性 fixture 两端一致拒绝          |
| 旧文档/旧 highlight/旧表格逐字节合法 | Pass    | `valid-color-border-attrs.json` 保留无 attrs 单元格与无 attrs highlight；`table-display` 单测钉死"旧表格保存后仍无 table.attrs" |
| 缺省不落盘                           | Pass    | `stripDisplayOnlyAttrs` / `stripEmptyHighlightAttrs` 剥离 null、opacity=100、未设置边框；100% 重复设置零事务单测                |
| `borderStyle:none` 与未设置可区分    | Pass    | 合同、README、命令与单测三处一致；`none` 只持久 `borderStyle`，恢复默认清四件套                                                 |
| 冲突规则与四边统一                   | Pass    | 未实现分边 attrs；README 记录 CSS collapse 规则；命令对选区每格写同一组 attrs                                                   |
| 表格外框与单元格边框独立             | Pass    | 分别存 `table.attrs` 与 cell attrs；单测验证设置外框不改变单元格状态                                                            |
| 文字颜色不加 alpha                   | Pass    | `textStyle.color` 契约未动；取色器文字颜色 A 滑杆仍禁用并注明                                                                   |
| 编辑器渲染与保存边界一致             | Pass    | renderHTML 用 `borderCss`/`cellBackgroundStyle`/`highlightBackgroundStyle`；保存边界只剥缺省，非法值 fail-closed                |
| 四个渲染面语义                       | Partial | 编辑器/PreviewReader/RevisionReview/Astro 均已接线并通过类型检查+构建；Astro 新 attrs 无独立发布快照视觉证据（见未验证项）      |
| 无新增 HTTP/迁移/事件                | Pass    | OpenAPI 仍 90 操作/58 路径；codegen check exact；无 migration/event 文件变化                                                    |
| 依赖门禁                             | Pass    | P2-T031 Done；P2-E08 批次已完成；本项为其呈现面延续                                                                             |
| 测试覆盖不重复实现                   | Pass    | 新增 17 条 admin 单测 + 1 条 adapter 显式往返；覆盖合同边界、失败路径、保存边界与真实事务链                                     |
| 浏览器走查                           | Pass    | 单元格边框/底色透明度/表格外框/文字背景四组交互均真实写入 DOM；0 page error                                                     |

## 审查中发现并已修复的问题

1. **表格左上角菜单在第一次改外框后卸载**（walkthrough 实测）。根因是 inline 面板按钮抢走 DOM selection，`findActiveTable` 只读 `window.getSelection()`。已改为 state 祖先回退，并补 Escape 关闭菜单/面板。
2. **FillColorControl 透明度被颜色回调旧值覆盖**。改为 `onColor(hex, opacity)` 单次提交；自定义面板 `onPick(hex, alpha)`。
3. **文字颜色单参回调被全局替换误伤**。tsc 首跑即发现，已修正。
4. **Adapter 对显式空 attrs 的往返**。空 attrs 无持久语义，fixture 改用旧形态；Adapter 不为此引入特殊分支（避免让 id-only 块凭空产生 `attrs:{}`）。

## 残留风险 / 未验证

- 真实 Core 编辑器旅程（`admin-editor-core.mjs` :816 冲突未解冻）未运行；fixture 模式无跨 reload 持久。
- Astro 公开站点未构造带新 attrs 的 Publication fixture 做视觉比对；当前证据为源码接线 + tsc/astro build。
- 深色主题透明背景/边框对比度未做专项评估。
- 浏览器走查只覆盖 Chromium headless；触屏/触控笔与 Firefox/Safari 未验证。
- 表格边框冲突规则依赖浏览器 CSS collapse 行为；未对"等宽不同样式"做像素级截图断言（规则已写入 README，属渲染约定）。

## 结论

**self_review_passed（自审，非独立审查）**。范围内实现、契约、测试与证据一致；已知限制已如实登记，不以 fixture 通过替代真实 Core 或发布链路验证。
