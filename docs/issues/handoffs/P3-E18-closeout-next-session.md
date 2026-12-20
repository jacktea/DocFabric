# P3-E18 收口交接：Site Renderer 现代化

- 批次: [P3-E18](../phase-3/README.md#p3-e18)
- 目标 Issue: [P3-T084](../phase-3/P3-T084.md) — **Done / `self_review_passed`（自审）**
- 分支: `codex/astro7-reader-ui`（自 `main@80600595` 切出，仅本地提交；未 push、未合并、未发布）
- 证据: [P3-T084.md](../evidence/P3-T084.md) · [浏览器报告](../evidence/P3-T084-browser-report.json)

## 已完成

1. `apps/site-renderer` 升级到 **Astro 7.5.2 + `@astrojs/node` 11.2.1**；根 `typescript@5.9.3`、`openapi-typescript@7.13.0` 与 `api/openapi.yaml` 不变；`compressHTML: true` 保持旧空白语义。
2. 修复 Astro 7 `context.url` 只暴露 Node listener origin 导致的 OIDC `returnTo` localhost 回归：优先使用 resolved entrypoint `canonicalBaseUrl`，缺失时回退 `requestUrl`；不使用 caller-controlled Host 头。
3. renderer 镜像 runtime-deps 裁剪从 esbuild 切换为 `es-module-lexer` 静态图；Docker 构建、prune、smoke 通过；arm64 镜像 258.0 MB（较 P3-T083 +1.06 MB）。
4. 读者端文档页 Starlight 风格视觉/交互优化：去重复 H1、无厚卡直排、标题+复制同排、侧栏/TOC/header/callout/reference 层级收敛；保留 5 模板 token、三栏布局、权限/发布/KDoc 合同。
5. 收尾修复：快捷搜索空模式胶囊不再漏出；文档树 guide line 变浅；TOC 去 guide line、长标题单行缩略；左侧目录树滚动位置跨整页导航保持；renderer 280/280、浏览器 49/49。
6. 门禁：renderer `lint` 0、`test` 280/280、`test:geometry` 0；根 `lint/test/build/validate-contracts/codegen:check` 全 0；浏览器场景 **49/49 PASS**（新增目录树滚动保持；5 模板 × 明暗 × 1440/390、受限站、静态构建、axe 0 serious/critical）；`pnpm peers check` 0。

## 未验证 / 待办

- 远程 GitHub Actions 未实跑（未 push）；`migration-smoke` 未执行（本次零 Go/迁移/契约变更）。
- linux/amd64 镜像未构建；真实 Core/PostgreSQL/RustFS/Meilisearch 全栈与真实受限站会话未执行；`export` 真实 Core 拉取由 SSOT/runtime 测试覆盖。
- 下一产品方向：`ROADMAP` v1.2「Context Help SDK / 企业运维控制面」尚未登记 Issue。需要用户先拍板范围，不能自动开工。
- 若要把读者端视觉作为正式设计基线，需要把本次改动纳入 `REVIEW-INDEX` / 设计基线复核；当前只记录为用户直报的视觉优化，不重开已冻结业务规则。

## 下一会话启动提示词（可直接复制）

```text
继续 DocFabric 的 v1.2 规划会话。不要自动认领或实现 Task。

目标：先拍板 v1.2 批次范围与第一项 Issue（Context Help SDK 或企业运维控制面），然后按 AGENTS 规则完成 ADR/Spec/Plan + registry 登记 + 用户授权，再进入实现。

先读：
- AGENTS.md
- docs/README.md
- STATUS.md
- docs/issues/registry.json（确认当前无 Ready/In Progress）
- docs/plans/ROADMAP.md「阶段二：v1.2」
- packages/site-sdk/README.md（Context Help SDK 占位边界）

已知基线：
- 分支 codex/astro7-reader-ui 已收口 P3-T084（Astro 7.5.2 / node 11.2.1；TS 5.9.3 / openapi-typescript 7.13.0 不变）。
- 读者端视觉优化已交付，未 push；不要把这部分当作已合并 main。
- v1.2 尚未登记任何 Issue；本轮只做范围拍板与登记，不开始实现。

输出：一份范围确认清单 + 推荐首项 Issue + 依赖/门禁/非目标，等待用户授权后再 Mark Ready。
```
