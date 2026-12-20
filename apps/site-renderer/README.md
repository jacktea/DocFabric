# Site Renderer

Astro 读者端站点渲染应用（[P0-T017](../../docs/issues/phase-0/P0-T017.md) 交付）。自
[ADR-053](../../docs/adr/ADR-053-unified-site-runtime-and-entrypoints.md) 起默认以
**无状态多站点服务端**运行，服务全部公开与受限站点；离线 fixture 与单站静态
导出是显式模式。

本应用严格遵循 [ADR-007](../../docs/adr/ADR-007-renderer-isolation.md) 的渲染器隔离边界，只消费不可变的正式 [Publication Manifest V1](../../packages/publication-schema/README.md)，不访问 Knowledge Core 数据库，不补查草稿或浮动 latest 修订。

## 架构与核心特性

1. **静态站点生成（SSG；fixture / export 模式）**：
   - 基于 Astro 7.5.2 / `@astrojs/node` 11.2.1 独立子包，fixture 与显式 `export` 模式为
     `output: "static"`，闭环构建为静态 HTML 与不可变静态资产；默认 multi-site
     模式为 `output: "server"` + standalone Node 适配器（见下节）。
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
  资源路径与站内路由）统一经 `withMountPrefix` 拼接；历史非 `/`
  `SiteDraft.basePath` 快照在路由匹配层兼容，不改写快照数据。

## P3-T041 读者端阅读交互（已交付）

ADR-058 §D6 / spec §4.1–§4.3 的四组交互全部为**渐进增强**：服务端 HTML 不依赖
脚本即完整可读，交互由 `lib/readerInteractions.ts` 统一挂载。

- **可折叠文档树**（`lib/navTree.ts` + `NavTree.astro`）：Folder（分组）整行
  `<button aria-expanded aria-controls>` 仅折叠；含子文档的父节点为「链接 +
  独立折叠按钮」双控件行，折叠按钮绝不导航并保留焦点；叶子保持纯链接。
  折叠状态存 `sessionStorage`（键按 `mountPrefix` 隔离），由 `restoreNavCollapse`
  序列化成的阻塞内联脚本在首帧前恢复，活动页（`aria-current="page"`）的祖先
  永远展开；桌面侧栏与移动抽屉以 `idPrefix`（`reader-nav-` / `nav-drawer-`）
  隔离全部面板 id。
- **`Cmd/Ctrl+K` 快速搜索弹层**（`lib/quickSearch.ts` + `lib/quickSearchServer.ts`）：
  受管模式请求同源 `{mountPrefix}/_gateway/search`（401→「重新登录」提示、
  403→「无权搜索」，均零结果行）；静态导出/fixture 惰性拉取 `/search-index.json`
  （文档 + h2–h4 锚点 + FAQ + API 端点，仅静态构建输出该文件，受管运行时 404）。
  输入防抖、IME 合成保护、按类型分组的 `listbox/option/aria-activedescendant`
  键盘导航、同文档锚点原位展开、Esc/遮罩/Esc 按钮关闭并恢复焦点；顶栏入口
  无脚本时仍是普通 `/search` 链接，无障碍名即可见文本（含平台 `⌘K`/`Ctrl K`
  提示），`/search` 完整检索页保持兼容。
- **TOC Scrollspy + `#` 锚点复制**：`IntersectionObserver` + 几何兜底驱动右侧
  目录（桌面 aside 与移动抽屉同一 `data-toc-id` 配对），正文 h2–h4 旁渲染
  `#` 复制按钮，复制完整 `#blockId` URL 并经 `role="status"` toast 播报；
  失败如实提示，不伪装成功。
- **图片 Lightbox**：正文已发布 `figure.kdoc-image` 成为放大触发器（作者设定的
  ≤48px 图标尺寸与摘录浮层内图片排除），原生 `<dialog>` 展示大图 + AltText，
  Esc/遮罩/关闭按钮三条路径关闭并恢复焦点；页面滚动锁定配平。

受限站点保持零泄露：受限页面带会话时弹层走同一网关（凭证不出本源），会话
失效后的下一次搜索只得到登录提示。既有 AA 对比度问题一并修复（顶栏当前项、
搜索页筛选激活项、浅色 Callout 标题为读者端覆盖，共享渲染器不动）。

## P3-T022 同源网关与受限登录（已交付）

`{mountPrefix}/` 下的固定保留端点全部由 Renderer 服务端同源处理，浏览器不再
直连 Core：

- `GET {mountPrefix}/_gateway/search` → 按解析出的 `siteId` 代理 Core Reader
  Search；公开站点忽略读者凭证，受限站点透传 `Cookie`/`Authorization`；
- `POST {mountPrefix}/_gateway/analytics/page-views`、`GET|POST
{mountPrefix}/_gateway/analytics/feedback` → 代理 PV 与反馈，始终 `no-store`；
- 跨站 `_docfabric/follow|arrive` 已按 ADR-055 §8 退役，任何此类路径都是普通
  未知路由并返回通用 404；
- `/_auth/login`、`/_auth/login/organization`、`/_auth/oidc/*`、`/_auth/logout`
  仅在受限站点存在：本地用户名/邮箱 + 密码表单、OIDC SSO 与多组织选择；Core
  返回的 `docfabric_session` 被改写为当前站点 `Path={mountPrefix}` 的宿主
  Cookie（`HttpOnly` 等属性保留），并在校验通过的站内 `returnTo` 上 303 回跳。

受限站点的所有 HTML 与网关响应固定 `Cache-Control: no-store, private` 与
`Vary: Cookie, Authorization`；未登录 401 页与无权限 403 页都不输出站点名、
导航、标题、路由或计数。管理端「访问真实站点」与入口生命周期归 P3-T023/
P3-T024；本应用只消费已解析的 `primaryEntrypoint` 对应的 `(Host, mountPrefix)`。

## Publication V1/V2 读者渲染（P3-T035）

读者接受 Publication `version: 1` 与 `version: 2`；V2 的 `excerpts[]` 在
`lib/loader.ts` 按 `(sourceBlockId, sourceLocale)` 做闭包校验后交给共享渲染器：

- `documentRef` 可用摘录渲染为「段落引用」标记 + 浮层（标题、修订/Locale、冻结
  内容，目标在本 Publication 时附「打开原文」），不可用摘录渲染为中性占位且
  不携带目标身份；V1 仍渲染历史「相关文档」卡片。
- 浮层交互由 `@docfabric/kdoc-renderer` 的 `attachExcerptPopovers` 统一挂载：
  hover/键盘聚焦/点击或点按打开，Escape 与外部点击关闭并恢复标记焦点。
- `documentLink` 仅有 binding 时生成 route + 锚点，否则保留作者文字；正文内
  `#blockId` 链接在块不存在时同样降级为文字，不产生悬空锚点。
- 摘录内容不写入搜索索引；受限站点的鉴权与 `no-store, private` 口径不因摘录改变。

## 本地开发（单个 Renderer 服务全部站点）

从仓库根启动（基础设施、Core、Worker、Admin 见根 [README](../../README.md)）：

```sh
cp .env.example .env
set -a && . ./.env && set +a
pnpm --dir apps/site-renderer dev          # http://localhost:4321
```

- 默认（multi-site）只需要 `DOCFABRIC_CORE_URL`（如
  `http://127.0.0.1:8080/api/v1`）与 `DOCFABRIC_RENDERER_SECRET`（≥16 字符，
  与 Core 完全一致）。**不需要** `DOCFABRIC_SITE_ID`；新建第二个、第三个站点
  （公开或受限）不再需要改环境变量、另起进程或重建。
- Core 侧使用同一组 `DOCFABRIC_RENDERER_PUBLIC_URL` /
  `DOCFABRIC_RENDERER_INTERNAL_URL` / `ROUTING_MODE` / `SECRET` /
  `ALLOW_LOOPBACK` 引导默认 `SiteRuntime` 并探活/失效推送。`path` 模式下站点
  地址是 `http://localhost:4321/s/<site-slug>`。
- 后台构建并激活快照后，点击「访问真实站点 ↗」即可打开上述地址；激活新版本、
  回滚历史版本或显式停用会在 2～5 秒（通常即时）内生效，无需重启 Renderer。
- 若把 `PUBLIC_URL` 换成 `127.0.0.1` 或其它主机名，必须与实际 `Host` 一致，
  否则托管入口不匹配（入口按 Host 精确解析）。

显式模式：

```sh
# 离线 AirPLM fixture 演示（无后端）
DOCFABRIC_RENDERER_MODE=fixture pnpm --dir apps/site-renderer build
pnpm --dir apps/site-renderer preview

# 单站纯静态导出（CDN/OSS，external_static 运行时）
DOCFABRIC_RENDERER_MODE=export \
DOCFABRIC_SITE_ID=<siteId> \
DOCFABRIC_CORE_URL=https://core.example/api/v1 \
pnpm --dir apps/site-renderer build
```

生产可由同一无状态进程（或实例池）承载全部站点；前置反代必须保留原始 `Host`。
同源拓扑（`/s/*` 与 `/admin`、`/api/v1` 同一域名）可让受限站点 Cookie、搜索、
埋点与站内网关天然同源，见统一运行时 Spec §6.2。

## P3-T010 真实发布模式（单站远程 Loader，现为显式 export）

默认 multi-site 运行时按请求拉取精确激活 head；以下单站构建期同步仅用于
显式 `DOCFABRIC_RENDERER_MODE=export`（或未设置模式但显式传入
`DOCFABRIC_SITE_ID` 的 Transition 兼容路径）。设置环境变量后进入该模式：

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

`pnpm test` 以单个 Node 进程串行执行下列文件，并带两个失控保护：`--max-old-space-size=4096`（同步死循环在 4GB 处硬失败，而不是把 CI runner 拖死）与 `--test-timeout=300000`（异步挂起按超时失败）。断言不要直接比较 DOM 节点（`assert.equal(a, b)` 失败时 node:assert 会对两棵子树做 Myers diff，可能耗尽内存）；比较同一性用 `assert.ok(a === b)`。

- `src/tests/manifest-loader.test.ts`：测试普通、隐藏、回退包加载、素材 SHA-256 摘要强校验、AltText 覆写与缺省、片段/文档/API 绑定精确解析。
- `src/tests/renderer-ssg.test.ts`：测试 `dist/` 真实静态产物、品牌与元数据、正文块与步骤、素材版本与多语言 AltText、API Payload 显示，以及回退告警与隐藏包隔离。
- `src/tests/private.test.ts`：P7-T004 受限 SSR 辅助逻辑——凭证透传、401/403 通用拒绝、SSO 入口、`no-store`/`Vary`、payload 与资源摘要校验、资源路径约束。
- `src/tests/p3-t041-harness.test.ts` 套件组（`p3-t041-nav-tree` / `p3-t041-quick-search` / `p3-t041-reader-runtime` / `p3-t041-reader-html`）：P3-T041 折叠树纯逻辑与内联恢复（happy-dom）、快速搜索纯逻辑与弹层全键盘/零泄露路径、阅读交互运行时（Scrollspy/锚点/Lightbox）以及真实 multi-site 渲染进程 + mock Core 的 SSR 标记、受限 401/403 与静态索引端点行为。
- `src/tests/p3-t041-browser.scenario.ts`：按需运行的真实 Chromium 验收（`node src/tests/p3-t041-browser.scenario.ts`，不进 `pnpm test`）：48 项检查覆盖浅/深 × 1440/390、5 套模板矩阵、键盘/焦点/IME/剪贴板链路、受限站点与静态本地检索，每面 axe 零 serious/critical 与零重复 id；截图与 JSON 报告留在被忽略的 evidence 目录。
