# P2-E26 批次收口交接 — 文档划词批注与异步评论体系

- 生成时间：2026-12-01
- 批次：**`P2-E26`（`P2-T115`～`P2-T120`，6 项全部 `Done` / `self_review_passed`）**
- 分支：`codex/document-annotations`（**本地提交，未 push、未合并**）
- 下一待执行任务：**无自动授权任务**。registry 中 `P2-E26` 已无 `Planned` / `Ready` / `In Progress` 条目，后续方向（分支合并/push、AI 二期、实时协同等）一律由用户明确调度。

## 1. 批次交付事实

| Issue                              | 交付                                                                                                                                                                    | 状态                                                                                                                         |
| :--------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| [`P2-T115`](../phase-2/P2-T115.md) | OpenAPI `0.92.0`（+12 操作 / 257 操作 / 831 cases / 1893 protocol / 51 sequences）、迁移 `0068`（68 迁移 / 137 表 / 42 `z_core_change`）、Go 501 路由存根、双端 codegen | Done · [证据](../evidence/P2-T115.md)                                                                                        |
| [`P2-T116`](../phase-2/P2-T116.md) | `backend/internal/core/document_annotations.go`：12 操作真实运行时、4 角色权限矩阵、归档 `409`、安全 `@提及`、站内收件箱实时裁剪、审计零 outbox                         | Done · [证据](../evidence/P2-T116.md)                                                                                        |
| [`P2-T117`](../phase-2/P2-T117.md) | `@docfabric/kdoc-editor`：`annotationAnchor.ts`（UTF-16 / 跨段 / L1-L2-L3 重定位）、`annotationHighlight.ts`（纯视图 Decoration）、划词与整块触发                       | Done · [证据](../evidence/P2-T117.md)                                                                                        |
| [`P2-T118`](../phase-2/P2-T118.md) | `apps/admin-web`：批注服务全 12 操作 + Fixture、`DocumentAnnotationSidebar`、安全 `@提及` UI、编辑/审阅双态集成、批准非阻断提示                                         | Done · [证据](../evidence/P2-T118.md)                                                                                        |
| [`P2-T119`](../phase-2/P2-T119.md) | 顶栏未读角标（`99+`）、`AnnotationInboxDrawer`、跨文档/跨语种 `?annotationThreadId=` 深链定位                                                                           | Done · [证据](../evidence/P2-T119.md)                                                                                        |
| [`P2-T120`](../phase-2/P2-T120.md) | 真实隔离全栈联合验收 + `0067→0068` 无损升级 + 导出/发布/搜索零污染；**连续两轮 102 checks / 0 fail / 0 unverified / 0 pageerror / axe 0**                               | Done · [证据](../evidence/P2-T120.md) · [脚本](../evidence/P2-T120-acceptance.mjs) · [报告](../evidence/P2-T120-report.json) |

## 2. 契约与迁移锚点（收口时事实）

| 项                        | 值                                                                                                                                        |
| :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAPI                   | `0.92.0` / 257 操作 / 831 contract cases / 1893 protocol entries / 51 sequences                                                           |
| 迁移                      | 68 份（最新 `0068_document_annotations.sql`）/ 137 public 表 / 42 `z_core_change` 触发器                                                  |
| 新增表                    | `document_annotation_threads` / `document_annotation_comments` / `document_annotation_mentions`（零 `z_core_change`、零 `outbox_events`） |
| 新 Problem                | `ANNOTATION_ROOT_COMMENT_UNDELETABLE`（409）、`ANNOTATION_MENTION_FORBIDDEN`（422，带 `forbiddenUserIds[]`）                              |
| KDoc / Publication Schema | **零改动**（KDoc 保持 V1，批注完全不进入 KDoc JSON）                                                                                      |

## 3. 关键代码锚点

| 层            | 文件                                                                                   | 关键点                                                                                                                                                                               |
| :------------ | :------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 迁移          | `backend/migrations/0068_document_annotations.sql`                                     | 三表 + 状态/解决时间一致性、锚点 JSONB 对象、单主评唯一、正文 1..4000、幂等键唯一、变体级联                                                                                          |
| Core          | `backend/internal/core/document_annotations.go`                                        | `authorizeAnnotationDocument`（实时 ADR-010 + 软删掩码）、`parseAnnotationAnchor`（封闭联合体）、`validateMentionedUsers`、`projectUnreadMentionCount`、`readableProjectDocumentSet` |
| Core 路由     | `backend/internal/core/projects_http.go` / `projects.go`                               | 12 条路由 + 精确 query 白名单 + 两个新 Problem                                                                                                                                       |
| Core 集成测试 | `backend/internal/server/zzzzzzzzzzzzzzzzzzz_document_annotations_integration_test.go` | 12 操作正反例、4 角色矩阵、撤权即时清零、归档、幂等、级联清理                                                                                                                        |
| 编辑器引擎    | `packages/kdoc-editor/src/core/annotationAnchor.ts` / `annotationHighlight.ts`         | `resolveAnnotationAnchors`（L1/L2/L3）、`annotationHighlightPlugin`（`addToHistory: false`）                                                                                         |
| Admin 服务    | `apps/admin-web/src/services/annotationService.ts`                                     | `HttpAnnotationService`（12 操作、强 ETag、幂等键）、`FixtureAnnotationService`、事件总线                                                                                            |
| Admin 侧栏    | `apps/admin-web/src/components/annotations/DocumentAnnotationSidebar.tsx`              | `role="tablist"` + 真实 `role="tabpanel"`、失锚分组、`@提及` 回复、权限显隐                                                                                                          |
| Admin 收件箱  | `apps/admin-web/src/components/annotations/AnnotationInboxDrawer.tsx`                  | 三分栏、状态与「仅看未读」、单条/全部已读、游标分页、`Escape` 焦点还原                                                                                                               |
| 验收脚本      | `docs/issues/evidence/P2-T120-acceptance.mjs`                                          | 模块 A/B + S1～S6；重跑用 `P2T120_FRESH=1 P2T120_RUN_LABEL=<label>`                                                                                                                  |

## 4. 重跑验收的具体前提

```bash
cd /Users/xiaogang/github/jacktea/DocFabric
export PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local
# Worker 镜像（含离线 typst / Noto CJK / mitex）已在本机：
docker images | grep docfabric-worker:p2t120
# 如缺失，先现构建（约 5～10 分钟）：
docker build -f deploy/docker/backend.Dockerfile --target worker -t docfabric-worker:p2t120 .
# 或让脚本自己构建：P2T120_BUILD_WORKER_IMAGE=1
node docs/issues/evidence/P2-T120-acceptance.mjs
```

其他可调环境变量：`P2T120_FRESH=1`（丢弃旧报告重建）、`P2T120_RUN_LABEL=round-N`、`P2T120_SKIP_BUILD=1`（跳前端构建）、`P2T120_WORKER_IMAGE=<tag>`。

宿主工具依赖：`docker`、`pdftotext` / `pdfinfo`（poppler）、`qpdf`、`mutool`。

## 5. 非目标边界（后续会话必须遵守）

- `P2-E26` 不覆盖 FAQ / Snippet / API Definition 的批注；不实现实时协同（Yjs，`P9-E01` 仍 `Deferred`）；不实现邮件/Webhook 外部通知；
- 批注**永不写入 KDoc JSON**、永不生成 Revision、永不改 WorkingCopy ETag、永不写 `outbox_events`——任何后续改动都必须保持这三条红线并补回归；
- 未经用户明确指令不 `git push`、不合并 `main`、不部署。

## 6. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P2-E26 六项均为 Done，无 Planned / Ready / In Progress）
2. docs/issues/phase-2/README.md 中 P2-E26 段落与 docs/issues/handoffs/P2-E26-closeout-next-session.md
3. docs/adr/ADR-062-document-inline-annotations-and-comments.md、docs/design/document-annotations-spec.md、docs/plans/document-annotations-plan.md
4. docs/issues/evidence/P2-T120.md 与 docs/issues/evidence/P2-T120-report.json

背景：文档划词批注与异步评论体系批次 P2-E26（P2-T115～P2-T120）已在分支 codex/document-annotations 上全部 Done / self_review_passed（自审，无独立第二执行者），本地提交未 push、未合并。P2-T120 已完成真实隔离全栈联合验收：连续两轮 102 checks、0 fail / 0 unverified / 0 pageerror、axe 0 critical·serious，覆盖空库 0001..0068（68 迁移 / 137 表 / 42 z_core_change）、存量 0067→0068 逐表逐字节无损升级、划词/跨段/重叠/整块锚定、L2 重匹配与 L3 失锚、WorkingCopy ETag 零碰撞、4 角色权限矩阵、审阅非阻断批准、归档 409、软删/还原/复制/彻底删除级联、@提及候选权限交集与撤权即时清零、跨空间/语种深链，以及 13 类导出/发布/搜索产物 100% 零批注污染；根级八项门禁全部 exit 0。

请先只做一件事并等我确认：
(a) 复核该批次的收口完整性（registry / STATUS / phase-2 README / spec / plan 状态行与证据链是否一致），列出任何不一致；或
(b) 按我的指示处理分支（合并回主分支 / push 到 origin / 保持本地不动），并给出精确的 git 命令清单与预期影响；或
(c) 启动新的独立任务（我会在消息里给出 Issue ID 与范围），此时按 AGENTS.md 的认领流程登记 Owner、基线与状态。

本轮不要自动开始任何新任务、不要 push、不要合并，除非我在消息中明确授权。
```
