# 下一会话提示词 — P2-T029（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T029 — 文字格式契约扩展（textStyle color/fontSize + paragraph/heading align/indent）**。继续 `codex/editor-absorption-batch2`（P2-E08 批次分支，当前关闭点 `ee109ef`，P2-T032 已 Done）；先检查 cwd/branch/HEAD/status，保护全部已有提交、证据、契约文件与 27 份迁移。**不** push/merge/deploy，不启动 T030/T031，不调用其他外部执行模型。

## 必须读取与当前基线

1. `AGENTS.md`、`README.md`、`STATUS.md`、`docs/issues/README.md`、`docs/issues/registry.json`（P2-T029 当前 Planned / execution / owner null）。
2. 本项规格 [P2-T029](../phase-2/P2-T029.md)、批次入口 [P2-E08](../phase-2/README.md#p2-e08)、刚关闭的 [P2-T032 证据](../evidence/P2-T032.md) 与 [自审](../evidence/P2-T032-review.md)（同批次插入/气泡/保存边界机制）。
3. **必读契约链路**：`packages/kdoc-schema/schema.json`、`fixtures/cases.json`（及 `fixtures/cases/*.json` 命名惯例）、`packages/kdoc-schema/README.md` + `MIGRATION.md`、`scripts/kdoc-tiptap-codegen.mjs`、`scripts/kdoc-validator.mjs`、`scripts/api-codegen.mjs`、`backend/internal/kdoc/schema.gen.go`（DO NOT EDIT）、`packages/kdoc-tiptap/src/`（Adapter 的 mark/attr 映射与 generated 产物）、`apps/admin-web/src/editor/extensions.ts`、`components/editor/DocumentEditor.tsx` 的气泡/块菜单。
4. 先现场检查：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
node docs/issues/evidence/P2-T032-audit.mjs
node scripts/api-codegen.mjs check
```

`P2-T032-audit.mjs` 在 P2-T032 关闭点 `ee109ef` **exit 0**；本交接文档提交后它恰失败于该文件（交接不属 P2-T032 owned 白名单，预期漂移，与 P2-E07 audit 先例同口径）。开工判定用认领前那次运行并双录入账。

## 任务边界（严格）

- 只完成 P2-T029；完成后报告结果并只准备 P2-T030 交接提示词，不自动执行。
- 本项**必须**有契约变更（与 T032 相反）：`schema.json`、fixtures、生成物（TS + Go）、README/MIGRATION、openapi 版本与 fixture 惯例增量都要落地；审计脚本按"契约 diff 方向反转"设计。
- 版本仍为 **1**：V1 内 attrs/mark 扩展不触发迁移（`backend/internal/kdoc/migration.go` 不动，迁移目录零新增）。
- 保持 KDoc 哲学：封闭枚举、`additionalProperties:false`、未知值 fail-closed；不引入任意 CSS/令牌、letterSpacing 等。
- ADR-017/022 不动摇：图片 assetId/altText/版本语义不受显示 attrs 影响；发布快照整体携带 KDoc，attrs 自然进快照（publication-schema 冒烟核对即可，不改 schema）。
- 唯一保存边界不变：`editorJSON` → `toKdocInput` → 适配器 fail-closed；snippet 链路共用。

## 契约链路（顺序即依赖）

1. `packages/kdoc-schema/schema.json`：新增 `textStyle` mark（`color` 6 位 hex `^#[0-9a-fA-F]{6}$`；`fontSize` 整数 px）；`paragraph`/`heading` attrs 增 `align`（enum `left/center/right/justify`）与 `indent`（整数档位）。**执行时定案**：字号范围（建议 10–72 闭区间）、indent 档位与渲染映射（建议 0–6，0=无缩进）、mark 与既有 marks 的互斥/叠加规则（`code` 文本不得带 marks 的既有约束需一并核对）。
2. `fixtures/cases.json`（+ 按需 `fixtures/cases/*.json`）：正反矩阵——合法组合、非法 hex、越界字号、非法 align/indent、`textStyle` 属性缺失/额外属性、**无新 attrs 的旧文档合法**（向后兼容必须钉死）。
3. `packages/kdoc-schema/README.md`（语义边界）+ `MIGRATION.md`（V1 内扩展、version 仍 1 不 bump 的说明与旧文档口径）。
4. `node scripts/kdoc-tiptap-codegen.mjs` 再生 TS generated → `node scripts/kdoc-tiptap-codegen.mjs check`；确认 `packages/kdoc-tiptap` Adapter 对新 mark/attrs 的双向映射（必要时补映射与单测）。
5. `node scripts/api-codegen.mjs write` 再生 `backend/internal/kdoc/schema.gen.go` → `node scripts/api-codegen.mjs check`。
6. `scripts/kdoc-validator.mjs` 共享矩阵 TS/Go 一致（经 `pnpm validate-contracts`，Go PATH 用 `$HOME/.go/go1.25.5/bin`）。
7. 编辑器：`extensions.ts` 注册 `textStyle` mark（`renderHTML` 仅用于编辑期显示，序列化仍走 KDoc attrs）、`paragraph`/`heading` 的 `align`/`indent` attrs（含缺省不写）；气泡颜色（封闭色板，不用系统自由拾色器）与字号下拉；块菜单/气泡对齐与缩进（Tab 缩进兜底现有列表行为之后，不破坏 P2-T024 表格 Tab 导航）。
8. openapi 版本 bump **0.25.0 → 0.26.0** + `api/fixtures/` 惯例增量（不新增 HTTP 操作；只随 KDoc 契约版本）。
9. 固定审计 `docs/issues/evidence/P2-T029-audit.mjs`：**必须断言契约面确有变更**（schema/fixtures/生成物/openapi 版本）、历史文件与迁移逐字节保护、registry/issue/STATUS 关闭一致、codegen 复现新版本。

## 验证（全部在最终代码上复跑）

- `pnpm lint`（根；Go PATH `$HOME/.go/go1.25.5/bin`）
- `pnpm --filter @docfabric/admin-web test` 与 `pnpm --dir apps/admin-web build`（截图前必须重建 dist）
- `pnpm validate-contracts`（含 kdoc-validator / kdoc-tiptap check / api-codegen check 新版本）
- 根 `pnpm test`（Node + Go；Go 需 1.25.5 PATH）
- `node scripts/admin-web-screenshots.mjs`：新增 P2-T029 走查段（设色/字号/对齐/缩进 → 保存 → 重开/结构断言；旧文档无新 attrs 不受影响；只读态不可编辑）；**8080 必须空闲**——按既定授权 recipe 停止本机后端（go run 包装 + 二进制），跑完按 `PGPORT=15432` 全量 env recipe 复启，前后 `/healthz`=200 且未认证 401 一致
- 发布快照冒烟：attrs 随 KDoc 通过 Publication V1 校验（不改 publication schema）

截图与证据：新增 `P2-T029-*` 截图；`report.json` 纯增量；P2-T022 三张按设计重摄后 `git checkout` 恢复 HEAD 字节并保持 report 历史 `sizeBytes` 基值。

## 交付

- Execution Record / 证据 / 命令台账 / 自审（注明"自审，非独立审查"）/ 固定审计；如实登记执行时定案项、实现失败与未验证项。
- 同步 registry（Done / self_review_passed）、STATUS、目标 Issue 与必要 README；实现与关闭各一笔本地提交。
- 完成后报告：结果、验证 exit code、未验证项，并只准备 `docs/issues/handoffs/P2-T030-next-session.md`（不启动）。
