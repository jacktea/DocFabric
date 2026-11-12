# P2-T036 新会话提示词

> 在 `/Users/xiaogang/github/jacktea/DocFabric` 中，仅实施 P2-T036「素材服务端查询与当前版本摘要」。先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、Phase 2 P2-E12、`docs/issues/phase-2/P2-T036.md`、`docs/issues/phase-2/asset-library-refactor-plan.md`、`docs/design/screens/project-asset-library-proposal.md`、`docs/adr/ADR-017-asset-versions.md`、`api/openapi.yaml` 和 P2-T035 回收证据。核对 P2-EXIT、P2-T035 的 Done 与验收证据。
>
> 规划参考为 `codex/phase-7-internal-knowledge-access@57618b2`，OpenAPI 0.48.0、迁移至 0038。检查现场 HEAD、分支和工作区。保留已有素材列表、选择器、预览、测试、工具链、交接和日志等改动。按 Issue 完成规格复核后标 Ready，认领时登记 Owner、基线和 In Progress。
>
> 交付正式 Core 分页查询，支持按名称或默认替代文字搜索、按版本媒体类型筛选、稳定排序，并在每页返回当前版本摘要。校验 Project 授权与游标作用域，保留旧列表/精确版本/原件契约，明确并发、过期与回收后游标行为。同步 OpenAPI、fixture、codegen、ADR 与必要的前向迁移。图片尺寸和衍生预览由 P2-T037 交付，管理端切换由 P2-T038 交付。
>
> 在隔离的真实 Core 与 PostgreSQL 环境验证约 2,400 条素材、排序与权限路径、回收后读取和旧契约回归。按 Issue 执行根六项、`pnpm core:integration` 和适用的数据库检查，记录 cwd、命令、退出码、证据和未验证项。先标 Review，再按自审结果同步 Issue、registry 与 STATUS。实现及证据只做本地提交，保留工作区其他改动。完成后提供 P2-T037 的可复制交接提示词，由后续会话认领。
