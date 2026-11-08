# P6-EXIT — Phase 6 Developer Portal / OpenAPI 退出门禁证据（r2）

- 日期：2026-11-08
- Owner：Codex（DeepSeek-V4.1-Flash）
- 分支 / 基线：`codex/phase-6-developer-portal` @ `c601838`（P6-T007）
- 复核性质：**自审，非独立审查**
- 结论：**未通过（Blocked）**。ADR-038 与 P6-T005 的冻结文档冲突已按用户决策（方案 1）消除；本轮重跑发现新的关键门禁缺陷：真实栈 `scripts/api-search-core.mjs` 在 5 次运行中 2 次失败，根因为 Core `randomToken()` 生成的 `traceId` 可随机以 `-`/`_` 开头并违反 OpenAPI `Id` 模式，导致 422 problem 响应间歇性不符合正式契约。

## 1. 本轮变更与本轮范围

- **ADR-038 修订**：原“`apiRef` consumer bindings are explicitly not opened、`bindings.apis` remains empty”改为与实现一致的决策——`apiRef` 绑定当前 API 漏斗固定的精确 Revision，必须命中 `(apiDefinitionId, targetLocale)` 集合；未命中（未知定义、归档、无可用修订、产品版本不匹配）保持 `inconsistent`，不回退“最新”；`bindings.apis` 输出 `{blockId, apiDefinitionId, definitionRevision, targetLocale}`。决策时间 2026-11-08，理由与 Snippet/documentRef 的“引用固定精确版本”语义一致，并明确不再是非目标。
- **P6-T005 规格同步**：新增“已定决策 11”，注明该决策来源为 ADR-038 修订。
- 工作树中的 P3 历史截图字节差异与 `apps/site-renderer/dist`、`.trae/` 等噪声按用户要求保留，未清理、未回滚、未纳入提交。
- 未修改任何生产代码；本轮提交只含门禁与 ADR/规格交付文件。

## 2. 跨 Issue 一致性核对（沿用 r1，本轮抽查未变）

| 项目 | 七个 Issue 的阶段性声明 | 本轮实测 | 结论 |
| --- | --- | --- | --- |
| OpenAPI / codegen | 0.36.0→0.37.0→0.38.0→0.39.0；116→118→119→119 操作 | `0.39.0 / 119 operations`；Go interface / TS paths / manifest 可复现 | 自洽 |
| Fixtures | cases 348→362→366→368；protocol 833→870→882→887 | `cases 368`、`protocol 887` | 自洽 |
| 迁移 / 表 | 31→32→33→34 份；90→90→90→91 表 | `34 ordered versions / 91 tables` | 自洽 |
| Core Events | 38/49→39/52→40/53 来源/写操作 | `40 source kinds / 53 mutation operations` | 自洽 |
| 搜索投影 | 42 条矩阵：22 admin / 20 reader；admin 15 表 / reader 7 表 | 42（22/20），15/7，`violations: 0` | 自洽 |
| ADR / 实现 / 测试 | ADR-038 与 P6-T005 `apiRef` 语义 | 修订后一致；`publications.go` 与集成断言不变 | 已消除原冲突 |

## 3. 命令台账（r2 全部实跑）

cwd 统一为 `/Users/xiaogang/github/jacktea/DocFabric`；Go 使用仓库固定的 `$HOME/.go/go1.25.5/bin`（`.go-version` = 1.25.5）；日志均在 `docs/issues/evidence/logs/P6-EXIT-r2/`。

| # | 命令 | Exit | 日志 | 结果摘要 |
| --- | --- | --- | --- | --- |
| 1 | `pnpm toolchain:check` | 0 | `001-toolchain-check.log` | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TS 5.9.3 |
| 2 | `pnpm codegen:check` | 0 | `002-codegen-check.log` | 0.39.0 / 119 operations，可复现 |
| 3 | `pnpm validate-contracts` | 0 | `003-validate-contracts.log` | 119 操作 / cases 368 / protocol 887；OpenAPI、事件、迁移、搜索投影、API payload 全绿 |
| 4 | `pnpm lint` | 0 | `004-lint.log` | prettier + tsc + gofmt + go vet 全绿 |
| 5 | `pnpm test` | 0 | `005-test.log` | scripts 81、admin 391、site-renderer 44、core-client 9、renderer 17、kdoc 105，均 fail 0；Go `./...` 全 ok |
| 6 | `pnpm build` | 0 | `006-build.log` | 各 workspace + `go build ./...` |
| 7 | `pnpm db:smoke` | 0 | `007-db-smoke.log` | 空库 34 迁移 / 91 表、replay、drift、DDL 回滚、KDoc 往返 |
| 8 | `pnpm db:constraints` | 0 | `008-db-constraints.log` | fresh + upgrade 约束验收 PASS |
| 9 | `pnpm server:smoke` | 0 | `009-server-smoke.log` | 启动诊断、健康检查、未认证拒绝、SIGTERM 零泄漏 |
| 10 | `pnpm worker:smoke` | 0 | `010-worker-smoke.log` | claim/成功/失败/重试/死信、并发边界、优雅退出 |
| 11 | `pnpm core:integration` | 0 | `011-core-integration.log` | 2318 HTTP 响应 / 119 操作全覆盖 / 88 manifest / 1000 事件 / 40 来源 / 53 写操作；`TestApiDefinitionIntegration`、`TestApiDefinitionImportIntegration`、`TestApiPublicationIntegration` 均 PASS |
| 12 | `node scripts/search-projection-contract.mjs` | 0 | `012-search-projection-contract.log` | 42 矩阵（22/20）、40 kinds、53 operations、15/7 表、0 越界 |
| 13 | `node scripts/publication-fixture.mjs` | 0 | `013-publication-fixture.log` | normal 6/0、hide 5/1、fallback 6/1 |
| 14 | `node scripts/api-search-core.mjs` | **1** | `014-api-search-core.log` | 6 PASS 后在阻塞导入 422 的契约校验处失败 |
| 14b | `node scripts/api-search-core.mjs`（原样重跑） | **1** | `014b-api-search-core-rerun.log` | 同一断言、同一错误集合，确认可复现 |
| 14c | 同脚本，临时加入失败时打印响应体的诊断代码（未改变校验逻辑） | 0 | `014c-api-search-core-diag.log` | 15 PASS / 134 交换；未触发诊断分支；诊断代码已还原 |
| 14d | `node scripts/api-search-core.mjs`（还原后干净重跑） | 0 | `014d-api-search-core-clean.log` | 15 PASS / 123 交换 |
| 14e | `node scripts/api-search-core.mjs`（再次干净重跑） | 0 | `014e-api-search-core-clean.log` | 15 PASS / 118 交换 |
| 15 | `node scripts/developer-portal-core.mjs` | 0 | `015-developer-portal-core.log` | 真实栈 11 PASS / 24 交换；固定 r1 payload、Astro 导出、四语言示例、响应式、r2 不回溯 |

未执行 `pnpm db:migrate`：该命令作用于常驻开发库；迁移顺序与空库重放已由 `db:smoke` 的隔离容器覆盖。

## 4. `api-search-core` 间歇性失败根因

两次失败均停在 `scripts/api-search-core.mjs:766` 的阻塞导入请求，断言信息为 `importApiDefinitionRevision response`，错误集合恰为：

```
/body: must have required property 'errors'
/body: must NOT have additional properties
/body/type: must be equal to constant
/body/title: must be equal to constant
/body/code: must be equal to constant
/body/traceId: must match pattern "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$"
/body/traceId: must match pattern "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$"
/body: must match a schema in anyOf
```

该组合对应响应体本身是合法的 `ApiDefinitionImportBlockedProblem`，唯一不合法字段是 `traceId`：`InvalidProblem` 分支因缺少 `errors`、含 `validation` 额外字段与常量不符而报错，`ApiDefinitionImportBlockedProblem` 分支仅报 `traceId` 模式不符。

根因在 [projects.go](file:///Users/xiaogang/github/jacktea/DocFabric/backend/internal/core/projects.go#L28-L34)：`randomToken()` 使用 `base64.RawURLEncoding` 编码 32 字节随机数，其首字符可能为 `-` 或 `_`，而 [OpenAPI `Id`](file:///Users/xiaogang/github/jacktea/DocFabric/api/openapi.yaml#L6698-L6702) 要求首字符 `[A-Za-z0-9]`。阻塞导入的 422 响应在 [api_definitions.go](file:///Users/xiaogang/github/jacktea/DocFabric/backend/internal/core/api_definitions.go#L586-L593) 用 `randomToken()` 生成 `traceId`，因此约 3% 的问题响应会间歇性违反正式契约；单次 `api-search-core` 包含多个 4xx 响应，失败概率被放大，实测 5 次运行中 2 次失败。成功运行的 3 次完整 15 PASS 证明业务断言本身成立，但该缺陷使门禁不能稳定复现。

修复方向（本轮未实施，属生产代码变更）：让 `randomToken()` 的首字符强制为字母数字（例如改用 hex 编码，或在编码后替换首字符），并补一条问题响应 `traceId` 契约用例。该修复不在用户本轮限定的“门禁与 ADR 交付文件”提交范围内。

## 5. 退出标准逐条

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

**业务断言 Pass，门禁脚本稳定性未通过**

- `developer-portal-core.mjs`：激活 `r1` 后匿名公共读取返回固定 `api-payload` r1；导入 r2 后重新导出仍显示 r1/`2026-01`。
- `api-search-core.mjs` 的 3 次完整运行均通过 r1→r2→回滚、跨站隔离、非成员零泄露、不可达引擎 503 等 15 条断言；但 5 次运行中 2 次因上述 `traceId` 契约缺陷在第 7 条断言前中止，不能判定为稳定通过。
- `TestApiPublicationIntegration`：最新 invalid Revision 不回退旧修订、四类排除、旧 Publication 字节不变、`apiRef` 越界 422。

## 6. 阻塞项

**`randomToken()` 生成的 `traceId` 间歇性违反 OpenAPI `Id` 模式，导致 `api-search-core.mjs` 5 次运行 2 次失败。**

- 缺陷位置：[projects.go](file:///Users/xiaogang/github/jacktea/DocFabric/backend/internal/core/projects.go#L28-L34)。
- 契约位置：[OpenAPI `Id`](file:///Users/xiaogang/github/jacktea/DocFabric/api/openapi.yaml#L6698-L6702)。
- 影响：所有使用 `randomToken()` 生成 `traceId` 的 problem 响应（并非仅 API 导入）都会以约 3% 概率产出不符合契约的响应；真实栈/契约校验脚本因此不可稳定复现。
- 解除条件：修复 `randomToken()` 首字符并新增回归用例，然后重跑本文件第 14 项；本轮不修改生产代码，故门禁维持 Blocked。

已解除的原阻塞：ADR-038 与 P6-T005 `apiRef` 范围冲突，按用户方案 1 修订 ADR-038 采纳精确 Revision 绑定，代码与测试未回退。

## 7. 未覆盖项、风险与遗留

- **Definition owner/team 未落地**：ADR-035 要求 P6-T003 前决策，实际 P6-T003 按“正式 Team 契约未提供（Phase 7 待决）”占位，批准原型该区域未完整实现。
- **P6-T003 UI 权限未对真实 Core 实测**：其证据使用 fixture 展示 401/403；真实权限路径由 `core:integration` 覆盖，截图不证明权限。
- **P6-T006 浏览器矩阵有限**：仅 Chromium；Firefox/WebKit、屏幕阅读器、剪贴板权限、受限站点未重新实测。
- **交换计数非确定性**：`api-search-core` 通过运行分别为 123/118 次（证据记录 124），`developer-portal-core` 本次 24 次（证据记录 20）；PASS 行集合一致，差异来自构建轮询次数。
- **payload 不可变触发器未被约束脚本直接覆盖**：`scripts/db-constraints.mjs` 未包含 `publication_api_payloads` 的 UPDATE/DELETE 断言；迁移 0034 的触发器存在，旧 Publication 字节不变由集成测试间接覆盖。
- **环境遗留**：`docfabric-p0-t015-*`、`docfabric-p1-t001-*`、`docfabric-p1-t007-*` 等历史一次性容器仍在运行；未清理。本轮门禁脚本创建的容器均已自行移除。
- **P5 既有告警**：P6-T005 证据记录的 6 条 `listFaqCategories` 控制台告警来自既有 P5 组件，本门禁未复现/未修复。
- **STATUS.md 非 Phase 6 行**：本轮已顺带将 Phase 3/4/5 行更新为与 registry 一致的 Done。

## 8. 判定

- 退出标准 1：**Pass**
- 退出标准 2：**Pass**
- 退出标准 3：**业务断言 Pass；门禁稳定复现未通过**
- 门禁整体：**Blocked / 未通过** — 阻塞项为 `randomToken()` 的 `traceId` 契约缺陷导致 `api-search-core.mjs` 间歇性失败。
- 复核：**自审，非独立审查**。
- 未 push / 未 merge / 未部署。
