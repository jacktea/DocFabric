# DocFabric 后续演进 Roadmap（v1.1 ～ v2.0）

Last updated: 2026-12-14
Status: **Approved Direction（仅路线规划基线，不自动授权执行；各批次开工前须按规则逐项拍板并登记 `registry.json`）**。`v1.1` 批次 A（`P3-E11`）、批次 B（`P3-E12`）与批次 C（`P3-E13`：Go CLI 与 CI/CD 集成）均已完成收口，并已合入并推送到 `origin/main`（`main` @ `8d1efca6`）。批次 D（`P3-E14`：Outbound Webhooks 与外部通知闭环）已在 `codex/v1.1-batch-d` 完成两轮验收与批次收口，`P3-E15`（管理侧 MCP 建模/素材能力扩展与本地传图桥接，[ADR-072](../adr/ADR-072-mcp-authoring-and-asset-ingestion.md) · [Spec](../design/mcp-authoring-and-assets-spec.md) · [Plan](./mcp-authoring-and-assets-plan.md)）已于 2026-12-12 在 `codex/mcp-authoring-and-assets` 完成 `P3-T070`～`P3-T074` 全部交付与两轮全栈收口；增补批次 `P3-E16`（MCP stdio 指引与 CLI 制品分发，[ADR-076](../adr/ADR-076-cli-multi-platform-distribution-and-stdio-guides.md)）已随 `main` 推送并发布 `v1.0.8`。`P3-E17`（Agent Skill 随 CLI 分发与一条命令安装，[ADR-077](../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md) · [Spec](../design/agent-skill-install-spec.md) · [Plan](./agent-skill-install-plan.md)）已于 2026-12-14 用户拍板立项并在 `codex/agent-skill-install` 完成 `P3-T078`～`P3-T081` 全部交付与批次收口（仅本地，未 push、未合并 `main`）。

本文档定义 DocFabric 在完成 `v1.0.5`（Phase 0～8 与 Phase 9 AI 1/2 期）后的下一阶段演进路线，作为长期活文档（living plan）持续维护。

---

## 1. 当前基线锚点（2026-12-11）

- **主干版本**：`main` @ `8d1efca6`（与 `origin/main` 一致），已包含 `v1.1` 批次 A（`codex/p3-e11-seo-redirects-ai`）、批次 B（`codex/p3-e12-dual-mcp`）与批次 C（`codex/v1.1-batch-c`）；发布镜像与一键安装脚本基线仍为 `v1.0.5`（`71a9ea07`），批次 D 尚未发布。
- **任务与门禁**：[registry.json](../issues/registry.json) 中历史 **301** 个 Issue 与 **9/9** 阶段门禁（`P0-EXIT` ～ `P8-EXIT`）均已收口；**77** 个 Epic 中仅原始远期项 [P9-E01（Yjs 实时协同）](../issues/phase-9/README.md#p9-e01--realtime-collaboration-yjs--deferred) 维持 `Deferred`；批次 A（`P3-E11`）、批次 B（`P3-E12`）与批次 C（`P3-E13`）全部 Done / `self_review_passed`；批次 D [P3-E14](../issues/phase-3/README.md#p3-e14) 七项（`P3-T063`～`P3-T069`）全部 Done / `self_review_passed`。
- **正式契约**：OpenAPI `0.97.0`（272 操作，见 [api/openapi.yaml](../../api/openapi.yaml)）；数据库迁移收敛为 `0001_core.sql` + `0002_drawings.sql` + `0003_site_seo_and_redirects.sql` + `0004_mcp_and_token_scopes.sql`（142 表 / 42 `z_core_change`）。
- **核心能力现状**：已完成统一知识核心与空间树、块式/传统双壳可嵌入编辑器（含画板、分栏、嵌套容器、多级编号与结构化 Diff）、全格式导入导出（Markdown / DOCX / Typst PDF / EPUB）、划词批注与站内收件箱、无状态多站点渲染与入口生命周期、5 套站点模板、双索引物理隔离检索、OIDC+本地双登录、治理分析以及 Phase 9 AI 一/二期（写作、变体翻译、双端 RAG 问答、文档 → FAQ、OpenAPI → 入门指南）。

---

## 2. 规划原则与不可破坏边界

1. **只增价值，不破产品不变量**：坚持 Content 与 Site 解耦、KDoc 为长期正文契约、Active Publication 不可变、管理端与读者端搜索物理隔离、不把 Git/PR 变成核心业务模型。
2. **AI 与自动化写操作严守审批边界**：外部 AI Agent（MCP）或 CI/CLI 写入的内容默认仅进入 `WorkingCopy` 草稿或触发「提交审阅」，**绝不绕过人工审核直接修改或激活线上站点**；全链路强制带操作者身份写入事务级审计日志。
3. **零额外基础设施优先**：保持 [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md) 确立的三应用单元部署形态（`docfabric-server` + `docfabric-worker` + `site-renderer`）及三件套底座（PostgreSQL + RustFS + Meilisearch），不提前引入 Kafka、Redis 或独立协同集群。
4. **先补“对外分发与企业可用性短板”，再做“重架构跃迁”**：优先打通 SEO、外链防断、AI-Ready 分发、外部 Agent/CI 接入与 IM/邮件触达；将 Yjs 实时协同后置为 `v2.0` 独立里程碑。

---

## 3. 分阶段演进蓝图

```mermaid
flowchart LR
    V10["v1.0.5 基线<br/>核心闭环 + AI 1/2期 + 专业编辑"]
    V11A["v1.1 批次 A<br/>SEO · 301 重定向 · AI-Ready"]
    V11B["v1.1 批次 B<br/>双端 MCP Server"]
    V11C["v1.1 批次 C<br/>Go CLI · CI/CD 集成"]
    V11D["v1.1 批次 D<br/>Outbound Webhooks · 通知"]
    V12["v1.2<br/>Context Help SDK · 企业运维 · 模板/批量"]
    V13["v1.3<br/>AI 知识自愈 · 多模态 · 组件生态"]
    V20["v2.0<br/>Yjs 实时协同（P9-E01）"]

    V10 --> V11A --> V11B --> V11C --> V11D --> V12 --> V13 --> V20
```

### 阶段一：`v1.1` — AI-Native 分发、MCP 生态与工程集成（优先推进）

将 DocFabric 从“写得好、能发布”升级为“**搜得到、AI 读得准、Agent 接得进、变更推得出**”，严格按以下 4 个批次依次落地：

| 顺序 | 建议批次 | 核心交付内容 | 复用锚点与架构约束 |
| --- | --- | --- | --- |
| **1（已完成 `P3-E11`）** | **批次 A：SEO、301 重定向与 AI-Ready 静态分发**<br>（[ADR-068](../adr/ADR-068-seo-redirects-and-ai-ready-distribution.md) · [Spec](../design/seo-redirects-and-ai-ready-spec.md) · [Plan](./seo-redirects-and-ai-ready-plan.md) · [证据 `P3-T049`](../issues/evidence/P3-T049.md)） | • **传统 SEO**：站点自动生成 `sitemap.xml`、`robots.txt`（受限站默认禁收），页面补齐 Canonical / OpenGraph / JSON-LD 元数据<br>• **301 重定向**：Site 级路径重定向规则管理（冲突/环路校验、改 slug 建议补规则、避免外部链接 404）<br>• **AI-Ready 分发**：`site-renderer` 暴露 `/llms.txt`、`/llms-full.txt` 与单页 `*.md` 纯文本端点，并在阅读页提供「复制为 Markdown」 | **已完成**：两轮真实全栈验收 `72` checks / `0` unverified / `0` pageerror；OpenAPI `0.96.0` / 272 操作 / 迁移 `0003` / 142 表；零新基础设施；复用现有 KDoc → Markdown 渲染与 Active Publication 快照边界，严禁草稿或无权内容泄露 |
| **2（已完成 `P3-E12`）** | **批次 B：DocFabric 双端 MCP Server**<br>（[ADR-069](../adr/ADR-069-dual-mcp-server.md) · [Spec](../design/mcp-server-spec.md) · [Plan](./mcp-server-plan.md) · [证据 `P3-T055`](../issues/evidence/P3-T055.md) · [批次交接](../issues/handoffs/P3-E12-closeout-next-session.md)） | • **读者侧只读 MCP**（`/{mountPrefix}/_mcp`）：暴露 `get_site_info`、`list_navigation`、`search_docs`、`get_page`、`list_faqs`、`get_api_operation` 与 `resources/*`，严格绑定 Active Publication 与受限站实时鉴权（鉴权先于 `mcpEnabled`，`robots.txt` 默认 `Disallow: /_mcp`）<br>• **管理侧受控读写 MCP**（`docfabric-server` 暴露 `/mcp/v1`）：强制 Bearer-only（拒收 Cookie）+ Token `read_only`/`read_write` 范围全局守卫，提供 11 个只读工具与 6 个受控写工具（草稿/批注/提审）<br>• **轻量接入 UI**：站点分发区开关/配置复制、API 令牌只读级别与接入指引 | **已完成**：两轮真实全栈验收（每轮 `48` checks / `0` unverified / `0` pageerror / axe `0` critical·serious），`0003→0004` 142 表零漂移，根级门禁 `272/272` 零豁免；无状态 Streamable HTTP、零新基础设施；写操作经 `transfer/markdown` 落 KDoc V1 并强制强 `If-Match` 与富块覆写确认；绝不暴露批准/激活/回滚/删除/ACL 工具；全链路写事务审计 `mcp.<tool>` |
| **3（已完成 `P3-E13`）** | **批次 C：DocFabric Go CLI 与 CI/CD 推送集成**<br>（[ADR-070](../adr/ADR-070-go-cli-and-ci-integration.md) · [Spec](../design/cli-and-ci-spec.md) · [Plan](./cli-and-ci-plan.md) · [证据 `P3-T062`](../issues/evidence/P3-T062.md)） | • 单文件 Go CLI（`docfabric`）：支持 `api push`（同步 `openapi.yaml`）、`doc sync`（同步 Markdown/ZIP 至指定 Space 草稿）、`site build`（受控触发候选构建并轮询结果）<br>• 提供 `docfabric mcp --endpoint ...` 将远端 HTTP MCP 桥接为本地 `stdio`，兼容主流 IDE 与桌面 Agent | **已完成**：2026-12-11 收口；两轮真实隔离全栈验收各 `30` checks / `0` fail，根级门禁 `10/10` 退出码 `0`；严格复用 OpenAPI `0.97.0` 与现有 API Token，零服务端契约/迁移变更 |
| **4（已完成 `P3-E14`）** | **批次 D：Outbound Webhooks 与外部通知闭环**<br>（[ADR-071](../adr/ADR-071-outbound-webhooks-and-notifications.md) · [Spec](../design/outbound-webhooks-spec.md) · [Plan](./outbound-webhooks-plan.md) · [批次入口](../issues/phase-3/README.md#p3-e14)） | • 基于 PostgreSQL Outbox 新增组织/项目级 Webhook 订阅（HMAC-SHA256 签名、指数退避重试、投递记录与一键测试）<br>• 内置通知适配器：飞书 / 企微 / 钉钉 / Slack / SMTP 邮件，覆盖文档提审/退回/批准、批注 `@提及`、站点激活/失败、文档过期告警 | **已完成**（2026-12-12 收口）：OpenAPI `0.98.0` / 290 操作、迁移 `0005` / 146 表；两轮真实隔离全栈验收各 `85` checks / `0` fail / `0` unverified / `0` pageerror，根级门禁 `10/10` 退出码 `0`；证据 [P3-T069](../issues/evidence/P3-T069.md) · [报告](../issues/evidence/P3-T069-report.json)。与批次 B/C 形成闭环 —— Agent/CI 推送草稿并提审后，审核人即刻收到通知并直达 `KdocDiffView` 审阅页 |
| **已完成（增补 `P3-E15`）** | **MCP 建模与素材扩展（`P3-E15`）**<br>（[ADR-072](../adr/ADR-072-mcp-authoring-and-asset-ingestion.md) · [Spec](../design/mcp-authoring-and-assets-spec.md) · [Plan](./mcp-authoring-and-assets-plan.md) · [证据 `P3-T074`](../issues/evidence/P3-T074.md) · [批次交接](../issues/handoffs/P3-E15-closeout-next-session.md)） | • 管理侧 `/mcp/v1` 补齐 `list_organizations`/`list_assets`/`get_asset` 与 `create_project`/`create_space`/`create_space_folder`/`import_asset_from_url`/`upload_asset`，并增强 `initialize.instructions` 树规则引导与文档图片绑定<br>• `transfer/markdown` 安全提取 `<img>`；`docfabric mcp` 本地拦截 `upload_local_asset`（含 `.avif` 本地转码与 SHA-256 查重）与 `docfabric asset upload` CLI | **已完成**（2026-12-12 收口，`codex/mcp-authoring-and-assets` 仅本地）：零 OpenAPI / 迁移变更（沿用 `0.98.0` / `0005`）；两轮真实隔离全栈验收各 `31` checks / `0` fail / `0` unverified / `0` pageerror（含 MDE 4 本轻量书 + `6.8 MB` 大图共 97 篇草稿且 `document_revisions=0`），根级门禁 `10/10` 退出码 `0` |
| **已完成（增补 `P3-E16`）** | **MCP stdio 指引与 CLI 制品分发（`P3-E16`）**<br>（[ADR-076](../adr/ADR-076-cli-multi-platform-distribution-and-stdio-guides.md) · [证据 `P3-T075`](../issues/evidence/P3-T075.md) · [证据 `P3-T076`](../issues/evidence/P3-T076.md) · [证据 `P3-T077`](../issues/evidence/P3-T077.md) · [批次交接](../issues/handoffs/P3-E16-closeout-next-session.md)） | • 管理端与读者端 MCP 指引增加 `HTTP 直连` / `stdio 命令` 传输切换与 `docfabric mcp` 模板，令牌占位位置随传输方式变化<br>• `scripts/cli-dist.sh` 单一平台矩阵（`linux`/`darwin`/`windows` × `amd64`/`arm64`）产出二进制 + `SHA256SUMS` + `VERSION`；CLI CI 保留工作流产物，Release 附加到 GitHub Release，server 镜像内置<br>• OpenAPI `0.104.0` 只读操作 `listCliDownloads` / `downloadCliBuild`（任意已认证主体，`no-store`，未知文件名掩码 `404`）+ 管理端「docfabric CLI 下载」区块 | **已完成**（2026-12-14 收口并随 `main` 推送，发布 `v1.0.8`）：additive 契约变更、零迁移；`validate-contracts`、`codegen:check`、`core:integration`（含 `CliDownloads` 零豁免覆盖）与根级门禁全绿；Release 附件与镜像内置制品由 Release 工作流实跑产出 |
| **已完成（增补 `P3-E17`，仅本地）** | **Agent Skill 随 CLI 分发与一条命令安装（`P3-E17`）**<br>（[ADR-077](../adr/ADR-077-agent-skill-bundled-with-cli-and-one-command-install.md) · [Spec](../design/agent-skill-install-spec.md) · [Plan](./agent-skill-install-plan.md)） | • Agent Skill 源包内嵌 `docfabric` CLI（`go:embed`），`docfabric agent install` 一条命令完成 skill 落位（`~/.agents/skills` + 客户端符号链接）、本机配置与 `0600` 令牌文件、MCP stdio 桥接注册与连通性自检<br>• 管理端「管理侧 MCP 接入指引」置顶一条命令安装并给出未签名首次运行指引；skill 速查表工具名由测试钉到 MCP 注册表 | **零契约、零迁移、零服务端变更**；默认 stdio 桥接（`upload_local_asset` 可用，令牌不进 Agent 客户端配置）；不做代码签名；仅调用客户端官方 `mcp add`，不改写第三方配置。分支 `codex/agent-skill-install`（2026-12-14 立项并收口，`P3-T078`～`P3-T081` 全部 Done / 自审；skill 设为仅由用户显式调用；仅本地，未合并 `main`） |

---

### 阶段二：`v1.2` — 嵌入式分发与企业生产运维

1. **Context Help SDK（兑现 [packages/site-sdk](../../packages/site-sdk/README.md) 占位）**
   - 交付轻量嵌入式帮助挂件（`<docfabric-help-widget>` / JS SDK），支持宿主业务系统按路由规则推荐关联文档，并在挂件内嵌入站点检索与 RAG 问答抽屉（复用无 Tailwind / Shadow DOM 经验）。
2. **企业运维与可观测性控制面**
   - 管理端「审计日志」查询与 CSV/JSON 合规导出（消费现有事务级配对审计表）；
   - Worker Outbox 死信队列（DLQ）可视化查看与单条/批量重放；
   - Prometheus `/metrics` 指标端点与备份恢复脚本（PostgreSQL + RustFS + Meilisearch 重建校验）。
3. **企业身份增强与高频编校提效**
   - OIDC Groups Claim → Team 自动同步与活跃会话查看/强制撤销；
   - Project/Space 级文档模板库（PRD / SOP / 故障复盘 / Release Notes 一键建文）、文档台账批量操作（改 Owner / Audience / 移动目录 / 批量提审）与审阅指派（Assigned Reviewer）。

---

### 阶段三：`v1.3` — AI 知识自愈、多模态与组件生态

1. **AI 知识自愈（Governance + AI 联动）**
   - 基于 Phase 8 的无结果检索词、低有帮助率页面与过期文档，定期生成知识缺口报告与更新草稿 Diff 建议；
   - 文档或 OpenAPI 修订变更时，自动检测关联 FAQ / 入门指南是否失真并生成同步更新草案（仍走人工确认与提审流）。
2. **可选多模态与画板 AI**
   - 按需点亮 [ADR-059](../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) / [ADR-063](../adr/ADR-063-ai-phase2-cross-entity-generation.md) 已在 `ai_jobs` 表中预留的 `generate_asset_alt_text` 与 `vision_config`；
   - 评估接入画板 `@drawing-board/ai-plugin`（遵循 [ADR-064](../adr/ADR-064-drawing-board-block.md) 边界），保持独立开关控制。
3. **KDoc 独立组件库生态**
   - 承接 [ADR-066](../adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md) Follow-ups：建立 `@docfabric/kdoc-{schema,renderer,editor,diff}` 独立发版流水线、外部接入文档与 Vue/Web Component 示例。

---

### 阶段四：`v2.0` — 实时协同跃迁（远期）

- 重启原始规划中唯一剩余的 `Deferred` 项 **[P9-E01（Yjs 实时协同）](../issues/phase-9/README.md#p9-e01--realtime-collaboration-yjs--deferred)**：采用可选协同网关模式（WebSocket + Yjs 协同状态与 PostgreSQL KDoc `WorkingCopy` 定期快照落盘），与现有乐观锁、划词批注和精确 Revision 审批流无损兼容，避免给不需要实时协同的自托管用户增加默认部署复杂度。

---

## 4. 横向治理与就绪评估事项

- **状态快照卫生**：定期把已收口批次流水账从根目录 [STATUS.md](../../STATUS.md) 归档至 [docs/history/](../history/)，保持 `STATUS.md` 为轻量快照。
- **刷新生产就绪基线**：[P8-EXIT-release-readiness-r2.md](../issues/evidence/P8-EXIT-release-readiness-r2.md) 仍记录 2026-11-17 旧提交的 `not_ready` 口径；计划在 `v1.1` 阶段基于 `v1.0.5+` 补做大规模站点构建/并发检索压测与生产就绪复判。

---

## 5. 立项与执行门禁约定

- 本路线图不直接产生可执行的 `Ready` 任务，也不自动修改 [registry.json](../issues/registry.json) 或历史门禁（`P0-EXIT` ～ `P8-EXIT`）。
- 每个批次启动前须严格走完：
  1. 范围与产品边界人工拍板；
  2. 冻结 ADR + 功能 Spec + 实施计划（放入 `docs/adr/`、`docs/design/`、`docs/plans/`）；
  3. 拆解 Issue 并登记至 [registry.json](../issues/registry.json) 与对应 Phase README；
  4. 获明确授权后逐项认领执行与全栈联合验收。
