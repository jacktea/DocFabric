# P8-T008 下一会话交接提示词

> 用法：在新会话中整段粘贴以下提示词即可开启任务。基线：`codex/site-runtime-delivery@1cae8ba`（登记提交）。

---

执行 P8-T008（治理「定位」行内高亮链接文本，P8-E03 / Phase 8 退出后扩展）。按 AGENTS.md 阅读协议加载：registry.json 的 P8-T008 条目 → docs/issues/phase-8/P8-T008.md。当前 Planned / 未分配，先在 registry.json 与 Issue Execution Record 登记认领（Owner、开始状态、基线 `codex/site-runtime-delivery@1cae8ba`），继续使用当前分支，不 push。

## 背景（已诊断完毕，勿重新调查）

用户报告治理清单 `anchor_missing`（block_link，`href="#1"` 且目标块不存在）：治理「定位」按钮跳到**承载链接标记的源块**——这个行为是正确的（issue.blockId = link mark 所在块的 id，不是链接目标）；但高亮是**块级**的，段落中部的链接字符无行内标记，用户找不到"标记链接的文本"。本任务把定位升级为行内高亮。定位机制本身已实测无缺陷（整页加载与编辑器已打开 hash 切换两条路径均准确落块），不要改动滚动机制。

## 代码锚点

- `packages/kdoc-editor/src/core/blockHighlight.ts`：现块级 node decoration（`blockHighlightKey`，class `block-highlight`），行内高亮在此之上扩展。
- `packages/kdoc-editor/src/react/KdocEditor.tsx`：高亮 effect（约 696–725 行）——dispatch meta → rAF 轮询 `[data-block-id]` → `scrollIntoView({block:"center"})` → 2600ms 清除；prop `highlightBlockId`；handle `scrollToBlock` 约 1731 行。行内目标参数沿同一条 props 链下传。
- `apps/admin-web/src/components/editor/DocumentEditor.tsx`：`parseBlockId`（约 621 行）解析深链，`highlightBlockId` 传给 KdocEditor（约 1411 review / 1893 editor 两处）。
- `apps/admin-web/src/components/governance/GovernanceDashboardView.tsx`：`openDocument`（约 658 行）构造深链；HealthIssue 已带 `pointer`（JSON pointer，精确到 `…/content/N/marks/1`）、`targetId`（block_link 时 = href 去掉 `#`）、`anchor`——深链追加行内目标上下文即可，**零契约改动**。
- `packages/kdoc-editor/src/core/blockLink.ts`：`buildBlockLink`/`parseBlockId`。
- 后端判定语义（只读参考，勿改）：`backend/internal/core/document_health.go:474`——`block_link` = link mark href 以 `#` 开头，目标块不存在即 `anchor_missing`；`document_reference` 带 anchor 的分支在 441 行附近。

## 实现要求（详见 Issue 文件 Scope/AC）

1. 深链在 `blockId` 外追加行内目标（参数命名实现时定，建议直接携带 issue.targetId + referenceType 或 pointer）。
2. 编辑器行内 decoration：高亮块内，`block_link` → 匹配 `link` mark 且 `href === '#' + targetId` 的文本范围；`document_reference` → 匹配 `documentRef` 节点 attrs（documentId/blockId）。无匹配回退纯块级，不报错。
3. decoration 只存在于 view 层，永不写入 KDoc JSON；闪烁窗口结束完全清理（与现 2600ms 语义一致）。
4. 两条进入路径都要生效：整页深链（新挂载）与编辑器已打开时 hash 切换（WorkspaceSlot 的 editor key 不含 blockId，注意 props 链要响应变化）。

## 坑（历史教训，直接适用）

- `kdoc-editor` 被 admin 以 dist 消费，改完包源码需重建 dist 再跑 admin 测试。
- `demo=fixture` 必须在**首次加载**的 hash 里才生效（AuthProvider mount 时固化），同页 hash 切换无效，验证演示路径要整页重载；演示定位样例：`#/project/project-airplm/documents?documentId=doc-1&locale=zh-CN&blockId=editor-code&demo=fixture`（fixture 块 id：editor-code / editor-description / editor-snippet-disclaimer 等）。
- admin TSX 改动会触发 prettier 与 TSX inventory 检查；prettier 后重跑检查。
- 治理标记语义红线：只用于筛选与展示，不改变编校状态 / Revision / Publication（Issue AC 里有对应条目）。

## 验证与收尾

- `pnpm --dir packages/kdoc-editor test` 新增用例：块内单/多 link mark 匹配、无匹配回退、窗口清理、已打开切换目标。
- `pnpm --dir apps/admin-web lint` + `pnpm --dir apps/admin-web test`。
- 真实栈手动验收：构造长段落 + 段中部 `#锚点` 坏链，治理页点「定位」，确认行内高亮可见；证据（截图/命令/退出码）记入 `docs/issues/evidence/P8-T008.md`。
- 完成后：Issue Execution Record 同步（注明自审）→ registry.json 状态 Done → 本地 commit 全部产物，不 push → 更新 STATUS.md 快照章节（如有必要）。
