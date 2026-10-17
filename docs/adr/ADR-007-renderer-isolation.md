# ADR-007 — Renderer Isolation

- Status: Accepted（Renderer 边界已采纳；Astro 骨架及运行验证尚未交付）
- Date: 2026-10-17
- Scope: Publication 到站点的受控渲染边界

## Context

同一 Core 可发布 Help Center、Developer Portal 与 Internal Knowledge Site。Renderer 若直接查业务数据库或最新草稿，就会越过发布及权限边界，令历史制品无法重现。[总体计划](../../PLAN.md)明确 Knowledge Core → Publication Manifest → Astro Renderer；[状态矩阵](../design/STATE-ACCEPTANCE-MATRIX.md)要求预览、当前站点、登录和 403 分开。

## Decision

1. Astro Renderer 只消费 [ADR-003](ADR-003-publication-manifest.md)固定的 Publication Manifest 及其精确依赖，不读取 Knowledge Core 数据库，不补查 WorkingCopy / latest Revision。正文通过 [ADR-001](ADR-001-kdoc-stable-contract.md)的 KDoc 渲染适配，内容、导航、主题、Locale、产品版本、API 修订与素材版本都来自同一快照。
2. 公共 Site 采用静态站点方向；私有 Site 的 SSR / Hybrid 与鉴权增强留 Phase 7。受限服务端可取得受控身份与访问判定，不能因此获得直接遍历 Core 内容的通路。Audience 标签不等于登录或 ACL；匿名可访问范围遵循已确认的站点配置与风险确认边界。
3. Draft / 构建预览与 Active Publication 分离。预览需身份限制，并识别草稿变化后的过期上下文；不能把预览链接当成公开发布，也不能用旧预览覆盖新草稿。构建失败或成功待激活不替换线上；激活/回滚复用精确成功制品，Renderer 不自行触发内容重新解析。
4. 主题与正文只使用受控能力，禁止任意 HTML / JS 注入。Renderer 不携带数据库或搜索管理凭证，不把内部 Schema、存储地址或后台 Shell 作为读者产品界面。API Reference 不因渲染而引入 Try It 或密钥管理。
5. Reader 搜索走独立受控查询路径，只查当前 Site Active Publication 与读者授权，见 [ADR-005](ADR-005-search-projection.md)。未登录、会话过期、已登录无权分别处理；403 与搜索拒绝不能泄露文档标题、片段或计数。读者路由、渲染缓存和搜索上下文需保持同一发布边界，不能用管理投影兜底。

## Consequences

渲染器能从固定合同独立开发、重建与替换，不受编校中间状态影响。代价是 Manifest 必须足够完整，构建需验证依赖，主题、预览授权与受限站点需要明确受控通路。fixture 可验证渲染合同，但不能证明真实 Core 集成、权限或发布原子性。

## Alternatives

- Renderer 直接查询 Core 数据库：便于取最新字段，但破坏快照与服务授权边界，拒绝。
- 浏览器取草稿并动态拼站点：泄露编校数据且不可重复发布，拒绝。
- 仅支持完全静态、不保留私有站点通路：不能覆盖既定 Phase 7 方向；采用同一快照消费边界下的 SSR / Hybrid 增强。

## Follow-ups

P0-T007 / 008 提供正式合同和 fixture，P0-T017 才创建 Astro 骨架；Phase 3 验证真实构建/预览/激活/回滚，Phase 7 验证私有访问。当前不创建 Renderer 源码、制品或模拟业务通过记录。
