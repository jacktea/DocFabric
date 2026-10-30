# 下一会话提示词 — P3-EXIT（仅准备，未启动）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P3-EXIT — Phase 3 Publishing 联合门禁判定**。继续 `codex/phase-3-publishing`，以现场 HEAD 为 Git 基线；先检查 cwd/branch/HEAD/status/remote，保护全部已有提交和修改。不要执行 P4-T001、push/merge/deploy 或调用其他外部执行模型。

先读 AGENTS.md、README/STATUS/PLAN Phase3、docs/issues/README/registry/GATES/DEPENDENCIES/TRACEABILITY、phase-3/README 及 GATES.md 的 P3-EXIT 退出标准。核对 P3-T001～T014 全部 Done 证据；先执行 `node docs/issues/evidence/P3-T014-audit.mjs` 验证交付基线（T014 Done：契约零变更 OpenAPI **0.24.0 / 89 操作 / 57 路径**、26 迁移 / 71 表、事件 31 来源 / 40 写操作、固定审计保护历史文件；联合验收：Go publishing-joint 套件 + site-reader 联合段 + core:integration **1975 真实响应 / 110 联合条目 / 78 manifest valid / 831 事件**、admin 227/227、根六项与四 smoke exit 0、admin-sites 旅程现场复跑全绿）。注意：更早的 P3 审计脚本已被后续合法交付取代，失败属预期，不作阻塞；以最新 T014 审计验基线。Gate 保持 Planned/unowned：逐项判定退出标准后才登记，不要只凭 Issue Done 或既有段落放行。

逐项现场判定三条退出标准（每条都要有当前 HEAD 的运行证据，不引用过期结论）：

1. **真实公开 Help Center 从精确已批准内容构建、预览、激活与历史制品回滚**——`pnpm core:integration`（TestPublishingJointIntegration 含完整链路）+ `node scripts/site-reader-core.mjs`（Astro 真实导出 + 浏览器 + 回滚复用制品）；证据索引 `docs/issues/evidence/P3-T014.md` 与各前置 Issue 证据。
2. **来源去重、Locale 缺失/回退、Audience 风险确认、站点负责人授权、归档/停用均验证**——核对 P3-T002/T005/T011/T012/T014 证据中的运行断言（funnel 计数、fallback 徽标、风险确认门禁 422→201、viewer 403/负责人准入、Space 排除+告警、Project 保站、停用同形 404 先于存储）。
3. **固定依赖与原子激活在失败/重试/并发下保持，旧 Publication 不被编辑/批准/替换素材追写**——核对 P3-T005/T006/T008/T009/T014 证据（不可变触发器、失败不改 head、显式重试、令牌绑定/竞争 409、批准/替换后旧 manifest 与制品字节不变）。

验收复跑范围（按 P1-EXIT/P2-EXIT 先例，全部现场）：根六项（Go PATH 用 `$HOME/.go/go1.25.5/bin`）、`pnpm --dir apps/admin-web test`/`build`、四 smoke、`pnpm core:integration`、`node scripts/site-reader-core.mjs`、`node scripts/admin-sites-core.mjs`；异步命令持久独立日志（`logs/P3-EXIT/`），台账分配/回写加锁，超时不算通过。判定 Fail 时如实登记 Blocked / not_passed 并列出补充验收项归属，不自动执行修复；判定 Pass 时同步 GATES.md Evidence Record、registry（review 标注自审非独立）、STATUS 与 phase-3 README，仅本地提交。完成后给出 P4-T001 交接的复制提示词，不自动开始。
