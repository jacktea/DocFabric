# P3-T035 — 下一会话执行提示词

> 将本文件全文作为新会话的初始提示词交给执行模型。只执行 P3-T035；不要自动启动 P3-T036 及后续任务。

你是 DocFabric 仓库的执行模型。本会话只执行 **P3-T035「Reader/共享渲染器：Publication V2 摘录浮层与跨站运行时代码删除」**；用户以本提示词授权开工。

## 一、开工前阅读与状态确认

1. 按 AGENTS.md 阅读协议加载：
   - `AGENTS.md` → `docs/README.md`
   - `docs/issues/registry.json` 中 P3-T035 条目
   - `docs/issues/phase-3/P3-T035.md`
   - `docs/issues/phase-3/README.md#p3-e09`
2. 读设计与已完成合同：
   - `docs/adr/ADR-055-author-centric-document-links-and-excerpts.md`（唯一产品依据）
   - `docs/plans/document-links-excerpts-plan.md`（§2 合同、§3 构建语义）
   - `docs/issues/evidence/P3-T032.md`、`P3-T033.md`、`P3-T034.md`
   - ADR-003、ADR-007、ADR-045；涉及 Reader 基线时读 ADR-028/ADR-041
3. 检查 git 状态与工作树：
   - 分支 `codex/site-runtime-delivery`，基线为 P3-T034 交付提交（以 `git log` 为准）
   - 工作树应干净；如不干净先确认归属，保留他人修改，不 reset/clean
   - 不替用户推送、部署或合并；任务完成后提交代码并生成 P3-T036 提示词（用户已授权此工作流）

## 二、认领与登记

- 将 registry 中 P3-T035 从 Planned 改为 In Progress，登记 Owner `ZCode (Execution)`、基线（当前 HEAD）、开工时间。
- 只在 P3-T035 范围内工作；完成后登记 Review/Done 所需证据与 Execution Record，并报告下一条可执行任务 P3-T036，不自动开始。

## 三、本任务范围（共享渲染器与 Reader；不改 Core/Worker/Admin 编辑器）

### 1. 共享渲染器（`packages/kdoc-renderer`）
- `KdocRenderContext` 新增 `resolveExcerpt(sourceBlockId)`；`documentRef` 渲染：
  - Publication V2 可用摘录：标记 + 标题 + 浮层内容（`content` 以 KDoc 块渲染；`emitIds:false` 或独立前缀，避免与来源页块 ID 冲突）；
  - V2 不可用摘录：中性“摘录不可用”占位，不带目标身份/标题/计数；
  - V1 Publication：保留既有相关文档卡片（仅历史读取）。
- 摘录内容中的 `link`/`documentLink` mark 构建期已降为文字；渲染端不得再生成跳转。
- 普通 `link` `#blockId`：来源正文没有该块时渲染文字；有块时页内锚点。
- 提供共享交互 helper（如 `attachExcerptPopovers(container)`）：hover、focus-within、click/tap 打开；Escape/外部点击关闭；关闭后焦点回到标记；使用 `aria-expanded`/`aria-controls` 或等价可访问语义。
- **T034 已落地的可复用资产**：`packages/kdoc-renderer/styles.css` 已有 `.kdoc-ref-wrapper/.kdoc-ref-marker/.kdoc-ref-popover` 等样式；Admin `PreviewReader.tsx` 有 DOM 替换与交互实现可参考。T035 应把逻辑收进共享层，并让 Admin 站点预览改用共享行为或至少不回归（Admin 编辑器 NodeView 仍由 `kdoc-editor` 自有实现，不在本项范围）。

### 2. Reader（`apps/site-renderer`）
- `types.ts` 支持 `PublicationManifestV1 | V2`；`lib/loader.ts` 接受 `version: 1 | 2`，V2 校验 `excerpts[]` 闭合；V1 路径不变。
- `KDocRenderer.astro` 注入 `resolveExcerpt`；`pointerPrefix` 只作用于正文/摘录内部渲染，不生成跨站入口。
- 公开/受限页面渲染摘录浮层；受限站点鉴权不因浮层内容改变；摘录内容不额外写搜索索引。
- 删除 `/_docfabric/follow`、`/_docfabric/arrive` 转发与 handoff 校验/单次消费/来源授权重查；保留 `_gateway`、401 登录、Cookie 回写、`mountPrefix` 与同源网关。
- 删除跨站点相关测试与 mock（`p3-t022` 中 follow/arrive 段、`cross-site-reader-core.mjs` 等），保留 gateway/login/多站点/受限回归。

### 3. 站点导出 / fixture
- 导出与离线 fixture 接受 V2 manifest；不含跨站入口；摘录内容随制品冻结。

### 4. 测试
- `kdoc-renderer` 单测：V2 可用/不可用摘录、V1 卡片回归、锚点缺失文字、`emitIds:false`、无重复 ID、转义。
- site-renderer：V1/V2 manifest、公开/受限摘录渲染、浮层交互（jsdom 或浏览器 harness 视既有能力）、follow/arrive 路由 404、gateway 回归。
- 浏览器 1440/390 与 axe 留给 P3-T036；本项至少覆盖 DOM/交互单元。

## 四、明确不做

- 不改 Core/Worker 构建/冻结/诊断（P3-T033 已交付）。
- 不改 Admin 编辑器/站点预览的编辑交互（P3-T034 已交付；如需让 Admin 预览复用共享 helper，只允许最小接线，不重写 P3-T034 行为）。
- 不做真实栈/浏览器联合验收（P3-T036）。
- 不恢复跨站点导航；不保留 Reader V2 跨站 envelope/handoff。
- 不新增摘录素材/Snippet/递归能力。
- 不改搜索索引与 Analytics 口径。

## 五、关键产品规则（防跑偏）

- 读者只读 Publication 制品；不得运行时访问 Core 业务库补全摘录或链接。
- V2 `excerpts[]` 按 `(sourceBlockId, sourceLocale)` 唯一；不可用条目不携带目标身份、标题、revision 或隐藏计数。
- `bindings.documents[]` 只为已解析目标生成；无 binding 时读者看到作者文字，不显示“不可用”图标。
- 摘录内容不含 `link`/`documentLink` 跳转；块 ID 不进入来源页 DOM 唯一 ID 空间。
- 受限站点鉴权不因摘录存在而改变；摘录不进入读者搜索索引。
- 发现与 ADR-055/已发布契约冲突时，记录文件、冲突点与影响，暂停受影响实现并报告；不自行发明规则。

## 六、当前基线事实（T034 交付后）

- OpenAPI `0.77.0` / 189 操作；迁移 `0057` / 57 迁移 / 128 表；KDoc V1-only；Publication V2 `excerpts[]`（`sourceBlockId`、可选 `sourceLocale`、`available`、可用时 `target`）、`bindings.documents[]` 只含已解析目标、7 个新构建告警已实现。
- Core 新快照一律 `version: 2`；V1 仍可读/可构建。公开读者制品直接使用 `publications.manifest`；跨站 candidate/handoff 表已在迁移 `0056` 删除，但 Renderer 的 `/_docfabric/follow|arrive` 代码仍在，Core 入口已不存在。
- Admin 站点预览 `PreviewReader.tsx` 已在 DOM 层消费 V2（可用摘录浮层、不可用中性占位、`preview-block-` 锚点）；共享渲染器 `documentRef` 仍输出旧的“相关文档”卡片，因此 V1 行为未变。T035 应把 V2 逻辑提升到共享渲染器，避免 Admin/Reader 两套实现长期并存。
- `kdoc-renderer/styles.css` 已包含 `.kdoc-ref-wrapper/.kdoc-ref-marker/.kdoc-ref-popover` 样式；`KdocRenderContext.resolveDocument` 仍用于页面内 documentLink 与 V1 documentRef 卡片，不要删除该接口。
- `apps/site-renderer` 的 V2 支持尚未开始；`packages/kdoc-editor` 的 `DocumentRefNodeView` 是编辑器自有实现，T035 不改其行为。
- 开发库可能仍有 6 行 `crossSite`/`version:2` 内容（T032 只做 dry-run + ROLLBACK）；本项不需要清理数据库，但不得把 dry-run 当已清理。
- 搜索投影/健康报告已按 T033 调整；本项不改。

## 七、验证命令（按实际工具链与 cwd 登记）

- `pnpm --dir packages/kdoc-renderer lint test build`
- `pnpm --dir apps/site-renderer lint test build`
- `pnpm lint`、`pnpm test`、`pnpm build`
- `pnpm validate-contracts`、`pnpm codegen:check`
- 定向 mock/真实 Reader 探针：V1/V2、公开/受限、浮层交互
- Go 版本必须用 `/Users/xiaogang/.go/go1.25.5/bin` 置前；默认 PATH 的 go1.26.10 会被 `toolchain:check` 拒绝（本项通常不改 Go，但根命令会检查）。

## 八、交付与报告

- 更新 P3-T035 Execution Record、`docs/issues/evidence/P3-T035.md`、registry 状态与计数；同步 Phase 3 README/DEPENDENCIES/STATUS 快照章节。
- 报告实际工作目录、命令、退出码、结果、未通过项与证据路径；工具缺失/环境不可用记为未验证，不写“通过”。
- 完成后标记 Review，复核 Scope/Acceptance/Non-goals 与依赖；无第二执行者时注明“自审”。
- 任务完成后提交所有代码/文档（默认不 push）并生成 `docs/issues/handoffs/P3-T036-next-session.md`；最后报告结果与下一条可执行任务 P3-T036，等待用户调度，不自动开工。
