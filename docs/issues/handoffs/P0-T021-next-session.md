# 下一会话提示词 — P0-T021（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T021（Contract Compatibility Tests）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T020 完成后 P0-T021 是 Phase 0 最后一项 Issue，按 PHASE-0 顺序优先 T021；其他 Issue 保持原状态，无自动认领。

先读 [AGENTS.md](file:///Users/xiaogang/github/jacktea/DocFabric/AGENTS.md)、[README.md](file:///Users/xiaogang/github/jacktea/DocFabric/README.md)、[STATUS.md](file:///Users/xiaogang/github/jacktea/DocFabric/STATUS.md)、[PLAN.md](file:///Users/xiaogang/github/jacktea/DocFabric/PLAN.md)、[docs/issues/README.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/README.md)、[registry.json](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/registry.json)、[P0-T021.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-0/P0-T021.md)、PHASE-0 全部相关验收、ADR 索引及正文、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵。依赖以 registry 为准，预期 `[P0-T020]`（应 Done）。核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，沿用 `codex/p0-t001-workspace`。

T020 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见 T020 最终回复；也可用
`git log -1 --format='%H %s' -- docs/issues/evidence/P0-T020.md` 定位）。
开工前运行：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T020.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T020-audit.mjs
```

T020 审计固定实际前置并保护历史非本项文件、T018 Compose 交付、四份已交付迁移、生成绑定/server/worker 字节、正式契约、CI workflow 字节与根/lint 范围集成断言；只在 T021 变更前复跑。T021 另建自己的固定实际基线审计。保留全部旧 audit/commands/evidence 字节；不 reset、覆盖或清理其他任务工作。

T020 边界须知：CI workflow 已交付但**远端从未实际运行**（本仓库无 GitHub 远端授权，未 push），远端结果保持"待验证"；T021 不得声称远端 CI 已通过，也不得用本地通过冒充远端证据。CI 基线只含 `checks`（frozen install + toolchain:check/lint/test/build/validate-contracts/codegen:check，两 job 共用）与 `migration-smoke`（db:smoke 一次性容器 + 失败诊断）；`db:constraints`/`server:smoke`/`worker:smoke` 仍为本地验收，T021 如扩展 CI 需说明理由并同步 toolchain 文档与审计。

T021 范围：Contract Compatibility Tests——KDoc fixture 可被 TS 和 Go 同时读取且结论一致（非法结构/版本不得被一端悄悄接受）；Publication fixture 可被 Renderer 使用（固定快照）；OpenAPI 生成的 TS client 与服务端 contract 一致；固定版本/修订、Locale 输出和 WorkingCopy 冲突协议的跨端 fixture 结果一致。非目标：用 Gate 状态替代运行证据、宣称完整授权/搜索/发布已实现。同时复核 P0-EXIT 所需联合证据；Gate 判定按 [GATES](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/GATES.md) 的实际证据标准，完成 Issue 不等于自动放行 P0-EXIT。

本地无 GitHub 远端授权：不 push、不创建远端 Issue/workflow 运行记录之外的动作需与新会话授权一致；交付本地提交即可。完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性，注明自审非独立审查，通过才 Done。P0-EXIT 判定是独立动作，未放行前不得宣称 Phase 0 退出。创建本地提交，报告精确 SHA/分支/工作区/限制；按实际结果准备后续提示词（若 P0-EXIT 证据齐备，可准备 Gate 复核材料；否则明确缺口），只准备不执行。
