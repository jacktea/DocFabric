# P2-T035 新会话提示词

> 在 `/Users/xiaogang/github/jacktea/DocFabric` 中，仅实施 P2-T035「清理无引用素材」。我确认由项目管理员在素材库发起清理、查看候选并确认。后台分批复核并永久删除完全无引用的素材及其全部版本，回收对应源文件。此次授权包含为此更新 ADR-017 与正式契约。
>
> 先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/phase-2/P2-T035.md`、`docs/adr/ADR-017-asset-versions.md`、`api/openapi.yaml`、KDoc/Publication Schema、冻结设计、选定素材库原型和状态矩阵。按 Issue 核验 P2-EXIT、P2-T007/T009/T025/T026、P3-EXIT、P5-EXIT 及证据。检查 Git 当前分支和工作树。规格基线为 `codex/phase-7-internal-knowledge-access@d5c9c3f`，以现场 HEAD 及实际工作区为准，保留已有修改。确认前置证据、登记设计增补及 Ready，再认领并记录 Owner 和基线。
>
> 实现真实素材库的项目清理入口、后台候选核验、确认后分批回收及任务进度和结果。覆盖 Document/FAQ/Snippet 的草稿及所有保留修订、图片/附件、预览和所有保留的发布快照。落实归档、权限屏蔽、清理与写入并发、草稿恢复、存储失败重试和历史回滚保护。用代表性数据验证扫描规模和对保存／发布的影响。单项删除仅在完整的事务核验实测足够轻量后考虑。定时清理和通用归档留给后续任务。
>
> 按 Issue 执行根命令、真实 PostgreSQL/RustFS/Core/Worker 集成及真实管理端浏览器验证。将实际命令、cwd、退出码、证据和未验证项写入执行记录；先进入 Review，再按自审结果更新 Issue、注册表和 STATUS。只作本地提交，保留现有分支上已有工作，禁止推送、合并、部署或清理实际业务数据。完成后仅提供下一项交接提示词。
