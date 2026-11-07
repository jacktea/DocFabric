# P6-T001 — 自审记录（非独立审查）

- 日期：2026-11-07
- Reviewer：Codex（DeepSeek-V4.1-Flash，与实现同一执行者；**无第二执行者，因此是自审而非独立审查**）
- 复核对象：`codex/phase-6-developer-portal` 工作树（基线 `bfb5be6` + 本项未提交交付）

## 复核范围

- 契约：OpenAPI 0.36.0（75 路径 / 116 操作）、cases 362、protocol 870、事件 39 来源 / 52 写操作、两份搜索投影 manifest。
- 迁移：`0032_api_definitions.sql` 的表/约束/四个触发器；`db:smoke` 与 `db:constraints` 的 fresh/upgrade 双路径。
- 后端：Definition CRUD/归档/幂等/ETag/权限/cursor、Revision 读取形状、Outbox+审计、跨 Project 与 Organization-only 拒绝。
- 边界：P6-T002 导入与验证计算、P6-T003 UI、P6-T005 发布均未越界实现。
- 记录：Issue Execution Record、registry、STATUS、ADR-035、证据与命令台账。

## 通过项（复核后确认）

1. **语义正确**：API 版本只存于 Revision；无版本注册表；Definition 无 `published`/审批字段；省略适用版本得到 `[]` 且不读取 Project 默认值（不违反冻结规则 8）。
2. **不可变性**：Revision UPDATE/DELETE 被 DB 触发器拒绝；`revision_no` 跳号被拒绝；归档后写与 Project 归档写均被拒，读取保留。
3. **权限**：创建/更新/归档要求 `edit`，reviewer 可写、viewer 403、匿名 401；非成员与跨 Project 统一 404，不泄露 slug/标题。
4. **并发与幂等**：`PATCH` 428/412；创建/归档 24h key 精确重放（两个 Router 实例逐字节一致）；cursor 绑定 principal/limit/filter/权限代次，跨 filter 复用 400。
5. **契约一致**：7 个操作全部进入 OpenAPI、codegen 与 protocol fixture；`core:integration` 116 操作全覆盖、2284 真实响应通过正式 Schema/头部校验；事件 39 kinds / 52 ops 与 schema 条件分支一致。
6. **隔离不降级**：`api_definition` 在两套搜索投影中为 `irrelevant`，未把 API 内容写入任何索引或读者面。
7. **记录诚实**：7 类实现期真实失败、worker smoke 一次挂起、owner/team 未决与所有未验证项均登记；未把 mock 或 fixture 说成业务集成。

## 复核中发现并已修正

- 列表分页 scope 误写入 `core_id` 列导致 500（改为独立 text scope）。
- reviewer 复用 editor ETag 的 412 语义（ETag 含 `authorization`）——测试改为同 principal 取 ETag，并保留旧 ETag 412 断言。
- OpenAPI 遗漏 `updateApiDefinition` 的 428 与 `getApiDefinitionRevision` 的 422，protocol 计数与迁移清单断言未同步。
- 基线锁文件 prettier 漂移以机械格式化修复，解析等价性已验证。

## 结论

- 范围内实现、验证与证据齐全；**self_review_passed（自审）**。
- 标记 Done，但不表述为独立审查；不 push / merge / deploy；P6-T002 仍需独立 Refinement，不自动执行。
