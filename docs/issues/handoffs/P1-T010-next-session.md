# 下一会话提示词 — P1-T010（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行明确授权的 **P1-T010 — 四类角色与基础有效权限**。本提示词本身不授权执行。先检查 P0-EXIT 和 P1-T001 为 Done 且证据有效，不遍历 Backlog。

## 必须读取与实际基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、registry.json、phase-1/README.md、P1-T010.md、依赖 P1-T001.md 及其 evidence/P1-T001.md、P1-T001-commands.json、P1-T001-audit.mjs；读取所有正式 ADR，重点 002/004/006/008/009。Phase 1 详细目录为 docs/issues/phase-1/README.md，不存在 docs/plans/PHASE-1.md。

按最新用户分支决定使用 `codex/phase-1-knowledge-core`，全部 Phase 1 任务共用此分支。main 与旧 Phase 0 分支固定在 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`；P1-T001 成果仅本地。开工要检查真实最新 HEAD，不能把 Phase 0 或实现候选当作最新交付：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- docs/issues/evidence/P1-T001.md
node docs/issues/evidence/P1-T001-audit.mjs
```

保留已有修改。历史 P0 Gate 审计含旧分支/main/registry 固定断言，保持原字节；新任务开工先运行 P1-T001 审计，再建立 P1-T010 自己的固定实际基线审计，不能修改旧 evidence/audit 让它“通过”。

正式输入：api/openapi.yaml（0.3.0）、api/PROTOCOL.md、api/README.md、backend/migrations/manifest.json 与 0001～0005、backend/migrations/README.md、internal/core/{core,projects,projects_http}.go、internal/server/server.go 与 projects_integration_test.go、cmd/identity-bootstrap、生成 coreapi/api.gen.go、packages/core-client、tools/codegen/README.md。读项目/空间/文档真实表与授权关系，不发明私有 ACL 格式。

产品依据：最终冻结决定 APPROVED 章节、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、项目成员权限原型 `0b523ac9fb0c4e389336e37402f5789f`、空间权限原型 `1f3ef54bcad747e49515014e99126178` 及附带纠正。

## 范围与边界

落实四类默认角色、动作矩阵、Project→Space→Document 基础继承/例外、直接/继承权限解释、最后管理员保护和信息隐藏。组织角色与项目角色不得混用；Collection 不形成 ACL，Audience 不授予权限。构建/激活/回滚预留项目管理员或站点负责人动作边界，无第五默认角色，不实现真实发布。

P1-T001 已实现有限 Project 读/更新/创建动作，使用显式 Organization 与 Project membership 交集、可撤销凭证、blank 创建、强 ETag、原子幂等和权限 generation snapshot。它没有 Space/Document 有效权限合成或最后管理员保护。其余 11 OpenAPI 操作仍 501；P1-T002 依赖本项，不提前宣称完整 Space 生命周期完成。结合批准原型和正式 Contract 补齐可实施规格，需要正式扩展 API/forward migration 时重新生成，不修改历史迁移；如冻结规则缺口或冲突，记录并暂停受影响实现，不自行制定产品规则。

复核依赖/规格后登记 Ready → Owner/model/实际 HEAD/cwd → In Progress；只完成 P1-T010，不顺带认领 T002/007/009 等。新增角色合成后检查 Project ETag 的完整授权表示与 snapshot generation，撤销/再授予后不得泄露旧标题、计数或 replay。身份引导仍为可信运维，不擅自扩展 SSO/Team/成员 UI。

## 验收与交付

按 Issue 验收真实允许/拒绝路径，四角色编辑/审核/读取/管理、跨项目 Space/Document、直接权限移除与继承保留、最后管理员不可误删/降权、Collection 无 ACL；失败不暴露标题/计数或冲突内容。真实 HTTP + PostgreSQL 集成，不以 fixture/mock/截图代替业务完成。

按改动运行根 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、pnpm core:integration（P1-T001 107 响应回归）、db:constraints、server:smoke/worker:smoke 等适用项。迁移 smoke 显式 PGDATABASE=docfabric_migration_smoke pnpm db:smoke，不用应用库。保留并记录每个命令实际 cwd、退出码、失败修复、未验证项。UI 若进入范围须按批准原型实测所有适用状态；UI 不是本提示默认扩大范围的理由。

先 Review，单独自审或独立审查如实注明，再 Done；同步目标 Issue、registry、STATUS、ADR/正式合同/fixture。只本地提交并报告实际 SHA，不继承 Phase 0 的推送授权。完成后提供下一条新会话可复制提示词，只准备不自动执行。
