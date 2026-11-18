# 下一会话提示词：P2-T072

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T072「业务实体短 ID 生成器（newEntityID）与 KDoc/派生短 ID 切换」。不要自动执行后续任务。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T072.md、docs/issues/id-readability-plan.md、docs/design/id-readability-and-slug-spec.md、docs/adr/ADR-052-entity-id-readability-slugs.md，以及 P2-T070、P2-T071 的最终 Done 证据。

沿用当前活动分支（先核对 git status 与实际 HEAD，不 reset、覆盖或清理其他任务的工作）。复核 registry 中 P2-T070 与 P2-T071 的 Done 证据后，将 P2-T072 由 Planned→Ready→In Progress，登记 Owner 与精确基线。

本项为 Phase C-1（业务实体有序短 ID + KDoc/派生短 ID 切换，与存量 45～49 位长 ID 100% 平滑共存，不洗库、不重写历史 Manifest、不实现 Slug）：
1. 后端 Core ID 重构：
   - 新增 `backend/internal/core/id.go`：将 `randomToken()` 拆分为保持 32 字节/43 字符高熵的 `randomSecretToken()`（继续服务 Session/Bearer/API Token、OIDC state/nonce/PKCE、ETag、Cursor、临时密码）与 `newEntityID(prefix string) string`（48-bit 毫秒时间戳 + 32-bit `crypto/rand` 随机位 + 同进程单调递增与防并发碰撞，编码为 16 位小写 Crockford Base32 `{prefix}_{16位}`，总长 18～22 字符），并添加 `newTraceID()`（`"t_" + shortToken(16)`，18 字符）。
   - 将 `projects.go`、`spaces.go`、`collections.go`、`documents.go`、`assets.go`、`asset_folders.go`、`asset_cleanup.go`、`snippets.go`、`faqs.go`、`faq_categories.go`、`api_definitions.go`、`versions.go`、`sites.go`、`publications.go`、`publication_builds.go`、`publication_activation.go`、`publication_history.go`、`site_deactivation.go`、`site_previews.go`、`site_audience_risk.go`、`teams.go`、`org_members.go`、`identity.go`、`api_tokens.go`、`accounts.go`、`auth.go`、`revisions.go`、`faq_revisions.go` 业务实体主键切换为 `newEntityID(...)`；
   - 缩短 `site_navigation.go` / `publications.go` 中的 `"gen_" + digest[:12]`（16 字符）与 FAQ 路由 `"faq-" + digest[:10]`（14 字符）。
2. KDoc 编辑器短 ID：
   - 在 `packages/kdoc-editor/src/core/extensions.ts`、`documentLinks.ts`、`crossSiteDocumentLinks.ts`、`KdocEditor.tsx` 切换为 `shortId()` 生成 `b_` / `link_` / `xlink_` + 12 位小写 Base32 短 ID（14～18 字符），并确认通过 `kdoc-schema` V1/V2 校验与既有 UUID 文档兼容读取。
3. 兼容与测试：
   - 拆分 `backend/internal/core/token_test.go` 为高熵安全令牌测试与 `newEntityID` 单调性/高并发（>=10,000 goroutine）零碰撞/`core_id` 正则/OpenAPI `Id` 契约测试，并新增 `kdoc-editor` 短 ID 单测与老库存量长 ID 混用集成验证。

验证与交付：
- 执行 `pnpm toolchain:check`、`pnpm format`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 执行 `pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`、`node scripts/kdoc-render-consistency.mjs`。
- 记录工作目录、命令、退出码、候选 SHA、未验证项与证据到 `docs/issues/evidence/P2-T072.md` 和 `P2-T072-commands.json`。
- 完成后先标 Review，单独自审范围/差异/验证与依赖（注明自审，非独立审查），再标 Done；同步 Execution Record、`registry.json`、`STATUS.md`、`phase-2/README.md` 与 `ADR-052`。只做本地提交，不 push/merge/deploy。结束时给出下一候选 P2-T073 的可复制提示词。
```
