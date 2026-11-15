# P8-T003 — 自审记录

- Date: 2026-11-15
- Reviewer: ZCode (deepseek-v4.1-flash) — **自审**，无第二执行者；不声称独立审查
- Scope: P8-T003「治理列表、详情与发起复核」

## 复核范围

1. **规格与依赖**：P4-EXIT / P8-T001 / P8-T002 `Done / self_review_passed` 证据已读；P8-T003 由 outline 细化为 execution；registry 状态 In Progress、Owner、baseline 与依赖一致；未把 Planned/Deferred 当授权。
2. **契约**：`api/openapi.yaml` 0.55.0 / 167 操作；新增 `listProjectGovernance` 与 `ProjectGovernance` / `GovernanceSummary` / `GovernanceDocument` / `GovernanceSort`；cases 514 / protocol 1183；生成物由 `pnpm codegen` 生成，未手写；route inventory、list-order 语义例外、invalid cursor fixture 与 422/400 错误样例均通过正式校验。
3. **迁移与数据**：0043 仅新增 `project_governance_snapshots`，字段含 principal/project/scope/limit/permission_generation/items/summary/evaluated_on/total/page_offset/expires_at 与到期索引；db:smoke 43/114 与 db:constraints 通过；无治理结果表、无事件、无调度。
4. **服务端**：
   - 可见性沿用 `documentRow.role()`；隐藏 Document/Space 不进入 items、summary 或 total；spaceId 走 `loadSpace` 同形 404；owner/issue/sort/limit 422；未知/重复 query 400。
   - summary 分母、`affectedDocuments` 去重、`issues` 四项求和、引用计数分离；过滤不改变 summary；`total` 为过滤完整数。
   - urgency 同级日期比较中“空日期在后”与 review/expiration 排序的空值在后的规则一致；deterministic documentId tie-break。
   - 健康聚合复用 P8-T002 `healthResolver` / 当前上下文，外链只 unverified；未读取 Publication 快照。
   - cursor 快照读取先于重新派生；校验 principal/project/scope/limit/generation；保存原始 evaluated_on；无越权复用。
   - 读取前后无 Core 事件、Revision、editorial metadata 或 Publication 变化；归档可读。
5. **管理端**：
   - 总览入口为真实 summary 读取，失败省略计数但不阻塞入口；demo 保留 `demo=fixture`。
   - Dashboard 四卡/完整分母说明/五类过滤/快捷筛选/排序/分页/空错加载；详情按 P8-T002 context 分组并可定位 blockId；发起复核进入既有确认框，未自动提交。
   - 键盘（快捷筛选 Enter）、`aria-expanded`、390px 无横向溢出；Escape/焦点由既有 EditorDialog 提供。
6. **验证与证据**：根六项、db 两项、server/worker smoke、真实 Core 3005 响应 / 167 操作 / 1121 事件、admin 459 测试、Chromium 6 张截图与命令台账已登记；失败与未验证项如实记录。

## 自审发现并修正

| 问题 | 修正 |
|---|---|
| `listProjectGovernance` 初版按 `getProjectGovernance` 命名，400 `INVALID_CURSOR` 被协议校验判为“cursor error on non-list” | 改为 `listProjectGovernance`，与列表 cursor 语义一致；同步生成物/路由/测试 |
| 生成 fixture 的 `audience` 写成小写 `internal`，不符合封闭枚举 | 改为 `Internal` |
| 协议校验对列表 item 强制 documentId 升序，与 urgency/date 排序冲突 | 按 `queryAssets` 先例为 `listProjectGovernance` 增加显式排序例外，保留真实确定性 tie-break |
| 治理 fixture 与真实栈测试对 `urgency` 同级空日期的比较方向不一致（空字符串会排在日期前） | 服务端与前端模型统一改为“空日期在后” |
| 集成测试直接插入 approved 变体后再插入 Revision，触发 FK；直接插入 approved 但无 Revision，触发 check 约束 | 改为先插入 draft 变体/WorkingCopy/Revision，再在同一 UPDATE 中设置 state + approved_revision |
| 集成测试把 seed 后的 `metadata_version` 当作 `gvlm1`，但既有 editorial-context 触发器会轮换 | 在 seed 后读取 baseline，再断言读取治理清单不改变它 |
| 集成测试 ID 前缀与既有 P8-T001 测试冲突（organizations/duplicate） | 统一改为 `gvl*` 前缀 |
| `core-integration` 白名单未包含 `TestProjectGovernanceIntegration` | 加入 `ProjectGovernance` 到 `-run` 正则 |
| 迁移/表计数硬编码 42/113 | db-smoke/db-constraints/db-migrate.test 更新为 43/114，并登记新表 |
| Node strip-only 不支持 TypeScript 参数属性 | `HttpGovernanceService`/`FixtureGovernanceService` 改为显式字段 |
| 总览入口在 demo 下丢失 `demo=fixture`，点击后走真实 HTTP 而失败 | 入口显式保留 demo 参数 |
| 既有总览不变量测试仍把“治理问题”当作禁用文案 | 更新为“入口真实读取且非硬编码计数”的正向断言 |
| OpenAPI Prettier 后生成物与 codegen check 漂移 | 重新 `pnpm codegen`，validate/codegen check 恢复通过 |

## 遗留风险 / 未验证

- 无独立审查；无真实 Core 浏览器走查（服务端为真实集成，UI 为 fixture）。
- 非 Chromium、屏幕阅读器、触屏未验证。
- 每次无 cursor 请求会派生所有可见 Document 的当前健康，未做大数据量/延迟压测。
- 行级“发起复核”使用首个未归档变体；多语言需在详情内按变体发起。
- 外链只标记 unverified，不做联网探测（P8-T002 冻结语义）。
