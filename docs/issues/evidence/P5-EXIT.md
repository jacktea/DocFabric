# P5-EXIT — Phase 5 FAQ 联合退出证据

- Owner：Codex。执行日期：2026-11-07（Asia/Shanghai）。
- 仓库：`/Users/xiaogang/github/jacktea/DocFabric`，`codex/phase-5-faq`，HEAD `e9c1193b608a81be54affeaeab491232c09249a9`，包含未提交的 P5-T004 / P5-T005 关闭点。
- 依赖：P4-EXIT、P5-T001～T005 均为 Done，复核各项 Issue、证据、命令台账和自审。设计对照使用 2026-10-17 冻结决定、FAQ 管理/阅读/搜索选定稿及状态矩阵。
- 执行：将 2,245 个已跟踪和非忽略未跟踪文件复制到 `/private/tmp/docfabric-p5-exit-skayezas/source`，包含前置交付的未提交内容。使用 Go 1.25.5、Node 24.12.0、pnpm 10.27.0 和一次性 PostgreSQL、RustFS、Meilisearch 实例。各脚本动态分配端口。原工作区服务和历史截图、报告保留。
- 范围校验：[固定审计](P5-EXIT-audit.mjs) 核对 2,242 个保护路径的 SHA-256 清单，包括 31 份迁移，及原注册表其它行、其它 Gate、历史 STATUS。业务源码与正式契约在原工作区保持字节一致。Gate 输出使用 `P5-EXIT-*`。

## 退出判定

| 标准 | 结果 | 现场证据 |
| --- | --- | --- |
| 1. Project FAQ 分类、编辑保存、精确编校、文档引用 | **Pass** | `TestFaqIntegration`、`TestFaqClassificationIntegration` 复验 0..N 普通分类/未分类、Project 隔离、归档与权限、普通保存零 Revision、精确提审/审核目标、缺失与无权文档引用。真实管理端覆盖 401/空/加载/传输失败与重试、新建、保存持久化、分类与关联文档、精确批准、404/403、键盘与 768px。真实竞争请求触发 412 `FAQ_CONFLICT`，浏览器保留本地文字并按最新 ETag 重存。[集成日志](logs/P5-EXIT/pnpm-core-integration.log) · [管理走查](P5-EXIT-admin-report.json) · [冲突](screenshots/P5-EXIT-admin-save-conflict.png) |
| 2. 独立 FAQ 来源、分类页和检索同版、管理与读者隔离 | **Pass** | 真实管理 UI 选择并保存 FAQ 分类来源，解析显示独立 FAQ 计数。真实 Worker 固定并打包 FAQ Revision/Payload，显式激活后 FAQ 页过滤 Guides 1 / 全部 3，搜索 hit 的 revision/route 与同一 manifest 一致，分类 facet 等于过滤总量。管理真实索引命中未批准 WorkingCopy，读者命中 0，非成员无标题或计数。第二次激活、回滚和停用时，公开 head/资源与搜索分别切换到新版本、恢复首版或返回 404。未知/无 head/受限同形 404，Meili 暂停 503 并恢复，拒绝形态由真实 HTTP 断言校验。[来源走查](P5-EXIT-admin-sources-report.json) · [读者 FAQ 走查](P5-EXIT-reader-faq-report.json) · [集成日志](logs/P5-EXIT/pnpm-core-integration.log) |
| 3. 旧 Publication 与草稿隔离，文档闭环维持 | **Pass** | `TestFaqPublicationIntegration` 在后续编辑、批准、二次激活、回滚和归档分类时比对原 snapshot、payload 与制品字节，回滚复用原制品。真实文档闭环覆盖保存→精确批准→快照→构建/激活→两侧检索→二次激活→回滚→权限撤回/重建→停用，并在浏览器打开首个文档命中。[集成日志](logs/P5-EXIT/pnpm-core-integration.log) · [文档闭环](logs/P5-EXIT/search-joint-core-rerun.log) · [768px](screenshots/P5-EXIT-document-search-responsive-768.png) |

## 命令与计数

- [命令台账](P5-EXIT-commands.json) 记录每次命令的实际 cwd、起止时间、退出码与独立日志。
- 根六项、四项 smoke、`core:integration`、`go test ./...`、两项独立合同脚本及三项 FAQ 浏览器脚本均有现场 exit 0。Go 全量测试在 `backend/` 执行。
- 现场合同与数据库基线为 OpenAPI **0.35.0 / 109 操作 / 70 路径**，348 合同案例、833 协议案例、31 份迁移、85 张表、38 个变更触发器和 38 类变更来源。搜索投影矩阵 29 项（管理 15 / 读者 14），浏览器包扫描零违规。
- 联合集成校验 **2,242 个真实 HTTP 响应 / 109 个操作 / 971 组事件及配对审计**，覆盖 38 来源和 49 写操作，含 88 份 Publication manifest、110 条发布联合响应和 66 条搜索联合响应。
- FAQ 真实读者走查 **22 PASS / 27 次契约交换 / 8 张截图**，真实管理补充走查 **16 PASS / 140 次契约交换**，含真实 412；真实管理来源走查 **15 PASS / 144 次契约交换**。管理搜索 fixture **5 PASS** 只证明浏览器接线。权限、索引和隔离以真实 HTTP、Core 与 Meili 的结果判定。

- [当前合同的文档搜索复跑](logs/P5-EXIT/reader-search-query-current-contract.log) **16 PASS**。覆盖分页、语言 facet、head 滞后/回滚、503 恢复、拒绝无字段泄露、计数口径及读者浏览器 [空态](screenshots/P5-EXIT-reader-document-empty.png) / [错误重试](screenshots/P5-EXIT-reader-document-error.png) / [768px](screenshots/P5-EXIT-reader-document-responsive-768.png)。

## 首轮失败和证据边界

- 隔离目录从源码和依赖链接起步。根脚本先进入应用包，首轮 lint/build 找不到 workspace 声明，test 找不到 workspace `dist`，前端走查也缺对应产物。先运行 `pnpm -r --filter "./packages/*" run build`，再根构建及复跑。保留首轮退出码和日志。
- [管理补充走查](P5-EXIT-admin-browser.mjs) 的首轮选错重试按钮名称，改用真实「重试加载」后通过。加载/传输失败由浏览器拦截制造，重试和竞争保存由真实 Core 响应。演示环境屏蔽了远程字体，管理截图可见部分图标的文本回退。
- 额外复跑冻结的 P4 文档搜索剧本时，旧断言期待只有 `kinds.document`，当前响应按 0.35.0 增加 `kinds.faq: 0` 和空 `faqCategories`。保留 [原失败](logs/P5-EXIT/reader-search-query-core.log)，以 [Gate 走查脚本](P5-EXIT-reader-browser.mjs) 仅在隔离副本更新两条预期，继续按完整形状校验。原剧本、合同及产品代码保持原字节。
- 活动 head 的切换以 Core 公开 head/资源及检索验证。Astro 对选定 head 执行远程静态导出，浏览器覆盖该次导出的页面。已导出文件随线上切换/停用的分发与撤回未在本 Gate 实测。
- 自审覆盖本地 Chromium 与当前真实栈。非 Chromium、屏幕阅读器、真实受限站点登录及线上部署未实测。
