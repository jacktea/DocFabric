# API 契约解析保真与阅读器升级 — Step 4 交接

- 生成时间：2026-12-14
- 当前分支：`codex/api-ux-try-it`（已完成 ADR-075、Step 1、Step 2 与 Step 3 提交，未 push）
- 当前 OpenAPI 基线：`api/openapi.yaml` 为 `0.103.0`（`ApiContract*` 保真模型、`openapiimport.Contract`、管理端查看器与读者端 `ApiReference` 升级均已落地）
- 目标步骤：**Step 4 — 自身 OpenAPI 规范润色与全栈回归验证收口**

---

## 1. Step 1 ～ Step 3 已完成进度摘要

1. **Step 1（Backend + Contract）**：
   - `api/openapi.yaml` 扩充全量 13 项 `ApiContractConstraints`、`ApiContractExampleValue`、`ApiContractNamedExample`、`ApiContractVariantKind`、`ApiContractMediaType`、`ApiContractHeader` 及 `ApiContractTypeRef` / `ApiContractSchemaProperty` / `ApiContractSchema` / `ApiContractParameter` / `ApiContractRequestBody` / `ApiContractResponse` 保真字段；
   - `backend/internal/openapiimport/normalized.go` 已穿透 `$ref`、解包 OpenAPI 3.1 `anyOf`/`oneOf + null`、提取 `items` / `additionalProperties` / 内联对象 `properties` / `variants` / `mediaTypes` / `headers` / 原生 `example` 与 `examples`；
   - `coreapi`、`@docfabric/core-client`、`site-renderer/src/types.ts` 已同步，并通过 `pnpm validate-contracts`、Go 单测与 TS 类型/单测。
2. **Step 2（Admin Web）**：
   - 新增 `apps/admin-web/src/components/api/safeMarkdown.ts`，升级 `apiContract.ts`、`SchemaStructureView.tsx`、`ApiContractSchemasTab.tsx`、`ApiContractOperationsTab.tsx` 与 `ApiTryItPanel.tsx`，完成非对象模型完整呈现、宽屏结构/示例对照、多 Content-Type、响应 Headers、Summary 优先与 Tag 折叠及 Try It 枚举提示。
3. **Step 3（Site Renderer）**：
   - 新增 `apps/site-renderer/src/lib/safeMarkdown.ts`、`ApiPropertyRows.astro`、`ApiSchemaStructure.astro`；升级 `api.ts`、`readerI18n.ts`、`ApiReference.astro`、`api.css`；
   - 完成按 Tag 原生 `<details>` 分组折叠（`>30` 接口按需折叠，支持 `#op-...`/`#schema-...` 锚点跳转自动展开与无 JS 可用性）、左侧 Summary 优先索引 + 锚点高亮定位、参数 `#schema-...` 锚点与全量约束/枚举/示例、非对象模型完整呈现、多 `Content-Type` 与响应 `Headers`、原生 `example`/`examples` 优先、`@container` 宽屏结构/示例对照、安全 Markdown 描述渲染及 Summary 优先接口标题；
   - `@docfabric/site-renderer` `lint`、`test`（267 项全过，含旧版 `airplm-users-r9-en.json` 回归）、`build`、`test:geometry` 与 `ui-hygiene-guard.mjs` 均已验证通过。

完整 4 步路线见 [api-contract-fidelity-and-reader-ux-plan.md](../../plans/api-contract-fidelity-and-reader-ux-plan.md)。

---

## 2. Step 4 代码与契约锚点

- 计划文档：`docs/plans/api-contract-fidelity-and-reader-ux-plan.md`
- 目标规范与测试夹具：
  - `api/openapi.yaml`（仅补充关键枚举/模型/操作如 `AiJobStatus`、`AiJobType` 等的 `description` 说明，**严禁改动任何运行时接口路径、字段类型、校验语义或破坏已锁定的 API 契约版本**；如确需同步产物，确认是否触发 `pnpm codegen` / `api/fixtures/` 并保持 `pnpm validate-contracts` 通过）
  - `backend/internal/openapiimport/normalized.go` 与 `backend/internal/openapiimport/normalized_test.go`（将仓库真实 `api/openapi.yaml` 作为测试夹具验证 `openapiimport.Contract` 端到端解析保真度：`AiJobStatus` 枚举保留、`AiJobList.items` 元素模型、OpenAPI 3.1 `anyOf` nullability、响应 `headers`、多 `Content-Type`、原生 `example` 等）
  - 如需补充端到端/阅读器真实界面检查，可结合 Playwright / `ui-geometry-guard.mjs` / `apps/admin-web` 与 `apps/site-renderer` 验证真实页面渲染、交互展开与零溢出。
- 关联文档：
  - `docs/adr/ADR-075-admin-api-try-it-proxy.md`（检查是否需要同步补充阅读器/解析保真或保持现状）

---

## 3. Step 4 必做要求

1. **自身 `api/openapi.yaml` 文档可读性润色（安全增量）**：
   - 仅补充缺失或过于简略的关键模型/枚举（如 `AiJobStatus`、`AiJobType` 等）与核心接口的 `description`（可利用已支持的轻量 Markdown 提升可读性），**不改变运行时协议语义**；
   - 若修改了 `api/openapi.yaml`，按仓库规范检查并同步 `pnpm codegen`（`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`）与契约校验。
2. **真实规范端到端保真测试**：
   - 在 `backend/internal/openapiimport/normalized_test.go`（或对应集成测试）中直接读取仓库真实 `api/openapi.yaml` 作为测试夹具，端到端断言 `ParseOpenAPI` / `NormalizeContract` 对枚举模型、数组 `items`、OpenAPI 3.1 `anyOf + null`、全量约束、响应头与原生示例的保真提取。
3. **全栈门禁与真实界面验证收口**：
   - 运行 `pnpm validate-contracts`、`go test ./...`（前置 `/Users/xiaogang/sdk/go1.25.5/bin`）、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm verify`（按脚本实际门禁执行，如实记录每一项命令与结果）；
   - 如条件允许，启动本地预览或利用已有测试产物对管理端 API 查看器与读者端 `ApiReference` 做真实页面渲染/交互检查，确认无控制台错误与布局溢出。
4. **收口交付**：
   - 做好完整代码自审，将 Step 4 改动提交到本地分支 `codex/api-ux-try-it`（**不要 push**）；
   - 将 `docs/plans/api-contract-fidelity-and-reader-ux-plan.md` 状态更新为 **Done（Step 1 ～ Step 4 全部完成）**，并在最终报告中汇总整个 4 步批次的提交历史、验证证据与后续合并建议。

---

## 4. 环境与 Git 注意事项

- **Go 工具链**：`.go-version` 为 `1.25.5`，运行 Go 与根级脚本（`pnpm validate-contracts`、`go test ./...`、`pnpm verify` 等）前，请前置 `/Users/xiaogang/sdk/go1.25.5/bin` 到 `PATH`（不要修改 `.go-version`）。
- **分支策略**：继续在 `codex/api-ux-try-it` 分支增量开发，**严禁 `git reset` 或覆盖已有 ADR-075 / Step 1 / Step 2 / Step 3 提交**；完成验证并自审后提交到本地分支（**不要 push**）。

---

## 5. 可直接复制使用的下一会话启动提示词

```text
请按 docs/plans/api-contract-fidelity-and-reader-ux-plan.md 与 docs/issues/handoffs/api-ux-step4-next-session.md 执行 Step 4（自身 OpenAPI 规范润色与全栈回归验证收口）。

要求：
1. 先阅读上述计划文档、交接文档以及当前 git status / log，保留 codex/api-ux-try-it 上已有的 ADR-075、Step 1、Step 2 与 Step 3 提交，绝不 reset 或覆盖。
2. 安全润色 api/openapi.yaml 中缺失或过简的关键枚举/模型（如 AiJobStatus、AiJobType 等）与说明性 description，不改变运行时语义或破坏契约兼容性；如触发 codegen 产物变化，同步更新并验证一致性。
3. 在 backend/internal/openapiimport/normalized_test.go 中补齐以仓库真实 api/openapi.yaml 为夹具的端到端解析保真测试，验证枚举模型、数组 items、OpenAPI 3.1 anyOf nullability、全量约束、响应 headers、多 Content-Type 与原生示例提取。
4. 前置 Go 1.25.5（/Users/xiaogang/sdk/go1.25.5/bin）到 PATH，跑通 pnpm validate-contracts、go test ./...、pnpm lint、pnpm test、pnpm build、pnpm verify 与相关 UI/几何守卫（如有环境限制如实记录）。
5. Step 4 验证通过后，完成代码自审并将改动提交到本地分支（不 push）；同步将 docs/plans/api-contract-fidelity-and-reader-ux-plan.md 更新为全部完成（Done），在最终回复中汇总全部 4 步改动与验证结果。
```
