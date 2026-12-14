# API 契约解析保真与阅读器升级 — Step 1 交接

- 生成时间：2026-12-14
- 当前分支 / 基线：`codex/api-ux-try-it`，HEAD `397e584d`（工作区含 ADR-075 在线调试代理与多层结构树未提交改动，以及计划文档 `docs/plans/api-contract-fidelity-and-reader-ux-plan.md`）
- 当前 OpenAPI 基线：`api/openapi.yaml` 为 `0.103.0`（含 ADR-075 未提交变更）
- 目标步骤：**Step 1 — OpenAPI 契约模型增强与解析保真（Backend + Contract）**

---

## 1. 背景摘要

在排查导入仓库自身 `api/openapi.yaml` 后出现 `AiJobStatus` 枚举丢失、整体可读性不如 Swagger 的问题时，已定位核心根因在于后端契约归一化层与读模型对 OpenAPI 3.0/3.1 语义截断过多：
1. 顶层 `ApiContractSchema` 缺少 `enum`、`constraints`、`items`、`additionalProperties`、`example`，导致 `AiJobStatus`（`type: string, enum: [...]`）在规范里明明有枚举却在归一后只剩 `type: "string", properties: []`。
2. `contractSchemas` 在对象属性遇到 `$ref`（如 `AiJob.status`）时未穿透读取目标 Schema 的 `enum`/`format`/`constraints`/`description`。
3. `ApiContractSchemaProperty` 缺少 `items`（`AiJobList.items` 退化为无元素类型的空 `array`）、联合分支表达（OpenAPI 3.1 `anyOf`/`oneOf: [T, { type: "null" }]` 如 `AiJob.errorCode`、`AiJobList.nextCursor` 退化为 `"union"` 且 `nullable: false`）与原生 `example`。
4. `ApiContractParameter` 仅使用精简 `ApiContractTypeRef`，不携带 `enum`、`constraints`、`example`；`ApiContractRequestBody` / `ApiContractResponse` 丢弃多 `Content-Type` 独立 Schema、原生 `example` 与响应 `headers`。

完整 4 步路线见 [api-contract-fidelity-and-reader-ux-plan.md](../../plans/api-contract-fidelity-and-reader-ux-plan.md)。

---

## 2. Step 1 代码与契约锚点

- 计划文档：`docs/plans/api-contract-fidelity-and-reader-ux-plan.md`
- 契约与夹具：
  - `api/openapi.yaml`（`ApiContractConstraints` / `ApiContractTypeRef` / `ApiContractSchemaProperty` / `ApiContractSchema` / `ApiContractParameter` / `ApiContractRequestBody` / `ApiContractResponse`，L20984～L21220 附近）
  - `api/fixtures/protocol.json`、`api/fixtures/cases.json`、`scripts/openapi-contract.mjs`、`scripts/openapi-contract.test.mjs`、`scripts/api-protocol.test.mjs`
- 后端解析与测试：
  - `backend/internal/openapiimport/normalized.go`、`normalized_test.go`
  - `backend/internal/coreapi/api.gen.go`（`pnpm codegen` 生成）
  - `packages/core-client/src/schema.gen.ts`（`pnpm codegen` 生成）
- 下游消费方（Step 1 需保持编译通过与兼容性）：
  - `backend/internal/ai/cross_entity.go`、`cross_entity_test.go`
  - `backend/internal/core/api_publications.go`、`backend/internal/core/publications.go`、`backend/internal/core/api_definitions.go`
  - `apps/admin-web/src/services/apiContractTypes.ts`、`apps/admin-web/src/fixtures/services/apiDefinitionServiceFixture.ts`
  - `apps/site-renderer/src/types.ts`、`packages/publication-schema/fixtures/airplm/api/airplm-users-r9-en.json`

---

## 3. Step 1 必做要求

1. **增强 `ApiContract*` 契约读模型（`api/openapi.yaml`）**：
   - 保持对已有 `Publication V3 / ApiPayload` 历史快照的向后兼容（`site-renderer` 读取旧快照不缺失字段报错；尽量采用合理的可选字段或显式 nullable/默认字段并同步所有生成物与夹具）。
   - 覆盖以下信息保真：
     - `ApiContractSchema`：补齐 `enum`、`constraints`、`items`、`additionalProperties`、`example`（或序列化示例）；
     - `ApiContractTypeRef` / `ApiContractSchemaProperty`：补齐 `enum`、`constraints`、`items`（支持 `array<AiJob>`）、联合/组合分支表达（`oneOf`/`anyOf`/`allOf` 引用及内联分支）与 `example`；
     - `ApiContractParameter`：补齐或通过 `schema` 携带 `enum`、`constraints`、`example`；
     - `ApiContractRequestBody` / `ApiContractResponse`：保留多 `Content-Type` 各自对应的 `schema` / `example`，以及响应 `headers`。
2. **改造 `backend/internal/openapiimport/normalized.go`**：
   - 顶层 Schema 抽取 `enum`、`constraints`、`items`、`additionalProperties`、`example`；
   - 属性为 `$ref` 时穿透解析目标 Schema 的 `enum`、`format`、`constraints`、`description`（属性自身覆写优先，注意循环引用防死循环）；
   - 识别 OpenAPI 3.1 `anyOf` / `oneOf` 中的 `{ type: "null" }` 为 `nullable: true`，并保留非 null 分支的基础类型/约束/引用；
   - `allOf` / `oneOf` / `anyOf` 支持提取内联对象分支而不止 `$ref`；
   - 参数抽取 `enum`/`constraints`/`example`；请求体与响应抽取多 media type 与原生 `example`/`examples`、响应 `headers`。
3. **代码生成、单测与契约门禁**：
   - 执行 `pnpm codegen` 与 `pnpm validate-contracts`；
   - 在 `backend/internal/openapiimport/normalized_test.go` 增加完整单测（必须覆盖类似 `AiJobStatus` 顶层枚举+参数/属性 `$ref`、`AiJobList.items` 数组 `$ref`、`anyOf: [T, null]`、响应头与原生 `example`）；
   - 跑通 `go test ./internal/openapiimport/... ./internal/ai/... ./internal/core/...`、前端类型检查与相关契约测试（`pnpm test` 或对应包测试）。

---

## 4. 环境与 Git 注意事项

- **Go 工具链**：`.go-version` 为 `1.25.5`，系统默认 `go` 为 `1.26.10`；仓库自带 `/Users/xiaogang/go/bin/go1.25.5`，执行根级脚本或 `go test` 时请在命令前挂载 `PATH`（例如创建软链目录前置到 `PATH`），不要修改 `.go-version`。
- **现有未提交改动**：当前 `codex/api-ux-try-it` 工作区包含 ADR-075 的未提交改动与本计划文档，**严禁 `git reset` / `git checkout --` 丢弃现有工作**。
- **提交规范**：Step 1 完成并通过验证后，先确认提交策略（若工作区存在前序 ADR-075 改动，可先将 ADR-075 与本计划/交接分开提交，或清晰拆分为 ADR-075 提交 + Step 1 提交），确保本分支历史清晰；**不要 push 到远端**。
- **下一步交接**：Step 1 提交完成后，更新 `docs/plans/api-contract-fidelity-and-reader-ux-plan.md` 进度，创建 `docs/issues/handoffs/api-ux-step2-next-session.md`，并在回复末尾附上可直接复制的 Step 2 启动提示词。

---

## 5. 非目标边界（留待后续 Step）

- 本步骤 **不做** Admin Web 与 Site Renderer 的 UI 改版（仅保证类型同步、fixture 兼容与现有测试/构建通过），UI 升级分别留给 Step 2 与 Step 3；
- 本步骤 **不批量润色** `api/openapi.yaml` 现有业务接口的 `description`（留给 Step 4）。

---

## 6. 可直接复制使用的下一会话启动提示词

```text
请按 docs/plans/api-contract-fidelity-and-reader-ux-plan.md 与 docs/issues/handoffs/api-ux-step1-next-session.md 执行 Step 1（OpenAPI 契约模型增强与解析保真）。

要求：
1. 先阅读上述计划文档、交接文档以及当前 git status / diff，保留 codex/api-ux-try-it 上已有的 ADR-075 未提交改动，绝不 reset 或覆盖。
2. 仅完成 Step 1 范围：
   - 演进 api/openapi.yaml 中 ApiContract* 读模型（保持对历史 Publication V3 / ApiPayload 快照的向后兼容）；
   - 改造 backend/internal/openapiimport/normalized.go，解决顶层枚举/约束丢失、$ref 属性未穿透、数组 items 丢失、OpenAPI 3.1 anyOf/oneOf + null 退化、原生 example/多 Content-Type/响应头丢失等问题；
   - 执行 pnpm codegen、pnpm validate-contracts 与 Go/TS 编译测试，并在 normalized_test.go 补充充分单测（含 AiJobStatus、AiJobList.items、anyOf nullability、响应头、example 等场景）。
3. 注意本地 Go 工具链要求 1.25.5（可使用 /Users/xiaogang/go/bin/go1.25.5 前置 PATH），不要修改 .go-version。
4. Step 1 验证通过后，做好代码自审并将任务改动提交到本地分支（不 push）；同步更新计划状态，生成 docs/issues/handoffs/api-ux-step2-next-session.md，并在最终回复中给出可直接复制到新会话执行的 Step 2 提示词。
```
