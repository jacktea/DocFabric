# P2-T049 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 仅执行 P2-T049「行内文档引用端到端实现」。

从 `codex/phase-7-internal-knowledge-access` 的 P2-T048 本地交付提交接续。用 `git log -1 --format=%H --grep='^feat(kdoc): define inline document link compatibility$'` 定位基线，核对 HEAD、暂存区和工作树，保留其他会话的已有改动。

必读 AGENTS.md、README.md、STATUS.md、PLAN.md、Issue 执行约定与 registry、Phase 2 计划、P2-T049 execution 规格、P2-T048 证据、文档链接 Spec 第 6 节和 L01–L12、冻结决定与状态矩阵、ADR-048、KDoc/Publication/FAQ payload/OpenAPI 正式合同。复核 P2-T047、P3-T015、P2-T048 的 Done 和证据后，登记 Planned → Ready → In Progress、Owner 和实际基线。

使用 `documentLink.attrs = {occurrenceId, documentId, blockId?}` 和固定 `bindings.documents[] = {blockId, occurrenceId, documentId, targetLocale}`。实现选中文字、目标选择、更换/移除、撤销重做、复制与保存；覆盖 Document/FAQ/Snippet、权限掩码、健康、预检、候选和 Worker 冻结绑定、管理预览及公开/受限 Reader。格式拆合共享一个 occurrence；一个逻辑链接产生一个可聚焦的锚点。全部消费端就绪并通过真实联合验收后才开启新写入。历史正文、历史制品与跨站设计超出本项范围。

运行合同、生成检查、根构建/测试/lint、`pnpm core:integration` 和 P2-T049 所列 Chromium 验收。覆盖 L10、权限、安全跳转、失败构建和历史回滚。记录 cwd、候选 SHA、退出码、失败及未验证项。先标 Review，通过自审后同步 Issue／registry／STATUS，仅本地提交本项，再提供下一项可复制提示词。
