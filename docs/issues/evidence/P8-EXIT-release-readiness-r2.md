# P8-EXIT V1 发布就绪复判 r2

- 2026-11-17（Asia/Shanghai）登记 **Review / self_review_pending**，Owner Codex。
- 冻结候选 `codex/phase-7-internal-knowledge-access@3a644e8a6d29431dd7162282d632c9c728d1a04e`。P2-T052 联合验收提交 `03452226362850718b8a7226264cb0b9aa607a47` 是候选祖先，自审提交即候选 HEAD。
- 前置已核对为 Done / self_review_passed，P5-EXIT、P6-EXIT r4、P7-EXIT r2、P8-T001～T006、P3-T019、P2-T052。上轮复核证据与本地退出判定见 [上轮复核](P8-EXIT-release-readiness.md) 和 [P8 本地退出](P8-EXIT.md)。
- 开工暂存区为空。已有修改包括 `STATUS.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`、`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md`。未跟踪 `docs/issues/evidence/document-links-planning-check.py`、`docs/issues/evidence/document-links-planning.md`、`docs/issues/handoffs/P2-T047-next-session.md`。

## 判定

**候选 V1 未就绪。** 干净安装后的仓库 CI 检查失败。Analytics 的 UTC 日界测试、Developer Portal 的公开制品标识断言与素材目录零原件读取断言均在本轮复现失败。P8-EXIT 三项本地退出标准及对应历史证据继续适用原候选。

测试在 `/private/tmp/docfabric-v1-r2.qysFqxjC/candidate` 与 `/private/tmp/docfabric-v1-r2.qysFqxjC/clean-build` 的两个干净 detached worktree 起步。运行环境为本机 macOS arm64、Docker 29.4.0、Go 1.25.5、Node 24.12.0、pnpm 10.27.0、TypeScript 5.9.3 与 Chromium 157.0.8103.79。使用仓库固定镜像创建一次性 PostgreSQL 17.2、RustFS 和 Meilisearch。台账逐条记录实际命令、cwd、候选 SHA、UTC 时间、退出码与证据节选位置。 [本轮命令台账](P8-EXIT-release-r2-commands.json)

## 工程检查

按 [CI](../../../.github/workflows/ci.yml) 的 `checks` 顺序先冻结安装及核对工具版本，再跑 lint、test、build、validate-contracts、codegen:check。CI 会在 lint 失败后停止该 job，本地继续执行后续命令以隔离失败。另以第二个工作树验证冻结安装后的独立首个 build。两者均从无 `node_modules` 及无 Git 差异开始。 [工程日志](logs/P8-EXIT-release-readiness-r2/quality.log)

| 项目 | 当前结论 | 恢复条件 |
| --- | --- | --- |
| 锁文件格式和根 lint | 冻结安装与工具链均 exit 0。根 lint 与单独的锁文件 Prettier 均 exit 1，只报告 `pnpm-lock.yaml`。锁文件与上轮候选字节相同。后续定位还发现管理端 lint exit 1，`DocumentEditor.tsx`、`editorService.ts` 也有格式报告。管理端构建的 tsc 和 Go vet exit 0。 | 在独立工程任务修复格式，跑完整根 lint，覆盖包级格式、类型和 Go 检查。 |
| 根 TypeScript | 预构建前、后和第二工作树均 exit 2。三次均为 `scripts/kdoc-render-consistency.mjs` 的 10 个 checkJs 错误。 | 修复该脚本的根 checkJs 错误，在 CI 候选通过同一根类型检查。 |
| 干净安装构建/测试顺序 | 根 test exit 1，根 Node 86/86，管理端 226/252，26 个失败涉及缺失 workspace `dist` 入口。根 build 在两个工作树均 exit 2，管理端先于 `packages/` 构建而缺少依赖声明。手工预构建 workspace 包后，根 test 与 build 均 exit 0。 | 从空白 checkout 仅运行正式 CI 命令即通过，包含正确的 workspace 产物顺序。 |
| 合同与生成 | validate-contracts、codegen:check 均 exit 0，OpenAPI 0.66.0 / 175 操作 / 559 合同案例 / 1238 协议案例，Go 接口、TS 路径与生成清单一致。 | 随修复候选按正式 CI 顺序重跑。 |

## 已知运行缺口

| 项目 | 当前结论 | 恢复条件 |
| --- | --- | --- |
| Analytics UTC 日界 | 原版全量 Core（本机约 03 UTC）通过，独立保留期 CLI 的 90 天精确边界、dry-run、幂等与旧命令先聚合再删除通过。临时 Go overlay 仅修改 retention 子测试的时钟，23:44 UTC 样本在 8 月 19 日实际 2、断言 1，00:16 UTC 样本在 8 月 18 日实际 2、断言 1，两次全量命令均 exit 1。cutoff 前后各一小时跨 UTC 日期，分别与相邻的 89 天或 91 天样本同桶，旧断言假定两条样本均在 cutoff 日期。当前证据指向测试样本和断言依赖时刻。 | 独立任务用确定性样本覆盖同日和跨日两种精确 cutoff，断言每个真实 UTC 桶与聚合后清理的幂等性，再重跑原版 Core 与保留期 CLI。 |
| Portal 公开制品标识 | 原版 `scripts/developer-portal-core.mjs` exit 1。正式导入、构建、激活与固定 r1 资源通过，公开 HTML 的 `siteId` 检查失败。诊断副本证实六份 HTML 各有一处，位置均为 `data-reader-analytics-config`。仅在断言读取的字符串里隔离该值后，其余内部标识检查、Chromium 断点、过滤、键盘、复制、r2 不回溯线上 r1 均通过。 | 独立任务先对齐 P6-T006 的制品无内部标识验收与 ADR-047 的公开采集寻址，按正式决定同时重跑原始 Portal 导出验收和 Reader 同源／跨域访问与反馈。 |
| 素材目录原件请求 | 控制台产物可用后的四次原版运行中三次 36 组通过，一次在目录窗口计到一次 `/versions/1/content` 并 exit 1。两次保留断言的 CDP 诊断捕获同类 `batch-svg.svg` 请求，栈为 `loadVector → getAssetVersionContent`，素材不在目标文件夹的 24 项中。其一次发生在计量窗口前（exit 0），另一次在窗口内（exit 1）。这与切换期间上一批网格预览请求延后发出的现象一致。最初两次因尚无控制台 HTML 在登录处终止。 | 独立任务核对网格与文件夹切换的 SVG 预览边界，覆盖可见 SVG 和切目录瞬间，验证目录浏览不请求原件，并保留显式下载、精确版本及焦点恢复。 |

ADR-047 和现行 OpenAPI 的 `recordSitePageView`、`getSiteFeedback`、`submitSiteFeedback` 以 `/public/sites/{siteId}/analytics/` 寻址，由 Core 在事件处理时决议当前 serving head。匿名公开模式支持跨域，受限模式走实时授权与同源代理。管理端 `getProjectAnalytics` 需要直接 Project 管理员授予，从日表读完结 UTC 日、从明细读当前日。当前共享 Reader 布局把实际 `siteId` 写入 Portal 静态制品，P6-T006 证据对 HTML 的既有验收仍触发。该矛盾与受限拒绝页的鉴权证据分别判断。 [ADR-047](../../adr/ADR-047-analytics-events-retention.md) · [P6-T006](../phase-6/P6-T006.md) · [P6-T006 制品验收](P6-T006.md) · [OpenAPI](../../../api/openapi.yaml) · [ReaderLayout](../../../apps/site-renderer/src/layouts/ReaderLayout.astro)

素材诊断副本只新增网络发起信息，保留零原件断言。网格把 `loadVector` 传给 `LazyAssetPreview`，对应素材设计中的「网格仅取可视缩略图」约束。 [目录设计](../../design/screens/project-asset-library-proposal.md) · [网格](../../../apps/admin-web/src/components/assets/AssetManagementView.tsx) · [诊断差异](logs/P8-EXIT-release-readiness-r2/p8-r2-assets-observe.patch)

## 前置与候选运行证据

| 前置 | 历史 Done 与本轮复跑 |
| --- | --- |
| P5-EXIT | [本地退出](P5-EXIT.md) 和 [自审](P5-EXIT-review.md) 的真实 FAQ 管理含 412 保留输入，管理搜索 fixture 提供交互证据。本轮 FAQ 发布与搜索 **22 PASS / 31 次合同校验**，覆盖快照、分类、回退语言与公开读者搜索、响应式和显式停用。 |
| P6-EXIT r4 | [r4](P6-EXIT.md) 的 204/409 删除修订及 ADR-038/traceId 结论仍有记录。本轮 API 搜索 **129 次合同校验**，覆盖精确修订、回滚、授权隔离与 503。Portal 的独立结果见上。 |
| P7-EXIT r2 | [r2 自审](P7-EXIT-r2.md) 关闭第一轮受限快照与回滚比较问题。本轮以官方受限制品复跑真实 Core/Worker、stub IdP、Astro private SSR、Chromium，**275 次正式 HTTP 校验**。拒绝零内容泄露、撤权后即时拒绝、搜索隔离、角色和回滚均有证据。 |
| P8-T006 与本地退出 | [运行证据和自审](P8-T006.md)、[P8-EXIT](P8-EXIT.md)。候选的 52 个批准原型 ID 和 10 条冻结规则逐行匹配，运行证据链接可读。Core 治理/Analytics Chromium 通过权限、加载/空/错、390px、键盘和取消复核，治理标记及当前草稿坏链未改变活动制品与统计归属。Reader private 和不同 origin 的公开静态导出均通过 PV/UV、反馈改票、键盘、失败和 390px。 |
| P3-T019 | 实施 `46e04963d537231eed0b3fb40916f8fb48bed5cc`、自审 `00da7b8d966c233741f255d2910ec04e30766af4` 均在候选。[X01–X14 与 L01–L12 的自审](P3-T019.md) 已核对。本轮真实作者入口及跨站 Reader 两轮通过，包含停写后读取 V2 与保存显式 V1 投影、自签本机 HTTPS 入口、目标受限站自己的会话与旧域撤销。 |
| P2-T052 | [联合验收和自审](P2-T052.md) 对应候选祖先 `0345222` 和候选 HEAD。联合脚本两个参数同跑通过 S01–S05、O01–O03、U01–U02，五个观测点仍指向同一 Active Publication/build，manifest、固定内容与 PostgreSQL/制品摘要一致。旧 OpenAPI 0.64.0 闭合响应校验器仍有 P2-T052 已登记的兼容边界。 |

候选数据库 smoke/constraints、Core server 和 Worker smoke 均通过。全量 Core 在 48 份迁移、127 张 public 表上通过 49 套 Go 集成，3354 个真实 HTTP 响应覆盖全部 175 个操作，105 份 manifest、1398 组 Core 事件与配对审计、5 组 Organization 事件与配对审计均通过。权限、并发、发布原子性及回滚以真实集成和数据库断言为据。 [运行日志](logs/P8-EXIT-release-readiness-r2/integration.log) · [追溯核对](logs/P8-EXIT-release-readiness-r2/audit.log)

## 残余条件

- 管理搜索原版浏览器脚本在两个输入框匹配同一选择器时退出 1。把副本定位改为已存在的精确无障碍名称后，真实 Core/Chromium 全旅程 exit 0，覆盖焦点、精确命中、断连重试、撤权后 404、零标题／计数泄露。恢复条件是让正式回归脚本匹配当前界面并原版通过。
- 历史发布浏览器脚本在审阅深链超时。隔离副本用完整页面入口后，精确修订、键盘审批、快照、真实 Worker 构建失败/重试、显式激活及历史回滚通过。原非负责人页面断言随后失败。站点详情 GET 200 按 `Site.currentPublicationId` 提供现网 ID，页面头部显示同一值。独立发布列表 GET 403，响应体无发布/构建 ID。全页断言与当前站点头部展示发生冲突，后续负责人浏览器段未执行。恢复条件是确认非负责人站点详情与发布拒绝页共存时的显示边界，再使正式旅程完整通过。 [现场](logs/P8-EXIT-release-readiness-r2/publication-denied.png) · [OpenAPI](../../../api/openapi.yaml)
- 治理 390px 的顶栏仍把内部路由回退显示为 `governan…`，正文「内容治理」和交互通过。治理确认提审、FAQ/API 独立排行仍待各自真实操作。FAQ Owner、API Definition Owner/Team、端点级 diff 和触发器直接 UPDATE/DELETE 探针沿用已登记边界。 [本轮 390px](logs/P8-EXIT-release-readiness-r2/governance-390.png) · [P8-EXIT 原退出](P8-EXIT.md#未通过与未验证) · [P6 r4](P6-EXIT.md#6-阻塞项与遗留)
- P2-T052 本轮补证所列 Space 和 Organization 设置场景。其余组织/项目切换、Space 多页和部分 API 管理错误态的历史 fixture 保持各自范围。完整真实浏览器覆盖需补相同业务状态和失败路径。 [追溯表](../TRACEABILITY.md)
- 目标企业 IdP、非 Chromium、实际屏幕阅读器、真实触屏和完整 WCAG 审计均无本轮证据。生产 TLS/反代/CDN 的登录、撤权、缓存头与静态文件发布/撤回，以及真实线上数据、规模压测和混合版本共存，待独立目标环境验收。stub IdP、自签本机 HTTPS 与本机不同 origin 的结果仅覆盖各自拓扑。完结日的最后增量受 ADR-047 已登记的 Worker 落表窗口影响。

两个 UTC overlay 只替换保留期测试的一行基准时间。Portal 与公开 Reader 的诊断复用上一轮的补丁。修订与管理搜索诊断副本的差异随证据保留。 [UTC 23:44](logs/P8-EXIT-release-readiness-r2/analytics-2344.patch) · [UTC 00:16](logs/P8-EXIT-release-readiness-r2/analytics-0016.patch) · [Portal 历史补丁](logs/P8-EXIT-release-readiness/api-portal-diagnostic.patch) · [公开 Reader 历史补丁](logs/P8-EXIT/reader-harness-diff.txt) · [发布脚本诊断](logs/P8-EXIT-release-readiness-r2/p8-r2-publication-denial.patch) · [管理搜索选择器](logs/P8-EXIT-release-readiness-r2/p8-r2-admin-search-browser.patch)

## 执行记录

- 2026-11-17 11:16（Asia/Shanghai），确认前置和候选后登记 **Review / self_review_pending**。
- 2026-11-17T11:33:42+08:00，单独自审候选、前置状态、暂存差异、66 条命令台账及证据边界后登记 **Done / self_review_passed（自审）**。本轮发布判定 **V1 未就绪**。 [自审日志](logs/P8-EXIT-release-readiness-r2/review.log) · [下一任务提示词](../handoffs/V1-ci-readiness-remediation-next-session.md)
