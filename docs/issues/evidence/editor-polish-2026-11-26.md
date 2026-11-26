# 编辑器优化批次验证证据 — 步骤条 / 横向页签 / 折叠块 / 编辑态链接交互

- 日期：2026-11-26
- 分支：`codex/phase-9-ai`（本地未提交工作区；同分支上已有 P9-T006 后续 AI 改动，本批次叠加、未回退）
- 性质：用户直接调度的编辑器优化（非正式 Issue）；inventory 登记与本证据文件即交付边界。

## 0. 追加修复（2026-11-26 下午）：FAQ 页含 tabs 块进入即卡死

- **现象**：`#/project/airedge 帮助中心/faq?faqId=faq_06h0e4wa9h7cetf2` 进入即卡死（浏览器复现：snapshot 超时、主线程占满）。该 FAQ 草稿含 `tabs` 块（3 页签），FAQ restriction 包含 tabs → TabsNodeView 激活；不含 tabs 的页面不受影响。
- **根因**（prosemirror-view dist 源码 + 活页面探针实证）：TabsNodeView 首版把 `hidden` 写在面板 section（PM 管理的 contentDOM 子节点）上。PM 对 contentDOM 内的**属性变更**视同内容变更：`registerMutation`（attributes 分支）返回覆盖整节点的区间 → `markDirty` → flush 后 `view.updateState` 重绘重建面板 DOM（`hidden` 丢失）→ 本视图 MutationObserver 再补写 → 无限乒乓。探针实证：对 step 元素写 `data-probe` 后 600ms，DOM 中同位置已是**另一个元素**（`sameElement: false`），原元素被替换丢弃。
- **修复**：可见性改由 NodeView 自有的 `dom[data-kdoc-tabs-active=N]` 属性驱动编辑器 CSS（nth-child 枚举 0..11，`n+13` 全可见优雅降级）；面板元素**零属性写入**（测试回归钉 `assertPanelsUntouched`）；观察者只读面板、只写顶栏/自有壳。读者端静态 HTML 的 `hidden` + `attachKdocTabs` 路径不受影响。
- **details `open` 写入评估（已被实证推翻并修复）**：进一步浏览器实测证明 PM 重绘时**连容器元素本身也会被替换**（同位置 step 元素 `sameElement: false`），写在 PM 管理的 details 元素上的 `open` 被丢弃 → 点击展开后立刻弹回（用户报告"无法展开和编辑"）。
- **浏览器验证**：admin/12345678 真实登录，FAQ 页正常渲染（步骤条连接线、页签顶栏/切换、aria-selected 全部符合预期），面板恒定 3 属性、无 hidden；页签切换经 CSS 生效。

## 0b. 追加修复（2026-11-26 晚）：折叠块无法展开 → details 改 NodeView + 两项交互增强

1. **details 改 NodeView**（新文件 `packages/kdoc-editor/src/core/detailsNodeView.ts`）：`<details>` 元素归 NodeView 所有，展开状态存自有 dom 的原生 `open`（PM 不碰 NodeView 自有属性）；summary `contenteditable=false`、点击/Enter/Space 切换；正文 body 仍是 contentDOM 照常编辑。移除已废弃的 `kdocDetailsToggle` 插件。浏览器实测（d_06h16dptvc2zaj0h 的 ▶ 常见问题）：默认收起 → 点击展开（body 可见）→ 再点收起，壳元素保持同一个（`stillSameShell: true`），正文子节点零属性写入。
2. **文字链接浮层对齐 documentRef 引用浮层（截图 1）**：LinkPreviewPopover 操作行改为「打开目标（原"查看原文"）/ 更换目标 / 移除引用」纯文本样式（复用 `.kdoc-ref-actions`）。更换目标基于 `occurrenceId` 复用宿主引用选择器（`replaceDocumentLinkOccurrence` 在原文字范围回写新目标并保持同一 occurrence）；移除引用摘除整段 mark（`removeDocumentLinkOccurrence`）。occurrenceId 在点击时捕获（`nodeAfter`/`nodeBefore`/`marks()` 三重兜底——首版只用 `marks()` 在 mark 包裹元素边界取不到）。state 级单测 3 例覆盖（换目标保 occurrence/移除保留文字/缺失与不可编辑拒绝）。浏览器实测（d_06gzs992gz39frms）：浮层标题「1 什么是设计与架构」+ 三操作全部就位。
3. **页签点击标题同步顶部标签名输入框**：TabsNodeView 接收 `view`，点击页签标题后把 PM 选区移入激活页签正文开头（`TextSelection.near`），顶部「标签页」名称输入框（跟随 `editor.getAttributes("tab")`）随之切换。浏览器实测（FAQ 页）：点击第三个页签标题 → 顶部输入框出现且值为该页签名「内容」。

## 1. 交付内容（首轮）

1. **步骤条连接线**（截图 1 常见形式）：`packages/kdoc-renderer/src/styles.css` 给 `.kdoc-step:not(:last-child)::after` 增加自序号圆底部到下一步序号圆顶部的连接线（`--kdoc-border` 中性色）。编辑器/预览/发布读者同源生效。KDoc `steps` 无方向/完成态属性，本批次只做纵向连接线；横向 stepper 需要契约扩展，未做。
2. **横向页签（title 在顶部）**：
   - `render.ts`：`tabs` 输出改为顶栏（`div.kdoc-tabs-bar[role=tablist]` + `button.kdoc-tab-btn[role=tab]`，含 `aria-selected`/`tabindex`/`aria-controls`）+ `div.kdoc-tabs-panels`；非首个面板带 `hidden`；节内 `h3.kdoc-tab-label` 保留兜底（容器内由样式隐藏）。脱离容器的裸 `tab` 走 `renderTab` 兜底渲染。
   - 新增 `tabsBehavior.ts`（`attachKdocTabs`/`activateKdocTab`，唯一一方行为层），接线 `apps/site-renderer/src/layouts/ReaderLayout.astro` 与 `apps/admin-web/src/components/sites/PreviewReader.tsx`。
   - 编辑器新增 `TabsNodeView`（`packages/kdoc-editor/src/core/tabsNodeView.ts`）：顶栏 contenteditable=false + 面板 contentDOM；MutationObserver 从 DOM 重同步（子 label 编辑/增删不触发父 update）；所有写操作等值守卫防回环；`revealTabSection` 供定位跳转展开隐藏面板。
   - 打印/无 JS 回退：`@media print` 展开全部面板。
3. **折叠块（details）编辑态可展开**（首轮方案被 0b 取代，角标 CSS 保留）：共享 CSS 换自绘角标（`::before` 双边框箭头，展开旋转 45°，隐藏原生 marker）。发布读者端保持原生 `<details>` 语义。
4. **编辑态文字链接交互**（仅编辑态；站点读者端保持 `<a>` 直跳）：
   - 模式 1（documentLink mark → 他文档/他文档指定块）：`KdocEditor.tsx` 的 `onClickCapture` 在编辑态打开新组件 `LinkPreviewPopover`（chrome/LinkPreviewPopover.tsx）：标题 + 来源 + 摘要渲染（`renderKdocHtml`，`emitBlockIds:false` + `suppressLinks:true`）+ 操作行（0b 起为「打开目标/更换目标/移除引用」）；同一链接再点收起；Escape/外点关闭、滚动/缩放重定位、触发元素出视口关闭（复用 `positionKdocPopover`/`isInsideKdocPopover`）。预览态维持原直接 open 行为。
   - 模式 2（`link` mark `href="#blockId"` 页内锚点）：编辑态点击同样滚动定位 + 2.6s 块闪烁（`jumpToBlock` 与预览态共用）；目标在隐藏页签面板内先展开。
   - `scrollToBlock`（宿主治理定位入口）与 `DocumentToc` 跳转同样接入 `revealTabSection`（TOC 原有 details 祖先 `open` 逻辑保留）。
   - 编辑态 `span.kdoc-link` 显示 pointer 光标提示。

## 2. 非目标边界

- 不改 KDoc 契约/schema（tabs/details/steps 属性集不变，序列化形状不变）。
- 不实现横向 stepper 变体（需契约扩展）、不做无障碍 tab 键盘循环导航的完整 roving tabindex（基础 aria 已就位）。
- 不动 Phase 0～8 门禁与既有 Issue 状态；同分支 P9 未提交 AI 改动（aiAuthoring/AiAuthoringPanel/worker 等）原样保留。

## 3. 验证记录（实际命令与退出码）

| 范围               | 命令                                                                                       | 结果                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| kdoc-renderer 类型 | `npx tsc --noEmit`（packages/kdoc-renderer）                                               | exit 0                                                                                                                                                                                                                                                                                                                                                       |
| kdoc-renderer 测试 | `node --experimental-strip-types --test tests/*.test.ts`                                   | 48 pass / 0 fail（含新增 render tabs 断言、tabs-behavior 3 例、blocks-css 3 例）                                                                                                                                                                                                                                                                             |
| kdoc-renderer 构建 | `pnpm build`                                                                               | exit 0；dist 导出 `attachKdocTabs`（site-renderer 消费 dist，首次跑挂即因 dist 陈旧，重建后全绿）                                                                                                                                                                                                                                                            |
| kdoc-editor 类型   | `npx tsc --noEmit`（packages/kdoc-editor）                                                 | exit 0                                                                                                                                                                                                                                                                                                                                                       |
| kdoc-editor 测试   | `node --experimental-strip-types --test tests/boundary.test.ts tests/core/*.test.ts`       | 83 pass / 0 fail（含新增 tabsNodeView 4 例，happy-dom 新 devDependency 21.0.4）                                                                                                                                                                                                                                                                              |
| site-renderer 全套 | `pnpm test`（apps/site-renderer）                                                          | 182 pass / 0 fail（含 ReaderLayout attachKdocTabs 后的真实构建路径）                                                                                                                                                                                                                                                                                         |
| admin-web 全套     | `node --experimental-strip-types --test src/tests/*.test.ts`（apps/admin-web）             | 首轮 607 中 3 fail，逐一归因修复后复跑：p2-t066（LinkPreviewPopover 登记 inventory、tabsNodeView contenteditable 白名单、原生 button 白名单、171 计数断言）、kdoc-render-parity（编辑器 tabs toDOM 壳补齐顶栏/面板结构，与共享渲染器类词汇同构，重建 kdoc-editor dist 后通过）、task-list（NodeView 注册名单更新为 taskItem + tabs）→ 最终 607 pass / 0 fail |
| admin-web lint     | `pnpm lint`（prettier + tsc + check-ui-boundaries）                                        | exit 0，171 TSX 全部登记                                                                                                                                                                                                                                                                                                                                     |
| 根 lint            | `PATH="$HOME/sdk/go1.25.5/bin:$PATH" node scripts/toolchain.mjs lint`                      | exit 0（`Toolchain OK: Go 1.25.5`；系统默认 go 为 1.26.10，须用仓库钉定 SDK 前缀，属既有环境约定）；附带修复 `pnpm add` 引入的 pnpm-lock.yaml 格式                                                                                                                                                                                                           |
| 视觉验证           | 真实 dist `renderKdocHtml` + 共享 styles.css 渲染 steps/tabs/details（details 含 open 态） | 连接线/顶栏页签/自绘角标全部按预期呈现（会话内截图确认）                                                                                                                                                                                                                                                                                                     |

未验证项（如实记录）：真实浏览器端到端（编辑态点击弹层定位、页签切换动画、details 展开手感）未在本会话执行；由既有验收形态（对应 P3-T036 类真实栈联合验收或下次人工走查）覆盖。`pnpm test`（根 test）未全量执行——本批次涉及的四个 workspace 套件已全部单跑通过。

## 4. 文件清单

- packages/kdoc-renderer：`src/render.ts`、`src/tabsBehavior.ts`（新）、`src/index.ts`、`src/styles.css`、`tests/render.test.ts`、`tests/tabs-behavior.test.ts`（新）、`tests/blocks-css.test.ts`（新）、`dist/*`（构建产物）
- packages/kdoc-editor：`src/core/tabsNodeView.ts`（新）、`src/core/extensions.ts`、`src/core/index.ts`、`src/core/styles.css`、`src/react/KdocEditor.tsx`、`src/react/chrome/DocumentToc.tsx`、`src/react/chrome/LinkPreviewPopover.tsx`（新）、`tests/core/tabsNodeView.test.ts`（新）、`package.json`（+happy-dom）
- apps/site-renderer：`src/layouts/ReaderLayout.astro`
- apps/admin-web：`src/components/sites/PreviewReader.tsx`、`src/tests/editor-blocks-edit-links.test.ts`（新）、`src/tests/p2-t066-cleanup-boundaries.test.ts`（171 计数）、`scripts/check-ui-boundaries.mjs`（两条白名单）
- docs/design/admin-ui-migration-inventory.json（LinkPreviewPopover 登记）
