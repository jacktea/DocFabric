# API 契约解析保真与阅读器升级 — Step 2 交接

- 生成时间：2026-12-14
- 当前分支：`codex/api-ux-try-it`（已完成 ADR-075 提交与 Step 1 提交，未 push）
- 当前 OpenAPI 基线：`api/openapi.yaml` 为 `0.103.0`（`ApiContract*` 保真模型与 `openapiimport.Contract` 已落地）
- 目标步骤：**Step 2 — 管理端 API 查看器可读性与布局升级（Admin Web）**

---

## 1. Step 1 已完成进度摘要

1. **契约读模型演进（向后兼容历史 `Publication V3 / ApiPayload` 快照）**：
   - `api/openapi.yaml` 新增 `ApiContractExampleValue`、`ApiContractNamedExample`、`ApiContractVariantKind`、`ApiContractMediaType`、`ApiContractHeader`；
   - `ApiContractConstraints` 可选扩充 `minItems`、`maxItems`、`uniqueItems`、`exclusiveMinimum`、`exclusiveMaximum`、`multipleOf`、`const`；
   - `ApiContractTypeRef` / `ApiContractSchemaProperty` / `ApiContractSchema` / `ApiContractParameter` / `ApiContractRequestBody` / `ApiContractResponse` 可选扩充 `enum`、`constraints`、`items`、`additionalProperties`、`properties`、`required`、`variantKind`、`variants`、`mediaTypes`、`headers`、`example`、`writeOnly`。
   - `backend/internal/coreapi/api.gen.go` 与 `packages/core-client/src/schema.gen.ts` 已通过 `pnpm codegen` 与 `pnpm --filter @docfabric/core-client build` 同步；`apps/admin-web/src/services/apiContractTypes.ts` 已导出全部新增 `ApiContract*` 类型。
2. **后端解析保真（`backend/internal/openapiimport/normalized.go`）**：
   - 顶层枚举/基本类型别名/数组/字典（如 `AiJobStatus`、`Id`、`IdList`、`StringMap`）保留 `enum`、`constraints`、`items`、`additionalProperties`、`example`；
   - `$ref` 属性穿透读取目标 `enum`/`format`/`constraints`/`description`/`readOnly`/`writeOnly`/`deprecated`（属性显式覆写优先）；
   - OpenAPI 3.1 `anyOf`/`oneOf` 含 `{ type: "null" }` 识别为 `nullable: true` 并解包单分支或保留多分支 `variants`；
   - 支持 `allOf`/`oneOf`/`anyOf` 内联对象分支、参数约束/枚举/示例、多 `Content-Type` (`mediaTypes`)、响应 `headers` 与原生 `example`/`examples`。

完整 4 步路线见 [api-contract-fidelity-and-reader-ux-plan.md](../../plans/api-contract-fidelity-and-reader-ux-plan.md)。

---

## 2. Step 2 代码与契约锚点

- 计划文档：`docs/plans/api-contract-fidelity-and-reader-ux-plan.md`
- 契约与类型入口：
  - `apps/admin-web/src/services/apiContractTypes.ts`（已导出 `ApiContractConstraints`、`ApiContractParameter`、`ApiContractRequestBody`、`ApiContractResponse`、`ApiContractMediaType`、`ApiContractHeader`、`ApiContractNamedExample`、`ApiContractVariantKind` 等）
  - `packages/core-client/src/schema.gen.ts`
- 管理端核心改造文件：
  - `apps/admin-web/src/components/api/apiContract.ts`（`typeLabel`、`constraintLabels`、`buildSchemaFieldTree`、`buildSampleValueForSchema`、`buildSampleValueForTypeRef`、`buildSampleJsonText`、`collectTypeRefs`、`schemaOutboundRefs` 等）
  - `apps/admin-web/src/components/api/SchemaStructureView.tsx`
  - `apps/admin-web/src/components/api/ApiContractOperationsTab.tsx`
  - `apps/admin-web/src/components/api/ApiContractSchemasTab.tsx`
  - `apps/admin-web/src/components/api/ApiContractReader.tsx`
  - `apps/admin-web/src/components/api/ApiTryItPanel.tsx`
- 夹具、单测与 UI 门禁：
  - `apps/admin-web/src/services/apiContractFixture.ts`、`apps/admin-web/src/fixtures/services/apiDefinitionServiceFixture.ts`
  - `apps/admin-web/src/tests/api-contract.test.ts`
  - `apps/admin-web/src/tests/p2-t095-global-layout-governance.test.ts`、`apps/admin-web/scripts/check-ui-boundaries.mjs`、`apps/admin-web/scripts/ui-hygiene-guard.mjs`

---

## 3. Step 2 必做要求

1. **非对象模型与枚举完整呈现（`ApiContractSchemasTab.tsx`、`apiContract.ts`）**：
   - 对顶层 `enum`（如 `AiJobStatus`）、基础类型别名（如 `Id`）、顶层数组（`items`）、字典（`additionalProperties`）和联合模型（`variants` / `variantKind`）展示完整类型签名、枚举值列表、约束徽章与原生示例/生成示例；
   - 移除对非对象模型误导性的“未声明属性”空白提示。
2. **参数表与属性树补全（`apiContract.ts`、`SchemaStructureView.tsx`、`ApiContractOperationsTab.tsx`、`ApiContractSchemasTab.tsx`）**：
   - 参数列表与属性树原地展示 `enum` 选项、`format`、全量约束（`minLength`/`maxLength`/`minimum`/`maximum`/`exclusiveMinimum`/`exclusiveMaximum`/`multipleOf`/`pattern`/`default`/`minItems`/`maxItems`/`uniqueItems`/`const`）、`writeOnly` 标记；
   - 数组属性支持展示 `array<AiJob>` 等元素类型（`property.items`），并支持原地展开子结构与跳转目标 Schema；
   - 联合/组合分支（`variants` + `variantKind`）和内联嵌套对象（`properties`）支持原地展开与类型切换。
3. **原生示例、多 Content-Type 与响应头（`apiContract.ts`、`SchemaStructureView.tsx`、`ApiContractOperationsTab.tsx`、`ApiTryItPanel.tsx`）**：
   - 优先使用规范原生 `example` / `examples`（含多命名示例切换），缺失时基于真实 `enum`、`items`、`additionalProperties`、`variants`、`constraints` 生成确定性示例；
   - 请求体与响应支持多 `Content-Type`（`mediaTypes`）切换查看对应 Schema 与示例；
   - 响应区域完整展示响应 `headers`（名称、必填、类型/约束、描述、示例）；
   - `ApiTryItPanel` 参数输入区对 `enum` 提供快捷选择/选项提示，并对请求体优先填入原生/更完整的示例。
4. **Markdown 渲染与信息层级升级（对齐 Swagger / Scalar / Redoc 可读性）**：
   - 为接口、参数、请求体、响应、模型与字段的 `description` 提供安全轻量的 Markdown 渲染（支持行内代码 `` `code` ``、粗体/斜体、安全链接、无序/有序列表、段落换行，禁止任意原始 HTML 注入）；
   - 左侧接口导航列表与详情头部突出 `summary` 扫读（path 退为次级等宽副标题），支持按 Tag 分组折叠/展开（并注意遵守 `p2-t095-global-layout-governance.test.ts` 的 2 栏布局约束与 `ui-hygiene-guard.mjs`）；
   - 宽屏下 `SchemaStructureView` / 接口详情支持字段结构与 JSON 示例并排对照阅读（窄屏自动堆叠），并保持键盘焦点、空/错状态与响应式不回归。
5. **夹具与验证**：
   - 在 `apps/admin-web/src/services/apiContractFixture.ts` 与 `apps/admin-web/src/tests/api-contract.test.ts` 补齐顶层枚举、数组 `items`、联合分支 `variants`、原生 `example`、多 `Content-Type`、响应 `headers` 与 Markdown 渲染单测；
   - 跑通 `pnpm --filter @docfabric/admin-web lint`、`pnpm --filter @docfabric/admin-web test`、`pnpm --filter @docfabric/admin-web build`。

---

## 4. 环境与 Git 注意事项

- **Go 工具链**：如需运行根级脚本（`pnpm validate-contracts` 等），`.go-version` 为 `1.25.5`，请前置 `/Users/xiaogang/sdk/go1.25.5/bin` 到 `PATH`（不要修改 `.go-version`）。
- **分支策略**：继续在 `codex/api-ux-try-it` 分支增量开发，**严禁 `git reset` 或覆盖已有提交**；Step 2 验证通过并自审后提交到本地分支（**不要 push**）。
- **下一步交接**：Step 2 提交完成后，更新 `docs/plans/api-contract-fidelity-and-reader-ux-plan.md` 进度，生成 `docs/issues/handoffs/api-ux-step3-next-session.md`，并在回复末尾附上可直接复制的 Step 3 启动提示词。

---

## 5. 非目标边界（留待后续 Step）

- 本步骤 **不改动** `api/openapi.yaml` 契约结构与后端 `openapiimport/normalized.go`；
- 本步骤 **不改动** 读者端 `apps/site-renderer` 的 UI（留给 Step 3）；
- 本步骤 **不批量润色** `api/openapi.yaml` 业务接口描述（留给 Step 4）。

---

## 6. 可直接复制使用的下一会话启动提示词

```text
请按 docs/plans/api-contract-fidelity-and-reader-ux-plan.md 与 docs/issues/handoffs/api-ux-step2-next-session.md 执行 Step 2（管理端 API 查看器可读性与布局升级）。

要求：
1. 先阅读上述计划文档、交接文档以及当前 git status / log，保留 codex/api-ux-try-it 上已有的 ADR-075 与 Step 1 提交，绝不 reset 或覆盖。
2. 仅完成 Step 2 范围（apps/admin-web）：
   - 升级 apiContract.ts、SchemaStructureView.tsx、ApiContractOperationsTab.tsx、ApiContractSchemasTab.tsx、ApiTryItPanel.tsx；
   - 完整呈现非对象模型（enum/别名/数组/字典/联合）并移除误导性的“未声明属性”提示；补全参数与属性树的枚举、全量约束、数组 items 展开、variants 联合分支与内联对象属性；
   - 支持原生 example/examples 优先展示、多 Content-Type 切换、响应 Headers 展示、Try It 枚举输入提示与结构/示例并排对照；
   - 为 description 增加安全 Markdown 渲染，优化接口列表/头部 summary 优先层级与 Tag 折叠，并遵守既有 UI 边界与布局守护（check-ui-boundaries / ui-hygiene-guard / p2-t095 测试）。
3. 补齐 apiContractFixture.ts 与 api-contract.test.ts 单测，跑通 pnpm --filter @docfabric/admin-web lint、test 与 build（如有界面检查条件可做真实渲染核查）。
4. Step 2 验证通过后，做好代码自审并将改动提交到本地分支（不 push）；同步更新计划状态，生成 docs/issues/handoffs/api-ux-step3-next-session.md，并在最终回复中给出可直接复制到新会话执行的 Step 3 提示词。
```
