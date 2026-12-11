2026-12-11：P3-T050 落地双端 MCP 契约与前向迁移底座（OpenAPI **0.97.0 / 272 操作**；cases **901**、protocol **2015 / 54 序列**；共享固件 `api/fixtures/mcp-protocol.json`；前向迁移 3→**4 份 / 142 表**，42 `z_core_change` 触发器保持不变；Publication Schema V1/V2/V3 与事件契约不变）。OpenAPI 保持 272 REST 操作不变，新增封闭枚举 `ApiTokenAccessScope`（`read_only` / `read_write`），扩展 `OrganizationApiToken`（必填 `accessScope`）、`CreateOrganizationApiToken`（可选 `accessScope` 默认 `read_write`）及 `SiteDistributionSettings`、`ReplaceSiteDistributionSettings`、`RuntimeSiteDistribution`（必填 `mcpEnabled`）；前向迁移 `0004_mcp_and_token_scopes.sql` 增量扩展 `site_distribution_settings.mcp_enabled` 与 `identity_credentials.access_scope`，保持 `0001`～`0003` 逐字节不变；Core 同步 `mcpEnabled`、`/_mcp` 重定向保留前缀与全局 `read_only` Bearer Token REST 写阻断 `403 FORBIDDEN`。见 [ADR-069](../docs/adr/ADR-069-dual-mcp-server.md)、[功能规格](../docs/design/mcp-server-spec.md) 与 [协议](PROTOCOL.md#双端-mcp-契约只读令牌范围与站点-mcp-开关0970)。

2026-12-10：P3-T044 落地站点 SEO、实时 301 重定向与 AI-Ready 分发契约及数据库前向迁移底座（OpenAPI **0.96.0 / 272 操作**；cases **897**、protocol **2010 / 54 序列**；前向迁移 2→**3 份 / 142 表**，42 `z_core_change` 触发器保持不变；Publication Schema V1/V2/V3 与事件契约不变）。OpenAPI 新增 `Sites` Tag 下 6 个操作（`getSiteDistributionSettings`、`replaceSiteDistributionSettings`、`listSiteRedirects`、`createSiteRedirect`、`updateSiteRedirect`、`deleteSiteRedirect`）、封闭错误码 `SITE_REDIRECT_CONFLICT`（409）、`SITE_REDIRECT_CYCLE`（422）、`SITE_REDIRECT_LIMIT_EXCEEDED`（422），并向后兼容扩展 `RuntimeEntrypointResolution`（可选 `distribution` 与 `redirect`）；前向迁移 `0003_site_seo_and_redirects.sql` 新建 `site_distribution_settings` 与 `site_redirects` 表，保持 `0001_core.sql` 与 `0002_drawings.sql` 逐字节不变。Core 运行时归 `P3-T045`，此前 6 个路由存根诚实返回 `501`。见 [ADR-068](../docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md) 与 [协议](PROTOCOL.md#站点-seo实时-301-重定向与-ai-ready-分发契约0960)。

2026-12-04：P2-T122 落地画板内容块契约与数据库前向迁移底座（OpenAPI **0.95.0 / 266 操作**；cases **874**、protocol **1961 / 52 序列**；前向迁移 1→**2 份 / 140 表**，42 `z_core_change` 触发器保持不变；事件契约不变 40 来源 / 69 写操作）。KDoc V1 新增封闭块 `drawingBlock`，Publication V3 与 FAQ Payload V3 新增向后兼容可选 `drawings[]`；OpenAPI 新增 `Drawings` Tag 下 5 个操作（`createProjectDrawing`、`createDrawingRevision`、`getDrawingRevision`、`getDrawingRevisionSvg`、`getDrawingRevisionSchema`）与 `DRAWING_SCHEMA_INVALID`（422）、`DRAWING_SVG_UNSAFE`（422）、`DRAWING_PAYLOAD_TOO_LARGE`（413）错误码；前向迁移 `0002_drawings.sql` 建表 `drawings`、`drawing_revisions`、`drawing_content_references` 与 `core_drawing_references(jsonb)`，保持 `0001_core.sql` 逐字节不变。Core 运行时与 Publication 打包归 `P2-T123`，此前 5 个路由存根诚实返回 `501`。见 [ADR-064](../docs/adr/ADR-064-drawing-board-block.md) 与 [协议](PROTOCOL.md#画板内容块契约0950)。

2026-12-02：新增知识库（Space/子树）EPUB 电子书导出契约与前向迁移 `0069`（OpenAPI **0.94.0 / 261 操作**；cases **850**、protocol **1922 / 51 序列**；前向迁移 68→**69 份 / 137 表**，42 `z_core_change` 触发器保持不变；事件契约不变 40 来源 / 69 写操作）。`SpaceExportFormat` 新增 `epub`，`TransferJobType` 新增 `export_space_epub`（`pdfOptions` 必须为 `null`），`document_transfer_jobs` 约束扩展允许 `direction='export'` 搭配 `export_space_epub`；纯 Go EPUB 3.3 引擎直接生成含层级目录、交叉引用内链、MathML 公式与嵌入图片的 `.epub`（`application/epub+zip`）。见 [协议](PROTOCOL.md#知识库-epub-导出契约0940)。

2026-12-02：P9-T011 落地 AI 二期跨实体知识生成契约（OpenAPI **0.93.0 / 261 操作**；cases **848**、protocol **1921 / 51 序列**；零迁移变更，保持 **68 份 / 137 表**、42 `z_core_change` 触发器与 40 来源 / 69 写操作事件契约不变）。新增 4 个向后兼容操作：`generateProjectFaqDrafts`（`POST /projects/{projectId}/ai/generate-faq-drafts`，1..5 篇文档 → `202 AiJob`）、`commitAiFaqDraftsJob`（`POST /ai/jobs/{jobId}/commit-faq-drafts`，批量新建 FAQ 草稿 `201`）、`generateApiDefinitionGuide`（`POST /api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide`，精确修订 → `202 AiJob`）与 `commitAiApiGuideJob`（`POST /ai/jobs/{jobId}/commit-api-guide`，新建 Space 文档草稿 `201`）；定义封闭 `GenerateFaqDraftsRequest`、`CommitAiFaqDraftsRequest`、`CommitAiFaqDraftsResult`、`GenerateApiGuideRequest`、`CommitAiApiGuideRequest`、`CommitAiApiGuideResult` 等 Schema，新增掩码 `422 AI_SOURCE_SCOPE_INVALID` 与重复提交 `409 AI_JOB_ALREADY_APPLIED`。完全复用 `0062_ai_foundation.sql` 的 `ai_jobs`/`ai_usage_events`，仅产草稿、不自动提审/批准/发布、零批注读取；Core 运行时归 `P9-T012`/`P9-T013`，此前路由存根诚实返回 `501`。见 [ADR-063](../docs/adr/ADR-063-ai-phase2-cross-entity-generation.md) 与 [协议](PROTOCOL.md#p9-t011--ai-二期跨实体知识生成契约0930)。

2026-12-01：P2-T115 落地文档划词批注与异步评论契约及数据库前向迁移底座（OpenAPI **0.92.0 / 257 操作**；cases **831**、protocol **1893 / 51 序列**；前向迁移 67→**68 份 / 137 表**，42 `z_core_change` 触发器保持不变；事件契约不变 40 来源 / 69 写操作）。新增 `Annotations` Tag 及 12 个向后兼容端点（`listDocumentAnnotationThreads`、`createDocumentAnnotationThread`、`getDocumentAnnotationThread`、`deleteDocumentAnnotationThread`、`createDocumentAnnotationComment`、`updateDocumentAnnotationComment`、`deleteDocumentAnnotationComment`、`resolveDocumentAnnotationThread`、`reopenDocumentAnnotationThread`、`listDocumentAnnotationMentionCandidates`、`listProjectAnnotationInbox`、`markProjectAnnotationInboxRead`），定义封闭双因子锚点联合体 `DocumentAnnotationAnchor`（`text_range` / `block`）与 `ANNOTATION_ROOT_COMMENT_UNDELETABLE`（409）/ `ANNOTATION_MENTION_FORBIDDEN`（422）错误码，并在数据库新增 `document_annotation_threads`、`document_annotation_comments`、`document_annotation_mentions`（KDoc V1 与导出/站点/搜索零侵入，不写 `outbox_events`）。Core 完整运行时归 `P2-T116`，此前路由存根诚实返回 `501`。见 [ADR-062](../docs/adr/ADR-062-document-inline-annotations-and-comments.md) 与 [协议](PROTOCOL.md#p2-t115--文档划词批注与异步评论契约0920)。

2026-11-30：新增 Mermaid 导出图形缓存契约与前向迁移 `0067`（OpenAPI **0.91.0 / 245 操作**；cases **800**、protocol **1824 / 50 序列**；迁移 **67 份 / 134 表**；事件契约不变 40 来源 / 69 写操作）。新增 `findMissingMermaidRenders`（`POST /projects/{projectId}/mermaid-cache/missing`）与 `putMermaidRenderCache`（`PUT /projects/{projectId}/mermaid-cache`），并在数据库新增 `mermaid_render_cache`（PK `(project_id, code_sha256)`）持久化浏览器渲染的浅色主题 PNG（`image/png`、`1..8 MiB`）供 PDF（Typst）和 Word（`.docx`）导出直接嵌入图形；Markdown 导出保持 ` ```mermaid ` 源码。见 [协议](PROTOCOL.md#mermaid-渲染缓存契约0910)。

2026-11-30：新增传输任务记录删除契约（OpenAPI **0.90.0 / 243 操作**；cases **793**、protocol **1810 / 50 序列**；迁移仍 **66 份 / 133 表**；事件契约不变 40 来源 / 69 写操作）。新增 `deleteTransferJob`（`DELETE /transfer-jobs/{jobId}`）：删除一条终态（`succeeded`/`failed`/`cancelled`/`expired`）任务记录并提前回收其存储制品/导入暂存包，`204` 无响应体；仅发起人或在职 Project 管理员可删，其余成员掩码 `404`；非终态返回 `409 TRANSFER_JOB_NOT_DELETABLE`（新增 `TransferJobNotDeletableProblem` 并入 `TransferJobConflictProblem` oneOf）；归档 Project/Space 不阻断删除，outbox 派发历史不改写。不新增迁移与事件类型。见 [协议](PROTOCOL.md#导出记录删除契约0900)。

2026-11-29：P2-T109 落地阶段 2 文档导入契约（OpenAPI **0.89.0 / 242 操作**；cases **790**、protocol **1802 / 50 序列**；迁移仍 **66 份 / 133 表**；事件契约不变 40 来源 / 69 写操作）。新增 4 个导入操作：`previewSpaceImport`（`POST /spaces/{spaceId}/import/preview`，multipart `.md`/`.docx`/`.zip` 预检；单篇返回标题建议/KDoc V1 正文/图片清单/`warnings[]`，归档返回待建 `tree[]`（含目录折叠标记/深度/字节数）/文档数/图片数/同包相对链接统计/`blockingErrors[]`/1 小时有效的 `previewJobId` 与 `expiresAt`）、`commitSpaceImport`（`POST /spaces/{spaceId}/import/commit`，`source=single_file` 同步 `201 ImportedDocument`、`source=archive_preview` 异步 `202 TransferJob` 复用 `document_transfer_jobs` 与既有 transfer-jobs 查询）、`previewDocumentImport`（`POST /documents/{documentId}/import/preview?locale=`，覆盖预检返回 KDoc 正文/图片/告警/`sourceSha256`/当前草稿 `workingCopyVersion` 与同值 `ETag`）与 `applyDocumentImport`（`POST /documents/{documentId}/import/apply?locale=`，强 `If-Match` 覆盖草稿，缺失 `428`、过期 `412 DOCUMENT_CONFLICT`、归档 `409`、无权 `403`，`revisionCreated` 恒为 false）。新增封闭导入错误码 `IMPORT_UNSUPPORTED_FORMAT`（422）/`IMPORT_ARCHIVE_UNSAFE`（422）/`IMPORT_TREE_DEPTH_EXCEEDED`（422）/`IMPORT_PREVIEW_EXPIRED`（410）/`IMPORT_PAYLOAD_TOO_LARGE`（413，首个 `413` 状态码）与 19 项 `ImportWarningCode` 降级分类，新增 `SpaceImportPreviewRequest`、`SingleDocumentImportPreview`、`ArchiveImportPreview`、`ImportTreeNode`、`ImportImageRef`、`ImportLinkStats`、`SpaceImportCommitRequest`、`ImportedDocument`、`DocumentImportPreview`、`DocumentImportApplyRequest`/`Result`、`ImportJobResult` 与 5 个 Problem Schema；`TransferJob` 增量可选 `importResult`（导出任务省略），不新增数据库迁移（`0066` 已预留 `direction='import'` / `import_markdown_zip` / `pending_confirm` / `preview_payload`）。运行时解析引擎归 `P2-T110`、落盘/Worker 归 `P2-T111`、UI 归 `P2-T112`；在此之前通过策略预检的导入请求如实返回 `501`。见 [ADR-061](../docs/adr/ADR-061-document-import-export-and-typst-publishing.md) 与 [协议](PROTOCOL.md#p2-t109--文档导入契约0890)。

2026-11-29：P2-T103 落地管理端文档导出契约与传输任务底座（OpenAPI **0.88.0 / 238 操作**；cases **764**、protocol **1754 / 50 序列**；forward 迁移 65→**66 份 / 133 表**；事件契约不变 40 来源 / 69 写操作）。新增 `exportDocument`（`POST /documents/{documentId}/export`，单篇同步导出 Markdown / Word，二进制流 + `Content-Disposition` + 必选 `X-DocFabric-Export-Warnings`）、`createDocumentExportJob`（单篇 Typst PDF 异步 `202`）、`createSpaceExportJob`（整库/子树 PDF / Word ZIP / Markdown ZIP 异步 `202`）、`listProjectTransferJobs` / `getTransferJob` / `cancelTransferJob` / `getTransferJobArtifact`（鉴权下载，过期 `410`），新增 `DocumentExportRequest`、`DocumentPdfExportRequest`、`SpaceExportRequest`、`PdfOptions`、`TransferJob*`、`ExportWarning*` 与 `EXPORT_EMPTY_SCOPE` / `EXPORT_RENDERER_UNAVAILABLE` / `TRANSFER_ARTIFACT_EXPIRED` / `TRANSFER_ARTIFACT_UNAVAILABLE` / `TRANSFER_JOB_NOT_CANCELLABLE` 错误码；交付前向迁移 `0066_document_transfer_jobs.sql`（`direction`/`job_type`/`status` 闭合枚举与配对、制品元数据全有或全无、Worker 领取/项目任务/过期清理三索引，历史 `0001`～`0065` 逐字节不变，阶段 2 导入复用同表）。导出为读操作，不产生 Revision/Publication/任务行；运行时导出流水线归 `P2-T104`～`P2-T106`，此前处理器如实返回 `501`。见 [ADR-061](../docs/adr/ADR-061-document-import-export-and-typst-publishing.md) 与 [协议](PROTOCOL.md#p2-t103--文档导出与传输任务契约0880)。

2026-11-25：P9-T003 新增 AI 写作 SSE 引擎并声明异步变体翻译契约（OpenAPI **0.83.0 / 201 操作**；forward 迁移保持 **62 份 / 130 表**；事件契约不变 40 来源 / 69 写操作）。新增 `POST /projects/{projectId}/ai/authoring/stream`（`streamProjectAiAuthoring`，遵循 `delta`/`citations`/`done`/`error` SSE 帧与受控 KDoc V1 `kdocPreview` 校验，支持阶段 A `AuthoringContextProvider` 安全降级与客户端断开上游取消）、`POST /documents/{documentId}/ai/translate-variant`（`translateDocumentVariant`，`202 AiJob` + 必填 `Idempotency-Key`）与 `POST /ai/jobs/{jobId}/apply`（`applyAiJob`，强 `If-Match` 应用至草稿；完整 Worker 翻译与 `apply` 执行留 `P9-T004`），新增 `AiAuthoringAction`、`AiAuthoringStreamRequest`、`TranslateDocumentVariantRequest`、`AiVariantTranslationPreview`、`ApplyAiJobRequest`、`429 AI_RATE_LIMITED`、`503 AI_UNAVAILABLE` 与 `409 AI_JOB_NOT_APPLICABLE`。见 [ADR-059](../docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) 与 [协议](PROTOCOL.md#p9-t003--ai-写作-sse-引擎与翻译预检契约0830)。

2026-11-25：P9-T001 收口 Phase 9 AI 底座契约与前向迁移（OpenAPI **0.82.0 / 198 操作**；cases **646**、protocol **1402 / 48 序列**；forward 迁移 61→**62 份 / 130 表**；事件契约不变 40 来源 / 69 写操作）。新增组织/项目/站点 AI 配置读写（强 ETag `If-Match`、只写 `apiKey` + 只读 `hasApiKey`、预留 `vision` 槽位）、`testOrganizationAiConnection` 探活、通用异步 `ai_jobs` 查询/取消、组织与项目零正文 `AiUsageSummary` 查询，并在 `PROTOCOL.md` 固定后续流式端点的通用 SSE 事件帧（`delta`/`citations`/`done`/`error`）与 `429` 限流头规范；交付前向迁移 `0062_ai_foundation.sql`（5 张表 + `organization_ai_settings` JSON 闭合触发器 + 索引，历史 `0001`～`0061` 逐字节不变）；运行时实现与管理端设置 UI 留 `P9-T002`。见 [ADR-059](../docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) 与 [协议](PROTOCOL.md#p9-t001--ai-底座契约与-sse--429-协议约定0820)。

2026-11-24：P3-T038 站点模板与外观契约收口（OpenAPI **0.81.0 / 186 操作**；cases **613**、protocol **1329 / 47 序列**；forward 迁移 60→**61 份 / 125 表**；事件契约不变 40 来源 / 69 写操作）。新增封闭受控外观 Schema（`SiteColorMode`、`SiteHomeMode`、`SiteContentWidth`、`SiteAppearance`、`SiteAppearanceAnnouncement`、`SiteAppearanceHero`、`SiteAppearanceLink`、`SiteAppearanceFooter`、`SiteAppearanceFooterColumn`），扩展 `ThemePreset`（`lightTokens`/`darkTokens`/`recommendedHomeMode`/`recommendedWidth`/`description`，保留 `tokens`）、`SiteTheme`、`ReplaceSiteTheme`（支持可选 `presetKey`/`overrides`/`appearance` 并兼容仅 `{ overrides }`）、`SiteThemeResolution` 与 `SiteThemeResolutionV2`；Publication V3 `$defs.theme` 可选扩展 `presetKey`/`darkTokens`/`appearance`（不升 V4，V1/V2/FAQ 逐字节不变）；交付前向迁移 `0061_site_appearance.sql`（新增 `site_theme.appearance` 与 `core_site_appearance_shape()` 闭合触发器，保留 `core_site_theme_shape()`）；Core/Renderer/Admin 完整实现分别留 `P3-T039`～`P3-T042`。见 [ADR-058](../docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md) 与 [协议](PROTOCOL.md#p3-t038--站点模板与受控外观契约0810)。

2026-11-23：P2-T080 彻底退役产品版本并收口契约（OpenAPI **0.80.0 / 186 操作**；cases **597**、protocol **1323 / 47 序列**；forward 迁移 59→**60 份 / 125 表**；事件契约 40 来源 / 69 写操作）。删除 `listProjectVersions`/`createProjectVersion`/`getProjectVersion`/`updateProjectVersion`（`/projects/{projectId}/versions`、`/versions/{versionId}`）、`ProjectVersion*`/`VersionKey*`/`VersionStatus`/`ProductVersionIds`/`VERSION_KEY_EXISTS`，全量移除 `defaultProductVersionId`/`applicableProductVersionIds`/`applicableProductVersionKeys`/`productVersionId`/`excludedVersionMismatch`/`version_excluded`/`version_mismatch`，新增 Publication Manifest V3 与 FAQ Payload V3（历史 V1/V2 只读兼容），并交付迁移 `0060_retire_product_versions.sql`（业务运行时清理留 P2-T081～T084）。见 [ADR-057](../docs/adr/ADR-057-retire-product-versions-and-publication-v3.md) 与 [协议](PROTOCOL.md#p2-t080--产品版本退役契约收口0800)。

2026-11-22：P2-T074 收口空间统一树、复制与多语言契约并彻底退役多对多 Collection（OpenAPI **0.79.0 / 190 操作**；cases **608**、protocol **1351 / 49 序列**；forward 迁移 58→**59 份 / 128 表**；事件契约 41 来源 / 71 写操作）。删除 `listCollections`/`createCollection`/`getCollection`/`updateCollection`/`updateDocument`、`Document.membership`、`collectionId` 与 `SiteSource/SiteNavigationNode(kind='collection')`；新增 `GET /spaces/{spaceId}/tree`、`POST /spaces/{spaceId}/folders`、`PATCH/DELETE /spaces/{spaceId}/nodes/{nodeId}`、`POST /documents/{documentId}/duplicate`、`POST /documents/{documentId}/variants` 与 `subtree` 站点模型，新增 `FOLDER_NOT_EMPTY`/`NODE_IN_USE`/`VARIANT_ALREADY_EXISTS` 问题码，并完成迁移 `0059_space_unified_tree.sql` 与 Go/TS 生成物同步（业务运行时留 P2-T075～T077）。见 [ADR-056](../docs/adr/ADR-056-space-unified-tree-and-authoring.md) 与 [协议](PROTOCOL.md#p2-t074--空间统一树复制与多语言契约及-collection-退役0790)。

2026-11-09：P7-T008/P7-T009 新增本地账号、控制台会话与组织范围 API 令牌（OpenAPI **0.47.0 / 150 操作**；cases **449**、protocol **1069**；forward 迁移 36→**37 份 / 99→101 表**；事件契约不变 40 来源 / 54 写操作）。`POST /auth/login` 支持邮箱+密码（Argon2id）和多组织一次性选择；`GET /auth/session` 增量返回 email/organizationName/role/authMethod/mustChangePassword；密码会话切换组织轮换 cookie，OIDC 会话要求重新 SSO；临时密码会话只允许 session/logout/organizations/switch/password。`POST/PUT/GET /organizations/{organizationId}/members` 增量支持本地账号创建、资料/状态与密码重置（单组织边界，防跨组织接管）；`GET/POST/DELETE /organizations/{organizationId}/api-tokens` 提供组织范围 Bearer 令牌，原始值只返回一次。全局 security 现在如实声明 bearer+cookie 两种认证；公开读者仍保留匿名。见 [ADR-043](../docs/adr/ADR-043-local-accounts-console-sessions.md) 与 [协议](PROTOCOL.md#local-accounts-console-sessions-and-organization-api-tokens-p7-t008p7-t009-openapi-0470)。本项 Done / self_review_passed（自审，非独立审查），未推送、合并或部署。

2026-11-08：P7-T003 新增 Organization OIDC/SSO 基础身份（OpenAPI **0.42.0 / 136 操作**；cases **403**、protocol **975**；迁移 35→**36 份 / 95→99 表**；事件契约不变 40 来源 / 54 写操作）。组织管理员配置单一 IdP，client secret 只写且服务端加密存储、任何读接口都不回显；登录使用 Authorization Code + PKCE S256，state/nonce 单次消费，校验 RS256 ID Token 的 iss/aud/exp/nonce，并要求显式账号绑定（无 JIT/SCIM）；浏览器会话 HttpOnly、SameSite=Lax、绝对 TTL 且可登出撤销。未绑定账号、非成员、过期/撤销与开放重定向拒绝的语义见 [ADR-040](../docs/adr/ADR-040-oidc-sso-identity.md)；授权仍完全沿用 P7-T001 的 Organization/Project/Team 角色与继承模型。本项 Done / self_review_passed（自审，非独立审查），未推送、合并或部署。历史交付说明仍描述各自版本。

2026-11-07：P6-T001 新增 Project 级 API Definition 身份与只读 Definition Revision（OpenAPI **0.36.0 / 116 操作 / 75 路径**；cases **362**、protocol **870**；事件 38→**39 来源 / 52 写操作**；forward 迁移 **32 份 / 90 表**）。API 版本是 Revision 的不可变属性而非独立注册表，适用 ProductVersion 显式映射且不读取 Project 默认；Definition 归档单向终态，Revision 历史不可变、跳号拒绝、详情保留原始文档/字节/哈希/统计/验证，列表仅摘要；导入/验证计算、UI 与 Publication 固定分别留 P6-T002/T003/T005；见 [ADR-035](../docs/adr/ADR-035-api-definitions-and-immutable-revisions.md) 与 [协议](PROTOCOL.md#api-definition-identity-and-immutable-definition-revisions-p6-t001)。本项 Done / self_review_passed（自审，非独立审查），未推送、合并或部署。历史交付说明仍描述各自版本。

2026-10-29：P3-T010 新增匿名公开 Reader 读取接口（OpenAPI **0.22.0 / 87 操作 / 56 路径**；迁移与事件契约不变：25 迁移 / 69 表、30 事件来源 / 39 写操作；264→268 cases）。两个 `security: []` 只读操作按精确激活 head 提供已验证 Manifest、完整主题与固定资源；见 [ADR-028](../docs/adr/ADR-028-public-reader-serving.md) 与 [协议](PROTOCOL.md#p3-t010-anonymous-public-reader-serving-0220)。2026-10-29：P3-T009 精确发布历史与复用制品回滚（OpenAPI 0.21.0 / 85 操作 / 54 路径），Done / self_review_passed，见 [ADR-027](../docs/adr/ADR-027-publication-history-rollback.md)。均未推送、合并或部署，P3-EXIT 未放行。

# API Contracts

P7-T003 identity configuration: the server requires
`DOCFABRIC_OIDC_SECRET_KEY` (32 bytes as 64 hex or base64url/base64) to encrypt
stored client secrets and PKCE verifiers; `DOCFABRIC_SESSION_TTL` (default 8h),
`DOCFABRIC_SESSION_COOKIE_SECURE` (default true) and
`DOCFABRIC_OIDC_HTTP_TIMEOUT` (default 10s) are optional. Ten operations cover
`/organizations/{organizationId}/identity-provider` (single conditional PUT:
`If-None-Match: *` creates, `If-Match` updates), account bindings under
`/accounts/{userId}`, and `/auth/oidc/{organizationId}/authorize`,
`/auth/oidc/callback`, `/auth/session`, `/auth/logout`. Management operations
accept bearer or the session cookie; authentication/session operations are
anonymous at the contract level and carry no bearer override.

P3-T008 current delivery: **OpenAPI 0.20.0 / 52 paths / 82 operations**, **254 cases / 641 exchanges / 41 sequences**. Four additive operations provide exact successful-candidate comparison/confirmed activation, immutable queue-time auto intent and versioned full active theme. Historical paths/schemas/fixture prefixes remain unchanged; the predecessor actually has 49 paths (the handoff reported 47). See [ADR-026](../docs/adr/ADR-026-publication-activation.md), [protocol](PROTOCOL.md) and [evidence](../docs/issues/evidence/P3-T008.md). Historical notes below describe their own versions.

P3-T002 current HTTP delivery: **OpenAPI 0.13.0, 34 paths / 59 operations**; **185 cases / 479 exchanges / 39 sequences**. Three Site source operations add draft Space/Collection content sources with identity-deduplicated, archived-Space-excluded, exact-approval Locale resolution previews. Seven Site operations implement unified identity, one-time template initialization, independent draft settings, owner governance and at most three atomic Project overview pins. All predecessor fixture entries/sequences are structurally preserved. Publication construction/activation is outside this change. See [ADR-020](../docs/adr/ADR-020-site-draft-governance.md) and [Site protocol](PROTOCOL.md#p3-t001-site-drafts-and-overview-pins). Historical delivery notes below describe their original versions.

P1-T011 adds the separate private [Core Events V1](events/README.md) JSON Schema
contract and paired audit. HTTP OpenAPI/codegen/old fixtures remain unchanged at
0.11.0. Event validation is wired into `pnpm validate-contracts` and real live
captures into `pnpm core:integration`; these are not reader/public endpoints.

Current delivery (P1-T008): **0.11.0, 28 paths / 49 operations**. Ten new
Snippet operations provide Project identity/list, independent conditional draft,
immutable exact revisions, reviewer approval, explicit archive and direct consumer
reference locations filtered by full Document permissions. Consumer upgrades use
the existing conditional PUT draft and a new T006 review; no propagation.
See [ADR-018](../docs/adr/ADR-018-snippet-revisions-references.md) and
[protocol](PROTOCOL.md#p1-t008-snippet-exact-revisions-and-consumer-upgrades).
**158 cases / 406 exchanges / 39 sequences** preserve all 135 / 323 / 32
predecessor entries and historical text. Runtime evidence is separate from fixture
validation. The Snippet minimal API creates one Locale; translation creation and
pending Snippet submission/return workflows are deferred with the complete UI.

Current delivery (P1-T007): **0.10.0, 21 paths / 39 operations**, all implemented
with PostgreSQL; the eight Asset operations also write/read immutable version
bytes in S3-compatible object storage (RustFS locally). `createAsset` commits an
identity with version 1, `replaceAsset` appends exactly the next immutable
version under a new object key, `updateAsset` changes library name/default
AltText under If-Match, and `getAssetVersion`/`getAssetVersionContent` read the
exact `(assetId, version)` reference that publication resolution pins. Storage
failure is a declared 503 `STORAGE_UNAVAILABLE` with no metadata. See
[ADR-017](../docs/adr/ADR-017-asset-versions.md) and the current
[protocol](PROTOCOL.md#p1-t007-assets-immutable-versions-and-object-storage).
The fixture inventory is now **135 cases / 323 exchanges / 32 sequences**;
all 111 / 264 / 28 predecessor entries are preserved byte-for-byte.

Current delivery (P1-T006): **0.9.0, 17 paths / 31 operations**, all implemented
with PostgreSQL. GET/POST editorial adds exact submission, approval, return with
reason and explicit Locale archive. Revisions freeze the actor-bound saved wire
token and remain immutable; approval never publishes. See
[ADR-016](../docs/adr/ADR-016-exact-revision-review.md) and the current
[protocol](PROTOCOL.md#p1-t006-exact-revision-and-editorial-actions).
The fixture inventory is now **111 cases / 264 exchanges / 28 sequences**;
all 102 / 249 / 28 predecessor entries are preserved. Historical notes below
describe their original deliveries, including superseded 501 boundaries.

Current delivery (P1-T005): **0.8.0, 16 paths / 29 operations**. GET/PUT draft now
execute full conditional replacement and authorized 412/409 comparison context
against PostgreSQL ([ADR-015](../docs/adr/ADR-015-working-copy-save.md)); only the
two Revision operations remain 501. Document creation and both management lists
are delivered by T004. Optional Owner and Space/Collection filters are
formal additive fields, with per-Variant Audience/applicability in live responses.
See [ADR-014](../docs/adr/ADR-014-document-creation-management.md) and
[evidence](../docs/issues/evidence/P1-T004.md). The older delivery notes below
describe their own historical steps.

[openapi.yaml](openapi.yaml) 是 [P0-T009](../docs/issues/phase-0/P0-T009.md)
交付的正式 OpenAPI 3.1.0 合同，P1-T001 更新为版本 0.3.0。T011 的 [codegen](../tools/codegen/README.md) 覆盖全部 15 操作；P1-T001 已实现四个 Project 操作的真实身份、授权与 PostgreSQL 持久化。其他 11 个操作仍为 501。新增组织 masking 404、创建重放归档 409 和可选 `template: blank`，原有 fixture 语义保留并增加三条协议交换；不可将 fixture probe 当成其余业务通过。

初始 bearer credential 与显式组织/项目成员引导见 [ADR-009](../docs/adr/ADR-009-initial-identity.md) 和 [运行说明](../backend/README.md#p1-t001-初始身份与-project-api)。没有公开登录/注册或 Organization 生命周期 API。组织成员关系和显式 Project membership 是项目访问的两个条件；组织管理员只获创建权，不自动访问已有项目。Project 创建者只加入新创建项目。创建模板省略/blank 都初始化空项目，不持久化 type，其他模板不在当前合同中。

相对 server 为 `/api/v1`。父计划 14 个操作全部覆盖，T009 明确授权额外要求
Document 更新，增加 `PATCH /documents/{documentId}`（只更新 Collection membership）。
P1-T010 增加权限读改，P1-T002 增加 Space 详情/设置与显式归档命令，
P1-T003 增加 Collection 结构操作（列表/创建/详情/改名-移动-排序），
P1-T009 增加产品版本注册表（列表/创建/详情/改名-单向状态推进）。
共 16 条路径、29 个操作：

| 路径（省略 /api/v1）                         | 操作        | 含义                                                                             |
| -------------------------------------------- | ----------- | -------------------------------------------------------------------------------- |
| /projects                                    | GET / POST  | Organization 内可见项目列表 / 创建                                               |
| /projects/{projectId}                        | GET / PATCH | 项目详情 / 设置更新                                                              |
| /projects/{projectId}/archive                | POST        | 显式归档项目（幂等键必填，无正文）                                               |
| /projects/{projectId}/spaces                 | GET / POST  | 可见 Space 列表 / 创建                                                           |
| /projects/{projectId}/versions               | GET / POST  | 产品版本注册表（快照 cursor）/ 创建（幂等键，重名 409）                          |
| /projects/{projectId}/documents              | GET         | Project 聚合文档管理视图                                                         |
| /spaces/{spaceId}                            | GET / PATCH | Space 详情（设置/概览数据）/ 改名（If-Match）                                    |
| /spaces/{spaceId}/archive                    | POST        | 显式归档 Space（幂等键必填，无正文）                                             |
| /spaces/{spaceId}/collections                | GET / POST  | Space 内 Collection 列表（快照 cursor）/ 创建（幂等键）                          |
| /collections/{collectionId}                  | GET / PATCH | Collection 详情（If-Match 基准）/ 改名-移动-排序                                 |
| /versions/{versionId}                        | GET / PATCH | 版本详情（If-Match 基准）/ 改名与单向状态推进                                    |
| /spaces/{spaceId}/documents                  | GET / POST  | 单 Space 文档列表 / 创建 identity 与初始 WorkingCopy                             |
| /documents/{documentId}                      | GET / PATCH | 唯一归属、membership、Locale 概览 / membership 更新                              |
| /documents/{documentId}/draft                | GET / PUT   | 精确 Locale WorkingCopy 读取 / 替换保存                                          |
| /documents/{documentId}/revisions            | POST / GET  | 固定保存版本为不可变 Revision / 列表或精确 revision 筛选                         |
| /projects/{projectId}/permissions            | GET / PUT   | 有效权限解释 / 单直接角色与模式变更                                              |
| /projects/{projectId}/assets                 | GET / POST  | Project 素材库列表（快照 cursor）/ 创建 identity 与版本 1（幂等键，base64 内容） |
| /assets/{assetId}                            | GET / PATCH | Asset identity 与默认 AltText（If-Match 基准）/ 改名与默认 AltText 更新          |
| /assets/{assetId}/versions                   | GET / POST  | 不可变版本历史（快照 cursor）/ 替换＝追加下一版本（幂等键）                      |
| /assets/{assetId}/versions/{version}         | GET         | 精确版本元数据（媒体类型、字节数、sha256、创建时间）                             |
| /assets/{assetId}/versions/{version}/content | GET         | 精确版本字节（base64）与已核验摘要                                               |

Project Hub 的 GET query / POST body 显式携带 organizationId，Project 内不重新
选择组织。Space/Document 的上级归属由路径及服务端解析，不接受客户端伪造多个
Space 或跨项目重挂。Document identity、Locale、适用产品版本、内容 Revision、
API DefinitionRevision 与 Publication 分离。FAQ/API 是 Project 独立来源；本项
不为它们生成端点、Space 文档、批准流程或 payload 协议。

Document 只属于一个 Space；membership 的 collectionIds 为同 Space、同 identity
的 0..N 个组织位置，primaryCollectionId 可为 null，否则须为集合中的唯一一个。
PATCH 原子替换 membership，不改变 Document identity/Space。Collection 不是 ACL
也不构成 Site 导航。JSON Schema 检查结构、重复 ID、单值/null；同 Space、实体存在、
Primary 属于集合与引用归属由服务在事务内验证（P1-T003 起真实执行）；Locale 唯一
由 P1-T004 创建路径落实。

title、Audience、适用版本和 KDoc 正文属于 Locale WorkingCopy；Document 详情列出
各 Locale 编校状态、精确 reviewRevision/approvedRevision。/draft 与 /revisions
必须指定 locale，无隐式回退。编辑侧缺失变体为不可用；发布侧缺失语言默认告警隐藏、
显式回退并标记未翻译的规则仍由 Publication 合同和未来解析器负责。

创建 Document 时省略 applicableProductVersionIds 才以当前 Project 默认产品版本
初始化（默认 null 时 []）；显式 [] 为没有选择，不表示 latest。保存请求必须明确
完整适用版本集合。修改 Project 默认值不改已有 Document/FAQ/Site、来源或历史修订。
真实产品版本存在性、归属与解析留在业务阶段；不在此发明产品版本分支。

WorkingCopy 的 workingCopyVersion 是独立 opaque 并发基准，不能用 approvedRevision
代替。GET/PUT draft 的 ETag 是带引号的 workingCopyVersion；PUT 只用 If-Match
承接原 expectedWorkingCopyVersion，正文移除该字段，保留 nullable expectedApprovedRevision，
成功只保存 WorkingCopy；失败保留本地输入。客户端仅比较同 documentId/locale/
批准基准的上下文，基准改变时不能假造同源比较或自动合并。重新加载前二次丢弃确认、
复制/保留及离线恢复 UI 属于 Phase 2，本项无浏览器行为证据。

POST revisions 只接受精确保存版本与批准比较基准，不接受另一份未保存正文。返回
不可变 documentId/locale/revision，后续提审/批准必须固定此元组，不随 WorkingCopy
移动。创建不等于提审批准，批准只赋予未来解析资格，不触发发布/激活；本项无审核
动作端点或全局 Published 状态。API DefinitionRevision 走自己的验证流程。

所有操作继承 bearerAuth；服务端解析 principal 与 Organization/Project/Space/Document
有效权限，响应 authorization 仅表达服务端上下文，不作为下一请求的授权声明。
四类默认角色 administrator/editor/reviewer/viewer，不增加 Publisher；继承/例外及
动作矩阵由 Phase 1 落地，不能仅用角色名、Audience 或 Collection 推导权限。
Project 创建检查 Organization 权限；Project 设置检查项目管理权限；Space 创建、
Document 创建/编辑/提交检查相应有效权限。列表在标题、内容和计数前过滤权限。
文档批准权限不自动赋予站点构建/激活/回滚权限（项目管理员或站点负责人）。

[统一协议](PROTOCOL.md)规定所有错误为 application/problem+json，401/403/404 的
masking、归档拒绝、412 HTTP 条件失败与 409 DOCUMENT_CONFLICT 领域冲突分流。
授权后才返回同 Document/Locale 最新 WorkingCopy 与精确批准快照；基准变化不能
伪造同源比较。Project/Space 归档冻结新建与内容写入，保留当前线上站点。
metadata PATCH 要求同目标的强 If-Match，未携带为 428；不支持弱标签、通配或标签列表。
六类列表有 cursor/limit 与必填 nextCursor（null 才是结束）；权限过滤的快照遍历
不泄露计数。五类 POST 均要求 Idempotency-Key，同意图成功在 24 小时内精确重放，
变更输入/仍在执行分别拒绝；权限与归档重验不因重放绕过。具体顺序、期限、绑定、
恢复与运行时义务以正式协议为准。T010 不交付服务、UI 或 codegen，也不放行 P0-EXIT。

[fixture 矩阵](fixtures/cases.json) 是离线测试索引，不是新 API wire format；102 条
已按 T010 迁移的显式输入，覆盖每个 operation 的 request/response 成功形状及 38 条反例。
包含 nullable 批准基准、零 membership/默认初始化输入、缺 Space/Locale/保存基准、
伪造授权、多个 Primary、重复版本、HTML/Tiptap、重复块 ID 和 moving latest。
反例只证明合同拒绝，不证明服务端真实拒绝、批准、并发事务或发布原子性。

[协议矩阵](fixtures/protocol.json)另有 249 个完整交换和 28 个序列，覆盖各操作全部
声明错误状态、冲突/批准/Locale 一致性、受限信息泄露反例、分页完整性与幂等重放。
矩阵的 request/input.headers 为解析后的 HTTP 字段包（大小写不敏感，重复拒绝），
response.input 为 headers/body；Bearer 身份由传输层提供，不在 fixture 存令牌。
这些外层对象仅供离线检查，不是 API 正文。协议语义检查器不模拟服务或持久化。

根 `pnpm validate-contracts` 使用精确固定的 @apidevtools/swagger-parser 验证 OAS
元结构与本地引用，禁用 HTTP resolver，再用既有 Ajv 2020-12 编译全部 Schema、
按实际 operation 参数/正文/成功与错误响应验证 fixture，逐一配对复验 29 个操作，KDoc 继续使用现有 validator。
未解析引用、未拥有输入、缺输入、未知 expectation 或错误预期均失败；根 lint 继续
checkJs/noEmit，test 核对 49 条既有 KDoc 在 API 中的接受结论。没有新增 Go API
validator 或双端 API 行为；原 TS/Go 诊断与迁移完整输出比较保留。

## P1-T010 permissions

OpenAPI 0.4.0 defines 17 operations: the existing four Project operations, two running permission operations, and 11 business operations still awaiting their owning Issues. GET/PUT `/projects/{projectId}/permissions` use generated Go/TS models, real PostgreSQL grants and the [ADR-010](../docs/adr/ADR-010-effective-permissions.md) matrix. GET may check one action; it returns only the actor's sources/actions. PUT sets/removes a direct grant and optionally changes Space/Document mode, with explicit If-Match, archive and last-administrator protection. Optional scope IDs cannot cross Project or parent Space. Unimplemented business routes now reject unauthorized requests before their 501. [PROTOCOL](PROTOCOL.md) describes generation, replay and errors; `pnpm core:integration` exercises live HTTP/DB behavior separately from offline fixtures. No edit/review/publication completion is claimed by a permission check.

## P1-T002 Space lifecycle and archive

OpenAPI 0.5.0 grows to 21 operations by adding `getSpace`, `updateSpace`, `archiveProject` and `archiveSpace`, and implements all six Space lifecycle operations (list/create/read/rename/archive plus Project archive) against real PostgreSQL per [ADR-011](../docs/adr/ADR-011-space-lifecycle.md). Space visibility and the represented `authorization.role` follow ADR-010 (admission plus inherit/restricted/grant; the highest applicable source labels the unioned actions). `createSpace` deduplicates on principal+path+key with a 24-hour durable exact replay; `listSpaces` uses 15-minute permission-generation-bound snapshot cursors. `updateSpace` accepts `name` only and requires the current strong If-Match over the `spaces.metadata_version` representation. The two archive commands are body-less POSTs with a mandatory Idempotency-Key: they freeze creation/edits and later builds, keep Revisions/Publications/live Sites untouched, reject an archived parent (Space case) and treat an already archived target as an authorized no-op whose stable representation is the replay. Restore is out of scope until a formal contract defines it.

## P1-T003 Collection structure and membership

OpenAPI 0.6.0 grows to 25 operations by adding `listCollections`, `createCollection`, `getCollection` and `updateCollection`, and implements them plus `getDocument`/`updateDocument` against real PostgreSQL per [ADR-012](../docs/adr/ADR-012-collection-structure-membership.md). Collections organize same-Space references only: no ACL, no Site navigation, no copies, and no delete operation (none is specified). Structure governance follows `manage_project` semantics — Project administrators only; Space direct grants never confer it — and archived Project/Space rejects writes with 409 while reads/lists stay available. Collection ETags digest `collections.metadata_version` plus the full representation; `updateCollection` renumbers both affected sibling groups densely in one transaction and rotates every changed sibling's concurrency basis, so cross-item reorders surface as stale If-Matches. `createCollection` deduplicates on principal+path Space+key with 24-hour exact replay; `listCollections` uses 15-minute permission-generation-bound snapshot cursors and masks an invisible restricted Space as 404. `updateDocument` replaces the complete membership set atomically after the Document-scope edit action, same-Space existence/duplicate/Primary checks and Project/Space archive checks, under one strong If-Match over the `documents.metadata_version` representation; removing every membership keeps the identity and variants untouched. Document creation and the aggregation lists remain 501 and belong to P1-T004.

## P1-T009 Product versions and the default initial value

OpenAPI 0.7.0 grows to 29 operations by adding `listProjectVersions`, `createProjectVersion`, `getProjectVersion` and `updateProjectVersion`, and implements them against real PostgreSQL per [ADR-013](../docs/adr/ADR-013-product-versions.md). A product version is classification metadata of exactly one Project — never a Git branch, inheritance or merge model: it is a per-Project unique immutable `key` (such as `v3.1`), a mutable display `name` and a one-way `status` (active→maintenance→archived, direct active→archived allowed; reverse moves are 422 and archived is a frozen terminal that stays readable). Duplicating a key in the same Project is 409 `VERSION_KEY_EXISTS` without disclosing other Projects, where the same key may exist; there is no delete or restore. Every Project member reads the registry (versions carry no ACL); governance is Project-administrator-only (`manage_project`) and archived Projects freeze version writes while reads stay 200. `createProjectVersion` deduplicates on principal+path Project+key with 24-hour exact replay and always creates in active status with no Site input; `listProjectVersions` uses 15-minute permission-generation-bound snapshot cursors ordered by versionId. `updateProjectVersion` applies rename/status atomically under a strong If-Match over the `project_versions.metadata_version` representation and rejects archiving the current Project default (clear or move it first). `updateProject` additionally rejects `defaultProductVersionId` values pointing at an archived version: the default initializes only future Document/FAQ/Site objects and never rewrites existing applicability, sources or Publications, and switching it rotates no version concurrency basis.
