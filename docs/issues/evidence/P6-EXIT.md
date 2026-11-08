# P6-EXIT — Phase 6 Developer Portal / OpenAPI 退出门禁证据

- 日期：2026-11-08
- Owner：Codex（DeepSeek-V4.1-Flash）
- 分支 / 基线：`codex/phase-6-developer-portal` @ `c601838`（P6-T007）
- 复核性质：**自审，非独立审查**
- 结论：**未通过（Blocked）**。三项退出标准在本轮真实执行中均 Pass；门禁整体因一处冻结文档冲突（ADR-038 与 P6-T005 交付范围相互矛盾）无法判定 Done，需用户/架构决策后才能恢复。

## 1. 核对范围与方法

读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`GATES.md#p6-exit`、`docs/issues/phase-6/README.md`、P6-T001～P6-T007 及各自证据，以及 ADR-030/035/036/037/038。

状态核对结果：registry 中 P6-T001～P6-T007 全部 `Done / self_review_passed`；`STATUS.md` Phase 6 行记为 7/7 Done、P6-EXIT pending；`GATES.md` P6-EXIT 尚未填写。P6-EXIT 门禁项在 registry 中为 `Planned / owner: null / review: not_started`。

工作树中的 P3 历史截图字节差异与 `apps/site-renderer/dist`、`.trae/` 等噪声按用户要求保留，未清理、未回滚、未纳入提交。

## 2. 跨 Issue 一致性核对

| 项目 | 七个 Issue 的阶段性声明 | 本轮实测 | 结论 |
| --- | --- | --- | --- |
| OpenAPI / codegen | 0.36.0→0.37.0→0.38.0→0.39.0；116→118→119→119 操作 | `0.39.0 / 119 operations`；Go interface / TS paths / manifest 可复现 | 自洽 |
| Fixtures | cases 348→362→366→368；protocol 833→870→882→887 | `cases 368`、`protocol 887` | 自洽 |
| 迁移 / 表 | 31→32→33→34 份；90→90→90→91 表 | `34 ordered versions / 91 tables` | 自洽 |
| Core Events | 38/49→39/52→40/53 来源/写操作 | `40 source kinds / 53 mutation operations` | 自洽 |
| 搜索投影 | 42 条矩阵：22 admin / 20 reader；admin 15 表 / reader 7 表 | 42（22/20），15/7，`violations: 0` | 自洽 |
| 不可变 Revision / payload | 0032 Revision 不可变；0034 payload 写一次且不可 UPDATE/DELETE | 迁移与触发器存在；集成测试断言旧 Publication 字节不变 | 自洽（约束脚本未直接覆盖 payload 触发器，见 §6） |

## 3. 命令台账（全部实跑）

cwd 统一为 `/Users/xiaogang/github/jacktea/DocFabric`；Go 使用仓库固定的 `$HOME/.go/go1.25.5/bin`（`.go-version` = 1.25.5）；日志均在 `docs/issues/evidence/logs/P6-EXIT/`。

| # | 命令 | Exit | 日志 | 结果摘要 |
| --- | --- | --- | --- | --- |
| 1 | `pnpm toolchain:check` | 0 | `001-toolchain-check.log` | Go 1.25.5 / Node 24.12.0 / pnpm 10.27.0 / TS 5.9.3 |
| 2 | `pnpm codegen:check` | 0 | `002-codegen-check.log` | 0.39.0 / 119 operations，可复现 |
| 3 | `pnpm validate-contracts` | 0 | `003-validate-contracts.log` | OpenAPI/事件/迁移/搜索投影全绿；cases 368 / protocol 887 |
| 4 | `pnpm lint` | 0 | `004-lint.log` | prettier + tsc + gofmt + go vet 全绿 |
| 5 | `pnpm test` | 0 | `005-test.log` | scripts 81、admin 391、site-renderer 44、core-client 9、renderer 17、kdoc 105，均 pass/fail 0；Go `./...` 全 ok |
| 6 | `pnpm build` | 0 | `006-build.log` | 各 workspace + `go build ./...` |
| 7 | `pnpm db:smoke` | 0 | `007-db-smoke.log` | 空库 34 迁移 / 91 表、replay、drift、DDL 回滚、KDoc 往返 |
| 8 | `pnpm db:constraints` | 0 | `008-db-constraints.log` | fresh + upgrade 约束验收 PASS |
| 9 | `pnpm server:smoke` | 0 | `009-server-smoke.log` | 启动诊断、健康检查、未认证拒绝、SIGTERM 零泄漏 |
| 10 | `pnpm worker:smoke` | 0 | `010-worker-smoke.log` | claim/成功/失败/重试/死信、并发边界、优雅退出 |
| 11 | `pnpm core:integration` | 0 | `011-core-integration.log` | 2318 HTTP 响应 / 119 操作全覆盖 / 88 manifest / 1000 事件 / 40 来源 / 53 写操作；`TestApiDefinitionIntegration`、`TestApiDefinitionImportIntegration`、`TestApiPublicationIntegration` 均 PASS |
| 12 | `node scripts/search-projection-contract.mjs` | 0 | `012-search-projection-contract.log` | 42 矩阵（22/20）、40 kinds、53 operations、15/7 表、0 越界 |
| 13 | `node scripts/publication-fixture.mjs` | 0 | `013-publication-fixture.log` | normal 6/0、hide 5/1、fallback 6/1 |
| 14 | `node scripts/api-search-core.mjs` | 0 | `014-api-search-core.log` | 真实栈 15 PASS；r1→r2→回滚、跨站隔离、零泄露、503 |
| 15 | `node scripts/developer-portal-core.mjs` | 0 | `015-developer-portal-core.log` | 真实栈 11 PASS；固定 r1 payload、Astro 导出、四语言示例、响应式、r2 不回溯 |

未执行 `pnpm db:migrate`：该命令作用于常驻开发库；迁移顺序与空库重放已由 `db:smoke` 的隔离容器覆盖，避免改动用户本地开发数据。

## 4. 退出标准逐条

### 标准 1 — API 导入/验证/取消/错误定位及独立不可变 DefinitionRevision

**Pass（本轮实跑）**

- `TestApiDefinitionIntegration`（真实 PostgreSQL，0.08s）覆盖 Definition/Revision 权限、归档、Project 冻结、slug 冲突、幂等与 428/412/422。
- `TestApiDefinitionImportIntegration`（0.16s）覆盖 preflight 无写入（取消即不提交）、阻塞 422 不产生修订号空洞、非阻塞 invalid 保留、line/column 定位、并发不重号、归档/Project 冻结。
- `db:smoke` 与 `db:constraints` 验证 Revision `max+1`、不可变历史、Project/Definition 归档冻结。
- 管理端 391 项测试通过，含导入预解析、冲突保留与四态。

### 标准 2 — Operations/Schemas/Security 语义、代码示例、摘要与同修订差异计数一致

**Pass（本轮实跑）**

- 0.38.0 只读派生端点 `getApiDefinitionContract` 由 `normalized_test.go` 与真实契约覆盖；3.1 `["T","null"]` / 3.0 `nullable`、root OR / requirement AND / `[]` 关闭 / 继承 / 匿名、Schema 循环折叠、未解析引用均有单测。
- 管理端 `apiDefinitionList.ts` 断言摘要 `stats` 与详情一致；`statsDelta`/`validationDelta` 仅以存储值做算术差。
- `developer-portal-core.mjs` 验证守护页面从同一 payload 派生 cURL / JavaScript / Python / Go 示例、响应示例与安全方案；无 Try It/密钥输入。

已知边界：P6-T003 明确记录“逐端点 diff 无契约支持，不实现”；本门禁接受该边界为已记录的 limitation，不将其当作 Pass 之外的缺口。

### 标准 3 — Developer Portal 与搜索固定同一 Publication/API Revision，导入不改线上；无效定义不参与发布

**Pass（本轮实跑）**

- `developer-portal-core.mjs`：激活 `r1` 后匿名公共读取返回固定 `api-payload` r1；导入 r2 后重新导出仍显示 r1/`2026-01`。
- `api-search-core.mjs`：管理索引推进到 r2 时读者仍固定 r1；第二次激活后读者 r2；回滚后读者回 r1；阻塞导入 422 不推进管理条目；Site B 跨站隔离；非成员 404 零泄露；不可达引擎 503。
- `TestApiPublicationIntegration`：最新 invalid Revision 不回退旧修订、四类排除、旧 Publication 字节不变、`apiRef` 越界 422。

## 5. 阻塞项（门禁未通过的唯一原因）

**ADR-038 与 P6-T005 交付范围直接矛盾。**

- 冻结文档：[ADR-038](file:///Users/xiaogang/github/jacktea/DocFabric/docs/adr/ADR-038-api-publication-payload.md#L54-L55) 明确写“`apiRef` consumer bindings are explicitly not opened in this task: the existing `inconsistent` rejection stays, and `bindings.apis` remains empty.”
- 授权规格：[P6-T005](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-6/P6-T005.md#L51) 要求“`apiRef` 不再直接返回 inconsistent；解析为 `{blockId, apiDefinitionId, definitionRevision, targetLocale}`……`bindings.apis` 输出该列表”，并在 [L114](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/phase-6/P6-T005.md#L114) 要求集成覆盖。
- 实际实现：[publications.go](file:///Users/xiaogang/github/jacktea/DocFabric/backend/internal/core/publications.go#L884-L932) 已解析 `apiRef` 并输出 `bindings.apis`。
- 实际证据：[P6-T005 证据 L43](file:///Users/xiaogang/github/jacktea/DocFabric/docs/issues/evidence/P6-T005.md#L43) 与 [集成测试 L463-L529](file:///Users/xiaogang/github/jacktea/DocFabric/backend/internal/server/zzzzzzzzz_api_publication_integration_test.go#L463-L529) 断言绑定存在且越界 422。

影响：若以 ADR-038 为准，P6-T005 的 `apiRef` 交付超出冻结范围；若以 P6-T005 规格与实现为准，ADR-038 必须修订。二者不能同时成立。该冲突不影响三项退出标准的运行结果，但违反 AGENTS.md“与冻结规则/已发布契约冲突时记录并暂停受影响实现、报告”的要求，故门禁不能写为已通过。

恢复条件（需用户/架构决策其一）：

1. 采纳已交付行为：修订 ADR-038 的该段，确认 `apiRef` 固定精确 Revision；代码与测试无需变更，重跑本文件命令后可将门禁转 Done。
2. 维持 ADR-038：移除 `apiRef` 绑定及对应集成断言，回到 `inconsistent` 拒绝；需修改 P6-T005 规格/证据并重跑 `pnpm test`、`pnpm core:integration`。

## 6. 未覆盖项、风险与遗留

- **Definition owner/team 未落地**：ADR-035 要求 P6-T003 前决策，实际 P6-T003 按“正式 Team 契约未提供（Phase 7 待决）”占位，批准原型该区域未完整实现。属产品/原型保真缺口，不在三项退出标准内，但仍是 Phase 6 的遗留。
- **P6-T003 UI 权限未对真实 Core 实测**：其证据使用 fixture 展示 401/403；真实权限路径由 `core:integration` 覆盖，截图不证明权限。
- **P6-T006 浏览器矩阵有限**：仅 Chromium；Firefox/WebKit、屏幕阅读器、剪贴板权限、受限站点未重新实测。
- **交换计数非确定性**：`api-search-core` 本次 129 次（证据记录 124），`developer-portal-core` 本次 24 次（证据记录 20）；PASS 行集合与断言一致，差异来自构建轮询次数，不改变结论。
- **payload 不可变触发器未被约束脚本直接覆盖**：`scripts/db-constraints.mjs` 未包含 `publication_api_payloads` 的 UPDATE/DELETE 断言；迁移 0034 的触发器存在，旧 Publication 字节不变由集成测试间接覆盖。建议后续补一条约束用例。
- **环境遗留**：`docfabric-p0-t015-*`、`docfabric-p1-t001-*`、`docfabric-p1-t007-*` 等历史一次性容器仍在运行；按用户要求未清理。本轮门禁脚本创建的容器均已自行移除。
- **P5 既有告警**：P6-T005 证据记录的 6 条 `listFaqCategories` 控制台告警来自既有 P5 组件，本门禁未复现/未修复。
- **STATUS.md 非 Phase 6 行陈旧**：Phase 3/4/5 行仍显示未完成，与 registry 的 P3-EXIT/P5-EXIT Done 不一致；不属本任务范围，未修改，建议单独同步。

## 7. 判定

- 退出标准 1：**Pass**
- 退出标准 2：**Pass**
- 退出标准 3：**Pass**
- 门禁整体：**Blocked / 未通过** — 唯一阻塞项为 ADR-038 与 P6-T005 `apiRef` 范围的冻结文档冲突，需用户决策修订方向。
- 复核：**自审，非独立审查**。
- 未 push / 未 merge / 未部署。
