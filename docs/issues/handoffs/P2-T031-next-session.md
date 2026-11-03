# 下一会话提示词 — P2-T031（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T031 — 表格显示契约扩展（colspan/rowspan/colwidth/backgroundColor）**。继续 `codex/editor-absorption-batch2`（P2-E08 批次分支，当前关闭点以 `git log -1` 为准，P2-T032、P2-T029、P2-T030 已 Done）；先检查 cwd/branch/HEAD/status，保护全部已有提交、证据、契约文件与 27 份迁移。**不** push/merge/deploy，不启动其他任务，不调用其他外部执行模型。

## 必须读取与当前基线

1. `AGENTS.md`、`README.md`、`STATUS.md`、`docs/issues/README.md`、`docs/issues/registry.json`（P2-T031 当前 Planned / execution / owner null，依赖 P2-E07 Done）。
2. 本项规格 [P2-T031](../phase-2/P2-T031.md)、批次入口 [P2-E08](../phase-2/README.md#p2-e08)、同链路先例 [P2-T029](../evidence/P2-T029.md)/[P2-T030](../evidence/P2-T030.md)（各自 evidence/-commands.json/-review.md/-audit.mjs 是本轮定案：契约扩展、V1 内 additive、执行时定案入账、audit 方向断言）。
3. **必读契约链路**：`packages/kdoc-schema/schema.json`（`tableCell`/`tableHeader` def）、`fixtures/cases.json`（当前 67 条）、`packages/kdoc-schema/README.md` + `MIGRATION.md`、`scripts/kdoc-tiptap-codegen.mjs`、`scripts/kdoc-validator.mjs`、`scripts/api-codegen.mjs`、`backend/internal/kdoc/schema.gen.go`（DO NOT EDIT）、`packages/kdoc-tiptap/src/index.ts`。
4. **必读表格链路**：`apps/admin-web/src/editor/extensions.ts`（`displayOnlyCellAttrs` 与 tableCell/tableHeader 注册、`tableRoles`、`toKdocInput` 的 `stripDisplayOnlyAttrs`）、`tableCommands.ts`（prosemirror-tables 1.8.5 陷阱：computeMap 需 colspan/rowspan attrs、header_cell 词汇、moveTableRow attrs-in-place 反转）、`DocumentEditor.tsx` 的 TableActions 气泡；P2-T024 证据（display-only 方案的来龙去脉）。
5. 先现场检查：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
node docs/issues/evidence/P2-T030-audit.mjs
node scripts/api-codegen.mjs check
```

`P2-T030-audit.mjs` 在关闭点 exit 0；本交接文档提交后它会恰失败于该文件（交接不属 P2-T030 owned 白名单，预期漂移，与 T029/T032 先例同口径）。开工判定用认领前那次运行并双录入账。

## 任务边界（严格）

- 只完成 P2-T031；完成后报告结果并只准备下一项交接提示词（P2-E08 批次收尾/EXIT 或调度方指定），不自动执行。
- 本项**必须**有契约变更：schema/fixtures/生成物（TS + Go）/README+MIGRATION/openapi 版本与 API fixture 增量全部落地；固定审计按"契约面确有变更"方向设计（复用 P2-T030-audit 结构，注意它还断言"P2-T029/T030 面未动"——本项要相应换成"前两批面未动"）。
- 版本仍为 **1**：V1 内 attrs 扩展不触发迁移（`backend/internal/kdoc/migration.go` 与 `packages/kdoc-schema/migration/` 不动，迁移目录零新增）。
- 旧文档兼容钉死：无新 attrs 的表格往返逐字节不变（P2-E07 的 display-only 现状就是目标形状，转正后行为不回退）。
- 唯一保存边界不变：`editorJSON` → `toKdocInput` → 适配器 fail-closed；snippet 链路共用。**保存边界决策必须定案入账**（移除 `stripDisplayOnlyAttrs` 则同步单测；保留则说明理由）。
- 合并完整性（map 一致性）不在 schema 层校验（建议维持 Issue 建议方案）：schema 只约束数值域；合并完整性由编辑器命令（prosemirror-tables fixTables/命令不变量）保证 + fixture 覆盖典型合并形态；语义补检边界写清。

## 契约链路（顺序即依赖）

1. `schema.json`：`tableCell`/`tableHeader` attrs 从"不允许"改为可选对象：`colspan`/`rowspan`（正整数 ≥1，执行时定案上限——建议 ≤1000 或与 PM 惯例对齐）+ `colwidth`（正整数非空数组，prosemirror-tables 惯例——执行时定案：数组长度语义/是否允许 null 元素要写清，PM 的 colwidth 数组可含 null）+ `backgroundColor`（6 位 hex，与 textStyle color 同 pattern）。两节点 `required` 是否加 `attrs`（建议加，同 codeBlock/heading 口径，`attrsRequired` 自动生效）执行时定案。
2. `fixtures/cases.json`（+ `cases/*.json`）：正反矩阵——合法 colspan/rowspan/colwidth/backgroundColor 组合、合并态典型形态（rowspan 跨行 + colspan 跨列混合）、单值边界（1、上限）、越界/零/负数/小数、非法 hex（`#fff`）、非法 colwidth（空数组/含 0/含小数）、额外属性、**无新 attrs 的旧表格合法**。当前矩阵 67 条；新增后同步 `scripts/kdoc-migration.test.mjs`、`backend/internal/kdoc/migration_test.go` 计数与 `README.md` 条数描述。
3. README（tableCell/tableHeader 行 + 新语义段：合并态 map 完整性边界）+ MIGRATION（V1 additive 续写本项）。
4. `node scripts/kdoc-tiptap-codegen.mjs write` → `check`；`pnpm --filter @docfabric/kdoc-tiptap build` 更新 dist。
5. `node scripts/api-codegen.mjs write` → `check` 再生 `schema.gen.go`（Go 关键字子集已支持 integer/enum/min-max/array?——**colwidth 的 array/minItems/items 校验需现场确认 Go 子集是否覆盖，若缺则按 P2-T029 先例扩 Go 关键字子集并同步 TS 消息模板，这是本项最大契约风险点**）。
6. openapi 版本 bump **0.27.0 → 0.28.0** + `api/fixtures/cases.json` 惯例增量（仍不新增 HTTP 操作；用既有 `saveWorkingCopy`/`createDocument` 请求体承载合法/非法表格 attrs）。同步 `scripts/openapi-contract.test.mjs` 计数断言（当前 281 / invalid 92）。
7. 编辑器（`extensions.ts` + `tableCommands.ts` + `DocumentEditor.tsx`）：
   - tableCell/tableHeader 的 colspan/rowspan/colwidth 从 display-only 转正（KDoc 合法 attrs）；backgroundColor 新增（编辑期 style，封闭色板，同 T029 口径）。
   - 启用 prosemirror-tables `mergeCells`/`splitCell`（1.8.5 的 computeMap 依赖此刻已合法）；列宽拖拽手写 pointer（参照 T030 拖拽模式：拖拽期 DOM 预览、pointerup 一次事务写入 colwidth、可编辑+选中限定）；表格气泡加"单元格背景色"封闭色板。
   - 保存边界定案并同步单测；`P2-T024` 的 display-only 注释与 `P2-E07-audit` 断言按新现状更新（审计只护历史文件，不阻新增）。
8. 固定审计 `docs/issues/evidence/P2-T031-audit.mjs`：断言契约面确有变更、历史两批契约面（T029/T030 的具体形状）未动、迁移 + 27 份 SQL 保护、矩阵计数注册、registry/STATUS 关闭一致、codegen 复现新版本、截图纯增量与 `report.json` 历史 `sizeBytes` 基值。

## 验证（全部在最终代码上复跑）

- `PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm lint`（根）
- `pnpm --filter @docfabric/admin-web test` 与 `pnpm --dir apps/admin-web build`（截图前必须重建 dist）
- `PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm validate-contracts`（Go PATH 用 `$HOME/.go/go1.25.5/bin`）
- `PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm test`（Node + Go；Go 命令 cwd=backend）
- `node scripts/admin-web-screenshots.mjs`：新增 P2-T031 走查段（合并→保存→重开→拆分——注意 fixture 无跨 reload 持久化，重开持久只能单测+保存实证，按 T030 口径登记；列宽拖拽→保存→结构断言；底色色板；旧表格不受影响；只读态无编辑入口）；**8080 必须空闲**——按既定授权 recipe 停止本机后端（SIGTERM `./bin/docfabric-server`），跑完按 `PGPORT=15432` 全量 env recipe 复启，前后 `/healthz`=200 且未认证 401 一致
- 发布快照冒烟：带合并态/底色 attrs 的表格 KDoc 通过 Publication V1 校验（不改 publication schema；注意引用块 binding 口径与显示 attrs 无关——T030 冒烟先例）

已知陷阱（前序批次实测，直接沿用处置）：fixture/matrix 计数断言三处同步（migration.test.mjs、migration_test.go、README）；api fixtures 用文本插入不用脚本整文件重写（T030 台账 000 号日志）；PM 的 style 只接受 CSS 字符串；浏览器把颜色归一化 rgb（断言 computed style）；工具栏/气泡可能同时挂载同名控件（定位加容器作用域，T030 strict mode 先例）；prosemirror-tables 1.8.5 的 attrs 陷阱集见 P2-T024 证据；重载恢复缓存横幅先丢弃再交互；截图 `report.json` 重建按 HEAD 的 `ensure_ascii` 形式合并并保持历史 `sizeBytes` 基值（T030 台账）；logs 需 `git add -f`（`.gitignore` 忽略 `*.log`）。

## 交付

- Execution Record / 证据 / 命令台账 / 自审（注明"自审，非独立审查"）/ 固定审计；如实登记执行时定案项、实现失败与未验证项（真实 Core 冲突、跨 reload 持久化、fixture 预览、触屏指针等按 T029/T030 先例登记）。
- 同步 registry（Done / self_review_passed）、STATUS、目标 Issue 与必要 README；实现与关闭各一笔本地提交（+ 交接提示词一笔）。
- 完成后报告：结果、验证 exit code、未验证项，并按调度方指示准备下一条交接提示词（不启动）。
