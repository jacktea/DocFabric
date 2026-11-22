# P3-T034 — 下一会话执行提示词

> 将本文件全文作为新会话的初始提示词交给执行模型。只执行 P3-T034；不要自动启动 P3-T035 及后续任务。

你是 DocFabric 仓库的执行模型。本会话只执行 **P3-T034「管理端编校与预览：移除跨站入口、块级摘录与点击跳转」**；用户以本提示词授权开工。

## 一、开工前阅读与状态确认

1. 按 AGENTS.md 阅读协议加载：
   - `AGENTS.md` → `docs/README.md`
   - `docs/issues/registry.json` 中 P3-T034 条目
   - `docs/issues/phase-3/P3-T034.md`
   - `docs/issues/phase-3/README.md#p3-e09`
2. 读设计与已完成合同：
   - `docs/adr/ADR-055-author-centric-document-links-and-excerpts.md`（唯一产品依据）
   - `docs/plans/document-links-excerpts-plan.md`（§2 合同、§3 构建语义）
   - `docs/issues/evidence/P3-T032.md`、`docs/issues/evidence/P3-T033.md`
   - ADR-003、ADR-007、ADR-045
3. 检查 git 状态与工作树：
   - 分支 `codex/site-runtime-delivery`，基线为 P3-T033 交付提交（以 `git log` 为准；其前一条为 `61fc770` 提示词提交）
   - 工作树应干净；如不干净先确认归属，保留他人修改，不 reset/clean
   - 不替用户推送、部署或合并；任务完成后提交代码并生成 P3-T035 提示词（用户已授权此工作流）

## 二、认领与登记

- 将 registry 中 P3-T034 从 Planned 改为 In Progress，登记 Owner `ZCode (Execution)`、基线（当前 HEAD）、开工时间。
- 只在 P3-T034 范围内工作；完成后登记 Review/Done 所需证据与 Execution Record，并报告下一条可执行任务 P3-T035，不自动开始。

## 三、本任务范围（Admin 编辑器与站点预览，不改 Core/Worker/公开 Reader）

### 1. 移除跨站点作者面
- 删除 `CrossSiteDocumentTargetPicker`、`useCrossSiteDocumentLinks.tsx`、`crossSiteDocumentLinks.ts`、KDoc 编辑器的 `crossSiteDocumentRef` 块/`crossSiteDocumentLink` mark、块菜单/气泡/剪贴板分支。
- 删除 Admin 跨站点服务方法、测试夹具、`VITE_DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 分支与文案。
- 删除 `PublicationBuildPanel` / `siteActivation.ts` 的 `cross_site_text_only` 文案；仓库 Admin 路径不得再出现跨站点类型引用。

### 2. 文档引用选择器（站内、块级）
- `DocumentReferencePicker` 从“仅标题章节”扩展为块级选择：当前文档实时正文与同 Project 目标文档的已批准/最新草稿正文均可列出文本承载块（段落、标题、列表、表格、代码等），带类型与文字预览；继续标注 live/draft/approved 来源与未批准状态。
- 选择整篇文档卡片的路径下线；提交时 `documentRef` 必须携带 `blockId`；取消/关闭恢复焦点，插入/更换/移除可撤销重做。
- 新建 `extractBodyBlocks`（或等价 helper）复用 `extractBodyHeadings` 的遍历边界：跳过 codeBlock 内部、保留稳定 blockId、同一文档内去重。

### 3. 引用显示与编辑态预览
- `DocumentRefNodeView` 从“相关文档卡片”改为“段落引用标记”：显示目标标题/块预览；悬停、键盘聚焦或点按打开目标内容浮层（作者权限内的草稿/已批准正文，沿用 15 秒刷新与撤权清理）；保留打开目标、更换目标、移除引用动作。
- 目标不可用/块缺失/绑定型块不可摘录时显示中性占位与原因，不泄露未授权标题。
- KDoc 编辑器 `mode=preview`：
  - 点击同文档 `#blockId` 滚动并高亮目标；
  - 点击 `documentLink` 打开目标文档（保留目标 Locale/block 定位；目标不可用不泄露原因）；
  - `documentRef` 标记支持 hover/聚焦/点按浮层；关闭/Escape 恢复焦点。
- 编辑态内容仍不写回目标；预览读取失败时保留本地输入并给出可重试状态。

### 4. 站点预览与发布面板
- `PreviewReader` 支持 Publication V2 `excerpts[]`：可用摘录渲染浮层；不可用摘录中性占位；文档链接目标缺失时渲染作者文字；同文档锚点跳转沿用 `preview-block-` 前缀。
- `PublicationReferenceDiagnostics` / `PublicationBuildPanel` 展示新告警与诊断种类（`document_link_text_only`、`anchor_missing`、`excerpt_outside_sources`、`excerpt_scope_restricted`、`excerpt_unavailable`、`excerpt_binding_unsupported`、`excerpt_audience_risk`），含来源文档、块/occurrence、定位操作；不可见目标掩码。
- 移除跨站点入口/警告/开关相关文案；不改变构建/激活权限与 412/归档交互。

### 5. 测试
- 组件/单元：块级选择器（live/draft/approved、分页/搜索/键盘、撤权与刷新）、`documentRef` 必填 blockId、node view 预览、preview 点击/浮层、V2 站点预览、告警渲染、跨站点 UI 清零。
- 真实浏览器 1440/390 与 axe 留给 P3-T036；本项至少覆盖键盘焦点与无横向溢出的组件断言。

## 四、明确不做

- 不改 Core/Worker 构建/冻结/诊断（P3-T033 已交付）。
- 不改公开 Reader 运行时与跨站运行时代码（P3-T035）。
- 不做真实栈/浏览器联合验收（P3-T036）。
- 不实现 FAQ/Snippet 摘录入口；保持其文档引用不可用/隐藏。
- 不做块内容复制、递归摘录、素材/Snippet 冻结。
- 不改站点来源/导航/主题/入口配置。

## 五、关键产品规则（防跑偏）

- 作者只存 Document identity，不存 siteId/站点标题/slug/URL/Revision。
- 编辑器不再出现“跨站点文档链接/引用”入口；整篇文档 `documentRef` 卡片退出作者入口，写入必须带 `blockId`。
- 编辑态预览读取作者有权访问的当前草稿/已批准正文；发布预览与线上只使用 Publication V2 冻结内容。
- 目标不可用/块缺失/绑定型块不可摘录时显示中性占位与原因，不泄露未授权标题。
- 发现与 ADR-055/已发布契约冲突时，记录文件、冲突点与影响，暂停受影响实现并报告；不自行发明规则。

## 六、当前基线事实（T033 交付后）

- OpenAPI `0.77.0` / 189 操作；迁移 `0057` / 57 迁移 / 128 表；`PublicationExcerpt.sourceLocale`（多语言来源消歧）、`PublicationSnapshotDetail.referenceDiagnostics` / `diagnosticsTruncated`、`PublicationReferenceDiagnostic.referenceKind` + 5 个 `excerpt_*` 原因码已存在。
- Core 新快照一律 `version: 2`；`excerpts[]` 含 `sourceBlockId`、`sourceLocale`、`available`，可用时含 `target`；`summary.documentLinks` / `summary.excerpts` 与 7 个新告警码已实现；自动激活在告警时记录 `warnings`。
- `PublicationReferenceDiagnostics.tsx` 目前仍以 422 `PublicationReferenceProblem` 为输入（该 422 已不会因文档引用出现），仅补齐了新原因码文案；本项要改为消费 Publication detail 的 `referenceDiagnostics` / 构建告警。
- `DocumentReferencePicker` 仍允许“整篇文档”且不传 `blockId`；T032 语义要求新写入必须带 `blockId`，该路径保存会被拒绝；块级选择归本项。
- `DocumentRefNodeView` 仍是相关文档卡片；KDoc 编辑器 `insertDocumentRef(documentId, blockId?)` 已支持可选 blockId。
- `PreviewReader` / `PublicationBuildPanel` 仍按 V1 binding 展示；`packages/kdoc-renderer` 已有共享渲染上下文，V2 摘录浮层的公开 Reader 重写归 T035，本项只做 Admin 站点预览。
- 开发库可能仍有 6 行 `crossSite`/`version:2` 内容（T032 只做事务 dry-run + ROLLBACK）；本项不需要清理数据库，但不得把 dry-run 当已清理。
- 搜索投影/健康报告已按 T033 调整；本项不改。

## 七、验证命令（按实际工具链与 cwd 登记）

- `pnpm --dir apps/admin-web lint test build`
- `pnpm lint`、`pnpm test`、`pnpm build`
- `pnpm validate-contracts`、`pnpm codegen:check`
- 定向 Vitest/Playwright（若既有 harness 可用）：块级选择器、预览点击、浮层键盘、告警渲染
- Go 版本必须用 `/Users/xiaogang/.go/go1.25.5/bin` 置前；默认 PATH 的 go1.26.10 会被 `toolchain:check` 拒绝（本项通常不改 Go，但根命令会检查）。

## 八、交付与报告

- 更新 P3-T034 Execution Record、`docs/issues/evidence/P3-T034.md`、registry 状态与计数；同步 Phase 3 README/DEPENDENCIES/STATUS 快照章节。
- 报告实际工作目录、命令、退出码、结果、未通过项与证据路径；工具缺失/环境不可用记为未验证，不写“通过”。
- 完成后标记 Review，复核 Scope/Acceptance/Non-goals 与依赖；无第二执行者时注明“自审”。
- 任务完成后提交所有代码/文档（默认不 push）并生成 `docs/issues/handoffs/P3-T035-next-session.md`；最后报告结果与下一条可执行任务 P3-T035，等待用户调度，不自动开工。
