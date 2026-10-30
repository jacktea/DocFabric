# 下一会话提示词 — P3-T014（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T014 — 发布联合验收**。继续 `codex/phase-3-publishing`，以现场 HEAD 为 Git 基线；先检查 cwd/branch/HEAD/status/remote，保护全部已有提交和修改。不要执行 P3-EXIT、push/merge/deploy 或调用其他外部执行模型。

先读 AGENTS.md、README/STATUS/PLAN Phase3、docs/issues/README/registry/GATES/DEPENDENCIES/TRACEABILITY、phase-3/README 及 P3-T014。核对 P2-EXIT、P3-T001～T013 全部 Done 证据；先执行 `node docs/issues/evidence/P3-T013-audit.mjs` 验证交付基线（T013 Done：OpenAPI **0.24.0 / 89 操作 / 57 路径**、26 迁移 / 71 表、事件 **31 来源 / 40 写操作**、admin 测试 227、真实集成与浏览器旅程全绿）。注意：更早的 P3 审计脚本已被后续合法交付取代，失败属预期，不作阻塞；以最新 T013 审计验基线。T014 保持 Planned/outline/owner null：完成 Refinement Before Ready 和冻结规则复核后再 Ready→In Progress，登记 Owner/开始状态/现场基线。不要只凭目录或既有段落通过宣称联合验收完成。

读取最终人工冻结决定、REVIEW-INDEX 及 STATE-ACCEPTANCE-MATRIX（发布相关行）。核对 ADR-003/007/016/021/022/023/024/025/026/027/028/**029**、api/PROTOCOL、Publication V1 正式 Schema 与发布详情/回滚/读者首页原型（`18c7f9d1…` / `0edd79c1…` / `d43385cc…` / `6e31a1ec…`）。当前合同：OpenAPI **0.24.0 / 89 操作 / 57 路径**；forward **0026 / 26 迁移 / 71 表**；事件 **31 来源 / 40 写操作**。T014 是 Phase 3 联合验收：用真实构建/存储/Renderer 验证「文档→公开站点」全链路（来源解析→快照→构建→预览→显式激活→读者读取），以及失败/回滚/归档（Project 保站、Space 排除+告警）/停用（单向、公开 404）/默认版本保持/精确修订冻结（批准新修订不改写已激活制品、旧 Publication 字节不变）；权限路径（viewer 403、非管理员禁用、Audience 风险确认门禁）必须有运行证据，截图不能证明权限或发布原子性。能用既有脚本（`admin-sites-core.mjs`、`site-reader-core.mjs`、core:integration 套件）扩展的优先扩展，保留既有段落与截图前缀；新真实集成追加在旧全局计数断言之后并加入 runner 白名单。引引导链路可用 `sites?siteId=…&siteTab=…` 深链（T013 已交付）。

验收包括根六项（Go PATH 用 `$HOME/.go/go1.25.5/bin`）、Admin tests/build、四 smoke（如触迁移）、core:integration 全操作覆盖、真实 PostgreSQL/HTTP/RustFS/Worker 旅程；异步命令持久独立日志，台账分配/回写加锁，超时不算通过。完成实现与证据后先 Review、本地提交候选，再单独自审（明确非独立审查），通过才 Done。同步 Execution Record/registry/STATUS/Phase README 及必要契约/ADR/fixture；完成必要本地提交。完成后给出 P3-EXIT 门禁判定的复制提示词，不自动开始。
