# 可复用 KDoc / Transfer Go 子模块与前端编辑器/Diff SDK 实施计划（`P2-E35`）

- Status: **Completed（2026-12-21 `P2-T164`～`P2-T168` 全部 `Done / self_review_passed`（自审）；待用户授权 push/合并/发布）**
- Date: 2026-12-21
- Branch: `codex/kdoc-sdk-extraction`（基于 `main@586f528c` / `v1.0.12`）
- ADR: [ADR-081](../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)
- Spec: [reusable-kdoc-transfer-and-editor-sdk-spec.md](../design/reusable-kdoc-transfer-and-editor-sdk-spec.md)
- Epic: [P2-E35](../issues/phase-2/README.md#p2-e35)

---

## 1. 任务拆解与依赖拓扑

```mermaid
flowchart LR
    T164["P2-T164 (PR 0)<br/>升级 Go 1.27.5"]
    T165["P2-T165 (PR 1)<br/>Schema 拆分 + 去 coreapi"]
    T166["P2-T166 (PR 2)<br/>pkg/go.mod + pkg/kdoc"]
    T167["P2-T167 (PR 3)<br/>pkg/transfer + kdoc:// + Typst"]
    T168["P2-T168 (PR 4)<br/>前端 SDK + 编辑器/Diff 合并"]

    T164 --> T165
    T165 --> T166
    T166 --> T167
    T164 --> T168
```

| Issue ID | PR | 标题 | 核心模块边界 | 依赖 | 当前状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`P2-T164`](../issues/phase-2/P2-T164.md) | PR 0 | 工具链升级至 Go `1.27.5`（`go 1.27.0`）与 Docker 构建基线同步 | `.go-version`、`go.work`、`backend/go.mod`、`tools/codegen/go.mod`、`tools/codegen/manifest.json`、`deploy/docker/backend.Dockerfile`、`scripts/toolchain.test.mjs`、活跃文档与 E2E 脚本 | `P2-T163`、`P8-T040` | `Done / self_review_passed` |
| [`P2-T165`](../issues/phase-2/P2-T165.md) | PR 1 | `schema.gen.go` 职责拆分与 `backend/internal/transfer` 剥离 `coreapi` / `oapi-codegen/nullable` 反向依赖 | `scripts/api-codegen.mjs`、`backend/internal/{kdoc,publicationcontract,transfer}`、`backend/internal/{core,worker}` 映射层 | `P2-T164` | `Done / self_review_passed` |
| [`P2-T166`](../issues/phase-2/P2-T166.md) | PR 2 | 独立 Go 子模块 `pkg/go.mod` 与全仓工程链条适配、`pkg/kdoc` 迁移及 `ExtractIndex` / `ApplyBlockOps` 引擎 | `pkg/go.mod`、`pkg/kdoc/`、`go.work`、`deploy/docker/backend.Dockerfile`、`scripts/{toolchain,api-codegen,package-contract}.mjs`、`.github/workflows/ci.yml`、`backend/internal/search/text.go` | `P2-T165` | `Done / self_review_passed` |
| [`P2-T167`](../issues/phase-2/P2-T167.md) | PR 3 | `pkg/transfer` 迁移（保留 `ExportBundle`/`MermaidResolver`/`epub`/`nativepkg`）、`kdoc://` Markdown 双向映射与跨平台 Typst 加固 | `pkg/transfer/`、`backend/internal/transfer/source/`、`backend/internal/{core,worker}` Adapter | `P2-T166` | `Done / self_review_passed` |
| [`P2-T168`](../issues/phase-2/P2-T168.md) | PR 4 | 前端编辑器/Diff SDK 独立打包、图片协议白名单、`KdocEditorHandle` 桌面增强与 `@docfabric/kdoc-diff` 块级可视化合并 | `packages/kdoc-{editor,tiptap,renderer,markdown,diff}`、`scripts/pack-editor-sdk.mjs`、`scripts/editor-sdk/` | `P2-T164` | `Done / self_review_passed` |

> 说明：`P2-T168`（前端线）与 `P2-T165`→`P2-T166`→`P2-T167`（Go 线）在 `P2-T164` 完成后互不阻塞，可并行推进。

---

## 2. 执行与验证纪律

1. **禁止跨 Issue 混改**：每次仅执行明确授权的单个 Issue；本批次 `P2-T164`～`P2-T168` 均已获授权并完成。执行偏差：`d9372c91` 将 `P2-T164` 与 `P2-T165` 合并为同一本地提交（未拆分、未改写既有历史），已在各 Issue 证据中如实登记。
2. **工具链前置**：`GOTOOLCHAIN=local`；升级后 `go env GOVERSION` 必须为 `go1.27.5`。
3. **Codegen 与 Prettier 守卫**：
   - 改动 `tools/codegen/go.mod` 后必须执行 `pnpm codegen` 刷新 `tools/codegen/manifest.json`，并核对除 manifest 外所有 `.gen.go`/`.gen.ts` 零漂移；
   - `docs/development/toolchain.md` 与 `scripts/**/*.mjs` 均受 `scripts/toolchain.mjs` Prettier 白名单管控，修改后须格式化。
4. **不可破坏基线**：不改动 `backend/migrations/0001..0019`、`api/openapi.yaml` 或历史 Gate（`P0-EXIT`～`P8-EXIT`）；未经用户授权不执行 `git push`、合并 `main`、打 tag 或发布。
5. **诚实记录验证**：Docker 构建烟测等受环境影响的检查项，若不可用则明确记为“未验证”，绝不伪造通过。
