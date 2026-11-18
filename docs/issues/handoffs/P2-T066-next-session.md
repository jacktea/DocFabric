# P2-T066 下一会话交接提示词

可直接复制以下提示词到下一独立会话启动 **P2-T066**：

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T066「旧组件清退与一致性约束」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/GATES.md（P2-EXIT / P3-EXIT / P5-EXIT / P7-EXIT 相关证据）、docs/issues/phase-2/{README,P2-T066}.md、docs/issues/admin-ui-system-plan.md。再读 docs/design/ 下的 admin-ui-system-spec.md、admin-ui-dependency-baseline.md、admin-ui-acceptance-matrix.md（含分层验证策略 Tier 3 静态收口关口）、admin-ui-migration-inventory.json、decisions.md 最终冻结章节、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md。读 docs/development/toolchain.md、ADR-051 与 P2-T055/056/057/058/059/060/061/062/063/064/065 交付证据（尤其 P2-T064.md、P2-T065.md 与各自 commands.json）。

沿用 codex/admin-ui-shadcn（P2-T065 实现候选 ca308d38a9da984201ad4f985a3ed6e284bb6b17，docs 收口提交在其后；活动起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093）。先核对实际分支、HEAD、工作区与前序 P2-T057～P2-T065 全部 Done 证据，保留已有未提交修改，不 reset、覆盖或清理其他任务工作；以实际 HEAD 登记 Owner 与精确基线，按 Planned → Ready → In Progress 执行。

严格限定 P2-T066 范围：
1) 清退已迁移模块的兼容层与旧依赖：删除无消费者的 apps/admin-web/src/components/common/{Select,DatePicker,datePickerModel,OverlayDialog,Icon,ConsoleLayout,ListStates}.tsx 等旧 shim、apps/admin-web/src/theme/{consoleThemes,ThemeProvider}.ts(x) 旧转发（按真实导入图清理）与 packages/kdoc-editor / DocumentEditor 等残留兼容接口（如已可安全替换为 ModalDialog 的旧 EditorDialog 或其冗余 CSS 映射）；清除无用 material-symbols / 旧 CSS 色阶映射（index.css 遗留控件/色阶规则，如 .editor-action/.console-palette/.text-amber-* 覆盖等，同时确保 .kdoc-body 四表面一致性不被破坏）。禁止误删业务行为或通过删测试过关，编辑器专用 SVG/file input/contenteditable/node-view 须列明具体原因白名单。
2) 收口 admin-ui-migration-inventory.json 与 check-ui-boundaries.mjs：确保现存每个 TSX 文件都有明确迁移归属与最终证据（含新增组件/测试），把全部边界与禁令检查接入实际根 lint/test；源码结构测试改写须按稳定语义对齐并保留原有安全断言。
3) 若顺带触及 P2-T064/P2-T065 遗留观察项（如 DocumentEditor 其余旧 className、Icon/material-symbols 清退或 T064 图片/表格边界自检），仅在 P2-T066 范围边界内处理或如实记录；禁止在 P2-T066 大规模无关重构服务层或后端。

执行 admin-ui-acceptance-matrix.md 的 Tier 3 静态收口关口：
- 收口前序所有常规模块（P2-T058～P2-T065）暂缓的全局静态检查：**完整根六项**（`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`，均需显式 `PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`）、`pnpm peers check`、唯一 `react` 依赖图审计、全量 `admin-ui-migration-inventory.json` 与 UI/图标/原生控件白名单核验；`#/ui-showcase` 展示页全状态与主题回归（建议 Chromium 实测 0 axe 违规）；`node scripts/kdoc-render-consistency.mjs` 四表面复验（注意 `vite preview` 子进程可能在报告输出后占用 stdout 管道）。
- 干净 `detached worktree` 冻结重装、全端 `core:integration` 与全跨浏览器/全矩阵/性能基线由下一关口 P2-T067 集中执行（如在 T066 未做干净 worktree 重装则明确标记 DEFERRED_TO_T067）。

完成后先标 Review，单独自审（明确“自审，非独立审查”）范围、差异、白名单、根六项与前置依赖，满足验收后标 Done。同步 P2-T066 Execution Record、registry、STATUS、admin-ui-migration-inventory.json、P2-T066.md/P2-T066-commands.json 证据与 docs/issues/handoffs/P2-T067-next-session.md。仅本地提交，禁止自动 push、merge 或 deploy；交付 P2-T067 下一会话提示词，不启动 P2-T067。
```
