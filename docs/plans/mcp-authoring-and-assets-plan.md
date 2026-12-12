# P3-E15 实施计划：管理侧 MCP 建模/素材能力扩展与本地传图桥接

- Date: 2026-12-12
- Epic: `P3-E15`（Phase 3 退出后扩展，不重开历史 `P3-EXIT`）
- ADR: [ADR-072](../adr/ADR-072-mcp-authoring-and-asset-ingestion.md)
- Spec: [mcp-authoring-and-assets-spec.md](../design/mcp-authoring-and-assets-spec.md)
- Status: **Done / `self_review_passed`（`P3-T070`～`P3-T074` 已全部完成并于 2026-12-12 批次收口，见 [P3-T074 证据](../issues/evidence/P3-T074.md) 与 [收口交接](../issues/handoffs/P3-E15-closeout-next-session.md)）**

---

## 1. 任务拆解与依赖拓扑

```mermaid
flowchart LR
    T070["P3-T070<br/>立项与 ADR-072 / Spec / Plan 冻结"]
    T071["P3-T071<br/>transfer/markdown 解析增强<br/>(&lt;img&gt; 白名单 + docfabric://asset)"]
    T072["P3-T072<br/>/mcp/v1 容器/素材工具<br/>+ instructions 树指引"]
    T073["P3-T073<br/>docfabric mcp 本地传图<br/>+ .avif 转码 + asset upload CLI"]
    T074["P3-T074<br/>两轮真实全栈 + MDE 轻量样本验收<br/>与根级门禁收口"]

    T070 --> T071 --> T072 --> T074
    T072 --> T073 --> T074
```

1. **[P3-T070](../issues/phase-3/P3-T070.md)**（Phase A — 立项冻结）：交付 `ADR-072`、[功能规格](../design/mcp-authoring-and-assets-spec.md)、本实施计划、登记 `P3-E15`（`P3-T070`～`P3-T074`）到 `registry.json` / Phase 3 README / `DEPENDENCIES.md`，并同步 `ADR README`、`ROADMAP.md` 与 `STATUS.md`。
2. **[P3-T071](../issues/phase-3/P3-T071.md)**（Phase B — Markdown 解析增强）：修改 `backend/internal/transfer/markdown/parse.go`，安全提取块级/行内 `<img src="..." alt="..."/>` 为图片引用（剥离无关 HTML 属性与脚本）、识别 `docfabric://asset/{assetId}`、兼容带空格及 URL 编码路径，并补齐 Go 单元测试（覆盖 `<img ...>`、`hero (1).png`、恶意标签拦截等）。
3. **[P3-T072](../issues/phase-3/P3-T072.md)**（Phase C 服务端 — `/mcp/v1` 扩展）：
   - 扩展 `backend/internal/mcp` 支持 `ServerConfig.Instructions` 并更新 `/mcp/v1` 树模型引导（明确“文档套文档 vs 目录套文档”及 `folder` 禁置 `document` 下）；
   - 在 `backend/internal/core/mcp_admin.go` 注册 3 只读（`list_organizations`、`list_assets`、`get_asset`）+ 5 受控写（`create_project`、`create_space`、`create_space_folder`、`import_asset_from_url`、`upload_asset`）工具；
   - 增强 `create_document_draft`（`position` + `assetRefs`）与 `update_document_draft`（`assetRefs`），校验跨项目 `assetId` 掩码隔离；
   - 同步 `read_only` 守卫、审计 `mcp.<tool>`、红线禁词测试与 Core 集成测试。
4. **[P3-T073](../issues/phase-3/P3-T073.md)**（Phase C 客户端 — `docfabric` CLI 与 MCP 桥接）：
   - 在 `backend/cmd/docfabric` 保持纯 Go 标准库零新依赖：为 `docfabric mcp` 注入并本地拦截 `upload_local_asset`（仅非只读管理端会话注入；本地读盘、`sha256` 调 `list_assets` 查重复用、`.avif` 调宿主机转换器转 PNG、REST `/api/v1/projects/{projectId}/assets` 上传）；
   - 新增通用单文件命令 `docfabric asset upload`；
   - 补齐 `cmd/docfabric` 单元测试与 mock/协议测试。
5. **[P3-T074](../issues/phase-3/P3-T074.md)**（Phase D — 联合验收与收口）：
   - 在两轮独立隔离全栈环境下执行验证，并以 `/Users/xiaogang/github/MDE` 中的 4 本轻量典型书目（`kamil`、`pattern-hatching`、`auto-test`、`rest/api-design-patterns`）+ 1 张 `6.8 MB` 大图（`code/imgs/fig-ch30-0.png`）经 `docfabric mcp` 完成端到端入库草稿、图片与预览渲染验证；
   - 运行全仓根级门禁（`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`、`worker:smoke`、`lint`、`test`、`build`）全部退出码 `0` 后完成批次收口。

---

## 2. 边界与验证要求

- **零 OpenAPI / 迁移变更**：`api/openapi.yaml` 保持 `0.98.0`（290 操作），`backend/migrations/` 保持 `0001`～`0005`（146 表）。
- **Go 工具链前置**：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`。
- **禁止目录特化代码**：产品代码与 CLI 中严禁硬编码 `/Users/xiaogang/github/MDE` 或特定书目扫描规则；样本目录仅出现在 `P3-T074` 验收脚本/记录中。
- **不自动合并或 push**：所有开发与提交仅在本地 `codex/mcp-authoring-and-assets` 分支进行，未经用户明确授权不 push 或合并 `main`。
