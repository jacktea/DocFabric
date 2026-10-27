# 下一会话提示词 — P3-T007（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T007 — 草稿预览与过期检测**。继续共享分支 `codex/phase-3-publishing`，不建逐 Issue 分支，不自动执行 P3-T008 或其他任务，不推送/合并/部署。P3-T006 本地收尾提交以现场 `git log -1` / HEAD 为准；开工重新记录 cwd、branch、HEAD、status 和 remote，保留全部已有提交/证据与用户修改。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 3、docs/issues/README.md、registry.json、GATES.md、DEPENDENCIES.md、TRACEABILITY.md、phase-3/README.md 和 P3-T007.md。核对 P2-EXIT 与 P3-T005 Done 证据，读取 P3-T005/P3-T006 的 evidence、commands 和固定 audit；前任 audit 在干净交付状态应通过，认领后发生目标登记漂移须逐项解释，历史源码/fixture/迁移保护失败先报告。P3-T007 仍为 Planned / outline / owner null，完成 Refinement Before Ready 和正式规格复核后才 Ready → In Progress，不把 handoff 当成已认领。

产品/UI 必读最终冻结决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX，以及草稿预览原型 `1d98e9d9bf7848bab6433741fedcdd0c`、发布详情 `18c7f9d1a4f6471e8536625f93d3e645` 与附带纠正。读取 ADR-003/007/019/020/021/022/023、api/PROTOCOL.md 和 Publication V1 schema/integrity checker，核对真实实现：`backend/internal/core/publications.go`、`publication_builds.go`、`backend/internal/worker/publication_builds.go`、`SitePublicationTab.tsx`、`PublicationBuildPanel.tsx`、`siteService.ts`、`scripts/admin-sites-core.mjs` 与真实集成套件。设计冲突记录具体文件/影响后暂停受影响实现，不发明产品规则。

已交付基线：OpenAPI 0.17.0 / 72 操作 / 42 路径，迁移 0021（21 份 / 58 表）。T005 提供不可变 `publications`（Manifest + 全量 effective_theme + summary），T006 为既有快照建立 build。四个新操作 createPublicationBuild/listPublicationBuilds/getPublicationBuild/getPublicationBuildContent；创建必须 `{retryOf:null|failedBuildId}` 和 24h Idempotency-Key。Worker 首次选择性消费 core.change.v1 的 publication-build-create/publication_build，其他事件仍真实失败/重试/死信，不可添加空确认消费者。状态 queued/resolving/validating/building/succeeded/failed 可观察；成功候选 ZIP 为 manifest.json + effective-theme.json + 固定资源，非已渲染读者页面、非预览资格、非激活。持久 event-ID inbox 与最终 artifact/state 同事务，外层 claim 稍后提交；失败保留、显式重试生成新关联候选。存储和完成准入失败可留下未引用对象，清理策略未实现。构建限管理员/当前有效负责人，归档与权限撤销在准入/最终完成均检查；当前指针与草稿不写入。

本项范围：实现有身份限制的草稿预览、解析错误/告警，以及 Site 配置/内容发生变化后预览过期的检测；不能用旧预览覆盖新草稿，不能把成功候选等同当前草稿或已激活内容。先细化真实快照/候选/预览上下文关系、过期判断及失效源，按正式 OpenAPI/Schema/迁移增量交付；不复制长期 KDoc 格式、不绕开既有固定依赖/权限边界。构建不会重新解析，是否生成新快照应在 Core 的受控预览流程明确设计，不能让 Worker 查 latest。不提前实现 T008 激活/自动激活、T009 回滚/完整发布历史、T010 公开 Reader 或 Phase 4 搜索。`current_publication_id` 和 activeTokens 的变动只归对应后续任务，不能为演示伪造。

验证与交付：根 toolchain:check/lint/test/build/validate-contracts/codegen:check、admin tests/build、真实 PostgreSQL/HTTP/RustFS 集成覆盖全部新操作与权限/失效/并发/失败路径，db smoke/constraints、server/worker smoke。Go PATH 使用 `$HOME/.go/go1.25.5/bin`。根 test 约两分钟，单次工具 60s 超时不能计通过，使用持久日志和非阻塞运行；记录实际 cwd/命令/退出码。浏览器脚本服务 admin-web/dist，改组件必须重建；延续前缀 `preview-*` 并为 P3-T007 分配截图路径，历史 PNG/report 恢复已有字节。当前脚本使用一次性数据库/RustFS与动态端口，不需要停用户后端。新增套件不要破坏前任“快照初始为空”等全局计数假设；现有 build 套件在 z\_ 文件末尾执行。检查适用的加载/空/错误/身份拒绝/过期/键盘焦点/三档响应式；截图不证明权限和原子性。

建立 P3-T007 固定基线审计、命令台账和证据，保护既有 API 条目、fixture 历史前缀、0001～0021 SQL、其他 Issue/Gate 和历史证据。实现与验证完成先标 Review 并本地提交候选，再单独自审（明确“自审，非独立审查”）或按另行授权独立复核，通过后才 Done；同步目标 Issue Execution Record、registry、STATUS、Phase 3 README，涉及架构/契约补 ADR/fixture。完成必要本地提交；只准备下一候选的可复制提示词，不启动下一任务或放行 P3-EXIT。
