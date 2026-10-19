# 下一会话提示词 — P1-T001（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 仅执行明确授权的 **P1-T001 — 组织/项目作用域与基础身份**。本文件只准备，不执行；先确认 P0-EXIT 已 Done 且证据复核完整，不因提示词存在自动启动 Phase 1，不遍历 Backlog。

## 必读与实际基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md 的 Phase 1 与冻结规则归属、docs/issues/README.md、registry.json、GATES.md#p0-exit、phase-1/README.md、phase-1/P1-T001.md、相关 P1-T010（只读授权边界，不认领），以及 P0-EXIT-CI.md / P0-EXIT-CI-run.json / P0-EXIT-CI-commands.json / P0-EXIT-CI-audit.mjs。Phase 1 详细阶段目录是 `docs/issues/phase-1/README.md`，本仓库不存在 `docs/plans/PHASE-1.md`，不要把计划路径当成交付。

读取八份 ADR 与索引，重点 ADR-002/004/006/008；正式输入包括 `api/openapi.yaml`、`api/PROTOCOL.md`、`api/README.md`、`backend/migrations/manifest.json` 及 `0001`～`0004`、`backend/migrations/README.md`、`backend/internal/coreapi/api.gen.go`、`backend/internal/core/`、`backend/internal/server/`、`tools/codegen/README.md` 与 `packages/core-client/`。涉及正文/资源引用时核对正式 KDoc / Publication Schema，禁止私有旁路格式。

产品依据：最终设计决定的 2026-10-17 APPROVED 章节、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md，以及组织项目中心 `40d2538ce25d448aa1792a7798d11432`、组织管理与身份集成 `e9d2f35c73af40ad81a8810966f4438a` 的关联页面与附带纠正。先区分 API 验收与 UI 实现；本项不要求顺带实现整个原型。

沿用 `codex/p0-t001-workspace`，保留所有已有修改。本轮 Gate 补证据的固定实际基线为 `3606314c4241cda5f7c63efb9b6b64da5389d593`，实际通过 CI 的修复候选为 `7ba49cca99fe72c18474f2c7237c66809a0e1fb7`（run 39217290737，修正 SSG 测试依赖旧 dist 的问题，失败 run 亦保留）；Gate 交付提交须用实际 Git 定位，不把该基线或候选冒充最新 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- docs/issues/evidence/P0-EXIT-CI.md
node docs/issues/evidence/P0-EXIT-CI-audit.mjs
```

开工前运行 Gate 审计；新变更后建立 P1-T001 自己的固定实际基线审计，不修改历史 evidence/commands/audit。Gate 通过的是架构基础与精确提交的 CI，不是有效权限或真实业务已经完成；真实 Server 业务路径仍是 501。

## 范围与开工复核

目标是最小身份主体上下文、Organization 归属与 Project 创建/读取/更新及隔离；初始身份方案在正式 ADR 中说明，不绑定外部 IdP。Organization / Project 分离，Project 内无组织切换器，Project Template 只初始化默认内容，不形成永久 Project Type。不做 Team/OIDC/SSO、计费席位或自动加入所有 Project；不顺带实现 Space/Document/编校/发布，也不全面实施 P1-T010。

P0 OpenAPI 已交付的项目操作是 listProjects/createProject/getProject/updateProject；身份和组织接口并未因此自动齐备。结合 users/organizations/projects/project_memberships 实际迁移与正式协议，复核本项可实施规格、权限动作和初始身份引导。必要时在本项范围内正式补充 ADR/OpenAPI/forward migration 并重新生成绑定，不能篡改历史迁移或用 fixture/mock 冒充授权。若发现与冻结规则冲突或需要新增产品规则，记录具体冲突并暂停受影响实现，不自行发明规则。P0-EXIT 为唯一注册依赖；Ready 认领前核对其 Done 和此规格/合同复核，登记 Owner/model、cwd/分支/实际 HEAD，再 In Progress。

## 验收与本地交付

逐项满足 P1-T001 验收：同一身份只访问已授权组织/项目，跨组织/跨 Project ID 组合拒绝；Project Template 只有初始化效果；无效输入/无权限/不存在遵循统一错误及信息隐藏协议。测试必须走真实服务与数据库，验证允许和拒绝路径、不存在与不可见的同形响应、无权标题/计数不泄露，以及适用的归档/条件写入/幂等义务；不以生成绑定、stub、fixture probe 或截图代替业务结果。若 UI 进入本项范围，实测适用加载/空/错/鉴权/保存冲突/焦点/响应式，并对照批准原型。

依据实际改动运行根 `pnpm toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check` 及针对性 API/真实库集成验证；涉及 migration/server/worker 则运行适用 smoke/constraints。迁移 smoke 显式 `PGDATABASE=docfabric_migration_smoke pnpm db:smoke`，不使用应用库。记录所有实际 cwd/命令/退出码、失败与未验证边界和证据位置。

完成后先 Review，再单独自审或独立审查并如实标明性质，通过才 Done；同步目标 Issue Execution Record、registry、STATUS 与正式合同/fixture/ADR。只提交本地成果，报告精确 SHA；本会话已有的推送授权仅针对 P0 Gate 补证据，不作为未来 P1 变更推送、合并、发布或部署的授权。完成后提供下一条新会话的可复制提示词，核对依赖与范围，只准备，不自动执行。
