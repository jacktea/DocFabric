# P2-T031 自审记录（自审，非独立审查）

- Reviewer: ZCode (GLM-5.3-Flash)（与实现同一模型、同一会话，无第二执行者；按仓库约定如实标注"自审，非独立审查"）
- 实现候选: `f7a112f`（`7f77963` 经自审修正 amend 而来）
- 基线: `codex/editor-absorption-batch2` @ `8c96aff`
- 复核时间: 2026-11-03

## 复核范围

`git diff 8c96aff..f7a112f` 全量 43 文件（契约链路 24 + 编辑器 9 + 测试/走查 3 + 证据 logs/screenshots/audit 7），重点逐行复核：

1. `packages/kdoc-schema/schema.json`——两节点 attrs 全可选、`required: []`、`additionalProperties:false`；节点 `required` 保持 `["type","id","content"]`（旧表格无 attrs 键合法的执行时定案）；数值域 1..1000 / 1..2000 / hex pattern 与 README/MIGRATION 文档一致。
2. `extensions.ts` 保存边界——缺省值剥离（colspan/rowspan===1）、colwidth 的 null/0 填充剥离（isUnsetOrPartialColwidth）、backgroundColor null 剥离；**不剥离**含越界整数/字符串的数组（适配器 fail-closed 防线），有单测钉死。
3. `tableCommands.ts`——canMergeTableCells 的整行跨度限制（单行选区豁免）、setCellBackground 的 positionAt 去重与同值零事务、三处 map 位置口径（`table.start + cellPos`，token 位）。
4. `tableColumnResize.ts`——pointerdown 委托与 preventDefault、拖拽期零事务、pointerup 单事务（undo 一步）、pointercancel/Escape 还原、首见 span==1 精确列宽的确定性、写入数组恒为已解析形态、写位置 `table.start + cellPos`。
5. `DocumentEditor.tsx`/`editor.css`——色板仅挂气泡（strict mode 防双挂载）、合并/拆分按钮 can* 置灰、只读态手柄 CSS 门闩。
6. `PreviewReader.tsx`——防御性读取（快照 attrs 已过校验的前提），缺省自适应不回归。
7. 走查段/单测断言与实际行为一致（结构观察 colspan、MutationObserver 保存闭环、页内 rect 同源期望）。

## 自审发现与处置

| # | 发现 | 处置 |
| --- | --- | --- |
| 1 | `tableColumnResize.ts` 头注释仍写"夹紧 40..2000"——实现中期已按单元格 CSS `min-width: 70px` 的视觉下限改为 70（与测试断言一致），注释未跟 | 已修正并 amend（`f7a112f`） |
| 2 | `ColumnDrag.onMove` 字段挂着错位的 docstring（"事务文本：…"，系 commitDrag 注释复制残留） | 已删除并 amend |
| 3 | `canSplitTableCells` 对"多格但全非合并"的 CellSelection 返回 true，点击拆分为可视 no-op（PM splitCell 对普通格无变化） | 保留：与 air-editor/PM 交互语义一致，非正确性缺陷；登记为已知行为 |
| 4 | `activeDrag` 为模块级单例（假设单编辑器实例，与仓库现有用法一致）；若拖拽中编辑器卸载，监听器存活至 pointerup 才移除 | 登记：窗口级监听有界（pointerup/pointercancel/Escape 均移除），与 P2-T030 图片拖拽同口径，不改 |
| 5 | 合并后 PM 形态 [452, 0] 留在编辑器事务链（fixTables 每事务重合成），只在保存边界剥离——编辑器内 colwidth 读取（cellWidthStyle）对 0 填充返回 null → 自适应渲染 | 符合定案（编辑器侧状态 / KDoc 落盘干净分离）；单测覆盖 |
| 6 | 复核 P2-T030-audit 在 `f7a112f` 的漂移：恰失败于本项新增的 5 个证据文件（audit.mjs/logs/3 PNG），其余零漂移——与前批次"审计冻结在自身关闭点"先例同口径 | 双录入账（台账 001-003 日志与证据文档） |

## 复核复跑（最终代码 `f7a112f`，cwd=仓库根，Go PATH `$HOME/.go/go1.25.5/bin`）

| 命令 | 结果 |
| --- | --- |
| `pnpm --filter @docfabric/admin-web test` | exit 0 — **308/308** |
| `PATH=… pnpm lint` | exit 0 |
| `PATH=… pnpm validate-contracts` | exit 0；`api-codegen check: 0.28.0, 90 operations` |
| `PATH=… pnpm test`（根） | exit 0（Node 77 + admin 308 + scripts 22/22 + 92 + Go 全包，0 fail） |
| `node scripts/kdoc-tiptap-codegen.mjs check` | exact match |
| `node docs/issues/evidence/logs/P2-T031/020-publication-smoke.mjs` | PASS（Publication V1 未改） |
| `git diff 8c96aff..f7a112f` 范围核查 | 43 文件全部落在 issue-owned 路径，无越界改动；`backend/internal/kdoc/migration.go`、`packages/kdoc-schema/migration/`、`backend/migrations/`（27 份）不在 diff 中 |

## 结论

实现候选 `f7a112f` 复核通过：契约面恰为 tableCell/tableHeader 显示 attrs、V1 版本与迁移边界逐字节未动、前两批契约面未动、保存边界与失败路径均有单测/矩阵钉死、验证证据全部为最终代码真实复跑。**自审（同模型，非独立审查）通过**，转入 Done / self_review_passed 登记。
