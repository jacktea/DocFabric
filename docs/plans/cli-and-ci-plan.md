# P3-E13 实施计划：DocFabric Go CLI 与 CI/CD 集成

- Date: 2026-12-11
- Epic: `P3-E13`（Phase 3 退出后扩展，不重开历史 `P3-EXIT`）
- ADR: [ADR-070](../adr/ADR-070-go-cli-and-ci-integration.md)
- Spec: [cli-and-ci-spec.md](../design/cli-and-ci-spec.md)
- Status: **Implemented — Done**（2026-12-11；`P3-T056`～`P3-T062` 全部交付，两轮真实隔离全栈验收各 `30` checks / `0` fail，根级门禁 `10/10` 退出码 `0`，证据 [P3-T062](../issues/evidence/P3-T062.md)）
- Baseline: `codex/v1.1-batch-c@97b22198`（`main` 已包含 `P3-E12`）

---

## 1. 任务拆解与并行拓扑

```mermaid
flowchart LR
    T056["P3-T056<br/>ADR/Spec/Plan 冻结<br/>与 registry 登记"]
    T057["P3-T057<br/>CLI 基座 + api push"]
    T058["P3-T058<br/>doc sync"]
    T059["P3-T059<br/>site build"]
    T060["P3-T060<br/>mcp stdio 桥接"]
    T061["P3-T061<br/>GitHub/Gitea CI 模板"]
    T062["P3-T062<br/>两轮真实全栈验收<br/>与批次收口"]

    T056 --> T057
    T057 --> T058
    T057 --> T059
    T057 --> T060
    T058 --> T061
    T059 --> T061
    T060 --> T061
    T058 --> T062
    T059 --> T062
    T060 --> T062
    T061 --> T062
```

1. **[P3-T056](../issues/phase-3/P3-T056.md)**（`Done` / `self_review_passed`）：冻结 ADR-070、CLI/CI 功能规格与实施计划，登记 `P3-E13`、`P3-T056`～`P3-T062` 到 `registry.json` 与 Phase 3 README；不写产品代码。
2. **[P3-T057](../issues/phase-3/P3-T057.md)**（`Done` / `self_review_passed`）：在 `backend/cmd/docfabric` 建立仅标准库的 CLI 基座（flag 解析、配置、Token、Base URL 归一化、HTTP 客户端、problem+json、稳定退出码、JSON 输出），实现 `api push`（身份解析/可选创建、preflight、revision import、幂等键）。
3. **[P3-T058](../issues/phase-3/P3-T058.md)**（`Done` / `self_review_passed`）：实现 `doc sync`：Markdown 单文件、ZIP 与目录确定性打包、preview/commit 两阶段、multipart 字段、归档 `TransferJob` 轮询、`--dry-run` 与失败退出码；验证零 Revision/零提审/零发布。
4. **[P3-T059](../issues/phase-3/P3-T059.md)**（`Done` / `self_review_passed`）：实现 `site build`：Publication 解析（含 `latest` 按 `snapshotNo`）、`createPublicationBuild`、`getPublicationBuild` 轮询、`--no-wait`、超时/失败语义；验证零激活调用与 Active Publication 不变。
5. **[P3-T060](../issues/phase-3/P3-T060.md)**（`Done` / `self_review_passed`）：实现 `docfabric mcp --endpoint`：NDJSON stdin/stdout、HTTP POST、JSON/SSE 响应、通知无输出、`Mcp-Session-Id` 回传、Bearer 与自定义头、HTTP 错误→JSON-RPC `-32000`、stdout 纯净。
6. **[P3-T061](../issues/phase-3/P3-T061.md)**（`Done` / `self_review_passed`）：交付 GitHub Actions 与 Gitea 的 CLI CI 与手动发布模板、使用文档；模板通过 YAML 解析与本地命令验证，且不含批准/激活/回滚/删除步骤。
7. **[P3-T062](../issues/phase-3/P3-T062.md)**（`Done` / `self_review_passed`）：两轮真实隔离全栈验收（PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker/site-renderer + 构建后的 CLI），覆盖 Spec §8 S1～S9；运行全部根级门禁（Spec §8 S10）；编写证据、批次交接与 registry 收口。

---

## 2. 交付物

- `backend/cmd/docfabric/`：CLI 源码与单元测试（仅标准库）；
- `docs/adr/ADR-070-go-cli-and-ci-integration.md`、`docs/design/cli-and-ci-spec.md`、本计划；
- `.github/workflows/cli-ci.yml`、`.github/workflows/docfabric-publish.yml`；
- `.gitea/workflows/cli-ci.yml`、`.gitea/workflows/docfabric-publish.yml`；
- `docs/development/cli-and-ci.md`：安装、配置、命令示例与 MCP 客户端配置；
- `docs/issues/evidence/P3-T056.md`～`P3-T062.md`、`P3-T062-acceptance.mjs`、`P3-T062-report.json`；
- `docs/issues/handoffs/P3-T056-next-session.md`～`P3-T061-next-session.md`、`P3-E13-closeout-next-session.md`。

---

## 3. 边界与风险

- **零契约变更**：不修改 `api/openapi.yaml`、迁移、Core、`apps/*`、`packages/*`；CLI 只消费 `0.97.0`。
- **零新 Go 依赖**：只用标准库；`backend/go.mod` 不变。
- **零发布权限**：CLI 不调用批准/激活/回滚/删除/权限/令牌接口。
- **Token 安全**：只从 env/文件读取，日志与 `--json` 输出过滤敏感头。
- **跨平台**：路径处理使用 `filepath`；Windows 下 token 文件权限检查降级为不告警。
- **轮询稳定性**：GET 允许瞬时失败重试，写请求不自动重试；所有异步命令都有总超时。
- **验收规模**：两轮隔离环境各自创建/清理 PostgreSQL、RustFS、Meilisearch、Core、Worker、site-renderer；不复用上一轮数据与端口。

---

## 4. 验证命令（cwd `/Users/xiaogang/github/jacktea/DocFabric`）

前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`

```bash
# CLI 局部
cd backend
gofmt -l ./cmd/docfabric
go vet ./cmd/docfabric/...
go test ./cmd/docfabric/...
go build -trimpath -o /tmp/docfabric ./cmd/docfabric

# 全仓根级
pnpm toolchain:check
pnpm validate-contracts
pnpm codegen:check
pnpm db:smoke
pnpm db:constraints
pnpm core:integration
pnpm worker:smoke
pnpm lint
pnpm test
pnpm build

# 两轮验收
node docs/issues/evidence/P3-T062-acceptance.mjs --run round-1
node docs/issues/evidence/P3-T062-acceptance.mjs --run round-2
```

---

## 5. 收口标准

- `P3-T056`～`P3-T062` 全部 `Done` / `self_review_passed`（注明自审）；
- 两轮验收 `0` fail / `0` unverified，机读报告 `passed=true`；
- 根级 10 条命令全部退出码 `0`，`core:integration` `272/272` 零豁免；
- 证据、交接、`registry.json`、Phase 3 README、`STATUS.md` 快照与 ROADMAP 状态行同步；
- 仅在 `codex/v1.1-batch-c` 本地提交，不 push、不自动合并远端 `main`。
