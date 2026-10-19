# P0-EXIT — Architecture Bootstrap Exit 证据复核

日期：2026-10-19（Asia/Shanghai）；Owner / model：Codex（GPT-6）。本轮只执行用户明确授权的本地 Gate 复核，不执行 push、远端 CI、外部模型、发布、部署或 Phase 1。

## Baseline and readiness

- cwd：`/Users/xiaogang/github/jacktea/DocFabric`；沿用 `codex/p0-t001-workspace`；开工工作区干净，实际 HEAD `07b11042175e6f78a7d9ffbeb36fd43562926a51`（T021 本地交付）。
- 已读取 AGENTS/README/STATUS/PLAN、Issue 约定与 registry、原交接、GATES、PHASE-0 全部退出标准、八份 ADR 与索引、最终冻结决定/选定稿纠正/状态矩阵、正式契约说明、21 项 Issue 与执行证据，重点复核 T018～T021 evidence/commands/audit。
- 开工前 `node docs/issues/evidence/P0-T021-audit.mjs` exit 0：772 份前置文件字节不变，93 个其他 Issue、9 个 Gate、32 个 Epic 未改。本轮变更后不复跑或修改旧审计，使用本轮固定基线审计。
- 21 项依赖均 Done，验收无未勾选项，Execution Record 含 Owner、复核和可定位证据；Planned → Ready → In Progress → Review / self_review_pending → 单独自审 → Blocked / self_review_passed。依赖完成仅提供复核资格，不自动放行 Gate。

## Dependency evidence

以下均为 Done / self_review_passed；这是各任务的最低复核证据。T003/T004/T006～T012 的历史追加独立复核见各 Issue，本轮不宣称独立审查，也不改写历史记录。

| 依赖 | 交付与本轮核对 | 执行证据 |
| --- | --- | --- |
| T001 | Monorepo / workspace | [T001](P0-T001.md) |
| T002 | 固定工具链 / 根分派 | [T002](P0-T002.md) |
| T003 | Accepted ADR-001～008 / 十项规则映射 | [T003](P0-T003.md) |
| T004 | 正式 KDoc V1 Schema | [T004](P0-T004.md) |
| T005 | TS/Go validator / diagnostics / fixtures | [T005](P0-T005.md)、[修复](P0-T005-review-fixes.md) |
| T006 | V1 migration / future fail-closed | [T006](P0-T006.md) |
| T007 | Publication Manifest V1 | [T007](P0-T007.md) |
| T008 | AirPLM normal/hide/fallback 完整 fixture | [T008](P0-T008.md) |
| T009 | OpenAPI 3.1 / 15 operations | [T009](P0-T009.md) |
| T010 | problem+json / 并发 / 幂等协议 | [T010](P0-T010.md) |
| T011 | 固定生成 TS client / Go strict binding | [T011](P0-T011.md) |
| T012 | PostgreSQL 初始迁移 / 真实库 smoke | [T012](P0-T012.md) |
| T013 | 数据约束 / 空库与升级双路径 | [T013](P0-T013.md) |
| T014 | Go Server / health/readiness / 诚实 501 | [T014](P0-T014.md) |
| T015 | Outbox Worker / 重试死信 / at-least-once | [T015](P0-T015.md) |
| T016 | Admin 离线契约入口 | [T016](P0-T016.md) |
| T017 | Astro Renderer / 静态 fixture 产物 | [T017](P0-T017.md) |
| T018 | PostgreSQL/RustFS/Meilisearch Compose | [T018](P0-T018.md)、[命令](P0-T018-commands.json) |
| T019 | README 九步启停 / 四入口实际 HTTP 与退出 | [T019](P0-T019.md)、[命令](P0-T019-commands.json) |
| T020 | GitHub Actions workflow / 本地同命令通过 | [T020](P0-T020.md)、[命令](P0-T020-commands.json) |
| T021 | 69 条 TS/Go 正文比较 / Renderer 精确输出 / 21 HTTP 交换 | [T021](P0-T021.md)、[命令](P0-T021-commands.json) |

## PHASE-0 exit criteria assessment

| 退出标准 | 实际证据与判定 |
| --- | --- |
| 一键基础环境 | T018/T019 `docker compose -f deploy/compose.yaml up -d --wait` 三服务 healthy，stop/down 保留四卷；首次端口冲突和修正如实保留。本轮不重启持久栈，审计保护 deploy/README/环境示例字节。满足本地基础环境标准。 |
| KDoc V1 Schema / fixture / validation | T004～T006 正式输入；本轮 validate-contracts/test 通过，23 migration case 双端一致，未来版本与非法 HTML 拒绝。满足契约标准。 |
| Publication V1 Schema / fixture / validation | T007/T008 正式输入；normal 6 文档无告警、hide 5 文档 1 告警、fallback 6 文档 1 告警；T021 比较由根 test 自动发现。满足契约标准。 |
| OpenAPI Project/Space/Document/Draft/Revision | `api/openapi.yaml` / `api/PROTOCOL.md` / 固定生成绑定，15 操作；validate-contracts/codegen:check/test 通过。满足契约骨架标准。 |
| 第一批核心表 | 四份迁移、20 表；本轮 db:smoke 及 db:constraints 空库/升级双路径通过，漂移拒绝、事务 DDL 回滚等实测。满足数据库基础标准。 |
| 最小运行入口 | T019 四入口 HTTP 与退出实测：Server health/ready 200、业务 501/400/404；Worker 启动/退出 0；Vite 5173 与 Astro localhost:4321 为 200，前端信号退出 143 记录为正常。本轮 build、Server/Worker 隔离 smoke 通过。满足最小入口标准。 |
| CI 执行 lint/test/schema validation/build | T020 workflow 与本地同命令已交付且本轮复验通过；远端从未运行，没有 run URL、runner 结果和对应 commit SHA。**未满足实际 CI 结果证据，Gate 不放行。** |
| ADR 记录架构 | 八份 Accepted ADR 与索引存在，决定及后续义务完整。满足决策记录标准。 |
| Schema/fixture 承接冻结规则 | Snippet 精确已批准修订、Publication 固定 Asset 版本与 AltText 覆写、Locale hide/fallback、WorkingCopy/Revision/Publication 分离由正式 Schema/fixture 与跨端测试承接。满足契约标准，不证明真实批准或发布。 |
| ADR 承接剩余规则 | ADR 索引十项映射：四角色/发布动作、归档/默认版本、管理与读者搜索物理隔离、统计口径/保留期引用最终决定。满足架构承接标准，运行时留后续阶段。 |

Gate 的 MinIO 旧文字已按 T018 人工决定与 ADR-002/PHASE-0/deploy 对齐为 RustFS（S3 兼容），不重新作技术或产品决定。新增显式 CI 复选项仅展开既有 PHASE-0 退出标准，未降低或提高门槛。

## Actual verification

完整命令、cwd、实际退出码、耗时与结果摘要见 [本轮命令](P0-EXIT-commands.json)。frozen install、toolchain:check/lint/test/build/validate-contracts/codegen:check、db:smoke/db:constraints/server:smoke/worker:smoke 均 exit 0。Node 根 56/56、Admin 3/3、Renderer 9/9，client/Go 测试通过。迁移 smoke 显式 `PGDATABASE=docfabric_migration_smoke`，隔离库不使用应用库。

本轮无新增实现或业务测试；复跑现有验收并审计全部历史交付字节。旧 evidence/commands/audit 均保留。完整持久栈与前端启停引用 T018/T019 的实际记录；本轮运行的是一次性隔离库 smoke，不能称为重跑 README 全流程。

## Review and disposition

材料完成后先进入 Review，再由同一模型单独自审全部差异、新文件、依赖证据、历史文件保护、失败记录、范围及状态一致性。Review 状态审计与 lint 均 exit 0；91 个修改文档内本地链接目标存在。审计确认仅 7 个本轮文件，778 份前置文件字节不变、94 个 Issue/8 个其他 Gate/32 个 Epic 保持原值。本轮为自审，非独立审查。

最终 **Blocked / self_review_passed**：本地复核材料自审通过，Gate 因缺少实际 CI 结果未放行，不标 Done。首次新文件格式检查 exit 1，以及新审计因读取旧 Gate 文本时 trim 末尾换行误报 exit 1，均已记录；用保留原字节的读取修正审计，格式通过原生 patch 修复后复验通过，无历史业务交付变更。

已确认唯一 Phase 0 退出证据缺口是远端 CI 实际运行。当前无 push/远端执行授权，不作外部操作。本地材料完备不等于 Gate Done；Phase 1 保持原状态。

恢复条件：用户另行明确授权目标仓库/远端分支的推送与 CI 执行后，针对经复核的确切候选提交运行既有 `.github/workflows/ci.yml`，记录 run URL、head SHA、runner 环境及 `checks` / `migration-smoke` 两个 job 的实际结果；失败如实保留并修复、重跑。或由用户提供可访问且对应确切候选提交的既有运行证据。继续本地核对时先检查 Git 漂移，用该轮实际基线建立新审计，不改写本轮证据。满足全部标准后再 Review → 明确性质的复核 → Done，才可准备 P1-T001；不得自动启动。

未验证且不属于本轮放行标准的业务义务：有效 ACL/撤权/无权标题计数隔离、服务事务并发与持久化幂等、提审批准、两套搜索运行路径、发布构建/激活/回滚原子性。HTTP 兼容是 fixture probe，真实业务 Server 仍为 501；Worker probe 不证明业务 producer 或 exactly-once delivery。
