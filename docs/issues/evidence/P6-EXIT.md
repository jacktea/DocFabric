# P6-EXIT — Phase 6 Developer Portal / OpenAPI 退出门禁证据（r4，删除能力补充后复判）

- 日期：2026-11-08
- Owner：Codex（DeepSeek-V4.1-Flash）
- 分支 / 基线：`codex/phase-6-developer-portal` @ `301b4fe`（r3 通过后的 additive 变更）
- 复核性质：**自审，非独立审查**
- 结论：**通过（Done / self_review_passed）**。`301b4fe` 新增零修订 Definition 的删除能力，属 additive 契约变更，不改变 Phase 6 三项退出标准；全套门禁在新计数下实际退出码均为 0。

## 1. r3 之后的新增提交

- `24bb583`：新增 OpenAPI 导入测试样例，供 UI 验证。
- `360564d`：忽略 `.trae/` 本地产物。
- `301b4fe`：`feat(p6-t003): allow deleting API definitions without revisions`。新增 `deleteApiDefinition`（`DELETE /api-definitions/{apiDefinitionId}`，零修订 204、有修订 409 `API_DEFINITION_HAS_REVISIONS`），契约 `0.39.0 → 0.40.0`；同步 ADR-035 修订、管理端删除交互与测试、事件/搜索投影分类、fixture 与 codegen。
- 工作树仅剩 P6-T006 历史截图字节差异等既有噪声，未清理、未回滚、未纳入本轮提交。

## 2. 新计数核对（跨 Issue 自洽）

| 项目 | 声明 | r4 实测 | 结论 |
| --- | --- | --- | --- |
| OpenAPI / codegen | 0.40.0；120 操作 | `0.40.0, 120 operations`，Go interface / TS paths / manifest 可复现 | 自洽 |
| Fixtures | cases 370；protocol 893 | `cases 370`、`protocol 893` | 自洽 |
| Core Events | 40 source kinds；54 mutation operations | `40 source kinds / 54 mutation operations` | 自洽 |
| 迁移 / 表 | 仍 34 / 91 | `34 ordered versions / 91 tables` | 自洽 |
| 搜索投影 | 42 条（22 admin / 20 reader），15/7 表 | 42（22/20），15/7，`violations: 0` | 自洽 |
| 集成覆盖 | 120 操作全覆盖 | 2332 响应 / 120 操作 / 88 manifest / 1006 事件 | 自洽 |

## 3. 命令台账（r4 全部实跑）

cwd 统一为 `/Users/xiaogang/github/jacktea/DocFabric`；Go 使用 `$HOME/.go/go1.25.5/bin`（`.go-version` = 1.25.5）；日志均在 `docs/issues/evidence/logs/P6-EXIT-r4/`。

| # | 命令 | Exit | 日志 | 结果摘要 |
| --- | --- | --- | --- | --- |
| 1 | `pnpm toolchain:check` | 0 | `001-toolchain-check.log` | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TS 5.9.3 |
| 2 | `pnpm codegen:check` | 0 | `002-codegen-check.log` | 0.40.0 / 120 operations，可复现 |
| 3 | `pnpm validate-contracts` | 0 | `003-validate-contracts.log` | 120 操作 / cases 370 / protocol 893；投影 42 条零违规；KDoc fixture 92 条一致 |
| 4 | `pnpm lint` | 0 | `004-lint.log` | prettier + tsc + gofmt + go vet 全绿 |
| 5 | `pnpm test` | 0 | `005-test.log` | scripts 81、admin 397（含新增删除用例）、site-renderer 44、core-client 9、renderer 17、kdoc 105，均 fail 0；Go `./...` 全 ok |
| 6 | `pnpm build` | 0 | `006-build.log` | 各 workspace + `go build ./...` |
| 7 | `pnpm db:smoke` | 0 | `007-db-smoke.log` | 空库 34 迁移 / 91 表、replay、drift、DDL 回滚、KDoc 往返 |
| 8 | `pnpm db:constraints` | 0 | `008-db-constraints.log` | fresh + upgrade 约束验收 PASS |
| 9 | `pnpm server:smoke` | 0 | `009-server-smoke.log` | 启动诊断、健康检查、未认证拒绝、SIGTERM 零泄漏 |
| 10 | `pnpm worker:smoke` | 0 | `010-worker-smoke.log` | claim/成功/失败/重试/死信、并发边界、优雅退出 |
| 11 | `pnpm core:integration` | 0 | `011-core-integration.log` | 2332 HTTP 响应 / 120 操作全覆盖 / 88 manifest / 1006 事件 / 40 来源 / 54 写操作；删除 204/409/404/并发序列 PASS |
| 12 | `node scripts/search-projection-contract.mjs` | 0 | `012-search-projection-contract.log` | 42 矩阵（22/20）、40 kinds、54 operations、15/7 表、0 越界 |
| 13 | `node scripts/publication-fixture.mjs` | 0 | `013-publication-fixture.log` | normal 6/0、hide 5/1、fallback 6/1 |
| 14-1 | `node scripts/api-search-core.mjs` | 0 | `014-1-api-search-core.log` | 15 PASS / 124 交换 |
| 14-2 | `node scripts/api-search-core.mjs` | 0 | `014-2-api-search-core.log` | 15 PASS / 130 交换 |
| 14-3 | `node scripts/api-search-core.mjs` | 0 | `014-3-api-search-core.log` | 15 PASS / 130 交换 |
| 15 | `node scripts/developer-portal-core.mjs` | 0 | `015-developer-portal-core.log` | 11 PASS / 24 交换；固定 r1 payload、r2 导入不回溯 |

未执行 `pnpm db:migrate`：该命令作用于常驻开发库；迁移顺序与空库重放已由 `db:smoke` 的隔离容器覆盖。`301b4fe` 未新增迁移，表数保持 91。

## 4. 删除能力对三项退出标准与不可变语义的影响

**语义**：[ADR-035 修正案](file:///Users/xiaogang/github/jacktea/DocFabric/docs/adr/ADR-035-api-definitions-and-immutable-revisions.md)（2026-11-08）规定仅零 `api_definition_revisions` 的定义可物理删除；任何已有修订返回 409 `API_DEFINITION_HAS_REVISIONS`，只能归档。删除沿用归档权限（Project editor 及以上，viewer 403、未认证 401、非成员/外部 Project 404），归档 Project 仍返回 409 `ARCHIVED`；DELETE 不带 `Idempotency-Key`，首次 204、重复 404；事务锁行后清理定义级 replay 与两份 cursor snapshot、释放 Project 唯一 slug，并发出 `api-definition-delete`（core.change.v1 + audit），管理搜索投影移除该文档。

**与“修订不可变”无冲突**：修订存在时不可变、不可重写；从未产生修订的定义没有历史需要保留。删除无级联、无历史改写。任何被当前或历史 Publication 固定引用的定义必然有修订（Publication 固定精确 Revision），因此绝不会进入可删除分支。

- **标准 1（导入/验证/不可变 Revision）**：不受影响。删除只清理空定义；已提交修订仍不可变。集成测试覆盖有修订 409、零修订 204、重复 404、replay 行清理与并发删除单胜（[api_definitions_integration_test.go](file:///Users/xiaogang/github/jacktea/DocFabric/backend/internal/server/api_definitions_integration_test.go#L331-L382)）。
- **标准 2（Operations/Schemas/Security/示例/摘要）**：不受影响。新增操作走同一正式契约与权限模型；`pnpm validate-contracts` 与 120 操作集成覆盖均通过。
- **标准 3（Publication 固定 / 读者入口 / 搜索隔离）**：不受影响。激活或历史 Publication 引用的定义因有修订而不可删；读者入口仍读取冻结 payload；管理索引通过 `ResolveApiTargets` 移除已删定义，读者索引不包含该类管理文档，隔离矩阵仍为 42 条零违规。`api-search-core.mjs` 连续 3 次 15 PASS、`developer-portal-core.mjs` 固定 r1 不回溯均复验。

## 5. 退出标准逐条

- **标准 1 — Pass**：Definition/Revision 权限、归档、Project 冻结、幂等、import/preflight、阻塞 422 无修订号空洞、line/column、零修订删除 204 与有修订 409 均通过。
- **标准 2 — Pass**：0.40.0 契约下 Operations/Schemas/Security、四语言示例、摘要与差值一致性通过；端点级 diff 仍为 P6-T003 已记录 limitation。
- **标准 3 — Pass**：`developer-portal-core.mjs` 与 `api-search-core.mjs` 均通过固定 r1、r2 不回溯、激活/回滚、跨站隔离、零泄露与 503；`TestApiPublicationIntegration` 断言精确 Revision 与旧 payload 字节不变。

## 6. 阻塞项与遗留

**阻塞项：无。** r3 的 ADR-038 冲突与 `traceId` 契约缺陷均已解除；本轮 additive 删除未引入新阻塞。

遗留（不阻断）：

- Definition owner/team 仍为 Phase 7 占位。
- P6-T003 UI 权限使用 fixture 展示 401/403；真实权限路径由 `core:integration` 覆盖，截图不证明权限。
- 浏览器矩阵仅 Chromium；Firefox/WebKit、屏幕阅读器、剪贴板权限、受限站点未重新实测。
- `publication_api_payloads` 的 UPDATE/DELETE 触发器未进 `db:constraints` 直接断言，由集成测试间接覆盖。
- 交换计数随构建轮询波动（本轮 `api-search-core` 124～130、`developer-portal-core` 24），PASS 行集合一致。
- 历史一次性容器仍在运行，未清理。

## 7. 判定

- 退出标准 1：**Pass**
- 退出标准 2：**Pass**
- 退出标准 3：**Pass**
- 门禁整体：**通过（Done / self_review_passed）**；删除能力补充后复判维持通过。
- 复核：**自审，非独立审查**。
- 未 push / 未 merge / 未部署。
