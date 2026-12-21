# DocFabric 演进 Roadmap（v1.0.x ～ v2.0）

Last updated: 2026-12-21
Status: **Approved Direction（阶段 0 已合入 `main@35d05c03`；阶段 1 首发批次 `v1.2-C` / `P2-E34` 已全部 Done 并合并 `main@dadd0100` 随 `v1.0.12-beta.5` 推送预发布；阶段 1 第二批次 `v1.2-A` / `P8-E11` 可观测性与企业生产运维 `P8-T035`～`P8-T040` 已在 `codex/v1.2a-observability-ops` 全部 Done / `self_review_passed`（自审）并完成全闭环验收与批次收口（未 push/未合并 `main`）；下一优先批次 `v1.2-B` 企业身份与细粒度安全尚未立项，待用户调度；其余批次开工前须逐项拍板并登记 [registry.json](../issues/registry.json)）**。

本文档定义 DocFabric 完成 `v1.0.12-beta.4` 基线后的下一阶段演进路线，作为长期活文档（living plan）持续维护。阶段 1（`v1.2`）已由用户确认优先级顺序：**C（高频编校提效）→ A（可观测性与企业运维）→ B（企业身份与细粒度安全）→ D（Context Help SDK）**。

---

## 1. 当前基线锚点（2026-12-20）

- **主干与预发布**：`main` 与 `origin/main` 均位于 `dadd0100`（`f9141bca` 已打预发布 tag `v1.0.12-beta.5`；正式版 `v1.0.12` 打 tag 发布仍需单独授权）。
- **任务与门禁**：[registry.json](../issues/registry.json) 中 **92** 个 Epic、**369** 个 Issue（原 91 Epic / 363 Issue 与 `P8-E11` / `v1.2-A` 6 项 `P8-T035`～`P8-T040` 均已 `Done / self_review_passed` 自审）、**9/9** 阶段门禁（`P0-EXIT` ～ `P8-EXIT`）均已 `Done`；唯一维持 `Deferred` 的规划项为 [P9-E01（Yjs 实时协同）](../issues/phase-9/README.md#p9-e01--realtime-collaboration-yjs--deferred)；`P8-EXIT` 发布就绪复判已转正为 **`ready`**（[P8-EXIT-release-readiness-r4.md](../issues/evidence/P8-EXIT-release-readiness-r4.md)）。
- **正式契约与迁移**：OpenAPI `0.107.0`（**330 操作** / `1047` contract cases / `2437` protocol cases，见 [api/openapi.yaml](../../api/openapi.yaml)）；Core Events **44 source kinds / 121 mutation operations**（`v1.2-A` 复审整改补齐 3 项项目级运维审计事件）；前向迁移 `0001_core.sql` ～ `0019_observability_audit_dlq.sql`（19 份 / **136 表 / 45 `z_core_change`**；`v1.0.6` 止于 `0004`；`v1.2-C` 已随 `v1.0.12-beta.5` 预发布，`v1.2-A` `P8-T035`～`P8-T040` 已在分支完成并通过全闭环隔离栈验收）。
- **已交付核心能力总览（从待办路线移出）**：
  - Phase 0～8 核心闭环：统一知识核心与单父级 `space_nodes` 树、双壳可嵌入 KDoc 编辑器（含画板、分栏、嵌套容器、多级编号、结构化 Diff）、Markdown/DOCX/Typst PDF/EPUB 导入导出、划词批注与收件箱、无状态多站点渲染与 5 套模板、双索引物理隔离检索、OIDC+本地双登录、治理指标与分析。
  - Phase 9 AI 1/2 期：`P9-E02`～`P9-E06`（写作/改写、变体结构化翻译、双端 RAG 问答、文档 → FAQ、OpenAPI → 入门指南）。
  - `v1.1` 分发与生态批次：`P3-E11`（SEO / 301 重定向 / AI-Ready `llms.txt` & `*.md`）、`P3-E12`（双端 MCP Server）、`P3-E13`（Go CLI 与 CI 集成）、`P3-E14`（Outbound Webhooks 与 IM/SMTP 通知）、`P3-E15`（MCP 建模与素材/本地传图桥接）、`P3-E16`（CLI 多平台分发与 stdio 指引）、`P3-E17`（Agent Skill 内嵌与一条命令安装）。
  - 稳态、规模与现代化批次：`P8-E04`～`P8-E09`（全系统整改 Wave 0～5：Keyset 分页、304 条件读、对象 I/O 移出事务、安全红线、首屏拆包、`DataTable` memo、Analytics 增量与历史清理）、`P8-E10`（千人并发草稿编辑、PgBouncer `transaction` 池化、快慢 Worker 隔离与 `FOR SHARE` 压测裁定）、`P3-T082`/`P3-T083`（renderer 镜像瘦身与构建期自检/体积记录）、`P2-E32`（PDF/Typst 导出链路鲁棒性与分文档隔离降级）、`P2-E33`（原生无损包 `.dfpkg`）、Space 删除预检/强制删除与单文件 DOCX 导出、规模上限放宽（迁移 `0016`）、Release buildx 直推 GHCR + ACR 双注册表、`P3-E18` / `P3-T084`（Astro 7 升级与 Starlight 风格读者端优化）。

---

## 2. 规划原则与不可破坏边界

1. **只增价值，不破产品不变量**：坚持 Content 与 Site 解耦、`space_nodes` 的 `folder` 不产生 ACL 继承、KDoc 为长期正文契约、Active Publication 不可变、管理端与读者端搜索物理隔离、作者界面不暴露内部技术概念（AST/S3/Schema/Typst 等）、不把 Git/PR/CI 引入为核心业务模型。
2. **AI 与自动化写操作严守审批边界**：任何 AI / MCP / CLI 写入内容默认仅落入 `WorkingCopy` 草稿或触发「提交审阅」，**绝不绕过人工审阅激活线上站点**；写操作全链路带操作者身份写入事务级审计日志。
3. **零额外基础设施优先**：保持 [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md) 确立的三应用单元部署形态（`docfabric-server` + `docfabric-worker` + `site-renderer`）及三件套底座（PostgreSQL + RustFS + Meilisearch）。`P8-T034` 已证明该形态可支撑 1,000 并发编辑不同文档；不提前引入 Kafka、Redis 或独立协同集群。
4. **先收口与夯实企业可用性，再做重架构跃迁**：优先结清阶段 0 基线与残余债，随后按「**高频编校提效 → 可观测与运维 → 企业身份与细粒度安全 → Context Help SDK**」推进 `v1.2`，将 Yjs 实时协同保留为 `v2.0` 可选独立网关。

---

## 3. 分阶段演进蓝图

```mermaid
flowchart LR
    NOW["当前基线 v1.0.12-beta.4<br/>OpenAPI 0.105.0 · 迁移 0016<br/>P8-EXIT ready"]
    S0["阶段 0 · v1.0.x 稳态收口<br/>文档对齐 · 残余债清零 · 验证补盲"]
    S1C["阶段 1 · v1.2-C<br/>高频编校与审阅提效（首发）"]
    S1A["阶段 1 · v1.2-A<br/>可观测性 · 审计 · DLQ · 备份"]
    S1B["阶段 1 · v1.2-B<br/>企业身份 · 细粒度安全"]
    S1D["阶段 1 · v1.2-D<br/>Context Help SDK"]
    S2["阶段 2 · v1.3<br/>AI 自愈 · 多模态 · 读者闭环 · 生态"]
    S3["阶段 3 · v2.0<br/>可选 Yjs 协同（P9-E01）· 平台化"]

    NOW --> S0 --> S1C --> S1A --> S1B --> S1D --> S2 --> S3
```

### 阶段 0：`v1.0.x` 稳态加固与残余清债（已本地收口，合入 `main@35d05c03`）

目标：清掉已交付能力的文档漂移、残余技术债与本地可复测验证盲区，为 `v1.0.12` 正式发布与 `v1.2` 开发打底。

1. **基线文档与状态卫生**：
   - 刷新本路线图、`STATUS.md`（修正 `P3-T084` 主干/预发布状态）与 `deploy/README.md`（升级停机窗口修正为 `0004 → 0017`）；
   - 将原 `registry.json` 顶层 `scope` 编年流水账无损归档至 [registry-scope-log-2026-12-20.md](../history/registry-scope-log-2026-12-20.md)。
   - `P3-T084` 视觉调整维持「用户直报优化」口径，暂不改写冻结的 [REVIEW-INDEX.md](../design/REVIEW-INDEX.md)；如需纳为正式视觉基线另行评审。
2. **残余技术债清零**：
   - 前向迁移 `0017_drop_legacy_list_snapshots.sql` 物理删除 [ADR-073](../adr/ADR-073-stateless-keyset-list-pagination.md) 停用的 17 张 `*_list_snapshots` 表及其 3 条 expiry 索引，并同步清理 `space_deletion.go`、历史清理测试与门禁脚本；
   - 收口 [ADR-074](../adr/ADR-074-conditional-get-and-out-of-transaction-object-io.md) 残余：`resolvePinnedFunnel` 与 `loadNavigationSubtree` 改为批量查询，核实并注明管理侧 MCP 与 Worker 对象 I/O 均已移出 DB 事务。
3. **缺陷修复与未验证矩阵补盲**：
   - 定位并修复 `P8-EXIT r4` 素材脚本首屏 `404` console error（核实 `apps/admin-web/index.html` favicon 缺失）；
   - 实测 Astro 7 真实隔离全栈（`site-reader-core` / `site-runtime-e2e` / `export` 拉取路径）与 `linux/amd64` renderer 镜像构建；
   - 为 `scripts/release-image-sizes.mjs` 增加可选体积预算告警能力（默认关闭、不阻断发布，按阈值变量显式开启）；
   - 如实标注本机/无授权无法验证项：远程 GitHub Actions、双注册表真实 Release、真实外部 Agent 会话复测 `P3-E17` `disable-model-invocation`、非 Chromium / 真实 IdP / 公网 TLS。

---

### 阶段 1：`v1.2` — 高频编校提效、企业运维与嵌入式分发

按用户拍板顺序推进 **C → A → B → D**：

| 顺序                   | 批次                                                                            | 核心交付内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 复用锚点与约束                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1（已收口·本地）**   | **C：高频编校与审阅工作流提效（[P2-E34](../issues/phase-2/README.md#p2-e34)）** | • **文档模板库**（Project/Space 级：PRD / SOP / 故障复盘 / Release Notes，复用 `.dfpkg` 原生包作为模板导入导出载体，一键建文）<br>• **扩展文档台账批量操作**（服务端逐篇短事务编排 `POST /projects/{projectId}/documents/bulk`，补齐改负责人成员选择、设复审/过期日、改 Audience、同空间移动目录、批量提审、移入回收站）<br>• **审阅指派与门禁**（Assigned Reviewer、`待我审阅` 视图、可选「存在未解决批注时提示/阻止批准」策略默认 `warn`、驳回意见模板）<br>• 独立管理台 `CommandPalette.tsx`（编辑区外 `Cmd/Ctrl+K`、编辑区内保留超链接 `Mod-K` 并支持 `Cmd/Ctrl+Shift+K`）；见 [ADR-079](../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md) · [Spec](../design/editorial-productivity-spec.md) · [Plan](editorial-productivity-plan.md)                                                                                                                                                                                          | 严守编校批准与线上发布分离；禁批量 `approve`/`publish`；批量操作逐篇透明失败明细，严禁静默强解绑站点；不引入 Git/PR                                               |
| **2（已收口·本地分支待合并）** | **A：可观测性与企业生产运维（[P8-E11](../issues/phase-8/README.md#p8-e11)）**   | • `server` / `worker` / `site-renderer` 通过独立可选 `DOCFABRIC_METRICS_ADDR` 暴露低基数 Prometheus `/metrics`（Go `prometheus/client_golang` + 15s TTL 缓存，`site-renderer` 纯 TS 零依赖）+ `deploy/observability/` Grafana 看板与告警模板<br>• 管理端「审计日志」两级 Keyset 查询与同步流式 CSV/JSON 导出（硬上限 10,000 条、防公式注入、修复 `history_cleanup` 30 天外键冲突；成员/OIDC/Token/登录审计留归 `v1.2-B`）<br>• 通用 Outbox DLQ（仅幂等投影可重放，构建/AI/导出终态仅可查看与 `discard`）与 Webhook 失败投递原地重置单条/批量重放<br>• `docfabric-worker` 内置 `rebuild-search`/`object-backup`/`object-restore`/`backup-verify` + 纯 Bash `deploy/scripts/docfabric-backup.sh` 覆盖 PostgreSQL + RustFS 一致性备份、校验与恢复后 Meilisearch 重建；见 [ADR-080](../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [Spec](../design/observability-and-production-ops-spec.md) · [Plan](observability-and-production-ops-plan.md) | 零新增重基础设施；审计查询与重放严格鉴权并保护密钥/正文不泄露；`/metrics` 默认关闭且与管理面/公网隔离；不破 `ADR-071` 8 类枚举；`docfabric` CLI 保持零 DB/S3 凭证 |
| **3（下一优先·待立项）** | **B：企业身份与细粒度安全**                                                     | • OIDC Groups Claim → Team 自动同步与映射规则（不新增第 5 类角色）<br>• 活跃会话查看与强制撤销（本人自查 + 组织管理员撤销）<br>• **Scoped API Token**：支持限定 `projectIds` / `siteIds` / 工具白名单 + 过期前 Webhook 告警<br>• 可选访客临时预览链接（带过期时间与撤销）或受限站 IP 白名单；按需补齐 `docfabric` CLI macOS/Windows 代码签名                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 需先立 ADR 明确 Scoped Token 匹配矩阵与撤权立即生效语义                                                                                                           |
| **4**                  | **D：Context Help SDK（兑现 `@docfabric/site-sdk`）**                           | • 轻量嵌入式帮助挂件 `<docfabric-help-widget>` / JS SDK（Shadow DOM 隔离，复用现有同源检索与 RAG 问答入口）<br>• 支持宿主业务系统按 URL 路由规则推荐关联文档                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 兑现 [packages/site-sdk](../../packages/site-sdk/README.md) 占位；严格消费 Active Publication 与受限站实时鉴权                                                    |

> 交付状态（2026-12-21）：批次 **C（`P2-E34` / `v1.2-C`）** 的 `P2-T158`～`P2-T163` 已全部 **Done / `self_review_passed`（自审）** 并合入 `main@dadd0100` 随 `v1.0.12-beta.5` 推送预发布（证据 [P2-T163.md](../issues/evidence/P2-T163.md) · 收口交接 [P2-E34-closeout-next-session.md](../issues/handoffs/P2-E34-closeout-next-session.md)）；批次 **A（`P8-E11` / `v1.2-A`）** 在分支 `codex/v1.2a-observability-ops` 上已完成 `P8-T035`～`P8-T040`（全部 **Done / `self_review_passed` 自审**），`P8-T040` 全闭环隔离栈验收连续 2 轮 exit `0`（每轮 31 passes / 0 unverified / 0 pageerror / axe 10 采样全 0），根级 10 项门禁全部 exit `0`（`core:integration` 330/330 零豁免），真实灾备恢复与双索引隔离通过（[证据](../issues/evidence/P8-T040.md) · [机读报告](../issues/evidence/P8-T040-report.json) · 收口交接 [P8-E11-closeout-next-session.md](../issues/handoffs/P8-E11-closeout-next-session.md)）；下一优先批次 **`v1.2-B` 企业身份与细粒度安全** 尚未立项，待用户调度。

---

### 阶段 2：`v1.3` — 知识自愈、多模态、读者闭环与生态扩张

1. **AI 知识自愈与成本控制（Governance × AI）**
   - 联动 Phase 8 无结果检索词、低有帮助率、过期文档与断链，定期生成知识缺口报告与更新草稿 Diff 提案（严格只落草稿走人工审阅）；
   - 源文档或 OpenAPI 新修订批准后检测关联 FAQ / 入门指南漂移并产出同步草案；
   - 引入 AI 术语表 / 品牌语气（Glossary & Style Guide）与翻译记忆（TM），提升一致性并降低重复 Token 消耗。
2. **多模态与画板 AI（点亮既有预留）**
   - 按需点亮 [ADR-059](../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) / [ADR-063](../adr/ADR-063-ai-phase2-cross-entity-generation.md) 在 `ai_jobs` 表预留的 `vision_config` 与 `generate_asset_alt_text`（图片自动 AltText、截图 OCR 检索、架构图说明）；
   - 按独立开关评估接入画板 `@drawing-board/ai-plugin`（遵循 [ADR-064](../adr/ADR-064-drawing-board-block.md) 边界）。
3. **读者闭环与受限站细粒度访问**
   - 阅读页「文档纠错 / 改进建议」：读者点选段落反馈问题，直连管理台收件箱或 Webhook 闭环低有帮助率页面；
   - 浏览器端收藏/最近浏览/阅读进度、多语言自动探测切换提示、跨浏览器（Safari/Firefox）与真实屏幕阅读器基线验收；
   - 评估受限站内容级可见性（按读者 Team/角色动态裁剪可见文档，须先立 ADR 评估缓存与索引隔离成本）。
4. **迁移器与组件生态**
   - 第三方 Wiki 迁移器（Confluence / Notion / 语雀 / GitLab Wiki），统一转换为 `.dfpkg` 或 KDoc 并复用现有预检向导；
   - `.dfpkg` 按需扩展定时归档与可选 FAQ/站点配置节（仍不替代底层物理冷备）；
   - 规范发布 `@docfabric/kdoc-{schema,renderer,editor,diff,markdown}`（承接 [ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)，补 Vue / Web Component 示例），按需评估激活 [packages/theme-default](../../packages/theme-default/README.md)。

---

### 阶段 3：`v2.0` — 重架构跃迁（按真实业务诉求触发）

1. **可选 Yjs 实时协同（[P9-E01](../issues/phase-9/README.md#p9-e01--realtime-collaboration-yjs--deferred)）**：独立可选协同网关（不绑死默认三应用单元自托管部署），与 KDoc `WorkingCopy` 快照、乐观锁降级、外置批注锚点及精确 Revision 审批无损兼容。
2. **迁移零停机化**：针对十万～百万文档级部署，引入 expand/contract 双阶段迁移流程与可选在线索引构建（`CREATE INDEX CONCURRENTLY`）。
3. **API `1.0.0` 契约冻结与多租户商业化（若走托管/SaaS）**：明确 OpenAPI 弃用周期、租户配额（存储 / AI Token / 并发构建 / 站点数）、计量导出与 BYOK。
4. **受控扩展机制**：基于 Webhook + MCP + 受控 KDoc 扩展块白名单开放轻量插件生态。

---

## 4. 明确反目标（克制边界）

- 不把 Git / PR / CI 引入核心业务模型；
- 不在无明确规模 bottleneck 前引入 Kafka、Redis 或独立协同集群；
- 不放开 AI / MCP / CLI 绕过人工审批自动激活线上站点；
- 不盲目推翻 KDoc V1 契约或重写双壳编辑器；
- 不默认给 `space_nodes` 的 `folder` 引入 ACL 继承；
- 关键高风险变更（ACL / 发布原子性 / 迁移 / 安全）后续优先探索独立交叉审查，降低单一模型自审盲区。

---

## 5. 立项与执行门禁约定

- 本路线图不直接产生可执行的 `Ready` 任务，也不自动修改历史门禁（`P0-EXIT` ～ `P8-EXIT`）。
- 阶段 1 起每个批次启动前须严格走完：
  1. 范围与产品边界人工拍板；
  2. 冻结 ADR + 功能 Spec + 实施计划（放入 `docs/adr/`、`docs/design/`、`docs/plans/`）；
  3. 拆解 Issue 并登记至 [registry.json](../issues/registry.json) 与对应 Phase README；
  4. 获明确授权后逐项认领执行与全栈联合验收。
