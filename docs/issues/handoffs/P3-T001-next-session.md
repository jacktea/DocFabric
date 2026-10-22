# 下一会话提示词 — P3-T001（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T001 — Site 管理、概览与草稿设置**。
本提示词在用户授权后执行；一次只完成 `P3-T001` 一项任务，不自动遍历 Phase 3 Backlog，不推送、合并或部署，不调用外部执行模型。
保护全部已有提交、历史证据、契约与 15 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（重点 Phase 3 — Publishing 与 10 项冻结规则）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p2-exit` 与 `#p3-exit`。
2. 读取 Phase 3 概览与任务规格：`docs/issues/phase-3/README.md`、`docs/issues/phase-3/P3-T001.md`；以及 `docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md` 中与 Site/Publication 相关的映射。
3. 读取 [P2-EXIT 第二轮判定](../evidence/P2-EXIT-rejudgment.md)（Done / self_review_passed，含 S5/S6 跟进项）、[P2-EXIT 第一轮失败记录](../evidence/P2-EXIT.md)、[S1～S4 修复证据](../evidence/P2-EXIT-remediation.md)；确认 Phase 2 的 15 项 Done 证据与既有 fixture/真实 Core 边界。
4. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`（尤其 Organization/Project、Space/Site、Publication、Audience、Locale、归档规则）、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型：发布站点管理 `fcd50070ba2c493ea4804779461d702d`、站点概览 `e13de79e2ab144019f624893444e5325`、站点设置 `e41b45ff97e440a9b20b53388aa851a3`、项目总览 `48767a8c08654052b7a7f1d3e6bee3e4`。
5. 读取正式契约与架构：`api/openapi.yaml`（当前 OpenAPI 0.11.0，49 操作）、`api/PROTOCOL.md`、`api/fixtures/cases.json` 与 `protocol.json`、[Publication Schema](../../../packages/publication-schema/schema.json) 及 fixtures、[ADR 索引](../../adr/README.md)（至少 ADR-005/007/011/012/013/017/018/019 与 KDoc/Asset/Snippet/权限相关 ADR）、`backend/migrations/manifest.json` 与最新迁移、`packages/core-client` 与 `backend/internal/coreapi/api.gen.go` 的生成方式。
6. 先现场检查 Git 状态、固定实际开工 HEAD，并复跑 P2-EXIT 固定基线审计（确认退出码 0；不在本任务修改后重跑或改写旧审计）：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-EXIT-rejudgment-audit.mjs
```

当前 `P2-EXIT` 已 **Done / self_review_passed**；Phase 2 变更在本地分支 `codex/phase-2-editor-admin`（修复提交 `20a2632`，未推送/合并）。**分支与推送策略以用户授权为准**：若用户未授权合并/推送 Phase 2，不得自行 push/merge；需要新建 Phase 3 分支时默认 `codex/phase-3-publishing`，并说明与当前 HEAD 的关系。已知非阻断跟进项：S5 Locale 追加变体契约缺口；S6/D1 `SpaceDetailView` 内嵌 `CreateDocumentModal` 的凭证共享（归属 `P2-T004`/`P2-T015`）。P3-T001 的 Site 范围不依赖 D1，不得借本任务顺手改写 Phase 2 代码，除非用户单独授权。

## 规格细化与执行边界（Outline → Execution）

当前 `P3-T001` 在 `registry.json` 中为 `status: "Planned"`、`specification: "outline"`、`owner: null`；依赖 `P2-EXIT` 已满足。开工前必须完成 `P3-T001.md#refinement-before-ready`：

1. 核对 `P2-EXIT` 与 Phase 2 交付证据，依据正式 `api/openapi.yaml` 与 `packages/publication-schema` 补齐 Site 管理的实际契约缺口：当前 OpenAPI 0.11.0 没有 Site/SiteDraft/Pin 操作，不得用私有格式或前端 mock 绕过。若需要新增操作，按仓库契约扩展配方（OpenAPI 版本、`scripts/openapi-contract.mjs` 的 routes/状态、`api/fixtures/protocol.json` 每状态 VALID 用例、`cases.json` request/response、协议语义表、迁移与 codegen、相关计数断言与 README）一次性补齐，并记录 ADR（Site 模型、模板一次性初始化、草稿与当前 Publication 隔离、固定 3 个重点 Site 的口径）。
2. 在 `P3-T001.md` 补齐实际文件/接口、逐项验收、UI 状态和验证命令，勾选 `Refinement Before Ready`；将 `specification` 从 `outline` 更新为 `execution`，经复核后才可从 `Planned` 转 `Ready → In Progress` 并登记 owner/实际基线。

必须保持的核心语义：

- **Site 与 Space 严格分离**：Site 是发布渠道，Space 是内容组织边界；Content Source 引用多个 Space，同一 Space 可被多个 Site 使用。不得把 Site 实现成 Space 的子类型或 ACL 边界。
- **Template 只用于创建时初始化**（Help Center / Developer Portal / Internal Knowledge 是模板，不是硬编码永久 Site Type）；创建后模板不构成不可变类型，不据此限制后续配置。
- **草稿与当前 Publication 隔离**：保存 Site 草稿/设置不改变已激活的当前 Publication；P3-T001 不实现构建/激活/回滚（P3-T006～P3-T009），只建立可被后续任务消费的 Site、草稿设置、负责人和固定槽位。
- **Project Overview 最多 3 个固定重点 Site**：不允许无限展开；未开放模块/后续发布能力显式标记，不用伪数据冒充；真实摘要只读已有 Site 字段。
- **负责人/权限**：构建/激活/回滚归项目管理员或站点负责人；P3-T001 先落实 Site owner 与治理字段，完整的站点级运行授权按后续任务和 Phase 7 边界处理；不得新增第五类默认角色。
- **Audience 只是分类**：公开站点包含非 Public 来源的风险确认属于 P3-T011，本项不得提前伪实现。
- **Locale 缺失/回退**：解析与告警属于 P3-T002；本项只保存 Site 级草稿设置，不静默伪装已翻译内容。
- **Organization/Project 边界**：Site 属于 Project，不跨 Project；Project 内不引入组织切换器。
- 不实现 Phase 9（AI/实时协同），不发布、不构建、不激活；遇到契约/设计冲突按 `AGENTS.md` 记录并暂停受影响实现。

## 验证、审查与本地交付

1. 在仓库根目录 `/Users/xiaogang/github/jacktea/DocFabric` 执行并记录实际 cwd、命令、退出码与结果：
   - `pnpm toolchain:check`
   - `pnpm lint`
   - `pnpm test`
   - `pnpm build`
   - `pnpm validate-contracts`
   - `pnpm codegen:check`
   - `pnpm --dir apps/admin-web test`（若涉及前端）
   - 若新增/修改后端契约或迁移：按适用项补 `pnpm core:integration`、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、`pnpm db:constraints`、`pnpm server:smoke`、`pnpm worker:smoke`
   - UI 需补真实浏览器场景（`scripts/admin-editor-core.mjs` 或等价脚本）与 `node scripts/admin-web-screenshots.mjs`；截图不能证明权限或发布原子性，权限/并发/失败路径需真实 Core 断言。
2. 建立固定本轮开工 HEAD 的 `docs/issues/evidence/P3-T001-audit.mjs`、`docs/issues/evidence/P3-T001.md` 与 `docs/issues/evidence/P3-T001-commands.json`，保护全部历史文件、15 份（或按本项新增后的）迁移、94 个其他 Issue 与 9 个 Gate；本项若新增迁移，按仓库惯例更新 manifest、计数断言与历史保护白名单，而不是改写旧迁移。
3. 完成实现与验证后先标记 `Review` 并做本地候选提交，再执行单独自审（注明“自审，非独立审查”）或独立复核；通过后才更新为 `Done`，同步 `P3-T001.md`、`registry.json`、`STATUS.md`、`docs/issues/phase-3/README.md` 与必要的 ADR/契约/fixture，并仅准备下一候选任务（`P3-T002` 或按依赖判定）的可复制新会话提示词，不自动认领或执行。
4. 不推送、不合并、不部署；不启动 Phase 3 其他 Issue；完成后报告结果与下一条可执行任务。
