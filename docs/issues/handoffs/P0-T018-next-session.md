# 下一会话提示词 — P0-T018（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T018（Docker Compose）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T017 完成后下一依赖就绪候选为 T018，按 PHASE-0 顺序优先 T018；其他 Issue 保持 Planned，无自动认领。

先读 [AGENTS.md](file:///Users/xiaogang/github/jacktea/DocFabric/AGENTS.md)、[README.md](file:///Users/xiaogang/github/jacktea/DocFabric/README.md)、[STATUS.md](file:///Users/xiaogang/github/jacktea/DocFabric/STATUS.md)、[PLAN.md](file:///Users/xiaogang/github/jacktea/DocFabric/PLAN.md)、[docs/issues/README.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/README.md)、[registry.json](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/registry.json)、[P0-T018.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-0/P0-T018.md)、PHASE-0 全部相关验收、ADR 索引及正文、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵。依赖以 registry 为准，预期 `[P0-T012]`（已 Done）。核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，沿用 `codex/p0-t001-workspace`。

T017 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见最终回复）。
开工前运行：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T017.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T017-audit.mjs
```

T017 审计固定实际前置并保护历史非本项文件、四份已交付迁移、生成绑定/probe/server/worker 字节、Astro site-renderer 骨架、Admin Web 骨架、其他 93 Issue/9 Gate/32 Epic；只在 T018 变更前复跑。T018 另建自己的固定实际基线审计。保留全部旧 audit/commands/evidence 字节；不 reset、覆盖或清理其他任务工作。

T018 范围：本地开发基础设施容器编排（PostgreSQL 17.2、MinIO、Meilisearch），配置 deploy/ 目录或根 Compose 配置、环境变量示例与启停脚本验证；非目标：Redis/Kafka（Phase 0 不引入）、生产集群部署、实际发布或额外服务。

执行本次根 toolchain:check/lint/test/build/validate-contracts/codegen:check。完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性，注明自审非独立审查，通过才 Done。P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/工作区/限制；按实际候选准备下一任务提示词，只准备不执行。无 push/发布/部署/远程 Issue/外部模型授权。
