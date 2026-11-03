# 下一会话提示词 — P2-T030（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T030 — 图片显示契约扩展（width/height/align + 拖拽缩放）**。继续 `codex/editor-absorption-batch2`（P2-E08 批次分支，当前关闭点 `0bbb183`；P2-T032、P2-T029 已 Done）；先检查 cwd/branch/HEAD/status，保护全部已有提交、证据、契约文件与 27 份迁移。**不** push/merge/deploy，不启动 T031，不调用其他外部执行模型。

## 必须读取与当前基线

1. `AGENTS.md`、`README.md`、`STATUS.md`、`docs/issues/README.md`、`docs/issues/registry.json`（P2-T030 当前 Planned / execution / owner null）。
2. 本项规格 [P2-T030](../phase-2/P2-T030.md)、批次入口 [P2-E08](../phase-2/README.md#p2-e08)、刚关闭的 [P2-T029 证据](../evidence/P2-T029.md)/[自审](../evidence/P2-T029-review.md)（同一契约链路的执行先例与本轮定案）。
3. **必读契约链路**：`packages/kdoc-schema/schema.json`（`image` def 与 `$defs/id`）、`fixtures/cases.json`、`packages/kdoc-schema/README.md` + `MIGRATION.md`、`scripts/kdoc-tiptap-codegen.mjs`、`scripts/kdoc-validator.mjs`、`scripts/api-codegen.mjs`、`backend/internal/kdoc/schema.gen.go`（DO NOT EDIT）、`packages/kdoc-tiptap/src/index.ts`。
4. **必读图片链路**：`apps/admin-web/src/editor/imageNodeView.ts`、`imageDisplay.ts`、`imageUpload.ts`、`components/editor/DocumentEditor.tsx` 的 image 气泡/工具栏、`components/assets/assetPreview.ts`；ADR-017（assetId/altText/版本语义）、P2-T025 证据。
5. 先现场检查：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
node docs/issues/evidence/P2-T029-audit.mjs
node scripts/api-codegen.mjs check
```

`P2-T029-audit.mjs` 在 `0bbb183` exit 0；本交接文档提交后它会恰失败于该文件（交接不属 P2-T029 owned 白名单，预期漂移，与 T029/T032 先例同口径）。开工判定用认领前那次运行并双录入账。

## 任务边界（严格）

- 只完成 P2-T030；完成后报告结果并只准备 P2-T031 交接提示词，不自动执行。
- 本项**必须**有契约变更：schema/fixtures/生成物（TS + Go）/README+MIGRATION/openapi 版本与 API fixture 增量全部落地；固定审计按"契约面确有变更"方向设计（可复用 P2-T029-audit 结构）。
- 版本仍为 **1**：V1 内 attrs 扩展不触发迁移（`backend/internal/kdoc/migration.go` 与 `packages/kdoc-schema/migration/` 不动，迁移目录零新增）。
- ADR-017 不动摇：`assetId` 仍是唯一字节引用；**不引入 src/srcset/URL**；`altText` 的"省略/空串/非空"三态语义不变；替换素材产生新版本、旧 Publication 固定旧版本，显示 attrs 不参与版本解析。`width`/`height`/`align` 只影响呈现。
- 唯一保存边界不变：`editorJSON` → `toKdocInput` → 适配器 fail-closed；snippet 链路共用。
- 发布快照整体携带 KDoc，attrs 自然进快照（publication-schema 不改，冒烟核对即可）。

## 契约链路（顺序即依赖）

1. `packages/kdoc-schema/schema.json`：`image.attrs` 增可选 `width`/`height`（**正整数 px，执行时定案上限**——建议 ≤2000，且要求成对或允许单边？执行时定案并写清渲染语义）与 `align`（enum `left/center/right`）。保持 `additionalProperties:false`、`assetId` 必填、`altText` 语义不变；不引入百分比/浮点/字符串单位。
2. `fixtures/cases.json`（+ 按需 `cases/*.json`）：正反矩阵——合法尺寸/对齐组合、单边尺寸（若允许）、越界/零/负数/小数、非法 align、额外属性、**无新 attrs 的旧图片合法**（向后兼容必须钉死）。当前矩阵 59 条；新增后同步 `scripts/kdoc-migration.test.mjs` 与 `backend/internal/kdoc/migration_test.go` 的数量断言、`packages/kdoc-schema/README.md` 的条数描述。
3. `packages/kdoc-schema/README.md`（image 行 + 新语义段）+ `MIGRATION.md`（V1 additive 段落续写本项；version 仍 1、旧文档等价、迁移不补默认值）。
4. `node scripts/kdoc-tiptap-codegen.mjs write` → `check`；确认 `packages/kdoc-tiptap/src/index.ts` 对 image 新 attrs 双向透传（Adapter 无需特判时保持原样；`KDocMark` 类型已是判别联合，勿回退）。`pnpm --filter @docfabric/kdoc-tiptap build` 更新 dist（admin-web 测试/构建消费 dist）。
5. `node scripts/api-codegen.mjs write` → `check` 再生 `backend/internal/kdoc/schema.gen.go`（Go 关键字子集已支持 enum/minimum/maximum/integer，预计无需改 Go 源码）。
6. `scripts/kdoc-validator.mjs` 共享矩阵 TS/Go 一致（经 `pnpm validate-contracts`，Go PATH 用 `$HOME/.go/go1.25.5/bin`）。
7. 编辑器（`extensions.ts` + `imageNodeView.ts` + `DocumentEditor.tsx`）：
   - `image` 节点注册 `width`/`height`/`align` attrs（缺省不写；现有 `attrs([...], {id:null})` 帮助函数需按 P2-T029 的 `attrsRequired` 语义确认序列化形状：image 的 attrs 必填，空 attrs 仍须输出）。
   - NodeView 按 attrs 渲染尺寸/对齐（`<img>` 的 width/height 或容器 style；缺省保持当前自适应/最大宽度行为）；**保持 `reference-block`/`data-block-id`/`contenteditable=false`/可选中/占位与错误态**（P2-T017/P2-T025 不变量）。
   - 拖拽缩放：手写 pointer 事件（无需新依赖），锁宽高比、上限夹紧、最小尺寸；只在 `view.editable` 时挂 handle；拖拽结束一次性派发 `setNodeMarkup`（一次事务，undo 一步）；只读态按 attrs 渲染、无 handle。NodeView 当前构造函数只有 `{node, view}` + ref——需要改为接收 `update`/`getPos`（或经 ref）才能回写 attrs，注意 Tiptap NodeView 生命周期与 props.update。
   - 气泡/工具栏：image 上下文加"左/中/右"对齐（现有 image 气泡/contextual toolbar），缺失时给出当前值。
   - 键盘可调作为增强（可选，不做不算失败；若做需保证不抢 Tab）。
8. openapi 版本 bump **0.26.0 → 0.27.0** + `api/fixtures/cases.json` 惯例增量（不新增 HTTP 操作：仍 90 操作 / 58 路径；用既有 `createDocument` 或图片相关请求体承载合法/非法新 attrs）。同步 `scripts/openapi-contract.test.mjs` 的 case 计数断言（当前 279 / invalid 91）。
9. 固定审计 `docs/issues/evidence/P2-T030-audit.mjs`：断言契约面确有变更（schema/fixtures/生成物/openapi 0.27.0）、历史文件与 27 份迁移逐字节保护、registry/issue/STATUS 关闭一致、codegen 复现新版本、历史截图字节与 `report.json` 历史 `sizeBytes` 基值。

## 验证（全部在最终代码上复跑）

- `PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm lint`（根）
- `pnpm --filter @docfabric/admin-web test` 与 `pnpm --dir apps/admin-web build`（截图前必须重建 dist）
- `PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm validate-contracts`（kdoc-validator / kdoc-tiptap check / api-codegen check 新版本）
- `PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm test`（Node + Go；Go 需 1.25.5 PATH）
- `node scripts/admin-web-screenshots.mjs`：新增 P2-T030 走查段（拖拽缩放 → 保存 → 结构/尺寸断言；三档对齐；旧图片无 attrs 不受影响；只读态按 attrs 渲染且无 handle）；**8080 必须空闲**——按既定授权 recipe 停止本机后端（go run 包装 + 二进制 SIGTERM），跑完按 `PGPORT=15432` 全量 env recipe 复启，前后 `/healthz`=200 且未认证 401 一致
- 发布快照冒烟：带新 attrs 的 image KDoc 通过 Publication V1 校验（不改 publication schema）

已知走查陷阱（P2-T029 实测，直接沿用处置）：段首处理恢复缓存横幅（`recoveryPending` 使编辑器 disabled，气泡/工具条不出现）；fixture 预览按种子重载（只断言只读语义）；PM 的 `style` 只接受 CSS 字符串（对象会被清空）；浏览器把颜色/尺寸归一化（用 computed style 或属性断言）；历史块菜单/工具栏条目断言会随新增控件漂移（按新集合更新，不做放宽）。

截图与证据：新增 `P2-T030-*` 截图；`report.json` 纯增量；P2-T022 两张按设计重摄后 `git checkout` 恢复 HEAD 字节并保持 report 历史 `sizeBytes` 基值；`docs/issues/evidence/logs/P2-T030/` 日志需 `git add -f`（仓库 `.gitignore` 忽略 `*.log`）。

## 交付

- Execution Record / 证据 / 命令台账 / 自审（注明"自审，非独立审查"）/ 固定审计；如实登记执行时定案项、实现失败与未验证项（真实 Core `admin-editor-core.mjs` :816 冲突、跨 reload 持久化、fixture 预览、真实鼠标拖拽分支均按先例登记）。
- 同步 registry（Done / self_review_passed）、STATUS、目标 Issue 与必要 README；实现与关闭各一笔本地提交（+ 交接提示词一笔）。
- 完成后报告：结果、验证 exit code、未验证项，并只准备 `docs/issues/handoffs/P2-T031-next-session.md`（不启动）。
