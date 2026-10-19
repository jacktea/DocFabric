# ADR-009 — Initial identity and Project scope

- Status: Accepted
- Date: 2026-10-19
- Scope: P1-T001，初始身份、组织归属与四个 Project API

## Context

P0 的 users/organizations/project_memberships 与 bearerAuth 合同没有登录提供方、组织成员或凭证实现。P1-T001 需要真实、可撤销的身份和组织/项目隔离；不依赖外部 IdP，不提前完成 P1-T010 或 Phase 7。

## Decision

1. 采用运维 CLI 引导：在显式数据库中建立 User、Organization、Organization membership 和 256 bit 随机 bearer credential。凭证只在成功提交后输出一次，库中只存 SHA-256 摘要；客户端通过 Authorization: Bearer 发送。凭证有到期时间和 revoked_at，服务端每次请求查库。不接受 X-User/角色/组织头或客户端 authorization 对象作为授权。撤销与权限更新通过运维数据库通道执行，暂无公开身份/成员管理 API；浏览器登录与外部 IdP 留后续任务。
2. Organization membership 使用既有四角色，但与 Project membership 是独立关系。组织成员可查询本组织中自己显式加入的项目；组织 administrator 才可创建项目。组织管理员不自动访问既有项目，不自动加入全部项目。创建者在项目创建事务中获得该新项目 administrator。
3. 当前项目读动作要求同组织 membership 和显式 Project membership；四种 Project 角色均可读，更新设置仅 Project administrator。这个有限动作表不替代 P1-T010 的 Space/Document 继承与例外、最后管理员保护或发布权限。
4. 未加入组织或项目的目标与不存在目标都返回同形 404；可见但动作不足返回 403。组织可见且无项目返回空列表。Project 归档仍可读取，拒绝更新；创建成功重放须重新检查组织创建权、结果项目访问权与归档。
5. `template` 为 CreateProject 的一次性可选输入，目前只支持 `blank`：初始化空内容、指定默认 Locale 和 null 默认产品版本。省略同 blank。无永久 type 字段；已有内容不能被后续默认设置重写。其他模板须有正式默认内容定义后再扩展，不猜测 Site/Space/Document 初始内容。
6. PostgreSQL 持久化幂等结果与 snapshot cursor；创建、创建者 membership 与成功结果原子提交。数据库事务锁保护本请求使用的 credential、组织/项目成员关系和项目状态，使撤销/归档与提交串行。权限变化触发递增组织 generation，防止删除再恢复权限后复用旧 cursor。ETag 摘要覆盖完整返回表示、principal 与元数据版本。

## Consequences

引导需要可信数据库运维权限，凭证需经安全通道交付并在非本机连接使用 TLS。没有注册、密码登录、SSO、Team 或成员管理 UI。组织可见性和 Project 访问为显式交集，历史项目成员不会被猜测为组织成员；升级后需要显式补齐组织成员关系。数据库中不存原始 credential；示例和测试凭证只属于一次性环境。

## Validation

P1-T001 真实 PostgreSQL/HTTP 集成覆盖跨组织/项目读取、创建/更新、四角色、同形隐藏、归档/撤销、快照权限失效、ETag 和原子幂等。完整权限合成与发布仍留相应 Issue。
