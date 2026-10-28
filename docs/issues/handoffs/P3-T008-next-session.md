# 下一会话提示词 — P3-T008（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T008 — 显式激活与无告警自动激活**。继续共享分支 `codex/phase-3-publishing`；不建逐 Issue 分支，不自动执行 P3-T010（依赖虽已满足但本交接只选择 T008）或其他任务，不推送/合并/部署。P3-T011 关闭提交以现场 HEAD 为准；开工记录 cwd、branch、HEAD、status 和 remote，保护已有提交、证据及用户修改。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 3、docs/issues/README.md、registry.json、GATES.md、DEPENDENCIES.md、TRACEABILITY.md、phase-3/README.md 与 P3-T008.md。核对直接依赖 **P2-EXIT、P3-T006、P3-T007、P3-T011** 的 Done 证据（T011 Done / self_review_passed，提交 `488f2eb`/`4570a44`），并读取 T005/T006/T007/T011 evidence、commands 和固定 audit。T011 audit 在干净交付状态应通过；认领后的登记漂移须逐项解释；历史源码/契约/迁移保护失败先报告。T008 仍 Planned / outline / owner null，须完成 Refinement Before Ready 和冻结规格复核，再 Ready → In Progress；交接不等于已认领。P3-T010 依赖同样已满足但保持 Planned，仅可另备交接。

读取最终冻结设计决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、发布详情与激活原型 `18c7f9d1a4f6471e8536625f93d3e645` 及附带纠正（发布记录 `2525022b…` 属 T009 历史，不混淆）。读 ADR-003/007/019/020/021/022/023/024/025、api/PROTOCOL.md、Publication V1 schema/integrity checker。核对真实 Worker 构建终态（queued/resolving/validating/building/succeeded/failed、BUILD_INTERRUPTED、显式 retry）、publication_builds.go/worker、publications.go（manifest/effective_theme/summary、strong ETag、不可变触发器）、sites.go（current_publication_id 只读列、Site ETag 覆盖范围）、site_previews.go（`createSitePreviewBuild` 的 PREVIEW_STALE 准入——ADR-024 明确「未来激活必须实现自己的精确候选准入」）、siteService 与 SitePublicationTab/PublicationBuildPanel/SiteManagementView/admin-sites-core.mjs。冲突记录具体文件/影响，暂停受影响实现，不发明产品规则。

当前交付基线为 OpenAPI **0.19.0 / 78 操作 / 47 路径**、forward **0023（23 迁移 / 62 表）**、27 来源 / 35 写操作。已冻结事实：构建只产候选制品，成功≠激活；`current_publication_id` 恒 null、`activeTokens`（SiteThemeResolution 内）恒 null——激活基线数据源是 publications 行内完整 8 令牌 `effective_theme`（T005 冻结）；manifest 只携带 4 令牌子集；快照/构建/预览均不可变，历史制品回滚属 T009。告警语义已定：hidden/fallback/归档 Space 排除/navDroppedPages 是告警；显式旧快照构建与受限预览构建不改草稿、不冒充当前新鲜资格。

本项只实现：**项目管理员/站点负责人的显式激活**——精确候选比较（当前指针 vs 目标 succeeded Publication，含告警差异呈现）、授权确认、原子指针切换到精确成功 Publication（防混搭导航/正文/素材/主题/搜索上下文），`activeTokens` 以行内 `effective_theme` 填充（需显式版本化路径，不静默加字段），激活原子事件+配对审计（新 operation/kind 枚举增量），24h 幂等/并发单胜/晚失败回滚、归档 Project/Site 409、撤权后准入重检、失败绝不损坏当前指针；以及**无告警自动激活**——仅当触发构建时事前勾选、构建成功且零告警（任一告警含 Locale 回退/隐藏/归档排除/导航丢弃都不得自动激活，成功状态不能吞掉告警），自动激活路径保留勾选意图与审计，不可由 Manifest 倒推勾选。先按真实契约细化：候选准入（精确 build/publication/site/project 一致性、succeeded 终态、当前制品存在性）、切换与 token 填充的事务边界、预览构建队列产物的自动激活资格、并发激活/构建完成竞争、失败路径（构建失败/制品缺失/摘要不符）与失败后的站点状态。冻结规则未细化的语义无法由现有资料解决时，记录具体冲突，不私自发明。

不提前实现 T009 回滚/完整历史、T010 公开 Reader、T012 停用、Phase 4 读者搜索投影或 Phase 7 私有运行时鉴权。不重写不可变 Publication/构建/预览行；不改已有批准与编校语义；不删除历史构建失败证据；不伪造 activeTokens（无激活时保持 null）或公开站点已发布。现有 Public-only 快照、构建、受限预览、Audience 风险确认及无风险正常路径必须继续工作；激活绝不重跑漏斗或按当前草稿重估风险（快照不可变即生成时已确认）。

验收：根 toolchain:check/lint/test/build/validate-contracts/codegen:check、Admin test/build、真实 PostgreSQL/HTTP/RustFS/Worker 覆盖显式激活/自动激活勾选与未勾选/含告警不自动/撤权/归档/并发激活单胜/幂等重放/换体拒绝/晚失败回滚/失败后指针不变/audit 配对，db:smoke、db:constraints、server:smoke、worker:smoke。Go PATH 使用 `$HOME/.go/go1.25.5/bin`。使用非阻塞进程和持久日志，不将工具超时计通过；并行台账须分配独立日志并锁定更新。协议不可变批次支持复用正式编译校验器，保留历史断言及负例，不放宽测试超时掩盖问题；新幂等 POST 记得同步 `scripts/api-protocol.mjs` 的 IDEMPOTENCY 白名单，新集成套件用 `z_` 前缀、加 runner `-run` 白名单并发 LIVE_CONTRACT 捕获（T011 教训见台账）。

浏览器服务 admin-web/dist，改组件后先重建。为 T008 分配独立截图路径（`P3-T008-activate-*`），历史 PNG/report 恢复基线字节；现有脚本使用一次性容器/动态端口，无需停用户后端。覆盖加载/空/错误/权限拒绝、候选比较、确认对话、激活成功/失败、自动激活勾选与告警拦截、键盘焦点和三档响应式；截图不证明权限或事务原子性。新增套件放在旧全局计数断言之后，避免破坏先前验收。

建立 T008 固定基线审计、命令台账和证据，保护旧 API/fixture entries及sequences前缀、0001～0023 SQL、其他 Issue/Gate 与历史证据。完成实现与验证先标 Review，本地提交候选，再单独自审（明确"自审，非独立审查"）或按用户另行授权独立复核，通过后才 Done。同步目标 Issue Execution Record、registry、STATUS、Phase 3 README、相关依赖说明和 ADR/fixture。完成必要本地提交；完成后仅准备下一候选（P3-T009 或 P3-T010）提示词，不启动下一任务或放行 P3-EXIT。
