# 下一会话提示词 — P3-T008（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T008 — 显式激活与无告警自动激活**。继续共享分支 `codex/phase-3-publishing`；不建逐 Issue 分支，不自动执行 P3-T009/其他任务，不推送/合并/部署。P3-T007 收尾提交以现场 HEAD 为准；开工记录 cwd、branch、HEAD、status 和 remote，保护已有提交、历史证据和用户修改。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 3、docs/issues/README.md、registry.json、GATES.md、DEPENDENCIES.md、TRACEABILITY.md、phase-3/README.md 和 P3-T008.md。核对 P2-EXIT、P3-T006 依赖证据，读取 P3-T005/T006/T007 evidence、commands 与固定 audit；T007 audit 在干净交付状态应通过，认领后的登记性漂移须解释，源码/历史契约/迁移保护失败先报告。P3-T008 仍 Planned / outline / owner null，完成 Refinement Before Ready 和正式规格复核后才 Ready → In Progress。

读取最终冻结设计决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX，核对发布详情/激活原型 `18c7f9d1a4f6471e8536625f93d3e645` 及附带修正。读 ADR-003/007/010/019/020/022/023/024、api/PROTOCOL.md、Publication V1 schema/integrity checker，并核对 publications.go、publication_builds.go、site_previews.go、Worker 构建实现、SitePreviewTab/PublicationBuildPanel/SitePublicationTab、siteService、scripts/admin-sites-core.mjs 和真实集成。冲突须记录具体文件/影响并暂停受影响实现，不发明产品规则。

已交付基线：OpenAPI 0.18.0 / 76 操作 / 46 路径，迁移 0022（22 份 / 60 表）。T005 不可变 Publication 固定 Manifest、全量 effective_theme 和 summary；T006 exact-snapshot 构建保存确定性 ZIP（Manifest、全主题、固定资源），成功仍待激活，尚非公开静态 Reader 页面。Worker 只选择性处理 publication-build-create，其余事件继续真实重试/死信。精确 artifact/state/inbox 同事务，最后一次投递失败原子记录 BUILD_INTERRUPTED/dead-letter，不可添加空确认消费者。

T007 新增 createSitePreview/getSitePreview/createSitePreviewBuild/getSitePreviewAssetContent：受限预览原子生成独立快照，读取重新检查管理员/当前有效负责人。配置 token、权限代、生命周期和项目编校/资源审计计数决定过期；内容级保守项目范围失效，Project 默认值和新快照/构建/预览不使现有预览过期。POST {} + 24h Idempotency-Key；重放固定身份但重算过期，新 key 才重解析。预览构建服务端再次检查 stale，过期返回409 PREVIEW_STALE。旧快照显式构建 API 仍可构建历史输入，不能等同新鲜草稿或合格预览。正文只消费固定批准修订/Snippet/素材，不查 latest。T007 不写 current_publication_id / activeTokens，不授予公开访问。保护这些语义和既有 OpenAPI 路径/Schema；不能因成功候选或过期预览误切换其他候选。

本项只实现精确成功候选的显式激活及事前主动勾选、成功且无告警时的可选自动激活。先细化持久构建前意图、候选/预览资格、当前激活绑定、并发/重试/权限撤销/归档/资源不可用和原子切换的正式契约/迁移。当前没有自动激活选项，不能从成功状态倒推用户已勾选；隐藏/回退/归档排除/导航丢弃不能被当作无告警。发布权限仅管理员/有效站点负责人；公开非 Public 来源风险确认仍由管理员且归 T011，不能绕过当前422门禁。激活固定旧资源和完整主题，不修改草稿，不重解析 latest；审计与当前指针/完整发布上下文必须同事务。读者搜索归 Phase 4，不以管理搜索伪装已交付。不得提前实现 T009 回滚/完整历史、T010 公开 Reader 或 T011 风险确认，不放行 P3-EXIT。

验收：根 toolchain:check/lint/test/build/validate-contracts/codegen:check、Admin test/build、真实 PostgreSQL/HTTP/RustFS/Worker 覆盖所有新操作与原子性/并发/幂等/撤权/归档/资源损坏/故障回滚，db smoke/constraints、server/worker smoke。Go PATH 使用 `$HOME/.go/go1.25.5/bin`。长检查使用非阻塞进程和持久日志，不把单次工具超时当通过；台账并行写需独立日志并锁定更新。协议批次已支持复用同一正式编译校验器以避免重复编译，保持所有历史断言与负例。浏览器服务 admin-web/dist，组件修改后必须重建；为 T008 分配新证据前缀，旧 PNG/report 恢复基线字节。当前脚本使用一次性容器/动态端口，无需停用户后端。新套件放在历史全局计数断言之后，不破坏已有验证。

建立 T008 固定基线 audit、命令台账及证据，保护其他 Issue/Gate、旧 API/fixture 前缀、0001～0022 SQL 和全部历史证据。验证适用加载/空/错误/身份拒绝/过期/键盘焦点/响应式；截图不证明权限或原子性。完成实现与验证先标 Review、本地提交候选，再单独自审（明确“自审，非独立审查”）或按用户另行授权独立复核，通过后才 Done。同步目标 Issue Execution Record、registry、STATUS、Phase 3 README、ADR/fixture。完成必要本地提交；仅准备下一候选可复制交接，不启动下一任务。
