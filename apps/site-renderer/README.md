# Site Renderer

Astro 读者端静态站点渲染应用（[P0-T017](../../docs/issues/phase-0/P0-T017.md) 交付）。

本应用严格遵循 [ADR-007](../../docs/adr/ADR-007-renderer-isolation.md) 的渲染器隔离边界，只消费不可变的正式 [Publication Manifest V1](../../packages/publication-schema/README.md)，不访问 Knowledge Core 数据库，不补查草稿或浮动 latest 修订。

## 架构与核心特性

1. **静态站点生成（SSG）**：
   - 基于 Astro 5.4.2 独立子包，`output: "static"`，闭环构建为静态 HTML 与不可变静态资产。
   - 动态路由 `src/pages/[...slug].astro` 从当前 Publication Manifest 的可见 `documents` 和 `apis` 自动生成精确静态路由，如 `/en/v1/getting-started`、`/zh-CN/v1/user-guide` 等。
2. **离线资源验证与加载**：
   - 输入固定来自 `packages/publication-schema/fixtures/airplm/`（支持 `normal`、`hide`、`fallback` 包）。
   - 构建与运行时严格校验每个素材与 API payload 的 SHA-256 摘要（如 `assets/airplm-users-v2.svg`、`api/airplm-users-r9-en.json`），摘要不符或文件缺失立即拒绝。
3. **KDoc 正文与引用渲染**：
   - 原生支持 KDoc V1 节点结构：标题（带目录锚点 ID）、段落、说明与警告 Callout、有序步骤 Steps。
   - 素材（Image）：根据 `bindings.assets` 精确绑定指定版本（v2）；优先应用块级 AltText 引用覆写，缺省时回退到素材默认 AltText，拒绝回查最新素材。
   - 片段（SnippetRef）：根据 `bindings.snippets` 消费固定已批准修订（r2）与对应 Locale 的片段正文，内联嵌套渲染。
   - 交叉文档引用（DocumentRef）：解析同一快照内的目标文档路由与锚点（如 `/en/v1/user-guide#overview`）。
   - API Reference（P6-T006）：消费固定 `api-payload` V1 的归一化契约，渲染 Tag 分组、参数、请求/响应、Schema、安全要求与四种语言示例；不存在 Try It 或后台入口。
4. **多语言与回退告警**：
   - 顶部导航提供多语言目标切换器（en / zh-CN）。
   - 缺失已批准翻译且事先选择显式回退时（如 `fallback.json`），渲染英文实际正文并保留目标路由，显著展示未翻译警告 Banner，不伪装已翻译。
   - 缺失已批准翻译且默认策略为 hide 时（如 `hide.json`），静态产物完全排除被隐藏语言页面，并在快照记录中归档。
5. **原型与布局对齐**：
   - 对齐读者端选定原型 `556b55bfc8d04c4eb12c7f54b39b5832`：三栏布局（左侧导航树、中央正文画布、右侧本页目录 TOC）、离线矢量品牌标识与面包屑。支持链接为外部配置链接，无后台编校入口或编辑 CTA 泄露。

## P3-T021 统一多站点运行时（默认）

自 P3-T021 起，本应用默认以**无状态多站点服务端运行时**运行（ADR-053）：一个
进程按请求 `(Host, path)` 向 Core 解析站点与入口，无需为每个站点预设
`DOCFABRIC_SITE_ID`。

| 模式                               | 触发                                               | 所需配置                                                       | 输出                                            |
| ---------------------------------- | -------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------- |
| **multi-site（默认）**             | 配置 Core 与内部密钥                               | `DOCFABRIC_CORE_URL` + `DOCFABRIC_RENDERER_SECRET`（≥16 字符） | `output: "server"` + `@astrojs/node` standalone |
| **fixture 离线演示**               | `DOCFABRIC_RENDERER_MODE=fixture`（或未配置 Core） | 可选 `DOCFABRIC_FIXTURE=normal\|hide\|fallback`                | 静态 `dist/`                                    |
| **export 单站静态导出**            | `DOCFABRIC_RENDERER_MODE=export`                   | 另需 `DOCFABRIC_SITE_ID`                                       | 静态 `dist/`                                    |
| **private 单站 SSR（Transition）** | `DOCFABRIC_SITE_MODE=private`                      | `DOCFABRIC_SITE_ID` + `DOCFABRIC_CORE_URL`                     | 服务端 SSR                                      |

> Transition 兼容：未显式设置 `DOCFABRIC_RENDERER_MODE` 时，显式传入
> `DOCFABRIC_SITE_ID` 仍走既有单站导出/私有 SSR 路径，供
> `scripts/site-reader-core.mjs` 等回归脚本使用。

**内部端点**（仅在服务端模式存在）：

- `GET /_healthz` → `200 {"status":"ok","mode":"multi-site","version":"0.72.0"}`（`Cache-Control: no-store`）；
- `POST /_internal/invalidate` → 严格校验 `X-DocFabric-Renderer-Token`（与
  `DOCFABRIC_RENDERER_SECRET` 常量时间比对，缺失/错误 401），按
  `{"siteId":"...","buildId":"...","reason":"..."}` 清理路由解析缓存，成功 204。

**请求期口径**：

- 路由解析按 `(host, pathname)` 做 2～5 秒内存缓存（`DOCFABRIC_RENDERER_RESOLVE_TTL_MS`，
  clamp 到 2000–5000）；未命中、停用、无激活 head 或路径不在挂载前缀内统一返回
  同形通用 404，不泄露站点是否存在。
- Public 站点按 `${siteId}:${activePublicationId}:${activeBuildId}` single-flight
  物化到 `apps/site-renderer/.cache/docfabric-publications/${buildId}/`（可用
  `DOCFABRIC_RENDERER_CACHE_DIR` 覆盖），逐资源校验 SHA-256 后写 `.verified`
  标记；校验失败不落盘并返回通用 503。资源经
  `{mountPrefix}/_pub/{buildId}/...` 以 `immutable` 强缓存提供，HTML 响应带
  `ETag` 与 `must-revalidate`。
- Restricted 站点绝不进入公共缓存：逐请求透传读者凭证、响应固定
  `Cache-Control: no-store, private` 与 `Vary: Cookie, Authorization`。
- 全站链接（首页、导航树、面包屑、上下篇、语言切换、搜索表单、FAQ/API 索引、
  资源路径与跨站链接）统一经 `withMountPrefix` 拼接；历史非 `/`
  `SiteDraft.basePath` 快照在路由匹配层兼容，不改写快照数据。

本任务不改造 `/_gateway/search`、`/_gateway/analytics/*`、`/_docfabric/follow|arrive`
透明代理与受限站点 401 本地账号登录表单（归 P3-T022）；这些路径在当前
多站点公开站点上仍按通用 404 处理。

## P3-T010 真实发布模式（远程 Loader）

默认模式仍为上述离线 AirPLM fixture 演示。设置环境变量后进入真实模式：

- `DOCFABRIC_SITE_ID`：目标站点 ID；
- `DOCFABRIC_CORE_URL`：Core 根地址（如 `http://127.0.0.1:8080/api/v1`）。

真实模式在构建期经匿名公开读取契约（`getPublicSitePublication` /
`getPublicSitePublicationResource`，OpenAPI 0.22.0）拉取当前激活 head 的
Manifest 与完整 8 令牌主题，逐资源 SHA-256 校验后写入 `public/publication/`
同步目录，再由 Astro 渲染静态 HTML：

- 只消费精确激活 head；任何校验失败（含资源摘要不符、access 非 public、
  FAQ/API payload 身份或摘要不符）都会使构建硬失败，不产出伪站点。
- 封套在构建内缓存复用（`os.tmpdir()/docfabric-reader-<siteId>.json`，
  即 API 响应原样字节），杜绝构建中途激活/回滚切换造成混合 head。
- 读者界面不出现 documentId/spaceId/apiDefinitionId/definitionRevision 等
  内部标识；文档搜索、FAQ、API Reference 与反馈按已交付阶段呈现真实内容或
  显式未开放状态，不伪造交互。
- 主题令牌映射为一组固定 CSS 自定义属性；不注入任意 CSS/JS。

端到端验证见 `scripts/site-reader-core.mjs`（一次性 PostgreSQL/RustFS +
真实 Core/Worker + 远程 astro build + headless Chrome 阅读旅程）与
[P3-T010 证据](../../docs/issues/evidence/P3-T010.md)。

## P7-T004 Private Site Hybrid SSR

受限站点不能预渲染成共享静态 HTML。显式设置以下环境变量后，同一应用切换为
`output: "server"` + `@astrojs/node` standalone：

- `DOCFABRIC_SITE_MODE=private`：启用按请求 SSR；
- `DOCFABRIC_SITE_ID` / `DOCFABRIC_CORE_URL`：目标站点与 Core 根地址；
- `DOCFABRIC_ORGANIZATION_ID`（可选）：401 页面组织 SSO 入口；
- `DOCFABRIC_PUBLIC_URL`（可选）：构造 SSO `returnTo` 的站点公网源。

运行时口径：

- `src/middleware.ts` 把读者的 `Cookie` / `Authorization` 原样透传给 Core，
  每个 HTML 请求重新读取激活 head、重新校验访问；`/publication/*` 子资源按
  请求代理并复用 Core 的 SHA-256 校验，不落共享缓存。
- 未登录/凭证失效 401，凭证有效但无 Project 继承角色 403，均为通用 HTML，
  不包含站点名、标题、路由、计数或受限组信息。
- 成功后只把同一冻结 Manifest、主题与已验摘要的 FAQ/API payload 注入
  `Astro.locals.source`；不读取草稿、WorkingCopy、Revision 或预览上下文。
- 所有响应 `Cache-Control: no-store`，并带 `Vary: Cookie, Authorization`。
- 公开站点仍走静态构建；不设置 `DOCFABRIC_SITE_MODE=private` 时行为不变。

构建与启动：

```sh
DOCFABRIC_SITE_MODE=private \
DOCFABRIC_SITE_ID=<siteId> \
DOCFABRIC_CORE_URL=https://core.example/api/v1 \
pnpm build
node dist/server/entry.mjs   # HOST/PORT 由部署环境提供
```

## P6-T006 Developer Portal API Reference

API 页只消费 Publication manifest `apis[]` 指向的不可变 `api-payload` V1：

- 加载期校验 manifest 与 payload 的 Definition 身份、精确 Revision、
  `apiVersion`、Locale、`title`、逐字节 `document` 的 SHA-256 与大小；任一
  不一致使构建失败。
- 详情页展示 Tag 分组操作、path/query/header/cookie 参数、请求体、响应、
  数据模型、安全方案与未解析引用；代码示例（cURL / JavaScript Fetch /
  Python Requests / Go）与响应示例从同一 payload 派生，凭据为 `<TOKEN>` /
  `<API_KEY>` 占位，不提供执行、代理或 Token 调试。
- 页面只显示 `apiVersion` / `openapiVersion` 与校验状态，不显示 Definition
  Revision、Publication/site/project 内部 ID。
- 约定路由 `.../api/<slug>` 会额外生成 `.../api` 索引页；离线旧演示路由
  `/en/v1/api-users` 不生成索引页，页头直达该 API。
- 长表格在自身容器内横向滚动；1024/768/375 下左栏折叠、代码面板与主区堆叠，
  页面无横向溢出。所有内容静态渲染，过滤/Tab/复制为渐进增强。

## 本地命令

在子包目录运行：

```sh
# 依赖安装（由根 pnpm 统一管理）
pnpm install

# 静态构建产物生成（输出至 dist/）
pnpm build

# 本地静态预览
pnpm preview

# 代码格式化与 TypeScript 类型检查
pnpm lint
pnpm format

# 运行渲染器与加载器测试套件
pnpm test
```

## 测试覆盖

- `src/tests/manifest-loader.test.ts`：测试普通、隐藏、回退包加载、素材 SHA-256 摘要强校验、AltText 覆写与缺省、片段/文档/API 绑定精确解析。
- `src/tests/renderer-ssg.test.ts`：测试 `dist/` 真实静态产物、品牌与元数据、正文块与步骤、素材版本与多语言 AltText、API Payload 显示，以及回退告警与隐藏包隔离。
- `src/tests/private.test.ts`：P7-T004 受限 SSR 辅助逻辑——凭证透传、401/403 通用拒绝、SSO 入口、`no-store`/`Vary`、payload 与资源摘要校验、资源路径约束。
