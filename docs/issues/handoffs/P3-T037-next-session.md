# P3-T037 next-session handoff

- 日期：2026-11-21
- 基线：`codex/site-runtime-delivery@fc4d28e`（本地提交，未 push）
- 状态：P3-T037 Done / `self_review_passed`（自审）；证据 [P3-T037](../evidence/P3-T037.md)
- 契约：OpenAPI `0.78.0` / 189 操作 / 599 cases / 1339 protocol；迁移 `0058`（58 迁移 / 128 表）

## 本批已交付

1. 摘录浮层：`position:fixed` + 视口夹取/上下翻转 + 滚动重定位；hover 仅视觉；`focus({preventScroll:true})`；“打开原文”单块锚点 + 高亮。共享 helper `positionKdocPopover` / `repositionOpenKdocPopovers`，读者、Admin 预览、编辑器 NodeView 同源。
2. 导航 `page` 子节点：OpenAPI / Publication V1+V2 可选 `children[]`；Core 校验、解析、快照递归；迁移 `0058` 触发器；Admin 缩进/折叠/结构校验；Reader 侧栏缩进、深度优先 prev/next、面包屑外层分组。
3. 行内文档链接：`DocumentReferencePicker.allowWholeDocument`（仅 `useInlineDocumentLinks` 开启），“链接整篇文档”传 `blockId:null`；`documentRef` 块引用仍要求 `blockId`。
4. 站点搜索：managed 配置注入 `mountPrefix`；命中/筛选/分页统一 `withMountPrefix`；浏览器实测前缀正确。
5. 知识空间侧栏计数：`ProjectAppShell` 读取 `listSpaces().summary.totalSpaces`；创建成功广播 `docfabric:spaces-changed`。
6. 附加修复：公开 HTML ETag 增加 renderer revision（每进程随机，可用 `DOCFABRIC_RENDERER_REVISION` 固定），避免渲染器升级后浏览器继续 304 旧 HTML。

## 已复跑

- `pnpm validate-contracts` / `codegen:check` / `lint` / `test` / `build` 全部 exit 0（最后提交前）。
- `pnpm core:integration` exit 0：3479 响应 / 189 操作 / 107 manifests / 1284 events；`TestSiteNavigationIntegration` 覆盖 page 子节点。
- `pnpm db:constraints` exit 0：一次性 PostgreSQL 应用 58 迁移。
- Chromium 实测：搜索命中 `href` 带 `/s/<slug>`；浮层 `fixed` 在 `1280×720` 内（`370/419/930/712`），滚动 `50px` 后仍打开并重定位；“打开原文”落到 `xu-yan#b_c9vmzj9cg3cv` 并高亮；Admin 演示侧栏“知识空间 4”。
- 真实 Core 临时 token：`PUT /navigation` 嵌套 page 200，resolution 返回父 `children=[child]`；随后恢复原导航并删除 token。

## 未验证 / 建议下一轮

- 管理端登录态下导航树拖拽/缩进与编辑器 `documentRef` 浮层的真实点击（本次仅源码断言 + happy-dom + 共享 helper 实测）。建议用真实项目管理员账号在 1440/390 复测。
- 未创建/激活含嵌套导航的新 Publication。建议建一个临时 Site 或副本：Admin 导航把一篇文档降级到上一篇文档下 → 保存 → 生成快照 → 构建 → 预览/激活，核对侧栏层级、prev/next 与面包屑。
- 未重跑 P3-T036 41 项全矩阵。
- 回滚方式：`git revert fc4d28e`（本地），迁移 `0058` 只替换函数；若要降级需先确认没有存量 page 子节点，再恢复 0018 触发器函数。
