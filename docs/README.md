# DocFabric 文档地图

本文件是仓库文档组织的权威地图：定义每个区域的单一职责、文档生命周期与分层阅读协议。任何执行模型开始任务前先读这里定位要读什么，不要全量通读文档树。

## 三类生命周期

| 类型 | 含义 | 变更规则 |
| --- | --- | --- |
| **living（活文档）** | 描述当前事实，随代码演进 | 持续更新，保持与代码一致 |
| **per-task（任务资产）** | Issue 规格、交接提示词、执行证据 | 完成即冻结：只追加 Execution Record/evidence，不回改历史证据 |
| **archived（归档）** | 过程流水账、一次性评审/计划记录 | 只读；有链接进入才读，默认不读 |

## 目录职责表

| 位置 | 职责（单一） | 类型 |
| --- | --- | --- |
| `../AGENTS.md` | 所有执行模型的共同边界与分层阅读协议 | living |
| `../README.md` | 产品概览、Workspace 结构与本地开发工作流 | living |
| `../PLAN.md` | 总体开发计划：领域模型、阶段划分、合同优先级 | living（阶段内容冻结） |
| `../STATUS.md` | 当前状态快照：阶段/分支/契约指针与风险；不收流水账 | living |
| `./adr/` | 架构决策记录（ADR-001～052+），决策及理由 | living（Accepted 后不改写） |
| `./design/decisions.md` | **设计冻结基线**：2026-10-17 人工确认与 10 项业务规则 | 冻结 |
| `./design/REVIEW-INDEX.md` | **冻结基线**：52 个选定原型及附带纠正 | 冻结 |
| `./design/STATE-ACCEPTANCE-MATRIX.md` | **冻结基线**：页面×状态验收矩阵 | 冻结 |
| `./design/*-spec.md`、`admin-ui-*` | 功能 Spec 与专项验收矩阵（按批次） | living |
| `./design/kdoc-editor/`、`screens/` | 编辑器规范与页面级设计说明 | living |
| `./design/prototypes/` | 2026-10-17 原型 HTML/PNG 与评审资产原件 | archived |
| `./design/review-archive/` | 评审过程记录（自动复审/人工核对/评审准则） | archived |
| `./design/review-gallery.html` | 52 原型截图画廊（评审导航视图） | archived（可浏览） |
| `./plans/` | 实施计划与演进路线：包含 [ROADMAP.md](./plans/ROADMAP.md)（`v1.1`～`v2.0` 活路线图）及 PHASE-0 / 各功能批次计划文档 | living（批次收口后转参考） |
| `./issues/` | 本地任务系统总入口（见 [issues/README.md](issues/README.md)） | — |
| `./issues/registry.json` | **任务状态唯一权威源**（ID/状态/依赖/Owner/路径） | living |
| `./issues/DEPENDENCIES.md` | 依赖索引与邻接表（数据源是 registry） | living |
| `./issues/GATES.md` | 阶段退出 Gate 的验收清单 | living |
| `./issues/TRACEABILITY.md` | 52 原型/10 规则与任务的覆盖映射 | living |
| `./issues/phase-N/` | 各阶段 Issue 规格与 Execution Record | per-task |
| `./issues/handoffs/` | 每任务一次性交接提示词（next-session） | per-task（Done 后为冻结历史） |
| `./issues/evidence/` | Issue/Gate 验证证据链（见 [evidence/README.md](issues/evidence/README.md)） | per-task（不可变） |
| `./issues/ISSUE-TEMPLATE.md` | Issue 拆分与状态记录模板 | living |
| `./history/` | 过程记录归档：status-log 编年流水账（含 [2026-11-19～2026-12-10 归档](./history/status-log-2026-12-10.md)）、phase 进展叙述、PREPARATION-REPORT、HANDOFF（首项指令）、MODEL-ASSIGNMENTS（模型推荐表） | archived |
| `./development/toolchain.md` | 工具链版本与安装（prettier 管辖的唯一 docs 文件） | living |
| `./development/cli-and-ci.md` | `docfabric` CLI 构建/配置/命令与 GitHub/Gitea CI 集成 | living |
| `../api/`、`../packages/*`、`../backend/`、`../apps/*` | 各模块 README 与正式合同（OpenAPI/Schema/事件） | living |

## 分层阅读协议

**L0 每任务必读（目标明确后）**
1. `AGENTS.md`（本协议与边界）
2. 本文件（定位其余资料）
3. `issues/registry.json` 中目标 Issue 条目（状态/依赖/Owner/路径）
4. 目标 Issue 文件（含 Execution Record 惯例）
5. 所属 `issues/phase-N/README.md`（Epic 分组与批次背景）

**L1 按需加载**
- 阶段/门禁背景 → `PLAN.md` §6、`issues/GATES.md`、`issues/DEPENDENCIES.md`
- 当前整体状态 → `STATUS.md`（快照，很小）
- 架构决策 → `adr/README.md` 索引，只读相关 ADR
- 交接执行 → 对应 `handoffs/<ID>-next-session.md`（只读目标任务的）

**L2 条件加载（任务涉及时才读）**
- 产品行为 / UI → 冻结基线三件套：`design/decisions.md`（最终确认章节）+ `REVIEW-INDEX.md` + `STATE-ACCEPTANCE-MATRIX.md`，以及关联 `*-spec.md`
- 契约变更 → `api/openapi.yaml`、`api/PROTOCOL.md`、相关 `packages/*` Schema README
- 历史决策脉络 → 相关 ADR 的 Context，或按证据链进入 `issues/evidence/`

**默认不读（除非链接进入或任务明确要求）**
- `history/` 全部、`design/review-archive/`、`design/prototypes/`、已完成任务的 handoffs 与 evidence

## 写作去向规则（新内容放哪）

| 要写的内容 | 去处 |
| --- | --- |
| 任务交付记录 | 目标 Issue 的 Execution Record + `issues/evidence/<ID>.md`；**不追加 STATUS.md** |
| STATUS 更新 | 只更新快照章节（Current Stage / Phase Status / Immediate Next Steps / Risks） |
| 新批次计划 | `plans/<batch>-plan.md` + registry 登记 |
| 新功能 Spec | `design/<topic>-spec.md`；架构级决策另立 ADR |
| 一次性过程记录（规划讨论、评审、复核叙事） | 直接进 `history/`，不留活文档区 |
| 新任务交接提示词 | `issues/handoffs/<ID>-next-session.md` |

## 状态数据流（防漂移）

任务状态只有一个权威源：`issues/registry.json`。其余一切叙述（STATUS、phase README、DEPENDENCIES、关联 Spec）都是它的视图。关闭任务时同步四处：registry 状态 → 目标 Issue Execution Record → 所属 phase README 一句话 → STATUS 快照（仅当前批次收口时）。**批次收口时还须更新关联 Spec/plans 文档的状态行**（避免出现"声称未启动/规划中但实际已交付"的过时陈述）。发现叙述与 registry 冲突时以 registry 为准并顺手修正叙述。
