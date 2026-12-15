# ADR-028 — 公开 Reader 读取接口与静态渲染边界

- Status: Accepted（P3-T010 交付实现；受限站点运行时鉴权改由 [ADR-041](ADR-041-private-site-runtime-access.md) 于 P7-T004 增补，读者搜索仍由 Phase 4/7 另行界定；显式停站语义由 P3-T012 / ADR-029 增补）
- Date: 2026-10-29
- Scope: 激活发布的公开读取接口、Astro 静态导出与读者界面边界

## Context

[P3-T006~T009](../issues/phase-3/README.md#p3-e02) 已交付候选制品、受限预览、显式/自动激活与历史回滚，但候选 ZIP 只是 Manifest+主题+固定资源，没有任何读者可访问的读取接口，也不存在公开 HTML。[ADR-003](ADR-003-publication-manifest.md) 规定 Renderer 只消费固定 Manifest，[ADR-007](ADR-007-renderer-isolation.md) 规定公共站点走静态站点方向、读者端无后台 Shell/内部 ID。P3-T010 需要在不改写旧候选制品、不引入私有格式的前提下，把激活发布真正变成可阅读的公开 Help Center。

## Decision

1. **读取接口是正式合同的一部分**：新增两个匿名（`security: []`）只读操作 `getPublicSitePublication` 与 `getPublicSitePublicationResource`，挂在 `/api/v1/public/sites/{siteId}/publication[/resources]`。它们与既有认证操作同属一份 OpenAPI 合同、同一套 fixture/校验链；`scripts/openapi-contract.mjs` 对 `getPublicSite` 前缀做受控豁免（仅允许显式空 security 数组、免 401/403），其余全部检查不变。匿名是刻意的契约边界，不是认证缺失。**P7-T004 修订**：这两个操作改为匿名 + 可选 `bearerAuth`/`cookieAuth` 三选一并声明 401/403（ADR-041），`searchSite` 等其余公开操作仍保持显式匿名。
2. **只服务精确激活 head**：单语句读取 `sites.current_publication_id` 与 `site_activation_heads.build_id` 并视作同一精确 head；两者不完整一致即 503。每次请求完整重验制品（存储摘要、ZIP 结构、`manifest.json`/`effective-theme.json` 与不可变行 JSON 等价、每个固定资源摘要）。任何缺口以 503 呈现，绝不降级为部分成功。资源字节永远来自该 build 的制品，不允许 latest Asset 或任何草稿来源。
3. **restricted 模式在 Phase 7 之前不可匿名读**：Manifest `site.access.mode != "public"` 的发布与未知站点、无激活 head 共享同形 404，不泄露存在性；Audience 分类不参与该判定（分类不是 ACL）。**P7-T004 修订**：受限模式改由 [ADR-041](ADR-041-private-site-runtime-access.md) 在运行时按凭证与 Project 继承角色判定（401/403 零内容泄露），公开模式与 404 语义不变。**P3-T012 修订**：显式停用（`serving_state='deactivated'`，ADR-029）加入同一同形 404 集合，且判定先于对象存储访问——停用站点的制品缺口不会以 503 暴露。
4. **主题从行内完整集合读取**：公开接口返回 `effectiveTheme`（8 令牌完整主题），Manifest 内的四令牌子集不足以重建完整主题（T009 结论）。Reader 将主题令牌映射为一组固定 CSS 自定义属性，不注入任意 CSS/JS。
5. **渲染是构建期静态导出**：`apps/site-renderer` 在 `DOCFABRIC_SITE_ID`/`DOCFABRIC_CORE_URL` 下经公开接口拉取 head 封套，逐资源 SHA-256 校验后写入独立同步目录，再由 Astro 渲染静态 HTML；任何校验失败使构建硬失败。封套在构建内缓存复用（同一份 API 响应字节），杜绝构建中途激活切换造成混合 head。离线 fixture 模式保持不变。**P7-T004 修订**：该静态路径只适用于公开站点；受限站点在显式 `DOCFABRIC_SITE_MODE=private` 下改用按请求 SSR（ADR-041）。
6. **读者界面隔离**：Reader 只呈现 Manifest 与制品中的内容——导航、正文、目录、PreviousNext、代码/表格/窄屏、显式回退徽标、诚实未开放占位（搜索 Phase 4、FAQ Phase 5、API 阅读 Phase 6、反馈统计 Phase 8）。documentId/spaceId/revision 号/snippet/asset 内部标识与站点访问模式不进入读者界面；错误卡片不泄露内部标识。KDoc 块 ID 仅作为稳定锚点（ADR-001）保留。
7. **未写含义不外推**：公开接口不缓存绕过 `no-store` 约定、不提供列举/搜索/统计、不改写或重建任何历史制品；显式停用语义已由 [ADR-029](ADR-029-site-deactivation-archive-reader.md) 交付（停用并入第 3 条同形 404 集合），读者搜索投影切换（Phase 4）另有边界。

## Consequences

激活与回滚立即对公开 Reader 生效且内容严格等于历史制品；后续批准/素材替换不影响旧制品。代价是每次读取都要完整验制品（本地规模可接受），静态导出与 Core 之间存在构建期耦合，且公开接口把"未激活=404"暴露为可观察状态。fixture 只证明渲染合同，不能证明真实发布链路；真实链路由 `TestPublicReaderIntegration` 与 `scripts/site-reader-core.mjs` 覆盖。

## Alternatives

- Worker 构建期把渲染 HTML 写入候选 ZIP：改变冻结制品形状、要求 Worker 依赖 Node/Astro 工具链，且旧制品校验链全部受影响，拒绝。
- Go 服务端按请求渲染 HTML：越过"Astro 渲染固定 Manifest"的边界并复制一套渲染实现，拒绝。
- 在合同之外提供私有公开端点：违反 OpenAPI First，拒绝。

## Follow-ups

Phase 4 读者搜索按同一 head 边界索引并排除已停用站点；P7-T004 已按 ADR-041 增加受限站点的运行时鉴权与访问判定，P7-T005 再扩展受限搜索；Phase 8 反馈/分析独立成接口。

## 2026-12-15 修订

- **取消整包制品内存缓存与 128 MiB 上限**：Core 公开与受限站点读取路径移除 128 MiB 硬限制及 `publicHeadCache` 中的整包 `files` 内存映射；Head 索引仅缓存 Manifest、主题及 `publication_archive.go` 解析出的 ZIP 条目偏移索引（通过 Range 按需读取单个固定资源），并发同 head 回源通过 `loadPublicHeadSingleFlight` 去重。
- **流式资源交付与落盘校验**：`GET /api/v1/public/sites/{siteId}/publication/resources` 在保持默认 JSON+base64 向后兼容的同时，支持通过 `Accept: application/octet-stream` 或 `?format=raw` 返回原始二进制流与 `X-DocFabric-Sha256`；`apps/site-renderer`（`multiSiteCache.ts` / `loader.ts` / `private.ts`）移除 `bytesByPath` 内存 Map，改为边流式写入磁盘边计算 SHA-256 并校验一致性。
