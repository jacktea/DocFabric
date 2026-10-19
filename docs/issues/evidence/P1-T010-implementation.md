# P1-T010 — Effective permissions implementation

- Date / owner: 2026-10-19，Codex（GPT-6）。
- Actual cwd: `/Users/xiaogang/github/jacktea/DocFabric`。
- Fixed implementation baseline: `codex/phase-1-knowledge-core@7a3029f641ab2ecc38dec6288dccfc8f0f255079`，恢复时工作区干净。
- State: **Done / self_review_passed**；已完成单独自审，非独立审查。
- [Issue](../phase-1/P1-T010.md) · [Commands](P1-T010-implementation-commands.json) · [Fixed-baseline audit](P1-T010-implementation-audit.mjs) · [ADR-010](../../adr/ADR-010-effective-permissions.md)。

## Authority and specification

首次开工基线 `9403c3f79495d4b69306623bdab5d5722e710d7e` 的规格缺口与 Blocked 记录保留在历史 [decision](P1-T010-permission-decision.md)、commands 和 audit，未改写为通过。本次用户回答“采用上述规则”：Document 默认继承；自定义权限阻断普通成员上级读取 / 编辑 / 审核继承，仅按文档直接角色计算；Project 管理员保留治理，Organization 角色不自动取得 Project 访问。已写入 ADR-010，复核依赖与规格后 Blocked → Ready → In Progress → Review。

## Delivered behavior

- 四角色使用明确动作矩阵，按适用来源合成；返回 Project / Space / Document 来源及直接 / 继承标记。Organization membership 与显式 Project membership 是准入交集，不能混用角色。
- Space `inherit/restricted`、Document `inherit/custom` 落在真实 PostgreSQL 模式列和既有直接角色表。补充授权可提升动作，移除直接角色保留有效继承；Document 自定义模式切断普通成员的上级来源。Collection、Audience、owner 不进入策略。
- OpenAPI 0.4.0 的 GET/PUT `/projects/{projectId}/permissions` 是实际运行接口。GET 仅返回请求者的动作与来源，可用 action 检查动作；PUT 受管理权限、父范围、归档、目标成员准入及 If-Match 保护，显式修改一个直接角色 / 模式。缺失或不可见范围同形 404；可见但动作不足 403；无标题、计数或冲突正文泄露。
- 数据库保护最后合资格 Project 管理员，含直接关系移除 / 降级和使其失效的 Organization membership 移除。真实 SQL 两会话并发降权只能有一个提交。无 Organization membership 的历史 administrator 不计作可用替补；credential 撤销不受阻。
- Organization generation 行锁串行授权事务；Space/Document 授权与模式更新使 snapshot cursor 失效，撤销再恢复不复用旧 generation。权限 ETag 覆盖 actor、范围、完整视图和 generation；Project ETag 继续覆盖完整 Project 返回表示。创建重放在当前角色改变时刷新 authorization 与 ETag，避免返回旧管理员表示。
- 原 11 个 Space/Document 业务操作使用相同授权前置边界：未认证 / 不可见 / 动作不足 / 归档拒绝；允许路径仍诚实 501。未来业务写入必须在自己的提交事务内复用策略，不能把本次前置检查视为授权凭据。
- 新增 forward migration 0006，旧 0001～0005 保持原字节；旧正式 fixture 保留，Go/TS 严格接口及客户端重新生成。原型仅作规格依据，本项无 UI 改动。

## Actual validation

所有命令 cwd 同上，除注明失败修复的开发迭代外，以下均有 exit 0 的实测结果，详见命令账目：

- 根 `pnpm toolchain:check`、lint、test、build、validate-contracts、codegen:check。
- `pnpm core:integration`：一次性 PostgreSQL + 真实 HTTP / 两实例，212 条实际响应按正式 OpenAPI schema 和响应头校验；保留原 107 条 Project 回归，并增加四角色、继承/补充/自定义、跨项目隐藏、最后管理员、两类并发、角色降级重放、模式/授权 cursor 失效、非 ACL 标签和凭证撤销。
- 先应用 0001～0004，保留旧 identity；应用 0005 后写入实际 Project / Space / Document 直接角色，再升级 0006，核对授权仍在且模式默认 inherit；重放迁移无漂移。
- `PGDATABASE=docfabric_migration_smoke pnpm db:smoke`：六份迁移、24 表、幂等重放、漂移拒绝、DDL 回滚及原数据语义。
- `pnpm db:constraints`：空库与旧版本升级路径的原 ownership / membership / Primary / immutable history / 精确修订 / 乐观并发均通过。
- server:smoke / worker:smoke：真实二进制、配置/不可达拒绝、健康、未认证业务 401、SIGTERM / 零连接残留及 Worker 原重试/死信/并发领取语义。

## Limits and review

成功的权限检查仅证明授权允许，不表示内容编辑、送审、审核或发布业务成功。未实现 Space CRUD、WorkingCopy/Revision 服务、审核状态机、Site 发布、Team/SSO、成员 UI 或搜索；不启动 P1-T002/007/009。底层旧存量无合资格管理员的 Project 不自动补成员，由可信运维修复。Organization 行锁是保守一致性选择，未做吞吐或负载验证。

实现候选 `b71e1015dc38e4e5601e3e986b09a805ff082779` 先提交 Review；随后由同一模型单独自审全部 39 个差异文件与新增文件、生成接口/响应 visitor、动作与继承来源、鉴权/归档/If-Match 顺序、最后管理员与 SQL/API 并发、generation/完整表示/重放、212 条真实响应及失败修复记录。Review 审计 exit 0，保护 773 份历史/无关文件、93 个其他 Issue、9 个 Gate、原 56 条请求/响应 fixture、143 条协议 fixture、22 条 sequence 及五份历史迁移；224 个文档本地链接目标存在。根 test/build 在 Review 重验通过，最后 transport visitor 对齐后 212 条集成响应再次通过。没有将允许的 501 当作编辑/审核业务成功。

Review → 单独自审通过 → Done / self_review_passed，非独立审查。最终记录/交接提交不改变该候选的运行代码、API、迁移或生成物。后续候选 P1-T002，仅准备[新会话提示词](../handoffs/P1-T002-next-session.md)，仍 Planned / Owner 空，不自动执行。全部变更仅本地，未推送、部署或发布。
