# 下一会话提示词 — P0-T020（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T020（CI Baseline）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T019 完成后下一依赖就绪候选为 T020，按 PHASE-0 顺序优先 T020；其他 Issue 保持 Planned，无自动认领。

先读 [AGENTS.md](file:///Users/xiaogang/github/jacktea/DocFabric/AGENTS.md)、[README.md](file:///Users/xiaogang/github/jacktea/DocFabric/README.md)、[STATUS.md](file:///Users/xiaogang/github/jacktea/DocFabric/STATUS.md)、[PLAN.md](file:///Users/xiaogang/github/jacktea/DocFabric/PLAN.md)、[docs/issues/README.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/README.md)、[registry.json](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/registry.json)、[P0-T020.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-0/P0-T020.md)、PHASE-0 全部相关验收、ADR 索引及正文、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵。依赖以 registry 为准，预期 `[P0-T019]`（应 Done）。核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，沿用 `codex/p0-t001-workspace`。

T019 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见 T019 最终回复；也可用
`git log -1 --format='%H %s' -- docs/issues/evidence/P0-T019.md` 定位）。
开工前运行：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T019.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T019-audit.mjs
```

T019 审计固定实际前置并保护历史非本项文件、T018 Compose 交付、四份已交付迁移、生成绑定/server/worker 字节、正式契约、根 README 工作流与根/部署两份环境样例一致性断言；只在 T020 变更前复跑。T020 另建自己的固定实际基线审计。保留全部旧 audit/commands/evidence 字节；不 reset、覆盖或清理其他任务工作。

T020 范围：CI Baseline——把当前可复验检查纳入 CI（Go/TS test、lint/build、JSON Schema/OpenAPI validation、PostgreSQL migration smoke）。注意：仓库当前没有任何 CI workflow（`.github/` 不存在）；根命令入口、frozen install、工具链固定版本读取（`.go-version`/`.node-version`/`packageManager`）与迁移 smoke 的 Docker 需求已在 `docs/development/toolchain.md` 固定，CI 必须调用同一根命令，不得用空命令或 `|| true` 替代检查；需要数据库的检查要可重现服务准备并保留失败日志。远端 CI 实际未运行时如实标为待验证，不把本地通过当 CI 通过。非目标以 Issue 文件为准；生产部署、覆盖率虚假门槛不在本项。P0-T021（Contract Compatibility Tests）保持后续候选。

本地无 GitHub 远端授权：不 push、不创建远端 Issue/workflow 运行记录之外的动作需与新会话授权一致；交付本地提交即可。完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性，注明自审非独立审查，通过才 Done。P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/工作区/限制；按实际候选准备下一任务提示词（预期 P0-T021，Contract Compatibility Tests），只准备不执行。
