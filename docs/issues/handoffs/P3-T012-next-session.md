# 下一会话提示词 — P3-T012（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T012 — 归档影响、站点停用与读者访问**。继续 `codex/phase-3-publishing`，以现场 HEAD 为 Git 基线；先检查 cwd/branch/HEAD/status/remote，保护全部已有提交和修改。不要执行 T013/T014、放行 P3-EXIT、push/merge/deploy 或调用其他外部执行模型。

先读 AGENTS.md、README/STATUS/PLAN Phase3、docs/issues/README/registry/GATES/DEPENDENCIES/TRACEABILITY、phase-3/README 及 P3-T012。核对 P2-EXIT、P3-T001/T006 Done 证据；读取 T005/T008/T009/T010/T011 证据/台账/ADR，先执行 `node docs/issues/evidence/P3-T010-audit.mjs` 验证交付基线（T010 Done：OpenAPI 0.22.0 / 87 操作 / 56 路径、候选 `0440395`）。T012 保持 Planned/outline/owner null：完成 Refinement Before Ready 和冻结规则复核后再 Ready→In Progress，登记 Owner/开始状态/现场基线。不要只凭目录或 mock 通过宣称业务完成。

读取最终人工冻结决定、REVIEW-INDEX 及 STATE-ACCEPTANCE-MATRIX（归档/停用/Reader 相关行）。核对 ADR-003/007/011/022/023/024/025/026/027/**028**、api/PROTOCOL、Publication V1 正式 Schema、`backend/internal/core/publication_public.go`（公开读取守卫）与 `scripts/site-reader-core.mjs`。当前合同：OpenAPI **0.22.0 / 87 操作 / 56 路径**；forward **0025 / 25 迁移 / 69 表**；事件 **30 来源 / 39 写操作**。冻结语义：Project/Space 归档冻结新建、编辑与新发布构建；既有线上站点保持可访问，停用站点必须显式执行且归 T012；Space 归档默认从后续构建解析排除并提示；归档不自动停站。T010 已交付匿名公开读取（精确 head、restricted 同形 404、Phase 7 前守卫）——本项新增"显式停用"语义时必须定义停用后公开读取的确切状态并同步 ADR-028/PROTOCOL/检查器，不能改写旧候选制品或历史；additive 契约/迁移需同步 ADR/fixture/生成物与计数（openapi-contract.test / api-protocol.test / api-codegen 消息 / core-integration runner 白名单与全局断言）。

验收包括根六项、适用 Admin/Core tests/build、真实 PostgreSQL/HTTP/RustFS/Worker 与公开产物实际阅读（含停用前后 Reader 状态、归档 Space 后续构建排除、归档项目站点可访问），Go PATH 使用 `$HOME/.go/go1.25.5/bin`；异步命令持久独立日志，台账分配/回写加锁，超时不算通过；新真实集成追加在旧全局计数断言之后并加入 runner/LIVE_CONTRACT，复用正式校验器，保留旧负例/超时。

完成实现与证据后先 Review、本地提交候选，再单独自审（明确非独立审查），通过才 Done。同步 Execution Record/registry/STATUS/Phase README 及必要契约/ADR/fixture；完成必要本地提交。最后给下一条可执行任务（P3-T013）的复制提示词，不自动开始。
