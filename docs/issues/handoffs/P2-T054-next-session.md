# 下一会话提示词：P2-T054

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T054「Tailwind CSS 4 构建与样式兼容迁移」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T054.md、admin-ui-system-plan.md，以及 docs/design/admin-ui-system-spec.md、admin-ui-dependency-baseline.md 和 JSON 快照、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-051、docs/development/toolchain.md，以及 P2-T053 的最终证据（docs/issues/evidence/P2-T053.md 与 P2-T053-commands.json）。

沿用 codex/admin-ui-shadcn。活动分支起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，规划提交及 P2-T053 均在其后；先核对实际 HEAD 与工作区洁净度，不 reset、覆盖或清理其他修改。P2-T053 与前序合并推送授权均不代表本项应自动推送/合并/部署。

复核 registry 中 P2-T053 的 Done 证据后，将 P2-T054 由 Planned → Ready → In Progress，登记 Owner 与精确基线。

在 P2-T053 已冻结基线（Node 24.12.0、pnpm 12.21.0、TypeScript 5.9.3、React 19.3.1、Vite 8.3.8、@vitejs/plugin-react 6.3.0、Tiptap 3.34.0、Prettier 3.10.1、Playwright 1.65.1）之上，引入最新稳定 tailwindcss 与 @tailwindcss/vite（先重新核对官方 stable/latest、engines/peers 与发行说明，精确固定版本与锁文件，不可用 alpha/beta/rc 或跳过 peer 检查）；完成 Tailwind CSS 4 构建与样式兼容迁移：使用 @tailwindcss/vite、CSS-first tokens 与 @source 显式覆盖 apps/admin-web、packages/kdoc-editor 及后续 packages/ui，移除不再使用的 Tailwind 3 配置 / PostCSS 插件（禁止生产链路同时编译两版 Tailwind）。不借 CSS 升级改动信息架构、正文排版合同或发布主题语义，不提前引入 shadcn 组件或迁移业务页面组件（属于 T055+）。

逐项审计 Preflight、border/ring、shadow/radius、placeholder、opacity、hover、important 与动态类名；保留四套主题（pine/slate/warm/midnight）与 system 切换/刷新、工具栏命中区、表格导轨、Portal 层级、DatePicker、编辑器目录及 KDoc 正文渲染四表面一致性。

按新矩阵完成 U01、U02、U05、U06、U09、U11 适用项（无关项说明原因，不静默跳过）：运行根六项、管理端 dev/HMR/生产构建、Chromium/Firefox/WebKit 关键布局与编辑器 smoke、KDoc 四表面一致性检查，并与 P2-T053 保留的构建 JS/CSS 体积与页面交互基线做同环境对照（若触发 Spec 阈值必须定位优化或明确记录评审认可依据）。若修改 lockfile 须更新 codegen manifest 并核对合同与 Go 生成物零语义漂移；同步记录最低浏览器交集要求。记录 cwd、工具版本、命令、退出码、候选 SHA、结果与未验证/失败项；既有 V1 readiness 问题不因样式迁移自动结案。

完成先标 Review，单独自审范围/差异/证据/依赖，明确非独立审查，再标 Done；同步 Execution Record、registry、STATUS、迁移清单、版本表/ADR（如有调整）和证据。只做本地提交，不 push/merge/deploy。结束给出可直接复制的下一会话提示词 P2-T055，含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求；不要开始下一项，并将这一交接要求继续传递。
```
