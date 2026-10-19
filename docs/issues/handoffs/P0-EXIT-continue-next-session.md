# 下一会话提示词 — P0-EXIT 继续补证据（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 仅继续 **P0-EXIT（Architecture Bootstrap Exit）** 的缺口复核；本文件只准备，不执行，不自动启动 Phase 1。先核对本次用户明确授权；没有 push/远端执行授权时，仅检查本地材料并保持 Gate 未放行，不自行触发外部动作。

必读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、GATES.md#p0-exit、PHASE-0 全部退出标准、八份 ADR 与索引、最终设计决定/选定稿及纠正/状态矩阵、T018～T021 的 Issue/evidence/commands，以及 P0-EXIT.md、P0-EXIT-commands.json、P0-EXIT-audit.mjs。检查全部 21 项 Done 依赖与证据，而非仅看状态。RustFS 是 T018 已批准的 MinIO 替代，不重开决定。

本轮固定实际基线为 `codex/p0-t001-workspace@07b11042175e6f78a7d9ffbeb36fd43562926a51`。交付提交不把自身 SHA 写入同一提交，使用：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- docs/issues/evidence/P0-EXIT.md
node docs/issues/evidence/P0-EXIT-audit.mjs
```

审计仅在新变更前复跑；保留既有修改，沿用分支。若继续更新 Gate/registry，建立该轮固定实际 HEAD 的新 audit/commands/evidence，保留本轮和 T018～T021 历史文件，不把旧审计改到新基线，也不在旧 audit 的当前树适用范围之外声称通过。

当前唯一 Phase 0 退出证据缺口：**GitHub Actions 从未实际运行**，无 run URL/head SHA/runner 结果。frozen install、六项根检查、四 Docker smoke 本地均已通过；这不等于 CI 通过。完整持久 Compose 三服务与四入口启停证据沿用 T018/T019，本轮未重启持久栈且保护其文件字节。迁移 smoke 若有应用 PGDATABASE，显式 `PGDATABASE=docfabric_migration_smoke pnpm db:smoke`。业务授权、服务并发/幂等、提审批准、搜索运行隔离和发布原子性留后续阶段，fixture probe 不是业务 Server。

恢复条件：有明确远端授权后，先确认目标 repository/branch、当前 Git 状态、候选确切提交及正式 workflow；只在授权范围推送/运行，记录 URL、head SHA、runner 环境与 `checks` / `migration-smoke` 两 job 的实际结果，保留失败并修复重跑。也可核验用户提供的对应确切候选提交的实际运行证据。不能用另一个 SHA 的绿灯、workflow 静态检查或本地同命令结果关闭缺口。若未来补证据提交只改文档，明确运行覆盖 SHA、后续差异与字节保护，不伪称 CI 覆盖新 HEAD。

未满足标准则 Gate 保持 Blocked，报告具体原因与恢复条件；材料复核通过与 Gate 放行分别表述。全部退出标准满足后先 Review，再独立审查或单独自审并注明性质，通过才 Done。同步 Gate Execution Record、registry、STATUS 与新证据；只提交授权范围内的本地结果，报告精确 SHA、验证和限制。下一新会话提示词只准备，不自动执行：未放行则继续补缺口；放行后才准备 P1-T001，并先复核正式契约、Phase 1 依赖/规格、范围、验收和本地提交要求。
