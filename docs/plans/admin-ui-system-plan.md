# 管理端 shadcn/ui 统一改造实施计划

2026-11-17 立项 · **P2-E16（P2-T053～T067）十五项已全部 Done / self_review_passed，2026-11-18 联合验收收口（[P2-T067 证据](../issues/evidence/P2-T067.md)，U01–U12 全项通过）**。本计划保留为交付依据与批次背景；实际任务状态以 [registry](../issues/registry.json) 为准。

## 基线与授权

原分支 `codex/phase-7-internal-knowledge-access@f02fb41` 经纯锁文件格式和 codegen fingerprint 修复后，已按用户授权快进合入 `main` 并推送 `origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093`。新活动分支 `codex/admin-ui-shadcn` 从该主干创建，规划提交在其后。合并不代表 V1 发布就绪或部署，历史未通过项继续跟踪。

[Spec](../design/admin-ui-system-spec.md) · [ADR-051](../adr/ADR-051-admin-ui-system.md) · [版本快照](../design/admin-ui-dependency-baseline.md) · [验收矩阵](../design/admin-ui-acceptance-matrix.md) · [迁移清单](../design/admin-ui-migration-inventory.json)。

## 任务顺序与依赖

P2-E16 为 Phase 2 退出后增补，不新建 Phase 9 也不重开历史 Gate。登记时 15 项均为 execution / Planned / 未认领，建议按表顺序单任务执行、不授权多模型并行；依赖权威以 registry 为准。**（2026-11-18 收口：15 项已按序全部交付。）**

| Issue   | 交付                                                    | 直接依赖                                                                        |
| ------- | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| P2-T053 | [最新稳定前端工具链与依赖基线](../issues/phase-2/P2-T053.md)      | P2-EXIT, P7-EXIT, P8-T007, P2-T046, P2-T052, P3-T019                            |
| P2-T054 | [Tailwind CSS 4 构建与样式兼容迁移](../issues/phase-2/P2-T054.md) | P2-T053                                                                         |
| P2-T055 | [shadcn 共享组件包与语义主题](../issues/phase-2/P2-T055.md)       | P2-T054                                                                         |
| P2-T056 | [管理端页面模式与表单列表样板](../issues/phase-2/P2-T056.md)      | P2-T055                                                                         |
| P2-T057 | [登录 Shell Hub 引导与搜索迁移](../issues/phase-2/P2-T057.md)     | P2-T056                                                                         |
| P2-T058 | [组织身份团队与成员权限迁移](../issues/phase-2/P2-T058.md)        | P2-T056, P7-EXIT, P7-T011                                                       |
| P2-T059 | [文档 FAQ 与复用内容列表迁移](../issues/phase-2/P2-T059.md)       | P2-T056, P5-EXIT                                                                |
| P2-T060 | [空间项目设置治理与分析迁移](../issues/phase-2/P2-T060.md)        | P2-T056, P2-T052, P8-EXIT                                                       |
| P2-T061 | [素材库预览上传与选择器迁移](../issues/phase-2/P2-T061.md)        | P2-T056, P2-T040                                                                |
| P2-T062 | [API 定义管理与契约阅读迁移](../issues/phase-2/P2-T062.md)        | P2-T056, P6-EXIT                                                                |
| P2-T063 | [站点配置构建激活与回滚迁移](../issues/phase-2/P2-T063.md)        | P2-T056, P3-EXIT, P3-T019                                                       |
| P2-T064 | [三类编辑器工具栏属性与选择器迁移](../issues/phase-2/P2-T064.md)  | P2-T057, P2-T059, P2-T061                                                       |
| P2-T065 | [精确审阅修订比较与恢复迁移](../issues/phase-2/P2-T065.md)        | P2-T064, P2-T063, P2-T062                                                       |
| P2-T066 | [旧组件清退与一致性约束](../issues/phase-2/P2-T066.md)            | P2-T057, P2-T058, P2-T059, P2-T060, P2-T061, P2-T062, P2-T063, P2-T064, P2-T065 |
| P2-T067 | [管理端改造联合验收与退出评审](../issues/phase-2/P2-T067.md)      | P2-T066                                                                         |

## 批次门槛

- **基础升级（T053/054）**：最新稳定版本可冻结安装，独立 clean test/build 和根检查通过，现有 UI/正文未退化，才开始组件迁移。
- **体系样板（T055/056）**：共享组件包、主题/Portal、模式展示和组织设置/版本管理真实路径通过，才进入批量模块。
- **模块迁移（T057–065）**：每项独立证据/本地提交，模块完成时登记清单；相关后端语义不改。编辑器依赖 Shell、内容列表与素材选择器先完成。自 `P2-T058` 起执行[分层验证策略](../design/admin-ui-acceptance-matrix.md#分层验证策略自-p2-t058-起执行)：常规模块（`T058`–`T062`）仅跑受影响前端包检查与本模块 Chromium/axe 核心回归，高风险模块（`T063`–`T065`）加跑发布/KDoc/IME/WebKit 关键链；未改动依赖、契约或 Go 时，免跑 `detached worktree` 干净重装、根六项中的 Go/契约检查及无关模块历史脚本。
- **闭环（T066/067）**：`T066` 负责旧组件/兼容样式/直接 Radix 清退及静态完整门禁（完整根六项、`pnpm peers check`、全清单审计）；`T067` 在最终冻结候选上一次性执行 clean worktree 冻结安装、全量根六项、后端集成与跨浏览器/四主题/四宽度/性能基线联合验收。只有 T067 通过才称本活动完成。

## 版本与范围控制

版本快照为 2026-11-17 官方 registry 读取结果；T053 开工再次核对最新稳定，精确锁定并记录兼容性；新组件的首次引入按同一策略维护冻结表。Node 最新稳定 LTS、pnpm、TS、React、Vite、Tailwind、shadcn/Radix、Tiptap 和前端验证工具属于本批；Go/数据库/搜索/存储/Astro 框架不主动升级。

API/KDoc/Publication/权限/审核/发布合同保持。各 Issue 路径是模块边界，允许必要关联适配但须说明理由。新增 `packages/ui`、`components/patterns`、浏览器回归与 UI 边界检查脚本均为待实施交付，不能将规划路径当作已存在工具。

## 执行、验收和交接

收到某项执行指令后读 AGENTS/README/STATUS/PLAN、Issue、registry、Phase Plan、相关 ADR/合同/设计与依赖证据；检查实际 Git 和工作区，复核后 Planned→Ready→In Progress。同一活动沿用新分支；保留其他会话变更。

每项完成先 Review，单独自审范围/差异/验证/依赖后 Done，明确“自审，非独立审查”。同步 Issue Execution Record、registry、STATUS、清单和适用 ADR；本地提交，不自动 push/merge/deploy。交付下一会话可复制提示词，不启动下一项。

下一候选为 [P2-T066](../issues/phase-2/P2-T066.md)，[复制提示词](../issues/handoffs/P2-T066-next-session.md)。T067 完成后再由用户决定是否合并本活动分支与处理其余 V1 发布阻塞。
