# P8-T002 新会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 本地只处理 P8-T002「坏链与依赖健康检测」。当前登记为 Planned / outline；收到单独执行授权后先核对注册表、P8-T001 与 P4-EXIT 的 Done 证据、实际 HEAD，再把规格细化为 execution、登记 Ready 并认领开工。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md 的 Phase 8、docs/issues/README.md、registry.json、phase-8/README.md、P8-T002.md，以及 P8-T001 的 Issue/证据/ADR-044。重点核对 P8-T001 已交付的 Document 治理元数据、`getDocumentGovernance`/`updateDocumentGovernance`、迁移 0042、当前 OpenAPI 0.53.0 / 164 操作与 60 写操作；不要重做 owner/复审日/过期日。

范围限坏链与依赖健康检测：正文 documentRef / snippetRef / asset / API reference / 外链等适用引用，区分当前 WorkingCopy/Revision 上下文与固定历史 Publication 快照。健康标记与编校状态、审核修订、当前线上 Publication 各自独立；不得自动改编校状态、过期下线或追写历史制品。治理列表、筛选、详情与发起复核留给 P8-T003；Analytics 留给 P8-T004/P8-T005；Phase 9 不进入。

先复核正式 Contract 和现有解析器/引用模型，确定哪些检测可确定性实现、哪些需要新契约；不把静态页面、mock 或目录存在当作业务完成。发现冻结规则或契约冲突时记录具体文件、冲突点和影响并暂停受影响部分。

在隔离真实 Core/PostgreSQL/RustFS 环境验证权限、当前 vs 历史上下文、归档、检测结果幂等、删除/替换/撤权后的重算和 Publication 不变性；涉及 UI 时核对批准样式、加载/空/错、键盘与窄屏。执行仓库实际根命令和适用集成，记录 cwd、命令、退出码、失败与证据；先标 Review，复核后再标 Done，注明自审或独立审查并同步 Issue、registry.json、STATUS.md。只提交本 Issue 的本地改动，保持推送/部署状态。完成后报告验证、提交、未验证项及下一项的可复制提示词。
```
