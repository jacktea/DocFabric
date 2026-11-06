# 颜色 / 边框合同扩展方案（未登记 Issue，待授权）

- 日期：2026-11-05
- 来源：用户提供的取色器/边框交互规范（文字颜色、文字背景、单元格底色、边框样式/粗细/颜色、透明度），要求编辑器内所有相关功能统一按该规范调整。
- 状态：**已执行**（2026-11-06 用户授权；登记为 [P2-T033](../phase-2/P2-T033.md)，Done / self_review_passed）。执行时定案与证据见该 Issue 与 [P2-T033 证据](../evidence/P2-T033.md)；本文保留为方案来源。

## 1. 本次已落地（合同内）

| 能力                                                                    | 状态           | 说明                                                                                                          |
| ----------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| 统一取色器组件（预设色板 +「+」自定义面板：SV 渐变、色相、HEX/R/G/B/A） | 已落地         | `apps/admin-web/src/components/editor/ColorPickerPanels.tsx`、`src/editor/color.ts`；表格气泡与正文气泡共用。 |
| 文字颜色                                                                | 已接线         | 写 `textStyle.color`（KDoc 允许 6 位 HEX）。                                                                  |
| 单元格底色                                                              | 已接线         | 写 `tableCell/tableHeader.backgroundColor`（6 位 HEX）。                                                      |
| 文字背景                                                                | 仅受控黄色高亮 | `highlight` 在 V1 无 attrs，面板只提供「无 / 黄色高亮」并注明待扩展。                                         |
| 透明度滑杆                                                              | 展示但禁用     | 合同无 alpha 存储位。                                                                                         |
| 边框面板                                                                | 未实现         | 合同无边框 attrs（见下）。                                                                                    |

## 2. 合同冲突点（精确文件）

| 需求                  | 当前合同                                                                                                                                                                                                                     | 冲突                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 文字背景多色 + 透明度 | `packages/kdoc-schema/schema.json` → `$defs.highlight`：只允许 `{type:"highlight"}`，`additionalProperties:false`；`packages/kdoc-schema/README.md` 明确「V1 highlight 使用消费者的受控默认样式，不接受颜色/CSS/任意 attrs」 | 无法持久化背景颜色/透明度 |
| 文字颜色透明度        | `$defs.textStyle.attrs.color`：`^#[0-9a-fA-F]{6}$`                                                                                                                                                                           | 无 alpha 通道             |
| 单元格底色透明度      | `$defs.tableCell/tableHeader.attrs.backgroundColor`：6 位 HEX                                                                                                                                                                | 无 alpha                  |
| 单元格边框            | `tableCell/tableHeader.attrs` 仅 `colspan/rowspan/colwidth/backgroundColor`                                                                                                                                                  | 无任何边框属性            |
| 表格整体边框          | `$defs.table` 只有 `id`                                                                                                                                                                                                      | 无边框属性                |

## 3. 拟议的 KDoc V1 加法式扩展

原则：沿用既有 V1 扩展惯例（P2-T029/T030/T031）——只加可选 attrs、缺省不落盘、`additionalProperties:false` 保持封闭、版本仍为 1、旧文档逐字节不变。

### 3.1 文字背景（highlight）

```json
"highlight": {
  "type": "object",
  "properties": {
    "type": { "const": "highlight" },
    "attrs": {
      "type": "object",
      "properties": {
        "color": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" },
        "opacity": { "type": "integer", "minimum": 1, "maximum": 100 }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  "required": ["type"],
  "additionalProperties": false
}
```

- 无 `attrs` 的旧 highlight 仍合法，语义 = 消费者受控默认样式（现有黄色）。
- `opacity` 省略 = 100。
- 编辑期渲染 `<mark style="background-color: rgba(r,g,b,a)">`；PDF/公开站点渲染由同一规则派生。

### 3.2 单元格 / 表格边框

采用扁平 attrs（与现有 `backgroundColor` 风格一致，避免嵌套对象给 Go 校验器子集增加关键字）：

- `tableCell` / `tableHeader` 新增可选：
  - `borderStyle`: enum `none | solid | dashed | dotted`
  - `borderWidth`: integer `1..8`（px）
  - `borderColor`: `^#[0-9a-fA-F]{6}$`
  - `borderOpacity`: integer `1..100`
- `table` 新增同名四个可选 attrs（表格整体外框）。
- 缺省（无任何 border）→ 走现有 CSS（1px 实线 #d8dbe7），旧文档零改写。
- `borderStyle:"none"` 表示显式无边框（与"未设置"区分：后者继承默认）。
- 执行时必须定案（本文不预设）：相邻单元格边框合并规则（collapsed border 谁优先）、四边统一还是分边（截图只展示统一整圈）、表格整体边框与单元格边框的叠加/覆盖关系、`borderWidth` 上限。

## 4. 落地链路（按依赖顺序）

1. `packages/kdoc-schema/schema.json`：新增上述 attrs；同步 `packages/kdoc-schema/README.md`（语义边界）与 `MIGRATION.md`（V1 内加法扩展、version 仍 1）。
2. `packages/kdoc-schema/fixtures/cases.json`：新增合法组合（highlight 带色/带透明度、单元格边框、表格边框、旧形态无 attrs）与反例（3 位 hex、alpha=0/101、非法 style、越界 width、额外属性）。更新 Go/TS 校验器共用的 fixture 计数断言。
3. `node scripts/kdoc-tiptap-codegen.mjs` 再生 `packages/kdoc-tiptap/src/generated/*`；Adapter 补 highlight attrs 与单元格/表格边框 attrs 的双向映射（`src/index.ts`），并加往返单测。
4. `node scripts/api-codegen.mjs write` 再生 `backend/internal/kdoc/schema.gen.go`、`api.gen.go`、core-client schema；`check` 必须零差异。
5. OpenAPI 版本 bump（当前 0.28.0 之后的下一个 0.x）并在 info.description 记录扩展；`api/fixtures/cases.json` 补正反用例；`openapi-contract.test.mjs` 计数同步。
6. 编辑器：
   - `extensions.ts`：highlight mark 增 `color/opacity` attrs；tableCell/tableHeader/table 增边框 attrs 与渲染（CSS 字符串）；
   - 保存边界 `toKdocInput`：剥离缺省/未设置（null、opacity=100、无边框）；
   - `ColorPickerPanels`：启用透明度滑杆（`alphaEnabled`），文字背景增加多色预设；
   - 新增 `BorderPanel`：样式四选一（无/实线/虚线/点线）+ 粗细四档 + 颜色色板 +「+」自定义 + 不透明度，按截图 3 的交互；
   - 接线：单元格边框写 `tableCell/tableHeader`；表格整体边框写 `table`（入口放在表格左上角菜单）。
7. 渲染一致性：编辑器、`RevisionReview`、`PreviewReader`、公开站点（Astro reader）与 PDF 渲染都必须消费同一 attrs 语义；`packages/publication-schema` 冒烟（整体携带 KDoc，不新增 schema）。
8. 测试：纯逻辑（颜色/alpha 组合、边界夹取）、adapter 往返、Go/TS 校验器一致、保存边界剥离、浏览器走查（单元格多选/整表、透明度、边框样式）。
9. 文档与证据：按 registry Issue 建 Execution Record、audit、截图与命令日志；本方案届时转为该 Issue 的「执行时定案」。

## 5. 需要产品/合同确认的问题

1. 边框是四边统一，还是需要上/右/下/左分别设置？（截图仅统一整圈，建议先做统一。）
2. 相邻单元格边框的优先级（后设置覆盖 / 选中区域统一 / 取更粗）？
3. 表格整体边框与单元格边框同时设置时的层叠规则？
4. 文字透明度是否真的需要（文字颜色通常不透明；背景色透明度更有意义）？
5. 公开站点的深色主题下，透明背景/边框是否需要额外的对比度约束（参照 Analytics/主题规则）？
