# ADR-072 — 管理侧 MCP 建模与素材能力扩展及本地文件传图桥接

- Status: **Accepted**（2026-12-12 用户完成范围、方案 A 通道、`.avif` 转码及树模型指引拍板，立项 `P3-E15`）
- Date: 2026-12-12
- Scope: 复用 OpenAPI `0.98.0` 与现有迁移 `0001`～`0005`（零数据库迁移、零 REST 路径增删）；扩展无状态 MCP 内核 `initialize.instructions`、管理侧 `/mcp/v1` 容器/素材只读与受控写工具（3 只读 + 5 受控写 + 文档草稿 `assetRefs`/`docfabric://asset/{id}`/排序定位增强）、`transfer/markdown` 安全提取 `<img ...>` 与绑定 KDoc `image` 节点、以及 `docfabric` CLI / `docfabric mcp` 桥接器本地文件传图（`upload_local_asset` / `docfabric asset upload` + `.avif` 本地转码）。计划批次 `P3-E15`（`P3-T070`～`P3-T074`）。

---

## Context

在完成 [ADR-069（双端 MCP Server）](./ADR-069-dual-mcp-server.md) 与 [ADR-070（Go CLI 与 CI/CD 集成）](./ADR-070-go-cli-and-ci-integration.md) 后，DocFabric 已具备读者侧 `/_mcp` 与管理侧 `/mcp/v1`（11 只读 + 6 受控写）以及 `docfabric mcp` HTTP→stdio 透明桥接。但在实际的「AI Agent 协助将本地多套 Markdown 书籍/知识库批量导入 DocFabric」通用场景中，暴露出四类关键能力缺口：

1. **容器建模能力缺失**：`/mcp/v1` 仅有 `list_projects` 与 `list_spaces`，缺少 `list_organizations`、`create_project`、`create_space`、`create_space_folder`，调用方无法通过 MCP 完成「新建独立 Project → 按每本书建独立 Space → 建目录树」的完整建模。
2. **素材（Asset）读取与本地大图传图断点**：
   - `/mcp/v1` 无任何 Asset 查询或上传工具，`create_document_draft` / `update_document_draft` 在转换 Markdown 时将 `ReplaceImportImagePlaceholders` 的映射表置为 `nil`，导致所有本地/外部图片被降级为链接或 `"image unavailable"`；
   - `/mcp/v1` 单请求体积上限为 `1 MiB`（`DefaultAdminMaxBodyBytes`），且如果要求调用端 AI Agent 在 MCP 工具入参中直接输出数 MB 的 `base64` 字符串，不仅会击穿 LLM 输出 Token 上限与上下文预算，也会让服务端承受 +33% 体积膨胀与大 JSON 堆内存尖峰。
3. **真实 Markdown 文档中的 HTML `<img>` 与特殊路径丢失**：真实技术书籍与导出文档广泛使用 `<img src="img/cover.webp" width="40%"/>` 或含空格文件名（如 `./imgs/hero (1).png`），当前 `transfer/markdown` 会直接以 `html_stripped` 剥离原生 `<img>` 标签；此外部分书库含少量 `.avif` 图片，而 Core 后端严格校验、Worker 缩略图渲染及 PDF/DOCX/EPUB 导出均不原生解码 AVIF。
4. **Space 树建模规则未在 MCP 自描述透出**：DocFabric 的单父级树（`space_nodes`）支持**文档套文档**（Document 下挂载子 Document）与**目录套文档**（Folder 下挂载 Document/子 Folder），但强约束 **`document` 节点下禁止创建 `folder`**（[ADR-056](./ADR-056-space-unified-tree-and-authoring.md)）。当前 `initialize` 未提供 `instructions`，`create_document_draft` 的 `parentNodeId` 描述也未说明两种挂法与适用边界，导致 AI Agent 难以准确规划书籍章节结构。

在 2026-12-12 的需求确认中，用户明确拍板以下 4 项核心边界：

1. **通用原子职责切分**：扫描本地磁盘、过滤构建产物、识别书目边界与编排章节结构属于**调用端 AI Agent** 的职责；DocFabric 不固化特定目录结构（如特定本地示例目录 `/Users/xiaogang/github/MDE` 仅作验收样本），只提供通用、无目录假设的原子能力。
2. **本地文件传图采用方案 A**：保持远端 `/mcp/v1` `1 MiB` 轻量请求体上限；由跑在本机的 `docfabric mcp` 桥接进程向客户端注入并本地拦截执行 `upload_local_asset(projectId, filePath, ...)`（Agent 只传本机文件路径，零 base64 进入 LLM 上下文；桥接进程本地读盘、按 `sha256` 查重复用后走 Core REST `/api/v1/projects/{projectId}/assets` 上传并返 `assetId`），同步提供 `docfabric asset upload` 通用 CLI 子命令；远端 `/mcp/v1` 另外提供 `import_asset_from_url` 与小图 `upload_asset` 兜底。同时维持单一 `docfabric` CLI 静态二进制，不另拆独立 `docfabric-mcp` 程序。
3. **`.avif` 本地转码而非 Core 放行**：保持 Core `adminMedia` 媒体白名单（PNG/JPEG/WebP/SVG/PDF）与 `CGO_ENABLED=0` 零外部库依赖不变，在本地上传通道（`upload_local_asset` / `docfabric asset upload`）自动检测 `.avif` 并调用宿主机可用转换器（`sips` / `magick` / `ffmpeg` / `avifdec`）转码为 PNG 后入库。
4. **Space 树建模显式引导**：在 MCP `initialize.instructions` 与 `create_space_folder` / `create_document_draft` / `get_space_tree` 工具描述中明确告知 Agent「文档套文档 vs 目录套文档」规则与 `folder` 不能挂在 `document` 下的约束。

---

## Decision

### D1. 零 OpenAPI 变更与零数据库迁移

1. **复用 OpenAPI `0.98.0`（290 操作不变）**：新增能力全部落于管理侧 MCP 工具集（`/mcp/v1`）、`transfer/markdown` 转换内核及 `docfabric` CLI，不增删 REST 路由或变更数据库表结构（维持 `0001`～`0005` / 146 表）。
2. **保持产品不变量与安全红线不变**：所有新增写工具仍严格遵循 [ADR-069](./ADR-069-dual-mcp-server.md) 与 [ROADMAP.md](../plans/ROADMAP.md) §2 第 2 条边界——写操作只创建容器、素材或 `WorkingCopy` 草稿，受 `read_only` Token 隐藏与双重阻断，经 Core 事务注入 `docfabric.actor_id` 与 `docfabric.operation = 'mcp.<tool>'` 写入 `core_change_audit`，绝不注册批准、激活、回滚、删除或权限写工具。

### D2. 无状态 MCP `initialize.instructions` 与树模型引导

1. **扩展 `mcp.ServerConfig`**：在 `backend/internal/mcp` 为 `ServerConfig` 增加可选 `Instructions string`；当非空时，`initialize` 响应包含顶层 `"instructions": cfg.Instructions`（符合 MCP `2025-06-18` / `2025-03-26` 规范）。现有 `api/fixtures/mcp-protocol.json` 校验通过字段按需兼容扩展。
2. **管理侧树结构引导内容**：明确告知调用端 AI Agent：
   - **文档套文档**（父 `document` 的 `nodeId` 作为子文档 `parentNodeId`）：适用于章节/部分本身带有引言、导读或正文（如 `ch1/0.md`、`README.md`、`index.md`）的场景；
   - **目录套文档**（`folder` 的 `nodeId` 作为子文档或子目录 `parentNodeId`）：适用于纯分组容器（本身无正文），或该节点下仍需继续嵌套子目录（`folder`）的场景；
   - **硬约束**：`folder` 只能放在 Space 根或已有 `folder` 下，**严禁在 `document` 下创建 `folder`**；整棵 Space 树最大深度为 `10` 层。
3. **工具描述冗余加固**：同步在 `create_space_folder`、`create_document_draft`、`get_space_tree` 的 `description` 与 `parentNodeId` 字段描述中写明上述约束。

### D3. 管理侧 `/mcp/v1` 新增与增强工具（3 只读 + 5 受控写 + 2 写工具增强）

1. **新增 3 个只读工具**（`read_only` 与 `read_write` Token 均可用，严格受 `OrganizationScope` 与实时 RBAC 过滤）：
   - `list_organizations`：列出当前主体所属组织（若 Token 绑定非空 `OrganizationScope`，仅返回该组织）；
   - `list_assets`：分页列出指定 Project 内活跃 Asset（可选 `folderId` 与精确 `sha256` 过滤，供幂等去重）；
   - `get_asset`：读取单个 Asset 元信息、最新版本号、`sha256`、`mediaType`、`byteSize` 与强 `etag`。
2. **新增 5 个受控写工具**（仅 `read_write` Token 可见且可调用，全部执行幂等/权限/归档检查与事务审计）：
   - `create_project`：在指定组织创建独立 Project（需组织 `administrator` 角色；支持可选 `idempotencyKey`）；
   - `create_space`：在 Project 下创建独立 Space（需项目 `administrator` 角色且 Project 未归档；支持可选 `idempotencyKey`、`slug`、`defaultLocale`、`defaultAudience`、`description`）；
   - `create_space_folder`：在 Space 根或已有 Folder 下创建 Folder（需 `canManageSpaceTree` 权限；禁止在 `document` 下建 Folder；支持 `parentNodeId`、`position`、`slug`、`idempotencyKey`）；
   - `import_asset_from_url`：复用 Core SSRF 防护与媒体校验从 HTTP(S) URL 拉取图片创建 Asset（支持 `sha256` 活跃素材去重并返回 `reused: boolean`）；
   - `upload_asset`：小图兜底直传（接收严格 base64 `contentBase64` 与 `mediaType`，受 `/mcp/v1` `1 MiB` 总请求体上限限制，走 `validateAdminMedia` 校验并按 `sha256` 去重）。
3. **增强 2 个既有文档草稿工具**：
   - `create_document_draft`：新增可选 `position`（整数 `1..N`，支持按章节顺序定位插入）与 `assetRefs`（`map[string]string`：本地引用路径 → `assetId`）；
   - `update_document_draft`：新增可选 `assetRefs`（保持强 `etag` 乐观锁与富块 `confirmLossyOverwrite: true` 守卫）。

### D4. `transfer/markdown` 安全提取 `<img>` 与 Asset 绑定

1. **白名单提取 `<img ...>`**：在 `backend/internal/transfer/markdown/parse.go` 中，对块级独立 `<img>`（或紧邻 `<br/>`）及行内 `<img ...>` 标签安全提取 `src` 与 `alt` 属性并转交 `handleImage` 流程；`width`、`style`、`onclick` 等非白名单属性一律丢弃且不保留任意 HTML（确保 KDoc 零任意 HTML 不变量）。
2. **路径规范化**：对局部图片路径正确处理 URL 转义（如 `%20`）与带空格文件名（如 `./imgs/hero (1).png`）。
3. **KDoc `image` 节点绑定**：
   - 支持 Markdown 直接书写 `docfabric://asset/{assetId}`（校验 `idPattern`）或通过 `assetRefs` 精确映射源路径到 `assetId`；
   - Core 在写入 `WorkingCopy` 事务内校验所有目标 `assetId` 均存在于当前目标 `project_id` 且非清理墓碑状态，跨项目或不存在的 `assetId` 一律拒绝（`NOT_FOUND` / `VALIDATION_FAILED`），防止越权引用其他项目素材。

### D5. `docfabric` 本地文件传图桥接与 `.avif` 转码（方案 A）

1. **保持单一 Go 标准库静态二进制**：延续 [ADR-070](./ADR-070-go-cli-and-ci-integration.md) 约束，不新增 `go.mod` 依赖，不另拆 `docfabric-mcp` 独立程序。
2. **`docfabric mcp` 本地桥接增强**：
   - 透传 `initialize` / `tools/list` 时，仅当上游为管理侧且 `tools/list` 包含写工具（即非 `read_only` Token）时，合并注入本地工具 **`upload_local_asset`**；对读者侧 `/_mcp` 或 `read_only` Token 保持完全不可见；
   - 在 `tools/call` 拦截 `upload_local_asset`（入参 `{ projectId, filePath, name?, defaultAltText?, folderId?, idempotencyKey? }`）：
     1. 校验本地常规文件存在且非空；
     2. 若为 `.avif`（扩展名或 `ftypavif` / `ftypavis` 魔数），优先调用宿主机可用转换器（`sips`、`magick`、`ffmpeg`、`avifdec`）转码为 PNG（保持 `CGO_ENABLED=0`）；不可转换时返回结构化 `UNSUPPORTED_MEDIA_TYPE` 错误；
     3. 校验格式（PNG/JPEG/WebP/SVG；GIF 兼容）与 `8 MiB` 上限，计算字节 `sha256`；
     4. 先通过上游 `/mcp/v1` 调用 `list_assets(projectId, sha256)` 查重，命中则直接返回 `reused: true`；未命中则走 Core REST `POST /api/v1/projects/{projectId}/assets`（`validation: "adminMedia"` + `Idempotency-Key`）上传，并把 `{ assetId, version, sha256, mediaType, reused }` 包装为标准 MCP `tools/call` 成功封套返回。
3. **`docfabric asset upload` 通用 CLI 子命令**：向具备 Shell 能力的 Agent 与人工提供等价的单文件上传子命令，复用同一本地读盘、`.avif` 转码、SHA-256 查重与 REST 上传逻辑；不提供任何绑定特定目录结构的批量猜书命令。

### D6. 备选方案与否决记录

1. **放宽 `/mcp/v1` 请求体上限到 `12 MiB` 传 `contentBase64`（方案 B）**：被否决。AI Agent 生成数 MB base64 参数会直接撑爆模型输出 Token 与上下文窗口，且带来 +33% 体积膨胀与高并发堆内存尖峰。
2. **在 CLI 中硬编码扫描本地目录与猜书逻辑（如 `docfabric book import`）**：被否决。原数据解析、过滤与树结构设计应由调用端 AI Agent 根据用户实际语境灵活处理，工具链只提供通用原子原语。
3. **Core 直接将 `.avif` 加入 `adminMedia` 白名单**：被否决。Go 标准库无原生 AVIF 解码，引入 CGO 会破坏单静态二进制交付，且 Worker 缩略图与 Typst PDF/DOCX/EPUB 导出均不支持 AVIF。
4. **把 `docfabric mcp` 拆为独立 `docfabric-mcp` 二进制或将 `/mcp/v1` 拆出 `docfabric-server`**：被否决。`docfabric` 已是纯标准库独立客户端，拆包不省明显体积却割裂代码复用；`/mcp/v1` 强依赖 Core 同事务 RBAC 与 `core_change_audit`，拆出服务端进程得不偿失。

---

## Consequences

- **正向收益**：任何 AI Agent 连接 `docfabric mcp` 后，即可独立分析任意本地 Markdown 书库/文档目录，自主创建独立 Project 与多本书对应的 Space，合理选择「文档套文档」或「目录套文档」建树，直接把本地图片（含 `6.8 MB` 大图、`<img ...>` 与 `.avif`）去重上传并精准绑定到草稿正文，全过程零 base64 进模型上下文、零人工审批红线突破。
- **回归边界**：
  - 每次 `/mcp/v1` 注册表改动必须同步通过红线禁词（`approve`/`reject`/`activate`/`rollback`/`deactivate`/`purge`/`delete`/`permission`/`role`/`member`/`token`/`oidc`/`secret`）静态与集成测试；
  - `read_only` Token 在 `docfabric mcp` 下必须隐藏 `upload_local_asset` 及所有 11 个写工具；
  - 跨项目/跨组织 `assetId` 传入 `assetRefs` 或 `docfabric://asset/{assetId}` 必须被拒绝且零信息泄露；
  - 验收时使用 `/Users/xiaogang/github/MDE` 中的 4 本代表性轻量书目 + 1 张 6.8 MB 大图样本实测闭环，不将样本逻辑写入产品代码。

---

## Follow-ups

- 功能规格：[mcp-authoring-and-assets-spec.md](../design/mcp-authoring-and-assets-spec.md)
- 实施计划：[mcp-authoring-and-assets-plan.md](../plans/mcp-authoring-and-assets-plan.md)
- 任务拆解：`P3-E15`（[P3-T070](../issues/phase-3/P3-T070.md) ～ [P3-T074](../issues/phase-3/P3-T074.md)）
