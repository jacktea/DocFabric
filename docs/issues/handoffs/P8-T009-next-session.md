# Next Session Handoff — `P8-T009`（Wave 0 安全红线止血）与 Wave 0 并行启动包

- 交接生成时间：2026-12-12
- 当前分支：`codex/perf-bugfix`（基线 `fef139c7`；工作区保留 18 个未提交文件与 2 个未跟踪文件，留待 `P8-T010` / `P8-T012` 吸收，严禁提前 reset 或清理）
- 当前进度：已完成全仓只读审查并正式立项 `P8-E04`～`P8-E09`（`P8-T009`～`P8-T026`）；Wave 0 四项（`P8-T009`～`P8-T012`）均为 **`Ready` / `execution`**，Wave 1～5（`P8-T013`～`P8-T026`）为 **`Planned` / `outline`**。

## 1. 当前进度摘要

- 总整改计划已冻结于 [system-audit-remediation-plan.md](../../plans/system-audit-remediation-plan.md)。
- 阶段目录 [phase-8/README.md](../phase-8/README.md)、注册表 [registry.json](../registry.json)（84 epics / 331 issues / 9 gates；313 Done / 4 Ready / 14 Planned）、依赖索引 [DEPENDENCIES.md](../DEPENDENCIES.md) 与 [STATUS.md](../../../STATUS.md) 已同步。
- 尚未修改任何产品代码、OpenAPI（保持当前 `0.98.0`）或数据库迁移文件。

## 2. 本任务目标与关键锚点（优先入口 `P8-T009`）

封堵全系统审计发现的 5 项 P0/P1 安全与红线漏洞（零 OpenAPI/迁移变更）：
1. **受限站点 401 泄露 `organizationId` 与 OIDC 跨组织探测**：
   - `apps/site-renderer/src/lib/authGateway.ts:222-227,472-477,558-570,598-629`
   - `apps/site-renderer/src/lib/private.ts:224-233`
   - 改为不透明固定路径 `/_auth/oidc/authorize`，内部从站点上下文注入 `context.organizationId`，并拒绝跨组织提交。
2. **`sameOriginGateway` / `authGateway` 无流式上限与 XFF 伪造透传**：
   - `apps/site-renderer/src/lib/sameOriginGateway.ts:172,264,302-305`
   - `apps/site-renderer/src/lib/authGateway.ts:154-161`
   - 复用 `apps/site-renderer/src/lib/readerMcp.ts:406-423` 流式限长模式，收敛可信代理头。
3. **Mermaid SVG 弱正则净化导致 XSS / 任意 HTML 注入**：
   - `packages/kdoc-renderer/src/mermaid.ts:245-262,364-370,624`
   - `packages/kdoc-editor/src/core/mermaidNodeView.ts:378,393`
   - 替换为严格白名单 SVG 净化（剔除 `on*=`、`javascript:`/`vbscript:`/`data:text/html`、`<foreignObject>`、`<animate>`/`<set>`、`<iframe>`/`<object>`、外部 `<use>`），浏览器扩展路径同走净化；ID 替换改单次正则回调。
4. **公开站 RAG 限流可 100% 绕过与内存桶 DoS**：
   - `backend/internal/core/ai_rag.go:670-683,1088-1109`
   - `backend/internal/ai/ratelimit.go:10,24-110`
   - 限流键移除用户可控 `anonymousSessionId` 并基于受信任来源 IP 限流；`SlidingWindowLimiter` 增加硬容量与 LRU 淘汰。
5. **`docfabric` 本地 `.avif`/`.gif` 转码参数注入风险**：
   - `backend/cmd/docfabric/asset_upload.go:116-141,210-227`
   - 绝对路径规范化并以 `--` 分隔，拒绝 `-` 前缀及危险协议。

### 同 Wave 并行就绪任务（可按需独立调度）
- [P8-T010](../phase-8/P8-T010.md)：`organizations` 锁降 `FOR SHARE`、连接池/HTTP Server 加固、`transfer_jobs` 丢数据修复、`transfer/source` 导出与跨 Locale 修复、`manifest` 投影与中文摘要 `[]rune` + **吸收工作区 4 个 `backend/` 未提交文件**。
- [P8-T011](../phase-8/P8-T011.md)：Worker 双连接自死锁、Webhook `Claim` 锁泄露、AI Watchdog 误杀、Meili `EnsureIndex` 缓存、Chunk 重试 `SKIP LOCKED`、`webhook_expiry` 幂等键、先 DB 后 S3 清理。
- [P8-T012](../phase-8/P8-T012.md)：`site-renderer` 无界缓存 OOM、`publication_public` 事务外资源与 304 + **纠偏吸收工作区 16 个 `admin-web` 未提交/未跟踪文件**。

## 3. 非目标与边界

- **严格遵守任务边界**：单次认领并完成授权指定的 Issue（如 `P8-T009`），不要擅自遍历后续 `Planned` 任务（`P8-T013`～`P8-T026`），未经明确调度不得变更 OpenAPI 或数据库迁移。
- **保护工作区现有改动**：在认领 `P8-T010` / `P8-T012` 之前，不得执行 `git checkout --` / `git reset` / `git clean` 清理 `codex/perf-bugfix` 当前 18 个修改文件 + 2 个未跟踪文件。
- **Go 工具链前置**：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`；完成实现与验证后先标 `Review`，复核后标 `Done`，严禁自动 push 或合并 `main`。

## 4. 下一会话启动提示词（可直接复制）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，读取 docs/issues/registry.json、docs/plans/system-audit-remediation-plan.md、docs/issues/phase-8/P8-T009.md 与 docs/issues/handoffs/P8-T009-next-session.md。

请先确认当前工作区（codex/perf-bugfix）既有 18 个未提交改动及 2 个未跟踪文件完整保留不动（它们归 P8-T010 / P8-T012 处理，不要 reset 或清理）。

认领并执行 P8-T009（Wave 0 安全红线止血）：
1. 修复 apps/site-renderer/src/lib/authGateway.ts 与 private.ts 中受限站 401 页面泄露 organizationId 及 OIDC/密码/组织选择跨组织探测问题；
2. 为 apps/site-renderer/src/lib/sameOriginGateway.ts 与 authGateway.ts 请求体读取补齐流式体积上限并收敛伪造 x-forwarded-for；
3. 重构 packages/kdoc-renderer/src/mermaid.ts 与 packages/kdoc-editor/src/core/mermaidNodeView.ts，接入严格 SVG 白名单净化（拦截 on*=/javascript:/<foreignObject>/<animate>/外部 <use>）与 O(N) ID 替换；
4. 修复 backend/internal/core/ai_rag.go 与 backend/internal/ai/ratelimit.go 的限流绕过（剔除可控 anonymousSessionId、可信 IP）与硬容量 LRU 防 O(N) 扫描 DoS；
5. 加固 backend/cmd/docfabric/asset_upload.go 本地转码路径规范化与 `--` 防参数/协议注入。

为上述每项补充针对性回归测试，运行 Go 单测（PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local）、pnpm test、pnpm lint 与 pnpm core:integration 验证全部通过。完成后先 Review 再按规范更新 P8-T009 Execution Record、evidence/P8-T009.md、registry.json 与下一候选交接文件，仅在本地暂存/提交本任务改动（或按当前工作区纪律不破坏他人未提交修改），严禁 push 或合并 main，也不要擅自开始 Wave 1 Planned 任务。
```
