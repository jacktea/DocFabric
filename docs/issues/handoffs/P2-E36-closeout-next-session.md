# P2-E36 批次收口交接说明

- Epic: [`P2-E36`](../phase-2/README.md#p2-e36)（`P2-T169`～`P2-T177` 全部 **Done / `self_review_passed`（自审）**）
- Branch: `codex/p2-e36-multi-type-documents`（基于 `main@1ad7d648ee12529bbb2d847ede4de620e4cc234a`，本地提交完备，未 push / 未合并 `main` / 未打 tag / 未发布部署）
- Date: 2026-12-23
- ADR / Spec:
  - [`ADR-082`](../../adr/ADR-082-multi-type-documents-and-standalone-board.md)（修订 ADR-056 / ADR-064 / ADR-078，扩展 ADR-057）
  - [`multi-type-documents-spec.md`](../../design/multi-type-documents-spec.md)

## 1. 批次完成总览

| Issue | 主题 | 状态 | 证据 |
| --- | --- | --- | --- |
| `P2-T169` | 企业多类型文档与独立画板支持：功能规格与实施拆解入口（父条目） | `Done` / `self_review_passed`（自审） | [`P2-E36-code-review.md`](../evidence/P2-E36-code-review.md) |
| `P2-T170` | 文件文档基础闭环：目录树叶子扩展、流式上传与安全友好下载页 | `Done` / `self_review_passed`（自审） | [`P2-T170.md`](../evidence/P2-T170.md) |
| `P2-T171` | 文档中心在线预览：自研 `pdf-viewer` 纯预览接入与图片/纯文本安全预览 | `Done` / `self_review_passed`（自审） | [`P2-T171.md`](../evidence/P2-T171.md) |
| `P2-T172` | 文件不可变版本链、轻量编校审阅工作台与权限治理联动 | `Done` / `self_review_passed`（自审） | [`P2-T172.md`](../evidence/P2-T172.md) |
| `P2-T173` | 独立画板（`board`）完整闭环：高频可变草稿、里程碑快照与低频审校 | `Done` / `self_review_passed`（自审） | [`P2-T173.md`](../evidence/P2-T173.md) |
| `P2-T174` | 发布站点（`site-renderer`）多类型发布、快照冻结与三模式读者端体验 | `Done` / `self_review_passed`（自审） | [`P2-T174.md`](../evidence/P2-T174.md) |
| `P2-T175` | `.dfpkg` v2 原生无损迁移、跨格式导出忽略与 CLI 适配 | `Done` / `self_review_passed`（自审） | [`P2-T175.md`](../evidence/P2-T175.md) |
| `P2-T176` | 双端全文搜索投影与 AI / RAG 隔离边界 | `Done` / `self_review_passed`（自审） | [`P2-T176.md`](../evidence/P2-T176.md) |
| `P2-T177` | 全闭环真实隔离栈端到端联合验收、存量升级演练与容器构建验证 | `Done` / `self_review_passed`（自审） | [`P2-T177.md`](../evidence/P2-T177.md) |
| Review | 双轴代码审查（Standards + Spec）与 7 项统一修复（`b100c0e6` / `0c171059`） | `self_review_passed`（自审） | [`P2-E36-code-review.md`](../evidence/P2-E36-code-review.md) |

## 2. 关键代码与契约锚点

- **数据库与契约**：
  - 前向迁移 `backend/migrations/0020_multi_type_documents.sql`（`20` 有序迁移 / `142` public 表 / 维持 `45` 个 `z_core_change` 触发器；`0001..0019` 零改动；独立 `pnpm db:constraints` 在 `0c171059` 退出 `0`）。
  - `api/openapi.yaml`：`0.110.0` / `350` operations / `1098` contract cases / `2582` protocol cases；`codegen:check` 与 `validate-contracts` 全绿。
  - `packages/publication-schema/schema-v3.json`：可选 `files[]`、`boards[]`（含 `extractedText`）与 `navTarget` 扩展，V1/V2/旧 V3 完全兼容；站点 `SiteDraft.includeNonKdocFiles`（默认 `true`）存 `sites.draft` JSONB。
  - `packages/package-schema/`：`.dfpkg` `formatVersion: 1 | 2`（48 条矩阵用例；纯 KDoc 维持 v1 与 8 MiB，含 `file`/`board` 自动升 v2 支持 100 MiB 流式读写）。
  - `packages/search-projection-schema/`：物理隔离双索引增量可选字段（66 条矩阵用例；`file`/`board` 使用 BCP-47 `locale: "und"`，复用 `documents` `z_core_change` 触发器且不扰动画板 `metadata_version`）。
- **离线组件与安全**：
  - `vendor/packages/jacktea-pdf-viewer-{core,component}-0.1.29.tgz` + `scripts/sync-pdf-viewer-tarballs.mjs` + `scripts/sync-pdfjs-runtime-assets.mjs`（`admin-web` 与 `site-renderer` 双端 `pdfjs-dist@5.4.530` 各 193 文件）。
  - 共享 HTTP `Range`（`backend/internal/core/http_range.go`）、`zip.Store` 零缓冲分片读取、魔数/SVG 净化检测（含 `.dfpkg` v2 导入 `prepareImportedFileBlob` 与 `offset > 0` 内联范围复核）、强制沙箱附件头（含非 `zip.Store` 回退路径与受限站 `Vary: Cookie, Authorization`）。
  - `backend/internal/core/{document_annotations,domain_annotations,document_templates,ai_authoring,ai_translate,ai_cross_entity}.go` 统一非 `kdoc` 拒绝路径；`worker/chunk_projection.go` 双端排除非 `kdoc`。
- **端到端验收与镜像**：
  - `scripts/p2-t177-multi-type-documents-e2e.mjs`（两轮连续通过：`P2-T177-e2e-round1.json` / `round2.json`，8/8 模块 PASS，0 pageerror，11/11 桌面与移动视口 `axe` 0 违规）。
  - `deploy/docker/site-renderer.Dockerfile`：`docfabric/site-renderer:p2-t177-check` 构建通过（`265MB`，较 `258MB` 基线 `+7MB`，`prune` + `smoke ok`）。

## 3. 非目标边界与诚实残余限制

- **未改动红线**：未修改历史迁移 `0001..0019`；未修改外部仓库 `/Users/xiaogang/github/jacktea/pdf-viewer`；未执行 `git push`、合并 `main`、打 tag 或发布部署；不引入 LibreOffice/OnlyOffice、OCR、ClamAV、AI/RAG 非 KDoc 接入或项目级画板台账页。
- **诚实残余限制**：
  1. `deploy/docker/backend.Dockerfile`（`--target server`）仅完成 `console` 阶段验证；`cli-dist` 因容器默认直连 `proxy.golang.org` 滞留超过 4m38s 被取消，`worker` target 未构建（待 CI 或配置 `GOPROXY` 的环境复验）。
  2. `file` / `board` 暂无文档级 `audience` 列（当前回退 `spaces.default_audience`，避免新增 `0021` 迁移）。
  3. 上游 `@jacktea/pdf-viewer-component@0.1.29` 无内置 `print`/`find` 工具栏按钮，且首帧后会异步调用 `loadedDoc.getData()` 拉取整份 PDF（见 `ADR-082` §6）。
  4. `apps/site-renderer/src/components/BoardLanding.astro` 含轻量 `<script is:inline>` 实现缩放与无冻结 PNG 时的 Canvas 导出（无框架/设计器 JS，但非严格零 JS）。
  5. 本批次全部复核均为单模型 `self_review_passed（自审）`，无独立人工第二审查者。
  6. 若干代码坏味道（`readFileUploadMultipart`/`readFileVersionUpload` 重复、`board_documents.go`/`BoardDocumentView.tsx` 体积偏大等）未在本批次做大范围重构。

## 4. 下一阶段待调度事项（未经授权不自动执行）

1. **分支集成与发布复验（需用户明确授权）**：
   - 将 `codex/p2-e36-multi-type-documents` 合并至 `main` 并推送 `origin/main`；
   - 在 CI 或配置 `GOPROXY` 的环境中复验 `deploy/docker/backend.Dockerfile`（`server` 与 `worker` 目标）及远程 GitHub Actions；
   - 按需走 `.agents/skills/release/SKILL.md` 发布新版本（beta / 正式版）。
2. **下一规划批次**：`v1.2-B` 企业身份与细粒度安全（尚未立项，见 [`P8-E11-closeout-next-session.md`](P8-E11-closeout-next-session.md)）；`P9-E01`（Yjs 实时协同）继续维持 `Deferred`。

## 5. 可直接复制的下一会话启动提示词

```text
DocFabric 的 P2-E36（企业多类型文档与独立画板支持，P2-T169～P2-T177，ADR-082）已在分支 codex/p2-e36-multi-type-documents 全部本地完成、通过双轴代码审查与 7 项统一修复（b100c0e6 / 0c171059）并自审收口（Done / self_review_passed），尚未 push、合并 main 或打 tag。

请先按 AGENTS.md 读取：
1. AGENTS.md、STATUS.md
2. docs/issues/handoffs/P2-E36-closeout-next-session.md
3. docs/issues/evidence/P2-E36-code-review.md 与 docs/issues/evidence/P2-T177.md

在获得我的明确授权前，请勿执行 git push、合并 main、打 tag 或启动新批次；先汇报当前分支状态与可选下一步：
① 授权将 codex/p2-e36-multi-type-documents 合并到 main、补跑 backend.Dockerfile（server/worker）镜像构建并触发 CI/发布流程；
② 立项并规划下一优先批次 v1.2-B（企业身份与细粒度安全）；
③ 针对残余项（如 file/board 文档级 audience 迁移 0021 或上游 pdf-viewer 升级）单独立项优化。
```
