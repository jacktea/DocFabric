# P4-T004 — 自审记录

- Date: 2026-11-06
- Reviewer: ZCode (deepseek-v4.1-flash)，**自审，非独立审查**
- Baseline: `codex/phase-4-search` @ `6597103`；交付工作区未提交
- Scope: P4-T004 读者 Publication 索引与切换（读者契约 additive `indexId`、Worker 消费者、按站点重建、真实栈证据）

## 复核范围

1. 逐文件复核实际 diff（`git status` / `git diff --stat`）：读者 Schema/manifest/cases、ADR-030、Node 校验器与测试、`backend/internal/search/reader_*`、`meili.go` 读者操作、`worker/reader_projection.go`、`worker/search_projection.go` 路由、`cmd/worker/main.go`、`cmd/reader-search-rebuild`、`scripts/reader-search-core.mjs`、Issue/registry/STATUS/evidence/handoff。
2. 复核产品语义：读者文档无 Space/Project/编校态/WorkingCopy/权限字段；候选事件零写入；仅激活/回滚/停用触发；入口 gate 使用 `serving_state='serving'`；切换先整 family 写入再删其他 family；失败保留旧 family。
3. 复核契约：OpenAPI 未变（0.29.0/90/58）；迁移未新增（27 份/71 表）；读者 `documentKey` 字节不变，`indexId` 为可选 canonical 双射；manifest 读者投递事实与 query 仍留 P4-T005。
4. 复核故障路径：未知 kind 诚实失败；gate 半成立失败不删除；引擎故障重试/死信；inbox 复用与写序；重复/乱序事件重读当前 head。
5. 复核证据：`P4-T004-audit.mjs` 认领前后均 exit 0；历史 P4-T003 审计 exit 1 如实入账；根门禁、smoke、core:integration、真实读者栈与管理端回归全部 exit 0。

## 复核发现与处理

| # | 发现 | 处理 |
| --- | --- | --- |
| F1 | `DELETE /indexes/{uid}/documents` 携带 filter body 在 Meilisearch v1.55 会忽略 filter 并删除全部文档；读者切换首次真实运行即触发，既有管理端 `DeleteAdminDocumentFamily` 同一写法是未触发的潜在缺陷。 | 读者两个 filter 删除与管理端防御路径统一改为 `POST /documents/delete`；管理端真实栈回归 PASS；证据已登记。 |
| F2 | 激活 add 与 delete-others 之间索引可能短暂存在两个 publication family。 | 无查询入口，且 P4-T005 必须按 DB 当前 head 过滤；写入/删除顺序保证“新 family 先完整可用，旧 family 后整体移除”。已在 evidence/ADR 明确该窗口与查询期责任，未声称查询期已验证。 |
| F3 | gate 半成立（有 publication 无合法 head、Publication 行缺失）时若静默删除，会把数据损坏伪装成“站点已停用”。 | `LoadServingPublication` 返回错误，事件重试/死信，索引保持原状；仅 `serving_state='deactivated'`/无 head 才删除。 |
| F4 | `target.id` 是激活/回滚/停用记录 id，不是 site id；若直接按 site id 解析会全部失败或错配。 | 三表 `UNION ALL` 定位并校验事件 `projectId`，然后重读当前 head；乱序/重复事件收敛。 |
| F5 | `serving_state='active'` 合同旧文与实际枚举不符。 | manifest/ADR 更正为 `'serving'`，Node/Go 双端断言禁止回退。 |
| F6 | 新脚本 `tsc checkJs` 隐式 any 与 prettier 格式。 | 加 `ReaderIndexDocument` typedef 与内联 JSDoc，未使用 `@ts-nocheck`；prettier 格式化后 lint exit 0。 |
| F7 | 集成脚本 `docker start` 后宿主端口变化、`expectedApprovedRevision:0`、`hide` 策略携带 `fallbackLocale`、断言提前消费 body。 | 均为测试工具问题；按真实 API/容器行为修正并重跑全绿，产品代码不受影响。 |

## 复核结论

- 交付范围内无未说明的契约变更；无新增迁移/OpenAPI/事件；管理端功能经真实栈回归未破坏。
- AC1、AC2 由真实栈运行证明；AC3 的记录完整，未验证项已如实列出。
- 固定审计在 Review 状态 exit 0；历史审计失败已双录且未放宽。
- 未执行 commit/push/merge/deploy；未启动 P4-T005 及以后。
- 结论：**自审通过（self_review_passed）**。该结论来自同一执行者，不等同独立第三方审查。
