# 下一会话提示词 — P3-T011（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T011 — 公开访问与 Audience 风险确认**。继续共享分支 `codex/phase-3-publishing`；不建逐 Issue 分支，不自动执行 P3-T008 或其他任务，不推送/合并/部署。P3-T007 收尾提交以现场 HEAD 为准；开工记录 cwd、branch、HEAD、status 和 remote，保护已有提交、证据及用户修改。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 3、docs/issues/README.md、registry.json、GATES.md、DEPENDENCIES.md、TRACEABILITY.md、phase-3/README.md 与 P3-T011.md。核对直接依赖 **P2-EXIT、P3-T001、P3-T002** 的 Done 证据，并读取 P3-T005/T006/T007 evidence、commands 和固定 audit。T007 audit 在干净交付状态应通过，认领后的登记漂移须逐项解释；历史源码/契约/迁移保护失败先报告。T011 仍 Planned / outline / owner null，须完成 Refinement Before Ready 和冻结规格复核，再 Ready → In Progress；交接不等于已认领。**T008 依赖 T006、T007、T011，当前 T011 尚未完成，因此不能按编号顺序提前执行 T008。** T010 也有已完成依赖，但本交接只选择 T011 以打通激活前置门禁。

读取最终冻结设计决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、访问与鉴权原型 `b66cb4a5efe4468491a2f325956e1247` 及附带纠正。读 ADR-003/007/010/019/020/021/022/023/024、api/PROTOCOL.md、Publication V1 schema/integrity checker。核对真实 Site Draft、权限、sources/resolution、publications.go、publication_builds.go、site_previews.go、Worker 构建完成准入、SiteManagementView/SitePreviewTab/PublicationBuildPanel、siteService、scripts/admin-sites-core.mjs 与相关真实集成。冲突记录具体文件/影响，暂停受影响实现，不发明产品规则。

当前交付基线为 OpenAPI **0.18.0 / 76 操作 / 46 路径**、forward **0022（22 迁移 / 60 表）**。T005 快照固定精确批准 Revision、Snippet、Asset/AltText、导航、Locale、产品版本、Manifest 与完整 effective_theme。T006 Worker 只选择性处理 publication-build-create，保存固定 ZIP 候选，成功仍待激活；其他事件继续真实重试/死信，不得增加空确认消费者。制品、终态和 inbox 同事务，投递耗尽可显式重试；未引用对象清理尚未实现。

T007 受限预览原子生成独立快照，管理员或当前有效负责人才能读取；配置 token、权限代、生命周期和项目编校/资源审计计数决定过期，内容级为保守项目范围。Project 默认值与新快照/构建/预览不会使既有预览过期。重放固定身份和快照，但重算 stale/staleReasons，新 key 才重新解析；正式协议校验器保留此例外且拒绝重放替换快照。预览构建服务端重检过期（409 PREVIEW_STALE）。显式旧快照构建仍可消费历史输入，不能冒充当前新鲜预览。预览正文只消费固定批准内容和验证资源，所有入口重新检查身份，无匿名或 bearer-link 公开预览；不写 current_publication_id / activeTokens。

本项只实现 **分类标签与公开访问策略分离、非 Public 来源范围提示、管理员明确风险确认和其持久/失效/审计边界**。目前 T005 对 public + 非 Public 的精确来源返回422，restricted Draft 也被正式快照门禁拒绝。先按真实契约细化风险确认的精确上下文、并发条件、权限、范围变化后的失效和失败路径，再交付只增量 OpenAPI/迁移/fixture/ADR 与 UI。确认必须由项目管理员，不能用“当前负责人”替代；负责人可构建/预览不意味着可确认公开风险。Audience 是 Public/Customer/Partner/Internal/Private 分类，**不发明 Customer 一律登录、分类自动变 ACL 或第五类发布者角色**。不能无确认去掉已有422防线；来源/Locale/版本/权限/内容变化后，旧确认不能默默授权更广内容。若正式冻结规则未细化的语义无法由现有资料解决，记录具体冲突，不私自发明。

不提前实现 T008 激活/自动激活、T009 回滚/完整历史、T010 公开 Reader、Phase 4 搜索或 Phase 7 私有运行时鉴权。不伪造线上指针、activeTokens 或公开站点已发布；不重写旧 Publication/资源，也不改变已有批准与编校语义。现有 Public-only 快照、构建、受限预览及无风险正常路径必须继续工作。

验收：根 toolchain:check/lint/test/build/validate-contracts/codegen:check、Admin test/build、真实 PostgreSQL/HTTP/RustFS/Worker 覆盖所有新操作与管理员/负责人/普通成员/撤权/归档/未确认/旧确认/范围扩大/并发/幂等/晚失败回滚，db:smoke、db:constraints、server:smoke、worker:smoke。Go PATH 使用 `$HOME/.go/go1.25.5/bin`。使用非阻塞进程和持久日志，不将工具超时计通过；并行台账须分配独立日志并锁定更新。协议不可变批次支持复用正式编译校验器，保留历史断言及负例，不放宽测试超时掩盖问题。

浏览器服务 admin-web/dist，改组件后先重建。为 T011 分配独立截图路径，历史 PNG/report 恢复基线字节；现有脚本使用一次性容器/动态端口，无需停用户后端。覆盖加载/空/错误/权限拒绝、确认范围、失效、键盘焦点和三档响应式；截图不证明权限或事务原子性。新增套件放在旧全局计数断言之后，避免破坏先前验收。

建立 T011 固定基线审计、命令台账和证据，保护旧 API/fixture entries及sequences前缀、0001～0022 SQL、其他 Issue/Gate 与历史证据。完成实现与验证先标 Review，本地提交候选，再单独自审（明确“自审，非独立审查”）或按用户另行授权独立复核，通过后才 Done。同步目标 Issue Execution Record、registry、STATUS、Phase 3 README、相关依赖说明和 ADR/fixture。完成必要本地提交；仅准备下一候选可复制提示词，不启动下一任务或放行 P3-EXIT。
