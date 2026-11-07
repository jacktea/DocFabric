# 下一会话提示词 — P5-T004（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P5-T004 — FAQ 发布来源与读者页面**。本提示词在用户授权后执行；一次只完成 `P5-T004` 一项任务，不自动遍历 Phase 5 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、正式契约与 30 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（Phase 5）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p5-exit`。
2. 读取 `docs/issues/phase-5/README.md`、`docs/issues/phase-5/P5-T004.md`（当前 **Planned / outline / owner null**，须先按 Refinement 补齐 execution，经复核后才可从 Planned 转 Ready）、`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md`（`faq-reading` / 内容来源相关行）。
3. 读取 P5-T003 交付与边界：[证据](../evidence/P5-T003.md)、[自审](../evidence/P5-T003-review.md)、[台账](../evidence/P5-T003-commands.json)、`docs/issues/phase-5/P5-T003.md` Execution Record。确认 FAQ 管理/编辑器 UI、`Faq.variants` additive（0.33.0/109 操作/70 路径、cases 335）、站点使用显式"未接入"已交付。
4. 读取 P5-T001/P5-T002 交付与边界：[P5-T001 证据](../evidence/P5-T001.md)、[P5-T002 证据](../evidence/P5-T002.md)、[ADR-032](../../adr/ADR-032-project-faq-editorial.md)、[ADR-033](../../adr/ADR-033-faq-categories-related-documents.md)。确认批准不发布/不索引是 P5-T001 冻结语义——**本项是让"已批准 FAQ"开始可被站点消费的第一步**。
5. 读取 Phase 3 发布链路（本项要扩展它）：`docs/issues/phase-3/P3-T001..T014.md` 要点、ADR-024/025/026/027/028（Site 来源/Snapshot/Manifest/构建/激活）、`backend/internal/core/site_sources.go`、`publication_builds.go`、`publications.go`、`backend/internal/worker/publication_builds.go`、`packages/publication-schema/`（manifest/帮助中心 FAQ 块如何进 publication）、`apps/site/`（Astro 读者端，`KDocRenderer.astro`、`site-sdk`）。
6. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型 FAQ 阅读 `49c986deee8e4cf38618b3d296a18fe9`、帮助中心首页 `d43385ccb5774de59345cc64c14655fc`、内容来源 `6ce728d26c1242fc898d47a1f6b9d9c9`（原型里 Stitch Shell、内部 ID、`已索引` 文案按冻结修正处理）。
7. 读取正式契约与架构：`api/openapi.yaml`（**0.33.0 / 109 操作 / 70 路径**）、`api/PROTOCOL.md`（FAQ editorial/categories 节 + Site sources/publications 节）、`api/fixtures/cases.json`（**335**）与 `protocol.json`（**833**）、`api/events/change.schema.json`（**38 来源 / 49 写操作**）、`backend/migrations/manifest.json`（**30 迁移 / 84 表 / 38 触发器**）、`packages/publication-schema/schema.json`（Publication V1 冻结——FAQ 进 manifest 是否需要 additive 必须先裁决并写 ADR）。现场检查 Git 状态并固定开工 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
```

## 分支

继续使用 Phase 5 共享分支 `codex/phase-5-faq`（P5-T003 交付为本地提交，未 push）。不从 main 或 Phase 4 分支重新开线；不在其他阶段分支上提交。

## 任务边界

- 本项交付 **FAQ 独立 Site 来源 + Manifest 消费 + Help Center FAQ 读者页面**：精确已批准 FAQ Revision 进入 Publication 快照/构建/激活/回滚既有链路；分类页与（P5-T005 的）搜索属同一 Publication。
- 来源不冒充 Space 文档池：FAQ 来源是独立来源类型（不写 `space_sources`、不产生 FAQ 副本、不改变 Document/Space 语义）；站点来源页 UI 需区分 FAQ 来源与 Space 来源。
- **旧 Publication 不随 FAQ 编辑/批准改变**：既有 Publication 制品字节不变（ADR-026/027 冻结语义延伸到 FAQ）；新批准只影响后续构建候选。
- 归档边界：Project/FAQ Locale 归档冻结新构建候选（P5-T001 已冻结编校写路径）；已归档 FAQ 不进新快照；既有线上 Publication 保留。
- 不实现 FAQ 搜索（P5-T005）、不实现管理端 FAQ 检索、不做分类 ACL/Primary/Space 化；分类页是 Publication 内的普通导航分组。
- 读者页面只渲染**当前激活 Publication** 的 FAQ（精确 Revision、kdoc-renderer 共享渲染层），匿名/受限站点行为沿用 Phase 3/4 既有口径（公开读取同形 404、Audience 只是分类）。

## 实现要点（进入 execution 细化时以正式契约为准）

- 契约先行裁决：Publication manifest 是否需要 additive FAQ 节（schema/`packages/publication-schema`/fixtures/对齐 P3 校验链），Site 来源类型是否 additive 新枚举 + 新事件——按 ADR 流程先写 ADR 草案再动 OpenAPI；不得改写历史条目/迁移。
- 快照解析：只取 `editorial_state='approved'` 的精确 `approved_revision`（P5-T001 语义）；缺批准修订的 FAQ 不进快照并在构建预览告警（沿用 Space 排除告警口径）。
- 分类进导航：Publication 内 FAQ 分类页/计数一致（STATE-ACCEPTANCE-MATRIX FAQ 行：分类过滤和计数一致）；未分类 FAQ 的读者呈现需明确（按原型+冻结修正裁决并记录）。
- Worker 构建：FAQ 内容进制品（HTML/manifest），构建失败不改变 head；自动激活意向/显式激活/回滚复用既有链路。
- 读者页面：Help Center FAQ 页（列表+详情或折叠式按原型）、Locale 回退徽标、`<mark>` 无关（搜索属 P5-T005）、768px 响应式、键盘可达；内部 ID 零泄露。
- 状态覆盖：无 FAQ 来源/空分类/构建告警/激活前后/回滚/停用 404/匿名 vs 受限。
- UI 验收不能只用截图：复用 `scripts/faq-management-core.mjs` 的一次性真实栈模式扩展发布/读者走查（真实 Core+Worker+Astro+Chrome），失败日志保留。

## 验证要求

- `pnpm toolchain:check` / `lint` / `test` / `build` / `validate-contracts` / `codegen:check`；Go PATH 用显式 `PATH=$HOME/.go/go1.25.5/bin:$PATH`。
- `core:integration` 全量（新增 FAQ 发布联合断言按 runner 白名单追加在旧计数断言之后）；四 smoke；`go test ./...`。
- 若契约变更：additive 规则、fixture 追加、codegen 与计数更新（当前基线：cases 335 / protocol 833 / 迁移 30 / 事件 38 来源 49 写操作）。
- 异步命令持久独立日志（`docs/issues/evidence/logs/P5-T004/`），台账加锁；失败日志保留、如实登记 exit code。
- 完成后更新 Issue Execution Record、`registry.json` 与 `STATUS.md`；实现后先 Review，自审通过才 Done（无第二执行者时注明"自审"）；准备 P5-T005 交接提示词，不自动开始。

## 已知基线风险

- Publication V1 schema 冻结：FAQ 节若 additive 必须保持旧 manifest 逐字节合法（含历史 82 份快照 fixture 校验链）。
- `site-reader-core.mjs` / `search-joint-core.mjs` 等真实栈脚本依赖固定宿主端口与 Docker 状态；沿用既有授权 recipe，前后 `/healthz`=200 与未认证 401 一致。
- 8080 上有本机后端在跑（走查脚本用一次性容器+随机端口，不与之冲突）；不要复用/重启 8080 后端，除非沿用 P5-T003 已授权 recipe。
- P5-T003 的 admin UI 走查脚本（`faq-management-browser.mjs` / `faq-management-core.mjs`）可在本项复用扩展；修改它们时保持 P5-T003 证据可复跑。
- 分类页计数与列表接口口径：分类页计数来自 Publication manifest（读者侧），不是管理端 `listFaqs`（variants 摘要是编校面，不是发布面）——两套计数物理隔离，禁止混用。
