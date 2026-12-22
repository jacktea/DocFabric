# DocFabric 文档地图

定位仓库文档的单一职责、生命周期与分层阅读路径。

## 生命周期

| 类型 | 含义 | 变更规则 |
| --- | --- | --- |
| **living** | 当前事实，随代码演进 | 持续更新，保持与代码一致 |
| **per-task** | Issue 规格、交接提示词、执行证据 | 完成即冻结：只追加 Execution Record / evidence，不回改历史证据 |
| **archived** | 过程流水账、一次性评审/计划记录 | 只读；有链接进入才读，默认不读 |

## 目录职责

| 位置 | 职责 | 类型 |
| --- | --- | --- |
| `../AGENTS.md` | 执行边界、授权红线与交付协议 | living |
| `../README.md` | 产品概览与自托管快速开始（面向使用者，英文主文件，中文版 `README.zh-CN.md`） | living |
| `../PLAN.md` | 总体计划：领域模型、阶段划分、合同优先级 | living |
| `../STATUS.md` | 当前状态快照与未编码运维守卫（不收流水账） | living |
| `./adr/` | 架构决策记录，决策及理由 | living（Accepted 后不改写） |
| `./design/decisions.md` | 冻结基线：人工确认与 10 项业务规则 | 冻结 |
| `./design/REVIEW-INDEX.md` | 冻结基线：选定原型及附带纠正 | 冻结 |
| `./design/STATE-ACCEPTANCE-MATRIX.md` | 冻结基线：页面×状态验收矩阵 | 冻结 |
| `./design/*-spec.md`、`admin-ui-*` | 功能 Spec 与专项验收矩阵 | living |
| `./design/kdoc-editor/`、`screens/` | 编辑器规范与页面级设计说明 | living |
| `./design/prototypes/`、`review-archive/`、`review-gallery.html` | 原型原件、评审过程归档与截图画廊 | archived |
| `./plans/` | 活路线图（[ROADMAP.md](./plans/ROADMAP.md)）与各功能批次计划 | living |
| `./issues/` | 任务系统总入口（见 [issues/README.md](issues/README.md)） | — |
| `./issues/registry.json` | **任务状态唯一权威源** | living |
| `./issues/DEPENDENCIES.md`、`GATES.md`、`TRACEABILITY.md`、`ISSUE-TEMPLATE.md` | 依赖邻接表、阶段 Gate 清单、原型追溯与模板 | living |
| `./issues/phase-N/` | 各阶段 Issue 规格与 Execution Record | per-task |
| `./issues/handoffs/` | 每任务一次性交接提示词 | per-task（Done 后冻结） |
| `./issues/evidence/` | 验证证据链（见 [evidence/README.md](issues/evidence/README.md)） | per-task（不可变） |
| `./history/` | 编年流水账（含 [2026-11-19～2026-12-10 归档](./history/status-log-2026-12-10.md)）与历史报告 | archived |
| `./development/` | 开发者文档：工具链版本、[仓库结构与技术栈](development/workspace.md)、[本地开发工作流](development/getting-started.md)、`docfabric` CLI / CI 指南与高并发部署基线 | living |
| `../api/`、`../packages/*`、`../backend/`、`../apps/*` | 模块 README 与正式契约 | living |

## 分层阅读协议

- **L0（每任务必读）**：`../AGENTS.md` → 本文件 → `issues/registry.json` 目标条目 → 目标 Issue → 所属 `issues/phase-N/README.md`。
- **L1（按需）**：阶段/门禁读 `PLAN.md`、`issues/GATES.md`、`issues/DEPENDENCIES.md`；整体状态读 `STATUS.md`；架构决策查 `adr/README.md`；交接只读目标任务的 `handoffs/<ID>-next-session.md`。
- **L2（涉及时读）**：产品行为 / UI 读 `design/decisions.md` + `REVIEW-INDEX.md` + `STATE-ACCEPTANCE-MATRIX.md` 及关联 `*-spec.md`；契约变更读 `api/openapi.yaml`、`api/PROTOCOL.md` 与 `packages/*` Schema；历史脉络按链接查 `adr/` 或 `issues/evidence/`。
- **默认不读**：`history/`、`design/review-archive/`、`design/prototypes/`、已完成任务的 handoffs 与 evidence。

## 写作去向与状态防漂移

- 任务交付：目标 Issue Execution Record + `issues/evidence/<ID>.md`（不追加 `STATUS.md`）。
- 快照更新：仅限 `STATUS.md` 的 Current Stage / Phase Status / Immediate Next Steps / Risks。
- 规划与设计：新批次入 `plans/` + `registry.json`；新 Spec 入 `design/`；架构决策立 ADR；一次性过程记录直接入 `history/`；交接提示词入 `issues/handoffs/`。
- 关闭任务须四处同步：`registry.json` → 目标 Issue Execution Record → 所属 `phase-N/README.md` → `STATUS.md` 与关联 Spec/plans 状态行（批次收口时）。任何描述与 `registry.json` 冲突时以 `registry.json` 为准。
