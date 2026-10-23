# 下一会话提示词 — P3-T002（仅准备）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 P3-T002 — 内容来源与 Locale 解析。继续使用共享分支 `codex/phase-3-publishing`；不创建逐 Issue 分支、不自动执行 Phase 3 其他任务、不推送/合并/部署。Phase 2 已按用户授权快进并推送 main 至 `f38fa437e92bf12bde30180accd355ad0681c6c8`；P3-T001 本地交付的最终状态与实际 HEAD 需开工现场重新固定。

先读取 AGENTS.md、README.md、STATUS.md、PLAN.md（Phase 3）、docs/issues/README.md、registry.json、GATES.md、phase-3/README.md、P3-T002.md、DEPENDENCIES.md、TRACEABILITY.md；核对 P2-EXIT 和 P3-T001 Done 证据。读取 P3-T001.md、P3-T001-commands.json、P3-T001-audit.mjs、ADR-020，以及冻结设计 decisions.md、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md 和内容来源原型 `6ce728d26c1242fc898d47a1f6b9d9c9` 的本地语义修正版。

现场检查 cwd、branch、git status、HEAD、remote 与依赖。保留全部已有提交、93 个其他 Issue/9 个 Gate、历史 evidence 与 16 份迁移；不要在新任务修改后要求旧固定基线审计通过，也不要改写旧脚本。固定新开工 HEAD。P3-T002 仍为 Planned / outline / owner null，先完成 Refinement Before Ready，正式规格复核后 Ready → In Progress。

P3-T001 已提供正式 OpenAPI 0.12.0 / 56 操作：Site list/create/get、saveSiteDraft/updateSite、get/replaceSitePins；Site.draft 保存 Locale/显式 fallback/版本上下文，当前 Publication 指针只读。读取 api/openapi.yaml、PROTOCOL.md、fixtures、publication-schema、ADR-003/005/007/010/011/012/013/017/018/019/020、backend/migrations/manifest.json、core/sites.go 和生成器。当前没有内容来源/解析正式操作，需要按仓库配方扩展契约、每状态 fixture、语义验证、迁移、codegen、计数与文档，不能用前端私有 JSON 或 mock 绕过。

只实现本项来源候选去重、版本/编校/Locale 过滤、Space 归档排除、目标语言缺失默认告警并隐藏及显式标注回退。Space 只提供 Document；FAQ/API 是独立来源，分别在对应阶段开放。Collection 不能形成 ACL 或发布导航。只消费精确批准 Revision 和精确 Asset/Snippet 引用；不修改源 WorkingCopy、不自动升级历史引用、不改变当前 Publication。不要提前实现导航、构建/激活、Audience 风险确认、AI 或实时协同。遇冻结设计冲突，记录文件与影响并暂停受影响实现。

根执行 toolchain:check/lint/test/build/validate-contracts/codegen:check、前端 test，适用的真实 Core integration、db:smoke（PGDATABASE=docfabric_migration_smoke）/db:constraints/server:smoke/worker:smoke，并补真实浏览器权限、失败、归档/Locale/去重断言与截图。建立 P3-T002 固定基线审计、命令台账和证据，保护既有契约条目与历史 SQL。实现后 Review 候选提交，再单独自审（注明“自审，非独立审查”）或独立复核，通过后 Done；同步目标 Issue/registry/STATUS/Phase 3 README。只准备后继提示词，不自动执行后继或放行 P3-EXIT。
