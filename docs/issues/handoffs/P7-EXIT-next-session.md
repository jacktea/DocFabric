# 下一会话提示词 — P7-EXIT 身份/授权/访问阶段门禁

在 `/Users/xiaogang/github/jacktea/DocFabric`，仅处理 **P7-EXIT — Phase 7 Internal Knowledge & Access 阶段门禁**。本提示词只用于准备；不得据本文件自动判定 Gate。当前注册表中 P7-T006 为 `Done / self_review_passed`（自审，非独立审查），P7-EXIT 为 `Planned / not_started`。是否进入 Phase 8 由 P7-EXIT 三项退出标准单独判定，不由 P7-T006 自动放行。

## 必须读取

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md` Phase 7、`docs/issues/README.md`、`registry.json`、`DEPENDENCIES.md`、`docs/issues/GATES.md#p7-exit`。
- `docs/issues/phase-7/P7-T001.md`～`P7-T006.md` 及各自执行记录；`docs/issues/evidence/P7-T001.md`～`P7-T006.md`、`P7-T006-commands.json` 与 `logs/P7-T00*/`。
- ADR-039、ADR-040、ADR-041、ADR-042、ADR-009、ADR-010、ADR-025、ADR-028、ADR-030、ADR-035。
- 冻结设计决定、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型 `0b523ac9…`、`e9d2f35c…`、`b66cb4a5…`、`90647191…`、`6e31a1ec…`。
- 当前实际契约：`api/openapi.yaml`（0.45.0 / 141 操作 / 76 路径）、`api/PROTOCOL.md`、`api/fixtures/cases.json`（420）、`api/fixtures/protocol.json`（1015）、迁移 `0035_teams_and_inheritance.sql` / `0036_oidc_identity.sql`、Publication V1、admin/reader 搜索投影合同。

## 当前基线与范围

- 分支 `codex/phase-7-internal-knowledge-access`，基线 `3987d9b`；工作树含 P7-T006 验收资产与 2026-11-09 状态文档同步改动，须保留，不得 reset/覆盖。
- P7-T001～P7-T006 均为 **Done / self_review_passed（自审，非独立审查）**；Phase 7 交付为本地提交/工作树，未 push/merge/deploy。
- P7-EXIT 只做 Gate 判定与证据复核，不新增产品能力、不改冻结 Publication/Revision、不重写历史证据、不放宽断言。若需修复 Gate 阻塞缺陷，先记录文件/冲突/影响并取得明确授权。
- 不自动进入 Phase 8，不自动 push/merge/deploy。

## P7-EXIT 三项退出标准（GATES.md）

1. Team/直接/继承/Document 例外的有效权限与最后管理员保护通过。
2. OIDC、Private Site SSR/Hybrid 的登录/过期/授权/403 可复验，拒绝页无泄露。
3. 受限查询和权限收回验证通过；四角色/发布授权与公开 Audience 分类分离。

## 开工复核与判定要求

1. **依赖与状态**：核对 `registry.json` 中 P4-EXIT、P7-T002、P7-T005 的 Done 证据；P7-T001～P7-T006 的 Execution Record、证据与 Limitations；P7-EXIT 不应从 Planned 自动变为 Ready，需按 Gate 流程单独登记。
2. **现场复跑**（cwd `/Users/xiaogang/github/jacktea/DocFabric`，Go 固定 `.go-version` 1.25.5；shell 默认 Go 漂移时按既有证据设置 `PATH=/Users/xiaogang/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.25.5.darwin-arm64/bin:$PATH` 并双录）：
   - `pnpm toolchain:check`、`codegen:check`、`validate-contracts`、`lint`、`test`、`build`；
   - `pnpm db:smoke`（36 迁移 / 99 表）、`db:constraints`、`server:smoke`、`worker:smoke`；
   - `pnpm core:integration`（预期 2471 HTTP 响应 / 141 操作 / 1016 事件 / 40 来源 / 54 写操作 / 91 manifest，如实际有漂移按现场记录，不复制旧数字）；
   - `node scripts/identity-access-joint-core.mjs`（P7-T006 真实栈联合脚本；270 次交换基线）；
   - `node docs/issues/evidence/P7-T006-ui-check.mjs`；
   - 必要时复跑 `scripts/reader-search-query-core.mjs`、`scripts/search-joint-core.mjs`、`scripts/site-reader-core.mjs`、`scripts/admin-search-core.mjs`，覆盖撤权、私有站点、发布/回滚与搜索隔离。
3. **逐项判定**：对三项标准分别给出 Pass/Fail、证据路径、实际命令/退出码、cwd、日志与失败复核；Gate 判定不能只引用 Issue 的 Done 状态。
4. **P7-T006 记录的两项缺口必须单独判定**：
   - `backend/internal/core/publications.go` 的 `draft.AccessMode != "public"` 拒绝 restricted 快照；`backend/internal/server/site_publications_integration_test.go` 断言该行为；官方 API 无法直接生成 restricted Publication。
   - `api/openapi.yaml` 的 `RollbackPolicy.access.mode` 仅 `const "public"`；restricted comparison 真实返回 `restricted`，无法通过现行 Schema。
   两项是否阻断 P7-EXIT，或需先拆出修复任务，必须明确结论；不得把 P7-T006 的合成 restricted 行当作产品发布路径。
5. **零泄露与权限证据**：拒绝体精确 `code,status,title,traceId,type`；截图不作为权限证据；fixture 文案不证明服务端权限；受限站点必须由真实 Core/真实栈脚本或真实集成证明。
6. **未验证项**：真实企业 IdP、生产反代/TLS/CDN、非 Chromium/屏幕阅读器；如未补验，如实列入 Limitations。

## 证据与交付

- 日志与证据放 `docs/issues/evidence/logs/P7-EXIT/` 与 `docs/issues/evidence/P7-EXIT.md`；命令台账 `P7-EXIT-commands.json`；必要时新增固定基线审计脚本并如实记录历史审计 exit 1 的冻结漂移。
- Gate 通过时先 Review，再自审（无第二执行者注明“自审，非独立审查”）后标 Done；同步 `GATES.md#p7-exit` 证据、`registry.json`、`STATUS.md`、`DEPENDENCIES.md`。
- 若判定 Fail/Blocked：记录未通过项、所需输入、恢复条件与影响，不删除旧证据，不自动进入 Phase 8。
- 未获明确授权不 commit/push/merge/deploy。

## 交付后

- 无论 Pass/Fail，都只报告 P7-EXIT 结论与下一候选（如 Phase 8 准备提示词）；不自动执行下一任务。
