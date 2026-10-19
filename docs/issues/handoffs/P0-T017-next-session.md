# 下一会话提示词 — P0-T017（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T017（Astro Renderer Skeleton）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T016 完成后依赖候选为 T017/T018，按 PHASE-0 顺序优先 T017；其他 Issue 保持 Planned，无自动认领。

先读 [AGENTS.md](file:///Users/xiaogang/github/jacktea/DocFabric/AGENTS.md)、[README.md](file:///Users/xiaogang/github/jacktea/DocFabric/README.md)、[STATUS.md](file:///Users/xiaogang/github/jacktea/DocFabric/STATUS.md)、[PLAN.md](file:///Users/xiaogang/github/jacktea/DocFabric/PLAN.md)、[docs/issues/README.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/README.md)、[registry.json](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/registry.json)、[P0-T017.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-0/P0-T017.md)、PHASE-0 全部相关验收、ADR 索引及正文（重点 ADR-002 模块边界、ADR-004 站点与发布制品、ADR-005 读者端静态生成）、最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵。依赖以 registry 为准，预期 `[P0-T008]`（已 Done）。核对 Done 证据后才 Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，沿用 `codex/p0-t001-workspace`。

T016 实际前置为干净的 `cea9ee3345bbfcf542cd2988079967d3d59e26c8`（T015 交付提交）。
T016 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见最终回复）：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T016.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T016-audit.mjs
```

T016 审计固定实际前置并保护历史非本项文件、四份已交付迁移、生成绑定/probe/server/worker 字节、go.mod/go.sum、其他 93 Issue/9 Gate/32 Epic；只在 T017 变更前复跑，不要把旧审计的“其他 Issue 不变”当成后续全局回归。T017 另建自己的固定实际基线审计。保留全部旧 audit/commands/evidence 字节；不 reset、覆盖或清理其他任务工作。

必读 T015～T016 Issue/evidence/commands/audit、[packages/publication-schema/README.md](file:///Users/xiaogang/github/jacktea/DocFabric/packages/publication-schema/README.md)、[docs/development/toolchain.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/development/toolchain.md)（新内容接入规则：真实子包必须提供 lint/format/test/build 脚本，缺失即失败）、根 package/pnpm-workspace 与 pnpm-lock 现状。T016 已交付 `apps/admin-web`（React + TypeScript + Vite 最小 Shell，单一 Project Switcher，无持久创建 CTA，无 AI 占位，离线 SVG 图标，7 个场景高清自动化截图，3 个测试套件）。

T017 范围：Astro 读者端渲染器骨架（`apps/site-renderer`，对齐 [P0-T017.md](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-0/P0-T017.md) 规格与关联原型 `556b55bfc8d04c4eb12c7f54b39b5832`）。
以 `packages/publication-schema` 及其 AirPLM fixtures（`packages/publication-schema/fixtures/airplm/`）为静态输入，验证静态站点生成管道（SSG）最小闭环，至少渲染一个包含固定 Locale 与正文引用的静态页面。
新增依赖精确固定版本并说明理由，lockfile 变化如实记录；根命令（toolchain:check/lint/test/build/validate-contracts/codegen:check）与逐包脚本全部真实通过后才 Review。

保持 Document 与 Site 分离、Publication Snapshot 不可变、Locale 缺失警告/显式回退、Audience/访问控制边界等产品语义。发现正式契约冲突，记录文件/冲突/影响并暂停受影响实现，不自行制定产品政策。

执行本次根 toolchain:check/lint/test/build/validate-contracts/codegen:check。完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、验收与 registry/STATUS/ADR/Contract 一致性，注明自审非独立审查，通过才 Done。P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/工作区/限制；按实际候选准备下一任务提示词，只准备不执行。无 push/发布/部署/远程 Issue/外部模型授权。
