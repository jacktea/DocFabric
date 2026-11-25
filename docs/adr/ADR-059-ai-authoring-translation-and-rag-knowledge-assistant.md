# ADR-059 — Phase 9 AI 能力：写作、结构化翻译、双端语义检索与 RAG 知识问答

- Status: **Accepted**（2026-11-25 用户通过 `/grill-me` 对齐架构边界、确认「先交付 AI 写作与整篇变体翻译，后交付双端语义检索与 RAG 知识问答」的两阶段顺序，并经 `/plan` 批准立项 `P9-E02`～`P9-E04`）
- Date: 2026-11-25
- Scope: 组织级 OpenAI-Compatible Provider 配置与部署环境兜底、分层功能开关与公开站点网关限流/审计、编辑器行内 AI 写作与受控 KDoc 转换（Document & FAQ 共享）、`docfabric-worker` 异步整篇 `DocumentVariant` 保真翻译与 `If-Match` 乐观锁应用、复用 Meilisearch v1.55 的物理隔离双 Chunk 向量投影（`admin_chunks` / `reader_chunks`）、双端混合检索与 Grounded RAG 多轮问答抽屉、以及二期「跨实体知识生成」统一扩展点预留
- Amends: [ADR-005](ADR-005-search-projection.md)、[ADR-006](ADR-006-optimistic-editing.md)、[ADR-030](ADR-030-search-projection-isolation.md)、[ADR-040](ADR-040-oidc-sso-identity.md)、[ADR-047](ADR-047-analytics-events-retention.md)、[ADR-053](ADR-053-unified-site-runtime-and-entrypoints.md)、[ADR-058](ADR-058-site-templates-appearance-and-reader-ux.md)
- Upstream: [ADR-001](ADR-001-kdoc-stable-contract.md)、[ADR-004](ADR-004-working-copy-revision.md)、[ADR-010](ADR-010-effective-permissions.md)、[ADR-011](ADR-011-space-lifecycle.md)、[ADR-032](ADR-032-project-faq-editorial.md)、[ADR-035](ADR-035-api-definitions-and-immutable-revisions.md)、[ADR-041](ADR-041-private-site-runtime-access.md)、[ADR-056](ADR-056-space-unified-tree-and-authoring.md)、[ADR-057](ADR-057-retire-product-versions-and-publication-v3.md)

---

## Context

DocFabric 已完成 Phase 0～8 全部主干及 `P2-E18`（空间统一树）、`P2-E19`（退役产品版本与 Publication V3）、`P3-E10`（5 套双模式站点模板与阅读交互）收口。按照 [PLAN.md](../../PLAN.md) §6 与 §9，AI 写作、语义检索与知识问答长期后置至核心模型稳定后的 Phase 9。

结合实际业务诉求与既有架构约束，在进入 Phase 9 前需要解决五类关键工程问题：

1. **零强制外部依赖与私有部署兼容**：自托管或未购买模型服务的团队必须能在不配置任何 LLM / Embedding 的情况下正常使用 DocFabric 的全部核心编校、发布与关键词检索功能；已启用 AI 的组织需要同时支持公有云 API 与私有部署（Ollama / vLLM）等 OpenAI-Compatible 端点，并严格防范密钥泄露与 SSRF 攻击。
2. **两阶段解耦交付**：作者侧的 AI 写作、改写与多语言翻译只需 Chat LLM 与异步任务即可独立形成闭环；而双端语义检索与 RAG 问答依赖全量分块向量化与 Meilisearch 投影扩展。若强绑定为单一大批次，会推迟作者端提效能力落地并增大耦合风险。
3. **KDoc 结构安全与编校/发布不变量**：DocFabric 严禁任意 HTML 与不透明富文本直写，且要求 `WorkingCopy` 保存不生成 `Revision`、乐观锁（`If-Match`）防静默覆盖、批准不发布、归档冻结写入。AI 写作与整篇变体翻译绝不能绕过 KDoc Schema 校验或破坏 `codeBlock`、`assetId`、`snippetRef`、`documentRef`、`apiRef` 等精确引用实体。
4. **物理隔离与实时鉴权红线**：[ADR-030](ADR-030-search-projection-isolation.md) 冻结了管理端与读者端搜索的物理隔离与查询期实时授权（拒绝路径零标题/零计数泄露）。引入向量分块与 RAG 后，绝不能把未经发布的草稿或受限空间段落带入读者端上下文，也不能把无权访问的文档片段喂给管理端 LLM。
5. **零新增基础设施与面向二期的可扩展性**：保持 [deploy/compose.yaml](../../deploy/compose.yaml) 既有的三件套（PostgreSQL 17.2、RustFS、Meilisearch v1.55.0），并为二期「跨实体知识生成（文档 → FAQ 草稿、OpenAPI → 使用指南/代码示例、素材图片自动默认 AltText）」预留统一的数据结构与异步任务骨架。

---

## Decision

### D1. 组织级 OpenAI-Compatible 配置与部署环境变量兜底

- **统一协议**：一期所有生成式对话（Chat）与向量化（Embedding）均通过 **OpenAI-Compatible HTTP/SSE 协议**（`/v1/chat/completions`、`/v1/embeddings`）接入，天然兼容主流云端网关与私有 Ollama / vLLM 部署。
- **分层解析顺序**：组织设置表 `organization_ai_settings` 分别维护 `chat_config`、`embedding_config` 与预留多模态 `vision_config` 槽位（各包含 `baseUrl`、`model`、温度/维度等封闭参数及独立加密 API Key）。当组织未配置某类端点且开启 AI 时，允许回退部署级环境变量默认配置（`DOCFABRIC_AI_CHAT_*` / `DOCFABRIC_AI_EMBEDDING_*`）；未配置任何有效端点时，AI 入口保持不可用/降级，不影响系统其余功能。
- **密钥加密与只写不回显**：复用 [auth.go](../../backend/internal/core/auth.go) 的 `sealSecret` / `openSecret`（AEAD）对 API Key 进行服务端加密存储；任何 HTTP 读响应永不返回明文密钥，仅返回 `hasApiKey: true|false` 及非敏感配置。
- **SSRF 防护**：所有组织配置的自定义 `baseUrl` 复用 [site_runtimes.go](../../backend/internal/core/site_runtimes.go) 的 `validateRuntimeURLSSRF` 与 `newSSRFSafeHTTPClient`（校验协议白名单、解析 IP 拒绝环回/内网/链路本地地址）；私有部署 Ollama/vLLM 等内网端点必须通过部署环境变量 `DOCFABRIC_AI_ALLOW_PRIVATE` / `DOCFABRIC_AI_ALLOW_LOOPBACK` 显式放行，组织管理员不能绕过平台安全边界探测内网服务。

### D2. 分层功能开关、权限冻结、公开站限流与元数据审计

- **默认关闭的分层开关**：
  1. 组织总开关 `organization_ai_settings.enabled`（默认 `false`）；
  2. 项目级开关 `project_ai_settings`：`authoring_enabled`（AI 写作/翻译）与 `knowledge_assistant_enabled`（管理端知识检索/问答），均默认 `false`；
  3. 站点级开关 `site_ai_settings`：`hybrid_search_enabled`（混合语义检索）与 `reader_qa_enabled`（读者端 AI 问答），均默认 `false`。
  只有上级与当前级开关同时开启且对应模型就绪时，该能力才生效。
- **权限与归档边界**：
  - 编辑器写作、改写、翻译仅限具有对应项目/空间/文档写权限的 `Editor+`（及 Admin/Owner）角色；当 Project 或所属 Space 处于 `archived` 状态时，全部 AI 写入口与异步翻译应用接口返回 `409 ARCHIVED`，严禁绕过归档冻结。
  - 管理端知识助手与混合检索按当前用户实时权限开放给有项目访问权的成员；读者端接口对公开站按网关策略限流匿名访问，对受限站按 [ADR-041](ADR-041-private-site-runtime-access.md) 实时校验当前站点读者权限（未登录 401、无权 403，零内容/零计数泄露）。
- **网关限流与零正文计量审计**：
  - 公开站点 AI 问答接口强制实施基于客户端特征与匿名会话的滑动窗口速率限制（`rate_limit_rpm` 可在站点级受控配置并受平台上限封顶，超限返回 `429`）以及提问/历史上下文长度硬上限。
  - 新增 `ai_usage_events` 记录 `organization_id`、`project_id`、`site_id`、`actor_user_id` / `session_hash`、`feature`、`model`、`prompt_tokens`、`completion_tokens`、`latency_ms`、`status`、`error_code`，**严禁持久化用户提问原文、文档正文或模型生成正文**；原始事件保留 90 天（与 [ADR-047](ADR-047-analytics-events-retention.md) 明细保留期保持一致）。

### D3. 两阶段交付解耦与 `AuthoringContextProvider` 扩展插槽

- 明确采用 **「先交付 AI 写作与整篇变体翻译（`P9-E02` + `P9-E03`），后交付双端语义检索与 RAG 知识问答（`P9-E04`）」** 的顺序。
- 前半程只需配置 Chat LLM（Embedding 可为空）即可完整通过作者侧里程碑验收；AI 写作引擎在后端抽象 `AuthoringContextProvider` 接口：前半程默认仅注入当前文档标题、大纲与局部上下文；待后半程 `P9-E04` 交付管理端权限感知的 Chunk 向量检索后，直接实现该接口并自动点亮起草浮层中的「参考项目知识库」开关，无需重构编辑器或 SSE 协议。

### D4. 编辑器行内 AI 写作、受控 KDoc 转换与显式采纳

- **触发触点（Document 与 FAQ 共享）**：封装于共享 `@docfabric/kdoc-editor`，供 Document 编辑器与 FAQ 编辑器复用：
  - 选区 Bubble Menu：改写、润色、扩写、精简、语气调整（正式/通俗/技术文档风）、语法纠错、局部翻译；
  - 空行 `/ai` 与块手柄 `BlockHandleMenu`：根据指令起草、续写下文、将选中/草稿整理为结构化语义块（`steps`、`callout`、`table`、`tabs`、`details`）。
- **受控转换与 KDoc V1 强制校验**：
  - Prompt 约定输出受控「AI 安全块子集（JSON/受控 Markdown）」，经专门转换器降落为合法 KDoc V1 节点并执行完整 KDoc Validator 校验；严格禁止任意 HTML、未知节点或未授权的实体引用伪造，异常/不支持片段安全降级为纯文本段落。
  - 稳定性策略：对单个已有块进行原地改写/纠错/局部翻译时，保留原 `blockId`；插入或拆分为新块时分配全新的合法稳定 `blockId`。
- **流式预览对比与显式采纳**：
  - AI 流式响应呈现在独立浮层中（不直接向编辑器光标落字），可中断生成，并在替换模式下复用 [KdocDiffView.tsx](../../packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx) 展示差异。
  - 仅当作者显式点击 **「替换 / 下方插入」** 时才通过标准 ProseMirror transaction 写入编辑器：进入 `Ctrl+Z` 撤销栈、触发正常 `WorkingCopy` 乐观锁自动保存；**绝不自动提交审核、批准或修改已发布快照**。

### D5. 通用异步 `ai_jobs` 与整篇 `DocumentVariant` 保真翻译管道

- **异步任务管道**：整篇多语言翻译可能包含大量文本块，易受 HTTP 超时与页面刷新影响，因此统一经 `ai_jobs` + Outbox 投递至 `docfabric-worker` 异步分批执行（同时为二期长耗时批量生成任务提供统一调度框架）。
- **KDoc 树保真提取与回填**：
  - Worker 克隆源语言 `DocumentVariant` 的精确 KDoc 正文（可指定源语言的当前 `WorkingCopy` 或已批准 `Revision`），仅按 `blockId` 路径提取可译人类语言文本（`heading`、`paragraph`、`bulletList`/`orderedList`/`taskList` 内文、表格单元格文字、`callout`、`steps`、`tab.label`、`details.summary`、非空的显式 `image.altText`）。
  - **严格保护并原样透传** `codeBlock`（含代码文本与语言标识）、`image.assetId` 与宽高对齐属性、`attachment`、`snippetRef`、`documentRef`、`apiRef`、`embed`、`mention`、链接目标 `href`（含 `#blockId` 内部锚点）、`documentLink` marks 及全部颜色/边框/表格合并属性，最后执行完整 KDoc V1 校验。
- **防静默覆盖语义（ADR-006）**：
  - 若目标 `locale` 尚无 `DocumentVariant`，任务完成后直接创建目标 `DocumentVariant` 与 `draft` 状态 `WorkingCopy`（绝不自动提审）；
  - 若目标 `locale` 已存在 `DocumentVariant`，任务结果暂存于 `ai_jobs.result_payload`，不直接修改线上或他人正在编辑的 `WorkingCopy`；作者在编辑器预览整篇对比后点击 **「应用到草稿」**，经携带 `If-Match` 的正常保存/应用接口写入（遇 `412` 并发冲突复用现有冲突保留与二次确认语义）。

### D6. 复用 Meilisearch v1.55 的物理隔离双 Chunk 向量投影

- **零新增基础设施**：不将 [deploy/compose.yaml](../../deploy/compose.yaml) 的 PostgreSQL 17.2 镜像替换为第三方 `pgvector` 镜像，也不引入 Qdrant/Milvus 等独立向量库；直接复用既有 **Meilisearch v1.55.0** 原生支持的 `userProvided` 向量与 Hybrid Search。
- **物理隔离双 Chunk 索引**：
  - 在 [packages/search-projection-schema](../../packages/search-projection-schema/README.md) 中以增量契约形式新增两套独立 Chunk 投影：`docfabric_admin_chunks_v1`（键前缀 `admc:`）与 `docfabric_reader_chunks_v1`（键前缀 `rdrc:`），与既有的整篇索引 `docfabric_admin_v1` / `docfabric_reader_v1` 物理分离，互不干扰。
  - **多维度与模型切换兼容**：索引内不固定单一向量维度，按嵌入维度命名 `userProvided` embedder（如 `vec_d1024`、`vec_d1536`、`vec_d3072`）；查询期严格按目标组织当前生效 Embedding 配置对应的 embedder 名称检索。组织变更 Embedding 模型后，记录模型指纹并标记历史向量需重建，通过重建任务/CLI 平滑收敛，绝不混用不同模型向量做余弦检索。
- **KDoc 语义分块与成本去重**：
  - 按 KDoc `heading` 树切分章节并保留 `headingPath`，超长章节按完整 block 边界切分（附带受控 overlap），尽量保持 `codeBlock`/`table`/`callout`/`steps` 完整；每个 Chunk 记录 `startBlockId` 与 `blockIds[]`；FAQ 按单条问答切块，API Definition 沿用受控名称/描述摘要。
  - `ai_chunk_embedding_cache` 按 `(organization_id, embedding_model_key, content_hash)` 缓存已计算向量，结合 `ai_chunk_projection_inbox` 幂等消费 Outbox 事件（无 `outbox_events` 外键防行锁死锁），对高频保存的 `WorkingCopy` 只为内容真正发生变化的 Chunk 调用 Embedding API。

### D7. 双端混合检索与 Grounded RAG 多轮问答

- **查询期权威裁剪（绝不以索引代替鉴权）**：
  - **读者端**：沿用 [ADR-030](ADR-030-search-projection-isolation.md) 与 [ADR-041](ADR-041-private-site-runtime-access.md)，每请求先执行 `LoadServingPublication` 绑定数据库当前 `siteId + publicationId`（+ 目标 `locale`），受限站点实时校验读者会话与 Project 权限（401/403 零泄露、零计数）；同源网关 `/{mountPrefix}/_gateway/ai/ask` 与 `/{mountPrefix}/_gateway/search` 保持一致的部署拓扑（受管运行时透传/隔离会话，`external_static` 导出站隐藏 AI 问答或仅做客户端本地检索）。
  - **管理端**：按请求者实时有效 Space 权限与 Document 例外（[ADR-010](ADR-010-effective-permissions.md)）裁剪全部混合召回结果，绝不将无权 Chunk 送入 LLM Prompt。
- **Grounded RAG 与多轮会话态**：
  - 既有搜索与 `Cmd/Ctrl+K` 在混合检索就绪后升级为 Hybrid 排序（Embedding 未配置或上游故障时无感回退 BM25 关键词检索），并提供「向 AI 提问」入口一键打开**可收起右侧多轮问答抽屉**；管理端顶栏提供同构内部知识助手抽屉。
  - 多轮上下文由浏览器 `sessionStorage` 维护最近 N 轮（如 5 轮）随请求提交，服务端执行严格字符与轮数截断，先结合历史做问题改写（Query Contextualization），再执行权限/快照受控的混合召回，最后通过 SSE（`delta` / `citations` / `done` / `error`）输出回答。
  - **防幻觉约束**：系统提示词强制要求回答严格依据召回 Chunk，无充分依据时明确声明「当前文档未覆盖/未找到可靠依据」；所有文内引用编号绑定精确 Chunk 元数据，展示包含文档标题、章节路径与直达 `#blockId` 锚点高亮的引用卡片。

### D8. 二期「跨实体知识生成」统一扩展点预留

- `ai_jobs` 从第一天起使用通用 `job_type`（一期 `translate_variant`；二期无缝扩展 `generate_faq_drafts`、`generate_api_guide`、`generate_asset_alt_text`）与统一 `target_kind`/`input_payload`/`result_payload` 模型，避免二期重复建表与重写调度器。
- `organization_ai_settings` 预留可选 `vision_config` 槽位，复用同一套加密、SSRF 校验与测试连接能力。
- 所有二期跨实体生成能力在设计上延续「只产草稿或待确认建议，人工确认并走常规提审/发布流」的冻结原则。

---

## Consequences

### Positive
- **低风险渐进落地**：先交付不依赖向量库的 AI 写作与变体翻译，作者可立刻在真实编辑流中受益；再稳步交付双端语义检索与 RAG 问答，中间通过 `P9-T006` 独立把关。
- **部署极简、不破坏既有基线**：复用 PostgreSQL 17.2 + Meilisearch v1.55.0，不引入额外服务或变更核心数据库镜像。
- **安全与权限零退步**：密钥加密、SSRF 防护、归档冻结、`If-Match` 乐观锁、KDoc 严格校验、双索引物理隔离与受限站实时鉴权全部与 V1 既有契约对齐。

### Trade-offs & Risks
- **Meilisearch `userProvided` 向量容量与维度切换**：多组织使用不同维度 Embedding 时同一索引需声明多个维度命名的 embedder，并在后台提供「模型变更后重建向量投影」的明确提示与 CLI 工具。
- **LLM 输出不稳定导致结构化解析失败**：通过“受控安全块子集 + KDoc 转换器降级纯文本 + 完整 Schema 校验 + 预览对比不直写正文”四重防线兜底，确保最坏情况也不污染 WorkingCopy。
- **公开站点 RAG 成本与滥用风险**：通过站点级默认关闭、`rate_limit_rpm` 滑动窗口限流、输入/上下文长度硬上限与 `ai_usage_events` 计量观测共同控制。

---

## Alternatives Considered

1. **将 PostgreSQL 17.2 替换为 `pgvector` 镜像作为向量库**：一期否决。仓库 [backend/migrations/manifest.json](../../backend/migrations/manifest.json) 与 [deploy/compose.yaml](../../deploy/compose.yaml) 已按官方固定摘要锁定 PostgreSQL 17.2，更换镜像会冲击既有所有迁移验证与容器拓扑；而现有 Meilisearch v1.55 原生支持 `userProvided` 向量与 Hybrid Search，可实现零基础设施增量落地。
2. **先做 RAG 知识问答、后做 AI 写作翻译**：被用户调整否决。AI 写作与多语言变体翻译仅依赖 Chat LLM，链路更短、收益更直接，先做写作翻译能更早跑通模型配置、SSRF/密文、SSE 与 `ai_jobs` 底座。
3. **整篇 `DocumentVariant` 翻译通过单一同步 HTTP/SSE 完成并直接覆写草稿**：被否决。长文档易超时且刷新即中断，且直接覆盖违背 [ADR-006](ADR-006-optimistic-editing.md) 防并发覆盖语义；改为 Worker `ai_jobs` 异步执行 + 已有草稿预览 `If-Match` 应用。
4. **在数据库持久化公开站与管理端多轮聊天历史表**：一期否决。公开站匿名访客有隐私与无限增长负担，浏览器 `sessionStorage` 维护最近 N 轮 + 服务端无状态裁剪足以支撑流畅的多轮追问体验，同时保持零正文留存合规边界。

---

## Follow-ups

- 功能规格：[docs/design/ai-capabilities-spec.md](../design/ai-capabilities-spec.md)
- 实施计划与迁移/契约草案：[docs/plans/ai-capabilities-plan.md](../plans/ai-capabilities-plan.md)
- Phase 9 任务体系（保留 `P9-E01` 实时协同为 Deferred；新立 `P9-E02`～`P9-E04` 共 `P9-T001`～`P9-T010`）：[docs/issues/phase-9/README.md](../issues/phase-9/README.md)
- 首项就绪任务与交接提示词：[P9-T001](../issues/phase-9/P9-T001.md) · [P9-T001-next-session.md](../issues/handoffs/P9-T001-next-session.md)
