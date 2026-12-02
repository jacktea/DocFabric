# P9-T016 下一会话交接 — AI 二期跨实体知识生成真实隔离栈联合验收（零 Embedding / 零 Vision 闭环）

- 生成时间：2026-12-02
- 当前分支 / 基线：`codex/ai-phase2-cross-entity`（`P9-T011`～`P9-T015` 本地完成，未 push）
- 当前契约事实：OpenAPI **0.93.0 / 261 操作**；数据库迁移 **68 份 / 137 表**（零新迁移）
- 批次状态：`P9-E05` 中 `P9-T011`～`P9-T015` 已 **Done / `self_review_passed`（自审）**；**`P9-T016` 保持 `Planned` 待用户授权**

## 1. 当前进度摘要

1. `P9-T011`～`P9-T013` 已交付 OpenAPI `0.93.0` 4 个跨实体操作、纯 Go 跨实体生成引擎（多文档 48,000 字符均分裁剪、`source_truncated`、OpenAPI 48,000 字符按操作边界裁剪、`contract_truncated`、`apiRef` 白名单校验与 `invalid_api_ref_stripped`）及 Core/Worker 真实运行时。
2. `P9-T014` 已交付 Admin-Web「文档 → FAQ 草稿」三大入口、三步向导、`appliedAt === null` 任务重开、关联源文档 `documentLink` 开关与 `409 AI_JOB_ALREADY_APPLIED` 防护（[证据](../evidence/P9-T014.md)）。
3. `P9-T015` 已交付 Admin-Web「OpenAPI → 入门指南」入口门控（`ApiDefinitionDetailView.tsx`）、三步向导与结构化 KDoc 只读预览（`GenerateApiGuideModal.tsx` 含真实 `.kdoc-ref-card` `apiRef` 端点卡片、告警条、微调新建与跳转编辑器）、任务列表重开（`ApiGuideAiJobsBanner.tsx` / `ProjectAiSettingsSection.tsx`）、共享 `kdoc-renderer`/`kdoc-editor` `apiRef` 解析扩展与 `admin-web` 711/711 单测（[证据](../evidence/P9-T015.md)）。
4. 现已具备启动 `P9-T016`（`P9-E05` 真实隔离栈联合验收与批次收口）的全部前置交付条件。

## 2. `P9-T016` 关键验收锚点与参考先例

- **任务规格**：[`docs/issues/phase-9/P9-T016.md`](../phase-9/P9-T016.md)（Spec：[`docs/design/ai-phase2-cross-entity-spec.md`](../../design/ai-phase2-cross-entity-spec.md) · ADR：[`docs/adr/ADR-063-ai-phase2-cross-entity-generation.md`](../../adr/ADR-063-ai-phase2-cross-entity-generation.md)）。
- **参考全栈脚本先例**（按需参考隔离环境启动、Mock OpenAI Chat、Playwright + `@axe-core/playwright` 写法）：
  - `docs/issues/evidence/P9-T006-acceptance.mjs`（零 Embedding 纯 Chat 真实栈验收）
  - `docs/issues/evidence/P9-T010-acceptance.mjs`（Phase 9 AI 联合验收）
  - `docs/issues/evidence/P2-T120-acceptance.mjs`（含批注与导出/发布隔离验证）
- **核心前端定位锚点（`data-testid`）**：
  - 文档 → FAQ：`ai-generate-faq-btn`、`editor-more-generate-faq-item`、`bulk-ai-generate-faq-btn`、`bulk-ai-faq-limit-hint`、`faq-ai-generate-btn`、`faq-gen-commit-btn`、`faq-gen-link-sources-switch`、`faq-gen-409-alert`、`reopen-faq-job-*`
  - OpenAPI → 指南：`api-detail-generate-guide-btn`、`guide-gen-op-search`、`guide-gen-pick-op-*`、`guide-gen-start-btn`、`guide-gen-warnings-banner`、`guide-gen-warning-contract_truncated`、`guide-gen-warning-invalid_api_ref_stripped`、`guide-gen-kdoc-preview`、`[data-node="apiRef"].kdoc-ref-card`、`guide-gen-slug-input`、`guide-gen-slug-error`、`guide-gen-commit-btn`、`guide-gen-409-alert`、`reopen-guide-job-*`
- **必测不变量清单**：
  1. 隔离 PostgreSQL 17.2 核验 `0001..0068`（68 迁移 / 137 表，零新迁移）+ RustFS + Meilisearch + Mock OpenAI（**仅开 Chat、零 Embedding、零 Vision**）+ 真实 Core + 真实 `docfabric-worker` + 生产 `admin-web`；
  2. 场景 1（文档 → FAQ 草稿）：单篇与多选 ≤5 篇、批注存在时**零批注文本泄露**、编辑与 `documentLink` 落盘、`editorial_state = 'draft'`、`faqRelatedDocuments` 解析；
  3. 场景 2（OpenAPI → 入门指南）：操作子集筛选、Mock 返回非法 `operationId` 被剥离并展示 `invalid_api_ref_stripped` 告警、合法 `apiRef` 渲染 `.kdoc-ref-card`、创建为新文档草稿（验证 `slug_taken` 422 与正常跳转编辑器）；
  4. 场景 3（安全与幂等）：越权源文档 `422 AI_SOURCE_SCOPE_INVALID`（零标题泄露）、重复提交 `409 AI_JOB_ALREADY_APPLIED`、`viewer` 隐藏与 `403`、归档 `409`、运行中任务取消、`ai_usage_events` 零正文文本；
  5. 响应式与无障碍：`1440×900` & `390×844` × 明暗双主题 `0` 横向溢出、`@axe-core/playwright` `0` critical/serious、`Escape` 焦点恢复、`0` pageerror，连续两轮全绿；
  6. 收口时同步更新 `registry.json`、`P9-T016.md`、`phase-9/README.md`、`STATUS.md`、`ai-phase2-cross-entity-spec.md` 与 `ai-phase2-cross-entity-plan.md` 状态行，并产出 `docs/issues/handoffs/P9-E05-closeout-next-session.md`。

## 3. 非目标边界（`P9-T016`）

- 不实现 Vision 素材 AltText（`generate_asset_alt_text`）或 Yjs 实时协同；
- 不新增数据库迁移或修改 OpenAPI `0.93.0`（除非验收暴露真实缺陷必须修复并附回归用例）；
- 不自动合并分支或 `git push`（由用户另行调度）。

## 4. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P9-T011～P9-T015 为 Done，P9-T016 为 Planned）
2. docs/issues/phase-9/P9-T016.md 与 docs/issues/phase-9/README.md#p9-e05
3. docs/adr/ADR-063-ai-phase2-cross-entity-generation.md、docs/design/ai-phase2-cross-entity-spec.md、docs/plans/ai-phase2-cross-entity-plan.md
4. 参考交付与测试先例：docs/issues/evidence/P9-T013.md、P9-T014.md、P9-T015.md、docs/issues/handoffs/P9-T016-next-session.md，以及 docs/issues/evidence/P9-T006-acceptance.mjs / P2-T120-acceptance.mjs

请开始执行 P9-T016（AI 二期跨实体知识生成真实隔离栈联合验收，零 Embedding / 零 Vision 闭环）：
1. 编写并运行自动化全栈验收脚本 docs/issues/evidence/P9-T016-acceptance.mjs（隔离 PostgreSQL 17.2 核验 0001..0068 / 137 表 + RustFS + Meilisearch + Mock OpenAI Chat [零 Embedding / 零 Vision] + 真实 Core + 真实 docfabric-worker + 生产构建 admin-web + Playwright Chromium + @axe-core/playwright），输出机读报告 docs/issues/evidence/P9-T016-report.json，连续两轮全绿（0 fail / 0 unverified / 0 pageerror / axe 0 critical·serious）。
2. 全覆盖场景 1（文档→FAQ 草稿单篇/多选/关联源文档/零批注污染）、场景 2（OpenAPI→入门指南操作子集/invalid_api_ref_stripped 告警/真实 apiRef 卡片/slug_taken 422/建文跳编辑器）、场景 3（422 防探测/409 防重提交/viewer 403/归档 409/取消/ai_usage_events 零正文）及 1440×900 & 390×844 × 明暗双主题 + Escape 焦点恢复。若验收暴露真实缺陷，修复并补回归测试后重新连续两轮跑通。
3. 运行根级全量门禁（注意 Go 1.25.5 环境）：pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm worker:smoke && pnpm lint && pnpm test && pnpm build，全 exit 0。
4. 留存 docs/issues/evidence/P9-T016.md 与批次收口交接 docs/issues/handoffs/P9-E05-closeout-next-session.md，同步更新 registry.json、P9-T016.md、phase-9/README.md、STATUS.md、ai-phase2-cross-entity-spec.md 与 ai-phase2-cross-entity-plan.md 状态行并自审收口；不自动合并或 push 分支。
```
