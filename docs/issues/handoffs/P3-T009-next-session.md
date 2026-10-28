# 下一会话提示词 — P3-T009（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T009 — 发布历史与历史制品回滚**。继续共享分支 `codex/phase-3-publishing`，以现场 HEAD 为基线；先检查 cwd、branch、HEAD、status、remote，保护现有提交和修改。不要启动 T010/T012 或放行 P3-EXIT，不推送、合并或部署。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 3、docs/issues/README.md、registry.json、GATES.md、DEPENDENCIES.md、TRACEABILITY.md、phase-3/README.md 与 P3-T009.md。核对 P2-EXIT、P3-T008 Done 证据；读取 P3-T005/T006/T007/T011/T008 evidence、commands、固定 audit，先运行 `node docs/issues/evidence/P3-T008-audit.mjs` 验证干净交付基线。T009 仍 Planned / outline / owner null：先完成 Refinement Before Ready、冻结规格复核，再 Ready → In Progress。登记漂移须解释，历史源码/契约/迁移保护失败先报告。

读取冻结设计决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX，发布记录原型 `2525022b538e46b8a9df2f23623f71f3`、历史回滚 `0edd79c1ad1e4d6d9cea13475392bf4c` 与附带纠正。读 ADR-003/007/019/020/022/023/024/025/**026**、api/PROTOCOL.md、Publication V1 及完整性校验器，真实代码 `publications.go`、`publication_builds.go`、`publication_activation.go`、Worker 与前端发布页/主题页及 `admin-sites-core.mjs`。规则冲突记录具体文件、冲突点和影响，暂停受影响部分，不自创产品规则。

当前交付合同 **OpenAPI 0.20.0 / 82 操作 / 52 路径**；forward **0024（24 迁移 / 66 表）**；事件 **29 来源 / 38 写操作**。T008 已实现精确成功构建比较/显式确认/无告警事前勾选自动激活。指针不再恒 null：`sites.current_publication_id` 与 `site_activation_heads.build_id` 必须一起消费。`publication_activations` 保留不可变精确切换记录，`publication_build_intents` 保留排队意图及终态。激活事务包含指针/精确 head/记录/事件+审计/幂等结果；比较 token 绑定主键、principal 与 head generation，防 A→B→A。旧预览/显式快照队列不自动 opt in；新版本化队列有 checkbox。V2 主题端点从 Publication 行内完整八令牌读取 activeTokens；旧 resolution 继续原有 null baseline，不能从 Manifest 四令牌子集倒推完整主题。冻结 Publication/终态构建/制品 metadata/激活历史/意图选择均不可改写或删除。

本项只实现历史成功制品列表、精确目标比较、访问策略差异/制品缺失展示、授权回滚。**回滚复用历史成功制品，不重建、不重新运行来源漏斗、不改草稿或历史**。核对管理员/当前负责人、归档语义、当前与目标精确制品存在性及摘要、访问策略变更的冻结规则，按真实契约细化回滚准入/确认/事件/24h 幂等/并发单胜/晚失败原子回滚，不能只把普通激活接口重新命名就宣布历史工作流完成。不可提前实现公开 Reader、搜索投影、私有运行时鉴权或显式停用。T008 产物是候选 ZIP，不代表公开站点已部署。

验收根六项 toolchain:check/lint/test/build/validate-contracts/codegen:check、Admin test/build、db:smoke/db:constraints/server:smoke/worker:smoke；真实 PostgreSQL/HTTP/RustFS/Worker 覆盖权限撤销、跨 Site/Project 屏蔽、缺失/损坏制品、访问策略差异、并发、重放/换体、晚失败回滚、审计配对与旧历史不变。Go PATH 用 `$HOME/.go/go1.25.5/bin`。验证命令非阻塞、持久独立日志、台账分配与回写均加锁；超时不算通过。新集成套件在旧全局计数断言之后，加入 runner 白名单/LIVE_CONTRACT；新 POST 同步幂等语义白名单。复用正式编译校验器，保留旧断言/负例，不放宽测试超时。

浏览器服务 `admin-web/dist`，改组件后先重建。截图使用 `P3-T009-*` 独立路径，旧 PNG/report 恢复基线字节；一次性容器/动态端口，不停用户后端。覆盖加载/空/错误/鉴权/目标比较/回滚确认与成功失败、键盘焦点和三档响应式；截图不证明授权或事务原子性。

完成实现、验证、证据和固定基线审计后先 Review，本地提交候选，再单独自审（明确“自审，非独立审查”）或按用户授权独立复核，通过才 Done。同步 Execution Record、registry、STATUS、Phase 3 README、必要依赖/ADR/fixture，保留全部旧 Issue/Gate、fixture entries/sequences 与 0001～0024 SQL。必要本地提交完成后仅给下一条可执行任务的交接提示词，不启动下一任务。
