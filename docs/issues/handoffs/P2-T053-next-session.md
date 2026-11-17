# 下一会话提示词：P2-T053

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T053「最新稳定前端工具链与依赖基线」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T053.md、admin-ui-system-plan.md，以及 docs/design/admin-ui-system-spec.md、admin-ui-dependency-baseline.md 和 JSON 快照、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、最终 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、ADR-051、docs/development/toolchain.md、P8-T007/P2-T052/P2-T046/P3-T019 和 P2-EXIT/P7-EXIT 的最终证据。

沿用 codex/admin-ui-shadcn。活动分支起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093，规划提交在其后；先核对实际 HEAD/工作区，不 reset、覆盖或清理别的修改。上轮已获用户授权合并并推送原分支；该授权不代表本次实现应自动推送/合并/部署。

复核 registry 中 P2-EXIT、P7-EXIT、P8-T007、P2-T046、P2-T052、P3-T019 的 Done 证据后，将目标 Planned→Ready→In Progress，登记 Owner 与精确基线。

统一升级本项规定的前端工具链至开工当日最新稳定版本：Node 最新稳定 LTS、pnpm、TypeScript、React/ReactDOM/类型、Vite/plugin-react、既有 Tiptap 家族和验证工具；重新核对官方 stable/latest、engines/peers/迁移说明，固定精确版本与锁文件。不可用 alpha/beta/rc，不静默降级或强制跳过 peer 检查。shadcn/Tailwind/UI 新依赖由 T054/T055 引入，本项不提前迁移页面或组件。Go/数据库/搜索/存储/Astro 框架不主动升级；共享工具链影响的 workspace 必须回归。正式 KDoc/OpenAPI/Publication/审核/发布语义保持不变。

检查 Node strip-types、TS checkJs/声明、pnpm 安装脚本/锁文件、Vite 构建、workspace 产物顺序；保留日期选择器、编辑器 TOC、引用/撤销功能。根版本检查中的硬编码也须同步，不能削弱断言。锁文件变化运行 codegen 并确认只产生预期指纹差异。

按 Issue 在独立干净 checkout 验证 frozen install、独立首次 test/build 和 CI checks 全流程，运行根六项及适用 editor/adapter/Reader 与真实 Core smoke，建立构建体积/页面性能基线。记录 cwd、工具版本、命令、退出码、候选 SHA、结果、未通过/未验证项。环境缺失不写通过。现有 V1 readiness 问题不因升级自动结案。

完成先标 Review，单独自审范围/差异/证据/依赖，明确非独立审查，再标 Done；同步 Execution Record、registry、STATUS、版本表/ADR 和证据。只做本地提交，不 push/merge/deploy。结束给出可直接复制的下一会话提示词 P2-T054，含目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求；不要开始下一项，并将这一交接要求继续传递。
```
