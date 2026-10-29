# 下一会话提示词 — P3-T013（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-T013 — 首次使用引导闭环**。继续 `codex/phase-3-publishing`，以现场 HEAD 为 Git 基线；先检查 cwd/branch/HEAD/status/remote，保护全部已有提交和修改。不要执行 T014、放行 P3-EXIT、push/merge/deploy 或调用其他外部执行模型。

先读 AGENTS.md、README/STATUS/PLAN Phase3、docs/issues/README/registry/GATES/DEPENDENCIES/TRACEABILITY、phase-3/README 及 P3-T013。核对 P2-EXIT、P3-T008、P3-T010 Done 证据；读取 T005/T006/T009/T011/T012 证据/台账/ADR，先执行 `node docs/issues/evidence/P3-T012-audit.mjs` 验证交付基线（T012 Done：OpenAPI 0.23.0 / 88 操作 / 57 路径、31 事件来源 / 40 写操作、26 迁移 / 71 表）。注意：更早的 P3-T010/T011 审计脚本已被后续合法交付取代，失败属预期，不作阻塞。T013 保持 Planned/outline/owner null：完成 Refinement Before Ready 和冻结规则复核后再 Ready→In Progress，登记 Owner/开始状态/现场基线。不要只凭目录或 mock 通过宣称业务完成。

读取最终人工冻结决定、REVIEW-INDEX 及 STATE-ACCEPTANCE-MATRIX（引导相关行）。核对 ADR-003/007/016/021/022/023/026/027/028/**029**、api/PROTOCOL、Publication V1 正式 Schema 与「引导与状态」原型（选定 `6ad8222f26f5413492df49823e9312d4`）。当前合同：OpenAPI **0.23.0 / 88 操作 / 57 路径**；forward **0026 / 26 迁移 / 71 表**；事件 **31 来源 / 40 写操作**。冻结语义：Skip 不伪造完成；步骤状态与真实资源一致（文档/素材/审核/预览/激活按实际 Core 状态推导，不写死）；无 Git/部署术语，激活明确可见；`servingState` 已加入 Site 表示（停用站点的引导呈现需如实反映，不改写 ADR-029 语义）。引导若需新契约（进度持久化/恢复点）必须 additive 并同步 ADR/fixture/生成物与计数（openapi-contract.test / api-protocol.test / api-codegen 消息 / core-integration runner 白名单与全局断言）；能用现有 Site/文档/发布状态推导的优先推导，不发明平行状态源。

验收包括根六项、适用 Admin/Core tests/build、真实 PostgreSQL/HTTP/RustFS/Worker 浏览器旅程（含跳过诚实态、恢复步骤与真实资源一致、激活可见、键盘焦点与响应式），Go PATH 使用 `$HOME/.go/go1.25.5/bin`；异步命令持久独立日志，台账分配/回写加锁，超时不算通过；新真实集成追加在旧全局计数断言之后并加入 runner 白名单，复用正式校验器，保留旧负例/超时。admin 浏览器脚本 `scripts/admin-sites-core.mjs` 已含 T012 停用旅程，改动时保留既有段落与截图前缀约定。

完成实现与证据后先 Review、本地提交候选，再单独自审（明确非独立审查），通过才 Done。同步 Execution Record/registry/STATUS/Phase README 及必要契约/ADR/fixture；完成必要本地提交。最后给下一条可执行任务（P3-T014 联合验收前置检查）的复制提示词，不自动开始。
