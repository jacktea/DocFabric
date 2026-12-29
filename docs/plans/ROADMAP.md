# DocFabric 演进 Roadmap（v1.1.x ～ v2.0）

Last updated: 2026-12-29
Status: **Approved Direction（`v1.1.0` 正式版与 `v1.1.1-beta.1` 预发布已落地；任务追踪已切换至 GitHub Issues；下一优先批次 `v1.2-B` 企业身份与细粒度安全尚未立项，启动时再建 GitHub Issue）**。

本文档是 DocFabric 的长期演进路线图（living plan）。历史 v0～v1.1 批次详情已归档至 [status-log-2026-12-29.md](../history/status-log-2026-12-29.md) 与 Git Tag `archive/v1.1-legacy-docs`。

---

## 1. 当前基线锚点（2026-12-29）

- **主干与发布**：`v1.1.0` 正式版已于 2026-12-29 发布（`main@65cdcedc`），`v1.1.1-beta.1` 预发布已于 2026-12-29 发布（`main@7e9dc898`）。
- **任务追踪**：已切换至 **GitHub Issues**（约定见 [issue-tracker.md](../agents/issue-tracker.md)）；Phase 0～8、Phase 9 AI 1·2 期、`v1.2-C`、`v1.2-A`、`P2-E35`～`P2-E37` 共 389 项旧本地任务与 9 个门禁均已收口 `Done` 并封存于 tag `archive/v1.1-legacy-docs`；唯一维持 `Deferred` 的规划项为 Yjs 实时协同（`P9-E01`）。
- **正式契约与迁移**：以 [api/openapi.yaml](../../api/openapi.yaml)（`0.110.0` / 350 操作）与 [backend/migrations/manifest.json](../../backend/migrations/manifest.json)（20 份前向迁移 `0001`～`0020`）为准。
- **已交付核心能力总览（从待办路线移出）**：
  - Phase 0～8 核心闭环：统一知识核心与单父级 `space_nodes` 树、双壳可嵌入 KDoc 编辑器（画板、分栏、嵌套容器、多级编号、结构化 Diff）、Markdown/DOCX/Typst PDF/EPUB 导入导出、划词批注与收件箱、无状态多站点渲染与 5 套模板、双索引物理隔离检索、OIDC+本地双登录、治理指标与分析。
  - Phase 9 AI 1/2 期：写作/改写、变体结构化翻译、双端 RAG 问答、文档 → FAQ、OpenAPI → 入门指南。
  - `v1.1` 分发、生态与运维：SEO / 301 重定向 / AI-Ready `llms.txt` & `*.md`、双端 MCP Server、Go CLI 与 CI 集成、Outbound Webhooks 与 IM/SMTP 通知、Agent Skill 内嵌、千人并发草稿编辑（PgBouncer + 快慢 Worker 隔离）、PDF 导出鲁棒性增强、原生无损包 `.dfpkg`、Astro 7 与 Starlight 风格读者端优化。
  - `v1.2` 已提前交付批次：**C 高频编校与审阅提效**（[ADR-079](../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md) · [Spec](../archive/v1.1/specs/editorial-productivity-spec.md)）、**A 可观测性与企业生产运维**（[ADR-080](../adr/ADR-080-observability-audit-dlq-and-backup-ops.md) · [Spec](../archive/v1.1/specs/observability-and-production-ops-spec.md)）、**KDoc/Transfer SDK 解耦与 Go 1.27**（[ADR-081](../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md) · [Spec](../archive/v1.1/specs/reusable-kdoc-transfer-and-editor-sdk-spec.md)）、**企业多类型文档与独立画板**（[ADR-082](../adr/ADR-082-multi-type-documents-and-standalone-board.md) · [Spec](../archive/v1.1/specs/multi-type-documents-spec.md)）、**KDoc 块级权限 / `section` / `documentInclude` 跨文档组合**（[ADR-083](../adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md) · [Spec](../archive/v1.1/specs/kdoc-block-permissions-and-composition-spec.md)）。

---

## 2. 规划原则与不可破坏边界

1. **只增价值，不破产品不变量**：坚持 Content 与 Site 解耦、`space_nodes` 的 `folder` 不产生 ACL 继承、KDoc 为长期正文契约、Active Publication 不可变、管理端与读者端搜索物理隔离、作者界面不暴露内部技术概念（AST/S3/Schema/Typst 等）、不把 Git/PR/CI 引入为核心业务模型。
2. **AI 与自动化写操作严守审批边界**：任何 AI / MCP / CLI 写入内容默认仅落入 `WorkingCopy` 草稿或触发「提交审阅」，**绝不绕过人工审阅激活线上站点**；写操作全链路带操作者身份写入事务级审计日志。
3. **零额外基础设施优先**：保持 [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md) 确立的三应用单元部署形态（`docfabric-server` + `docfabric-worker` + `site-renderer`）及三件套底座（PostgreSQL + RustFS + Meilisearch）。不提前引入 Kafka、Redis 或独立协同集群。
4. **先夯实企业可用性，再做重架构跃迁**：按「**企业身份与细粒度安全（B）→ Context Help SDK（D）→ AI 自愈与生态扩张（v1.3）→ 可选 Yjs 协同与平台化（v2.0）**」推进。

---

## 3. 分阶段演进蓝图

```mermaid
flowchart LR
    NOW["当前基线 v1.1.0 / v1.1.1-beta.1<br/>OpenAPI 0.110.0 · 迁移 0020<br/>C / A / E35-E37 已交付"]
    S1B["阶段 1 · v1.2-B（下一优先）<br/>企业身份 · 细粒度安全"]
    S1D["阶段 1 · v1.2-D<br/>Context Help SDK"]
    S2["阶段 2 · v1.3<br/>AI 自愈 · 多模态 · 读者闭环 · 生态"]
    S3["阶段 3 · v2.0<br/>可选 Yjs 协同（P9-E01）· 平台化"]

    NOW --> S1B --> S1D --> S2 --> S3
```

### 阶段 1：`v1.2` 剩余批次（待启动时建 GitHub Issue）

| 顺序                   | 批次                               | 核心交付内容                                                                                                                                                                                                    | 复用锚点与约束                                                                                                     |
| ---------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **1（已交付）**        | **C：高频编校与审阅工作流提效**    | 文档模板库、文档台账批量操作、审阅指派与批准门槛、管理台命令面板；见 [ADR-079](../adr/ADR-079-editorial-productivity-templates-bulk-review-command.md)                                                          | 严守编校批准与线上发布分离                                                                                         |
| **2（已交付）**        | **A：可观测性与企业生产运维**      | 三进程 Prometheus `/metrics`、审计双账本查询导出、Outbox DLQ 与 Webhook 重放、`docfabric-backup.sh`；见 [ADR-080](../adr/ADR-080-observability-audit-dlq-and-backup-ops.md)                                    | 零新增重基础设施；`/metrics` 默认关闭且与公网隔离                                                                  |
| **3（下一优先·待立项）** | **B：企业身份与细粒度安全**        | • OIDC Groups Claim → Team 自动同步与映射规则（不新增第 5 类角色）<br>• 活跃会话查看与强制撤销（本人自查 + 组织管理员撤销）<br>• **Scoped API Token**：支持限定 `projectIds` / `siteIds` / 工具白名单 + 过期前 Webhook 告警<br>• 可选访客临时预览链接（带过期时间与撤销）或受限站 IP 白名单；按需补齐 `docfabric` CLI macOS/Windows 代码签名；补齐成员/团队/OIDC/API Token/登录审计 | 需先立 ADR 明确 Scoped Token 匹配矩阵与撤权立即生效语义                                                            |
| **4（待立项）**        | **D：Context Help SDK**            | • 轻量嵌入式帮助挂件 `<docfabric-help-widget>` / JS SDK（Shadow DOM 隔离，复用现有同源检索与 RAG 问答入口）<br>• 支持宿主业务系统按 URL 路由规则推荐关联文档                                                  | 兑现 [packages/site-sdk](../../packages/site-sdk/README.md) 占位；严格消费 Active Publication 与受限站实时鉴权     |

---

### 阶段 2：`v1.3` — 知识自愈、多模态、读者闭环与生态扩张

1. **AI 知识自愈与成本控制（Governance × AI）**
   - 联动无结果检索词、低有帮助率、过期文档与断链，定期生成知识缺口报告与更新草稿 Diff 提案（严格只落草稿走人工审阅）；
   - 源文档或 OpenAPI 新修订批准后检测关联 FAQ / 入门指南漂移并产出同步草案；
   - 引入 AI 术语表 / 品牌语气（Glossary & Style Guide）与翻译记忆（TM），提升一致性并降低重复 Token 消耗。
2. **多模态与画板 AI（点亮既有预留）**
   - 按需点亮 [ADR-059](../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) / [ADR-063](../adr/ADR-063-ai-phase2-cross-entity-generation.md) 在 `ai_jobs` 表预留的 `vision_config` 与 `generate_asset_alt_text`；
   - 按独立开关评估接入画板 `@drawing-board/ai-plugin`（遵循 [ADR-064](../adr/ADR-064-drawing-board-block.md) 边界）。
3. **读者闭环与受限站细粒度访问**
   - 阅读页「文档纠错 / 改进建议」：读者点选段落反馈问题，直连管理台收件箱或 Webhook 闭环低有帮助率页面；
   - 浏览器端收藏/最近浏览/阅读进度、多语言自动探测切换提示、跨浏览器（Safari/Firefox）与真实屏幕阅读器基线验收；
   - 评估受限站内容级可见性（按读者 Team/角色动态裁剪可见文档，须先立 ADR 评估缓存与索引隔离成本）。
4. **迁移器与组件生态**
   - 第三方 Wiki 迁移器（Confluence / Notion / 语雀 / GitLab Wiki），统一转换为 `.dfpkg` 或 KDoc 并复用现有预检向导；
   - `.dfpkg` 按需扩展定时归档与可选 FAQ/站点配置节（仍不替代底层物理冷备）；
   - 规范发布 `@docfabric/kdoc-{schema,renderer,editor,diff,markdown}`（承接 [ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) 与 [ADR-081](../adr/ADR-081-reusable-kdoc-transfer-sdk-and-go127.md)）。

---

### 阶段 3：`v2.0` — 重架构跃迁（按真实业务诉求触发）

1. **可选 Yjs 实时协同（原 `P9-E01`，维持 `Deferred`）**：独立可选协同网关（不绑死默认三应用单元自托管部署），与 KDoc `WorkingCopy` 快照、乐观锁降级、外置批注锚点及精确 Revision 审批无损兼容。
2. **迁移零停机化**：针对十万～百万文档级部署，引入 expand/contract 双阶段迁移流程与可选在线索引构建（`CREATE INDEX CONCURRENTLY`）。
3. **API `1.0.0` 契约冻结与多租户商业化（若走托管/SaaS）**：明确 OpenAPI 弃用周期、租户配额（存储 / AI Token / 并发构建 / 站点数）、计量导出与 BYOK。
4. **受控扩展机制**：基于 Webhook + MCP + 受控 KDoc 扩展块白名单开放轻量插件生态。

---

## 4. 明确反目标（克制边界）

- 不把 Git / PR / CI 引入核心业务模型；
- 不在无明确规模瓶颈前引入 Kafka、Redis 或独立协同集群；
- 不放开 AI / MCP / CLI 绕过人工审批自动激活线上站点；
- 不盲目推翻 KDoc V1 契约或重写双壳编辑器；
- 不默认给 `space_nodes` 的 `folder` 引入 ACL 继承；
- 关键高风险变更（ACL / 发布原子性 / 迁移 / 安全）后续优先探索独立交叉审查，降低单一模型自审盲区。

---

## 5. 立项与工作流约定（GitHub Issues）

本路线图不自动创建待办任务。启动任意新批次时按以下流程推进：

1. 用 `/grill-with-docs` 与用户对齐范围、产品边界与关键决策；
2. 涉及架构决策时先在 `docs/adr/` 新增 ADR（必要时通过 `/domain-modeling` 沉淀 `GLOSSARY.md`）；
3. 用 `/to-spec` 发布父级 GitHub Issue（标 `ready-for-agent`）；
4. 用 `/to-tickets` 拆分为垂直切片 Sub-issues 并建立原生 `blocked-by` 依赖边；
5. 经用户调度后用 `/implement-spec`（或单票 `/implement`）执行开发、验证与 `/code-review`。
