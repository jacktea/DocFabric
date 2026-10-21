# 下一会话提示词 — P2-T009（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T009 — 素材库、上传与选择器**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

T008 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中。**以现场 HEAD 为新任务实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T008-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT / P2-T005 / T006 / T007 / T008 均已 Done，前序 P2-T008 审计 exit 0 后才开始修改。开工后不改写或重跑 T008 历史审计；新建固定实际 HEAD 的 T009 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T009.md`。
- `docs/issues/evidence/P2-T008.md`、`P2-T008-review.md`、`P2-T008-commands.json`。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 关联原型：素材库与选择器，选定 ID `f5f6ecadf7ca4b28b1e19c302a8c1a86`（视觉与本地纠正以原型索引和最终决定共同判定）。
- `api/openapi.yaml` 0.11.0、`api/PROTOCOL.md`、ADR-010/015/016/017，Asset 管理与引用相关契约。
- 当前已有交付：T005/T006/T007/T008 的 Block-first 编辑器、Properties 侧边栏、KDoc 图片节点引用、串行自动保存/冲突处理、以及精确修订审阅。

## 细化与范围

T009 目前保持 `Planned / outline / owner=null / review=not_started`。读取依赖证据并完成 Refinement Before Ready，补齐实际模块/接口、权限/失败/状态验收和命令；复核后才转为 `execution`，`Planned → Ready → In Progress`，登记 Owner 和实际 HEAD。

- **核心实现范围**：
  1. 素材库列表与分页管理（按 Project 范围隔离）。
  2. 素材上传与进度/失败重试可恢复。
  3. 素材版本替换（Asset Version Replacement，替换产生新版本，旧版本不可变且历史引用依然锁定原版本）。
  4. 引用位置查询与引用计数展示。
  5. 默认 AltText 与编辑器节点 AltText 覆写分离语义。
  6. 在文档编辑器中集成素材选择器（Asset Picker Modal），支持直接选取插入正文图片块。
- **业务不变量**：
  - 替换素材绝不覆盖旧版本二进制或哈希；旧 Publication 与历史 Revision 固定旧 AssetVersion。
  - AltText 继承自素材元数据，但在节点上覆写后不反向污染素材默认值。
  - 仅做本地提交，不推送、不合并、不部署、不跨 Issue 执行。

## 验证、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 专项测试：前端单测、真实 Core 集成测试、Headless Chrome 自动化截图。
- 审计检查：新建 `docs/issues/evidence/P2-T009-audit.mjs`，保护所有历史文件、迁移与截图。
- 完成后先进行自审（单独自审，非独立审查），再转为 Done，并准备 P2-T010 交接。
