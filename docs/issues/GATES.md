# Phase Exit Gates

Gate 状态以 [registry.json](registry.json) 为准。每个 Gate 依赖该阶段全部 Issue；依赖 Done 只是必要条件，还需以下联合验证证据。Phase 9 Deferred，不设当前退出门禁。此文件为验收责任清单，所有执行记录目前均未开始。

## P0-EXIT

Phase 0 — Architecture Bootstrap

### Exit Criteria

- [x] 全套正式 ADR、KDoc/Publication Schema 与 fixture、OpenAPI/代码生成和首批 Migration 均已交付。
- [x] Go Server/Worker/Admin/Renderer 及 PostgreSQL/RustFS（S3 兼容）/Meilisearch 按 README 可启动（沿用 T018 已批准的 MinIO 替代决定，见 ADR-002）。
- [x] 根 lint/test/build/validate-contracts、迁移 smoke 与跨端兼容验证有实际结果；十项规则已承接到契约，业务验证留后续。
- [ ] CI 实际执行结果齐备（显式承接 [PHASE-0 Exit Criteria](../plans/PHASE-0.md#exit-criteria)；本地同命令通过不等于 GitHub Actions 运行通过）。

### Evidence Record

- Owner / environment / baseline: Codex（GPT-6），2026-10-19；cwd `/Users/xiaogang/github/jacktea/DocFabric`；干净基线 `codex/p0-t001-workspace@07b11042175e6f78a7d9ffbeb36fd43562926a51`。
- Completed dependencies and review: 21 项依赖 Done，已核对各 Issue 验收、Execution Record、自审与证据链接；Planned → Ready → In Progress → Review → 单独自审 → Blocked，仅授权本地 Gate 复核。
- Actual commands / cwd / exit codes: 开工前 T021 审计、frozen install、六项根检查及四项 Docker smoke 均 exit 0；cwd 同上，见 [本轮命令](evidence/P0-EXIT-commands.json)。
- Evidence paths / limitations: [退出标准逐项证据与恢复条件](evidence/P0-EXIT.md)、[固定实际基线审计](evidence/P0-EXIT-audit.mjs)。完整启停沿用 T018/T019，相关交付字节未变，本轮未重启持久 Compose 栈。远端 CI 未运行，无 run URL/runner 结果，不能凭本地检查替代。
- Gate review: **Blocked / self_review_passed**（本地材料已单独自审，非独立审查；不表示退出通过）。CI 缺口未关闭，未放行，不启动 Phase 1。恢复需另行远端授权或提供确切候选提交的实际 CI 证据，记录 run URL/head SHA/runner 与两个 job 结果，复核通过后才可 Done；见[后续提示词](handoffs/P0-EXIT-continue-next-session.md)。

## P1-EXIT

Phase 1 — Knowledge Core

### Exit Criteria

- [ ] 真实 API 完成项目/空间/文档保存、精确提审/批准/退回、历史与资源管理。
- [ ] 基础四角色、继承/例外、并发/归档/默认版本和素材/Snippet 修订规则有正反例。
- [ ] 正式 Contract、fixture 与真实服务一致；无 UI/发布/搜索完成的越界声明。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。

## P2-EXIT

Phase 2 — Editor & Admin Foundation

### Exit Criteria

- [ ] Hub/Space/文档/资源/设置接入真实 Core API，编辑保存、冲突恢复、提审审阅可复验。
- [ ] block-first、上下文导航、五类 Audience、Locale 与安全冲突语义符合设计。
- [ ] 适用加载/空/错/无权、键盘焦点与响应式实测；概览中未开放的后续模块明确标记。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。

## P3-EXIT

Phase 3 — Publishing

### Exit Criteria

- [ ] 真实公开 Help Center 从精确已批准内容构建、预览、激活与历史制品回滚。
- [ ] 来源去重、Locale 缺失/回退、Audience 风险确认、站点负责人授权、归档/停用均验证。
- [ ] 固定依赖与原子激活在失败/重试/并发下保持，旧 Publication 不被编辑/批准/替换素材追写。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。

## P4-EXIT

Phase 4 — Search

### Exit Criteria

- [ ] 管理全状态按权搜索与读者 Active Publication 搜索物理隔离，拒绝路径无标题/计数泄露。
- [ ] 真实索引在编辑/授权变化/激活/回滚/重建后符合查询范围，中文与适用过滤/分页正确。
- [ ] 创建 → 编辑保存 → 提审批准 → 构建预览 → 激活 → 读者检索联合通过；仅认定首个文档业务闭环。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。

## P5-EXIT

Phase 5 — FAQ

### Exit Criteria

- [ ] Project FAQ 的普通分类/未分类、编辑保存/精确编校和文档引用通过。
- [ ] FAQ 独立来源发布、分类页与搜索属于同一 Publication；管理/读者隔离。
- [ ] 旧 Publication 与草稿隔离，FAQ 扩展不破坏文档闭环。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。

## P6-EXIT

Phase 6 — Developer Portal / OpenAPI

### Exit Criteria

- [ ] API 导入/验证/取消/错误定位及独立不可变 DefinitionRevision 通过。
- [ ] Operations/Schemas/Security 语义、代码示例、摘要与同修订差异计数一致。
- [ ] Developer Portal 与搜索固定同一 Publication/API Revision，导入不改线上；无效定义不参与发布。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。

## P7-EXIT

Phase 7 — Internal Knowledge & Access

### Exit Criteria

- [ ] Team/直接/继承/Document 例外的有效权限与最后管理员保护通过。
- [ ] OIDC、Private Site SSR/Hybrid 的登录/过期/授权/403 可复验，拒绝页无泄露。
- [ ] 受限查询和权限收回验证通过；四角色/发布授权与公开 Audience 分类分离。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。

## P8-EXIT

Phase 8 — Governance & Analytics

### Exit Criteria

- [ ] P5-EXIT、P6-EXIT、P7-EXIT 及本阶段任务已 Done，治理标记/坏链上下文不改历史与当前 Publication。
- [ ] 访问/反馈/搜索指标按冻结口径及保留期验证，展示与聚合计数自洽。
- [ ] 逐项回填 TRACEABILITY 的 52 个原型及 10 项规则的运行证据，汇总功能、权限、并发、发布原子性、回滚、可访问性与响应式；未通过项明确列出，不带缺口声称完整 V1 可发布。

### Evidence Record

- Owner / environment / baseline: 未开始
- Completed dependencies and review: 未验证
- Actual commands / cwd / exit codes: 未执行
- Evidence paths / limitations: 未记录
- Gate review: 未审查；复核通过后更新注册表，不自动部署/发布。
