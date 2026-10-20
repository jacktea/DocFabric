# P1-EXIT 门禁候选单独复核记录 — 2026-10-20

- 复核模型：Gemini 4 Argon (High)
- 审查性质说明：
  1. **对 `P1-T001`～`P1-T012` 十二项任务实现与证据**：由于原执行者分别为 `Codex (GPT-6)`（`P1-T001`/`T004`/`T005`/`T006`/`T008`/`T010`/`T011`/`T012`）与 `ZCode (GLM-5.3)`（`P1-T002`/`T003`/`T007`/`T009`），本轮由 `Gemini 4 Argon (High)` 完成的源码、SQL 迁移、契约与集成证据核查属于**跨模型独立复核**（同时保留各 Issue 原 `self_review_passed` 记录不篡改）。
  2. **对 `P1-EXIT` 门禁判定包自身**：门禁候选提交 `65f11a598c1252572df60ff6e81472735e770a42` 由同一模型 `Gemini 4 Argon (High)` 在独立复核步骤中审查，因此 `P1-EXIT` 门禁记录的 `review` 字段标记为 `self_review_passed`（**对本 Gate 材料自身为自审，非独立审查**）。
- 开工实际基线：`codex/phase-1-knowledge-core@f15025588eab1224cb23ad8a0cd7125bbabaab95`
- 门禁 Review 候选提交：`65f11a598c1252572df60ff6e81472735e770a42`
- 工作目录（cwd）：`/Users/xiaogang/github/jacktea/DocFabric`

## 1. 复核范围与核查结论

逐文件审查了候选提交 `65f11a598c1252572df60ff6e81472735e770a42` 相对于开工基线 `f15025588eab1224cb23ad8a0cd7125bbabaab95` 的全部 13 个变更文件：

1. **退出标准与冻结语义完整性**：
   - `GATES.md#p1-exit` 三项退出标准与 `PLAN.md#phase-1--knowledge-core` 验收结果均已有真实 PostgreSQL 17.2 / HTTP / RustFS 1.0.3 运行证据支撑（12 套集成套件、1260 条真实 HTTP 响应、49 个 OpenAPI 0.11.0 操作、477 条 `core.change.v1` 事件与 1:1 不可变审计、18 类来源表 / 24 个写操作、15 份迁移 / 43 张表）。
   - 全部十项冻结规则在 Phase 1 范围内的承接点（显式成员与同形 404、四角色与 `inherit/restricted`/`inherit/custom`、最后管理员触发器保护、Project/Space 单向归档冻结、同 Space 多 Collection membership 与单 Primary、默认产品版本仅影响后续新建、WorkingCopy 强条件保存不生成 Revision、精确 Revision 提审/批准/退回且批准不发布、Asset 不可变版本与默认/覆写 AltText 独立、Snippet 精确已批准引用与显式升级重审、Outbox 事务事件/审计与 probe-only Worker 边界、ASCII 字节序列表分页）均经源码与实测双重确认。
2. **历史资产与固定基线保护**：
   - `P1-EXIT-audit.mjs` 验证全部 893 个未触碰历史文件（含全部 Go/TS 源码、15 份 SQL 迁移、OpenAPI/KDoc/Publication/Core Events 正式契约与 fixture、生成代码、前序证据与 `P1-T001`～`P1-T012` 历史审计脚本、其余 90 个 Issue 文件）SHA-1 字节与基线 `f15025588eab1224cb23ad8a0cd7125bbabaab95` 完全一致。
   - 对 `P1-T002.md`、`P1-T003.md`、`P1-T007.md`、`P1-T009.md` 四个文件的改动经精确字符串替换断言确认：仅将已验收通过的 16 个 `Acceptance Criteria` 复选框从 `- [ ]` 补勾为 `- [x]`，并将 `P1-T003.md:65` 的 `../adr/ADR-012-collection-structure-membership.md` 修正为 `../../adr/ADR-012-collection-structure-membership.md`，无任何其他字节变更。
   - `docs/issues/GATES.md` 在 `## P1-EXIT` 之前与 `## P2-EXIT` 及之后的全部段落与基线逐字节一致。
3. **验证命令与边界诚实性**：
   - 开工前 `P1-T012-audit.mjs`、根六项检查（`toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check`）、`pnpm core:integration` 及四项 Docker smoke（`db:smoke`、`db:constraints`、`server:smoke`、`worker:smoke`）共 12 条命令均在现场执行并以退出码 `0` 通过。
   - 明确声明未执行远端 `git push` 或新 HEAD 的远端 CI，未声称完成完整 UI、站点发布、搜索索引或业务事件消费者。
4. **Phase 2 交接准备**：
   - `docs/issues/handoffs/P2-T001-next-session.md` 仅准备下一明确任务 `P2-T001 — KDoc ↔ Tiptap Adapter`，明确要求下一会话先按 `Refinement Before Ready` 将 `outline` 细化为 `execution` 后再转为 `Ready → In Progress`；`registry.json` 中 `P2-T001`～`P2-T015` 保持 `Planned / outline / unowned` 不变。

## 2. 复核结论

候选提交 `65f11a598c1252572df60ff6e81472735e770a42` 无遗留缺陷，准予将 `P1-EXIT` 门禁状态从 `Review / self_review_pending` 更新为 **`Done / self_review_passed`**，正式放行 Phase 1（Knowledge Core）。
