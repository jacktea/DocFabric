# P2-T037 新会话提示词

> 在 `/Users/xiaogang/github/jacktea/DocFabric` 仅实施 P2-T037「精确版本图片元数据与衍生预览」。先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、Phase 2 P2-E12、`docs/issues/phase-2/P2-T037.md`、同目录的 `asset-library-refactor-plan.md`、`docs/design/screens/project-asset-library-proposal.md`、`docs/adr/ADR-017-asset-versions.md`、`api/openapi.yaml`，以及 `docs/issues/evidence/P2-T035.md` 和 `docs/issues/evidence/P2-T036.md`。核对 P2-EXIT、P2-T035 和 P2-T036 的 Done 及验收证据。
>
> 以现场 Git 状态为准，预期沿用 `codex/phase-7-internal-knowledge-access` 上的 P2-T036 本地交付，OpenAPI 0.49.0，迁移至 0039。核对分支、HEAD、暂存区和工作区。保留现场已有的素材列表、选择器、预览、测试、工具链、规划、交接和日志改动。完成规格复核后标 Ready，认领时登记 Owner、基线和 In Progress。
>
> 交付精确版本的服务端图片能力、原始尺寸、缩略图和大图预览，区分声明 MIME、可插入能力、待处理、损坏与不支持状态。采用独立元数据和有界、可重入的 Worker 流程，覆盖存量补齐、新建、替换和失败重试。明确两档预览的尺寸、像素、内存、输出体积预算和 SVG 隔离，接入正式鉴权及 P2-T036 查询摘要。与 P2-T035 退役、生成并发及对象回收衔接，保留精确版本原件和历史 Publication。同步 OpenAPI、fixtures、生成物、前向迁移及 ADR-017。管理端与选择器切换由 P2-T038 交付。
>
> 使用隔离真实 PostgreSQL、RustFS、Core 和 Worker 验证图片类型与失败状态、历史版本、归档和撤权、补齐与重启、生成和清理并发、部分失败与重试，以及发布/回滚和原件摘要。按 Issue 执行根六项、`pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`、`pnpm worker:smoke`，记录 cwd、命令、退出码、证据和未验证项。先标 Review，再按自审结果同步 Issue、registry 和 STATUS。实现和证据仅本地提交，保留其他工作区改动。完成后提供 P2-T038 的可复制交接提示词，由后续会话认领。
