# Phase 9 AI 能力（写作、结构化翻译与双端知识问答体系）— 功能规格（Spec）

- 状态：**Delivered — Phase 9 AI 本批已交付（`P9-E02`～`P9-E04`，`P9-T001`～`P9-T010` 全部 Done / `self_review_passed`，2026-11-27；联合验收见 [P9-T010 证据](../issues/evidence/P9-T010.md)）。仅 `P9-E01` 实时协同（Yjs）保持 Deferred；二期「跨实体知识生成」未立项、待用户调度。**
- 关联决策：[ADR-059](../adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md)
- 实施计划：[ai-capabilities-plan.md](../plans/ai-capabilities-plan.md)
- 交付顺序：**阶段 A（`P9-E02` + `P9-E03`：底座 + AI 写作与整篇变体翻译，`P9-T001`～`P9-T006`）** → **阶段 B（`P9-E04`：双端语义检索与 RAG 知识问答体系，`P9-T007`～`P9-T010`）**

---

## 1. 总体原则与产品不变量

1. **零 AI 依赖安全基线**：未配置组织级 AI 模型且未注入部署级默认环境变量时，DocFabric 的组织/项目管理、文档/FAQ 编校、站点构建/激活/回滚、基础关键词搜索与受限访问控制 100% 正常工作，不出现阻断报错或未捕获异常。
2. **两阶段独立可验收**：
   - 仅配置 Chat LLM（未配置 Embedding）时，阶段 A（AI 写作、改写、优化、选区翻译与整篇 `DocumentVariant` 结构化翻译）必须完整可用，并通过 `P9-T006` 真实栈里程碑验收；
   - 配置 Embedding 并启用向量投影后，阶段 B 自动解锁双端混合检索、RAG 问答抽屉以及写作起草浮层中的「参考项目知识库」开关。
3. **严守 KDoc V1 与编校/发布分离**：
   - AI 生成的一切正文必须经受控转换器落为合法 [KDoc V1](../../packages/kdoc-schema/README.md) 节点（零任意 HTML、零未校验结构）；
   - AI 写作与翻译只能通过作者显式采纳写入 `WorkingCopy` 草稿（支持 `Ctrl+Z` 与乐观锁保存），**绝不自动提交审核、自动批准、改写既有不可变 `Revision` 或更新已激活 `Publication`**。
4. **物理隔离与受限零泄露**：
   - 沿用 [ADR-030](../adr/ADR-030-search-projection-isolation.md) 与 [ADR-041](../adr/ADR-041-private-site-runtime-access.md)，管理端与读者端 Chunk 向量索引及查询入口物理隔离；
   - 读者端只检索并基于当前站点 `Active Publication` 作答，受限站点未登录返回 `401`、无权限返回 `403`，拒绝体零标题、零片段、零计数泄露；管理端严格按调用者实时 Space/Document 权限裁剪上下文。
5. **归档冻结与无正文留存**：Project 或所属 Space 归档后，全部 AI 写入口（行内生成采纳、新建翻译变体、应用翻译暂存结果）返回 `409` 并禁用 UI 按钮；`ai_usage_events` 只记计量与状态元数据，严禁落盘正文或提问内容。

---

## 2. AI 模型配置、分层开关与网关护栏

### 2.1 组织级 Provider 配置与 env 兜底

| 配置项 | 结构与约束 | 安全与默认值 |
| --- | --- | --- |
| `enabled` | `boolean` | 默认 `false`（组织级总开关） |
| `chat` | `{ providerType: "openai_compatible", baseUrl, apiKey?, hasApiKey, model, temperature?, maxOutputTokens? }` | `baseUrl` 须为合法 `http(s)` URL 且经 SSRF 校验；`apiKey` 只写不回显 |
| `embedding` | `{ providerType: "openai_compatible", baseUrl, apiKey?, hasApiKey, model, dimensions }` | `dimensions` 为正整数（如 `1024`/`1536`/`3072`）；用于选择 `vec_d<dimensions>` embedder |
| `vision`（二期预留） | 同构可选对象 `{ providerType, baseUrl, apiKey?, hasApiKey, model }` | 一期仅持久化结构校验与加密能力，暂不暴露前端启用入口 |

- **env 兜底优先级**：解析顺序为 `组织配置（已填端点与模型） > 部署环境变量（DOCFABRIC_AI_CHAT_* / DOCFABRIC_AI_EMBEDDING_*）`；若组织开启总开关但未单独填 API Key 且使用组织自定义 `baseUrl`，不得把平台全局 Key 泄露给第三方未知域名。
- **SSRF 防护**：默认阻止私网、环回及链路本地 IP；自托管连本地 Ollama / vLLM 需运维通过 `DOCFABRIC_AI_ALLOW_PRIVATE=true` / `DOCFABRIC_AI_ALLOW_LOOPBACK=true` 显式开启。
- **测试连接**：管理端组织设置页「AI 与模型」提供针对 Chat 与 Embedding 的独立「测试连接」按钮（发送极小非持久化探测请求，返回延迟与错误摘要，遵循强 ETag `If-Match` 并发保存语义，仅 `Organization Admin` 可编辑，普通成员只读且仅见脱敏状态）。

### 2.2 分层开关与角色权限矩阵

| 开关层级 | 控制项（默认均 `false`） | 允许操作角色 | 归档影响 |
| --- | --- | --- | --- |
| 组织级 | `organization_ai_settings.enabled` | 组织管理员 | — |
| 项目级 | `project_ai_settings.authoring_enabled`（写作/翻译）<br>`project_ai_settings.knowledge_assistant_enabled`（管理端语义检索/问答） | 项目管理员 | Project 归档后禁止修改配置 |
| 站点级 | `site_ai_settings.hybrid_search_enabled`（混合检索）<br>`site_ai_settings.reader_qa_enabled`（读者问答抽屉）<br>`site_ai_settings.rate_limit_rpm`（公开站限流，受平台上限封顶） | 项目管理员或站点负责人 | Project 归档后禁止修改配置 |

- **行为授权**：
  - 行内 AI 写作 / 变体翻译：要求组织总开关 + 项目 `authoring_enabled` 为 `true`，且当前用户具备目标 Document（含所属 Space 非归档）或 FAQ 的编辑权（`Editor` / `Admin`）。
  - 管理端知识助手与混合检索：要求组织总开关 + 项目 `knowledge_assistant_enabled` 为 `true`，且用户为当前 Project 成员；按实时 Space/Document 权限裁剪结果。
  - 读者端问答 / 混合检索：要求组织总开关 + 站点对应开关为 `true` + 站点处于激活服务态（`serving_state='serving'`）；受限站额外校验读者登录态与项目访问权限。

### 2.3 限流、熔断与审计口径

- **公开站点限流**：`POST /{mountPrefix}/_gateway/ai/ask` 对公开站按 `IP + 匿名会话` 实施滑动窗口限流（站点 `rate_limit_rpm` 取值 `1..120`，受部署环境变量全局上限封顶），超限返回标准 `429 Too Many Requests`（含 `Retry-After`）。
- **请求预算**：单次问答输入长度（如 `<= 1000` 字符）、携带历史轮数（最近 `5` 轮）、行内写作选区上下文长度均设置硬性服务端上限，超出返回 `422`。
- **计量与审计**：每次 AI 调用完成/失败均写入 `ai_usage_events`（记录 `organizationId`、`projectId`、`siteId`、`actorUserId` / `sessionHash`、`feature`、`model`、`promptTokens`、`completionTokens`、`latencyMs`、`status`、`errorCode`），保留 90 天清理策略；配置变更与任务创建同步写入核心变更审计（不记录敏感 API Key 与正文）。

---

## 3. 编辑器行内 AI 写作、改写与优化（阶段 A）

### 3.1 触发触点与动作矩阵

封装在 `@docfabric/kdoc-editor`，在 **Document 编辑器** 与 **FAQ 答案编辑器**（对应开关开启且非只读/非归档态）统一启用：

| 入口 | 适用动作 | 输入上下文 | 写入方式 |
| --- | --- | --- | --- |
| **选区 Bubble Menu** | 改写、润色、扩写、精简、语气调整（正式/通俗/技术文档风）、语法纠错、选区翻译 | 当前文档/FAQ 标题、选区及邻近前后段落（低延迟低成本） | Diff 预览后点击「替换」或「下方插入」 |
| **空行 `/ai` 与块手柄菜单** | 按自由指令起草、续写下文、结构化排版（转为 `steps`、`callout`、`table`、`tabs`、`details`） | 标题、当前章节大纲、前文若干块；**可选勾选「参考项目知识库」**（仅在阶段 B 就绪后激活可用，阶段 A 显示置灰说明“需启用项目知识库检索后可用”） | 流式预览后点击「插入」或「替换当前块」 |

### 3.2 流式预览、Diff 对比与显式采纳规范

1. **独立浮层流式输出**：触发任一 AI 动作后，在选区/块锚点附近打开可键盘聚焦的流式预览浮层（支持 `Escape` 或点击「中止」立即断流并清理状态）。
2. **Diff 对比**：针对“改写/润色/扩写/精简/调语气/纠错/转结构块”等替换类动作，预览区复用 [KdocDiffView.tsx](../../packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx) 清晰呈现原文与建议稿差异；插入类动作直接渲染结构化预览。
3. **显式采纳动作**：浮层底部提供「替换 / 下方插入」「重新生成」「丢弃」；只有作者明确点击采纳按钮，前端才将后端校验通过的 KDoc 片段通过编辑器命令写入 ProseMirror 文档（可一次性 `Ctrl+Z` 撤销），随后由既有自动保存与乐观锁同步到 `WorkingCopy`。
4. **块 ID 稳定性**：
   - 对单个文本块（如 `paragraph`/`heading`）原地「替换」文本时，保留该块原有的稳定 `blockId`；
   - 插入多个块或转换为复合结构块（如 `steps`、`table`）时，新块生成全新的合法 1..128 字符 KDoc `blockId`，并确保整篇文档无重复 `blockId`。

### 3.3 受控 KDoc 转换安全边界

- 后端输出转换器（`backend/internal/ai/kdoc_conv.go`）负责将 LLM 返回的受控块子集转换为 KDoc V1 JSON，并执行 `kdoc.Validate`：
  - 允许生成的块：`heading`（1..6）、`paragraph`、`bulletList`、`orderedList`、`taskList`、`blockquote`、`codeBlock`、`divider`、`table`、`callout`、`steps`、`tabs`、`details`；
  - 允许的行内格式：`text`（`bold`、`italic`、`underline`、`strike`、`code`、`link` 白名单 `http/https/mailto`）、`hardBreak`；
  - **严禁 AI 凭空捏造引用实体**：不会生成 `image`/`attachment`/`snippetRef`/`documentRef`/`apiRef`/`mention`/`embed` 等伪造 ID 节点；任何不合规结构一律安全降级为普通段落或纯文本，确保 100% 通过 KDoc V1 校验。

---

## 4. 选区翻译与整篇 `DocumentVariant` 结构化翻译（阶段 A）

### 4.1 选区即时翻译

- 作者在编辑器选区 Bubble Menu 选择「翻译为…」（目标语言列表含常见语言及当前 Project 常用语言），通过 SSE 流式预览译文并支持「替换」或「下方插入」（默认保留专业代码块与行内代码不变）。

### 4.2 整篇 `DocumentVariant` 结构化异步翻译

1. **触发入口**：
   - **入口 1（新建变体）**：在空间左树右编或文档属性面板执行「新增语言变体」时，支持勾选「从源语言变体 AI 翻译初始化」（指定源 `locale` 与目标 `locale`，可选源内容版本：`当前草稿 WorkingCopy` 或 `最新已批准 Revision`）。
   - **入口 2（已有变体）**：在目标语言变体编辑页顶栏/更多菜单触发「从源语言 AI 翻译」。
2. **KDoc 树保真提取与回填规则**：

| KDoc 节点 / 属性 | 处理策略 |
| --- | --- |
| `heading`、`paragraph`、`listItem`、`taskItem`、`blockquote`、`tableCell`/`tableHeader` 内文本 | 提取可译文本（保留 `bold`/`italic`/`code` 等行内 mark 结构语义），调用 Chat LLM 分批翻译后回填 |
| `tab.attrs.label`、`details.attrs.summary`、`callout` 内文、`steps` 内文 | 翻译展示标签/摘要文本，保持 `kind` 枚举（`info`/`tip`/`warning`/`danger`）不变 |
| `image.attrs.altText` | 若显式设置了非空覆写 `altText` 则翻译该文案；若省略（使用素材默认值）或空字符串覆写（`""`）则保持原状 |
| `codeBlock` | **严格跳过，逐字符保留代码内容与 `language` 属性** |
| `image.assetId`、图片宽高/对齐、`attachment`、`snippetRef`、`documentRef`、`apiRef`、`embed`、`mention` | **严格保护，原样透传 ID 与引用关系**；同时透传所有 `blockId`、颜色（`textStyle`/`highlight`/`backgroundColor`）、边框与表格 `colspan`/`rowspan`/`colwidth` |
| `documentLink` mark、`link` mark `href` | 保留原 `occurrenceId`/`documentId`/`blockId` 与 `href`，仅翻译链接承载的显示文本 |

3. **异步任务状态与防覆盖机制（`ai_jobs`）**：
   - 提交后创建 `ai_jobs`（`job_type = 'translate_variant'`），状态流转：`queued` → `running`（记录 `progress_current` / `progress_total` 分批块进度）→ `succeeded` / `failed` / `cancelled`。
   - **目标变体不存在**：Worker 翻译并校验通过完整 KDoc V1 后，在事务内创建目标 `DocumentVariant` 与 `draft` 状态 `WorkingCopy`（标题一并翻译，同步处理 `slug` 规范化/去重），不自动提审。
   - **目标变体已存在**：Worker 不直接覆写目标 `WorkingCopy`，而是将校验通过的完整 `{ title, body, sourceLocale, sourceBaseVersion }` 暂存于 `ai_jobs.result_payload`；编辑器右上角与变体banner 提示「AI 翻译已完成，待预览应用」，作者打开对比抽屉查看块级变更并点击「应用到草稿」（携带当前编辑器已知 `If-Match` 版本号调用 apply 接口；若期间他人已保存更新草稿，返回 `412` 并沿用既有冲突处理流程，绝不静默丢弃草稿）。

---

## 5. 双端语义检索与 RAG 知识问答体系（阶段 B）

### 5.1 KDoc 语义分块与物理隔离双 Chunk 索引

1. **分块策略**：
   - **Document**：沿 KDoc 树遍历，按 `heading`（H1–H6）切分逻辑章节并记录面包屑 `headingPath`；单个章节超出字符阈值（如 ~1200 字符）时，在完整顶级块边界切分为多个子 Chunk（相邻块保留约 1 块 overlap）；`codeBlock`、`table`、`callout`、`steps` 作为不可再拆原子单元；每个 Chunk 固定 `startBlockId` 与 `blockIds[]`。
   - **FAQ**：每条 FAQ（Question + Answer 纯文本）独立作为一个 Chunk，保留分类 ID 与关联状态。
   - **API Definition**：沿用 [ADR-030](../adr/ADR-030-search-projection-isolation.md) / [ADR-038](../adr/ADR-038-api-publication-payload.md) 边界，管理侧与读者侧分别取各自允许的名称/标题/描述摘要投影，不向索引写入未授权契约内部字段。
2. **双索引物理隔离（Meilisearch v1.55）**：
   - `docfabric_admin_chunks_v1`（逻辑键 `admc:<projectId>:<kind>:<entityId>:<locale>:<chunkIdx>`）：真源为管理端 `WorkingCopy` / FAQ 草稿 / API 定义，覆盖全部编校态，**neverReads 发布表**。
   - `docfabric_reader_chunks_v1`（逻辑键 `rdrc:<siteId>:<publicationId>:<kind>:<entityId>:<locale>:<chunkIdx>`）：真源仅限已激活 `Active Publication` 冻结 manifest 与不可变 payloads，**neverReads 编校表**；激活/回滚整族原子切换，停用清除。
   - **多维度 embedder 兼容**：索引声明多组 `userProvided` embedder（`vec_d384`、`vec_d512`、`vec_d768`、`vec_d1024`、`vec_d1536`、`vec_d3072` 等常见维度，按组织当前 `embedding.dimensions` 路由）；若组织修改 Embedding 模型，管理端提示“需重建向量索引”，旧模型向量不与新模型混算。
   - **成本去重**：`ai_chunk_embedding_cache` 按 `(organization_id, embedding_model_key, sha256(chunkText))` 缓存，高频编辑文档时仅对文本变更块请求 Embedding API。

### 5.2 混合语义检索与降级

- 当组织配置了 Embedding 模型且项目/站点对应开关开启时，既有管理端全局搜索与读者端 `searchSite` / `Cmd+K` 自动使用「BM25 + 向量语义」Hybrid 排序（保留既有一切过滤条件与分页契约）。
- 若 Embedding 未配置、模型切换中尚未就绪或上游调用超时/报错，服务端**无感回退为既有 Meilisearch BM25 关键词检索**，并在响应扩展元信息中标记 `searchMode: "keyword_fallback"`，保证核心检索零中断。

### 5.3 双端 RAG 知识问答与引用溯源

1. **交互入口（读者端 & 管理端同构）**：
   - 读者端（仅受管 / SSR 运行时且开启 `reader_qa_enabled` 时渲染入口；`external_static` 离线导出站或未开开关时完全隐藏 AI 触发器）：
     - 顶栏与 `Cmd/Ctrl+K` 弹层内置「向 AI 提问」触发器（支持携带当前输入框关键词一键提问）；
     - 展开**可收起右侧问答抽屉**（桌面端推挤或覆盖不遮挡导航控制，移动端 `390px` 全宽抽屉），跨同站页面导航保持浏览器 `sessionStorage` 中的最近 N 轮（默认 5 轮）会话。
   - 管理端：Project 顶栏提供同构「知识助手」按钮与可收起右侧问答抽屉（仅在组织总开关 + 项目 `knowledge_assistant_enabled` 开启时可见）。
2. **后端 RAG 流程与 SSE 协议**：
   - 接口：管理端 `POST /api/v1/projects/{projectId}/ai/ask`；读者端经同源网关 `POST /{mountPrefix}/_gateway/ai/ask`（代理转发至 Core `POST /api/v1/public/sites/{siteId}/ai/ask`）。
   - 执行链：鉴权与开关校验 →（公开站）限流校验 → 服务端截断最近 N 轮对话 → 结合对话上下文改写检索 Query → 在**严格权限/Active Publication 隔离过滤**下执行混合召回 Top-K Chunk → 若最高相关度/命中为空则返回诚实拒答（不硬编答案）→ 流式输出 SSE（`event: delta`、`event: citations`、`event: done`、`event: error`）。
   - **引用溯源卡片**：每条回答底部展示去重引用卡片（标题、类型标签、章节路径、摘要预览），点击跳转对应页面并定位到 `#<startBlockId>` 触发既有锚点高亮（复用 `P3-T037` / `P8-T008` 滚动与高亮机制）；读者端每条回答附带轻量「有帮助 / 无帮助」反馈按钮（复用零 PII 指标口径）。

---

## 6. 状态、响应式与无障碍验收准则

- **状态完备性**：行内预览浮层、变体翻译任务抽屉、双端 RAG 问答抽屉必须完整覆盖 `loading/streaming`（含取消/中止）、`empty`（未配置 AI 引导 / 无引用诚实拒答）、`error`（429 限流提示 / 503 上游不可用降级提醒）、`401/403`（受限站跳转同源登录与无权限零泄露）、`409`（归档禁用）与 `412`（草稿冲突保留输入）状态。
- **响应式与多模板适配**：读者端问答抽屉与 `Cmd+K` 入口须在 5 套模板（`help-center`、`developer-portal`、`internal-knowledge`、`partner-portal`、`blank`）× 浅/深双模式 × `1440×900` / `390×844` 下保持 0 横向溢出与 WCAG AA 对比度合规。
- **键盘与无障碍**：`@axe-core/playwright` 扫描零 `critical` / `serious` 违规；所有浮层、抽屉、Bubble 菜单均支持 `Tab` 导航、`Escape` 关闭并将焦点稳定恢复至原触发控件；SSE 流式完成与复制操作具备 `aria-live` 播报。

---

## 7. 二期扩展预留（仅契约留口，一期不实现业务）

> **2026-12-02 二期立项更新**：已正式立项 `P9-E05`（`P9-T011`～`P9-T016`，见 [ADR-063](../adr/ADR-063-ai-phase2-cross-entity-generation.md)、[ai-phase2-cross-entity-spec.md](ai-phase2-cross-entity-spec.md) 与 [ai-phase2-cross-entity-plan.md](../plans/ai-phase2-cross-entity-plan.md)），落地其中两项纯文本 Chat 跨实体能力（「文档 → FAQ 草稿」`generate_faq_drafts` 与「OpenAPI → 入门指南」`generate_api_guide`）；`generate_asset_alt_text` 与 `vision` 前端入口经用户拍板继续延后。

1. **`ai_jobs.job_type` 可扩展**：一期落库 `translate_variant`，约束预留二期值 `generate_faq_drafts`、`generate_api_guide`、`generate_asset_alt_text`；
2. **`organization_ai_settings.vision` 槽位**：一期保留加密配置存储能力，供二期上传素材自动生成默认 `AltText` 复用；
3. **草稿产出口径**：二期「文档 → FAQ 草稿」「OpenAPI → 入门指南」统一沿用 `ai_jobs.result_payload` + 作者预览确认生成 `draft WorkingCopy` 模式。
