# 下一会话提示词 · P2-T061

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T061「素材库预览上传与选择器迁移」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/{README.md,registry.json,GATES.md,admin-ui-system-plan.md}、docs/issues/phase-2/{README,P2-T061,asset-library-refactor-plan}.md。读 docs/design/ 下的 admin-ui-system-spec.md、admin-ui-dependency-baseline.md、admin-ui-dependency-snapshot.json、admin-ui-acceptance-matrix.md、admin-ui-migration-inventory.json、decisions.md 最终冻结章节、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md、screens/project-asset-library-proposal.md 及关联原型和纠正。读 docs/development/toolchain.md、ADR-017、ADR-051、api/openapi.yaml 中正式素材/文件夹/预览/上传/鉴权操作，以及 packages/{publication-schema,kdoc-schema}/README.md 中精确 Asset 引用与 AltText 合同。复核 docs/issues/evidence/{P2-EXIT-rejudgment,P2-T040,P2-T056,P2-T060,P8-EXIT-release-readiness-r2}.md 与 P2-T040/P2-T060 命令台账。

沿用 codex/admin-ui-shadcn，活动起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093。T060 实现候选为 ef6de2ce5bad23b633fb2f75471b80de6041c543，现以其后 P2-T060 Done 收口提交为下一会话开工基线。检查实际分支、HEAD、前序提交、暂存区和工作区，保留已有分层验证等未提交修改。复核 P2-EXIT、P2-T056、P2-T040 已 Done 及真实证据。按 Planned → Ready → In Progress 登记 Owner 和实际精确基线。

仅迁移 components/assets、编辑器素材选择入口及必要 preview/共享适配。覆盖网格/列表、一级文件夹、服务端查询、批量移动、上传/替换进度及失败重试、清理确认、图片/PDF 全屏预览与素材选择。保留精确版本、AltText 覆写、旧 Publication 固定版本、授权过滤、幂等重试和按需加载。复现并记录既有素材目录原件请求问题，后端缺陷另立任务。沿用冻结依赖和 @docfabric/ui/patterns，禁止直连 Radix/Base UI、客户端替代服务端查询、无授权扩大到三类编辑器主体。

沿用 Tier 1。运行 pnpm format、pnpm --filter @docfabric/ui --filter @docfabric/admin-web lint、pnpm --filter @docfabric/ui --filter @docfabric/admin-web test、pnpm --filter @docfabric/admin-web build。单次真实 Core/PostgreSQL/Chromium 联合回归复用 P2-T040 的真实上传、替换/旧版本、附件、文件夹和权限旅程。覆盖 U02–U08、U11 适用项，并记录 waterfall、零批量原件、预览按需请求与取消、嵌套 Portal/Esc/焦点和滚动锁、axe、1440px/390px、pine/midnight 及 Active Publication 对照。未改依赖、Go、契约/KDoc、渲染端或根任务脚本时，按 DEFERRED_TO_T066 / DEFERRED_TO_T067 登记根/peers、clean 冻结重装、全量 Core/契约/KDoc、WebKit/Firefox 与联合性能项。记录实际命令、cwd、退出码、版本、候选 SHA、结果、缺口和证据。既有 V1 readiness 缺口继续跟踪。

先标 Review，再单独自审范围、差异、前置和证据。验收满足后标 Done，注明自审性质，同步 Issue、registry、STATUS、迁移清单、P2-T061.md 和 P2-T061-commands.json。仅本地提交，不 push、merge、deploy。结束交付可复制下一会话提示词，继续传递必读、基线、边界、依赖、验收、自审和本地提交要求。不要启动下一项。
```
