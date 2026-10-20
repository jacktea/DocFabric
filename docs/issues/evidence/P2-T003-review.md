# P2-T003 — 文档管理聚合列表 自审报告

- 日期：2026-10-20（Asia/Shanghai）；
- 审查方式：**单独自审（同一模型 Gemini 3.8 Flash 单独复核，非独立审查）**；
- 目标 Issue：`P2-T003`；
- 固定开工基线：`2a541b200ad7502a35c42c18c49a54a602ac7efe`，分支 `codex/phase-2-editor-admin`。

## 1. 范围与模块边界核查

- [x] **无越界实现**：
  - 未实现 Document Editor 富文本块编辑（P2-T005 范围）；
  - 未实现 Space 结构编辑四页（P2-T004 范围）；
  - 未实现发布站点构建、预览与激活（Phase 3 范围）；
  - 未实现常驻 AI 辅助或实时协作（Phase 9 范围）；
  - 核心 15 份 PostgreSQL 迁移 SQL、OpenAPI 0.11.0 契约与生成代码逐字节保持未变。
- [x] **修改文件白名单与归属核查**：
  - 前端实现均收敛在 `apps/admin-web/` 与相关测试/配置中；
  - 截屏与审计脚本受固定开工 HEAD 审计机制保护。

## 2. 领域不变量与设计基线逐项核查

1. **单行一标识（Single Row per Document Identity）**：
   - 审查源码：`DocumentTable.tsx` 以 `doc.id` 为唯一 key 迭代行，`adaptCoreDocumentToItem` 将 CoreDocument 映射为唯一的 DocumentItem。
   - 无论文档包含多少个 Locale 变体或 Collection 归属，列表行数始终等于 Document identity 数量。单元测试验证通过。
2. **多 Collection membership 聚合展示与 Primary 标注**：
   - 审查源码：在 `DocumentTable.tsx` 的集合归属单元格中，聚合遍历 `doc.collections`，Primary 集合带有 `★` 显式标识（amber-50 背景与边框）。
   - 针对直接位于 Space 根节点的文档（无 Collection），明确显示为 `Space 根节点`，符合空间根节点直接存在文档的领域模型。
3. **多语言 Variant 聚合展示**：
   - 审查源码：在 `DocumentTable.tsx` 的语言单元格中，聚合展示所有 Variant 的 Locale（如 `zh-CN` · `en-US`），不拆行。
4. **严格的编校状态模型（Editorial States）**：
   - 审查源码：`coreApiTypes.ts`、`types.ts`、`documentService.ts`、`DocumentToolbar.tsx`、`DocumentTable.tsx` 中，状态仅允许 `draft`、`in_review`、`approved`、`archived`。
   - **绝对禁止出现“已发布”（published）状态**，发布状态属于 Site Publication，与 Document 编校态解耦。单元测试对 `published` 的非法传入执行断言拦截。
5. **Collection Filter 严格依赖 Space Filter**：
   - 审查源码：`DocumentToolbar.tsx` 中，当未选择具体 Space 时（`filters.spaceId === "all"`），`filter-collection` 下拉框处于 `disabled` 状态，显示“集合: 请先选择知识空间”；仅在选定具体 Space 后激活并加载对应集合。
   - `DocumentService.listDocuments` 中，若未选 Space 直接传入 `collectionId`，强制抛出 422 错误拒绝。单元测试验证通过。
6. **状态矩阵全覆盖**：
   - 审查源码：`DocumentEmptyState.tsx` 完整覆盖 `loading`（加载中骨架）、`initial_empty`（首次空状态引导创建）、`no_results`（无匹配筛选结果与重置）、`error`（错误重试）。
   - 针对有权限操作，按编校状态展示安全的操作按钮（编辑、提交审核、打开、即刻审核、创建新草稿、查看归档等）。
7. **新建文档弹窗与创建约束**：
   - 审查源码：`CreateDocumentModal.tsx` 强制要求所属知识空间必填，集合归属可选（未选提示位于 Space 根节点），标题必填，首选语言与受众范围可配置。创建成功后仅产生草稿 WorkingCopy，不生成 Revision。

## 3. 验证与审计命令复验

- `pnpm toolchain:check`：退出码 0。
- `pnpm lint`：根代码与子包全部通过，退出码 0。
- `pnpm test`：全部根测试与子包测试全绿，退出码 0。
- `pnpm build`：全部前端应用与后端二进制构建通过，退出码 0。
- `pnpm validate-contracts`：15 份迁移、KDoc、Publication、Events、OpenAPI 契约全绿，退出码 0。
- `pnpm codegen:check`：散列严格一致，退出码 0。
- `pnpm --dir apps/admin-web test`：12 项前端测试全部通过，退出码 0。
- `node scripts/admin-web-screenshots.mjs`：12 个场景自动化截图捕获通过（含 4 个 P2-T003 全新场景），退出码 0。
- `node docs/issues/evidence/P2-T003-audit.mjs`：固定开工 HEAD 审计通过，876 个历史基线文件逐字节保护，15 份迁移保留，退出码 0。

## 4. 自审结论

本项实现完整覆盖了 P2-T003 的全部目标与验收标准，未引入任何破坏性变更或无关改动，历史基线得到严格保护。
自审判定：**self_review_passed**，建议标记为 **Done**。
