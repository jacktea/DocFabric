# P3-T083 收口交接 — 发布镜像构建门禁与体积记录（下一候选待调度）

- 生成时间：2026-12-18
- 分支 / 基线：`codex/p3-t083-release-image-gate`（自 `main@d5c92ba5136702ef46212097bab42c4b7c17f89c` 切出；仅本地提交，未 push、未打 tag、未发布；本地 `main` 已包含 P8-E10 批次 `d5c92ba5`，`origin/main` 领先 10+ 提交的本地提交均未推送）
- 上一任务：[P3-T083](../phase-3/P3-T083.md)，**Done / `self_review_passed`**（自审，无独立第二执行者），证据 [P3-T083.md](../evidence/P3-T083.md) · [P3-T083-gates.json](../evidence/P3-T083-gates.json)
- 下一候选：**无已登记 `Planned` / `Ready` Issue**（registry 除 Deferred 的 `P9-E01` 规划外全部 Done）；下一步须用户明确调度与登记，**不要自动开工**。

## 1. 进度摘要

- `P3-T083` 交付：
  1. `deploy/README.md`「发布与镜像构建前检查单」新增第 4 项（原全仓门禁顺延为第 5 项）：本地构建 `docfabric-site-renderer`（arm64 与 `linux/amd64` 交叉），明确 Dockerfile `runtime-deps` 阶段 `pnpm deploy --prod` → `renderer-runtime-deps.mjs prune --external sharp` → `smoke` 失败即构建失败，并给出 `docker image inspect --format '{{.Config.User}} {{.Size}}'` 体积/用户核对命令与 P3-T082 基线（arm64 257.0 MB / amd64 237.4 MB）。
  2. `.github/workflows/release-images.yml`：`Build and push image` 增加 `id: build`；新增 Node 24 步骤 `Record image sizes in Job Summary`，构建推送后调用 `scripts/release-image-sizes.mjs`，把 `docfabric-server` / `docfabric-worker` / `docfabric-site-renderer` 三个矩阵镜像的 `linux/amd64` / `linux/arm64` 体积写入 `$GITHUB_STEP_SUMMARY`。记录两口径：解压体积（`docker image inspect .Size`，与 P3-T082 基线同口径）与压缩传输体积（OCI manifest `config.size + Σ layers[].size`）。
  3. 新增 `scripts/release-image-sizes.mjs` 与 `scripts/release-image-sizes.test.mjs`：解析 index → 选平台 manifest（忽略 `unknown/unknown` attestation）→ 按平台 pull + inspect → 尽力清理 → 渲染 Markdown；缺平台、非法 manifest、空/非法 digest、参数错误均非零退出；9 条离线单测。
- 实测验证（cwd 仓库根，Go 命令前置 `PATH="$HOME/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`）：
  - `node --test scripts/release-image-sizes.test.mjs scripts/architecture-invariants.test.mjs` 15/15；`node --test scripts/*.test.mjs` 154/154；
  - `pnpm lint`、`pnpm validate-contracts`、`pnpm codegen:check` 退出码 0；工作流 YAML 解析与 `images` steps 静态断言通过；
  - 本地 renderer 构建 arm64：`node 256968950 arm64`（257.0 MB），构建期 prune remove 313 / 140.1 MB + smoke ok（version=0.72.0）；
  - 交叉构建 amd64：`node 237372002 amd64`（237.4 MB），构建期 prune remove 314 / 144.0 MB + smoke ok；
  - `scripts/release-image-sizes.mjs` 用公开 `docker.io/library/alpine` 多架构索引真实链路冒烟通过（两平台解压/压缩体积与 Job Summary 文件一致，digest 引用清理）。
- 未验证：GitHub Actions Release 实跑（多架构构建、GHCR 推送、Job Summary 实际渲染、私有镜像 pull 鉴权、`mirror-aliyun`）需 push/tag 授权；`pnpm test` 整条与 db/core/worker 门禁未跑（无应用/后端/契约/迁移改动，已跑根 scripts 全量 + lint + validate-contracts + codegen:check）。
- 红线保持：零 OpenAPI / 迁移 / 服务端 / 前端 / Dockerfile 改动；`backend/migrations/0001..0013` 未改；未 push、未打 tag、未发布/部署；未改 `organizations` / `projects` 的 `FOR SHARE` 锁协议。

## 2. 代码、文档与契约锚点

| 锚点 | 说明 |
| --- | --- |
| `scripts/release-image-sizes.mjs` · `scripts/release-image-sizes.test.mjs` | 体积采集脚本（`--image <registry/repo> --digest <sha256:...> [--summary <file>]`）与 9 条单测 |
| `.github/workflows/release-images.yml` | `images` job：`Build and push image`（`id: build`）→ `Set up Node for size recording` → `Record image sizes in Job Summary` |
| `deploy/README.md` | 「发布与镜像构建前检查单」第 4 项本地镜像构建与体积核对（第 5 项为全仓根门禁） |
| `docs/issues/phase-3/P3-T083.md` · `docs/issues/evidence/P3-T083.md` · `docs/issues/evidence/P3-T083-gates.json` | Issue 规格/Execution Record、验收证据、命令台账 |
| `docs/issues/registry.json` | `P3-T083` = Done / `self_review_passed` / handoff 指向本文件 |
| `docs/issues/evidence/P3-T082.md` | renderer 体积基线（arm64 257.0 MB / amd64 237.4 MB，解压口径）与构建期 prune/smoke 背景 |
| `.github/workflows/ci.yml` | 主分支 CI 不构建镜像（维持现状，未新增常驻镜像构建） |

## 3. 非目标与红线边界（不要自动扩大）

- 不自动 `git push`、合并 `main`、打 tag、发布镜像或部署；均需用户单独明确授权。Release 流水线体积记录的真实运行验证需要 push/tag 或 `workflow_dispatch`，未经授权不做。
- 不改镜像内容、Dockerfile 阶段、运行时行为或基础镜像；P3-T082 的遗留候选（`debian:bookworm-slim` + 仅复制 `node` 二进制、runtime-deps 钉 `$BUILDPLATFORM`、`sharp`/图片优化端点）**未立项**，未经用户明确调度不要开工。
- 不实现未获用户确认的体积预算阈值告警/阻断；当前只记录体积，基线数字仅作人工核对。
- 不修改 `backend/migrations/0001..0013` 历史迁移与校验和；不重开历史 Gate 判定；未经新立 ADR 不放宽 `organizations` / `projects` 的 `FOR SHARE` 锁协议；不顺手重构无关模块。
- `P9-E01`（Yjs 实时协同）继续 `Deferred`，不进入默认执行队列。

## 4. 后续方向（均需用户明确调度/授权）

1. **下一任务登记与实现**：当前无已登记 `Planned` / `Ready` 候选。若用户指定新任务（例如上述 P3-T082 遗留候选、或 Release 工作流增强），先按 [docs/issues/README.md](../README.md) 与 [issue-tracker.md](../../agents/issue-tracker.md) 新登记 Issue / Spec 并保持 `Planned` / `Ready`，再按 `AGENTS.md` 认领（Owner、Baseline、`In Progress`）实施；一次只做一个 Issue。
2. **合并 / 推送授权**：`codex/p3-t083-release-image-gate` 仅本地提交；`main`/`codex/high-concurrency-draft-editing` 均在 `d5c92ba5`（本地 `main` 已包含 P8-E10，`origin/main` 尚未推送）。合并前先核对工作树与 `main` 位置；合并/推送分别需明确授权。
3. **Release 流水线实测**：如获授权 push 并在分支/标签触发 Release（或 `workflow_dispatch`），核对 GHCR 推送、Job Summary 三镜像两架构体积记录与 `mirror-aliyun`；push、打 tag、发布镜像/Release 均需单独明确授权。

## 5. 可直接复制使用的下一会话启动提示词

```text
你在 /Users/xiaogang/github/jacktea/DocFabric 工作。先按 docs/README.md 的分层阅读协议阅读 AGENTS.md、docs/README.md、docs/issues/registry.json 中 P3-T083 条目、docs/issues/phase-3/P3-T083.md、docs/issues/evidence/P3-T083.md、docs/issues/evidence/P3-T083-gates.json 与 docs/issues/handoffs/P3-T083-closeout-next-session.md。

背景：P3-T083（发布镜像构建门禁与体积记录）已在本地分支 codex/p3-t083-release-image-gate 收口（Done / self_review_passed 自审，未 push、未打 tag、未发布）。deploy/README.md 发布检查单新增本地 renderer 镜像构建与构建期 prune/smoke 核对；release-images.yml 在构建推送后通过 scripts/release-image-sizes.mjs 把三镜像 × linux/amd64/linux/arm64 的解压体积与压缩 manifest 体积写入 Job Summary；本地实测 renderer arm64 257.0 MB（256,968,950 B）/ amd64 237.4 MB（237,372,002 B），构建期 smoke 通过；根 scripts 154/154、pnpm lint / validate-contracts / codegen:check 退出码 0。未验证 GitHub Actions Release 实跑（需 push/tag 授权）。registry 当前无已登记 Planned/Ready 候选（P9-E01 仍 Deferred）；本地 main 已包含 P8-E10 与 P3-T082 历史提交，origin/main 未推送。本机 Go 命令需前置 PATH="$HOME/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local（Go 1.25.5）。

请按 AGENTS.md 执行任务（未获明确指派时先核对状态并等待授权）：
1) 若用户明确调度新任务：先按 docs/issues/README.md 与 issue-tracker 登记/补全 execution 规格并核对依赖与分支上下文，认领时登记 Owner、Baseline、status=In Progress；一次只做一个 Issue，完成验证后按 Review → 自审 → Done 收口并生成下一条 handoff。
2) 若用户明确授权合并或推送 codex/p3-t083-release-image-gate（或当需要 Release 实测时）：先确认工作树与 main 位置，仅执行授权范围内动作；push、打 tag、发布与部署仍需单独明确授权。
3) 严格遵守红线：未经新立 ADR 不放宽 organizations/projects FOR SHARE 锁协议；不改 0001..0013 历史迁移；不重开历史 Gate 判定；不改 Dockerfile / 镜像内容；不顺手重构无关模块；未获用户确认不实现体积预算告警或阻断。
```
