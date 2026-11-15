# P8-EXIT — Governance & Analytics 退出判定

候选 `fdd941b` 的后续结论见 [V1 发布准备复核](./P8-EXIT-release-readiness.md)。

2026-11-15（Asia/Shanghai），Codex 在 `/Users/xiaogang/github/jacktea/DocFabric` 执行本地 Gate。授权基线 `codex/phase-7-internal-knowledge-access@2462ffd47ad1224e646a385044b51e1b57018368` 含 P8-T006 的 Done 交付。开工命令 `git status --short --branch && git rev-parse HEAD && git diff --cached --name-status` 退出 0。暂存区为空，既有 `.gitignore` 修改与未跟踪 `.agents/`、`logs/` 保留。

Go 1.25.5、Node 24.12.0、pnpm 10.27.0、Docker 29.4.0、Playwright Chromium。业务复验使用一次性 PostgreSQL、RustFS、Meilisearch 和正式 API；Core 全量测试调用真实 Worker 处理器，独立 Reader 套件启动真实 Core/Worker 进程。契约复验为 OpenAPI 0.57.0 / 171 操作 / 529 cases / 1210 protocol / 44 迁移 / 120 表 / 41 事件来源 / 60 写操作。[实际命令、工作目录及退出码](P8-EXIT-commands.json)

## 标准 1 · 前置门禁与治理隔离

**Pass。** 复核 [P4-EXIT](P4-EXIT.md)、[P5-EXIT](P5-EXIT.md)、[P6-EXIT](P6-EXIT.md)、[P7-EXIT r2](P7-EXIT-r2.md) 与 [P8-T001](P8-T001.md)、[T002](P8-T002.md)、[T003](P8-T003.md)、[T004](P8-T004.md)、[T005](P8-T005.md)、[T006](P8-T006.md) 的 Done 记录及对应验收证据。以 ADR-044～046 和正式契约核对以下现场结果。

- `TestDocumentGovernanceIntegration/history_and_active_publication_are_immutable` 走正式构建和激活后写治理标记，批准指针、历史 Revision、manifest、激活头、构建计数及匿名读者响应逐项一致。
- `TestDocumentHealthIntegration/snapshot_health_is_isolated_from_current_drift` 归档文档变体/API 定义后，当前内容报告坏链，固定 Publication 健康响应、读者响应、manifest、payload/构建计数及激活头保持。外链单列为未校验。
- 治理清单在真实项目验证 summary 与过滤总数、权限掩码、光标隔离及归档可读。Chromium 验证管理员、受限 viewer、匿名、键盘和复核对话框。打开并取消复核后，编校、发布、Outbox、审计及统计明细指纹一致。确认提交复用已有的精确提审路径，本次治理 UI 分支实测到取消。 [Core 与 Chromium 原始结果](logs/P8-EXIT/core-integration.log)

## 标准 2 · 统计口径、保留期与展示

**Pass。** 按冻结规则 10 与 ADR-047，复跑真实浏览器和正式 Analytics API。

- 跨两个 UTC 桶得到 2/4 PV、1/2 日 UV，期间合计 6 PV、3 访客日。连续加载、刷新、同一会话同日去重在 Reader 端结合数据库行数实测。零结果 1/3、有帮助 2/3；零分母返回 `null` 并显示「不计算」。点击或改票保持唯一投票行，拒绝/失败检索及管理端统计不进入读者分母。
- 完结日读长期日表，当日读明细。95 天历史仍纳入日聚合，超出精确滚动 90 天的检索词从明细清单裁剪。真实 CLI 通过 dry-run、90 天 cutoff 两侧、部分删除后重跑、长期聚合保持，以及旧 `search-metrics-purge` 的先聚合后删除。 [Core](logs/P8-EXIT/core-integration.log) · [保留期 CLI](logs/P8-EXIT/retention.log)
- Analytics 看板用真实站点、日期、排名和分母，原已发布题名与当前草稿分离。跨站/跨组织掩码、匿名 401、仅团队授权管理员不可读、存储故障 503 后重试及空态均复验。
- 补跑 Astro private SSR 同源反馈，以及 P8-T004 留下的 **公开静态导出跨域**浏览器缺口。用既有 harness 派生本地副本，静态分支由正式 serving Publication 构建并在不同 origin 预览；真实浏览器 PV/UV、投票/改票、键盘、390px 均通过。失败态由浏览器拦截注入，两条路径的成功请求以真实数据库行为准。 [同源](logs/P8-EXIT/reader-feedback.log) · [跨域](logs/P8-EXIT/reader-remote.log) · [测试副本差异](logs/P8-EXIT/reader-harness-diff.txt)

## 标准 3 · 追溯与跨阶段证据

**Pass。** [TRACEABILITY](../TRACEABILITY.md) 的 52 个模板 ID 与批准索引逐项一致，10 条规则与冻结编号逐项一致，每行存在可定位执行证据且本地文件可读。复核各行的当前复验、历史真实执行和 fixture 覆盖，证据范围见原行及下表。 [逐行核对](logs/P8-EXIT/traceability.log)

| 维度 | 验收证据 |
| --- | --- |
| 功能 | 当前 Core 46 套件、3,056 个真实 HTTP 响应覆盖全部 171 操作，102 份真实 Publication manifest 和 1,145 对 Core 事件与审计。FAQ、API、素材、主题和读者链路分别与前置 Gate 证据核对。 [Core](logs/P8-EXIT/core-integration.log) · [P5-EXIT](P5-EXIT.md) · [P6-EXIT](P6-EXIT.md) |
| 权限与搜索 | 当前真实 Core 的数据掩码、撤权、四角色与双索引；正式受限快照经真实 Worker 构建激活，stub IdP + 真实 Astro SSR/Chromium 实测 401/403/200、SSO、读者搜索、撤权和拒绝页零泄露，共 274 次合同校验交换。管理快捷搜索与撤权浏览器沿用 P8-T006 同基线证据。 [受限站](logs/P8-EXIT/identity-ssr.log) · [管理搜索](logs/P8-T006/search-chromium.log) |
| 并发 | WorkingCopy 单赢家、迟发失败回滚及重试，授权 ETag、Site Draft 条件写、排队竞争、精确 Revision 决策；离线恢复和丢弃确认沿用真实浏览器历史证据。 [Core](logs/P8-EXIT/core-integration.log) · [编辑器恢复](P2-T007.md) |
| 发布原子性与回滚 | 真实 DB 注入迟发激活失败，校验事务指针/状态；回滚复用原成功构建、核对制品摘要且无重建。P8-T006 的真实 Worker/Chromium 证实失败重试、显式激活、历史回滚及站点负责人权限。 [Core](logs/P8-EXIT/core-integration.log) · [发布 Chromium](logs/P8-T006/publication-chromium.log) |
| 可访问性与响应式 | 当前真实 Chromium 治理/Analytics 的过滤、对话框 Tab/Shift+Tab/Esc 与重试焦点、反馈键盘和 390px；受限站 390px 键盘和拒绝页。审阅/发布 1024/768/390px 与素材嵌套焦点锁定/归还沿用 P8-T006 历史真实证据。其余按追溯表记录适用状态及证据类型。 [SSR](logs/P8-EXIT/identity-ssr.log) · [发布](logs/P8-T006/publication-chromium.log) · [素材](logs/P8-T006/asset-chromium.log) |

### 未通过与未验证

| 项目 | 结果及影响 |
| --- | --- |
| 根 lint 与 TypeScript | `pnpm lint` 退出 1，首个失败是 `pnpm-lock.yaml` 的 Prettier 格式，后续 lint 步骤未运行；根 `tsc` 独立退出 2，`scripts/kdoc-render-consistency.mjs` 有 10 处类型错误。两个文件都与基线相同，管理端 lint 通过。仓库 CI 执行根 lint，发布准备仍需修复并在目标候选上重跑。 [lint](logs/P8-EXIT/lint.log) · [tsc](logs/P8-EXIT/tsc-root.log) · [CI](../../../.github/workflows/ci.yml) |
| 治理面包屑 | 当前 390px Chromium 再现项目顶部显示 `governance`，正文标题为「内容治理」，布局、焦点与业务状态通过。原因是 Project Shell 的标题映射落到路由名。登记为 UI 文案缺口。 [现场截图](screenshots/P8-EXIT-governance-390.png) · [标题映射](../../../apps/admin-web/src/components/shell/ProjectAppShell.tsx) |
| 部分 UI 及原型差异 | 组织/项目切换、Space 多页与部分 API 管理错误态的浏览器证据含 fixture；依赖对应真实 Core 验证权限及状态。端点级 API diff 和 FAQ 负责人仍有既有缺口。保留治理复核确认提交、FAQ/API 独立排行旅程待验证边界。 [TRACEABILITY](../TRACEABILITY.md) · [P6-EXIT](P6-EXIT.md) · [P5-T003](../phase-5/P5-T003.md) |
| 运行环境及规模 | 受限旅程使用 stub IdP。企业 IdP、生产 TLS/反代/CDN、线上数据、跨浏览器、读屏、真实触屏、WCAG 全量和规模压测待验证。完结日的最近增量存在 Worker 聚合窗口，按 ADR-047 记录。 [ADR-047](../../adr/ADR-047-analytics-events-retention.md) |

标准 3 验收的是逐项运行证据、跨阶段实测和明确的缺口清单。当前结论适用于本地 Phase 8 退出，完整 V1 发布资格仍待发布准备复核。

## Review

2026-11-15，实际登记 Review / self_review_pending 后，Codex 自审三项标准、证据链接、命令退出码、前置依赖及暂存范围。补证已覆盖受限站 SSO/撤权和公开静态读者跨域反馈。其余基线质量/覆盖缺口按第三条标准明示，发布资格仍待另行复核。自审通过，三项 Pass，登记 Done / self_review_passed。Phase 9 的 P9-E01 仍为 Deferred，下一步须单独授权。 [复核命令及结果](P8-EXIT-commands.json)
