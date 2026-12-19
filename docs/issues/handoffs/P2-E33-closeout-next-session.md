# P2-E33 批次收口交接 — DocFabric 原生无损导入导出格式（`.dfpkg`）全闭环验收

- 生成时间：2026-12-19
- 已完成任务：`P2-T152`～`P2-T157` 全部 **Done / `self_review_passed`**（单模型自审，无独立第二执行者审查）
  - [`P2-T152`](../phase-2/P2-T152.md)（契约底座：`packages/package-schema`、OpenAPI `0.105.0`、迁移 `0014`）
  - [`P2-T153`](../phase-2/P2-T153.md)（纯 Go `.dfpkg` 流式编解码与引用重映射内核）
  - [`P2-T154`](../phase-2/P2-T154.md)（Core 单文档同步导出 + Worker Space/子树异步导出）
  - [`P2-T155`](../phase-2/P2-T155.md)（Core/Worker 原生包预检、单文档覆盖、已有/新建 Space 原子导入）
  - [`P2-T156`](../phase-2/P2-T156.md)（Admin-Web 五大入口 + `docfabric` CLI 原生子命令）
  - [`P2-T157`](../phase-2/P2-T157.md)（全闭环真实隔离栈联合验收 + `0013→0014` 升级演练）
- 分支与基线：`codex/p2-t152-native-package-contracts`（包含 `P2-T152`～`P2-T157` 本地提交；基线 `e94fbcd6`，**未执行 `git push`、合并主干、打 tag 或发布**）
- 下一动作：`P2-E33` 批次已全部收口，无剩余 `Planned` / `Ready` / `In Progress` 条目；后续方向（分支合并/push 评估、新批次立项等）等待用户明确调度，不自动开启新任务。

---

## 1. 批次进度摘要

1. **契约与迁移（`P2-T152`）**：OpenAPI `0.105.0`（297 operations）、独立 `packages/package-schema/`（5 份 JSON Schema + 33 条正反例 fixtures + TS/Go 校验器）与只改约束的前向迁移 `0014_native_package_transfer_jobs.sql`，保持 14 迁移 / 149 表 / 42 `z_core_change` 触发器。
2. **纯 Go 编解码与重映射（`P2-T153`）**：`backend/internal/transfer/nativepkg/` 流式 ZIP Writer/Reader、安全膨胀比/规模/路径/SHA-256 校验、slug 避让、KDoc 引用重映射、断链降级与 Snippet 内联展开。
3. **导出链路（`P2-T154`）**：单文档同步 `POST /documents/{id}/export`（`format=native_package`）与 Space/子树异步 `export_space_native`；零泄露裁剪、approved 过滤保留空目录骨架、精确 drawing/snippet 依赖收集与流式 RustFS 读取。
4. **导入链路（`P2-T155`）**：Project 级新建 Space、已有 Space（含单文档兼容）、单文档多语种覆盖（强 `If-Match` + `selectedLocales`）统一预检/提交；三阶段 All-or-Nothing + 失败补偿清理；Editor 禁批 Snippet 与显式 `inline_expand` 守卫。
5. **Admin Web 与 CLI（`P2-T156`）**：`DocumentExportMenu`、`ImportOverwriteModal`、`ExportSpaceModal`、`ImportSpaceWizardModal`、`SpaceListView`/`ImportNewSpaceModal` 五大入口与 `TransferJobsDrawer`；`docfabric doc/space export|import` 纯 Go 标准库流式 `.dfpkg` 子命令（`--wait`/`--yes`/退出码 `0..6`）。
6. **全闭环联合验收（`P2-T157`）**：
   - 真实隔离全栈（一次性 PostgreSQL 17.2 + RustFS + Meilisearch v1.55 + 真实 Go `server`/`worker` + 内嵌生产 `admin-web` + Playwright Chromium + `@axe-core/playwright` + `docfabric` CLI）连续两轮 `round-1` + `round-2` 全绿：每轮 `25/25` checks、合计 `50`、`0 fail / 0 unverified / 0 pageerror`，所有弹窗/抽屉 axe 0 critical/serious；
   - 空库 `0001..0014`（14 迁移 / 149 表 / 42 触发器 / 幂等重放）与存量 `0013→0014`（升级前后全部既有表逐表行多重集摘要一致、6 条历史 `document_transfer_jobs` 零丢失、新约束正反例与幂等重放通过）；
   - 全 23 类 KDoc Block / 4 Inline / 9 Mark / 嵌套容器 / 复杂表格 / 多语种 / Folder labels / 图片与 PDF·JSON 附件 / 精确 drawing v2 与 snippet rev2 / 互链引用 / 治理元数据 / 封面图跨项目往返，79 个 Block/节点 ID 逐一保留，Asset/Drawing 字节 SHA-256 实测一致，导入后可再次保存并完成修订冻结、提审与批准；
   - 覆盖子树重根、已有 Space 导入资源去重（5 assets / 1 drawing / 1 snippet 全复用）与 slug `-2` 避让、approved 过滤与空目录骨架、单文档多语种 `selectedLocales` 覆盖与 `428/412`、Space 包 `422 INVALID_PACKAGE_KIND`、五类断链/owner 告警、Viewer/Editor 权限与零泄露、Editor 缺 Snippet `403`/`inline_expand`、归档导出允许/导入 `409`、篡改包 `422`、事务失败零残留与 RustFS 对象清理、CLI 往返；
   - 验收暴露并修复两处真实 Admin Web 无障碍缺陷（`ImportWarningsPanel` 告警/图片滚动列表及 `ImportSpaceWizardModal` 目录树滚动区 `scrollable-region-focusable`；`TransferJobsDrawer` 删除按钮 `label-content-name-mismatch`）并补齐回归测试；
   - 根级门禁：`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`（297/297 零豁免）、`test`、`build`、`workspace lint`、`architecture-invariants` 全部退出码 `0`；根 `pnpm lint` 唯一失败项为按要求保留未触碰的既有他人未提交 `backend/internal/transfer/markdown/parse.go` 的 `gofmt -l`。

---

## 2. 关键代码、契约与证据锚点

| 锚点 | 说明 |
| :--- | :--- |
| [`docs/design/native-lossless-package-spec.md`](../../design/native-lossless-package-spec.md) · [`docs/adr/ADR-078-native-lossless-package-format.md`](../../adr/ADR-078-native-lossless-package-format.md) | `.dfpkg` V1 格式、资源重映射、RBAC 与 All-or-Nothing 规格 / 架构决策 |
| [`docs/plans/native-lossless-package-plan.md`](../../plans/native-lossless-package-plan.md) | `P2-E33` 实施计划与边界 |
| [`docs/issues/evidence/P2-T157.md`](../evidence/P2-T157.md) · [`P2-T157-report.json`](../evidence/P2-T157-report.json) · [`P2-T157-acceptance.mjs`](../evidence/P2-T157-acceptance.mjs) | 两轮真实隔离栈验收脚本、机读报告与完整实测台账 |
| [`packages/package-schema/`](../../../packages/package-schema/) | `.dfpkg` 平台级 JSON Schema 与正反例 fixtures |
| [`backend/migrations/0014_native_package_transfer_jobs.sql`](../../../backend/migrations/0014_native_package_transfer_jobs.sql) | `document_transfer_jobs` 原生作业约束前向扩展 |
| [`backend/internal/transfer/nativepkg/`](../../../backend/internal/transfer/nativepkg/) | 纯 Go 流式 Writer/Reader、安全守卫、引用重映射与 Snippet 展开 |
| [`backend/internal/transfer/source/native.go`](../../../backend/internal/transfer/source/native.go) | 多语言/子树/资源传递依赖收集与流式打包 |
| [`backend/internal/core/native_import_preview.go`](../../../backend/internal/core/native_import_preview.go) · [`native_import_commit.go`](../../../backend/internal/core/native_import_commit.go) · [`native_import_http.go`](../../../backend/internal/core/native_import_http.go) | 统一预检、三阶段原子提交、失败补偿与六个原生导入 HTTP 端点 |
| [`backend/cmd/docfabric/native.go`](../../../backend/cmd/docfabric/native.go) | CLI 原生 `.dfpkg` 流式导入导出子命令 |
| [`apps/admin-web/src/components/transfer/`](../../../apps/admin-web/src/components/transfer/) · [`p2-t157-native-package-a11y.test.ts`](../../../apps/admin-web/src/tests/p2-t157-native-package-a11y.test.ts) | 五大入口、任务抽屉与本次验收修复的滚动区/可访问名称回归测试 |
| [`docs/issues/evidence/P2-T152.md`](../evidence/P2-T152.md)～[`P2-T156.md`](../evidence/P2-T156.md) | 前序各票交付与单测/集成证据 |

---

## 3. 非目标与不可破坏边界

- 不重开历史 `P2-EXIT` / `P8-EXIT` 门禁结论；本轮未修改 OpenAPI、KDoc/Publication Schema 或数据库迁移（保持 OpenAPI `0.105.0` / 297 operations / 14 migrations / 149 tables）。
- 保留工作区既有他人未提交 `backend/internal/transfer/markdown/*` 未做任何修改；根 `pnpm lint` 因此仍报告其 `gofmt -l`，不得擅自格式化或清理他人工作。
- 未经用户明确授权，不执行 `git push`、合并主干、打 tag、部署或发布。
- 所有 Go/pnpm 命令需前置 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`；真实隔离栈验收脚本每轮自动清理容器与临时目录，不污染既有基线与截图不入库。

---

## 4. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作，当前分支为 codex/p2-t152-native-package-contracts。P2-E33（P2-T152～P2-T157，DocFabric 原生无损导入导出格式 .dfpkg）已全部在本地分支完成、提交并通过两轮真实隔离全栈验收与全仓门禁（未 push、未 merge、未打 tag）。所有 Go 命令请使用 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local；工作区既有他人未提交文件 backend/internal/transfer/markdown/* 切勿触碰。

请先阅读 AGENTS.md、STATUS.md、docs/issues/registry.json、docs/issues/evidence/P2-T157.md 与 docs/issues/handoffs/P2-E33-closeout-next-session.md：
1) P2-E33 已收口，registry 中无剩余 Planned / Ready / In Progress 条目；在获我明确调度前不要自动开启新任务。
2) 若我下一步明确要求评估/执行分支合并、push、打 tag、发布或独立复核，请仅按该授权范围执行：先核对 git status 与完整 diff，确认未触碰 backend/internal/transfer/markdown/* 既有他人改动，并按需复跑相关门禁后再执行授权动作。
```
