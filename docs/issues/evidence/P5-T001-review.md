# P5-T001 自审记录

- 审查性质：**自审（同一执行模型 Codex），非独立审查**；无第二执行者。
- 审查对象：`codex/phase-5-faq` 工作树相对 `baca0f4` 的全部 P5-T001 交付；证据见 [P5-T001](P5-T001.md)、[台账](P5-T001-commands.json)、`logs/P5-T001/`。
- 结论：**self_review_passed**；范围、契约、业务不变量、失败/权限路径与证据一致，未发现需阻断 Done 的问题。遗留项均已在 Limitations 如实登记。

## 1. 范围核对

- 实现仅覆盖 Issue 指定的 FAQ 内容与编校基础：identity/Locale（`faqs.go`）、WorkingCopy（`faq_working_copies.go`）、不可变 Revision 与 submit/approve/return/archive（`faq_revisions.go`）。
- 未实现 P5-T002 分类/关联文档、P5-T003 UI、P5-T004 发布/读者、P5-T005 索引；FAQ 事件在两个既有搜索投影中显式 `irrelevant`，未越界接线。
- 无新 Space/Collection/Primary 概念；迁移 0029 的 FAQ 表不含 `space_id`。所有写入经 `projectSession` 事务，无独立连接或后台任务。
- 未修改历史 28 份迁移、`api/events/fixtures.json`、`packages/{kdoc,publication}-schema`、历史 fixture 条目（`git diff` 对 cases/protocol 为 0 删除）。

## 2. 契约与架构核对

- OpenAPI 0.31.0：10 个新操作、6 条新路径，仅 additive；历史路径/操作未改，唯一删除行是 `version: 0.30.0 → 0.31.0`。FAQ 409/412 拒绝响应补齐 `Cache-Control`，与既有全部拒绝响应一致（修复首轮生成器 panic，见 §5）。
- `api/events/change.schema.json` 仅枚举与条件约束 additive：5 个 FAQ target kind、5 个 operation；`core_capture_faq_change` 的 envelope 字段与 schema 由 916 条 live 事件全量校验。
- 迁移 0029 为 forward-only；`manifest.json` 追加一项；表 73→82、`z_core_change` 31→36 与 `pg_tables`/`pg_trigger` 实测一致。
- 生成物由 0.31.0 重生成，`pnpm codegen:check` 与 `validate-contracts` 证明可复现；`replay.go` 的手写适配不属于生成面。
- ADR-032 与 PROTOCOL 描述与实现一致：Project 归属、四角色动作、ETag/If-Match、24h 幂等、归档冻结、无发布/索引写入。

## 3. 业务不变量核对（代码 ↔ 证据）

| 不变量                    | 代码位置                                                                         | 证据                                                                   |
| ------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 普通保存零 Revision       | `faq_working_copies.go` 的 `faqWorkingCopy` 只 UPDATE 草稿与 metadata            | `TestFaqIntegration` 保存后 `faq_revisions = 0`                        |
| 批准不发布                | `faq_revisions.go` 的 `faqEditorialAction` 只更新 variant 与 decision            | `publications` 计数不变；FAQ 事件经真实消费者零副作用                  |
| 精确审核目标              | `submit` 固定 `revision`；`approve/return` 要求 `target == review_revision`      | 审核中保存后 rev 1 内容不变；错 target 404；return 需理由               |
| 草稿冲突不覆盖            | 强 If-Match + 显式 `expectedApprovedRevision`；412/409 返回当前草稿/批准基准     | 旧 ETag 412、基准不符 409 均 `FAQ_CONFLICT`                            |
| 不可变历史                | `faq_revisions_immutable`、`faq_editorial_decisions_immutable`、max+1 触发器     | 直接 SQL UPDATE/DELETE 被拒；跳号插入被拒                               |
| 归档终态/冻结             | `faq_archive_guard`（Locale 三表）与 Project `lifecycle` 前置检查               | Locale 归档后写 409；Project 归档后写 409、读 200                      |
| 默认版本 future-only      | `createFaq` 仅在新 identity 缺省时读 `DefaultProductVersionId`                   | 默认后既有 FAQ 仍 `[]`、新 identity 取默认；Locale 必须显式             |
| 幂等与撤权先于 replay     | `faqReplay`/`faqRevisionReplay` 在鉴权与归档检查之后；fingerprint 含 If-Match    | 同 key 重放同体；撤权后同 key 404；并发双进程只产生 1 条 revision       |
| 事件/审计同事务           | `core_capture_faq_change` + `outbox_events`/`core_change_audit`                  | 注入失败后 faq/outbox/audit/replay key 全回滚，同 key 重试成功          |
| Space 不授权/无副本       | 全链路只查 Project 角色；`space_role_grants` 不参与                              | 空间 reviewer 仍 403；同 identity 按 Locale 行存储，无分类/副本         |

## 4. 失败与权限路径核对

- 四角色实测：viewer 写 403；editor 创建/保存/冻结/submit，approve 403；reviewer approve/return；administrator 归档后创建仍拒。匿名 401，跨 Project/org-only 404 同形。
- 失败回滚用真实 DB 触发器注入（非 mock）：500 `INTERNAL_ERROR`，无泄漏；删除触发器后同 key 成功，证明失败不消耗幂等键。
- 并发：两个独立 HTTP 实例共享同一 Idempotency-Key → 两次 201、仅 1 条 Revision。
- 撤权/归档先于 replay 均有真实断言（membership 删除、Project/Locale 归档）。
- 存储面负例：identity 改写、无目标 in_review/approved、FK 悬空、跳号、revision/decision UPDATE/DELETE、两种归档冻结。

## 5. 首轮失败与修复复核

1. **生成器 panic**（`pnpm test`）：FAQ 409/412 响应未声明 headers → 生成裸 body 别名 → spike `populate` 对 `.Body` 反射 panic。修复为“补齐契约头 + `populate` 按响应本身解码”，属契约遗漏修复；重跑 910 exchanges / 101 ops 全绿。未降低交换覆盖。
2. **fixture 格式**（`pnpm lint`）：仅新增条目的短数组展开；Prettier 后对历史条目 0 删除。
3. **计数断言**（`db:smoke`/`db:constraints`）：73/31 → 82/36，并追加 FAQ 表清单与行为块；无既有断言放宽。
4. **registry 噪声**：复原 Prettier 后 diff 仅 3 行语义变更。
5. 首轮失败日志保留在 `logs/P5-T001/`（epoch 命名），台账记录修复后复跑；未把失败日志改写为通过。

## 6. 证据口径核对

- 台账 11 条命令全部 exit 0，cwd 统一为仓库根；Go 版本以显式 PATH 固定 1.25.5（login shell 重排 PATH 已按既有做法规避）。
- `core:integration` 真实栈计数与断言一致：2099 响应 / 101 操作 / 916 事件 / 36 来源 / 45 写操作 / 82 manifest / 66 search-joint；`TestFaqIntegration` PASS。
- 测试断言业务结果与数据库副作用，不是重复实现：历史不可变、发布计数、默认值隔离、事件消费者副作用均由独立 SQL/HTTP 观察。
- 未以截图、mock、目录或静态原型替代验收；本项无 UI 交付。

## 7. 残留风险与判断

- 无独立审查；自审可能遗漏视角（已注明）。
- FAQ 列表/Revision 列表 cursor 快照只实测过滤与复用路径，未单独压测；与既有同构，风险低。
- 事件 schema 的 FAQ 条件约束由 live 事件与 fixtures 双向覆盖，但未来若增加 action 类型需同步 schema（当前 action 枚举由 DB CHECK 限制为四值）。
- 结论：交付满足 P5-T001 验收与仓库规则，可标记 **Done / self_review_passed（自审）**；P5-T002 仍未启动。
