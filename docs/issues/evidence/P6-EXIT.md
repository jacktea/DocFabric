# P6-EXIT — Phase 6 Developer Portal / OpenAPI 退出门禁证据（r3）

- 日期：2026-11-08
- Owner：Codex（DeepSeek-V4.1-Flash）
- 分支 / 基线：`codex/phase-6-developer-portal` @ `a015b76`（`f8811db` r2 门禁之后）
- 复核性质：**自审，非独立审查**
- 结论：**通过（Done / self_review_passed）**。ADR-038 的 `apiRef` 冻结文档冲突已按用户方案 1 修订；r2 发现的 `randomToken()` / `traceId` 契约缺陷已由 `a015b76` 修复；本轮全套门禁实际退出码均为 0，`api-search-core.mjs` 连续 5 次稳定 PASS。

## 1. 修复来源与状态基线

- **ADR-038 修订（`f8811db`）**：`apiRef` 消费端绑定当前 API 漏斗固定的精确 Revision，必须命中 `(apiDefinitionId, targetLocale)` 集合；未命中（未知定义、归档、无可用修订、产品版本不匹配）保持 `inconsistent`，不回退“最新”；`bindings.apis` 输出 `{blockId, apiDefinitionId, definitionRevision, targetLocale}`。决策时间 2026-11-08，理由与 Snippet/documentRef 的“引用固定精确版本”语义一致，不再是非目标。
- **`traceId` 契约修复（`a015b76`）**：`backend/internal/core/projects.go` 的 `randomToken()` 改为拒绝采样，保证首字符为 `[A-Za-z0-9]`；`api_definitions.go` 阻塞导入 422 的 `traceId` 一并修正；新增 `backend/internal/core/token_test.go`。该提交已在本分支 HEAD。
- P6-T005 规格已补充“已定决策 11”，注明 ADR-038 决策来源。
- 工作树仅剩 `.trae/` 与 P3 历史截图字节差异等既有噪声，未清理、未回滚、未纳入本轮提交。

## 2. 命令台账（r3 全部实跑）

cwd 统一为 `/Users/xiaogang/github/jacktea/DocFabric`；Go 使用 `$HOME/.go/go1.25.5/bin`（`.go-version` = 1.25.5）；日志均在 `docs/issues/evidence/logs/P6-EXIT-r3/`。

| # | 命令 | Exit | 日志 | 结果摘要 |
| --- | --- | --- | --- | --- |
| 1 | `pnpm toolchain:check` | 0 | `001-toolchain-check.log` | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TS 5.9.3 |
| 2 | `pnpm codegen:check` | 0 | `002-codegen-check.log` | 0.39.0 / 119 operations，可复现 |
| 3 | `pnpm validate-contracts` | 0 | `003-validate-contracts.log` | 119 操作 / cases 368 / protocol 887；搜索投影 42 条（22/20）零违规 |
| 4 | `pnpm lint` | 0 | `004-lint.log` | prettier + tsc + gofmt + go vet 全绿 |
| 5 | `pnpm test` | 0 | `005-test.log` | scripts 81、admin 391、site-renderer 44、core-client 9、renderer 17、kdoc 105，均 fail 0；Go `./...` 全 ok（含新增 token 用例） |
| 6 | `pnpm build` | 0 | `006-build.log` | 各 workspace + `go build ./...` |
| 7 | `pnpm db:smoke` | 0 | `007-db-smoke.log` | 空库 34 迁移 / 91 表、replay、drift、DDL 回滚、KDoc 往返 |
| 8 | `pnpm db:constraints` | 0 | `008-db-constraints.log` | fresh + upgrade 约束验收 PASS（含 API definition 冻结与单调 Revision） |
| 9 | `pnpm server:smoke` | 0 | `009-server-smoke.log` | 启动诊断、健康检查、未认证拒绝、SIGTERM 零泄漏 |
| 10 | `pnpm worker:smoke` | 0 | `010-worker-smoke.log` | claim/成功/失败/重试/死信、并发边界、优雅退出 |
| 11 | `pnpm core:integration` | 0 | `011-core-integration.log` | 2318 HTTP 响应 / 119 操作全覆盖 / 88 manifest / 1000 事件 / 40 来源 / 53 写操作；API 三套件 PASS |
| 12 | `node scripts/search-projection-contract.mjs` | 0 | `012-search-projection-contract.log` | 42 矩阵（22/20）、40 kinds、53 operations、15/7 表、0 越界 |
| 13 | `node scripts/publication-fixture.mjs` | 0 | `013-publication-fixture.log` | normal 6/0、hide 5/1、fallback 6/1 |
| 14-1 | `node scripts/api-search-core.mjs` | 0 | `014-1-api-search-core.log` | 15 PASS / 130 交换 |
| 14-2 | `node scripts/api-search-core.mjs` | 0 | `014-2-api-search-core.log` | 15 PASS / 125 交换 |
| 14-3 | `node scripts/api-search-core.mjs` | 0 | `014-3-api-search-core.log` | 15 PASS / 123 交换 |
| 14-4 | `node scripts/api-search-core.mjs` | 0 | `014-4-api-search-core.log` | 15 PASS / 129 交换 |
| 14-5 | `node scripts/api-search-core.mjs` | 0 | `014-5-api-search-core.log` | 15 PASS / 124 交换 |
| 15 | `node scripts/developer-portal-core.mjs` | 0 | `015-developer-portal-core.log` | 真实栈 11 PASS / 24 交换；固定 r1 payload、Astro 导出、四语言示例、响应式、r2 不回溯 |

未执行 `pnpm db:migrate`：该命令作用于常驻开发库；迁移顺序与空库重放已由 `db:smoke` 的隔离容器覆盖。

## 3. 与 r2 的差异

- r2 的 `api-search-core.mjs` 5 次运行 2 次 exit 1，根因为 `randomToken()` 可生成以 `-`/`_` 开头的 `traceId`，违反 OpenAPI `Id` 模式 `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`。
- `a015b76` 修复后，本轮连续 5 次运行全部 exit 0，每次均为完整 15 PASS；该阻塞项解除。
- 其余门禁命令与 r2 结果一致；无新增失败或契约漂移。

## 4. 退出标准逐条

### 标准 1 — API 导入/验证/取消/错误定位及独立不可变 DefinitionRevision

**Pass（本轮实跑）**

- `TestApiDefinitionIntegration`（真实 PostgreSQL）覆盖 Definition/Revision 权限、归档、Project 冻结、slug 冲突、幂等与 428/412/422。
- `TestApiDefinitionImportIntegration` 覆盖 preflight 无写入（取消即不提交）、阻塞 422 不产生修订号空洞、非阻塞 invalid 保留、line/column 定位、并发不重号、归档/Project 冻结。
- `db:smoke` 与 `db:constraints` 验证 Revision `max+1`、不可变历史、Project/Definition 归档冻结。
- 管理端 391 项测试通过。

### 标准 2 — Operations/Schemas/Security 语义、代码示例、摘要与同修订差异计数一致

**Pass（本轮实跑）**

- 0.38.0 只读派生端点 `getApiDefinitionContract` 由 `normalized_test.go` 与正式契约覆盖；3.1 `["T","null"]` / 3.0 `nullable`、root OR / requirement AND / `[]` 关闭 / 继承 / 匿名、Schema 循环折叠、未解析引用均有单测。
- 管理端 `apiDefinitionList.ts` 断言摘要 `stats` 与详情一致；`statsDelta`/`validationDelta` 仅以存储值做算术差。
- `developer-portal-core.mjs` 验证守护页面从同一 payload 派生 cURL / JavaScript / Python / Go 示例、响应示例与安全方案；无 Try It/密钥输入。
- 已知边界：P6-T003 明确记录“逐端点 diff 无契约支持，不实现”，本门禁接受为已记录的 limitation。

### 标准 3 — Developer Portal 与搜索固定同一 Publication/API Revision，导入不改线上；无效定义不参与发布

**Pass（本轮实跑）**

- `developer-portal-core.mjs`：激活 `r1` 后匿名公共读取返回固定 `api-payload` r1；导入 r2 后重新导出仍显示 r1/`2026-01`。
- `api-search-core.mjs` 连续 5 次完整通过：管理索引推进到 r2 时读者仍固定 r1；第二次激活后读者 r2；回滚后读者 r1；阻塞导入 422 不推进管理条目；Site B 跨站隔离；非成员 404 零泄露；不可达引擎 503。
- `TestApiPublicationIntegration`：最新 invalid Revision 不回退旧修订、四类排除、旧 Publication 字节不变、`apiRef` 越界 422。

## 5. 阻塞项

无。上一轮两个阻塞均已解除：

- ADR-038 与 P6-T005 的 `apiRef` 范围冲突 → `f8811db` 修订 ADR-038 采纳精确 Revision 绑定，代码与测试未回退。
- `randomToken()` / `traceId` 违反 OpenAPI `Id` 模式 → `a015b76` 拒绝采样修复并新增回归用例，`api-search-core.mjs` 连续 5 次 PASS。

## 6. 未覆盖项、风险与遗留

- **Definition owner/team 未落地**：ADR-035 要求 P6-T003 前决策，实际 P6-T003 按“正式 Team 契约未提供（Phase 7 待决）”占位，批准原型该区域未完整实现。
- **P6-T003 UI 权限未对真实 Core 实测**：其证据使用 fixture 展示 401/403；真实权限路径由 `core:integration` 覆盖，截图不证明权限。
- **P6-T006 浏览器矩阵有限**：仅 Chromium；Firefox/WebKit、屏幕阅读器、剪贴板权限、受限站点未重新实测。
- **交换计数非确定性**：本轮 `api-search-core` 为 123～130 次，`developer-portal-core` 24 次；PASS 行集合一致，差异来自构建轮询次数。
- **payload 不可变触发器未被约束脚本直接覆盖**：`scripts/db-constraints.mjs` 未包含 `publication_api_payloads` 的 UPDATE/DELETE 断言；迁移 0034 的触发器存在，旧 Publication 字节不变由集成测试间接覆盖。
- **环境遗留**：`docfabric-p0-t015-*`、`docfabric-p1-t001-*`、`docfabric-p1-t007-*` 等历史一次性容器仍在运行；未清理。本轮门禁脚本创建的容器均已自行移除。
- **P5 既有告警**：P6-T005 证据记录的 6 条 `listFaqCategories` 控制台告警来自既有 P5 组件，本门禁未复现/未修复。

## 7. 判定

- 退出标准 1：**Pass**
- 退出标准 2：**Pass**
- 退出标准 3：**Pass**
- 门禁整体：**通过（Done / self_review_passed）**。
- 复核：**自审，非独立审查**。
- 未 push / 未 merge / 未部署。
