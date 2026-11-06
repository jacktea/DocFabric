# P4-T005 自审记录（自审，非独立审查）

- Reviewer: ZCode (GLM-5.3-Flash)——同一执行者、同一会话内自审；无第二执行者，非独立审查。
- 审查对象：本工作区全部 P4-T005 变更（实现后、标记 Review 前的完整差异）。
- 方法：逐文件复核范围与差异、复跑全部根门禁/smoke/真实栈命令、按「必须保持的产品语义」五条逐条对照、对拒绝路径与泄露面做对抗式检查。

## 1. 范围与差异复核

- `git diff` 全量走查：owned 集合外的历史文件零改动（`P4-T005-audit.mjs` 的 1959+ protected 逐字节比对为证）。
- P4-T004 继承交付物：sha256 pin 全部一致（唯一例外 `reader_test.go`——其投递事实断言随本项交付更新，理由已在偏差 3 双录）。
- 无借机重构：Header 仅移除陈旧「Phase 4 未开放」文案与对话框；`renderer-ssg.test.ts` 仅更新因本项交付而过期的两条断言并新增 search 页断言。

## 2. 产品语义逐条对照

1. **读者仅检索当前 Site Active Publication**：handler 每请求 `LoadServingPublication` 四要素 gate + manifest access.mode 检查；filter 固定 DB head。真实栈 head 绑定段（停 Worker 激活期间 total=0）实证陈旧 family 永不可见。✓
2. **权限/可见性查询期解析**：读者投影无权限字段（Schema 封闭）；匿名查询无索引授权面；Audience 仅随 hit 透出（与公开读取 manifest 同暴露面）。拒绝路径五字段断言（集成套件 + 真实栈）。✓
3. **激活/回滚原子生效**：真实栈回滚段回到 cycle1 内容且 cycle2-only 内容不可查；切换窗口由 head 绑定兜底。✓
4. **浏览器禁直连引擎**：页面仅经 core-server 匿名 API；`validateBrowserIsolation` 0 违规（含新文件）；searchApiUrl 单测断言无引擎端口。✓
5. **Audience 只是分类**：无 audience 过滤参数、无授权语义；公开站点非 Public 来源风险确认语义在发布生成门禁（P3-T011），查询不扩权。✓

## 3. 对抗式检查与发现

| # | 检查 | 结果 |
|---|---|---|
| 1 | 高亮注入：`escapeHighlightHtml` 先全转义再还原 `<mark>`；单测覆盖 `<script>`/`<img onerror>`/引号/属性注入 | 通过（还原路径仅固定 mark 对） |
| 2 | 内部身份泄露：hit 不含 siteId/publicationId/indexId/documentKey（契约 + handler + 浏览器渲染三层断言）；读者页烘焙常量仅 siteId+网关地址（网关所需的部署事实，非授权凭证） | 通过 |
| 3 | 拒绝路径泄露：404/503 body 恰五字段；空查询 total=0 零 items；错误态 UI 无存在性提示 | 通过 |
| 4 | URL 状态注入：`parseSearchUrl` 对手改 URL 容错（非法 locale/负 offset 归默认）；单测覆盖 | 通过 |
| 5 | 分页越界：offset 超 total 时 Meili 返回空页、total 仍真实（不泄露更多存在性）——真实栈分页段覆盖 | 通过 |
| 6 | fixture 模式诚实性：无配置时 offline 态、无假结果（SSG 断言 `data-test="search-hit"` 缺席） | 通过 |
| 7 | **自审发现并已修复**：`renderPagination` 内局部变量 `window` 遮蔽全局，同函数先前 `window.location.search` 读取进入 TDZ，minify 后仍复现 → 渲染结果时抛 ReferenceError 被 catch 转 503 错误态。重命名为 `range` 并加注释；真实栈旅程复跑验证（该缺陷是首次旅程失败的根因） | 已修复 |
| 8 | **自审发现并已修复**：`DOCFABRIC_CORE_URL` 采用 reader-loader 约定含 `/api/v1` 前缀，而页面网关配置以根地址烘焙——两约定并存导致构建出的页面 fetch 404。页面侧归一化（`replace(/\/api\/v1\/?$/,"")`），与 loader 双兼容 | 已修复 |
| 9 | Meili `last` 匹配策略下末位 token 可选导致回滚断言假阳性（`deploy guide 1 v2` 仍命中 cycle1 doc1）——判别 token 移到非末位（`v2 switched`） | 已修复（脚本层） |
| 10 | 旅程诊断：waitForSelector 超时时转储 config island/可见态/console errors/状态文本，客户端缺陷可从日志观察 | 已加入 |
| 11 | **自审发现并已修复（产品缺陷）**：`searchSite` 是首个浏览器跨源调用 Core 的操作，静态读者站为独立 origin，无 CORS 头时浏览器旅程全失败。修复：server 中间件仅对 `/api/v1/public/sites/*` GET/OPTIONS 追加通配 ACAO；集成套件双向断言（公开路径必须带、认证路径必须不带、OPTIONS 204）；ADR-030 Addendum 记录 | 已修复 |
| 12 | CORS 最小面复核：通配 ACAO 仅覆盖匿名 `/api/v1/public/sites/*` GET/OPTIONS；简单 GET 无预检；认证操作响应头断言为空 | 通过 |
| 13 | 页面 `waitForFunction` 闭包捕获 Node 变量（页面上下文不可见）——改为参数传递；该错误属脚本层 | 已修复 |
| 14 | 激活投影轮询与 `EnsureReaderIndex` 设置任务的瞬态竞速（400 invalid_document_filter）——轮询按未就绪处理，收敛断言仍要求真实文档数，不掩盖配置错误 | 已修复（脚本层） |

## 4. 复跑记录

自审阶段全部命令复跑见 [台账](P4-T005-commands.json) 尾部条目：根六项、四 smoke、`core:integration`、`go test ./...`、真实栈 `reader-search-query-core.mjs`、管理端双回归、`P4-T005-audit.mjs`（Review 状态）全部 exit 0；历史 `P4-T004-audit.mjs` exit 1 如实双录未放宽。

## 5. 结论

实现、验证与证据满足 Issue 规格与 AGENTS.md 交付要求；全部真实失败已入账并修复；未验证项已在证据 Limitations 如实登记。建议标记 Done / self_review_passed（自审，非独立审查）。
