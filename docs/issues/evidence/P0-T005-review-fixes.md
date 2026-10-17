# P0-T005 — 评审修正与复核

- Date / Owner: 2026-10-17，Codex（GPT-6）。用户授权修正两项 P2，并按需更新 P0-T006 交接。
- Actual cwd: `/Users/xiaogang/github/jacktea/DocFabric`。
- Baseline: 干净的 `codex/p0-t001-workspace@f7fb9b980c80c833a11cfcdfb99ec4fe5caa506d`。
- State: Done → In Progress → Review → 单独自审通过 → Done。修正与自审为同一模型，**自审，非独立审查**。
- Delivery SHA: 用 `git log -1 --format='%H %s' -- docs/issues/evidence/P0-T005-review-fixes.md` 定位本地修正提交，避免在提交内嵌自身 SHA。

## 问题与修正

1. TS 对 additionalProperties 的字段名直接拼接，`x/y`、`x~y` 返回错误的 JSON Pointer。现在按先 `~ → ~0`、再 `/ → ~1` 的顺序编码，与 Go 保持一致；根及嵌套错误均覆盖。
2. TS 使用 UTF-16 字符串比较，Go 使用 UTF-8 字节比较；数字 token 的 `01` / `1` 同值比较无确定次序，数字转换还可能丢精度或溢出。现在双方都使用确定的全序：数字 token 优先，去前导零后按数字位数及数字串比较；同值按原 token 的 UTF-8 字节排序；其他 token 按 UTF-8 字节排序；短路径前缀优先。数字与非数字分组避免混排时比较关系不传递。TS 的 code/message 次序也使用 UTF-8，与 Go 一致。

实现：[TS validator](../../../scripts/kdoc-validator.mjs)、[Go validator](../../../backend/internal/kdoc/kdoc.go)。正式 Schema、接受/拒绝规则、两层校验及重复块 ID 语义不变；无依赖变化，无架构决策变化。

## 共享回归

在 [cases.json](../../../packages/kdoc-schema/fixtures/cases.json) 增加三个精确 invalid/issue 用例，原 46 条保留，当前为 49 条：

- [Pointer](../../../packages/kdoc-schema/fixtures/cases/invalid-extra-property-pointer.json)：`/x~0y`、`/x~1y`、`/content/0/nested~1~01`。
- [Unicode 排序](../../../packages/kdoc-schema/fixtures/cases/invalid-extra-property-unicode-order.json)：U+E000 排在 U+10000 之前，双方按 UTF-8 比较。
- [数字排序](../../../packages/kdoc-schema/fixtures/cases/invalid-extra-property-numeric-order.json)：`0/00`、`01/1`、`2/10`，超出 JS 精确整数及 Go int64 的相邻数值，以及 `1a` 与数字 token 的混排。

这些文件通过既有 Node/Go 参数化测试及 TS→Go 精确 issues 比较共同执行，未增加重复实现的测试代码。审计同步认领修正证据、Owner 并保护新增 fixture 登记。

## 实际验证

命令、实际 cwd、退出码及摘要见 [修正命令记录](P0-T005-review-fixes-commands.json)。原始交付记录仍保留于 [P0-T005-commands.json](P0-T005-commands.json)。

- 新 fixture 加入后、实现修正前：仓库根 `node --test scripts/kdoc-validator.test.mjs` exit 1，明确出现 pointer fixture 的错误路径断言失败；作为修复前失败证据。
- 修正后同一定向测试 exit 0，8/8 通过，包含 Go 逐条比较。
- `backend/` 下 `go test ./...` exit 0。
- 仓库根 `pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts` 全部 exit 0；Node 24/24，Go 测试通过；共享矩阵 49 条一致；build 为真实 backend 编译。
- 仓库根 `node docs/issues/evidence/P0-T005-audit.mjs` exit 0，其他 93 个 Issue、9 个 Gate 与 Epic 不变。
- 自审补充：对含特殊字符、Unicode、前导零、大整数和非数字字段的输入执行 60 组固定种子字段重排，所有结果均与固定的精确路径顺序一致，exit 0；执行代码记录在命令证据中。
- 自审核对 Schema diff 为 0、两端比较器、三份 fixture 的固定期望、范围与文档链接。最后状态/证据更新后的审计和 `git diff --check` 结果追加于命令记录。

本轮未出现非预期测试失败；初次红色回归 exit 1 是预期失败。前次评审的大范围变异探索曾超时，未用于本次通过判断。

## 交接与边界

[Issue Execution Record](../phase-0/P0-T005.md)、registry、STATUS、KDoc README 与 [P0-T006 下一会话提示词](../handoffs/P0-T006-next-session.md) 已同步；交接补充首次交付 SHA、修正证据、49 条矩阵及排序/转义规则。P0-T006 保持 Planned，仅准备提示词，未执行。

实体存在、审批、权限、跨保存 ID 稳定性、Adapter 往返、发布资格、消费者资源上限仍不属于本轮验证；P0-EXIT 未放行。本轮仅准备本地修正提交，未推送、发布、部署或调用外部执行模型。
