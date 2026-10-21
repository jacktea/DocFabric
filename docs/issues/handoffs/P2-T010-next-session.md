# 下一会话提示词 — P2-T010（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T010 — Snippet 管理、编辑与引用升级**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

T009 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中。**以现场 HEAD 为新任务实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T009-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT / P2-T004 / T005 / T006 / T007 / T008 / T009 均已 Done，前序 P2-T009 审计 exit 0 后才开始修改。开工后不改写或重跑 T009 历史审计；新建固定实际 HEAD 的 T010 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T010.md`。
- `docs/issues/evidence/P2-T009.md`、`P2-T009-review.md`、`P2-T009-commands.json`。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 关联原型：复用片段管理与引用升级，选定 ID `c73c8d55c7fa43f7902df6f0e4fbdb97`（视觉与本地纠正以原型索引和最终决定共同判定）。
- `api/openapi.yaml` 0.11.0、`api/PROTOCOL.md`、ADR-010/015/016/017，Snippet 管理与引用升级相关契约。
- 当前已有交付：T005-T008 编辑器与修订审校、T009 素材库与选择器；KDoc 中 `snippetRef` 固定精确已批准修订；显式升级只改消费者草稿并重新提审。

## 细化与范围

T010 目前保持 `Planned / outline / owner=null / review=not_started`。读取依赖证据并完成 Refinement Before Ready，补齐实际模块/接口、权限/失败/状态验收和命令；复核后才转为 `execution`，`Planned → Ready → In Progress`，登记 Owner 和实际 HEAD。

- **核心实现范围**：
  1. Snippet 列表与管理（Project 范围隔离，支持搜索、状态筛选）。
  2. Snippet 独立编辑与精确不可变修订审校（独立 WorkingCopy 与批准流程）。
  3. 引用升级（Explicit Upgrade）：消费者文档节点只固定已批准修订；当 Snippet 有更高版本时提示显式升级；升级仅修改草稿并重新提审，绝不静默升级。
  4. 引用位置反向查询（ListSnippetReferences）。
- **业务不变量**：
  - Snippet 引用永远锁定精确已批准修订（`revision_no`）；不存在“latest”浮动引用。
  - 消费者草稿显式升级不自动触碰已发布站点；旧 Publication 继续固定历史制品。
  - 仅做本地提交，不推送、不合并、不部署、不跨 Issue 执行。

## 验证、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 专项测试：前端单测、真实 Core 集成测试、Headless Chrome 自动化截图。
- 审计检查：新建 `docs/issues/evidence/P2-T010-audit.mjs`，保护所有历史文件、迁移与截图。
- 完成后先进行自审（单独自审，非独立审查），再转为 Done，并准备 P2-T011 交接。
