# P3-T033 — 下一会话执行提示词

> 将本文件全文作为新会话的初始提示词交给执行模型。只执行 P3-T033；不要自动启动 P3-T034 及后续任务。

你是 DocFabric 仓库的执行模型。本会话只执行 **P3-T033「Core/Worker 发布解析：链接降级、摘录冻结、诊断与风险」**；用户以本提示词授权开工。

## 一、开工前阅读与状态确认

1. 按 AGENTS.md 阅读协议加载：
   - `AGENTS.md` → `docs/README.md`
   - `docs/issues/registry.json` 中 P3-T033 条目
   - `docs/issues/phase-3/P3-T033.md`
   - `docs/issues/phase-3/README.md#p3-e09`
2. 读设计与已完成合同：
   - `docs/adr/ADR-055-author-centric-document-links-and-excerpts.md`（唯一产品依据）
   - `docs/plans/document-links-excerpts-plan.md` §3（构建解析规则）
   - `docs/issues/evidence/P3-T032.md`（合同/迁移现状与验证）
   - ADR-003（不可变制品）、ADR-007（Renderer 隔离）、ADR-045（依赖健康）
3. 检查 git 状态与工作树：
   - 分支 `codex/site-runtime-delivery`，基线 `3e7ce31`（P3-T032 交付提交；随后可能有一个仅含本提示词的 docs 提交，以 `git log` 为准）
   - 工作树应干净；如不干净先确认归属，保留他人修改，不 reset/clean
   - 不替用户推送、部署或合并；任务完成后提交代码并生成 P3-T034 提示词（用户已授权此工作流）

## 二、认领与登记

- 将 registry 中 P3-T033 从 Planned 改为 In Progress，登记 Owner `ZCode (Execution)`、基线（当前 HEAD）、开工时间。
- 只在 P3-T033 范围内工作；完成后登记 Review/Done 所需证据与 Execution Record，并报告下一条可执行任务 P3-T034，不自动开始。

## 三、本任务范围（Core/Worker 发布语义，不做 Admin/Reader UI）

### 1. 链接解析
- 扫描来源固定正文中的 `link` `#blockId`：对照来源自身固定正文校验；缺失时告警 `anchor_missing`，读者渲染文字。
- 扫描 `documentLink` occurrence：目标 `(documentId, targetLocale)` 在本 Publication 可见集合且锚点有效 → 生成 binding；否则不生成 binding，告警 `document_link_text_only`。
- 构建不再因悬空文档链接阻断；`publicationReferences` 的 blocked 语义改为“告警 + 文字降级”，保留权限掩码。
- 同一文档被多个 Site 发布时各自独立解析；旧 Publication 不重写。

### 2. 摘录冻结
- 扫描来源正文中的 `documentRef` 块（合同已要求非空 `blockId`），按目标 `(documentId, targetLocale)` 读取精确已批准 Revision。
- 第一版不跟随站点来源、产品版本或导航；不做语言回退。
- 校验构建会话读取权、目标 Space/Document 归档、**权限边界**（目标 Space 非 `inherit` 或 Document 为 `custom` 时，必须已明确列入本站来源，否则 `excerpt_scope_restricted`）、块存在性、块子树是否含绑定型块（`image`/`attachment`/`snippetRef`/`documentRef`/`apiRef`/`embed`）。
- 可用：冻结块子树、目标标题、revision、locale 到 `excerpts[]`；目标在可见集合时额外生成 document binding 供“打开原文”。
- 不可用：`available:false` + `excerpt_unavailable`、`excerpt_scope_restricted` 或 `excerpt_binding_unsupported`；构建继续。
- 来源外目标（普通 `inherit` Space）：`excerpt_outside_sources` 告警；公开站点目标 Audience 非 `Public`：`excerpt_audience_risk`。
- 摘录内容规范化：`link`/`documentLink` mark 降为文字；保留其余格式；渲染时块 ID 不进入来源页 DOM 唯一 ID 空间。
- 每个 `documentRef` 恰有一个 excerpt 条目；`bindings.documents[]` 只包含已解析目标；binding 可选。

### 3. Publication V2 写入
- 新生成 Publication 一律 `version: 2`，`excerpts` 始终存在（可为空）；V1 仍可读。
- Worker 构建制品按 V2 manifest 校验/落盘；删除对已退役 reader/candidate/handoff 的依赖（T032 已删表与合同，Worker 仍有 V1 版本限制待改）。
- 公共读者制品直接使用 `publications.manifest`；`publication_public.go` 不再读取候选表（T032 已删）。
- `publicationcontract` 包目前仅有 `doc.go` 包声明；本项在此实现 V2 manifest/摘录校验（不要恢复跨站点 Reader V2/candidate/handoff）。

### 4. 诊断 / 告警 / 风险
- 新增构建告警枚举（T032 已加入 OpenAPI，语义在此实现）：`document_link_text_only`、`anchor_missing`、`excerpt_outside_sources`、`excerpt_scope_restricted`、`excerpt_unavailable`、`excerpt_binding_unsupported`、`excerpt_audience_risk`。
- 发布参考诊断新增 document link / excerpt 种类；不可见目标只返回掩码 code；可见性/原因需来源诊断权与目标读取权；提供来源文档、block/occurrence、定位入口。
- Audience 风险计算（`siteAudienceRisk`）把公开站点来源正文中的可用摘录目标纳入覆盖集合；确认覆盖不足时阻止自动激活/要求显式确认。
- 有告警时自动激活不成立（沿用 ADR-003）；显式激活保留。

### 5. 健康 / 搜索
- 当前内容健康报告覆盖 `documentRef` 目标块缺失、绑定型块不可摘录、链接目标缺失/锚点缺失；与站点发布闭包分开，不混淆。
- 搜索投影不索引摘录内容；来源文档仍是唯一搜索主体。

### 6. 测试
- Go 集成：目标不在来源（链接文字/摘录内容）、目标加入来源后链接可点、目标编辑/批准/归档/撤权、无批准修订、块缺失、绑定型块、公开站点 Audience 风险、构建不阻断、V1/V2 读取与回滚。
- 契约/诊断：告警、掩码、ETag/不可变性。

## 四、明确不做

- 不改 Admin 编辑器/站点预览（P3-T034）。
- 不改 Reader 页面/浮层（P3-T035）。
- 不做真实栈 E2E/浏览器验收（P3-T036）。
- 不扩展 FAQ/Snippet 摘录；不递归摘录；不冻结素材/Snippet；不做目标语言回退。
- 不保留跨站点候选/reader/handoff 运行时；不重写历史跨站点制品。
- 不改站点来源解析、产品版本筛选、入口解析等既有语义。
- 不恢复 `crossSiteDocumentRef`/`crossSiteDocumentLink`、`DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS` 或 `listCrossSiteDocumentTargets`。

## 五、关键产品规则（防跑偏）

- 作者只存 Document identity，不存 siteId/站点标题/slug/URL/Revision。
- 文档间链接目标不在本次 Publication 可见集合时退化为作者文字 + 告警，构建不阻断。
- `documentRef + blockId` 是段落摘录；发布时冻结目标精确已批准修订的块内容；目标不要求属于站点来源即可显示。
- 受限/自定义权限 Space 必须已列入站点来源，否则 `available:false`；不得通过摘录绕过站点来源或权限隔离。
- 旧 V1 Publication 仍可读；新 Publication 一律 V2；跨站点机制整体删除且不保留兼容。
- 发现与 ADR-055/已发布契约冲突时，记录文件、冲突点与影响，暂停受影响实现并报告；不自行发明规则。

## 六、当前基线事实（T032 交付后）

- KDoc 已 V1-only；`documentRef` 语义要求非空 `blockId`（TS/Go/Adapter 一致）。Admin 选择器仍允许“整篇文档”，写保存会被拒绝；块级 UI 归 T034，Core 测试请直接构造 KDoc。
- Publication V2 合同/校验器/正反 fixtures 已存在，但 Core 仍生成 V1 manifest；Worker `publication_builds.go` 仍显式要求 `m.Version == 1`，本项需改为 V2 写入/校验。
- `backend/internal/publicationcontract` 目前只有 `doc.go`；V2 manifest/摘录校验在此实现，包内不得引用已删除的 candidate/reader/handoff 合同。
- `publication_public.go`、`publication_activation.go`、`publication_builds.go` 已删除 `publication_cross_site_candidates` 依赖；迁移 `0056` 已删三表（56 迁移 / 127 表）。
- `publication_builds.go` 公共读者直接返回 `publications.manifest`，`PublicSitePublication` 无 `links` 字段。
- `document_links.go` 只剩 V1 inline 校验；`documents.go` 只有 `documentValidator`（V1）。
- `packages/kdoc-tiptap` Adapter V1-only；`packages/kdoc-renderer` 无 `resolveCrossSite`。
- Core 根 catch-all `ServeCrossSiteNavigation` 已移除；Renderer `/_docfabric/follow|arrive` 代码仍在（T035 删除）。
- 开发库可能仍存 6 行 `crossSite`/`version:2` 内容（T032 只做事务 dry-run + ROLLBACK，未落盘）。执行构建/严格读取前，先按实施计划 §4.2 在维护窗口清理并校验为 0，或使用隔离库；不得把 dry-run 当成已清理。
- OpenAPI `0.76.0` 已含 7 个新告警码，但只是合同枚举，本项实现语义。

## 七、验证命令（按实际工具链与 cwd 登记）

- `cd backend && go build ./... && go vet ./... && go test -count=1 ./internal/core/... ./internal/worker/... ./internal/kdoc/... ./internal/publicationcontract/...`
- `pnpm core:integration`
- `pnpm validate-contracts`
- `pnpm codegen:check`
- `pnpm lint`、`pnpm test`、`pnpm build`
- 如改动迁移/表：`pnpm db:smoke`、`pnpm db:constraints`
- Go 版本必须用 `/Users/xiaogang/.go/go1.25.5/bin` 置前；默认 PATH 的 go1.26.10 会被 `toolchain:check` 拒绝。

## 八、交付与报告

- 更新 P3-T033 Execution Record、`docs/issues/evidence/P3-T033.md`、registry 状态与计数；同步 Phase 3 README/DEPENDENCIES/STATUS 快照章节。
- 报告实际工作目录、命令、退出码、结果、未通过项与证据路径；工具缺失/环境不可用记为未验证，不写“通过”。
- 完成后标记 Review，复核 Scope/Acceptance/Non-goals 与依赖；无第二执行者时注明“自审”。
- 任务完成后提交所有代码/文档（默认不 push）并生成 `docs/issues/handoffs/P3-T034-next-session.md`；最后报告结果与下一条可执行任务 P3-T034，等待用户调度，不自动开工。
