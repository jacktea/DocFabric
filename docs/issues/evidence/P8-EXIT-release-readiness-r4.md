# P8-EXIT V1 发布就绪复判 r4（历史验收脚本同步与转正）

- **日期**：2026-12-13
- **分支 / 基线**：`codex/perf-bugfix` @ `1160cd375007ede2479235739dc7170b3d1f6792`（父提交 `7e349cb566ad12b3be61e48c45bdd728f7daf7d3`）。本次只改两套验收脚本与 ADR-047 一处表述；产品代码、OpenAPI `0.101.0` / 292 操作、迁移 `0001`～`0010` / 148 表均未变。实测先于提交，实测时两套脚本的字节与该提交一致。
- **Owner / Review**：ZCode（GLM-5.4）/ `self_review_passed`（自审，无独立第二执行者）
- **授权**：用户 2026-12-13 确认「更新脚本并转正」，并确认不重跑 10/10 根门禁（两套脚本各执行一次 + `lint`）。
- **前序依据**：[r3](./P8-EXIT-release-readiness-r3.md) · [r3 门禁台账](./P8-EXIT-release-readiness-r3-gates.json) · [本次台账](./P8-EXIT-release-readiness-r4-gates.json)
- **当前判定**：**`ready`**

---

## 1. r3 记 `not_ready` 的原因与 r4 的处置

实质冲突只有一条：一条旧断言和一个后来才加的功能对不上。

- **旧断言**（P6-T006 验收，`scripts/developer-portal-core.mjs`）：导出的 Portal 页面整页不得出现 `siteId`。
- **后来的功能**（P8-T004 访问统计）：静态导出页面内嵌 `<script type="application/json" data-reader-analytics-config>`，内容为 `{ siteId, coreBaseUrl }`。
- r3 已把「静态导出模式允许这一段带 `siteId`」写成 [ADR-047](../../adr/ADR-047-analytics-events-retention.md) 的正式例外，但脚本没有同步，仍退出 `1`。

另有两处属于同类问题（脚本落后于契约）：两套脚本仍使用 ADR-056 已退役的 Collection（Portal 的 `SiteSource.collectionId`，素材的 `POST /spaces/{id}/collections`）。

r4 经用户授权把两套脚本同步到现行契约与正式例外，并各实跑一轮。

## 2. 脚本改动明细

### 2.1 `scripts/developer-portal-core.mjs`

| 改动 | 性质 | 依据 |
| --- | --- | --- |
| `SiteSource.collectionId: null` → `rootNodeId: null` | 契约迁移 | ADR-056 |
| 静态导出：逐页断言恰一个 `data-reader-analytics-config` 岛屿，`deepEqual` `{ siteId, coreBaseUrl }`；窄化剥离该岛屿后，其余文本继续执行原 6 项零泄露断言，并追加 Core origin | 例外处理 + 收紧 | ADR-047「V1 发布就绪口径对齐」第 2 条 |
| 新增默认 Multi-Site 段：6 个路由的 HTML 零 `siteId` / 零 `coreBaseUrl`（含字面键名与其余内部标识）、岛屿恰为 `{ analyticsEndpoint }`、页面引用的客户端脚本零 `siteId` / 零 Core origin；直接向同源网关上报一次并查库确认落库 | 新增校验 | ADR-053 §5.1 |
| 一次性栈自备 `DOCFABRIC_OIDC_SECRET_KEY` 与 renderer 配置 | 运行前置 | P8-EXIT 首轮台账记录过缺该变量首跑失败；与 `asset-viewer-core.mjs` 既有做法一致 |
| 端口保留提取为 `freePort()`，构建函数泛化为 `buildRenderer()` | 去重，行为不变 | — |

同步前该脚本对整页做无例外的 `siteId` 字面断言。同步后唯一的例外是静态导出页的那一个岛屿，且岛屿本身被逐页精确校验。

### 2.2 `scripts/asset-viewer-core.mjs`

| 改动 | 性质 | 核对依据 |
| --- | --- | --- |
| 删除 `POST /spaces/{id}/collections` 与文档的 `membership` | 契约迁移 | ADR-056 |
| 本地代理同时剔除 `content-length` | 修复测试代理 | `fetch()` 已解压并去掉 `content-encoding`，上游 `content-length` 对应的是压缩后的长度 |
| 排序后显式点击首张卡片，并断言该卡片被选中 | 适配 | P2-T141 后右栏默认收起；原断言文案即「打开详情只读一张大图」 |
| 卡片标题 `h3` → `h2` | 适配 | 当前卡片标题元素是 `<h2>` |
| 类型过滤选项文案 → `全部类型` | 适配 | 当前选项文案 |
| 768px 详情面板：改为断言抽屉（`data-testid="asset-inspector-drawer"`）的 `aria-label` 与 `position: fixed`，并断言内联 `aside` 计数为 0 | 适配 + 收紧 | P2-T141：窄屏渲染为抽屉而非 `<aside>` |
| 弹窗定位改用可见标题：替换 `/^替换素材 · 生成 v\d+ 版本$/`、版本历史 `/^不可变版本历史 · \S+$/`、图片选择器与 PDF 附件选择器用精确名 | 适配 + 收紧 | Radix 以可见标题为弹窗命名，`aria-label` 不参与匹配 |
| 弹窗内「关闭」按钮取 `.first()` | 适配 | 共享弹窗在内容之后追加表头关闭按钮，`.first()` 仍是原页脚按钮 |
| 搜索框由 placeholder 改为 `getByLabel("搜索素材")` | 适配 | placeholder 文案已变；与第 7～10 步一致 |
| 第 22 步 `since(folderViewStart, contentPattern).length === 0` | **未改动** | 提交差异中不含该段 |

表中「收紧」是相对 r3 留存的适配 patch 而言：patch 里的 `[aria-label="素材详情面板"]`、`h2, h3`、`/替换素材/`、`/选择图片素材|从项目素材库插入图片/` 都比当前 DOM 宽松，r4 改为精确对应。

## 3. 实测

命令均在 `/Users/xiaogang/github/jacktea/DocFabric` 执行，`PATH` 前置 `/Users/xiaogang/.go/go1.25.5/bin`。

| 命令 | 退出码 | 用时 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| `node scripts/developer-portal-core.mjs` | 0 | 87s（20:03:05–20:04:32） | 12 条 PASS；Multi-Site 6 路由 + 2 脚本；19 次契约校验交互 | [developer-portal-core.log](./logs/P8-EXIT-release-readiness-r4/developer-portal-core.log) |
| `DOCFABRIC_ASSET_EVIDENCE_DIR=/tmp/docfabric-p8-exit-r4/asset-1 node scripts/asset-viewer-core.mjs` | 0 | 111s（20:04:49–20:06:40） | 36 组 PASS，含第 22 步 | [asset-viewer-core.log](./logs/P8-EXIT-release-readiness-r4/asset-viewer-core.log) |
| `pnpm lint` | 0 | 22s（20:15:27–20:15:49） | prettier 与 tsc 全过（最终树） | [gate-lint.log](./logs/P8-EXIT-release-readiness-r4/gate-lint.log) |

`lint` 共跑两次：两套脚本定稿后（20:08:11–20:08:32）与全部文档落盘后（20:15:27–20:15:49），均退出 `0`；归档的是后一次。

**隔离情况**：容器名 `docfabric-developer-<pid>`、`docfabric-assets-<pid>`（各带 `-storage`、`-meili`），宿主端口随机。两次运行前后 `docker ps -a --filter name=docfabric` 均只有 `docfabric-dev-{postgres,rustfs,meilisearch}-1`；`:5173`（node 49638）与 `:8080`（server 49599）的监听进程运行前后一致；运行后无残留进程、无残留容器。

## 4. 未重跑项与限制

- **10/10 根门禁本次未重跑**（用户确认）。依据：10 个根门禁都不执行这两套脚本，唯一读取它们的门禁是 `lint`（本次已重跑）；产品代码自 r3 门禁（19:07–19:15）以来未变，沿用 [r3 门禁台账](./P8-EXIT-release-readiness-r3-gates.json)。
- 两套脚本各只执行一轮。r3 的适配版素材脚本另有两轮 36/36 可作对照；Portal 的 Multi-Site 校验在本提交的脚本形态下只有本轮一次实测。
- 素材日志有 10 行 `console error`。脚本对 `console error` 只记录不断言，断言的是未捕获页面错误为 0（通过）。按出现位置，这些行对应脚本主动制造的负向路径：未登录时会话查询 401、注入的 503、损坏或不合规上传的 422、主动中断的请求（`ERR_FAILED`）、素材清理后的 404；另有登录前首屏 1 次 404，未定位到具体资源。
- 截图目录 `docs/issues/evidence/screenshots/` 被 `.gitignore` 忽略，本次 Portal 截图与素材截图（`/tmp/docfabric-p8-exit-r4/asset-1`）均不入库。
- 未测试非 Chromium 浏览器、真实外部 OIDC IdP、公网 TLS/CDN（同 r3）。
- 自审，非独立审查。

## 5. registry 更新

`P8-EXIT.release_readiness = { status: Done, owner: ZCode（GLM-5.4）, baseline: 1160cd37, result: ready, review: self_review_passed, evidence: evidence/P8-EXIT-release-readiness-r4.md, commands: evidence/P8-EXIT-release-readiness-r4-gates.json, handoff: handoffs/V1-merge-to-main-next-session.md }`。
