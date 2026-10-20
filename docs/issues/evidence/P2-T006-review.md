# P2-T006 — 单独自审记录

- 自审：Codex (GPT-6)，2026-10-20。**同一执行者自审，非独立审查**。
- 固定开工 HEAD：`893ff07757886d11315434e5858a0c2106b90f76`。
- Review 实现候选：`75adea5f80e9227f42cf5db29b552fa7ef9ecdd2`（`75adea5`）。
- 自审结论：**self_review_passed**。

## 发现与自审复核项

1. **Space 归属单一性与不可变性**：
   - 属性面板清晰展示所属知识空间名称与链接，标注“空间不可变更”，未提供任何跨空间移动操作。
   - 单元测试与真实集成验证 SpaceId 在各项操作中保持完全不可变。
2. **Collection 归属修改的原子性、Primary 语义与 ETag 并发保护**：
   - 同一 Space 下支持 0..N 个 Collection membership。
   - Primary 集合最多一个且可为空，取消主集合后不自动替补；移除次级归属使用标准文案“移除”，未出现“同步/镜像/副本”等违规用语；移除集合归属不改变文档状态，不归档文档。
   - 集合归属更新通过 `PATCH /documents/{documentId}` 提交，强制发送 `If-Match: etag`；并发冲突时服务端返回 412 Precondition Failed 并被客户端妥善捕获。
   - 修改 membership 不产生新的 Revision（PostgreSQL `document_revisions` 计数保持不变），不复制 identity 或 WorkingCopy。
3. **Audience 五类一致性**：
   - 严格限定为 `Public / Customer / Partner / Internal / Private` 五类，无 Developer 或任意未定义枚举。
   - UI 明确标注“受众为内容分类，非 RBAC 访问权限”。
   - 单元测试覆盖非法受众拦截（抛出明确错误并拒绝保存），有效受众随 WorkingCopy 正常持久化。
4. **适用产品版本管理**：
   - Project 版本列表正确过滤展示；支持增删版本标签并去重；修改版本随当前草稿保存。
   - UI 明确提示“产品默认版本仅影响新建文档初始值，不更改既有适用版本”。
5. **Owner 元数据**：
   - 展示负责人头像首字母与名称，明确提示“负责人元数据不授予权限”。
6. **Locale 变体与契约缺口处理**：
   - 展示同一 identity 的多语言变体列表（`document.variants`），支持切换编辑；未保存修改切换时弹出二次确认防护。
   - OpenAPI 0.11.0 契约缺少追加变体端点（无 `POST /documents/{id}/variants`）；受控明示弹窗并暂停变体新建功能，坚守 ADR-012 单一 Document ID 聚合规则，严禁使用私有格式或通过 `createDocument` 伪造变体。
7. **合法引用检视与编辑**：
   - 自动扫描正文中引用的合法资源并呈现列表。
   - 图片 Asset AltText 完整支持三种合法语义：省略继承、显式空串（装饰图）、上下文覆写；严禁输出 `null` 破坏 KDoc schema。
   - Snippet 引用固定精确已批准修订号（>=1）；升级引用只修改消费者草稿并重新提审，不改写源 Snippet。

## 复验和保护

1. **全套验证命令通过**：
   - `pnpm toolchain:check`：exit 0
   - `pnpm lint`：exit 0
   - `pnpm test`：exit 0（含 34 项前端单元测试、9 项站点测试、61 项 KDoc Adapter 测试与 Go 测试）
   - `pnpm build`：exit 0（admin-web, site-renderer, core-client, kdoc-tiptap, backend 全部构建成功）
   - `pnpm validate-contracts`：exit 0（15 份迁移、KDoc Schema、Publication Schema、Core events、OpenAPI 49 项操作与幂等重放全数通过）
   - `pnpm codegen:check`：exit 0
   - `pnpm --dir apps/admin-web test`：exit 0（34/34 测试全绿，包含 5 项 P2-T006 专属测试）
   - `node scripts/admin-web-screenshots.mjs`：exit 0（新增 5 项 P2-T006 截图，34 项历史截图逐字节保护）
   - `node scripts/admin-editor-core.mjs`：exit 0（真实 PostgreSQL 17.2 + Go Core API + 真实浏览器端到端，111 次请求/响应校验通过）
   - `node docs/issues/evidence/P2-T006-audit.mjs`：exit 0（981 个历史文件逐字节保护，93 个其他 Issue、9 个 Gate、15 份迁移保持一致）
2. **临时资源清理**：
   - `admin-editor-core.mjs` 运行产生的临时 Docker 容器、存储容器和临时文件夹均在 `finally` 块中完整清理，无残留。

自审结论：**self_review_passed**，范围内无未决或阻断项，具备标记 Done 条件。下一候选为 P2-T007（已在 `docs/issues/handoffs/P2-T007-next-session.md` 中准备完整提示词，保持 Planned / outline / 未认领）。所有变更均在本地分支 `codex/phase-2-editor-admin`，未向外部推送或合并。
