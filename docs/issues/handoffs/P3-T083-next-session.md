# P3-T082 收口交接 — site-renderer 发布镜像体积优化与下一候选 P3-T083

Date: 2026-12-17
Branch: `codex/renderer-image-slimming`（自 `main@d2b78979` 切出；**仅本地提交，未 push、未合并 `main`**。`main` 与 `origin/main` 仍在 `d2b78979`，可快进合并）
Owner / Review: ZCode (GLM-5.4) · `self_review_passed`（自审，非独立审查）

## 1. 收口事实

- `P3-T082` **Done / `self_review_passed`**（自审）。用户直报「对 renderer 做优化」，经方案确认采用标准档，`sharp` 随裁剪移除。
- 提交（按时间）：`8aade661`（`mermaid` 归位 + 两处测试环境变量名修复）、`8e70fd31`（裁剪脚本、单测与 Dockerfile，含无效的基底清理层已 amend 移除）、`0c8862f6`（把依赖说明从 `mermaid.ts` 注释移入 README，保持编译产物稳定），以及后续的 `scripts/compose-apps-e2e.mjs` 契约漂移修复与文档/证据提交。
- 契约基线不变：**零 OpenAPI / 迁移 / 服务端变更**。
- 实测（同一份源码分别用原始与改动后 Dockerfile 构建）：arm64 解压 **589,827,238 B（589.8 MB）→ 256,969,320 B（257.0 MB），−332.9 MB（−56.4%）**；amd64 交叉构建 **237,371,997 B（237.4 MB）**；运行用户仍为 `node`。
- `node_modules` 层 333 MB → 251 kB（`prune` 保留 0 个 store 包；`removed 313 (140.1 MB)`；`mermaid` 树约 177 MB 在依赖归位后已不进入 `pnpm deploy --prod`）；构建期 `smoke` 通过；`.docfabric-runtime-deps.json` 记录裁剪结果。
- 新旧镜像输出对比（`docs/issues/evidence/P3-T082-acceptance.mjs --browser`，mock Core）：**33 PASS / 0 FAIL**（19 个响应逐字节一致、6 项富内容、4 个资产、`dist` 等价、`node_modules` 状态、浏览器端 mermaid 扩展图渲染一致）。
- 门禁：`pnpm toolchain:check`、`pnpm lint`、`kdoc-renderer` 96/96、`site-renderer` 275/275、`kdoc-editor` 304/304、`kdoc-diff` 72/72、`admin-web` 889/889、根脚本测试 12/12、根 `tsc`、amd64 构建 69s、容器联合验收 **15 PASS / 0 unverified**（69s）。
- **既有漂移修复**：`scripts/compose-apps-e2e.mjs` 自 P2-T085 后未更新，P2-T074 空间树契约统一（`7f1667f5`）移除了 `membership` 与 `collectionId`，脚本两处请求体 422；已修（移除 `membership`；`sources` 用 `rootNodeId`），未改动其他语义。
- **回退的尝试**：在运行阶段 `rm -rf` 基础镜像里的 npm/corepack/C++ 头文件/文档（实测 27 MB）只写 whiteout 层，**不减小镜像体积**（带清理 256,969,320 B vs 无清理 256,968,945 B），已从 Dockerfile 移除。
- 已知事实：`dist/server` 对 `astro/app/node` 的引用是 JSDoc 注释误报；真实外部引用只有 `sharp`（发布镜像里本就解析不到、业务不用）与 Node 内置；`astro` 全部运行时已打包进 `dist/server`。
- 未验证：Release 流水线的多平台单次 buildx 构建、GHCR/ACR 推送与 `mirror-aliyun` 同步；amd64 下的输出对比；真实生产站点数据的页面渲染（输出对比用 mock Core，联合验收正文只有 heading 块）。

## 2. 本批次代码与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `scripts/renderer-runtime-deps.mjs` | `prune`（esbuild `metafile.inputs` 可达性裁剪、剔除 `*.map` 与类型声明、`--external` / `--keep`）与 `smoke`（启动裁剪后的树、断言 `/_healthz` 与未知站点 404）；写 `node_modules/.docfabric-runtime-deps.json` |
| `scripts/renderer-runtime-deps.test.mjs` | 6 个单测：合成微型 pnpm 目录树验证保留/删除/悬空链接/`--keep`/`--dry-run` 不变量 |
| `deploy/docker/site-renderer.Dockerfile` | `runtime-deps` 阶段在 `pnpm deploy` 后 `COPY dist/server` 与脚本、执行 `prune --external sharp` 与 `smoke --timeout-ms 60000`；头注释与阶段注释更新；**不新增阶段**（流水线 target 为空取最后阶段） |
| `packages/kdoc-renderer/package.json` | `mermaid` 移入 `devDependencies`（版本不变） |
| `packages/kdoc-renderer/README.md` | 「浏览器端 Mermaid 渐进增强」节：说明 `mermaid` 为 devDependency 的原因（动态 import 在本包产物里，打包器从本包目录向上解析；生产安装不含它） |
| `pnpm-lock.yaml` | 仅 `packages/kdoc-renderer` importer 段 +3/−3 行 |
| `apps/site-renderer/src/tests/p3-t041-harness.ts` / `p3-t040-templates.test.ts` | 环境变量名 `DOCFABRIC_RESOLVE_TTL_MS` → `DOCFABRIC_RENDERER_RESOLVE_TTL_MS`（用户要求修复） |
| `scripts/compose-apps-e2e.mjs` | 契约漂移修复：`POST /spaces/{id}/documents` 移除 `membership`；`PUT /sites/{id}/sources` 用 `rootNodeId: null` 替代 `collectionId: null` |
| `docs/issues/evidence/P3-T082-acceptance.mjs` | 新旧镜像对比验收：mock Core（复用 `treePublication`）＋追加 mermaid 核心图/pie/KaTeX/代码块/表格；`--browser` 用 Chromium 验证浏览器端 mermaid |
| `docs/issues/evidence/P3-T082.md` · `-compare.json` · `-image-size.json` · `-gates.json` | 证据、对比报告、体积/层数据、门禁台账 |

## 3. 非目标边界（不要顺手扩大）

- 不合并 `main`、不 push、不打 tag、不发布、不部署（均需用户单独授权）。
- 不修 `sharp` 使 Astro 图片优化端点可用，也不在配置里显式关闭它（另有候选）。
- 不更换基础镜像（distroless / alpine 或 `debian-slim` + 仅复制 `node` 二进制另有候选）。
- 不改 `docfabric-worker` / `docfabric-server` 镜像；不改 runtime-deps 阶段的多平台策略；不新增 Dockerfile 阶段。
- 不改 `scripts/compose-apps-e2e.mjs` 的断言与业务语义（本次只修了两处请求体字段）。
- 不改 OpenAPI / 迁移 / 服务端行为。

## 4. 后续候选方向（均需用户明确授权）

1. **`P3-T083`（Planned，下一候选）**：发布镜像构建门禁与体积记录——`deploy/README.md` 检查单加入本地构建 renderer 镜像（含构建期 prune/smoke）；Release 流水线把三镜像 arm64/amd64 体积写入 Job Summary；可选体积预算告警。
2. **基础镜像真正瘦身**：运行阶段改用 `debian:bookworm-slim` 并只复制 `node` 二进制与运行时库（`libstdc++6`、`ca-certificates` 等），可实质去掉 npm/corepack/头文件约 27 MB（以实测为准）；或评估 distroless。
3. **构建提速**：保留集为空时 `runtime-deps` 阶段可钉回 `$BUILDPLATFORM` 一次构建（当前保持按目标平台执行）。
4. **图片优化端点**：`sharp` 在产物目录不可解析、业务不使用；可考虑显式关闭或让 `/_image` 返回更明确状态。
5. **合并与发布**：`codex/renderer-image-slimming` 可快进合并本地 `main`（`main` 与 `origin/main` 仍在 `d2b78979`）；push 与打 `v*` tag 是另两次授权。

## 5. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作。先按 docs/README.md 的分层阅读协议读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P3-T082 与 P3-T083 条目、docs/issues/phase-3/P3-T083.md、docs/issues/evidence/P3-T082.md 与 docs/issues/handoffs/P3-T083-next-session.md。

背景：P3-T082（site-renderer 发布镜像体积优化）已在本地分支 codex/renderer-image-slimming 收口（Done / 自审，未 push）。同一份源码两镜像对比：arm64 解压 589.8 MB → 257.0 MB（−56.4%，amd64 237.4 MB）；输出对比 33 PASS / 0 FAIL；容器联合验收 15 PASS；门禁与各包测试全过。核心改动：kdoc-renderer 的 mermaid 移入 devDependencies、新增 scripts/renderer-runtime-deps.mjs（esbuild metafile 可达性裁剪 + 构建期 smoke）、site-renderer.Dockerfile 的 runtime-deps 阶段执行 prune/smoke、修复 scripts/compose-apps-e2e.mjs 两处契约漂移。契约基线不变（零 OpenAPI / 迁移 / 服务端变更）。main 与 origin/main 仍在 d2b78979。

任务（按用户实际指派择一执行；未获明确授权时只报告状态）：
1) 若用户指派实现 P3-T083（Planned，outline）：先把 docs/issues/phase-3/P3-T083.md 从 outline 补齐为 execution 并在 registry 认领（Owner、基线、In Progress）；范围见该文件；参考 docs/issues/evidence/P3-T082.md 的体积基线（arm64 257.0 MB / amd64 237.4 MB）与验收脚本。遵守 AGENTS.md：一次只做一个 Issue、不 push/不打 tag/不发布、完成后按 Review → 自审 → Done 收口并生成 handoff。
2) 若用户授权合并或发布：先 git status 确认工作树干净与 main 位置；合并用快进方式并入本地 main 并跑对应门禁；push、打 tag 与 Release 需单独授权。
3) 其他遗留候选（P3-T082 证据 §遗留候选：debian-slim 仅复制 node 二进制、runtime-deps 钉 BUILDPLATFORM、sharp/图片优化端点）未经用户明确指派不要开工。
```
