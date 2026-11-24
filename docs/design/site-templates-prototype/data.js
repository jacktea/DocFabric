/* AirPLM 协同云 — 站点模板视觉样板离线数据集与轻量语法高亮器
 * 兼容 file:// 与 http://（不使用 ES Module export）
 */
(function (global) {
  "use strict";

  var TEMPLATES = {
    "help-center": {
      id: "help-center",
      label: "帮助中心",
      englishName: "Help Center",
      subtitle: "帮助中心",
      tagline: "对外产品支持、主题分类导航与常见问题解答",
      heroTitle: "查找产品使用指南与常见问题",
      heroSubtitle:
        "按使用场景浏览 AirPLM 协同云文档、站点发布配置与账号权限说明",
      announcement: {
        text: "文档引擎已升级至 Publication V3：支持统一目录树与多站点即时生效",
        linkLabel: "查看更新说明",
        targetPage: "doc",
        targetDocId: "multi-site-runtime",
      },
      headerLinks: [
        { label: "产品状态", href: "#status" },
        { label: "更新日志", href: "#changelog" },
      ],
      footerCopyright: "© 2026 AirPLM Technologies. 保留所有权利",
      footerColumns: [
        {
          title: "快速导航",
          links: [
            {
              label: "配置多站点运行时",
              page: "doc",
              docId: "multi-site-runtime",
            },
            { label: "快速入门指南", page: "doc", docId: "quickstart" },
            { label: "常见问题 FAQ", page: "faq" },
            { label: "API 参考", page: "api" },
          ],
        },
        {
          title: "支持资源",
          links: [
            {
              label: "受限站点与访问鉴权",
              page: "doc",
              docId: "access-control",
            },
            { label: "提交支持工单", href: "#support" },
            { label: "服务可用性状态", href: "#status" },
          ],
        },
      ],
      lightBrand: "#2563EB",
      darkBrand: "#60A5FA",
      defaultHomeMode: "portal",
      defaultWidth: "standard",
      quickTopics: [
        { label: "多站点运行时", page: "doc", docId: "multi-site-runtime" },
        { label: "快速入门", page: "doc", docId: "quickstart" },
        { label: "受限访问鉴权", page: "doc", docId: "access-control" },
        { label: "发布构建接口", page: "api", apiId: "create-publication" },
      ],
    },

    "developer-portal": {
      id: "developer-portal",
      label: "开发者门户",
      englishName: "Developer Portal",
      subtitle: "开发者文档",
      tagline: "面向工程团队的技术指南、CLI 工具链与 OpenAPI 契约参考",
      heroTitle: "构建与集成 AirPLM 知识平台",
      heroSubtitle:
        "使用 REST OpenAPI 0.80、Webhook 事件与无状态渲染运行时，将文档能力嵌入研发流水线",
      announcement: {
        text: "OpenAPI 0.80.0 已发布：新增 Publication V3 不可变快照与入口生命周期接口",
        linkLabel: "浏览 API 契约",
        targetPage: "api",
      },
      headerLinks: [
        { label: "SDK 仓库", href: "#sdk" },
        { label: "OpenAPI 规范", href: "#openapi" },
      ],
      footerCopyright: "© 2026 AirPLM Developers · API v1 (0.80.0)",
      footerColumns: [
        {
          title: "开发文档",
          links: [
            { label: "5 分钟接入工作流", page: "doc", docId: "quickstart" },
            {
              label: "多站点运行时架构",
              page: "doc",
              docId: "multi-site-runtime",
            },
            {
              label: "访问令牌与权限范围",
              page: "doc",
              docId: "access-control",
            },
          ],
        },
        {
          title: "API 与工具",
          links: [
            { label: "REST API 参考", page: "api" },
            { label: "常见问题 FAQ", page: "faq" },
            { label: "TypeScript SDK", href: "#sdk" },
            { label: "CLI 工具文档", href: "#cli" },
          ],
        },
      ],
      lightBrand: "#0F766E",
      darkBrand: "#2DD4BF",
      defaultHomeMode: "portal",
      defaultWidth: "wide",
      cliCommand:
        "npx @airplm/site-cli init --runtime multi-site --project airplm",
    },

    "internal-knowledge": {
      id: "internal-knowledge",
      label: "内部知识库",
      englishName: "Internal Knowledge",
      subtitle: "内部知识库",
      tagline: "高信息密度组织 Wiki，强调空间目录层级、受众权限与修订追踪",
      heroTitle: "AirPLM 研发与运营知识库",
      heroSubtitle: "团队规范、发布操作手册、权限治理与跨部门协同 SOP",
      announcement: {
        text: "内部合规提示：受限站点访问策略变更将在 3 秒内同步至全集群渲染节点",
        linkLabel: "阅读鉴权手册",
        targetPage: "doc",
        targetDocId: "access-control",
      },
      headerLinks: [
        { label: "值班手册", href: "#oncall" },
        { label: "发布日历", href: "#calendar" },
      ],
      footerCopyright: "AirPLM 内部知识平台 · 仅限授权成员访问",
      footerColumns: [
        {
          title: "核心空间",
          links: [
            { label: "快速开始与入职", page: "doc", docId: "quickstart" },
            {
              label: "发布与运行时运维",
              page: "doc",
              docId: "multi-site-runtime",
            },
            { label: "权限与安全矩阵", page: "doc", docId: "access-control" },
          ],
        },
        {
          title: "治理与接口",
          links: [
            { label: "内部 API 参考", page: "api" },
            { label: "常见问题 FAQ", page: "faq" },
            { label: "内容健康度标准", href: "#health" },
          ],
        },
      ],
      lightBrand: "#4338CA",
      darkBrand: "#818CF8",
      defaultHomeMode: "portal",
      defaultWidth: "standard",
    },

    "partner-portal": {
      id: "partner-portal",
      label: "合作伙伴门户",
      englishName: "Partner Portal",
      subtitle: "合作伙伴门户",
      tagline: "面向渠道方案商、ISV 集成伙伴的实施指引与联合交付手册",
      heroTitle: "AirPLM 解决方案与集成交付门户",
      heroSubtitle:
        "获取私有化部署拓扑、客户站点配置规范与开放接口文档，加速企业客户落地交付",
      announcement: {
        text: "2026 Q4 伙伴技术认证与多站点联合交付指南已上线",
        linkLabel: "立即查阅",
        targetPage: "doc",
        targetDocId: "multi-site-runtime",
      },
      headerLinks: [
        { label: "伙伴控制台", href: "#partner-console" },
        { label: "交付支持", href: "#delivery" },
      ],
      footerCopyright: "© 2026 AirPLM Partner Ecosystem. 合作支持中心",
      footerColumns: [
        {
          title: "交付指引",
          links: [
            { label: "客户环境初始化", page: "doc", docId: "quickstart" },
            {
              label: "多站点域名与入口配置",
              page: "doc",
              docId: "multi-site-runtime",
            },
            {
              label: "受限站点与 SSO 集成",
              page: "doc",
              docId: "access-control",
            },
          ],
        },
        {
          title: "生态集成",
          links: [
            { label: "开放 API 契约", page: "api" },
            { label: "常见实施问答", page: "faq" },
            { label: "生态技术支持", href: "#support" },
          ],
        },
      ],
      lightBrand: "#15614B",
      darkBrand: "#34D399",
      defaultHomeMode: "portal",
      defaultWidth: "standard",
    },

    blank: {
      id: "blank",
      label: "极简空白",
      englishName: "Blank Site",
      subtitle: "文档",
      tagline: "极致克制的纯文档阅读体验，默认推荐直达首篇文档",
      heroTitle: "AirPLM 文档",
      heroSubtitle: "产品架构、发布流程与接口参考文档索引",
      announcement: {
        text: "当前展示为极简阅读模式，可在顶部工具栏切换「直达首篇文档」或「门户首页」",
        linkLabel: "进入首篇文档",
        targetPage: "doc",
        targetDocId: "multi-site-runtime",
      },
      headerLinks: [{ label: "API 参考", href: "#api-jump", page: "api" }],
      footerCopyright: "AirPLM 文档站点",
      footerColumns: [
        {
          title: "目录",
          links: [
            {
              label: "配置多站点运行时",
              page: "doc",
              docId: "multi-site-runtime",
            },
            { label: "快速入门指南", page: "doc", docId: "quickstart" },
            { label: "常见问题 FAQ", page: "faq" },
            { label: "API 参考", page: "api" },
          ],
        },
      ],
      lightBrand: "#111827",
      darkBrand: "#F4F4F5",
      defaultHomeMode: "first-doc",
      defaultWidth: "standard",
    },
  };

  var HOME_CATEGORIES = [
    {
      id: "cat-getting-started",
      icon: "compass",
      title: "快速开始",
      summary: "了解组织、项目、空间与站点的核心边界，10 分钟完成首个站点发布",
      docCount: 6,
      targetDocId: "quickstart",
      links: [
        { label: "组织与空间结构说明", docId: "quickstart" },
        { label: "导入首个文档与素材", docId: "quickstart" },
      ],
    },
    {
      id: "cat-runtime",
      icon: "server",
      title: "发布与多站点运行时",
      summary:
        "配置无状态 SiteRenderer、自定义域名校验、不可变快照构建与零停机回滚",
      docCount: 8,
      targetDocId: "multi-site-runtime",
      links: [
        { label: "配置多站点运行时与受管入口", docId: "multi-site-runtime" },
        { label: "快照激活与历史制品回滚", docId: "multi-site-runtime" },
      ],
    },
    {
      id: "cat-access",
      icon: "shield",
      title: "权限与受限站点",
      summary: "四类默认角色、OIDC 单点登录、团队继承授权与私有站点零泄露隔离",
      docCount: 5,
      targetDocId: "access-control",
      links: [
        { label: "受限站点鉴权与同源登录", docId: "access-control" },
        { label: "角色继承与撤权即时生效", docId: "access-control" },
      ],
    },
  ];

  var PARTNER_SCENARIOS = [
    {
      tag: "私有化交付",
      title: "单集群托管客户多站点",
      description:
        "通过一个无状态 SiteRenderer 实例承接客户自定义域名与 /s/{slug} 子路径，实现秒级缓存失效与独立鉴权。",
      links: [
        {
          label: "配置多站点运行时与受管入口",
          page: "doc",
          docId: "multi-site-runtime",
        },
        {
          label: "域名入口状态管理 API",
          page: "api",
          apiId: "list-entrypoints",
        },
      ],
    },
    {
      tag: "企业身份对接",
      title: "OIDC 单点登录与受限知识库",
      description:
        "面向内网和合作伙伴生态接入现有身份提供商，确保未授权请求绝不泄露标题、计数或检索结果。",
      links: [
        {
          label: "受限站点鉴权与访问策略",
          page: "doc",
          docId: "access-control",
        },
        { label: "读者端隔离检索接口", page: "api", apiId: "reader-search" },
      ],
    },
    {
      tag: "自动化流水线",
      title: "CI/CD 触发快照构建与激活",
      description:
        "结合开放接口在产品发版后自动拉起 Publication V3 快照构建，并在零告警时安全切换线上版本。",
      links: [
        { label: "触发构建快照 API", page: "api", apiId: "create-publication" },
        { label: "快速入门指南", page: "doc", docId: "quickstart" },
      ],
    },
    {
      tag: "内容与资产规范",
      title: "KDoc 结构化编校与版本冻结",
      description:
        "理解草稿保存、修订审批、Snippet 绑定与素材版本锁定机制，保障合规行业客户可审计可回溯。",
      links: [
        { label: "核心架构与术语说明", page: "doc", docId: "quickstart" },
        {
          label: "激活与回滚发布接口",
          page: "api",
          apiId: "activate-publication",
        },
      ],
    },
  ];

  var NAV_TREE = [
    {
      id: "sec-start",
      label: "快速开始",
      items: [
        {
          id: "nav-quickstart",
          label: "快速入门指南",
          kind: "doc",
          docId: "quickstart",
          updatedAt: "2026-11-19",
          revision: "r9",
        },
      ],
    },
    {
      id: "sec-runtime",
      label: "发布与运行时",
      items: [
        {
          id: "nav-runtime",
          label: "配置多站点运行时与受管入口",
          kind: "doc",
          docId: "multi-site-runtime",
          updatedAt: "2026-11-23",
          revision: "r18",
          children: [
            {
              id: "nav-access",
              label: "受限站点鉴权与访问策略",
              kind: "doc",
              docId: "access-control",
              updatedAt: "2026-11-21",
              revision: "r14",
            },
          ],
        },
      ],
    },
    {
      id: "sec-ref",
      label: "参考与支持",
      items: [
        {
          id: "nav-api",
          label: "REST API 参考 (0.80.0)",
          kind: "api",
          apiId: "create-publication",
          updatedAt: "2026-11-23",
          revision: "v0.80",
        },
      ],
    },
  ];

  var RECENT_UPDATES = [
    {
      docId: "multi-site-runtime",
      title: "配置多站点运行时与受管入口",
      space: "基础设施与发布",
      revision: "r18",
      audience: "公开",
      updatedAt: "2026-11-23",
    },
    {
      docId: "access-control",
      title: "受限站点鉴权与访问策略",
      space: "安全与身份",
      revision: "r14",
      audience: "内部全员",
      updatedAt: "2026-11-21",
    },
    {
      docId: "quickstart",
      title: "快速入门指南",
      space: "产品基础",
      revision: "r9",
      audience: "公开",
      updatedAt: "2026-11-19",
    },
  ];

  var FAQS = [
    {
      id: "faq-build-vs-activate",
      category: "发布与版本",
      revision: "r6",
      updatedAt: "2026-11-23",
      relatedDocId: "quickstart",
      question: "保存文档草稿或批准修订后，线上站点会自动更新吗",
      answer:
        "不会。DocFabric 严格分离「内容编校」与「站点发布」。日常编辑保存在 WorkingCopy，审批固定精确 Revision；只有管理员触发快照构建并显式点击「激活」后，线上站点的 Active Publication 才会切换。",
    },
    {
      id: "faq-rollback",
      category: "发布与版本",
      revision: "r5",
      updatedAt: "2026-11-22",
      relatedDocId: "multi-site-runtime",
      question: "回滚站点版本会重新构建文档或覆盖最新草稿吗",
      answer:
        "不会。回滚直接复用历史上构建成功的不可变制品（SHA-256 校验），不触发重新构建，也不会修改作者工作区中的 WorkingCopy 草稿，切换在数十毫秒内完成。",
    },
    {
      id: "faq-custom-domain",
      category: "域名与运行时",
      revision: "r8",
      updatedAt: "2026-11-23",
      relatedDocId: "multi-site-runtime",
      question: "受管默认入口 /s/{slug} 和自定义域名可以同时使用吗",
      answer:
        "可以。每个站点可同时拥有受管默认地址与多个已验证自定义域名，并指定其中一条为主入口（Primary Entrypoint）。公开与受限站点均通过同一无状态多站点渲染器服务。",
    },
    {
      id: "faq-domain-release",
      category: "域名与运行时",
      revision: "r4",
      updatedAt: "2026-11-21",
      relatedDocId: "multi-site-runtime",
      question: "撤销入口和彻底释放入口有什么区别",
      answer:
        "撤销（revoke）会将入口移入历史记录并停止路由，后续仍可同一站点内还原（restore）；彻底释放（release）为不可逆终态，会解除目标地址独占，使其他站点可重新绑定该域名或路径。",
    },
    {
      id: "faq-restricted-cache",
      category: "安全与权限",
      revision: "r7",
      updatedAt: "2026-11-22",
      relatedDocId: "access-control",
      question: "受限站点的内容会被 CDN 或渲染节点缓存泄露给未登录用户吗",
      answer:
        "不会。受限站点所有页面响应强制携带 Cache-Control: no-store, private 与 Vary 头部，且不进入公共对象缓存；每次请求都会向 Knowledge Core 实时核验访问令牌与成员身份。",
    },
    {
      id: "faq-locale-fallback",
      category: "未分类",
      revision: "r3",
      updatedAt: "2026-11-19",
      relatedDocId: "quickstart",
      question: "某篇文档缺少目标语言已批准翻译时站点如何处理",
      answer:
        "默认策略为构建告警并隐藏缺失变体，避免向读者展示未翻译内容；站点管理员也可以在站点设置中显式开启「回退至默认语言」并标记未翻译提示。",
    },
  ];

  var DOCUMENTS = {
    "multi-site-runtime": {
      id: "multi-site-runtime",
      title: "配置多站点运行时与受管入口",
      space: "基础设施与发布",
      revision: "r18",
      audience: "公开",
      updatedAt: "2026-11-23",
      readMinutes: 6,
      summary:
        "了解如何注册组织级无状态 SiteRenderer 实例、绑定站点域名与默认路径，并实现发布激活与历史回滚的秒级生效。",
      headings: [
        { id: "architecture-overview", text: "运行时拓扑与职责边界", level: 2 },
        { id: "register-runtime", text: "注册组织级站点渲染器", level: 2 },
        { id: "deployment-modes", text: "三种部署形态配置示例", level: 3 },
        {
          id: "entrypoint-lifecycle",
          text: "域名与入口生命周期管理",
          level: 2,
        },
        {
          id: "cache-and-invalidation",
          text: "不可变缓存与失效推送机制",
          level: 2,
        },
        { id: "runtime-parameters", text: "核心环境变量与阈值参考", level: 3 },
      ],
      sections: [
        {
          id: "architecture-overview",
          level: 2,
          title: "运行时拓扑与职责边界",
          blocks: [
            {
              type: "paragraph",
              text: "DocFabric 采用「Knowledge Core + 无状态多站点渲染器（SiteRenderer）」分离架构。渲染节点本身不直连业务 PostgreSQL 数据库，而是通过内部校验密钥向 Core 解析路由归属，并从对象存储拉取不可变快照制品进行高性能页面渲染。",
            },
            {
              type: "callout",
              tone: "info",
              title: "架构不变量说明",
              text: "单个 SiteRenderer 进程可同时托管同一组织下的多个公开站点与受限站点。公开站点生成静态物化缓存并支持 ETag 协商，受限站点则保持零共享缓存与逐请求实时鉴权。",
            },
            {
              type: "figure",
              id: "fig-runtime-topology",
              title: "AirPLM 多站点发布与运行时请求拓扑图",
              caption:
                "点击架构图可放大查看完整调用链路（支持 Esc 退出并恢复焦点）",
              svgKind: "topology",
            },
          ],
        },
        {
          id: "register-runtime",
          level: 2,
          title: "注册组织级站点渲染器",
          blocks: [
            {
              type: "paragraph",
              text: "在为站点分配访问入口前，组织管理员需要在「组织设置 → 站点渲染器」中登记至少一个运行实例。登记过程会校验内部探活地址与共享失效密钥。",
            },
            {
              type: "steps",
              items: [
                {
                  title: "生成内部渲染密钥",
                  body: "使用服务端 CLI 子命令 docfabric-server gen-secret 生成至少 16 字节的高熵共享密钥，分别注入 Core 与 SiteRenderer 环境变量。",
                },
                {
                  title: "启动无状态渲染服务",
                  body: "配置 DOCFABRIC_CORE_URL 与 DOCFABRIC_RENDERER_SECRET 后启动服务，确认 GET /_healthz 返回 HTTP 200。",
                },
                {
                  title: "在控制台绑定并探活",
                  body: "填写渲染器内网通信地址与对外基地址后提交创建；Knowledge Core 会在服务端执行 SSRF 防护校验并主动发起探活请求。",
                },
              ],
            },
            {
              type: "excerpt",
              id: "excerpt-security-note",
              label: "受限站点渲染安全基线（摘录自 安全与访问策略 r14）",
              targetTitle: "受限站点鉴权与访问策略",
              targetRevision: "r14",
              targetLocale: "zh-CN",
              targetDocId: "access-control",
              quote:
                "受限站点响应头必须始终包含 Cache-Control: no-store, private 与 Vary: Cookie, Authorization；任何未携带有效会话凭证的请求只能收到 401 登录引导页，不得返回文档标题、目录数量或搜索计数。",
            },
          ],
        },
        {
          id: "deployment-modes",
          level: 3,
          title: "三种部署形态配置示例",
          blocks: [
            {
              type: "paragraph",
              text: "根据团队基础设施偏好，SiteRenderer 支持 Docker Compose 本地编排、Kubernetes 多副本水平扩展以及面向 CDN 的单站点静态导出模式：",
            },
            {
              type: "tabs",
              id: "deploy-tabs",
              tabs: [
                {
                  id: "compose",
                  label: "Docker Compose",
                  lang: "yaml",
                  filename: "docker-compose.yml",
                  code: [
                    "services:",
                    "  site-renderer:",
                    "    image: ghcr.io/airplm/site-renderer:0.80.0",
                    "    environment:",
                    "      DOCFABRIC_RENDERER_MODE: multi-site",
                    "      DOCFABRIC_CORE_URL: http://core-server:8080",
                    "      DOCFABRIC_RENDERER_SECRET: ${RENDERER_SECRET}",
                    "      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: '3000'",
                    "    ports:",
                    "      - '4321:4321'",
                    "    healthcheck:",
                    "      test: ['CMD', 'curl', '-fsS', 'http://127.0.0.1:4321/_healthz']",
                  ].join("\n"),
                },
                {
                  id: "k8s",
                  label: "TypeScript SDK",
                  lang: "ts",
                  filename: "register-runtime.ts",
                  code: [
                    "import { createCoreClient } from '@docfabric/core-client';",
                    "",
                    "const client = createCoreClient({ baseUrl: process.env.CORE_URL! });",
                    "",
                    "export async function registerSiteRuntime(orgId: string) {",
                    "  const runtime = await client.createSiteRuntime(orgId, {",
                    "    name: 'prod-cn-east-01',",
                    "    internalUrl: 'http://site-renderer.internal:4321',",
                    "    publicBaseUrl: 'https://docs.airplm.example.com',",
                    "    sharedSecret: process.env.RENDERER_SECRET!,",
                    "  });",
                    "  return runtime.runtimeId;",
                    "}",
                  ].join("\n"),
                },
                {
                  id: "export",
                  label: "静态导出 CLI",
                  lang: "bash",
                  filename: "export-static.sh",
                  code: [
                    "# 单站点全量静态 SSG 导出（适用于托管在 CDN 或对象存储）",
                    "export DOCFABRIC_RENDERER_MODE=export",
                    "export DOCFABRIC_SITE_ID=site_01j8k2m9",
                    "export DOCFABRIC_CORE_URL=https://api.airplm.example.com",
                    "",
                    "pnpm --filter @docfabric/site-renderer build",
                    "# 输出目录可直接同步至 CDN 源站",
                    "ls -lh apps/site-renderer/dist/",
                  ].join("\n"),
                },
              ],
            },
          ],
        },
        {
          id: "entrypoint-lifecycle",
          level: 2,
          title: "域名与入口生命周期管理",
          blocks: [
            {
              type: "paragraph",
              text: "站点创建后默认获得受管子路径入口 /s/{slug}，随后可绑定自定义一级或二级域名。所有入口共享清晰的单向状态机与可审计的撤销释放机制：",
            },
            {
              type: "callout",
              tone: "warning",
              title: "域名释放为不可逆终态",
              text: "已撤销（revoked）的历史入口支持还原为可用状态；但一旦执行「彻底释放（release）」并二次确认目标地址后，该域名或路径绑定权将立即解绑且不可恢复，其余站点可按正常规则重新登记。",
            },
            {
              type: "paragraph",
              text: "对于自定义域名，管理员需在 DNS 服务商处添加一条 TXT 验证记录（前缀 _docfabric-verify），随后点击「验证归属」即可启用流量路由并将其设为主入口。",
            },
          ],
        },
        {
          id: "cache-and-invalidation",
          level: 2,
          title: "不可变缓存与失效推送机制",
          blocks: [
            {
              type: "paragraph",
              text: "每次构建生成的 Publication 制品都会附带唯一 buildId 与内容摘要。当管理员点击「激活新版本」「回滚至历史版本」或「停用站点」时，Core 会向关联的渲染器推送签名失效信号 /_internal/invalidate。",
            },
            {
              type: "paragraph",
              text: "收到失效事件后，SiteRenderer 会立即清除本地短期路由解析缓存（默认 3 秒 TTL），在下一次请求时瞬间切换至目标 buildId 对应的物化目录，全程无需重启服务进程，典型切换延迟低于 30 毫秒。",
            },
          ],
        },
        {
          id: "runtime-parameters",
          level: 3,
          title: "核心环境变量与阈值参考",
          blocks: [
            {
              type: "paragraph",
              text: "下表列出多站点渲染运行时在生产环境中最常用的配置参数及其合法区间：",
            },
            {
              type: "table",
              headers: ["变量名", "默认值", "允许范围 / 格式", "说明"],
              rows: [
                [
                  "DOCFABRIC_RENDERER_MODE",
                  "multi-site",
                  "multi-site | export | fixture",
                  "决定服务端动态路由或静态构建模式",
                ],
                [
                  "DOCFABRIC_RENDERER_RESOLVE_TTL_MS",
                  "3000",
                  "2000 – 5000 ms",
                  "主机与路径解析的短时内存缓存窗口",
                ],
                [
                  "DOCFABRIC_RENDERER_SECRET",
                  "必填",
                  "长度 ≥ 16 字符",
                  "Core 与渲染器间双向签名校验密钥",
                ],
                [
                  "DOCFABRIC_ALLOW_LOOPBACK",
                  "false",
                  "true | false",
                  "生产环境强制 false 以防 SSRF 探测内网",
                ],
              ],
            },
          ],
        },
      ],
      prev: { label: "快速入门指南", docId: "quickstart" },
      next: { label: "受限站点鉴权与访问策略", docId: "access-control" },
    },

    quickstart: {
      id: "quickstart",
      title: "快速入门指南",
      space: "产品基础",
      revision: "r9",
      audience: "公开",
      updatedAt: "2026-11-19",
      readMinutes: 4,
      summary:
        "从零创建项目空间、编写 KDoc 结构化文档并完成首次多站点快照构建与上线。",
      headings: [
        { id: "core-concepts", text: "核心领域概念速览", level: 2 },
        { id: "create-first-site", text: "创建并发布你的第一个站点", level: 2 },
        { id: "verify-publication", text: "验证线上地址与搜索索引", level: 2 },
      ],
      sections: [
        {
          id: "core-concepts",
          level: 2,
          title: "核心领域概念速览",
          blocks: [
            {
              type: "paragraph",
              text: "在 DocFabric 中，内容组织（Space）与发布渠道（Site）完全解耦。一个 Space 负责维护文档目录树与作者编校权限；一个 Site 可以从多个 Space 选取子树或文档来源，并独立配置主题模板、语言回退策略和访问边界。",
            },
            {
              type: "callout",
              tone: "info",
              title: "为什么分离编校状态与发布状态",
              text: "编辑者可以随时保存工作草稿（WorkingCopy）甚至提交审阅，而不用担心未完成的内容提前暴露到线上帮助中心。",
            },
          ],
        },
        {
          id: "create-first-site",
          level: 2,
          title: "创建并发布你的第一个站点",
          blocks: [
            {
              type: "steps",
              items: [
                {
                  title: "初始化空间与文档树",
                  body: "在项目左侧「内容空间」下创建目录与文档，使用块级编辑器插入标题、代码块、素材图片或复用片段（Snippet）。",
                },
                {
                  title: "提交并批准精确修订",
                  body: "完成内容编写后点击「提交审核」，由审核者确认生成不可变 Revision，作为站点快照的稳定输入源。",
                },
                {
                  title: "选择模板与内容来源",
                  body: "新建站点时选择适合的模板骨架，在「内容来源」中添加空间子树或 FAQ 分类，并在「主题与模板」中调整品牌色与外观配置。",
                },
              ],
            },
            {
              type: "code",
              lang: "bash",
              filename: "trigger-build.sh",
              code: [
                "# 通过命令行或开放接口快速触发一次候选快照构建",
                "curl -X POST https://api.airplm.example.com/api/v1/sites/site_help/publications \\",
                "  -H 'Authorization: Bearer <token>' \\",
                "  -H 'Idempotency-Key: build-20261124-01' \\",
                "  -H 'Content-Type: application/json' \\",
                "  -d '{\"autoActivateOnClean\": true}'",
              ].join("\n"),
            },
          ],
        },
        {
          id: "verify-publication",
          level: 2,
          title: "验证线上地址与搜索索引",
          blocks: [
            {
              type: "paragraph",
              text: "构建并激活成功后，Outbox Worker 会自动将当前 Active Publication 投影至读者端独立搜索索引。点击站点顶部的「访问真实站点」即可在新标签页中打开并测试全文检索。",
            },
          ],
        },
      ],
      prev: null,
      next: {
        label: "配置多站点运行时与受管入口",
        docId: "multi-site-runtime",
      },
    },

    "access-control": {
      id: "access-control",
      title: "受限站点鉴权与访问策略",
      space: "安全与身份",
      revision: "r14",
      audience: "内部全员",
      updatedAt: "2026-11-21",
      readMinutes: 5,
      summary:
        "说明受限站点（Restricted Site）如何结合 OIDC 单点登录、本地账户与同源网关实现零泄露访问隔离。",
      headings: [
        {
          id: "audience-vs-access",
          text: "受众标签与真实鉴权的边界",
          level: 2,
        },
        { id: "same-origin-login", text: "受限站点同源登录流程", level: 2 },
        { id: "search-isolation", text: "双索引物理隔离原则", level: 2 },
      ],
      sections: [
        {
          id: "audience-vs-access",
          level: 2,
          title: "受众标签与真实鉴权的边界",
          blocks: [
            {
              type: "paragraph",
              text: "文档或 FAQ 上的 Audience 属性（Public / Partner / Internal）仅是内容分类标注，不具备强制访问拦截能力。当公开站点误将非 Public 来源纳入构建清单时，系统会触发风险告警并要求管理员显式确认。",
            },
            {
              type: "callout",
              tone: "warning",
              title: "真正的访问壁垒由 Site 访问模式控制",
              text: "需要限制访问的内部手册或客户专属门户，必须将站点的访问模式设为 Restricted 并绑定授权团队或成员范围。",
            },
          ],
        },
        {
          id: "same-origin-login",
          level: 2,
          title: "受限站点同源登录流程",
          blocks: [
            {
              type: "paragraph",
              text: "当未登录读者访问受限站点时，SiteRenderer 拦截请求并返回无内容泄露的 HTTP 401 引导页，同时支持组织 OIDC 单点登录与本地账号/邮箱双入口登录。认证成功后会话 Cookie 回种到当前站点域与挂载前缀。",
            },
            {
              type: "code",
              lang: "json",
              filename: "access-policy.json",
              code: [
                "{",
                '  "siteId": "site_internal_kb",',
                '  "accessMode": "restricted",',
                '  "allowOidc": true,',
                '  "allowLocalAccount": true,',
                '  "grantedTeams": ["team_engineering", "team_product"],',
                '  "responseHeaders": {',
                '    "cacheControl": "no-store, private",',
                '    "vary": "Cookie, Authorization"',
                "  }",
                "}",
              ].join("\n"),
            },
          ],
        },
        {
          id: "search-isolation",
          level: 2,
          title: "双索引物理隔离原则",
          blocks: [
            {
              type: "paragraph",
              text: "管理端搜索索引包含草稿与审核中内容，严格按用户 Space 权限过滤；读者端搜索索引仅同步每个站点已激活的 Publication 快照，浏览器不直接访问 Meilisearch，所有检索请求一律经同源 /_gateway/search 代理并校验用户身份。",
            },
          ],
        },
      ],
      prev: {
        label: "配置多站点运行时与受管入口",
        docId: "multi-site-runtime",
      },
      next: null,
    },
  };

  var API_ENDPOINTS = [
    {
      id: "create-publication",
      method: "POST",
      path: "/api/v1/sites/{siteId}/publications",
      tag: "发布管理",
      summary: "触发站点快照构建",
      description:
        "根据站点当前的导航结构、内容来源（文档、FAQ、API 定义与模板主题），生成一份不可变的 Publication V3 候选快照并入队构建。",
      auth: "Bearer Token · 项目管理员 / 站点负责人",
      idempotent: true,
      params: [
        {
          name: "siteId",
          in: "path",
          type: "string",
          required: true,
          desc: "目标站点短 ID 或标准标识（如 site_help）",
        },
        {
          name: "Idempotency-Key",
          in: "header",
          type: "string",
          required: true,
          desc: "幂等请求键，避免并发重复触发构建任务",
        },
        {
          name: "autoActivateOnClean",
          in: "body",
          type: "boolean",
          required: false,
          desc: "构建零告警时是否自动将新快照激活为线上版本（默认 false）",
        },
      ],
      responseSchema: [
        {
          field: "publicationId",
          type: "string",
          desc: "新创建的不可变快照 ID",
        },
        {
          field: "buildNumber",
          type: "integer",
          desc: "站点维度单调递增业务序号",
        },
        {
          field: "status",
          type: '"queued" | "building" | "ready"',
          desc: "构建任务当前状态",
        },
        {
          field: "warningCount",
          type: "integer",
          desc: "语言缺失、悬空链接或摘录诊断告警计数",
        },
      ],
      examples: {
        curl: [
          "curl -X POST https://api.airplm.example.com/api/v1/sites/site_help/publications \\",
          "  -H 'Authorization: Bearer df_pat_98a2f1c0' \\",
          "  -H 'Idempotency-Key: pub-build-20261124-001' \\",
          "  -H 'Content-Type: application/json' \\",
          "  -d '{",
          '    "autoActivateOnClean": true,',
          '    "confirmAudienceRisk": false',
          "  }'",
        ].join("\n"),
        ts: [
          "const res = await coreClient.createPublication('site_help', {",
          "  idempotencyKey: 'pub-build-20261124-001',",
          "  body: {",
          "    autoActivateOnClean: true,",
          "    confirmAudienceRisk: false,",
          "  },",
          "});",
          "console.log(res.publicationId, res.status);",
        ].join("\n"),
        go: [
          'resp, err := client.CreatePublicationWithResponse(ctx, "site_help",',
          '  &coreapi.CreatePublicationParams{IdempotencyKey: "pub-build-20261124-001"},',
          "  coreapi.CreatePublicationRequest{",
          "    AutoActivateOnClean: ptr(true),",
          "  },",
          ")",
        ].join("\n"),
      },
      responseJson: [
        "{",
        '  "publicationId": "pub_01jdg9k42m",',
        '  "siteId": "site_help",',
        '  "buildNumber": 42,',
        '  "schemaVersion": 3,',
        '  "status": "queued",',
        '  "warningCount": 0,',
        '  "createdAt": "2026-11-24T05:12:08Z"',
        "}",
      ].join("\n"),
    },
    {
      id: "activate-publication",
      method: "POST",
      path: "/api/v1/sites/{siteId}/publications/{publicationId}/activate",
      tag: "发布管理",
      summary: "激活或回滚指定快照",
      description:
        "原子切换站点的 Active Publication 指针，并异步向所有绑定的 SiteRenderer 推送缓存失效信号。用于新版本发布及历史成功快照秒级回滚。",
      auth: "Bearer Token · 项目管理员 / 站点负责人",
      idempotent: true,
      params: [
        {
          name: "siteId",
          in: "path",
          type: "string",
          required: true,
          desc: "目标站点标识",
        },
        {
          name: "publicationId",
          in: "path",
          type: "string",
          required: true,
          desc: "状态为 ready 且制品完整的快照 ID",
        },
        {
          name: "If-Match",
          in: "header",
          type: "string",
          required: true,
          desc: "强 ETag 并发校验令牌，防止覆盖他人并发切换",
        },
      ],
      responseSchema: [
        {
          field: "activePublicationId",
          type: "string",
          desc: "当前已激活的快照 ID",
        },
        {
          field: "artifactSha256",
          type: "string",
          desc: "不可变制品 SHA-256 摘要",
        },
        {
          field: "invalidatedRuntimes",
          type: "integer",
          desc: "已推送失效通知的渲染节点数",
        },
      ],
      examples: {
        curl: [
          "curl -X POST https://api.airplm.example.com/api/v1/sites/site_help/publications/pub_01jdg9k42m/activate \\",
          "  -H 'Authorization: Bearer df_pat_98a2f1c0' \\",
          "  -H 'If-Match: \"v42-9a1b0c\"'",
        ].join("\n"),
        ts: [
          "const result = await coreClient.activatePublication(",
          "  'site_help',",
          "  'pub_01jdg9k42m',",
          "  { ifMatch: '\"v42-9a1b0c\"' }",
          ");",
        ].join("\n"),
        go: [
          "resp, err := client.ActivatePublicationWithResponse(",
          '  ctx, "site_help", "pub_01jdg9k42m",',
          '  &coreapi.ActivatePublicationParams{IfMatch: "\\"v42-9a1b0c\\""},',
          ")",
        ].join("\n"),
      },
      responseJson: [
        "{",
        '  "siteId": "site_help",',
        '  "activePublicationId": "pub_01jdg9k42m",',
        '  "artifactSha256": "7f83b1657ff1fc53b92dc18148a1d65dfc2d4b1f",',
        '  "invalidatedRuntimes": 2,',
        '  "activatedAt": "2026-11-24T05:13:19Z"',
        "}",
      ].join("\n"),
    },
    {
      id: "list-entrypoints",
      method: "GET",
      path: "/api/v1/sites/{siteId}/entrypoints",
      tag: "域名与入口",
      summary: "查询站点访问入口列表",
      description:
        "返回站点的受管默认路径入口与全部自定义域名入口，包含归属验证状态、主入口标记以及已撤销/已释放生命周期历史。",
      auth: "Bearer Token · 项目成员及以上",
      idempotent: true,
      params: [
        {
          name: "siteId",
          in: "path",
          type: "string",
          required: true,
          desc: "目标站点标识",
        },
        {
          name: "includeRetired",
          in: "query",
          type: "boolean",
          required: false,
          desc: "是否包含 revoked 与 released 历史入口记录",
        },
      ],
      responseSchema: [
        { field: "items[]", type: "SiteEntrypoint[]", desc: "入口列表" },
        {
          field: "items[].kind",
          type: '"managed_default" | "custom_domain" | "external"',
          desc: "入口类型",
        },
        {
          field: "items[].status",
          type: '"active" | "pending_verify" | "revoked" | "released"',
          desc: "当前生命周期状态",
        },
        {
          field: "items[].isPrimary",
          type: "boolean",
          desc: "是否作为主访问地址",
        },
      ],
      examples: {
        curl: [
          "curl 'https://api.airplm.example.com/api/v1/sites/site_help/entrypoints?includeRetired=true' \\",
          "  -H 'Authorization: Bearer df_pat_98a2f1c0'",
        ].join("\n"),
        ts: [
          "const { items } = await coreClient.listSiteEntrypoints('site_help', {",
          "  includeRetired: true,",
          "});",
        ].join("\n"),
        go: [
          'resp, err := client.ListSiteEntrypointsWithResponse(ctx, "site_help",',
          "  &coreapi.ListSiteEntrypointsParams{IncludeRetired: ptr(true)},",
          ")",
        ].join("\n"),
      },
      responseJson: [
        "{",
        '  "items": [',
        "    {",
        '      "entrypointId": "ep_01hxy92a",',
        '      "kind": "custom_domain",',
        '      "host": "help.airplm.example.com",',
        '      "basePath": "/",',
        '      "status": "active",',
        '      "isPrimary": true',
        "    }",
        "  ]",
        "}",
      ].join("\n"),
    },
    {
      id: "reader-search",
      method: "GET",
      path: "/_gateway/search",
      tag: "读者检索",
      summary: "同源读者端隔离检索",
      description:
        "由 SiteRenderer 同源网关代理转发，仅查询当前站点已激活 Publication 投影；受限站点自动透传用户会话凭证，未授权请求返回 401。",
      auth: "公开站点免鉴权 / 受限站点需会话 Cookie",
      idempotent: true,
      params: [
        {
          name: "q",
          in: "query",
          type: "string",
          required: true,
          desc: "检索关键词（支持中文分词与英文前缀匹配）",
        },
        {
          name: "locale",
          in: "query",
          type: "string",
          required: false,
          desc: "目标语言代码（如 zh-CN、en）",
        },
        {
          name: "kind",
          in: "query",
          type: "string",
          required: false,
          desc: "内容类型过滤：document | faq | api",
        },
      ],
      responseSchema: [
        {
          field: "hits[]",
          type: "ReaderSearchHit[]",
          desc: "命中的已发布条目列表",
        },
        { field: "total", type: "integer", desc: "匹配总条目数" },
        {
          field: "publicationId",
          type: "string",
          desc: "本次检索对应的快照版本 ID",
        },
      ],
      examples: {
        curl: [
          "curl 'https://help.airplm.example.com/_gateway/search?q=多站点&locale=zh-CN'",
        ].join("\n"),
        ts: [
          "const res = await fetch('/_gateway/search?q=' + encodeURIComponent('多站点'));",
          "const data = await res.json();",
        ].join("\n"),
        go: [
          "req, _ := http.NewRequestWithContext(ctx, http.MethodGet,",
          '  "https://help.airplm.example.com/_gateway/search?q=multi-site", nil)',
        ].join("\n"),
      },
      responseJson: [
        "{",
        '  "publicationId": "pub_01jdg9k42m",',
        '  "total": 2,',
        '  "hits": [',
        "    {",
        '      "kind": "document",',
        '      "title": "配置多站点运行时与受管入口",',
        '      "route": "/zh-CN/multi-site-runtime"',
        "    }",
        "  ]",
        "}",
      ].join("\n"),
    },
  ];

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /**
   * 纯离线轻量词法高亮器（支持 ts / js / go / json / yaml / bash）
   * 单遍扫描，不重复包裹已转义标签。
   */
  function highlightCode(code, lang) {
    var normalized = (lang || "text").toLowerCase();
    var lines = String(code || "").split("\n");
    var kwSet = {
      import: 1,
      from: 1,
      export: 1,
      async: 1,
      await: 1,
      function: 1,
      const: 1,
      let: 1,
      return: 1,
      if: 1,
      else: 1,
      true: 1,
      false: 1,
      null: 1,
      func: 1,
      err: 1,
      nil: 1,
      package: 1,
      type: 1,
      struct: 1,
      services: 1,
      environment: 1,
      ports: 1,
      healthcheck: 1,
    };

    var tokenRe =
      /(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_-]*\b|[{}()[\].,:;=?+\-*/\\|&<>]+)/g;

    return lines
      .map(function (line) {
        if (!line) return "";
        var out = "";
        var last = 0;
        tokenRe.lastIndex = 0;
        var match;
        while ((match = tokenRe.exec(line)) !== null) {
          if (match.index > last) {
            out += escapeHtml(line.slice(last, match.index));
          }
          var tok = match[0];
          var nextChar = line[match.index + tok.length] || "";
          if (
            (tok[0] === "#" &&
              (normalized === "bash" || normalized === "yaml")) ||
            tok.slice(0, 2) === "//"
          ) {
            out += '<span class="tok-com">' + escapeHtml(tok) + "</span>";
          } else if (tok[0] === '"' || tok[0] === "'") {
            if (
              normalized === "json" &&
              /^\s*:/.test(line.slice(match.index + tok.length))
            ) {
              out += '<span class="tok-key">' + escapeHtml(tok) + "</span>";
            } else {
              out += '<span class="tok-str">' + escapeHtml(tok) + "</span>";
            }
          } else if (/^\d/.test(tok)) {
            out += '<span class="tok-num">' + escapeHtml(tok) + "</span>";
          } else if (/^[A-Za-z_]/.test(tok)) {
            if (normalized === "yaml" && nextChar === ":") {
              out += '<span class="tok-key">' + escapeHtml(tok) + "</span>";
            } else if (kwSet[tok]) {
              out += '<span class="tok-kw">' + escapeHtml(tok) + "</span>";
            } else if (nextChar === "(") {
              out += '<span class="tok-fn">' + escapeHtml(tok) + "</span>";
            } else {
              out += escapeHtml(tok);
            }
          } else {
            out += '<span class="tok-pun">' + escapeHtml(tok) + "</span>";
          }
          last = match.index + tok.length;
        }
        if (last < line.length) {
          out += escapeHtml(line.slice(last));
        }
        return out;
      })
      .join("\n");
  }

  global.DocFabricProto = global.DocFabricProto || {};
  global.DocFabricProto.data = {
    TEMPLATES: TEMPLATES,
    HOME_CATEGORIES: HOME_CATEGORIES,
    PARTNER_SCENARIOS: PARTNER_SCENARIOS,
    NAV_TREE: NAV_TREE,
    RECENT_UPDATES: RECENT_UPDATES,
    FAQS: FAQS,
    DOCUMENTS: DOCUMENTS,
    API_ENDPOINTS: API_ENDPOINTS,
    highlightCode: highlightCode,
    escapeHtml: escapeHtml,
  };
})(window);
