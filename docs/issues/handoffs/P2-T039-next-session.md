# P2-T039 新会话提示词

> 在 `/Users/xiaogang/github/jacktea/DocFabric` 仅实施 P2-T039「一级文件夹与素材批量整理」。先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、[Issue 执行约定](../README.md)、`registry.json`、Phase 2 P2-E12、P2-T039 Issue、[素材库重构计划](../phase-2/asset-library-refactor-plan.md) 与[设计参考](../../design/screens/project-asset-library-proposal.md)、[最终设计决定](../../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[原型纠正](../../design/REVIEW-INDEX.md)与[状态矩阵](../../design/STATE-ACCEPTANCE-MATRIX.md)。再读 ADR-017、OpenAPI 0.50.0 与 P2-T036～P2-T038 的验收证据。核对 P2-T038 的 Done 与实际证据（[验收](../evidence/P2-T038.md)、[命令台账](../evidence/P2-T038-commands.json)、`logs/P2-T038/`、截图 `docs/issues/evidence/screenshots/p2-t038-*.png`）及 P2-EXIT、P2-T037、P7-T008。
>
> 以现场 Git 为准。预期基线为 `codex/phase-7-internal-knowledge-access`（P2-T038 的本地收尾提交，含此前未提交的素材 UI/字体/锁文件工作树），OpenAPI 0.50.0 / 156 操作 / 40 迁移 / 110 表。检查 HEAD、暂存区与工作区，逐项核对并保留现有素材库、选择器、测试与依赖锁文件改动；不要清理或覆盖他人工作。规格复核后标 Ready，认领时记录 Owner、实际基线与 In Progress。
>
> 交付 Project 一级文件夹与可空素材归属：前向迁移、正式 API、目录平级且项目内名称唯一（明确规范化与冲突语义）、旧素材默认「未分组」、空目录删除与存在素材时的先移动、上传/移动/删除并发由数据库约束和事务保证。查询支持「全部素材」「最近添加」「未分组」及具体文件夹，文件夹与查询条件绑定游标；跨文件夹搜索显示并打开所在位置。归档、跨 Project、无权限目录写入由 Core 拒绝。管理端加文件夹导航、当前位置、创建/改名/删除、上传目标、当前页批量「移动到」，提交明确素材 ID 与库元数据并发依据；单次移动事务全成或返回冲突，失败保留反馈与重试。移动只改库元数据并纳入既有并发与清理候选复核，保留素材 ID、精确版本、引用、原件与预览对象键；选择器只提供浏览与搜索定位。审计/事件按现行 Core 契约落实，沿用 P2-T038 已交付的 `queryAssets` 单页、防抖、可视缩略图与占位口径。
>
> Non-goals：深层目录、标签、跨 Project 移动、目录级权限、递归删除、跨页选择、拖放移位。全屏与上传类型规则留给 P2-T040。
>
> 验证：在仓库根运行根六项、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`、`pnpm --dir apps/admin-web test`。使用真实 PostgreSQL/RustFS/Core（必要时 Worker）验证目录事务、重名、非空删除、上传/删除竞争、并发移动、归档与权限、移动后文档/FAQ 仍读取原 ID 且版本/AltText/预览/旧发布不变、清理候选复核。用 Chromium 走查目录导航、创建/改名/删除、上传归位、未分组、跨文件夹搜索定位、一页多项移动再移回、空态/冲突/重试、键盘与窄屏，并复验真实分页与可视缩略图请求数。可复用 `scripts/asset-library-core.mjs` 的隔离栈与真实登录骨架（一次性 PostgreSQL/RustFS/Meilisearch、`identity-bootstrap --email/--password`、dist + `/api` 代理、`page.on("request")` 计数）；`pnpm-lock.yaml` 的既有 Prettier 漂移以格式化副本跑 lint 后按 SHA-256 恢复。
>
> 记录 cwd、命令、退出码、结果、未通过项、证据路径与未验证项；先标 Review，按自审结果同步 Issue Execution Record、`registry.json` 与 `STATUS.md`。仅本地提交，不 push/merge/deploy。完成后提供 P2-T040 的可复制交接。
