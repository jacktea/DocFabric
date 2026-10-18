# 下一会话提示词 — P0-T016（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Issue **P0-T016（Admin Web Skeleton）**，仅此一项。
本文件只准备，不执行；新会话须确认明确单项授权，再核对实际 registry、依赖及 PHASE-0 顺序。
T015 完成后依赖候选为 T016/T017/T018，按 PHASE-0 顺序优先 T016；其他 Issue 保持 Planned，无自动认领。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry、P0-T016、
PHASE-0 全部相关验收、ADR 索引及八份正文（重点 ADR-002 模块边界与 ADR-008 OpenAPI First）、
最终冻结章节、REVIEW-INDEX/附带纠正、状态矩阵及 Admin Shell 相关设计页面（本项有 UI 面，
设计基线为验收依据）。依赖以 registry 为准，预期 `[P0-T003]`。核对 Done 证据后才
Planned → Ready → In Progress，登记 Owner/model、实际 cwd、分支/HEAD/状态，沿用
`codex/p0-t001-workspace`。

T015 实际前置为干净的 `67b3af26bb94abac879d6c630840b783238bc09a`（T014 交付提交）。
T015 交付为单个本地提交（自身 SHA 不写入同一提交，精确值见最终回复）：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T015.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T015-audit.mjs
```

T015 审计固定实际前置并保护历史非本项文件、三份已交付迁移（0004 为本项新增）、
生成绑定/probe/server 字节、go.mod/go.sum 与 pnpm lockfile（本项零新依赖）、
其他 93 Issue/9 Gate/32 Epic；只在 T016 变更前复跑，不要把旧审计的“其他 Issue 不变”
当成后续全局回归。T016 另建自己的固定实际基线审计。保留全部旧 audit/commands/evidence
字节；不 reset、覆盖或清理其他任务工作。

必读 T014～T015 Issue/evidence/commands/audit、backend/README.md、
docs/development/toolchain.md（新内容接入规则：真实子包必须提供 lint/format/test/build
脚本，缺失即失败）、根 package/pnpm-workspace 与 pnpm-lock 现状、
packages/core-client 作为首个 TS 子包的脚本模式。T015 已交付
`backend/cmd/worker` + `internal/worker`（SKIP LOCKED 领取/重试/死信，at-least-once）、
`0004_outbox_worker.sql` 与 `pnpm worker:smoke`；Admin Web 不连接业务数据库，
也不实现后端业务端点（Core 15 操作仍如实 501）。

T016 范围：React + TypeScript + Vite 最小入口与最小 Shell（`apps/admin-web`）。
UI 只建立最小 Shell，不实现全部正式页面；布局以选定原型及附带纠正为准：
Organization Project Hub 与 Project App Shell 分离，Project 内只有 Project Switcher，
组织切换/新建入口在 Hub；Sidebar 只承担导航与上下文，不放持久业务创建 CTA；
不加入 AI 或实时协作占位动作（Phase 9 前默认隐藏或删除）。复用 Project App Shell
单一实现；响应式/加载/空/错/鉴权状态按状态矩阵适用项实测，截图不证明权限或发布语义。
新增依赖精确固定版本并说明理由，lockfile 变化如实记录；根命令（toolchain:check/
lint/test/build/validate-contracts/codegen:check）与逐包脚本全部真实通过后才 Review。
不把静态壳或路由占位声称为业务功能；有效权限、编校流、发布归 Phase 1+。

保持 WorkingCopy 保存不生成 Revision、提审固定精确 Revision、批准不发布、四类默认
角色/direct grant 非 effective permission、KDoc 为长期领域格式（编辑器 JSON 只经
Adapter）、Locale/产品版本/归档冻结语义。发现正式合同冲突，记录文件/冲突/影响并
暂停受影响实现，不自行制定产品政策。

执行本次根 toolchain:check/lint/test/build/validate-contracts/codegen:check（含
codegen drift）。完成后先 Review，再单独自审完整差异含新文件、范围、依赖证据、
验收与 registry/STATUS/ADR/Contract 一致性，注明自审非独立审查，通过才 Done。
P0-EXIT 未放行。创建本地提交，报告精确 SHA/分支/工作区/限制；按实际候选准备下一
任务提示词（含可复现定位），只准备不执行。无 push/发布/部署/远程 Issue/外部模型授权。
