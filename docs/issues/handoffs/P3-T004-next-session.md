# 下一会话提示词 — P3-T004（仅准备）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 P3-T004 — 主题与读者呈现配置。继续使用共享分支 `codex/phase-3-publishing`；不创建逐 Issue 分支、不自动执行 Phase 3 其他任务、不推送/合并/部署。P3-T003 本地交付的最终状态与实际 HEAD 需开工现场重新固定。

先读取 AGENTS.md、README.md、STATUS.md、PLAN.md（Phase 3）、docs/issues/README.md、registry.json、GATES.md、phase-3/README.md、P3-T004.md、DEPENDENCIES.md、TRACEABILITY.md；核对 P2-EXIT、P3-T001～P3-T003 Done 证据。读取 P3-T003 交付物（evidence/P3-T003.md、-commands.json、-audit.mjs）、ADR-020/021、api/PROTOCOL.md P3-T003 节，以及冻结设计 decisions.md、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md（“主题”行：桌面/移动预览、对比度提示、未发布差异；不复制系统技术说明为读者文案；无任意 JS）和站点主题原型 `10b42562c1a24b8dbde7d8efa92b3d7d` 的核对记录。

现场检查 cwd、branch、git status、HEAD、remote 与依赖。保留全部已有提交与历史 evidence；开工前任审计 `node docs/issues/evidence/P3-T003-audit.mjs` 预期恰失败于本次关闭的登记性漂移（STATUS.md、phase-3/README.md、registry、P3-T004.md、handoff 自身），源码/fixture/迁移保护必须通过，否则停下报告。P3-T004 初始为 Planned / outline / owner null，先完成 Refinement Before Ready，正式规格复核后 Ready → In Progress。

P3-T003 已交付导航草稿与解析（OpenAPI 0.14.0 / 62 操作：getSiteNavigation/replaceSiteNavigation/resolveSiteNavigation，`site_navigation` 单行 JSONB，迁移 0018 / 18 份 / 49 表；group/page/collection 三形态节点、生成子节点只读、写时 14 类 422、conflicts/lostSources 显式状态）。读取 api/openapi.yaml（Site 侧 `Site` schema 的 `themePreset` 草稿字段、`siteNavigation*` 模型）、PROTOCOL.md、fixtures、ADR-020/021、backend/internal/core/sites.go 与 site_navigation.go、生成器与迁移 manifest。主题需按仓库配方扩展正式契约（主题 preset 详情、呈现配置草稿、预览解析等以冻结原型与状态矩阵为准），每状态 fixture、语义验证、迁移（如需）、codegen、计数与文档；不能用前端私有 JSON 或 mock 绕过。

主题不实现构建/激活/读者端渲染（P3-T005～T009）；无任意 JS；`themePreset` 为站点草稿字段（保存不改当前 Publication）；对比度提示为提示而非自动改稿；未发布差异只对比草稿与最近激活快照（激活能力未交付前如实呈现不可用或按原型留显式占位——以冻结设计优先，不发明发布行为）。遇冻结设计冲突，记录文件与影响并暂停受影响实现。

根执行 toolchain:check/lint/test/build/validate-contracts/codegen:check（PATH 需 $HOME/.go/go1.25.5/bin）、前端 test、适用的真实 Core integration、db:smoke（PGDATABASE=docfabric_migration_smoke）/db:constraints/server:smoke/worker:smoke，并补真实浏览器主题权限、冲突、预览与截图（扩展 scripts/admin-sites-core.mjs；截图前缀延续 nav-→P3-T003 模式新增 theme-→P3-T004 分支；8080 空闲要求属 admin-web-screenshots.mjs，用户后端停止/复启 recipe 见 STATUS 2026-10-24 段：SIGTERM 二进制 PID + go run 包装 PID，重启用 deploy/README.md recipe `docfabric_app@15432`，前后 /healthz=200 与未认证 401 一致）。建立 P3-T004 固定基线审计、命令台账和证据，保护既有契约条目与历史 SQL。实现后 Review 候选提交，再单独自审（注明“自审，非独立审查”）或独立复核，通过后 Done；同步目标 Issue/registry/STATUS/Phase 3 README。只准备后继提示词，不自动执行后继或放行 P3-EXIT。
