# 交接 — P8-T027 独立评审遗留项处置与修复后独立复审

- 交接生成时间：2026-12-13
- 交接来源：2026-12-13 独立评审修复（[证据](../evidence/P8-independent-review-fixes.md)）；关联 [P8-T026](../phase-8/P8-T026.md)（Wave 5 / P8-E09，Done / `self_review_passed`）
- 下一动作：**待用户明确调度后开工 [P8-T027](../phase-8/P8-T027.md)**（`Planned`）；在此之前不自动开始
- 当前工作树：`/Users/xiaogang/github/jacktea/DocFabric`，分支 `codex/perf-bugfix`（代码提交至 `bd4729b4`，文档随本文件所在提交）；本地提交，未 push、未合并 `main`

## 1. 当前进度摘要

- Wave 0～5 的 18 个 Issue（`P8-T009`～`P8-T026`）均 Done / `self_review_passed`，只在本地分支。
- 2026-12-13 独立评审（针对 `b157c802`）判定的合并阻断项已全部修复并提交：
  - `4b7e5323` ACL 写入事务统一取组织行排他锁 + 14 场景并发矩阵（修复前 `191` 个 `500` → 修复后 `0`）；
  - `06af8e2a` 三个 AI 弹窗真实会话白屏、根错误边界、`http.ts` 在途读竞态、`DataTable` memo 两处；
  - `da4ba22b` renderer 转发 IP 仅澄清信任前提（无行为变更）；
  - `efd142a0` `kdoc-diff` 嵌套页签 / 片段展开状态参与行级 memo 比较；
  - `bd4729b4` AI 翻译看护绑定 attempt、断点绑定源指纹。
- 验证：最终代码根门禁 `10/10` 退出码 `0`；真实浏览器修复前后对照通过（修复前三个弹窗均 `#root` 清空，修复后全部正常打开）。
- 状态：**自审**，无独立第二审查；`codex/perf-bugfix` 仍只在本地，是否合并由用户决定。V1 发布就绪复判仍为 `not_ready`（仅余 P8-EXIT r2 两项残余）。

## 2. 代码、契约与证据锚点

- 修复证据：[P8-independent-review-fixes.md](../evidence/P8-independent-review-fixes.md)
- 遗留项 Issue：[P8-T027](../phase-8/P8-T027.md)（7 项范围与验收标准，复选框全部未勾选）
- 批次收口交接（P8-EXIT r2 两项残余）：[P8-E04-E09-closeout-next-session.md](P8-E04-E09-closeout-next-session.md)
- ACL 并发矩阵：[`backend/internal/server/acl_mutations_integration_test.go`](../../../backend/internal/server/acl_mutations_integration_test.go)（同步起跑 + 重取前置条件的 `run` 骨架可复用于新的并发场景）
- 锁规则落点：`backend/internal/core/projects.go` 的 `projectSession.markAclMutation` 与 `lockOrganization`
- 迁移：[`0007_perf_indexes_and_projections.sql`](../../../backend/migrations/0007_perf_indexes_and_projections.sql)（两段全表回填 + 21 个非并发 `CREATE INDEX`）
- 验收脚本与报告：[P8-T026-acceptance.mjs](../evidence/P8-T026-acceptance.mjs)（`lockSamples` 为 500ms 瞬时采样）、[P8-T026-report.json](../evidence/P8-T026-report.json)（两轮 `lockSamples = 2`）
- 翻译断点：`backend/internal/worker/ai_jobs.go` 的 `translateCheckpoint.SourceFingerprint`
- 状态快照：[STATUS.md](../../../STATUS.md)；注册表：[registry.json](../registry.json)

## 3. 已知限制与注意事项

- 修复为自审；P8-T027 第 7 项即修复后的独立复审。
- 主工作区 `backend/internal/console/dist`（git 忽略）仍是 2026-12-12 的旧构建；发布前须执行 `pnpm console:embed`——`build` 门禁只做 `go build ./...`，不校验内嵌控制台新旧。
- 不要在把 `node_modules` 做成符号链接的副本树里执行 `pnpm`：pnpm 会改写被链接的真实依赖目录（本轮因此改写过 490 条链接，已逐条修复，见证据 §4）。
- 开发栈（`docfabric-dev-*` 容器与 `:5173` / `:8080` 进程）属用户所有；验证一律使用一次性隔离环境。
- 新增写「权限派生表」的事务必须调用 `markAclMutation`，并同步补入 `TestConcurrentAclMutationsIntegration`。

## 4. 非目标与边界

- 不 push、合并 `main`、打 tag、发布镜像或部署；等待用户明确授权。
- 不重开已 Done Issue 的验收结论；不修改冻结产品语义。涉及迁移运行器（事务外 `CREATE INDEX CONCURRENTLY`）或契约（`includeBody` 默认值）的改动先记录依据再实施；已应用迁移的校验和不可改。
- 不自动开始 `P9-E01`（Yjs 实时协同，`Deferred`）；P8-EXIT r2 残余沿批次收口交接处理，需用户授权。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 的 codex/perf-bugfix 分支上执行 P8-T027「独立评审遗留项处置：升级迁移锁窗口、锁序与契约澄清、验收加固与修复后独立复审」。不要自动 push / 合并 / 打 tag / 部署，也不要自动开始 P9-E01 或 P8-EXIT r2 残余。

先读：AGENTS.md → STATUS.md → docs/issues/registry.json 中 P8-T027 条目 → docs/issues/phase-8/P8-T027.md → docs/issues/evidence/P8-independent-review-fixes.md → docs/issues/handoffs/P8-T027-next-session.md（本文件）。

当前事实：
- Wave 0～5 的 P8-T009～P8-T026 全部 Done / self_review_passed。2026-12-13 独立评审的合并阻断项（1 个 P0 + 3 个 P1）与同类 P2 已修复并本地提交（4b7e5323 / 06af8e2a / da4ba22b / efd142a0 / bd4729b4），根门禁 10/10 exit 0，真实浏览器修复前后对照通过。分支只在本地，是否合并由用户决定。
- ACL 写入规则：凡写权限派生表或直接 UPDATE organizations 的事务，必须经 projectSession.markAclMutation 从第一把组织行锁起取 FOR UPDATE；只读路径保持 FOR SHARE。新增此类写入时同步补入 TestConcurrentAclMutationsIntegration。
- P8-T027 的 7 项范围与验收标准见 Issue，复选框全部未勾选。

请按 P8-T027 的 Scope 逐项推进：
1) 迁移 0007：先在接近生产规模的一次性库上实测耗时与锁影响，再决定分批回填、CREATE INDEX CONCURRENTLY 或书面停机窗口；不得改动已应用迁移的校验和。
2) 复核两处锁序窗口是否成立；成立则统一锁序并补并发测试。
3) 把 P8-T026 验收的锁等待断言改为不依赖 2 次瞬时采样，并把 ACL 写入纳入混合负载。
4) 把 renderer 转发 IP 的信任前提写入部署文档。
5) 在契约中显式声明 includeBody 默认值，并核对文档修订与 FAQ 修订两处口径一致。
6) 构造 P8-T023「双实例接管后旧实例提交被 Fencing 拒绝」的竞态测试；成立才勾选对应验收项。
7) 对独立评审修复做一次独立复审并记录结论；如实写明是否发现新问题。
8) 补齐或降级 T026 中未断言的出口指标（Analytics 增量/历史表上限、RAG 限流绕过、Fencing 提交竞态、DataTable 0 重渲染、demo 模式、50MB 构建），并在计划与证据中写明口径；
9) 逐项核对 T013/T017/T021/T024 与 T019/T023 未勾选的验收复选框，已验证的勾选并注明证据，未验证的注明原因。

硬性要求：任务完成后本地提交本次任务代码与文档（按任务范围 git add，不用 git add -A / -u，不 push），同步 P8-T027 的 Execution Record、registry.json 与 STATUS.md 快照；并生成下一任务的 docs/issues/handoffs/<NEXT-ID>-next-session.md（含可直接复制的启动提示词），该提示词同样必须写入本条「本地提交、不 push、再生成下一份 handoff」的要求。下一任务保持 Planned / Ready，不自动开始。
验证只用一次性隔离环境，不触碰 docfabric-dev-* 容器与 :5173 / :8080 进程。
```
