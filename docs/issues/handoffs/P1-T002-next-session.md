# 下一会话提示词 — P1-T002（只准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行明确授权的 **P1-T002 — Space 生命周期与归档约束**。本文件仅作交接；不自动认领、启动其他 Issue、推送或部署。

## 必须读取与真实基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、registry.json、phase-1/README.md、P1-T002.md；依赖 P0-EXIT、P1-T001、P1-T010 的执行记录与正式证据。读取 P1-T010-implementation.md、implementation-commands.json、implementation-audit.mjs；旧 Blocked 决策、commands、audit 保持原字节，只是历史规格复核材料，不是当前完成状态。

Phase 1 共用 `codex/phase-1-knowledge-core`。P1-T010 实现候选为 `b71e1015dc38e4e5601e3e986b09a805ff082779`，其后完成单独自审及 Done/交接记录；真实最新 HEAD 须在开工核实，不把候选或 Blocked 提交当作最新交付：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- docs/issues/evidence/P1-T010-implementation.md
node docs/issues/evidence/P1-T010-implementation-audit.mjs
```

main / origin/main / 旧 Phase 0 分支仍固定在 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`，P1 改动只本地。保留已有修改；建立 P1-T002 自己的固定实际基线审计，不改旧审计的固定断言去迁就新状态。

正式输入：所有 ADR，重点 002/003/004/006/008/009/010；api/openapi.yaml 0.4.0、PROTOCOL、README、fixture；backend/migrations/manifest.json、0001～0006 及 README；backend/internal/core 的 projects / permissions / permissions_guard / projects_http、server、两份真实 integration tests；生成 coreapi/api.gen.go / packages/core-client 和 codegen 文档。不存在 docs/plans/PHASE-1.md，详细 Phase Plan 为 docs/issues/phase-1/README.md。

产品依据：最终冻结 APPROVED 决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX；知识空间管理 `5381cb407acd4f02b3c9dacdaa087597`、空间设置 `fe3eb236c4dc46f6b843ff5a5cc600ff`、项目设置 `8c2535dcecfb4c51a60002373fcbfb38` 及附带纠正。

## 范围与边界

核实三个依赖 Done 及证据有效，补齐 Space CRUD / 概览与 Project/Space 归档的实际执行规格，然后 Ready → Owner/model/实际 HEAD/cwd → In Progress。P1-T002 当前仍 Planned、Owner 空，本交接不代替认领。

P1-T010 已实现四角色、直接/继承来源、Space inherit/restricted、Document inherit/custom 与最后合资格 Project 管理员保护。用户已确认：Document 自定义权限阻断普通成员上级继承，仅用文档直接角色；Project 管理员保留治理，Organization 角色不自动进入项目。不要重新猜测或退回旧 Publisher 角色；Collection 不形成 ACL、Audience 不授权。

现有 17 个正式操作中四个 Project 操作和 GET/PUT permissions 已运行；其余 11 个业务操作仅在授权允许后返回 501，Space 生命周期未完成。现有正式 Space 路由是 listSpaces / createSpace；其他 Space CRUD 或 Project/Space archive 接口须正式扩展 OpenAPI、fixture并重新生成，不伪称已有。Space 表已有 lifecycle / permission_mode，但无 metadata_version；Document 表没有 lifecycle。根据正式表示与并发需求决定 forward migration，旧 0001～0006 不得修改。

新业务必须在自己的实际提交事务中复用有效权限、归档与并发检查；现有 pendingHandler 是尚未实现业务的前置拒绝边界，不能把已结束的预检查视为提交授权。保持 generation、完整授权 ETag、cursor、撤销/再授予、原子幂等和重放再授权。Project/Space 归档冻结新建、编辑与新发布构建，现有 Revision/Publication 不重写，线上站点保留，停用是显式独立操作。来源解析只交付后续所需状态，不提前实现 Site Builder 或发布。

仅完成 T002，不顺带认领 T003/T007/T009、做成员 UI/SSO/Team 或内容审核。若发现真实规格缺口或冻结规则冲突，记录具体来源/影响并暂停受影响部分；继续不受影响且已授权的工作。

## 验收与交付

实际 PostgreSQL/HTTP 验证 Space 同 Project、不串用 ID；归档前合法操作及归档后禁止写入；既有历史保持；成功/拒绝、失败原子性、权限撤销、条件并发、cursor/重放与隐藏标题/计数。API/fixture/mock 不代替真实业务集成。

按改动运行根 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、core:integration（当前 212 条真实响应回归）、db:constraints、server:smoke、worker:smoke。迁移 smoke 显式 `PGDATABASE=docfabric_migration_smoke pnpm db:smoke`，不用应用库。记录每个命令 cwd、退出码、失败修复与未验证项。若 UI 进入明确范围，再按批准原型验证适用状态；不以原型名扩大默认范围。

先 Review，单独自审或独立审查如实注明，通过后才 Done；同步 Issue、registry、STATUS 与关联 ADR/正式合同/fixture。只本地提交并报告实际 SHA，未获 push/部署授权。完成后提供下一条可复制的新会话提示词，只准备、不自动执行。
