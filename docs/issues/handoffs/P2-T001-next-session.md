# 下一会话提示词 — P2-T001（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T001 — KDoc ↔ Tiptap Adapter**。
本提示词在用户授权后执行；一次只完成 `P2-T001` 一项任务，不自动遍历 Phase 2 Backlog，不推送、合并或部署，不调用外部执行模型。
保护全部已有提交、历史证据、契约与 15 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（重点 Phase 2 与第 4 节 KDoc 原则）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p0-exit` 与 `#p1-exit`。
2. 读取 `docs/issues/phase-2/README.md`、`docs/issues/phase-2/P2-T001.md`、`packages/kdoc-tiptap/README.md`、`packages/kdoc-schema/README.md`、`packages/kdoc-schema/schema.json`、`packages/kdoc-schema/fixtures/cases.json`、`docs/adr/ADR-001-kdoc-canonical-ast.md`、`docs/adr/ADR-003-snippet-asset-version-pinning.md`。
3. 读取最终设计决定 `docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`、选定原型索引 `docs/design/REVIEW-INDEX.md`、状态矩阵 `docs/design/STATE-ACCEPTANCE-MATRIX.md` 及文档编辑器基准 `docs/design/screens/document-editor-v2.md`（关联原型 ID `2a1a373c9e1b44b6a5c595b7ebe21bdc`）。
4. 先现场检查 Git 状态、固定实际开工 HEAD，并复跑上一轮 `P1-EXIT` 固定基线审计（确认退出码 0；不在本任务修改后重跑或改写旧审计）：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P1-EXIT-audit.mjs
```

注意：需要确定 Phase 2 使用的工作分支（沿用当前已授权分支或按 `AGENTS.md` 默认 `codex/` 前缀新建 Phase 2 分支，以用户授权与现场分支状态为准；`main`/`origin/main`/`codex/p0-t001-workspace` 仍为 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`）。

## 规格细化与执行边界（Outline → Execution）

当前 `P2-T001` 在 `registry.json` 中为 `status: "Planned"`、`specification: "outline"`、`owner: null`；同时 `P2-T002`（依赖 `P1-EXIT`）前置也已满足，但本会话只认领并执行 `P2-T001`。

开工前必须先完成 `P2-T001.md#refinement-before-ready`：

1. 核对 `P0-EXIT` 与 `P1-EXIT` Done 证据，依据正式 `packages/kdoc-schema/schema.json`（30 种块/内联节点、7 种 Marks、稳定块 ID、严格属性集合）补齐 `packages/kdoc-tiptap` 的包结构、导出接口、双向转换与诊断契约、测试场景与根工具链（`scripts/toolchain.mjs`）接入方式。
2. 将 `P2-T001` 的 `specification` 从 `outline` 更新为 `execution`，勾选 `Refinement Before Ready`，经复核后才可将状态从 `Planned` 转为 `Ready → In Progress` 并登记 `owner` 与实际基线。

必须保持的核心语义：

- KDoc V1 是唯一持久领域格式；Tiptap JSON 只在编辑器内存态使用，通过 `packages/kdoc-tiptap` 双向转换，绝不把 Tiptap JSON 直接当作持久领域格式或写入 API。
- 往返转换（KDoc → Tiptap → KDoc）必须无损保留正文语义、全部块级节点的稳定 `id`、Marks/属性顺序与结构：
  - `snippetRef` 保留精确整数 `revision` 与 `snippetId`（无 `latest`、无调用方批准声明）；
  - `image` 保留 `assetId` 与可选 `altText` 覆写（区分省略、空字符串覆写与精确文本覆写；不发明 KDoc `version` 字段或固化存储 URL）；
  - `documentRef`、`apiRef`、`embed`（白名单 provider + resourceId）及 `callout`/`steps`/`table`/`taskList`/`codeBlock` 等全部 30 类节点与 7 类 Marks 语义保持一致。
- 非法或未知 Tiptap 节点/Mark/属性必须 fail-closed 并输出可定位诊断，禁止放行任意 HTML 或 `javascript:`/协议相对链接。
- 不实现 Phase 9（Yjs 实时协同 / AI 写作），不越界实现 `P2-T002`～`P2-T015` 的完整页面或自动保存。

## 验证、审查与本地交付

1. 在仓库根目录 `/Users/xiaogang/github/jacktea/DocFabric` 执行并记录实际 cwd、命令、退出码与结果：
   - `pnpm toolchain:check`
   - `pnpm lint`
   - `pnpm test`
   - `pnpm build`
   - `pnpm validate-contracts`
   - `pnpm codegen:check`
     以及 `packages/kdoc-tiptap` 自身的往返转换、稳定 ID、引用保留与非法节点诊断测试。
2. 建立固定本轮开工 HEAD 的 `docs/issues/evidence/P2-T001-audit.mjs`、`docs/issues/evidence/P2-T001.md` 与 `docs/issues/evidence/P2-T001-commands.json`，保护全部历史文件、15 份迁移、93 个其他 Issue 与 9 个 Gate。
3. 完成实现与验证后先标记 `Review` 并做本地候选提交，再执行单独自审（注明“自审，非独立审查”）或独立复核；通过后才更新为 `Done`，同步 `P2-T001.md`、`registry.json`、`STATUS.md`、`README.md` 与 `docs/issues/phase-2/README.md`，并仅准备下一候选任务（如 `P2-T002`）的可复制新会话提示词，不自动认领或执行。
