# P3-T031 · 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 **P3-T031：管理端「slug 即地址」交互与平台地址联合验收**。需用户单独授权后 `Planned → Ready → In Progress`，认领时登记 Owner、开始状态与基线。**本提示词由 P3-T030 收尾准备，T030 已完成的实现与验证不可回改语义。**

## 开工前核对

1. `git status` / `git log -1`：预期分支 `codex/site-runtime-delivery`，基线以 P3-T030 认领登记的 candidate commit 为准。工作树可能仍含 P3-E08 规划文档（若用户未单独提交）；一律保留。
2. 契约基线：OpenAPI **0.75.0 / 190 操作 / 601 cases / 1343 protocol**、迁移 **0055（55 迁移 / 130 表）**、事件清单含 `site-default-runtime-set`。
3. 确认 registry 中 `P3-T031` 为 Planned、依赖 `P3-T030` 已 Done。

## P3-T030 已交付的可依赖事实

- 平台地址 = `(SiteRuntime.routing_mode, public_base_url, sites.slug)` 派生投影；每站至多一条 `managed_default`，始终 `active+verified`，无 revoke/restore/release/verify（全部 409 `ENTRYPOINT_MANAGED_DERIVED`），`set-primary` 可用。
- 写入口：`PATCH /sites/{id}/slug`（地址原地跟随，`syncDefaultEntrypoint` 省略或 true）、`PUT /sites/{id}/default-runtime`（`{runtimeId}`+强 If-Match；首次绑定创建、再次调用原地重绑）。
- `Site.defaultEntrypoint` 只读（可 null）；分享链接/「访问真实站点」回退顺序 `primaryEntrypoint ?? defaultEntrypoint`。
- 冲突码：`SITE_SLUG_EXISTS`（组织内 slug）、`ENTRYPOINT_CONFLICT`（全局地址占用，含跨组织共享 host；提示需给「换 slug 或换运行时」两个出口）、`updateOrganizationSiteRuntime` 级联冲突也走 `ENTRYPOINT_CONFLICT`。
- 真实栈行为已验证：改 slug/切运行时/改运行时基址均在渲染器 resolve TTL（2~5s）内生效且渲染器不重启（脚本 `scripts/p3-t030-slug-derived-e2e.mjs` 可复跑）。
- 旧 `scripts/site-runtime-e2e.mjs` 的 stage 6/7（P3-T025/T026/T027 批次）仍断言旧的 managed 撤销/还原/释放流程，**对新语义已过期**：T031 联合验收时需把这些段落改写为新语义（revoked/released 历史仅剩租户行；managed 段改为原地迁移断言），不要直接重跑旧批次期待通过。

## T031 范围（Admin 交互 + 全栈联合验收）

1. `apps/admin-web`：
   - 站点设置/建站处「slug 即地址」交互：slug 输入旁实时派生地址预览（读取 `Site.defaultEntrypoint`/组织运行时），冲突 409 时展示「换 slug 或换运行时」双出口文案；
   - 「域名与入口」页：平台入口改为只读卡片（派生地址、绑定运行时、`setSiteDefaultRuntime` 切换控件），移除对 managed 行的撤销/还原/彻底删除按钮（租户 custom_domain/external 保留三态生命周期全部操作）；
   - 分享链接与 OpenLiveSiteButton 采用 `primaryEntrypoint ?? defaultEntrypoint`；
   - `FixtureSiteRuntimeService`/测试镜像同步（slug 预览、只读平台入口、409 文案、`syncDefaultEntrypoint` 不再发送或恒 true）。
2. 验证：`apps/admin-web` lint/test/build；真实栈 E2E（改写 `site-runtime-e2e.mjs` 或新增批次）：改 slug 旧地址 404/新地址 200 ≤TTL 渲染器不重启、切运行时、运行时基址级联、跨组织同 host 409、租户地址全生命周期回归、主入口撤销回退平台地址、axe 0、1440/390 无横向溢出。
3. 证据 `docs/issues/evidence/P3-T031.md`；完成后 Review → 自审（注明）→ Done；同步 registry/phase README；STATUS 快照仅批次收口时更新。

## 常见陷阱（T030 遗留经验）

- `set-primary` 是无体 POST；`setSiteDefaultRuntime`/`updateSiteSlug` 必须带强 If-Match（428/412）。
- `boolean::text` 在 PG 返回 `true/false` 不是 `t/f`（断言字符串易错）。
- 幂等键 `^[A-Za-z0-9_-]{16,128}$`（测试造键注意长度）。
- LIVE_CONTRACT 重放会把每个响应对 OpenAPI 校验：测试里 SQL 直插的 `sites.draft` 必须是完整合法 SiteDraft。
- prettier 管辖 `api/**`（含 openapi.yaml/fixtures）与 `scripts/*.mjs`；改后必须 `pnpm codegen` 重跑；docs markdown 不在范围。
- 事件操作枚举在 `api/events/change.schema.json`：新增操作要登记（validate-contracts 会校验 outbox 重放）。
- Go 固定 `PATH=/Users/xiaogang/sdk/go1.25.5/bin:$PATH`、`GOTOOLCHAIN=local`；`pnpm --dir backend test` 不存在。
- 不 push、不合并、不部署；一次完成 T031，P3-E08 收口后再议后续候选。
