# P2-T032 自审记录（同模型，非独立审查）

- 复核范围：本 Issue 实现提交的完整 diff（2 个新增编辑器模块、`extensions.ts`、`DocumentEditor.tsx`、2 个新增单测、`scripts/admin-editor-browser.mjs` P2-T032 段、2 张新截图与纯增量 `report.json`、证据与固定审计），以及 registry/STATUS/Issue 文件。
- 复核方式：逐文件读 diff + 对最终工作区复跑验证命令 + 与 P2-E07 既有行为逐项对照。**本项为同一模型自审，不声称独立审查。**

## 逐项复核

1. **F4 分发等价性**：`bubbleView` 与原内联三元表达式逐类对照——CellSelection → table（无行内组）；表格内非空选区 → table + 仅 `TextSelection` 显示行内组（NodeSelection 在表格内仍只给表格菜单，与原行为一致）；image/attachment NodeSelection → 各自上下文；其余 → text。新增 `data-inline-marks` 只是可断言属性，不改变渲染内容。5 条单测用真实 schema/Selection 钉住五类输入。
2. **F5 顶层回归**：`+` 菜单与既有调用点未改锚点来源（`selectionBlockPos`）；单测「顶层段落」显式验证锚点即段落自身、空段落原位替换，与 P2-T021 行为一致。
3. **F5 斜杠清理**：`slashInsertTarget` 只对 `paragraph` 且 `content.size > 0` 返回清理区间；删除范围为 `pos+1 .. pos+nodeSize-1`（等价旧实现，但以段落自身而非顶层块定位）。删除后段落为空，`insertRangeAt` 必走原位替换——"插入后斜杠文本残留"在逻辑上不可达，走查再以整篇文本不含 `/引用` 兜底。
4. **F5 异步落点**：`pendingInsertAnchor` 仅在 `insert()` 的素材库/直传分支写入，`handleAssetPicked` 与上传 input 的 `onChange` 消费并清空；素材选择器关闭（`onClose`）也清空。复核了"用户取消系统文件对话框"（`onChange` 不触发）的残留场景：后续任何读取都先被新的 `insert()` 覆写或被消费路径清空，`replace*` 分支不读锚点，故无行为影响——登记为设计边界，不修。
5. **F5 位置稳定性**：锚点是位置数字而非映射对象。捕获到消费之间只有 `draftHistoryAndIds.appendTransaction`（仅 `setNodeMarkup` 改 attrs，节点尺寸不变）与自动保存（不改 doc），fixture/编辑态下位置稳定；若用户在异步片段/素材等待期间继续编辑导致位置漂移，属于登记的未验证竞态（见证据"未验证项"）。
6. **F6 分支**：`view.dragging = null` 在分支前已执行；`preventDefault + return true` 不派发任何事务，PM 默认处理被明确拒绝。走查合成 dragstart → 视口外 drop → dragend，顶层块签名完全不变。
7. **契约零变更**：`git diff` 范围不含 `api/`、`packages/`、`backend/`、依赖清单；`api-codegen check` 0.25.0 / 90 操作复现；`toKdocInput` 保存边界未改。
8. **证据口径**：走查为 fixture 页面内存保存，未声称跨 reload 或真实 Core 通过；`admin-editor-core.mjs` 第 816 行在案冲突如实登记为未验证。截图：仅新增 2 张 `P2-T032-*`，历史 PNG 逐字节恢复；`report.json` 16 行纯增量且历史条目 `sizeBytes` 保持基值。
9. **命令复核（最终工作区）**：admin-web lint 0、admin-web test 276/276、根 lint 0、validate-contracts 0、screenshots 104 张 0 页面异常；固定审计在关闭提交后运行（见证据）。

## 自审发现与处置

| # | 级别 | 发现 | 处置 |
| --- | --- | --- | --- |
| S1 | 低（已修，走查结构） | F4 走查最初用 `Shift+Home`，contenteditable 跨表格边界选到文档开头，上下文变 text | 改 5 次 `Shift+ArrowLeft` 精确选中；属走查方法问题，非产品缺陷 |
| S2 | 低（已修，走查结构） | F4 选首行单元格时气泡与浮动块工具条在定位处重叠，指针点击被工具条拦截 | 改选表格末行 data cell 避开重叠；浮动层重叠为既有实现事实，不在本项范围 |
| S3 | 低（已修，走查结构） | F5 先点击表格后段落被表格工具条命中区拦截 | 改为光标留在单元格内直接插入列表（锚点=顶层表格），再点列表项 |
| S4 | 低（登记，不修） | 系统文件对话框取消后 `pendingInsertAnchor` 残留 | 复核确认无消费者会在未覆写的情况下读取，行为无影响；登记边界 |
| S5 | 低（登记，不修） | 异步片段/素材等待期间继续编辑可致捕获锚点漂移 | 属既有异步插入形态；列入未验证竞态，不扩大本项范围 |

未发现需要修改业务代码的产品缺陷；上述修复均限于走查断言结构，产品代码在最终运行前保持同一实现。

## 结论

范围、差异与验证证据一致，零契约变更与历史证据保护可复核；同意标记 Done / self_review_passed（自审，非独立审查）。
