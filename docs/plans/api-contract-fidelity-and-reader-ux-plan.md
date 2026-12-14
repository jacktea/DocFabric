# 实施计划：API 契约解析保真与阅读器可读性升级

- Date: 2026-12-14
- Branch: `codex/api-ux-try-it`
- Related: [ADR-037](../adr/ADR-037-read-only-derived-contract.md) · [ADR-075](../adr/ADR-075-admin-api-try-it-proxy.md)
- Status: **Done（Step 1 ～ Step 4 全部完成）**

---

## 1. 背景与目标

实测导入仓库自身 OpenAPI 3.1 规范（[api/openapi.yaml](../../api/openapi.yaml)）后，暴露出两类核心问题：

1. **契约归一化阶段存在结构性信息丢失**：
   - 顶层非对象 Schema（如 `AiJobStatus` 枚举、`Id`/`Slug` 字符串约束、数组/字典模型）丢弃 `enum` 与约束，前端退化显示为普通 `string` 且提示“未声明属性”；
   - 对象属性通过 `$ref` 引用枚举或带约束模型（如 `AiJob.status`）时，未穿透读取目标 Schema 的 `enum`/约束/`format`；
   - 对象属性为数组（如 `AiJobList.items`）时丢失 `items` 元素引用与类型，前端退化为空 `array`；
   - OpenAPI 3.1 的 `anyOf`/`oneOf: [T, { type: "null" }]`（如 `AiJob.errorCode`、`AiJobList.nextCursor`）退化为黑盒 `"union"` 且丢失 `nullable: true` 与分支信息；
   - 原生 `example`/`examples`、多 `Content-Type` 独立 Schema、响应 `headers`、`allOf`/`oneOf`/`anyOf` 内联分支均未提取。
2. **前后端查看器可读性与 Swagger / Scalar / Redoc 存在明显差距**：
   - 描述字段未渲染 Markdown（`` `code` ``、列表、换行裸露）；
   - 接口列表与标题路径压过 `summary`，数百个接口时难以快速扫读；
   - 读者端（`site-renderer`）将 290+ 接口与嵌套属性全量平铺展开在一个超长 DOM 中，且参数缺少枚举/约束与 Schema 锚点跳转；
   - 字段结构与 JSON 示例互斥切换，无法并排对照。

目标：在**保持对历史已发布 `Publication V3 / ApiPayload` 快照向后兼容**的前提下，完成契约保真、管理端体验、读者端重构与真实规范回归验证。

---

## 2. 分步实施路线

```mermaid
flowchart LR
    S1["Step 1<br/>契约模型增强与<br/>openapiimport 保真"]
    S2["Step 2<br/>管理端 API 查看器<br/>可读性与布局升级"]
    S3["Step 3<br/>读者端 ApiReference<br/>阅读体验重构"]
    S4["Step 4<br/>自身 OpenAPI 润色与<br/>全栈回归验证"]

    S1 --> S2
    S1 --> S3
    S2 --> S4
    S3 --> S4
```

### Step 1：OpenAPI 契约模型增强与解析保真（Backend + Contract） — **Done**

- **完成摘要**：已演化 `api/openapi.yaml` `ApiContract*` 可选兼容字段（`ApiContractConstraints` 补充 `minItems`/`maxItems`/`uniqueItems`/`exclusiveMinimum`/`exclusiveMaximum`/`multipleOf`/`const`，新增 `ApiContractExampleValue`/`ApiContractNamedExample`/`ApiContractVariantKind`/`ApiContractMediaType`/`ApiContractHeader`，扩充 `ApiContractTypeRef`/`ApiContractSchemaProperty`/`ApiContractSchema`/`ApiContractParameter`/`ApiContractRequestBody`/`ApiContractResponse`）；已改造 `backend/internal/openapiimport/normalized.go` 实现 `$ref` 穿透、OpenAPI 3.1 `anyOf`/`oneOf + null` 解包、内联 `allOf`/`oneOf`/`anyOf` 与嵌套属性提取、`items`/`additionalProperties`/多 `Content-Type`/原生 `example`/`examples`/响应 `headers` 提取；已同步 `coreapi`、`@docfabric/core-client`、`site-renderer/src/types.ts`、`backend/internal/ai/cross_entity.go` 并通过 `pnpm validate-contracts`、Go 单测与 TS 类型/单测。

- **核心文件**：
  - `api/openapi.yaml`、`api/fixtures/protocol.json`、`api/fixtures/cases.json`
  - `backend/internal/openapiimport/normalized.go`、`normalized_test.go`
  - 生成产物：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`
  - 兼容消费方：`backend/internal/ai/cross_entity.go`、`apps/admin-web/src/services/apiContractTypes.ts`、`apps/site-renderer/src/types.ts`
- **关键改造**：
  1. 扩充 `ApiContractSchema`：增加可选/兼容字段 `enum`、`constraints`、`items`（`ApiContractTypeRef`）、`additionalProperties`（`ApiContractTypeRef` / 布尔标记）、`example`；
  2. 扩充 `ApiContractTypeRef` / `ApiContractSchemaProperty`：补齐 `enum`、`constraints`、`items`、联合/组合分支 `variants`（或 `oneOf`/`anyOf` 引用与内联类型列表）及 `example`；
  3. 扩充 `ApiContractParameter`（支持内联及 `$ref` 解析出的 `enum`、`constraints`、`example`）、`ApiContractRequestBody` / `ApiContractResponse`（多 `contentType` 独立 Schema、`example`、响应 `headers`）；
  4. 升级 `normalized.go`：
     - `$ref` 属性穿透读取目标 `enum`/`format`/`constraints`/`description`（属性显式覆写优先）；
     - 识别 OpenAPI 3.1 `anyOf`/`oneOf` 中的 `{ type: "null" }` 为 `nullable: true`，并保留非 null 分支的类型、`$ref` 与约束；
     - 支持数组属性 `items` 递归归一化、字典 `additionalProperties`、以及 `allOf`/`oneOf`/`anyOf` 内联对象分支。
  5. 执行 `pnpm codegen` 与 `pnpm validate-contracts`，补齐 `normalized_test.go` 单测（含对 `AiJobStatus`、`AiJobList`、`anyOf` nullability、响应头、原生 `example` 的真实解析测试）。
- **向后兼容约束**：新增字段在 `site-renderer` 读取侧与 `Publication` 反序列化侧均做缺省兼容（历史已发布快照不含新字段时可零报错降级展示）。

### Step 2：管理端 API 查看器可读性升级（Admin Web） — **Done**

- **完成摘要**：已完成管理端 API 查看器升级：新增纯 AST 安全 Markdown 解析器 `apps/admin-web/src/components/api/safeMarkdown.ts` 与 `<MarkdownText />`（白名单语法渲染、URL 协议校验与 XSS 中和，保留 `snake_case` 标识符）；升级 `apiContract.ts` 补全 13 项校验约束、数组 `items`/字典 `additionalProperties`/内联对象/联合 `variants` 递归树构建、全量引用追踪、非对象摘要元信息、原生 `example`/`examples` 优先级与多 `Content-Type` 工具；升级 `SchemaStructureView.tsx`、`ApiContractSchemasTab.tsx`、`ApiContractOperationsTab.tsx` 与 `ApiTryItPanel.tsx`，实现非对象模型（枚举/别名/数组/字典/联合）完整呈现并移除“未声明属性”误导提示、支持 `@container` 宽屏结构/示例并排对照、左侧 Summary 优先 + Tag 分组折叠、多 `Content-Type` 与响应 `Headers` 展示及 `Try It` 枚举下拉提示；在 `apiContractFixture.ts` 与 `api-contract.test.ts` 补齐单测并跑通 `@docfabric/admin-web` `lint`、`test` 与 `build`。

- **核心文件**：
  - `apps/admin-web/src/components/api/safeMarkdown.ts`
  - `apps/admin-web/src/components/api/apiContract.ts`
  - `apps/admin-web/src/components/api/SchemaStructureView.tsx`
  - `apps/admin-web/src/components/api/ApiContractOperationsTab.tsx`
  - `apps/admin-web/src/components/api/ApiContractSchemasTab.tsx`
  - `apps/admin-web/src/components/api/ApiTryItPanel.tsx`
  - `apps/admin-web/src/services/apiContractFixture.ts`、`apps/admin-web/src/tests/api-contract.test.ts`
- **关键改造**：
  1. **非对象模型与枚举完整呈现**：对 `enum`、基础类型别名、顶层数组、字典 Schema 展示完整类型签名、枚举值徽章列表、校验约束与示例，移除误导性的“未声明属性”空白提示；
  2. **参数表与属性树补全**：原地显示枚举值、`format`、长度/数值/正则/默认值约束、数组元素类型（`array<AiJob>` 可原地展开与跳转）与 `oneOf`/`anyOf` 分支；
  3. **示例与多介质支持**：优先渲染提取的原生 `example`，缺失时用真实枚举/数组元素/分支样本生成；支持多 `Content-Type` 切换及响应 `Headers` 展示；`Try It` 参数输入对枚举自动提供快捷下拉/提示；
  4. **Markdown 与视觉层级**：为所有 `description` 增加安全的 Markdown 渲染；左栏和接口头部突出 `summary` 与 Tag 折叠；宽屏下支持字段结构与 JSON 示例并排对照阅读。

### Step 3：读者端 ApiReference 阅读体验重构（Site Renderer） — **Done**

- **完成摘要**：已完成读者端 `ApiReference` 阅读体验重构：新增安全轻量 Markdown 解析与 HTML 渲染器 `apps/site-renderer/src/lib/safeMarkdown.ts`（白名单语法、URL 安全校验与 HTML 转义，保留 `snake_case` 标识符）；升级 `apps/site-renderer/src/lib/api.ts` 与 `readerI18n.ts`，补全全量 13 项约束标签、非对象模型摘要（`enum`/标量别名/`array<T>`/`map<string, T>`/`variants`）、`array<Model>` 与内联对象/字典/联合分支递归属性展开、多 `Content-Type`（`mediaTypes`）解析、原生 `example`/`examples` 优先级及 `shouldCollapseTagGroups`/`shouldCollapseSchemas` 折叠阈值；拆出 `ApiPropertyRows.astro` 与 `ApiSchemaStructure.astro` 并升级 `ApiReference.astro` 与 `api.css`，实现按 Tag 原生 `<details>` 分组折叠（`>30` 接口按需折叠，支持全部展开/收起及 `#op-...`/`#schema-...` 锚点跳转自动展开与无 JS 可用性）、左侧 Summary 优先导航 + 搜索联动与 `IntersectionObserver` 当前锚点高亮、参数类型 `#schema-...` 锚点与枚举/约束/示例内联展示、响应 `headers` 表与 `@container` 宽屏结构/示例对照；在 `api-reference.test.ts` 补齐单测并跑通 `@docfabric/site-renderer` `lint`、`test`（267 项全过）、`build`、`test:geometry` 与 `ui-hygiene-guard.mjs`。

- **核心文件**：
  - `apps/site-renderer/src/lib/safeMarkdown.ts`、`apps/site-renderer/src/lib/api.ts`、`apps/site-renderer/src/lib/readerI18n.ts`
  - `apps/site-renderer/src/components/ApiPropertyRows.astro`、`apps/site-renderer/src/components/ApiSchemaStructure.astro`、`apps/site-renderer/src/components/ApiReference.astro`
  - `apps/site-renderer/src/styles/api.css`
  - `apps/site-renderer/src/tests/api-reference.test.ts`
- **关键改造**：
  1. **缓解 290+ 接口全量平铺的阅读疲劳**：引入按 Tag 分组折叠 / 按需展开机制（保持静态站锚点跳转与无 JS 基础可用性），优化左侧索引筛选与当前锚点定位；
  2. **参数与模型可读性对齐**：参数类型增加 `#schema-...` 锚点链接、显示枚举/约束/默认值；支持数组元素展开、联合类型展示、响应 `headers` 及多 `Content-Type`；
  3. **Markdown 与信息层级**：统一渲染接口与字段的 Markdown 描述；调整标题与路径层级，`summary` 优先扫读；保留旧版 `ApiPayload` 夹具（如 `airplm-users-r9-en.json`）向后兼容测试。

### Step 4：自身 OpenAPI 规范润色与全链路验证收口 — **Done**

- **完成摘要**：
  1. 安全润色 [api/openapi.yaml](../../api/openapi.yaml)（保持 `0.103.0` 契约与运行时语义零破坏）：补齐全部 17 个根 `tags` 说明（含 `Sites`、`FAQ`、`Snippets`、`Members`）、`Id` / `NullableId` / `VersionToken` / `StrongETag` / `CursorToken` / `RevisionNumber` / `Name`、`PermissionRole` / `PermissionAction` / `Lifecycle` / `SpaceNodeKind` / `ChildrenDeletionStrategy` / `SiteDeletionBindingKind`、`AiJobStatus` / `AiJob` / `AiJobList` / `AiProviderType` / `AiAuthoring*` / `AiVariantTranslationBasis` / `AiAskHistoryRole`、`ApiContract*` / `ApiTryIt*` / `ApiDefinitionLifecycle` / `ApiDefinitionSourceFormat` / `ApiTokenAccessScope`、`SiteRuntime*` / `SiteEntrypoint*` / `SiteRedirectStatusCode` / `SiteColorMode` / `SiteHomeMode` / `SiteContentWidth` / `ThemeTokenKey` / `ThemeContrastLevel`、`DocumentAnnotation*` / `AnnotationInboxScope`、`Webhook*` / `NotificationSmtpSecurity`、`PdfPaperSize` / `DocumentExportFormat` / `SpaceExportFormat` / `ActivationAutoStatus` / `PublicationHealth*` / `AssetPreview*` / `AssetQuery*` / `NavigationUnusableReason` 等核心枚举与模型的 `description`，补充 `getProject` / `listSpaces` / `getDocument` / `getEditorial` / API 回收站等接口 `description`，并在 `Id`、`AiJobStatus`、`ApiTryItRequest`（OAS 3.1 `examples` 数组）、`listProjectAiJobs` 查询参数与 `executeApiDefinitionTryIt` 请求/响应介质上补充合规原生示例；同步刷新 `coreapi`、`@docfabric/core-client` 与 `tools/codegen/manifest.json`；
  2. 在 [backend/internal/openapiimport/normalized_test.go](../../backend/internal/openapiimport/normalized_test.go) 扩充 `TestContractNormalizesRepositoryOpenAPISpec` 与 `TestContractNormalizesNumericExclusiveAndMultipleOfConstraints`，以仓库真实 `api/openapi.yaml` 为夹具端到端断言 17 个 Tag 描述、顶层枚举与描述、13 项校验约束（含 `exclusiveMinimum` / `exclusiveMaximum` / `multipleOf`）、数组 `items`、字典 `additionalProperties`、OpenAPI 3.1 `anyOf`/`oneOf + null` 穿透、多 `Content-Type`、`headers` 与原生 `example`/`examples` 提取；
  3. 跑通全栈门禁：`pnpm validate-contracts`（293 ops / 949 cases + 141 KDoc cases + codegen check）、`pnpm verify`（`go vet ./...`、`gofmt -l`、Prettier、Root TSC、Go 全量测试、129 项 scripts 测试、packages 与 apps 单测——`admin-web` 847 项、`site-renderer` 267 项——及全量构建）、`pnpm --filter @docfabric/admin-web test:geometry`（`--strict --with-reader` 零违规）及 Playwright 真实页面核查（管理端 API 定义页与读者端 `/en/v1/api-users` 零报错、零溢出）。

- **核心文件**：
  - `api/openapi.yaml`、`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`
  - `backend/internal/openapiimport/normalized_test.go`
  - `docs/plans/api-contract-fidelity-and-reader-ux-plan.md`
- **关键验证**：
  1. 将仓库真实 `api/openapi.yaml` 作为测试夹具验证 `openapiimport.Contract` 端到端保真度；
  2. 运行 `pnpm validate-contracts`、`go test ./...`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm verify`、`ui-geometry-guard.mjs --strict --with-reader` 与真实界面渲染核查。

---

## 3. 风险与注意事项

- `api/openapi.yaml` 版本号与契约夹具由 `pnpm codegen` / `scripts/openapi-contract.test.mjs` 严格钉住，Step 1 必须在同一批次内保证 `api/fixtures`、`coreapi`、`core-client` 完全同步；
- `backend/internal/ai/cross_entity.go` 的 `SummarizeOpenAPIContract` 与 `formatTypeRef` 消费 `ApiDefinitionContract` 为 AI 指南生成提供上下文，Step 1 需同步确认其只读拼接不受新增字段影响（并可受益于枚举/数组元素保留）；
- 当前分支 `codex/api-ux-try-it` 已含 ADR-075 未提交改动，各步骤仅做增量修改，不回退已有改动。

---

## 4. 分步执行与提交规范

- 本计划分 Step 1 ～ Step 4 在新会话中依次执行；
- **每个 Step 完成后必须**：
  1. 跑完该 Step 对应的测试与契约门禁并自审差异；
  2. 将该 Step 改动提交到当前分支 `codex/api-ux-try-it`（不 `git reset`，不丢弃已有工作；如工作区存在前序未提交的 ADR-075 改动，需先确认独立提交或一并分门别类提交，避免无记录覆盖）；
  3. 同步更新本计划对应 Step 状态，并生成下一步交接文件 `docs/issues/handoffs/api-ux-step<N+1>-next-session.md`，在回复末尾附上可直接复制的下一会话启动提示词。

