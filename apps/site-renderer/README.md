# Site Renderer

Astro 读者端静态站点渲染应用（[P0-T017](../../docs/issues/phase-0/P0-T017.md) 交付）。

本应用严格遵循 [ADR-007](../../docs/adr/ADR-007-renderer-isolation.md) 的渲染器隔离边界，只消费不可变的正式 [Publication Manifest V1](../../packages/publication-schema/README.md)，不访问 Knowledge Core 数据库，不补查草稿或浮动 latest 修订。

## 架构与核心特性

1. **静态站点生成（SSG）**：
   - 基于 Astro 5.4.2 独立子包，`output: "static"`，闭环构建为静态 HTML 与不可变静态资产。
   - 动态路由 `src/pages/[...slug].astro` 从当前 Publication Manifest 的可见 `documents` 和 `apis` 自动生成精确静态路由，如 `/en/v1/getting-started`、`/zh-CN/v1/user-guide` 等。
2. **离线资源验证与加载**：
   - 输入固定来自 `packages/publication-schema/fixtures/airplm/`（支持 `normal`、`hide`、`fallback` 包）。
   - 构建与运行时严格校验每个素材与 API payload 的 SHA-256 摘要（如 `assets/airplm-users-v2.svg`、`api/airplm-users-r9.txt`），摘要不符或文件缺失立即拒绝。
3. **KDoc 正文与引用渲染**：
   - 原生支持 KDoc V1 节点结构：标题（带目录锚点 ID）、段落、说明与警告 Callout、有序步骤 Steps。
   - 素材（Image）：根据 `bindings.assets` 精确绑定指定版本（v2）；优先应用块级 AltText 引用覆写，缺省时回退到素材默认 AltText，拒绝回查最新素材。
   - 片段（SnippetRef）：根据 `bindings.snippets` 消费固定已批准修订（r2）与对应 Locale 的片段正文，内联嵌套渲染。
   - 交叉文档引用（DocumentRef）：解析同一快照内的目标文档路由与锚点（如 `/en/v1/user-guide#overview`）。
   - API 引用（ApiRef）：独立于文档提审生命周期的项目级 API 引用呈现与 Payload 规格展示。
4. **多语言与回退告警**：
   - 顶部导航提供多语言目标切换器（en / zh-CN）。
   - 缺失已批准翻译且事先选择显式回退时（如 `fallback.json`），渲染英文实际正文并保留目标路由，显著展示未翻译警告 Banner，不伪装已翻译。
   - 缺失已批准翻译且默认策略为 hide 时（如 `hide.json`），静态产物完全排除被隐藏语言页面，并在快照记录中归档。
5. **原型与布局对齐**：
   - 对齐读者端选定原型 `556b55bfc8d04c4eb12c7f54b39b5832`：三栏布局（左侧导航树、中央正文画布、右侧本页目录 TOC）、离线矢量品牌标识与面包屑。支持链接为外部配置链接，无后台编校入口或编辑 CTA 泄露。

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
