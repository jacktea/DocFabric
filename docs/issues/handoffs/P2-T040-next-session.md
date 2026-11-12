# P2-T040 新会话提示词

> 在 `/Users/xiaogang/github/jacktea/DocFabric` 仅实施 P2-T040「全屏预览、图片与 PDF 文件流程、联合验收」。先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、[Issue 执行约定](../README.md)、`registry.json`、Phase 2 P2-E12、P2-T040 Issue、[素材库重构计划](../phase-2/asset-library-refactor-plan.md)、[设计参考](../../design/screens/project-asset-library-proposal.md)、[最终设计决定](../../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[原型纠正](../../design/REVIEW-INDEX.md)与[状态矩阵](../../design/STATE-ACCEPTANCE-MATRIX.md)。再读 ADR-017（含 P2-T035～P2-T039 增补）、OpenAPI 0.51.0 与 P2-T036～P2-T039 的验收证据，以及 P2-T025、P2-T026、P2-T035。
>
> 以现场 Git 为准。预期基线为 `codex/phase-7-internal-knowledge-access` 上的 P2-T039 本地收尾提交，OpenAPI 0.51.0 / 162 操作 / 41 迁移 / 113 表。检查 HEAD、暂存区与工作区，逐项核对并保留现有素材库、选择器、文件夹、测试与脚本改动；不要清理或覆盖他人工作。规格复核后标 Ready，认领时记录 Owner、实际基线与 In Progress。
>
> 交付：管理详情与选择器的显式全屏查看器（适应窗口/缩放/拖动/复位/Esc、关闭后焦点回到触发控件、默认读大图、只有显式「查看原图」或「下载」才读精确版本原件、版本与并发替换跟随显式选择）；管理端上传/替换明确 PNG、JPEG、WebP、SVG、PDF 与 8 MiB 上限，落入 P2-T037 的服务端识别口径（必要时在正式 OpenAPI/ADR/fixtures 增加显式管理端校验模式，旧调用保持既有通用契约）；批量上传逐文件进度、失败原因与重试（失败重试不得重复创建、同名可保留独立素材、显式替换绑定已有素材 ID）；PDF 在附件模式可选、以图标与信息展示并可下载、不作为图片插入；联合回归管理页、文档与 FAQ 选择器、直接上传、版本历史、草稿恢复、真实发布构建/激活/回滚与素材清理。
>
> Non-goals：在线 PDF 阅读、新的媒体类别、原始文件传输升级、读者站点预览组件与生产数据迁移。
>
> 验证：在仓库根运行根六项、`pnpm --dir apps/admin-web test`、`pnpm core:integration`、`pnpm worker:smoke`；若有迁移再跑 `pnpm db:smoke`、`pnpm db:constraints`。用真实 PostgreSQL/RustFS/Core/Worker 与 Chromium：核对全屏查看器的鼠标/键盘、缩放/拖动/复位/Esc 与焦点恢复，证明请求记录里只有显式动作读取原件；实测 MIME 不符、超过上限、解码失败、同名、部分失败与重试、既有其他媒体类型与旧客户端；用约 2,400 条素材复核分页、跨文件夹查找、原始宽高与视口缩略图，并覆盖移动/上传/替换/清理后的列表与选择器刷新、未提交正文与替代文字保留；验证旧 Publication 仍用锁定原件、回滚正常、被引用素材受保护、清理后原件与衍生对象不可访问并最终回收。
>
> 可复用 `scripts/asset-folders-core.mjs` 与 `scripts/asset-library-core.mjs` 的隔离栈、真实登录与 `page.on("request")` 骨架（一次性 PostgreSQL/RustFS/Meilisearch、`identity-bootstrap --email/--password`、`dist` + `/api` 代理）；真实栈脚本需要先 `pnpm --dir apps/admin-web build`（脚本会断言 `dist/index.html` 存在）。`pnpm-lock.yaml` 的既有 Prettier 漂移在格式化副本上跑 lint 后按 SHA-256 恢复；契约或迁移变更时同步 codegen 生成物、fixtures、事件枚举、投影分类与各脚本中的冻结计数（`openapi-contract.test.mjs`、`api-protocol.test.mjs`、`search-projection-contract.test.mjs`、`db-migrate.test.mjs`、`db-smoke.mjs`、`db-constraints.mjs`、`core-integration.mjs` 的 `-run` 白名单）。
>
> 记录 cwd、命令、退出码、结果、未通过项、证据路径与未验证项；先标 Review，按自审结果同步 Issue Execution Record、`registry.json` 与 `STATUS.md`。仅本地提交，不 push/merge/deploy。
