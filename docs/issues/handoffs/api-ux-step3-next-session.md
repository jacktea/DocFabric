# API 契约解析保真与阅读器升级 — Step 3 交接

- 生成时间：2026-12-14
- 当前分支：`codex/api-ux-try-it`（已完成 ADR-075、Step 1 与 Step 2 提交，未 push）
- 当前 OpenAPI 基线：`api/openapi.yaml` 为 `0.103.0`（`ApiContract*` 保真模型、`openapiimport.Contract` 与管理端查看器升级已落地）
- 目标步骤：**Step 3 — 读者端 ApiReference 阅读体验重构（Site Renderer）**

---

## 1. Step 1 ～ Step 2 已完成进度摘要

1. **Step 1（Backend + Contract）**：
   - `api/openapi.yaml` 扩充 `ApiContractConstraints`（13 项全量约束）、`ApiContractExampleValue`、`ApiContractNamedExample`、`ApiContractVariantKind`、`ApiContractMediaType`、`ApiContractHeader` 及 `ApiContractTypeRef` / `ApiContractSchemaProperty` / `ApiContractSchema` / `ApiContractParameter` / `ApiContractRequestBody` / `ApiContractResponse` 保真字段；
   - `backend/internal/openapiimport/normalized.go` 已穿透 `$ref`、解包 OpenAPI 3.1 `anyOf`/`oneOf + null`、提取 `items` / `additionalProperties` / 内联对象 `properties` / `variants` / 多 `Content-Type` (`mediaTypes`) / 响应 `headers` / 原生 `example` 与 `examples`；
   - `apps/site-renderer/src/types.ts` 已在 Step 1 中同步扩充对应可选类型（向后兼容不含新字段的历史 `Publication V3 / ApiPayload` 快照）。
2. **Step 2（Admin Web）**：
   - 新增 `apps/admin-web/src/components/api/safeMarkdown.ts`，为 `description` 提供无原始 HTML 注入的安全轻量 Markdown 解析；
   - 升级 `apiContract.ts`、`SchemaStructureView.tsx`、`ApiContractSchemasTab.tsx`、`ApiContractOperationsTab.tsx` 与 `ApiTryItPanel.tsx`，实现非对象模型（枚举/别名/数组/字典/联合）完整呈现、数组 `items`/内联对象/`variants` 原地展开、原生 `example`/`examples` 优先、多 `Content-Type` 与响应 `Headers` 展示、Summary 优先与 Tag 折叠、`@container` 宽屏结构/示例并排对照及 Try It 枚举下拉提示；
   - `@docfabric/admin-web` `lint`（Prettier + `tsc --noEmit` + `check-ui-boundaries.mjs` + `ui-hygiene-guard.mjs`）、`test`（847 项全过）与 `build` 均已验证通过。

完整 4 步路线见 [api-contract-fidelity-and-reader-ux-plan.md](../../plans/api-contract-fidelity-and-reader-ux-plan.md)。

---

## 2. Step 3 代码与契约锚点

- 计划文档：`docs/plans/api-contract-fidelity-and-reader-ux-plan.md`
- 读者端核心改造文件：
  - `apps/site-renderer/src/types.ts`（已包含 Step 1 同步的可选 `ApiContract*` 类型，检查是否需补充导出或辅助类型）
  - `apps/site-renderer/src/lib/api.ts`（`typeLabel`、`constraintLabels`、`nestedPropertyRows`、`requestBodySchema`、`responseSchema`、`responseExample`、`codeSamples`、`schemaReferences`、`schemaUsage` 等纯推导辅助）
  - `apps/site-renderer/src/lib/readerI18n.ts`（读者端多语言文案标签，如 Tag 折叠、响应头、Content-Type、枚举/约束、结构/示例对照文案等）
  - `apps/site-renderer/src/components/ApiReference.astro`
  - `apps/site-renderer/src/styles/api.css`
- 夹具与验证：
  - `apps/site-renderer/src/tests/api-reference.test.ts`
  - 历史旧版 `ApiPayload` 夹具（如 `airplm-users-r9-en.json`，确保向后兼容零报错降级）
  - `apps/admin-web/scripts/ui-hygiene-guard.mjs`（注意 `reader.css` 的 `prefers-reduced-motion` 与无 `Publication V*` 泄漏校验）

---

## 3. Step 3 必做要求

1. **缓解 290+ 接口全量平铺的阅读疲劳（`ApiReference.astro`、`api.css`）**：
   - 引入按 Tag 分组折叠 / 按需展开机制（使用原生 `<details>`/`<summary>` 或语义化折叠容器，确保静态站锚点跳转 `#op-...` 与 `#schema-...` 自动展开对应分组，且无 JS 基础可用性不破坏）；
   - 优化左侧索引导航（Summary 优先、Path 次级等宽、Tag 分组折叠、搜索筛选同步展开匹配分组与当前锚点高亮定位）。
2. **非对象模型与参数/属性可读性对齐（`api.ts`、`ApiReference.astro`、`api.css`）**：
   - 顶层枚举（`enum`）、标量别名、顶层数组（`items`）、字典（`additionalProperties`）与联合模型（`variants` / `variantKind`）完整呈现，移除误导性的“未声明属性”空白提示；
   - 参数列表增加类型链接到 `#schema-...` 锚点、原地展示 `enum`、全量 13 项 `constraints`、`format`、`nullable` 与原生 `example`；
   - 属性结构支持 `array<Model>` 展开与跳转、`variants` 联合分支、内联嵌套对象 `properties` 与 `writeOnly` 标记；
   - 优先渲染原生 `example` / `examples`（缺失时用真实 `enum`/`items`/`additionalProperties`/`variants`/`constraints` 生成样本）；支持多 `Content-Type` (`mediaTypes`) 与响应 `headers` 展示；宽屏支持结构与示例并排对照（窄屏自动堆叠）。
3. **Markdown 渲染与信息层级（`api.ts`、`ApiReference.astro`）**：
   - 统一安全渲染接口、参数、请求体、响应、模型与字段的 Markdown 描述（行内代码、粗斜体、列表、换行、安全链接，禁止任意原始 HTML 注入；注意保留 `snake_case` 参数名）；
   - 调整标题与路径视觉层级，`summary` 优先扫读，路径与方法徽章紧随其后；
   - 严格保持对历史已发布 `ApiPayload` 快照（不含 Step 1 新增可选字段）的向后兼容。
4. **测试与验证**：
   - 补齐 `apps/site-renderer/src/tests/api-reference.test.ts` 单测（含旧版 `airplm-users-r9-en.json` 向后兼容、非对象/枚举/数组/联合/响应头/多 Content-Type/原生示例、Tag 折叠与 Markdown 安全渲染测试）；
   - 跑通 `pnpm --filter @docfabric/site-renderer check`（或 `astro check` / `tsc`）、`pnpm --filter @docfabric/site-renderer test`、`pnpm --filter @docfabric/site-renderer build` 及 `node ./apps/admin-web/scripts/ui-hygiene-guard.mjs`。

---

## 4. 环境与 Git 注意事项

- **Go 工具链**：如需运行根级脚本（`pnpm validate-contracts` 等），`.go-version` 为 `1.25.5`，请前置 `/Users/xiaogang/sdk/go1.25.5/bin` 到 `PATH`（不要修改 `.go-version`）。
- **分支策略**：继续在 `codex/api-ux-try-it` 分支增量开发，**严禁 `git reset` 或覆盖已有提交**；Step 3 验证通过并自审后提交到本地分支（**不要 push**）。
- **下一步交接**：Step 3 提交完成后，更新 `docs/plans/api-contract-fidelity-and-reader-ux-plan.md` 进度，生成 `docs/issues/handoffs/api-ux-step4-next-session.md`，并在回复末尾附上可直接复制的 Step 4 启动提示词。

---

## 5. 非目标边界（留待 Step 4）

- 本步骤 **不改动** `api/openapi.yaml` 契约结构、后端 `openapiimport/normalized.go` 与管理端 `apps/admin-web`；
- 本步骤 **不批量润色** `api/openapi.yaml` 业务接口描述（留给 Step 4）。

---

## 6. 可直接复制使用的下一会话启动提示词

```text
请按 docs/plans/api-contract-fidelity-and-reader-ux-plan.md 与 docs/issues/handoffs/api-ux-step3-next-session.md 执行 Step 3（读者端 ApiReference 阅读体验重构）。

要求：
1. 先阅读上述计划文档、交接文档以及当前 git status / log，保留 codex/api-ux-try-it 上已有的 ADR-075、Step 1 与 Step 2 提交，绝不 reset 或覆盖。
2. 仅完成 Step 3 范围（apps/site-renderer）：
   - 升级 apps/site-renderer/src/lib/api.ts、src/lib/readerI18n.ts、src/components/ApiReference.astro、src/styles/api.css（如有必要可增补纯 TS 辅助模块并保持 types.ts 向后兼容）；
   - 引入按 Tag 分组折叠 / 按需展开机制（保持静态站 #op-... / #schema-... 锚点跳转自动展开与无 JS 可用性），优化左侧索引筛选与当前锚点定位；
   - 对齐参数/属性可读性：参数类型增加 #schema-... 锚点、展示 enum/全量约束/示例，支持非对象模型完整呈现、数组 items 与内联对象/variants 分支展示、多 Content-Type 切换、响应 headers 展示、原生 example/examples 优先及宽屏结构/示例对照；
   - 为所有 description 增加安全 Markdown 渲染（禁止原始 HTML 注入、保留 snake_case），并调整标题与路径层级为 summary 优先。
3. 补齐 apps/site-renderer/src/tests/api-reference.test.ts 单测（保留旧版 ApiPayload 夹具向后兼容回归测试），跑通 @docfabric/site-renderer 相关检查、test、build 与 ui-hygiene-guard。
4. Step 3 验证通过后，做好代码自审并将改动提交到本地分支（不 push）；同步更新计划状态，生成 docs/issues/handoffs/api-ux-step4-next-session.md，并在最终回复中给出可直接复制到新会话执行的 Step 4 提示词。
```
