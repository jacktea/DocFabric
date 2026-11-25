# P9-T006 下一会话交接文档 — 作者侧 AI 写作与整篇变体翻译真实栈里程碑验收（零 Embedding 闭环）

- 生成时间：2026-11-25
- 前置完成任务：**P9-T005**（`Done` / `self_review_passed`，分支 `codex/phase-9-ai`，见 [P9-T005](../phase-9/P9-T005.md) 与 [证据](../evidence/P9-T005.md)）
- 当前阶段 A（`P9-E02` + `P9-E03`）实施代码均已合齐于本地 `codex/phase-9-ai`（未 push）：
  - **P9-T001～P9-T002**：OpenAPI `0.82.0` + 迁移 `0062`（130 表）+ AI Provider 治理（Org/Project/Site 配置、AES-256-GCM 密文、`test-connection`、SSRF 防护、`ai_usage_events` 零正文计量）与管理端设置 UI。
  - **P9-T003**：OpenAPI `0.83.0`（201 操作）+ `/projects/{projectId}/ai/authoring/stream` SSE 写作引擎 + KDoc V1 受控转换与过滤 + `AuthoringContextProvider` 插槽。
  - **P9-T004**：19 类 KDoc 块与 9 类 marks 结构化翻译提取/回填器、`translate-variant` 入队与 `If-Match` `apply`、Worker `ai.job.v1` 异步消费者。
  - **P9-T005**：共享 `kdoc-editor` 行内 AI 写作浮层（Document/FAQ）、`/projects/{projectId}/ai/authoring/stream` SSE 前端消费、`AddLocaleVariantModal` AI 初始化新语种、`VariantTranslationModal` 差异对比/预览与 `412` 并发冲突刷新 + `If-Match` 应用、真实栈 Chromium + axe 门控验证。
- 下一任务 **P9-T006** 维持 `Planned`（需用户授权转入 `Ready` / `In Progress` 后启动）。

---

## 1. 代码与契约锚点

- 契约与迁移基线：
  - [api/openapi.yaml](../../../api/openapi.yaml)（`0.83.0` / `201` 操作）
  - [backend/migrations/0062_ai_foundation.sql](../../../backend/migrations/0062_ai_foundation.sql)（62 迁移 / 130 表）
  - [ADR-059](../../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) · [ai-capabilities-spec.md](../../design/ai-capabilities-spec.md)（§1～§4、§6） · [ai-capabilities-plan.md](../../plans/ai-capabilities-plan.md)
- 关键实现与现有可参考验收脚手架：
  - 写作/翻译浏览器验收先例（已含 Mock Chat Server / PG / RustFS / Core / Worker / Chrome / axe 脚手架）：[scripts/p9-t005-ai-authoring-browser.mjs](../../../scripts/p9-t005-ai-authoring-browser.mjs)
  - 历史真实栈联合验收参考（含 Meilisearch 与多角色多维矩阵）：[scripts/p3-t043-site-templates-e2e.mjs](../../../scripts/p3-t043-site-templates-e2e.mjs)、[scripts/p2-t085-retire-product-versions-e2e.mjs](../../../scripts/p2-t085-retire-product-versions-e2e.mjs)
  - Go 后端 AI 集成与 Worker 测试：[backend/internal/server/zzzzzzzzzzzzzzzzzz_ai_authoring_integration_test.go](../../../backend/internal/server/zzzzzzzzzzzzzzzzzz_ai_authoring_integration_test.go)、[backend/internal/server/zzzzzzzzzzzzzzzzzz_ai_translate_integration_test.go](../../../backend/internal/server/zzzzzzzzzzzzzzzzzz_ai_translate_integration_test.go)、[backend/internal/worker/ai_jobs_test.go](../../../backend/internal/worker/ai_jobs_test.go)
  - 前端编辑与 AI 组件：[packages/kdoc-editor/src/core/aiAuthoring.ts](../../../packages/kdoc-editor/src/core/aiAuthoring.ts)、[packages/kdoc-editor/src/react/chrome/AiAuthoringPanel.tsx](../../../packages/kdoc-editor/src/react/chrome/AiAuthoringPanel.tsx)、[apps/admin-web/src/components/editor/DocumentEditor.tsx](../../../apps/admin-web/src/components/editor/DocumentEditor.tsx)、[apps/admin-web/src/components/editor/VariantTranslationModal.tsx](../../../apps/admin-web/src/components/editor/VariantTranslationModal.tsx)、[apps/admin-web/src/components/editor/AddLocaleVariantModal.tsx](../../../apps/admin-web/src/components/editor/AddLocaleVariantModal.tsx)、[apps/admin-web/src/components/faqs/FaqEditorView.tsx](../../../apps/admin-web/src/components/faqs/FaqEditorView.tsx)

---

## 2. P9-T006 核心目标与重点待验场景

目标：在**仅配置 Chat LLM（Embedding 完全留空）**的真实隔离环境（PostgreSQL + RustFS + Meilisearch + 可控 Mock OpenAI-Compatible Server + 真实 `docfabric-server` / `docfabric-worker` + Built `admin-web` + Playwright Chromium）下完成阶段 A（`P9-E02` + `P9-E03`）里程碑联合验收，产出 `scripts/p9-t006-ai-authoring-e2e.mjs` 与证据报告。

重点覆盖（可在 `p9-t005-ai-authoring-browser.mjs` 基础上扩展为完整端到端里程碑脚本）：

1. **零 AI 基线与组织/项目设置 UI 闭环**：未配置 AI 时编校/发布/搜索 100% 正常；通过 Admin UI 真实配置组织 AI Chat 端点、验证 API Key 只写不回显、`test-connection` 成功、SSRF 拒绝对私网回环（未开启 override 时）的探测/保存，开启项目 `authoringEnabled`。
2. **Document & FAQ 行内写作闭环**：覆盖选区改写（替换、`Ctrl/Cmd+Z` 单步撤销、单块 `blockId` 稳定）、`/ai` 结构化生成 `steps` / `callout`、恶意 `<script>` HTML 降级过滤、**流式中途点击「中止生成」取消真实请求**与「参考项目知识库」未启用优雅降级提示。
3. **复杂源文档整篇 `DocumentVariant` 结构化翻译**：含 `codeBlock`、`image`、`snippetRef`、`documentRef`、`table` 的多语言源文档异步翻译，验证新建变体直落草稿且受保护节点与属性逐字节保真；已有草稿变体暂存预览、`cancelAiJob` 中途中止与 `412 DOCUMENT_CONFLICT` 保护。
4. **权限、归档、计量与零正文安全审计**：Viewer 无 UI 入口且直调后端返回 `403`；归档 Space/Project 返回 `409 ARCHIVED`；直接查询 PostgreSQL `ai_usage_events` 验证 Token 准确落库且数据库及日志中 **零正文/Prompt/密文泄露**。
5. **响应式与无障碍**：`1440×900` 与 `390×844` 下组织 AI 设置页、写作浮层、变体翻译抽屉零横向溢出，`@axe-core/playwright` 零 `critical`/`serious` 违规。
6. **全仓根门禁验证**：`pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm lint && pnpm test && pnpm build` 全绿（显式前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`）。

---

## 3. 非目标边界

- 不实现或验收双端向量检索、Meilisearch v1.55 Chunk 投影、迁移 `0063` 或 RAG 问答（归阶段 B [P9-T007](../phase-9/P9-T007.md)～[P9-T010](../phase-9/P9-T010.md)）。
- 不重开 Phase 0～8 历史 Gate，不更改 V1 发布就绪独立评估结论；不在 `P9-T006` 中无故修改已冻结的 OpenAPI/迁移契约（除非发现真实缺陷必须修复并同步回归用例）。

---

## 4. 下一会话启动提示词（可直接复制）

```text
请执行 P9-T006（作者侧 AI 写作与整篇变体翻译真实栈里程碑验收，零 Embedding 闭环 / 依赖 P9-T005 已 Done）。粘贴本提示词即授权将 P9-T006 从 Planned 转入 In Progress，在当前分支 codex/phase-9-ai 本地推进并本地提交（不 push）。

按 AGENTS.md 分层阅读协议加载：docs/issues/registry.json（P9-T006 条目）→ docs/issues/phase-9/P9-T006.md → docs/issues/handoffs/P9-T006-next-session.md → docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md → docs/design/ai-capabilities-spec.md（§1–§4、§6）。先在 registry.json 与 P9-T006.md Execution Record 登记认领（Owner、In Progress、基线 codex/phase-9-ai@<HEAD>）。

环境前置要求：所有 Go / core:integration / db:smoke / db:constraints / validate-contracts / 根级 lint-test-build 与真实栈 E2E 命令均须显式前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。

核心实施与验证范围：
1. 参考 scripts/p9-t005-ai-authoring-browser.mjs 与 scripts/p3-t043-site-templates-e2e.mjs，构建可复现的阶段 A 里程碑联合验收脚本 scripts/p9-t006-ai-authoring-e2e.mjs（内嵌 Mock OpenAI-Compatible Server：仅提供 Chat 与 SSE 流，支持正常/慢流取消/恶意 HTML XSS/上游 503 故障模拟，零 Embeddings）。
2. 在真实隔离数据库（0001..0062）、RustFS、Meilisearch、docfabric-server、docfabric-worker、Built admin-web 与 Playwright Chromium 下串联验证：
   - 零 AI 基线与管理端组织/项目 AI 设置闭环（密钥只写不回显、test-connection、SSRF 拦截私网探测、开启 authoringEnabled）；
   - Document（含 codeBlock/image/snippetRef/documentRef/table）与 FAQ 行内 AI 写作、/ai 结构化生成与恶意 HTML 过滤、流式取消（cancel/stop）、知识库阶段 A 优雅降级、单步撤销与块 ID 稳定；
   - 整篇多语言结构化翻译（新建变体受保护节点逐字节保真、已有草稿预览对比/取消、412 并发冲突保留预览刷新并应用、绝不自动提审/发布）；
   - Viewer 403/无入口、归档 409、PostgreSQL ai_usage_events 精确 Token 计量与数据库/日志零正文泄露审计；
   - 1440×900 与 390×844 响应式零溢出 + @axe-core/playwright 无 critical/serious 违规；
   - 连续跑通 scripts/p9-t006-ai-authoring-e2e.mjs 并记录可机读报告。
3. 修复验收过程中暴露的任何真实集成缺陷并补充对应回归测试。
4. 运行全量门禁：pnpm validate-contracts && pnpm codegen:check && pnpm db:smoke && pnpm db:constraints && pnpm core:integration && pnpm lint && pnpm test && pnpm build（全部退出码 0）。完成后更新 docs/issues/evidence/P9-T006.md（含 json/md 报告引用）、自审置 Done（完成阶段 A P9-E02 + P9-E03 里程碑闭环）、为下一候选任务 P9-T007 生成交接文件并在本地提交。
```
