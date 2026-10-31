# P4-T001 自审记录（自审，非独立审查）

- Reviewer: Lead (deepseek-v4.1-flash)（同一执行模型单独自审；本会话无第二执行者，**不声称独立审查**）
- Candidate: `a29cd19`（实现 + 自审记录 + 证据同一本地提交；本项为纯合同交付，实现与自审在同一会话连续完成，未拆成"实现提交 → 自审提交"两步。范围/差异/证据/依赖均在提交前逐项复核，Review→Done 的判定顺序未被跳过）
- Baseline: `ff59180`；复核日期 2026-10-31

## 复核范围

1. `git status` / `git diff` 逐文件核对：新增 20 个文件（ADR、契约包 17 个、校验器与单测、证据 4 件、交接 1 件）+ 修改 8 个文件（toolchain 两个、ADR 索引、DEPENDENCIES、phase-4 两个、registry、STATUS）；契约面（OpenAPI/fixtures/events/migration manifest/KDoc/Publication Schema）逐字节等于基线。
2. 验收标准四条逐条对照（[证据](P4-T001.md)）：管理四态、读者只接受 Active Publication、浏览器禁直连 + 重建 locator、记录完整性。
3. 断言质量审查：是否弱化（如 `!= 200 && != 201` 之类）、是否存在因判别顺序而永不可达的检查、是否存在"目录豁免/静默跳过"路径。
4. 合同自洽性：manifest 声明 vs 两个 Schema vs 校验器实现 vs 用例 vs README/ADR 文字是否一致（尤其字段名、键段数、事件角色、重建表）。
5. 历史保护：其他 101 个 Issue、9 个 Gate、26 份迁移、89 个 OpenAPI 操作、全部既有 fixture 是否零改动。
6. 台账完整性：每条记录 cwd、命令、退出码、日志路径是否真实对应实际文件；失败轮是否如实保留。

## 发现与处置（自审期实际发现 6 项，全部已修复并复验）

1. **F1 死代码检查（严重性：中）**：校验器原本在 Schema 已用 `pattern` 固定 `adm:`/`rdr:` 前缀与段数之后，又检查"命名空间不符""段数不符"——这两条**永远不可达**，属伪装成校验的死代码。移除，并把该规则的正向责任交回 Schema pattern；单测改为断言 `must match pattern`（4 个反例：错命名空间 ×2、错段数 ×2）。
2. **F2 跨投影诊断噪声（严重性：中）**：最初把管理文档交给读者 Schema 时返回 13+ 条互不相关的结构错误（缺 6 个必需字段 + 9 个未认领字段 + pattern），隔离问题被淹没。改为把 `projection` 提升为**精确判别器**：只返回一条 `document declares projection 'admin' but is validated as 'reader'`。这更准确表达"跨索引投递"这一违约，也让 fixture 期望值稳定。
3. **F3 计数重复自增（严重性：低）**：`count[projection]++` 在判别器分支与主体分支各一次，导致矩阵计数 13/10 而非 7/6，`runMatrix` 的计数断言失败。收敛为唯一自增点。
4. **F4 test 断言与实际行为不符（严重性：低，2 处）**：其一，派发断言用 `steps.at(-1)`，但新校验器派发在 OpenAPI 校验器之前，位置不是末尾——改为 `some(...)` 精确匹配命令/参数/cwd；其二，回退语义测试把 `actualLocale` 与 `localeFallback` 组合构造错（改了 actualLocale 却不改 locale，导致两次都合法），改为两侧独立验证（已翻译不得声称回退 / 真实回退不得呈现为已翻译）。
5. **F5 registry 整体重排（严重性：中）**：首次用 `json.dump` 写回 registry，产生 690 行 diff（全部格式重排），会污染审计与历史对比。还原后用最小文本替换，最终 diff 仅 6 增 6 删；并加审计断言"其他 101 Issue 与 9 Gate 逐字段不变"防复发。
6. **F6 证据数字与审计断言不一致（严重性：低）**：审计要求证据文本含 `26 份`，而证据原文只写"26 迁移"；审计先失败（exit 1），补正证据措辞后通过。这条失败本身如实保留在台账（160 轮）与日志。

## 断言强度抽查（确认未弱化）

- 读者文档禁止字段：对 `editorialState`/`workingCopyVersion`/`spaceId`/`projectId` **逐一**断言 `additionalProperties: false` 生效，而非只测一个代表。
- 编校态约束：`in_review`/`approved` 缺目标指针各一条独立用例，且断言"只有这一个诊断"（`deepEqual` 单元素），避免被其他错误掩盖。
- 边界值：revision `0`、`9007199254740992`、`1.5`、`"4"` 四种都是 invalid，最大合法值 `9007199254740991` valid；空标题 invalid、空正文 valid（区分两者）。
- 事件分类：断言两侧分类键集合**等于** Core Events V1 的 31 个 kind（`deepEqual` 排序后数组），不是"至少包含"；并断言非触发 kind 不得声明 `operations`（`permission` 限 `permissions-update`）——防止消费方从未声明的操作反推触发。
- 重建表：逐项与 `CREATE TABLE` 正则抽取比对（不是硬编码白名单），表名漂移会失败；`neverReads` 也做存在性校验，防止写错表名"看起来有效"。
- fixture 完整性：`runMatrix` 会**拒绝未注册的 fixture 文件**，并有单测用临时目录验证该失败路径；另有单测枚举契约包内全部文件，确认没有未认领内容。
- 浏览器隔离：真实扫描 `apps/`、`packages/`，实测 0 违规；这不是"跳过"，因为扫描目录存在且非空。
- 输入不可变：矩阵与边界测试都对 `JSON.stringify` 前后比对。

## 未发现问题的抽查项（记录口径）

- ADR-030 与 README 都明确写"未交付索引/查询/消费者"，未把 `validate-contracts` 通过表述为搜索可用。
- 依赖补充 `P3-EXIT` 已在证据偏差 1 与 DEPENDENCIES 中说明理由（读者侧真源来自 P3-EXIT 语义），非静默改动。
- 未新增 OpenAPI 占位操作：合同显式 `httpContract: "not-delivered-in-p4-t001"`，避免制造 P4-T003/T005 已交付的假象。
- 读者文档不含 `spaceId`（Manifest 有）：理由写在 ADR 与 README（避免"Space 是否参与读者授权"的歧义），非遗漏。
- `core:integration`/四 smoke 的证明力在证据中限定为"既有业务未回归"，没有被当作搜索验收。
- P3-EXIT 固定审计在交付后失败属预期（Gate 审计冻结在其阶段基线），已在台账与日志中注明原因，且本项有自己的冻结审计 `P4-T001-audit.mjs` exit 0。

## 复验（修复后，最终轮）

- `pnpm lint` exit 0（首轮因新 README 格式失败，已修正并复跑）。
- `pnpm test` exit 0（scripts 77/77 含新契约 17 条；admin-web 227/227；site-renderer 22/22）。
- `pnpm validate-contracts` exit 0，真实执行新校验器并输出 `coreKinds:31 / coreOperations:40 / violations:0 / matrix:13`。
- `pnpm build`、`pnpm codegen:check`、四 smoke、`pnpm core:integration` 全部 exit 0。
- `node docs/issues/evidence/P4-T001-audit.mjs` exit 0（29 changed / 1674 protected / 101 其他 Issue / 9 Gate / 26 迁移 / 89 操作 / 57 路径 / 17 台账条目）。

## 结论

自审通过：6 项自审期发现（含 2 项中等级别的死代码与诊断噪声、1 项注册表格式污染）已全部修复并复验；范围、证据、依赖与历史保护复核无其他问题。

**本记录为同一执行模型的单独自审，不是独立审查。** 建议后续由另一执行模型对 ADR-030 与契约包的字段取舍做一次独立复核，特别是"读者文档不含 spaceId""权限事件不触发重索引"两项设计判断。
