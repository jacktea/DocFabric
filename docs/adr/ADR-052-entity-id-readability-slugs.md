# ADR-052 — 实体短 ID 策略、业务序列号与可读展示/路由规范

- 日期：2026-11-18
- 状态：Proposed（Phase A、B 和 C-1 已本地交付并验收，Phase C-2 等待 `P2-T073` 的 Slug 与联合验收）
- 关联：`P2-E17` / `P2-T068`～`P2-T073` · [Spec](../design/id-readability-and-slug-spec.md) · [实施计划](../issues/id-readability-plan.md)

## Context

切换前，`backend/internal/core/projects.go` 将同一份 32 字节（256-bit 密码学随机，`base64.RawURLEncoding` 固定 43 字符）生成器 `randomToken()` 同时用于**秘密凭据/随机令牌**（Bearer Token、Session、API Token、OIDC `state`/`nonce`/`verifier`、强 ETag、分页 Cursor）与**全部业务实体主键**（拼接 `p_` / `s_` / `d_` / `tm_` / `pub_` / `bld_` 等前缀后长达 **45～49 个字符**）。

同时，KDoc 块与引用 ID（`b-${crypto.randomUUID()}`，38 字符）、动态导航子节点（`gen_` + 48 位 SHA-256 摘要，52 字符）偏长；在前端管理端多处列表中还存在把裸 ID 当成卡片主标题、将 `(tm_...)` / `(usr_...)` 塞进常规选择器括号、用 `userId`/`spaceId`/`organizationId`/`versionId`/`categoryId` 代替可读名称、以及中文文档在 `SiteNavigationTab` `slugify` 时被剥离后直接回退为 `/d_...` 长路径的问题。

PostgreSQL `core_id` 域（`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`）与 OpenAPI `Id` 模式（`minLength: 1, maxLength: 128`，相同正则）均允许 1～128 字符的字母数字/下划线/连字符标识符，这使我们可以在**零历史数据破坏、零中断既有快照**的前提下平滑演进。

## Decision

1. **严格拆分“秘密令牌”与“业务实体主键”生成器**：
   - 保留 `randomSecretToken()`（32 字节 / 43 字符 `base64.RawURLEncoding`）专门服务于密码学秘密凭据、Session、API Token、OIDC 临时态、强 ETag 与分页游标；`token_test.go` 的 43 字符秘密令牌基线继续维持。
   - 新增 `newEntityID(prefix string) string` 专门用于业务实体主键（新生成的实体）：采用明文前缀与 16 位小写 Crockford Base32 编码（`{prefix}_{16位编码}`，总长 **18～22 字符**）。编码由 48-bit 毫秒时间序和 32-bit 后缀组成。每个新逻辑毫秒以密码学随机数初始化，随后在同进程内递增，并处理时钟回拨和后缀溢出。同前缀按 `COLLATE "C"` 排序与生成顺序一致。
   - 同步缩短新建 KDoc 块与引用 ID（`b_`、`link_`、`xlink_` + 12 位小写 Base32，14～18 字符）、动态导航子节点 ID（`gen_` + 12 位摘要，16 字符）及新增 FAQ 公开路由短摘要（`faq-` + 10 位摘要）。
   - **存量兼容**：所有数据库外键、OpenAPI 校验器、KDoc Schema 与历史快照继续接受既有 45～49 位和 38 位 UUID 标识符；不做存量主键批量洗库，避免破坏不可变 Publication、引用绑定与审计记录。
2. **发布快照与构建引入单调业务序列号（`snapshotNo` / `buildNo`）**：
   - 为不可变 `publications` 增加站点维度单调递增业务序号 `snapshotNo`（`#1, #2, ...`），为 `publication_builds` 增加 `buildNo`。
   - `pub_...` 与 `bld_...` 仍作为全局不可变精确主键保留用于 API 与审计溯源，但 UI 主标题优先显示业务序号与创建时间（如 `快照 #3`、`构建 #5`），ID 退居次级 `<CopyableId />` 展示。
3. **API 读模型以 Additive 方式补齐关联展示名，严格维持权限掩码边界**：
   - 在 Sites、Access Risk、Publications/Builds/History、Editorial Decisions、Admin Search、Dependency Health、Snippet References 等读模型 DTO 中新增可选人类可读展示字段（如 `ownerDisplayName`、`actorDisplayName`、`confirmedByDisplayName`、`deactivatedByDisplayName`、`spaceName`、`categoryNames`、`versionKeys`、`targetTitle`、`sourceTitle`、`blockExcerpt`）。
   - **权限掩码红线不退让**：对无权读取的跨空间/隐藏文档目标，继续保持既有 404/掩码行为与“受限目标”占位，绝不借展示名字段泄露未授权文档标题或私有元数据。
4. **管理端展示层级统一规范与 Document/Collection 可读 Slug**：
   - 建立共享 `<CopyableId />` 原语与三层展示规范（A 类冗余裸 ID 移除、B 类中文路由退化修复、C 类必要技术 ID 短显+复制）。
   - 为 Document 与 Collection 增加可选可读 `slug`（创建时自动根据标题音译/拼音生成且允许受控编辑），并在站点导航与动态集合路由生成中优先消费可读 slug，消除公开站点与导航树中的 `/d_...` 长乱码路径。
   - 已激活 Publication 与历史不可变快照保持冻结，不追写已发布路由。

## Alternatives and Consequences

- **直接缩短现有 `randomToken()` 的字节数**：会导致 Session Token、API Token、OIDC `state`/`verifier` 熵被一并削弱，存在安全退化且打破 `token_test.go` 契约，故拒绝。
- **使用纯递增整数或仅前端视觉截断而不改 ID 生成器**：纯整数暴露业务规模且不利于跨实体前缀辨识；仅前端截断则无法解决 URL 路径、API 调试、引用选择与 `ORDER BY id COLLATE "C"` 无序问题，故采用“业务序号 + 有序短 ID + 可读 Slug”组合方案。
- **代价**：Phase B/C 需要两次小幅 Additive OpenAPI 扩展与迁移（`snapshot_no`/`build_no`、可读展示字段、`slug`），并要求实施阶段在真实 PostgreSQL/Core/Admin/Renderer 上回归新旧 ID 混存与权限掩码。

## Acceptance and Rollback

- 各子阶段（Phase A 纯前端、Phase B 读模型与序号、Phase C 短 ID 与 Slug）独立提交并保留完整向后兼容：回退前端展示不触及持久化；Phase B/C 采用只增不删 Additive 契约，旧 ID 与历史 Publication 全程保持有效。
- 本 ADR 当前为 `Proposed`（其中 Phase A-1 [P2-T068](../issues/phase-2/P2-T068.md) `0faf38e`、Phase A-2 [P2-T069](../issues/phase-2/P2-T069.md) `ed7de6d`、Phase B-1 [P2-T070](../issues/phase-2/P2-T070.md) `e6323f3`、Phase B-2 [P2-T071](../issues/phase-2/P2-T071.md) `a0846a1` 与 Phase C-1 [P2-T072](../issues/phase-2/P2-T072.md) `a075e01` 已完成本地实现与验收）。P2-T072 复验了新旧实体 ID 和 UUID 块共存、历史快照读取和冻结完整性，见[验证证据](../issues/evidence/P2-T072.md)。`Accepted` 待 P2-T073 完成 Slug、动态集合路由和真实全栈联合验收。
