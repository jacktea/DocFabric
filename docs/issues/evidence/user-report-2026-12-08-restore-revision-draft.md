# 用户直报 2026-12-08（历史修订还原为当前草稿）

## 范围

用户要求：把历史版本中的某个修订还原为当前草稿（恢复历史某个版本为当前状态）。覆盖 Document / FAQ / Snippet 三个内容编辑器，保持既有产品语义：

1. **只改 WorkingCopy**：还原使用既有保存端点写入当前 `WorkingCopy`（`PUT` 草稿 + 强 `If-Match` + `expectedApprovedRevision`），不创建 Revision、不改变批准指针 / 审核目标 / 线上 Active Publication。
2. **入口一致**：
   - 文档修订历史弹窗 `RevisionHistoryModal` 每条修订新增「还原为草稿」；
   - 统一全页审阅工作台 `ContentReviewWorkbench` 的非草稿目标新增「将修订 #N 还原为草稿」（Document 经 `RevisionReview`、FAQ/Snippet 直接接入）；
   - FAQ / Snippet 修订历史弹窗同步接入。
3. **共享确认弹窗** `RestoreRevisionDialog.tsx`：显示目标修订号与标题；草稿有未保存修改时明确警告将被替换；固定说明「不会创建新修订、不改变批准指针或线上发布版本」；`busy` 期间禁用取消/确认；错误内联展示。
4. **并发与状态门禁**：
   - Document 走 `EditorSession.restoreFromRevision`：先等待在途保存，拒绝离线、恢复缓存待处理、冲突/阻塞、归档冻结、无编辑权、提交/归档进行中、跨文档或跨语言修订；失败按既有 `EditorError 409/412` 进入冲突态。
   - FAQ/Snippet：归档、只读角色、冲突、正在自动保存时禁用入口；409/412 内联提示并在关闭弹窗后由既有冲突横幅提供「比较服务器草稿 / 放弃本地并重新加载」；422/素材失效映射为明确错误文案。
   - 还原成功后同步本地标题/受众/正文与 ETag，清空 dirty 与恢复缓存，刷新修订历史/派生摘要，返回编辑态并 Toast 提示；派生数据刷新失败不伪装成还原失败。
5. **共享错误文案** `src/editor/restoreRevision.ts`：409/412 → 并发冲突指引；422 → 失效引用/素材；retired asset → 既有素材失效文案；其余透传。

## 非目标

- 未改后端、OpenAPI、数据库迁移、fixture 合同或编校状态机；还原复用既有保存工作副本语义。
- 不新增「分支/版本线」实体，不支持还原后自动提审或自动发布。
- 不改变 Slug、负责人、目录位置、FAQ 分类关联、Snippet 消费方固定修订；发布制品与历史 Publication 零变化。
- 未新增 Issue / registry 条目（用户直报修复，非 Planned/Ready 任务）；`STATUS.md` 未改。

## 变更文件

| 文件 | 变更 |
| --- | --- |
| `apps/admin-web/src/editor/editorSession.ts` | 新增 `canRestoreRevision` 与 `restoreFromRevision(revision)` |
| `apps/admin-web/src/editor/restoreRevision.ts` | 新增共享错误文案映射（纯 TS，可单测） |
| `apps/admin-web/src/components/editor/RestoreRevisionDialog.tsx` | 新增共享确认弹窗 |
| `apps/admin-web/src/components/editor/RevisionHistoryModal.tsx` | 新增可选 `onRestoreRevision` / `canRestore` / `restoreDisabledReason` / `restoringRevision` |
| `apps/admin-web/src/components/editor/ContentReviewWorkbench.tsx` | 新增 `restoreAction` 与审阅页还原按钮 |
| `apps/admin-web/src/components/editor/DocumentEditor.tsx` | 历史弹窗还原入口、确认流程、状态同步与 Zen 遮罩判定 |
| `apps/admin-web/src/components/editor/RevisionReview.tsx` | 审阅工作台还原、`draftMutated` 回传与草稿覆盖展示 |
| `apps/admin-web/src/components/faqs/FaqEditorView.tsx` | FAQ 历史/审阅还原、并发与权限门禁 |
| `apps/admin-web/src/components/snippets/SnippetEditorView.tsx` | Snippet 历史/审阅还原、只读角色门禁 |
| `apps/admin-web/src/tests/revision-restore-draft.test.ts` | 新增 6 项回归测试 |
| `apps/admin-web/src/tests/p2-t066-cleanup-boundaries.test.ts` | 静态边界计数 213 → 214 |
| `docs/design/admin-ui-migration-inventory.json` | 登记 `RestoreRevisionDialog.tsx` |

## 验证

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 格式化 + 类型 + 静态边界 | `pnpm --filter @docfabric/admin-web lint` | exit 0（prettier / `tsc --noEmit` / `check-ui-boundaries` 214 TSX） |
| admin-web 全量单测 | `pnpm --filter @docfabric/admin-web test` | 731 pass / 0 fail（含新增 `revision-restore-draft` 6 项） |
| 生产构建 | `pnpm --filter @docfabric/admin-web build` | exit 0（仅既有 chunk > 500 kB 提示） |
| Fast Loop 变更校验 | `pnpm verify:changed` | exit 0（依赖包 build + admin lint/test，21.05s） |

新增测试覆盖：
- Document 还原后 WorkingCopy 标题/受众/正文等于目标修订，ETag 轮换，dirty 清零，Revision 数量与批准/审核指针不变；
- 阻塞、归档冻结、跨语言修订被拒绝且不触发保存；
- FAQ / Snippet 还原只更新 WorkingCopy，Revision 数量与批准指针不变，消费方固定修订不静默升级；
- 409/412 与 422 错误文案映射；
- 三编辑器 + 历史弹窗 + 审阅工作台入口与共享弹窗接线。

## 未验证

- 未做真实浏览器点击回归（未使用浏览器工具；用户未要求浏览器操作），键盘焦点/遮罩叠加仅由共享 `ModalDialog` 既有能力保障。
- 未跑真实 Core + PostgreSQL 的 412/422/归档 E2E；服务端并发与权限仍由既有 `core-integration` / 后续真实栈验收覆盖。
- 未在真实 FAQ/Snippet HTTP 服务上手工验证；测试使用与 HTTP 同形的 fixture 服务与纯逻辑断言。
