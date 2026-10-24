# 下一会话提示词 — P3-T003（仅准备）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 P3-T003 — 独立 Site Navigation Builder。继续使用共享分支 `codex/phase-3-publishing`；不创建逐 Issue 分支、不自动执行 Phase 3 其他任务、不推送/合并/部署。P3-T002 本地交付的最终状态与实际 HEAD 需开工现场重新固定。

先读取 AGENTS.md、README.md、STATUS.md、PLAN.md（Phase 3）、docs/issues/README.md、registry.json、GATES.md、phase-3/README.md、P3-T003.md、DEPENDENCIES.md、TRACEABILITY.md；核对 P2-EXIT、P3-T001、P3-T002 Done 证据。读取 P3-T002 交付物（evidence/P3-T002.md、-commands.json、-audit.mjs、ADR-021），以及冻结设计 decisions.md、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md（“导航”行：手动/动态 Collection 引用、只读生成节点、路由冲突、来源丢失、动态节点编辑需转手动、不反向修改 Space 结构）和站点导航原型 `86c772520df9411da6105aced3355644` 的核对记录。

现场检查 cwd、branch、git status、HEAD、remote 与依赖。保留全部已有提交与历史 evidence；开工前任审计 `node docs/issues/evidence/P3-T002-audit.mjs` 预期恰失败于本次关闭的登记性漂移（STATUS.md、phase-3/README.md、registry、P3-T003.md、handoff 自身），源码/fixture/迁移保护必须通过，否则停下报告。P3-T003 仍为 Planned / outline / owner null，先完成 Refinement Before Ready，正式规格复核后 Ready → In Progress。

P3-T001 已交付 Site 模型/草稿/负责人/Pins（OpenAPI 0.12.0 基础）；P3-T002 已交付来源草稿与解析预览（OpenAPI 0.13.0 / 59 操作：getSiteSources/replaceSiteSources/resolveSiteSources，`site_sources` 单行 JSONB，迁移 0017 / 17 份 / 48 表；解析为无存储重算——去重、归档 Space 排除、精确批准修订与 hide/fallback 语言漏斗）。读取 api/openapi.yaml、PROTOCOL.md、fixtures、ADR-020/021、backend/internal/core/sites.go 与 site_sources.go、生成器与迁移 manifest。导航需按仓库配方扩展正式契约（节点类型：手动节点与动态 Collection 引用；动态节点只读生成、编辑须转手动；路由冲突 422；来源 Collection/Space 失效的显式状态），每状态 fixture、语义验证、迁移、codegen、计数与文档，不能用前端私有 JSON 或 mock 绕过。

导航不反向修改 Space/Collection 结构；Collection 不形成 ACL 或发布导航语义之外的职责；导航属于站点草稿（保存不改变当前 Publication）；不实现构建/激活/读者端渲染。遇冻结设计冲突，记录文件与影响并暂停受影响实现。

根执行 toolchain:check/lint/test/build/validate-contracts/codegen:check（PATH 需 $HOME/.go/go1.25.5/bin）、前端 test、适用的真实 Core integration、db:smoke（PGDATABASE=docfabric_migration_smoke）/db:constraints/server:smoke/worker:smoke，并补真实浏览器导航权限、冲突、失效与截图（扩展 scripts/admin-sites-core.mjs；注意 openAs 已改为 goto+reload，8080 空闲要求与用户后端停止/复启 recipe 见 STATUS 2026-10-24 段）。建立 P3-T003 固定基线审计、命令台账和证据，保护既有契约条目与历史 SQL。实现后 Review 候选提交，再单独自审（注明“自审，非独立审查”）或独立复核，通过后 Done；同步目标 Issue/registry/STATUS/Phase 3 README。只准备后继提示词，不自动执行后继或放行 P3-EXIT。
