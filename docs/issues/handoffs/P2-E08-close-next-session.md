# 下一会话提示词 — P2-E08 批次收尾（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-E08 批次收尾核对与登记**（P2-T032 / P2-T029 / P2-T030 / P2-T031 四项契约扩展已全部 Done / self_review_passed）。继续 `codex/editor-absorption-batch2`（当前关闭点以 `git log -1` 为准：T031 关闭提交在其上，实现 `f7a112f`、关闭一笔、本交接一笔）；先检查 cwd/branch/HEAD/status，保护全部已有提交、证据、契约文件与 27 份迁移。**不** push/merge/deploy，不启动其他任务，不调用其他外部执行模型。

## 背景

P2-E08（air-editor 能力吸收批次 2，KDoc 契约扩展）四项全部完成：T032 零契约收尾（F4/F5/F6）、T029 文字格式（textStyle color/fontSize + align/indent）、T030 图片显示（width/height/align + 拖拽缩放）、T031 表格显示（colspan/rowspan/colwidth/backgroundColor + 合并拆分/列宽拖拽/底色）。批次共同形态：**KDoc V1 内加法式扩展，`version:1` 与迁移边界逐字节未动（27 份 SQL 不变）**，OpenAPI 0.25.0 → **0.28.0**（90 操作 / 58 路径不变），共享矩阵 49 → **80** 条（TS/Go 两端逐条一致），每项各自固定审计在自身关闭点 exit 0。批次未合并、未 push——与 batch1（`codex/editor-absorption-batch1`）同状态，合并/推送由用户调度。

## 收尾核对清单（全部只读 + 如实登记，不改业务代码/契约）

1. 必读：`AGENTS.md`、`STATUS.md`、`docs/issues/registry.json`、[P2-E08 批次入口](../phase-2/README.md#p2-e08)、四项证据 [P2-T032](../evidence/P2-T032.md)/[P2-T029](../evidence/P2-T029.md)/[P2-T030](../evidence/P2-T030.md)/[P2-T031](../evidence/P2-T031.md)。
2. 现场复核批次终态：

```sh
git status --short --branch && git rev-parse HEAD && git log -6 --oneline
node scripts/api-codegen.mjs check          # 预期 0.28.0, 90 operations
node scripts/kdoc-validator.mjs             # 预期 80 entries consistent
node docs/issues/evidence/P2-T031-audit.mjs # 预期 exit 0（本批次最后一项的固定审计）
```

3. registry 四项均 Done / self_review_passed、epic P2-E08 的 issue_ids 完整；STATUS 顶部四条交付段齐全；四个固定审计文件在位（T032/T029/T030 的审计在自身关闭点 exit 0、在当前 HEAD 恰失败于后续批次 owned 文件属预期漂移，与前批次"批次内白名单冻结"口径一致，双录不修）。
4. 收尾产物（唯一应写的文档）：`STATUS.md` 顶部追加一条 **P2-E08 批次收尾段**（4/4 Done、契约增量汇总 0.25.0→0.28.0、矩阵 49→80、未 push/merge、与 batch1 的叠加关系、下一候选清单），以及 registry `updated_at` 如需刷新。**不新建 Issue、不动代码**。

## 下一候选清单（只汇报，不启动；由调度方拍板）

- **Phase 4 读者侧**：P4-T004（读者 Publication 索引与切换）起，P4-T004～T008 Ready/待调度（依赖 P3-EXIT Done 已满足）。
- **编辑器线后续候选（未登记，需先立 Issue）**：Word/Markdown 导入导出批次、命名锚点/图片热区、合并限制 UX（整行跨度被拒时的替代引导）、`canSplitTableCells` 对多格普通选区的 no-op 行为、`admin-editor-core.mjs` :816 在案冲突的解冻任务（真实 Core 编辑器旅程自 P2-E05 起持续未验证）。
- batch1（`codex/editor-absorption-batch1`）与 batch2 均未合并：如用户要求合并/推送，须显式授权后执行。

## 已知漂移与陷阱（直接沿用处置）

- 更早批次的固定审计在当前 HEAD 会失败于后续 owned 文件（预期，不修；各审计在自身关闭点 exit 0）。
- 截图套件要求 **8080 空闲**：按既定授权 recipe 停止本机后端（SIGTERM `./bin/docfabric-server`），跑完按 `PGPORT=15432` 全量 env recipe 复启，前后 `/healthz`=200 且未认证 401 一致。
- `logs/*.log` 被 `.gitignore` 忽略，入册需 `git add -f`。
- Go 命令 cwd=backend，PATH 用 `$HOME/.go/go1.25.5/bin`。

## 交付

- 收尾核对结果（含四项审计状态、registry/STATUS 终态核对）如实登记；STATUS 收尾段一笔本地提交（含 P2-T031 的 030-audit.log——`git add -f`）。
- 完成后报告：批次终态、验证 exit code、未验证项；下一任务由调度方指定后再准备对应交接提示词（不自动启动）。
