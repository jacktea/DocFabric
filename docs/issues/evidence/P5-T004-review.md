# P5-T004 — 自审记录（非独立审查）

- 日期：2026-11-07
- 审查者：ZCode (deepseek-v4.1-flash-eco) — 与实现同一模型/同一会话，**自审，不是独立审查**
- 基线：`codex/phase-5-faq` @ `e9c1193`；实现后工作树（未提交）
- 范围：P5-T004 全部新增/修改文件、契约、迁移、剧本、证据

## 审查方法与证据

1. 逐文件复核 `git diff` / 新增文件，重点：`site_sources.go`、`faq_publications.go`、`publications.go`、`publication_public.go`、`publication_activation.go`、`worker/publication_builds.go`、migration 0031、OpenAPI、admin 来源/风险/摘要、site-renderer FAQ 页与 loader。
2. 按 Acceptance Criteria 逐项反查真实证据：分类过滤/计数（浏览器真实点击 + 截图）、旧 Publication 冻结（真实修订/批准/归档后 manifest/payload/artifact sha）、来源不冒充 Space 池（resolution doc 池 1、FAQ 4、无副本/无第二身份）、读者只读激活 head（匿名 manifest/payload + 停用 404）、内部 ID 零泄露（浏览器文本 + 静态 HTML 扫描）。
3. 复跑根六项、四 smoke、`core:integration`、reader/admin 真实剧本；终态全部 exit 0（见 `P5-T004.md` §2）。
4. 检查历史面：Publication V1 schema、KDoc V1、Search projection schema、历史 30 份迁移、旧 fixtures 条目、历史截图均未被改写；`Publication V1` 字节由 git diff 确认零变更。

## 自审发现与处置

| # | 发现 | 处置 |
|---|---|---|
| 1 | 初版 FAQ 详情 route 含 `faqId`，使内部身份进入 HTML/URL；分类过滤 `data-*` 也直接用 categoryId | 改为 opaque route `faq-<digest>`、分类过滤键 `cat-<digest>`；真实剧本扫描 HTML/页面文本 0 泄露 |
| 2 | FAQ 页仍渲染空的“文档目录”左栏/抽屉，且 FAQ 分类不是 Site Navigation Folder | `ReaderLayout`/`Header` 增加 `hideNav`，FAQ 页隐藏文档目录并保留面包屑/主题/回退徽标 |
| 3 | 多 Locale 下 FAQ 页语言切换没有替代路线（`currentDocument` 为空） | Header 按 `faqId`/FAQ index 推导目标 Locale 路线；真实剧本点击 en→fr 成功 |
| 4 | 已归档 FAQ 分类的来源在 admin 下拉中无对应 option（分类列表默认只取 active） | 来源页取 `includeArchived:true`，归档选项标注“（已归档）”，新建默认仍选 active |
| 5 | 初版 Audience 报告只测 FAQ 单一身份；Document+FAQ 混合覆盖集未直接实证 | 集成测试把文档也设为 Customer，422 同时给出 `/documents/...` 与 `/faqs/...` 指针，确认集含两身份后快照 201 |
| 6 | 旧 space/collection 来源在 `categoryId` 缺省时被误判为“有分类” | `sourceCategoryID` 将缺省/null 折叠为无分类；既有 sources/nav/publications/joint 测试全部恢复 PASS |
| 7 | DB `core_site_source_scope` 仍只接受旧 kind，FAQ 来源写入 500 | 0031 内 `CREATE OR REPLACE` 扩展（同 Project 分类、无 Space/Collection、去重），触发器 identity 不变 |
| 8 | FAQ payload 合同未接入根 `validate-contracts`（被工具链判为 unowned） | 新增 `faq-payload-contract.mjs` 真实 Ajv 校验并注册到 `publicationFiles`/dispatch |
| 9 | FAQ 页 768px 分类按钮布局与筛选状态未验证 | 真实 Chrome 768px 断言 filter 在 list 之上 + 分类过滤键盘 Enter + 状态文案 |
| 10 | `SiteSourcesTab` FAQ 行保存 payload 可能带 `categoryId:null`（用户在未选分类时） | 后端 422（不发明默认分类）；UI 显示“选择 FAQ 分类…”，不静默保存非法来源 |

## 复核命令（自审复跑）

- `pnpm toolchain:check` / `lint` / `test` / `build` / `validate-contracts` / `codegen:check` → 全部 exit 0
- `pnpm db:smoke` / `db:constraints` / `server:smoke` / `worker:smoke` → 全部 exit 0
- `pnpm core:integration` → exit 0（2228 responses / 109 ops / 971 events / 88 manifests；`TestFaqPublicationIntegration` PASS，含混合 Audience/Document+FAQ 覆盖）
- `node scripts/faq-publication-core.mjs` → exit 0（20 exchanges / 17 PASS / 6 screenshots）
- `DOCFABRIC_ADMIN_SOURCES=1 node scripts/faq-management-core.mjs` → exit 0（144 exchanges / 15 PASS / 11 screenshots；P5-T003 原报告未改写）

## 结论

P5-T004 的实现、契约 additive、迁移 0031、后台/Worker/公开读取、admin/admin UI、reader 页面与真实栈证据均符合 Issue Scope 与 ADR-034；未发现需要阻塞 Done 的缺陷。仍存在 `P5-T004.md` §4 列出的未验证项（非 Chromium、SSO/受限运行时、FAQ 素材/snippet 视觉端到端、静态站点停用后页面撤回形态等），不以本自审声称独立审查或完整 V1 发布验收。
