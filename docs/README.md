# DocFabric 文档地图

定位仓库文档的单一职责、生命周期与分层阅读路径。

## 生命周期

| 类型 | 含义 | 变更规则 |
| --- | --- | --- |
| **living** | 当前事实，随代码演进 | 持续更新，保持与代码一致 |
| **frozen** | 人工确认的设计基线 | 不静默改写；变更需显式评审或新立 ADR |
| **archived** | 已完结历史规格与编年流水账 | 只读；有明确链接或排查需要时才读，默认不读 |

## 目录职责

| 位置 | 职责 | 类型 |
| --- | --- | --- |
| `../AGENTS.md` | 执行边界、产品红线、验证规范与 Agent 技能配置入口 | living |
| `../README.md` | 产品概览与自托管快速开始（英文主文件，中文版 `README.zh-CN.md`） | living |
| `../STATUS.md` | 当前发布基线快照与未编码运维守卫（不收流水账） | living |
| `../GLOSSARY.md` | 领域术语表（Ubiquitous Language，单 context） | living |
| `./agents/` | Agent 工程技能配置：[issue-tracker.md](agents/issue-tracker.md)（GitHub Issues）、[triage-labels.md](agents/triage-labels.md)、[domain.md](agents/domain.md) | living |
| `./adr/` | 架构决策记录索引与正文（[adr/README.md](adr/README.md)） | living（Accepted 后不改写） |
| `./design/decisions.md` | 冻结基线：人工确认与 10 项业务规则 | frozen |
| `./design/REVIEW-INDEX.md` | 冻结基线：选定原型及附带纠正 | frozen |
| `./design/STATE-ACCEPTANCE-MATRIX.md` | 冻结基线：页面×状态验收矩阵 | frozen |
| `./design/admin-ui-migration-inventory.json` | Admin Web UI 边界守卫依赖清单（脚本与测试硬引用，勿删勿移） | living |
| `./design/kdoc-editor/` | 编辑器规范与正文排版节奏标准 | living |
| `./plans/ROADMAP.md` | 演进路线图（`v1.1.x` ～ `v2.0`） | living |
| `./development/` | 开发者文档：[工具链版本](development/toolchain.md)、[仓库结构与技术栈](development/workspace.md)、[本地开发工作流](development/getting-started.md)、CLI/CI 与高并发部署基线 | living |
| `./archive/v1.1/` | 已完成功能的历史 Spec 归档（[README](archive/v1.1/README.md)）；旧 `docs/issues/`、计划与原型已封存于 tag `archive/v1.1-legacy-docs` | archived |
| `./history/` | 编年流水账（含 [status-log-2026-12-29.md](history/status-log-2026-12-29.md)）与历史报告 | archived |
| `../api/`、`../packages/*`、`../backend/`、`../apps/*` | 模块 README 与正式契约 | living |

## 分层阅读协议

- **L0（必读）**：`../AGENTS.md` → 目标 GitHub Issue（通过 `gh`）→ 本文件（仅需定位资料时）。
- **L1（按需）**：整体现状读 `../STATUS.md`；领域术语查 `../GLOSSARY.md`；架构决策查 `adr/README.md` 与相关 ADR；演进方向读 `plans/ROADMAP.md`。
- **L2（涉及时读）**：产品行为 / UI 读 `design/decisions.md` + `design/REVIEW-INDEX.md` + `design/STATE-ACCEPTANCE-MATRIX.md` 与 `design/kdoc-editor/`；契约变更读 `../api/openapi.yaml`、`../api/PROTOCOL.md` 与 `../packages/*` Schema。
- **默认不读**：`archive/`、`history/`。

## 任务追踪与写作去向

- **Spec 与 Tickets**：统一在 GitHub Issues（`jacktea/DocFabric`）维护，约定见 [agents/issue-tracker.md](agents/issue-tracker.md)。
- **架构决策**：新决策写入 `adr/` 并同步 `adr/README.md`。
- **当前快照**：仅更新 `../STATUS.md` 的发布基线与运维守卫；历史流水账归入 `history/`。
