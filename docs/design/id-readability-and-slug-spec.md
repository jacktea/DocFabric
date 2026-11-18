# 实体短 ID 策略与管理端可读性治理 Spec

2026-11-18 · 本地交付及联合验收完成（对应 `P2-E17` / `P2-T068`～`P2-T073`），关联 [ADR-052](../adr/ADR-052-entity-id-readability-slugs.md)、[实施计划](../issues/id-readability-plan.md)。

## 1. 背景与现状盘点

### 1.1 ID 生成策略盘点（代码核实）

| 类别              | 当前实现位置                                                                                                                               | 算法与形态                                                                                                                                                                                                                             | 实际长度              | 问题                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------- |
| 核心业务实体主键  | `backend/internal/core/projects.go#randomToken`                                                                                            | 32B `crypto/rand` → `base64.RawURLEncoding`（43 位）+ 前缀（`p_`/`s_`/`c_`/`d_`/`a_`/`af_`/`ac_`/`sn_`/`faq_`/`fct_`/`api_`/`pv_`/`site_`/`pub_`/`bld_`/`act_`/`rb_`/`deact_`/`prv_`/`sac_`/`tm_`/`usr_`/`idp_`/`tok_`/`sess_`/`ed_`） | **45～49 字符**       | 过度复用 256-bit 秘密 Token 生成器；含 `-`/`_` 导致双击断选；无时间序 |
| 问题 TraceId      | `backend/internal/core/projects_http.go` 等                                                                                                | `"t_" + randomToken()`                                                                                                                                                                                                                 | **45 字符**           | 仅用于链路排障，无需 256-bit 全长                                     |
| KDoc 块 / 引用 ID | `packages/kdoc-editor/src/core/{extensions,documentLinks,crossSiteDocumentLinks}.ts`                                                       | `b-`/`link-`/`xlink-` + `crypto.randomUUID()`                                                                                                                                                                                          | **38～42 字符**       | 在引用诊断/块链接锚点中冗长难读                                       |
| 动态导航子节点 ID | `backend/internal/core/{site_navigation,publications}.go`                                                                                  | `"gen_" + sha256[:48]`                                                                                                                                                                                                                 | **52 字符**           | 纯派生标识占满导航节点属性面板                                        |
| 导航页面路由退化  | `apps/admin-web/src/components/sites/{SiteNavigationTab.tsx,siteNavigation.ts}`；`backend/internal/core/{site_navigation,publications}.go` | 前端 `slugify` 剥离中文后回退 `doc.documentId`；后端动态集合子路由直接拼接 `document` ID                                                                                                                                               | **47+ 字符 URL 路径** | 出现 `/d_m5GFhjjcVPBSWw_...` 不可读地址                               |

### 1.2 管理端不可读展示的三类分级

1. **A 类（不必要展示，应移除或用名称替换）**
   - `TeamsHub.tsx`：团队列表卡片第三行裸露 `tm_...`；成员选择项附带 `usr_...`。
   - `MembersPermissionsView.tsx`：授权目标下拉框 `团队名 (tm_...)`、成员选项 `姓名 (usr_...)`、作用域卡片裸打 `space s_...` / `document d_...`，且非 demo 模式下文档作用域要求手工输入 `documentId`。
   - `SpaceContentStructureTab.tsx` / `SnippetManagementView.tsx` / `SiteNavigationTab.tsx`：主列表或检查器直接打印 `ID: d_...`、`sn_...`、`nodeId`、`s_... / c_...`。
   - `DocumentReferencePicker.tsx` / `CrossSiteDocumentTargetPicker.tsx` / `DocumentEditor.tsx` / `ApiDefinitionDetailView.tsx` / `IdentityIntegration.tsx`：常规选项或副标题中无条件拼接全长 ID。
   - `SiteManagementView.tsx` / `SiteAccessTab.tsx` / `PublicationHistoryPanel.tsx` / `RevisionReview.tsx` / `ProjectSettingsView.tsx` / `ProjectSearchView.tsx` / `SiteSourcesTab.tsx`：本应显示用户显示名、组织名、空间名、分类名、版本 `key` 的位置直接输出了 `usr_...`、`org_...`、`s_...`、`fct_...`、`pv_...`。
2. **B 类（原本应可读但退化为不可读，必须修复）**
   - 站点导航手动添加中文标题文档时，因 `slugify` 剥离非 ASCII 字符而把 `doc.documentId` 作为 URL；动态集合节点展开也直接将 `documentId` 拼入路由。
3. **C 类（技术/审计确实需要，但呈现形态不合理）**
   - `SitePublicationTab.tsx` / `PublicationBuildPanel.tsx` / `PublicationHistoryPanel.tsx` / `SitePreviewTab.tsx` / `ProjectOverviewView.tsx` / `SiteThemeTab.tsx`：将 `pub_...` / `bld_...` 作为卡片和列表的主标题；缺少业务序号。
   - `DocumentEditor.tsx`（依赖健康/引用列表）、`GovernanceDashboardView.tsx`、`PublicationReferenceDiagnostics.tsx`、`SnippetManagementView.tsx`（引用明细）：展示 `targetId` 与 `b-<uuid>` 而缺少目标标题和块内容摘要。
   - `AssetManagementView.tsx` / `PublicationBuildPanel.tsx` / `OrganizationSettings.tsx` / `VersionManagementView.tsx`：完整 64 位 SHA-256 与系统标识缺少统一短显+复制规范。

## 2. 目标规范

### 2.1 新一代 ID 生成规范（`P2-T072` 落地）

1. **秘密令牌继续保持高熵**：`randomSecretToken()` 保持 32 字节 `crypto/rand` + `base64.RawURLEncoding`（43 字符），用于 Session、Bearer/API Token、OIDC 密钥态、强 ETag、分页游标。
2. **业务实体统一使用有序短 ID `newEntityID(prefix)`**：
   - 格式：`{prefix}_{16字符Crockford Base32小写}`（80 bit = 48-bit UTC 毫秒时间戳 + 32-bit `crypto/rand` 随机位，字符集 `0123456789abcdefghjkmnpqrstvwxyz`）。
   - 性质：不含 `-` 与 `_`（双击整段选中）；去除 `i/l/o/u` 避免人工抄写混淆；按字典序天然单调递增（改善 `COLLATE "C"` 列表排序）；完全满足 PostgreSQL `core_id` 与 OpenAPI `Id`（`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`）。
   - 总长示例：`d_01j9x7k3m8q2w4p9`（18 字符）、`tm_01j9x7k3m8q2w4p9`（19 字符）、`pub_01j9x7k3m8q2w4p9`（20 字符）。
3. **衍生与块 ID 同步收敛**：
   - 新建 KDoc 块与引用：`b_` / `link_` / `xlink_` + 12 位 Base32（14～18 字符）。
   - 导航派生子节点：`gen_` + 12 位摘要（16 字符）。
   - 新增 FAQ 匿名路由段：`faq-` + 10 位摘要（14 字符）。
4. **存量兼容边界**：不迁移或改写已落盘的旧 ID 与历史 Publication；后端与前端校验器始终同时兼容 45～49 位旧 ID 与 18～22 位新 ID。

### 2.2 前端不可读展示治理规范（`P2-T068` / `P2-T069` 落地）

1. **共享 `<CopyableId />` 组件**：
   - 统一提供 `value`、可选 `label`/`prefix`、`truncate`（默认保留前缀与首尾短段如 `pub_IHyen…3W` 或完整短 ID）、Tooltip 显示完整值、一键复制按钮（带 `"已复制"` 状态播报与可访问名称）。
2. **四条 UI 呈现红线**：
   - **主标题永远是业务可读名称/序号**，禁止将随机 ID 作为列表项、卡片、下拉选项的首要文本。
   - **重名消歧按需降级**：用户下拉框仅在同名时附带邮箱；团队/文档下拉框仅在同名时附带次级区分信息，不再无条件加 `(tm_...)` / `(usr_...)`。
   - **表单输入零裸 ID**：管理端常规操作（如配置文档级权限）禁止要求用户手工输入 45 位资源 ID，必须提供可搜索选择器。
   - **技术凭证归位**：仅开发者/API 集成/审计核对所需的 ID、SHA-256 统一使用 `<CopyableId />` 或放入“技术信息”字段。

### 2.3 业务序号、读模型显示名与可读 Slug（`P2-T070` / `P2-T071` / `P2-T073` 落地）

1. **站点快照与构建序号（`P2-T070`）**：
   - `publications` 新增站点内单调递增 `snapshot_no`（UI 呈现 `快照 #3`）；`publication_builds` 新增 `build_no`（UI 呈现 `构建 #5`）。迁移按 `created_at` 为存量回填。
2. **读模型展示名补齐（`P2-T071`）**：
   - Core 接口通过 Additive 可选字段返回人类可读名称与摘要，消除前端拼凑或裸露外键；**严格保留跨空间/无权目标 404 与掩码规则，禁止向无权限调用方返回目标标题**。
3. **Document / Collection Slug 与静态站 URL（`P2-T073`）**：
   - Document（同 Space 内唯一）与 Collection 增加可读 `slug`（创建时自动由标题英文/拼音转写生成，遇冲突自动加 `-2`/`-3` 后缀，支持在属性中受控修改）。
   - Site Navigation 手动添加（`P2-T069`）与动态集合解析/发布路由（`P2-T073`）优先使用可读 slug，消除 `/d_...`；历史无 slug 文档提供可预测短路径降级，不重写已激活 Publication 制品。

## 3. 范围与不变量保护

- **不变量保持**：Organization/Project、Space/Site 分离不变；Collection 不形成 ACL/导航不变；WorkingCopy 保存不生成 Revision、审核固定精确 Revision、批准不发布不变；四类角色与最后管理员保护不变；Build/Activate 分离与回滚复用历史制品不变；管理/读者两套搜索索引物理隔离与权限掩码不变。
- **兼容性**：OpenAPI 变更全部遵循 Additive 原则；KDoc V1/V2 对 `blockId` 的已有宽松正则约束继续兼容老块与新短块；V1 既有的其他 release-readiness 缺口（Analytics UTC 日界、Portal `siteId` 等）继续独立跟踪，不因本专项结案。
