# P2-T178 下一会话交接提示词

- 目标任务：[`P2-T178`](../phase-2/P2-T178.md)（`Ready`，KDoc V1 Schema 扩展（`section` 与 `documentInclude`）及三端契约闭环）
- 所属 Epic：[`P2-E37`](../phase-2/README.md#p2-e37)
- 当前分支与基线：`jacktea/kdoc-enhance@d779da98`（已完成 8 轮 `/grill-me`、`ADR-083` / Spec / Plan 冻结与 `P2-E37` 6 票拆解，尚未开始编码；未 push / 未合并 `main`）

## 进度摘要

- 已完成设计对齐与立项登记：
  - [`ADR-083`](../../adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md)（`Accepted`）
  - [功能规格](../../design/kdoc-block-permissions-and-composition-spec.md)（`Accepted`）
  - [实施计划](../../plans/kdoc-block-permissions-and-composition-plan.md)（`Accepted`，`P2-E37`：`P2-T178`～`P2-T183`）
  - [registry.json](../registry.json)、[Phase 2 目录](../phase-2/README.md#p2-e37)、[DEPENDENCIES.md](../DEPENDENCIES.md) 与 [STATUS.md](../../../STATUS.md) 已同步。
- 尚未开工：`P2-T178`（`Ready`，依赖已 `Done` 的 [`P2-T168`](../phase-2/P2-T168.md)）、`P2-T179`～`P2-T183`（`Planned`）。

## 关键代码与契约锚点

- Schema 与共享 fixture：
  - `packages/kdoc-schema/schema.json`（全对象 `additionalProperties: false`；`section` 严禁列入 `$defs/block`，根 `document.content.items` 扩展为 `oneOf: [$defs/section, $defs/block]`；`documentInclude` 列入 `$defs/block`）
  - `packages/kdoc-schema/README.md` 与 `packages/kdoc-schema/fixtures/cases.json` + `cases/*.json`
  - 正交约束基线：[`ADR-055`](../../adr/ADR-055-author-centric-document-links-and-excerpts.md)（`documentRef` 语义层继续强制 `blockId` 非空；`snippetRef` 继续强制正整数 `revision`）
- 生成与校验链路：
  - `scripts/kdoc-tiptap-codegen.mjs` → `packages/kdoc-tiptap/src/generated/{nodes.ts,validator.js}`
  - `packages/kdoc-tiptap/src/{index.ts,nesting.mjs}`（`section` **不加入** `STRUCTURAL_CONTAINERS`）
  - `scripts/kdoc-validator.mjs` 与 `scripts/kdoc-validator.test.mjs`
  - `scripts/api-codegen.mjs` → `tools/codegen/manifest.json`、`pkg/kdoc/schema.gen.go` 及关联生成物
- Go 独立子模块：`pkg/kdoc/{kdoc.go,nesting.go,extract.go,patch.go}`（`section` 不占 `MAX_STRUCTURAL_NESTING_DEPTH = 3`；`ExtractIndex` / `ApplyBlockOps` 识别 `section` 容器与 `documentInclude` 叶子）

## 非目标边界

- 本任务**不**实现块级权限解析或 TS / Go 防篡改校验器（归 [`P2-T179`](../phase-2/P2-T179.md)）。
- **不**修改 `@docfabric/kdoc-editor` 事务拦截、NodeView、外壳 UI 或 CSS（归 [`P2-T180`](../phase-2/P2-T180.md) / [`P2-T181`](../phase-2/P2-T181.md)）。
- **不**修改 `kdoc-renderer`、`kdoc-markdown`、`kdoc-diff` 或实现 Track 2 `compose` / `decompose`（归 [`P2-T182`](../phase-2/P2-T182.md)）。
- **不**修改 `api/openapi.yaml`、`backend/migrations/` 或历史 Gate；未经用户授权不得执行 `git push`、合并 `main`、打 tag 或发布。

## 可直接复制的下一会话启动提示词

```text
请在 DocFabric 仓库分支 jacktea/kdoc-enhance 上认领并实施 P2-T178（P2-E37 首票：KDoc V1 Schema 扩展 section 与 documentInclude 及三端契约闭环）。

先按 AGENTS.md 分层阅读：
1. AGENTS.md、docs/README.md
2. docs/issues/registry.json 中 P2-T178 条目与 docs/issues/phase-2/P2-T178.md
3. docs/adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md、docs/design/kdoc-block-permissions-and-composition-spec.md（§2）与 docs/plans/kdoc-block-permissions-and-composition-plan.md（S1）

硬性边界：
- 保留工作区已有修改（勿 reset）；不修改 api/openapi.yaml、backend/migrations/ 或历史 Gate；
- 保持 ADR-055 正交约束（不放宽 documentRef.blockId 必填与 snippetRef.revision 必填）；
- section 零 attrs、仅允许在 document.content 顶层与 block 混排，严禁列入 $defs/block，且不加入 STRUCTURAL_CONTAINERS（不占用 3 层结构容器嵌套预算）；
- documentInclude 列入 $defs/block，支持 documentId（必填）、blockId?、revision?（正整数）、headingOffset?（0..5 整数）；
- 补齐共享正反例 fixture 矩阵，同步 kdoc-tiptap-codegen、kdoc-validator、api-codegen 与 pkg/kdoc/{kdoc.go,nesting.go,extract.go,patch.go}；
- 实测 pnpm codegen:check、pnpm validate-contracts、pnpm --dir packages/kdoc-tiptap test/build、node --test scripts/kdoc-validator.test.mjs、cd pkg && GOTOOLCHAIN=local go test ./kdoc/... 与 pnpm lint 全部 exit 0；
- 完成后写入 docs/issues/evidence/P2-T178.md，复核标 Done（注明自审），同步 registry.json / P2-T178.md / phase-2/README.md / STATUS.md，并生成 P2-T179-next-session.md 交接提示词；未经授权不执行 git push / 合并 / tag / 发布。
```
