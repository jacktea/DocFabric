# P9-E06 收口交接 — P9-T006 遗留缺陷收口（P9-T017）

- 生成时间：2026-12-02
- 当前分支 / 基线：`codex/p9-t006-followups`（基线 `e1adb912`；P9-E05 已 fast-forward 合并并推送 `origin/main@e1adb912`；本任务提交 `8a6b4493` 本地、未 push）
- 当前契约事实：OpenAPI **0.93.0 / 261 操作**；数据库迁移 **68 份 / 137 表 / 42 `z_core_change`**（零新迁移）
- 批次状态：`P9-E06` / `P9-T017` **Done / `self_review_passed`（自审）**；**registry 当前无 `Planned` / `Ready` / `In Progress`**

## 1. 当前进度摘要

1. **AI 选区 Enter 内容丢失**：根因为 AI 以 range 选中段落后，浮层抢焦点/撤销使 ProseMirror history 恢复整段 range；下一次 Enter 按替换选区语义删除正文。已在 `applyAiPreviewToEditor` 采纳前与 `closeAiSession(false)` 取消/关闭时收拢为 caret（`addToHistory: false`），普通 undo/redo 语义不变。
2. **translate-variant Snippet 目标语种校验**：Core 入队、流式预检、apply 三处按目标 Locale 精确校验 `(snippetId, revision, locale)` 已批准；Worker 写入前再次校验，失败 `SNIPPET_REF_UNAPPROVED` 且零目标草稿。缺失时 `422 VALIDATION_FAILED`（pointer `/snippetRefs`），Admin 输出目标语言批准提示。
3. **验证**：`kdoc-editor` 191 tests、`core:integration` 3986 HTTP 响应 / 261 操作 / 2163 事件、`worker:smoke` 与根九项门禁全部 exit 0；零 OpenAPI / 零迁移 / 零 Publication 变更。
4. **限制**：未运行完整真实 Chromium AI 编辑器旅程；编辑器回归为真实 Tiptap `KdocEditor` state/React 测试，翻译为真实一次性 PostgreSQL Core/Worker 集成。

## 2. 关键锚点

- **Issue / Evidence**：[P9-T017](../phase-9/P9-T017.md) · [evidence/P9-T017.md](../evidence/P9-T017.md)
- **编辑器**：[`aiAuthoring.ts`](../../../packages/kdoc-editor/src/core/aiAuthoring.ts)（`collapseAiSelection`）· [`KdocEditor.tsx`](../../../packages/kdoc-editor/src/react/KdocEditor.tsx)（`closeAiSession`）· [`aiAuthoring.test.ts`](../../../packages/kdoc-editor/tests/core/aiAuthoring.test.ts) · [`kdocEditorAiSelection.test.ts`](../../../packages/kdoc-editor/tests/react/kdocEditorAiSelection.test.ts)
- **翻译**：[`ai_translate.go`](../../../backend/internal/core/ai_translate.go) · [`snippets.go`](../../../backend/internal/core/snippets.go)（`validateSnippetRefsAt`）· [`ai_jobs.go`](../../../backend/internal/worker/ai_jobs.go)（`translationSnippetRefsApproved`）· [`zzzzzzzzzzzzzzzzzz_ai_translate_integration_test.go`](../../../backend/internal/server/zzzzzzzzzzzzzzzzzz_ai_translate_integration_test.go) · [`ai_jobs_test.go`](../../../backend/internal/worker/ai_jobs_test.go)
- **Admin 文案**：[`aiService.ts`](../../../apps/admin-web/src/services/aiService.ts)（`/snippetRefs` 提示）
- **设计依据**：[ADR-018](../../adr/ADR-018-snippet-revisions-references.md) · [P9-T006 证据](../evidence/P9-T006.md) §4
- **本地日志**：`logs/P9-T017/`（gitignored）

## 3. 非目标 / 边界

- 不实现 Snippet Locale 回退、自动升级到目标语种其他已批准修订或降级为可编辑内容；不改变 ADR-018 精确修订语义。
- 不改变普通编辑器 undo/redo 的选区恢复语义（只收拢 AI 路径产生的不可见 range）。
- 不新增 OpenAPI 操作/错误码、不新增迁移、不改 Publication/KDoc V1。
- 不自动合并或 `git push` `codex/p9-t006-followups`；由用户调度。
- 不自动开始任何新方向：registry 无 `Planned` / `Ready` 任务。

## 4. 建议的用户后续选题（均需用户授权）

| 方向 | 入口 | 说明 |
| --- | --- | --- |
| V1 发布准备复核 | [P8-EXIT 复核证据](../evidence/P8-EXIT-release-readiness-r2.md) · [GATES](../GATES.md) | 当前 V1 评估仍为旧 `not_ready`（候选 `3a644e8`、0.66.0/175）；可对当前 `0.93.0/261` 基线做只读独立复判，不重开历史 Gate。 |
| Vision 素材 AltText | [ADR-063](../../adr/ADR-063-ai-phase2-cross-entity-generation.md) Follow-ups | 继续延后；DB/契约槽位已预留，但需图片外发/供应商安全拍板与新批次。 |
| 书籍/手册模板 | [ADR-061](../../adr/ADR-061-document-import-export-and-typst-publishing.md) D4 | PDF 已有 3 个 Typst 预设；新增书籍/手册预设为加法式展示层，零迁移。 |
| 脚注 | — | KDoc V1 无脚注节点；跨编辑/渲染/导入导出/发布/搜索/AI/批注的格式变更，需 ADR + 大批次。 |
| 本分支合并/push | — | `codex/p9-t006-followups` 本地未 push；由用户决定是否合入 `main`。 |

## 5. 可直接复制使用的下一会话启动提示词

### 5.1 只做后续选题评估（推荐，不改代码）

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，先只读加载：
1. docs/issues/registry.json（确认 P9-T017 为 Done、当前无 Planned/Ready/In Progress）
2. STATUS.md 的 Current Stage / Phase Status / Immediate Next Steps / Risks
3. docs/issues/handoffs/P9-E06-closeout-next-session.md 与 docs/issues/evidence/P9-T017.md

P9-E06 已收口。现在请不要实现任何代码或修改仓库；先向用户汇报当前可选的下一方向（V1 发布准备复核 / Vision AltText / 书籍模板 / 脚注 / 分支合并或其他），说明每个方向的依赖、契约与迁移影响、验收门禁和风险，并等待用户明确选择。若用户尚未指定方向，不要自动开始任何任务。
```

### 5.2 用户已明确选择「V1 发布准备复核」时

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 加载 registry.json、STATUS.md、docs/issues/GATES.md、P8-EXIT 复核证据与 docs/issues/handoffs/P9-E06-closeout-next-session.md。

用户已明确授权：对当前代码基线做一次只读的 V1 发布准备复核（不是重开 P0-EXIT～P8-EXIT 历史 Gate，也不是自动发布）。请先确认 P9-E05/P9-T017 收口后的契约/迁移/门禁事实（OpenAPI 0.93.0 / 261 操作、68 迁移 / 137 表），再按 P8-EXIT 的评估口径复跑可复现门禁与发布前检查，输出复核报告与证据路径；不修改业务代码、不新建迁移、不 push/合并，若发现阻断项先报告再等用户决定。
```
