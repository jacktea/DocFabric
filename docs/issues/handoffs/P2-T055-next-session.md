# 下一会话提示词：P2-T055

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T055「shadcn 共享组件包与语义主题」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T055.md、admin-ui-system-plan.md，以及 docs/design/admin-ui-system-spec.md、admin-ui-dependency-baseline.md 和 JSON 快照、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-051、docs/development/toolchain.md，以及 P2-T054 的最终证据（docs/issues/evidence/P2-T054.md 与 P2-T054-commands.json）。

沿用 codex/admin-ui-shadcn。活动分支起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，规划提交、P2-T053 与 P2-T054（实现候选 073b01bb3f0dea6f58780598f5acf24b73eee637 及收口提交）均在其后；先核对实际 HEAD 与工作区洁净度，不 reset、覆盖或清理其他修改。前序本地提交与合并推送授权均不代表本项应自动推送/合并/部署。

复核 registry 中 P2-T054 的 Done 证据后，将 P2-T055 由 Planned → Ready → In Progress，登记 Owner 与精确基线。

在 P2-T053 / P2-T054 已冻结基线（Node 24.12.0、pnpm 12.21.0、TypeScript 5.9.3、React 19.3.1、Vite 8.3.8、@vitejs/plugin-react 6.3.0、Tailwind CSS 4.3.5 + @tailwindcss/vite 4.3.5、Tiptap 3.34.0、Prettier 3.10.1、Playwright 1.65.1）之上，按官方最新稳定版本重新核对并精确固定 `shadcn` CLI 与组件所需运行依赖（如 `radix-ui` / `class-variance-authority` / `clsx` / `tailwind-merge` / `tw-animate-css` / `lucide-react` / `@axe-core/playwright` / `sonner` 等，仅装本项实际需要且不与 `@radix-ui/react-*` 混装重复实现）：
1. 新增 `packages/ui`（`@docfabric/ui`）作为唯一共享基础组件来源（仅依赖 UI 技术，不依赖 admin、Core、KDoc 或 renderer；React 作为 peer dependency，避免重复 React 实例和循环依赖），真实 `lint/format/test/build` 与 `exports` 接入根调度 `scripts/toolchain.mjs`。
2. 配置 `apps/admin-web/components.json`（及 workspace 所需配置），统一 aliases/style/iconLibrary，`rsc=false`，消费端 `apps/admin-web/src/index.css` 的 `@source "../../../packages/ui/src/**/*.{ts,tsx}"` 已预先接通并验证。
3. 交付 Spec 要求的全部基础组件：Button、Input、Textarea、Label/Field、Checkbox、RadioGroup、Switch、Select/Combobox、Dialog/AlertDialog、Sheet、Popover、DropdownMenu、Tooltip、Tabs、Badge、Card、Separator、ScrollArea、Table、Pagination、Skeleton、Alert、Progress、Calendar/DatePicker、Toast；保留四套主题（pine/slate/warm/midnight）及 `system` 切换/持久化，语义 tokens 覆盖 `primary/surface/foreground/muted/border/ring/destructive/success/warning/info`，保证 Portal 与 Toast 从主题根继承，且不污染 KDoc 正文与 Site Theme preview。
4. 新增组件展示与交互验收入口（覆盖所有变体、loading/disabled/error、嵌套弹层）；旧 `Select`/`OverlayDialog`/`DatePicker` 暂以有清退记录的兼容层接入，禁止业务页直接导入 Radix；记录每份上游 shadcn 组件源码的 registry URL、获取时刻、CLI 版本、源码哈希/提交（可获取时）、本地定制与许可证。不提前迁移业务页面（页面模式与样板属 P2-T056，各业务模块属 P2-T057+）。

按新矩阵完成 U02、U03、U04、U05、U06、U10 适用项（无关项说明原因，不静默跳过）：运行根六项、干净 worktree 冻结安装测试/构建、`@docfabric/ui` 交互单测、axe 扫描、Portal 嵌套/焦点恢复/中文日期清空键盘与四主题浏览器实测（如执行环境沙箱仍阻塞 Firefox 启动须如实记为未验证，或补测可用桌面浏览器）。若修改 lockfile 须更新 codegen manifest 并核对合同与 Go 生成物零语义漂移。记录 cwd、工具版本、命令、退出码、候选 SHA、结果与未验证/失败项；既有 V1 readiness 问题不因 UI 组件交付自动结案。

完成先标 Review，单独自审范围/差异/证据/依赖，明确非独立审查，再标 Done；同步 Execution Record、registry、STATUS、迁移清单、版本表/ADR（如有调整）和证据。只做本地提交，不 push/merge/deploy。结束给出可直接复制的下一会话提示词 P2-T056，含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求；不要开始下一项，并将这一交接要求继续传递。
```
