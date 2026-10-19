# 下一会话提示词 — P0-T019（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T019（Local Developer Workflow）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T018 完成后下一依赖就绪候选为 T019，按 PHASE-0 顺序优先 T019；其他 Issue 保持 Planned，无自动认领。

先读 [AGENTS.md](file:///Users/xiaogang/github/jacktea/DocFabric/AGENTS.md)、[README.md](file:///Users/xiaogang/github/jacktea/DocFabric/README.md)、[STATUS.md](file:///Users/xiaogang/github/jacktea/DocFabric/STATUS.md)、[PLAN.md](file:///Users/xiaogang/github/jacktea/DocFabric/PLAN.md)、[docs/issues/README.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/README.md)、[registry.json](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/registry.json)、[P0-T019.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-0/P0-T019.md)、PHASE-0 全部相关验收、ADR 索引及正文、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵。依赖以 registry 为准，预期 `[P0-T014, P0-T015, P0-T016, P0-T017, P0-T018]`（应全部 Done）。核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，沿用 `codex/p0-t001-workspace`。

T018 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见最终回复）。
开工前运行：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T018.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T018-audit.mjs
```

T018 审计固定实际前置并保护历史非本项文件、四份已交付迁移、生成绑定/server/worker 字节、正式契约、三服务 Compose 交付（digest 与 `backend/migrations/manifest.json` 交叉断言）；只在 T019 变更前复跑。T019 另建自己的固定实际基线审计。保留全部旧 audit/commands/evidence 字节；不 reset、覆盖或清理其他任务工作。

T019 范围：本地开发者工作流——`.env.example` 与启动说明；目标：新开发者克隆仓库后，不阅读聊天记录即可启动基础环境（PostgreSQL 17.2、RustFS 1.0.3 [S3 兼容，2026-10-19 人工决定替代 MinIO]、Meilisearch v1.55.0）。注意与 T018 已交付 `deploy/.env.example` / `deploy/README.md` 的衔接：T019 面向整体开发工作流（infra + 迁移 + 应用入口），必要时补充根级示例或文档链接，不得重复或矛盾。非目标以 Issue 文件为准；生产部署、CI（T020）不在本项。

执行本次根 toolchain:check/lint/test/build/validate-contracts/codegen:check。完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性，注明自审非独立审查，通过才 Done。P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/工作区/限制；按实际候选准备下一任务提示词（预期 P0-T020，CI Baseline），只准备不执行。无 push/发布/部署/远程 Issue/外部模型授权。
