# 下一会话提示词 — P7-T006 身份/授权/访问联合验收

在 `/Users/xiaogang/github/jacktea/DocFabric`，仅处理 **P7-T006 — 身份/授权/访问联合验收**。当前注册表中该项为 `Planned / outline`；直接依赖 `P4-EXIT`、`P7-T002`、`P7-T005` 均已 Done。本提示词先用于规格细化与准入复核；把 outline 补齐为 `execution`、经自审登记 `Ready` 后，才可认领实现。P7-EXIT 是独立门禁，不在本项内判定。

## 必须读取

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md` 的 Phase 7、`docs/issues/README.md`、`registry.json`、`DEPENDENCIES.md`、`phase-7/README.md`、`phase-7/P7-T006.md`、`GATES.md#p7-exit`。
- `docs/issues/phase-7/P7-T001.md`（Team/继承授权，含内联 Execution Record）、`docs/issues/evidence/P7-T002.md`、`P7-T003.md`、`P7-T004.md`、`P7-T005.md` 及各自 `logs/`；重点读取其中的 Limitations / 未验证项。
- [ADR-039](../../adr/ADR-039-team-inherited-authorization.md)、[ADR-040](../../adr/ADR-040-oidc-sso-identity.md)、[ADR-041](../../adr/ADR-041-private-site-runtime-access.md)、[ADR-042](../../adr/ADR-042-member-administration-and-permission-explanation.md)，以及 [ADR-009](../../adr/ADR-009-initial-identity.md)、[ADR-010](../../adr/ADR-010-effective-permissions.md)、[ADR-025](../../adr/ADR-025-site-audience-risk-confirmation.md)、[ADR-028](../../adr/ADR-028-public-reader-serving.md)、[ADR-030](../../adr/ADR-030-search-projection-isolation.md)、[ADR-035](../../adr/ADR-035-api-definitions-and-immutable-revisions.md)。
- 冻结设计决定、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型 `0b523ac9fb0c4e389336e37402f5789f`（项目成员与权限）、`e9d2f35c73af40ad81a8810966f4438a`（组织管理与身份集成）、`b66cb4a5efe4468491a2f325956e1247`（访问与鉴权）、`90647191150d44a895c72d854d15d2e9`（内部知识站与认证状态）、`6e31a1ecf5be41b091a4796604065458`（响应式与共享交互状态）。
- 当前实际契约：`api/openapi.yaml`（0.45.0 / 141 操作）、`api/PROTOCOL.md`、`api/fixtures/cases.json`（420）、`api/fixtures/protocol.json`（1015）、迁移 `0035_teams_and_inheritance.sql` / `0036_oidc_identity.sql`、Publication V1、admin/reader 搜索投影合同。核对已交付代码，不以计划路径代替实际路径。

## Git 基线与范围

- 运行 `git status --short --branch`、`git rev-parse HEAD`、`git log -5 --oneline`。当前分支应为 `codex/phase-7-internal-knowledge-access`，最近提交 `3987d9b`（P7-T002）；工作树含 2026-11-09 的状态文档同步改动（`README.md`、`registry.json`、`DEPENDENCIES.md`、`phase-5/6/7 README`），须保留，不得 reset/覆盖。
- 基线须包含 P7-T001～P7-T005 的交付与证据；当前 Phase 7 交付为本地提交，未 push/merge/deploy。不要新建或切换分支，除非用户明确要求。
- 本项是**联合验收**，不是新增产品能力：复用已交付的 Team/直接/继承授权、组织成员与有效权限解释、OIDC 会话、Private Site SSR/Hybrid、受限搜索。不得新增第五类角色、Team ACL、Collection ACL、受限用户组、JIT/SCIM 或 Audience 鉴权语义；不得改写冻结 Publication、Revision 或搜索投影隔离规则。
- 若发现验收必需的冻结契约缺口，先记录具体文件、冲突点和影响，暂停受影响部分并报告；不要用临时私有格式绕过正式 Contract。

## 必须先细化的内容

把 `phase-7/P7-T006.md` 的 outline 补齐为 `execution`，至少明确：

1. **有效权限矩阵**：直接授权、Team 继承、Project/Space 继承、Document 例外、组织准入（不产生 Project 角色）、最后管理员保护。用 `GET /projects/{projectId}/permissions/explain` 与 `getEffectivePermissions` 的真实返回构造矩阵，覆盖同一用户多来源叠加、移除直接授权保留团队来源、移除组织成员撤销 Team 归属与直接授权、最后组织/项目管理员 409。
2. **身份与站点访问**：OIDC authorize/callback/session/logout 的成功、未绑定 403 `ACCOUNT_NOT_LINKED`、已解绑/撤权 403、过期/撤销会话 401、state/nonce 单次消费、`returnTo` 白名单；Private Site 的匿名/过期 401、非成员 403、viewer 成员 200、资源读取、公开站点无效凭证回归、拒绝页零泄露、`no-store` 与 `Vary`。没有真实 IdP 时，用可复现的本地 stub IdP 或现有 fake Core 证据，并如实标注未验证项。
3. **受限搜索与撤权**：`searchSite` public 忽略凭证；restricted 无凭证 401、无 Project 角色 403、成员 200；拒绝体仅 problem 五字段，无标题/片段/计数/建议词；撤权/离组/会话撤销下一请求生效；查询固定数据库当前 `siteId` + `publicationId`，admin 草稿索引永不参与；引擎缺失 503 不返回旧结果。
4. **四角色与发布授权**：管理员/编辑者/审核者/查看者与 Project 管理员/站点负责人边界；构建/激活/回滚授权；Audience 仅为分类，公开站点非 Public 来源仍需管理员风险确认，不能替代真实鉴权。
5. **前端状态**：按批准原型核对加载/空/错误/401/403/键盘焦点/窄屏；fixture 文案不能证明权限，服务端权限必须由真实 Core 集成或真实栈脚本证明；截图不作为权限证据。

每项写明实际落点、测试文件/脚本、命令、cwd、预期失败路径和证据路径。把无法在本地验证的项（真实 IdP、生产反代/TLS/CDN、非 Chromium/屏幕阅读器）列入 Limitations，不写成通过。

## 验证与交付

- 根命令以 `package.json` / 当前工具链为准：`pnpm toolchain:check`、`codegen:check`、`validate-contracts`、`lint`、`test`、`build`、`db:smoke`、`db:constraints`、`server:smoke`、`worker:smoke`、`core:integration`。Go 使用 `.go-version` 固定的 1.25.5；若 shell PATH 漂移，按既有证据设置工具链路径。
- 至少新增/扩展一个真实栈联合验收脚本或 Go 联合套件，覆盖上述 1～4 的完整链路；复用 `scripts/reader-search-query-core.mjs`、`api-search-core.mjs` 的真实栈模式，注意 `DOCFABRIC_OIDC_SECRET_KEY`、私有 Site `DOCFABRIC_SITE_MODE=private` 与 Astro SSR 环境。脚本失败不得删除旧证据或放宽断言。
- 日志与证据放 `docs/issues/evidence/logs/P7-T006/` 与 `docs/issues/evidence/P7-T006.md`；记录实际命令、退出码、关键读数、截图路径（如有）和未验证项。
- 完成后先标 `Review`，复核差异、契约、权限矩阵、证据与依赖后再标 `Done`；无第二执行者时注明“自审，非独立审查”。同步 P7-T006 的 Execution Record、`registry.json` 与 `STATUS.md`。
- 本项 Done 后**不要**自动判定 P7-EXIT，也不要自动进入 Phase 8；P7-EXIT 需单独按 `GATES.md#p7-exit` 的三项退出标准复核。仅准备 P7-EXIT 交接提示词。
- 未获明确授权不 commit/push/merge/deploy；当前 Phase 7 分支交付保持本地。
