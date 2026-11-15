# P8-T003 新会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 本地只处理 P8-T003「治理列表、详情与发起复核」。当前登记为 Planned / outline；收到单独执行授权后先核对注册表、P8-T001/P8-T002 的 Done 证据、P4-EXIT 与实际 HEAD，再把规格细化为 execution、登记 Ready 并认领开工。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md 的 Phase 8、docs/issues/README.md、registry.json、phase-8/README.md、P8-T003.md，以及 P8-T001/P8-T002 的 Issue/证据/ADR-044/ADR-045。核对当前基线：OpenAPI 0.54.0 / 166 操作 / cases 509 / protocol 1177 / 42 迁移 / 113 表 / 41 事件来源 / 60 写操作；`getDocumentGovernance` / `updateDocumentGovernance`、`getDocumentHealth` / `getPublicationHealth` 与编辑器“治理与复审”“依赖健康”区块已交付。不要重做 owner/复审日/过期日或坏链解析。

范围限治理列表、详情与发起复核：健康 Dashboard、到期/过期/无负责人/坏链过滤、Document 治理详情、列表到编辑器的定位，以及“发起复核”入口。发起复核必须走既有编校路径（WorkingCopy/Revision/editorial submit），不得引入工单实体、运行引擎、自动下线或审批 Workflow。health 标记只用于筛选/展示，不自动改编校状态、Revision、Site Draft 或线上 Publication；旧 Publication 永远不因当前漂移被追写。

优先复用 P8-T002 的 `kdocHealthRefs`、目标解析与掩码语义，以及 `getDocumentHealth` 的 reason 词汇；如新增项目级列表/计数契约，保持权限过滤、同形掩码、确定性排序和完整 summary。不得把静态页面、mock 或目录存在当作业务完成；发现冻结规则或契约冲突时记录具体文件、冲突点和影响并暂停受影响部分。

在隔离真实 Core/PostgreSQL/RustFS 环境验证列表权限、计数/分母、空/错/加载、过滤组合、详情定位、发起复核路径、归档与 Publication 不变性；涉及 UI 时核对批准样式、键盘焦点、窄屏和响应式。执行仓库实际根命令和适用集成，记录 cwd、命令、退出码、失败与证据；先标 Review，复核后再标 Done，注明自审或独立审查并同步 Issue、registry.json、STATUS.md。只提交本 Issue 的本地改动，保持推送/部署状态。完成后报告验证、提交、未验证项及下一项的可复制提示词。
```
