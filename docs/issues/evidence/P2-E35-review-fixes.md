# P2-E35 代码审查整改记录（双轴审查发现修复）

- Date: 2026-12-21
- Branch / Base: `codex/kdoc-sdk-extraction`（`main@586f528c` / `v1.0.12`，4 个既有本地提交 + 本次整改工作区改动）
- Scope: 双轴审查（Standards / Spec）对 `main..HEAD` 全部提交的发现整改
- 机读命令报告：[`P2-E35-review-report.json`](P2-E35-review-report.json)

## 1. 代码与行为修复

| 审查发现 | 修复 |
| --- | --- |
| Spec：`mergeKdocDiff` 在 `imageSourceMode === "external-allowed"` 时跳过 KDoc V1 校验，且存在规格外第 5 个 `options` 参数 | `packages/kdoc-diff/src/core/merge.ts` 移除 `MergeKdocDiffOptions` 与跳过分支，函数签名收敛为规格定义的 `mergeKdocDiff(left, right, diffResult, decisions)`，**始终**执行 `validateKdocDocument`；新增 `mergeKdocDiff always enforces KDoc V1 validation...` 单测 |
| Spec：`kdoc-diff` 的 `safeImageSrc` 在策略前直接放行任意 `http(s)://`，远程 HTTP 无视 `allowLoopbackHttp: false` | `diffRender.ts` 的 `safeImageSrc` 改为复用 `isSafeRenderImageSrc` 同一策略（https 允许；http 仅 `allowLoopbackHttp` 回环或显式 `allowedImageSchemes: ["http"]` 允许）；补远程/回环/显式白名单单测 |
| Spec：`allowedImageSchemes` 无条件丢弃 `http`/`https`/`data`/`blob`/`about`/`filesystem`，显式白名单被静默忽略 | `resourceAdapter.ts` 仅在 `FORBIDDEN_IMAGE_SCHEMES` 硬拦截规格要求的 `javascript:`/`vbscript:`/`file:`；显式白名单对 `http`/`data`/`blob`/`about`/`filesystem` 生效，`data` 仍走安全内联图片校验；更新 `imageSrcPolicy.test.ts` |
| Spec：`<kdoc-diff>` 缺少 `allowed-image-schemes` 观测属性（仅 property 可用） | `packages/kdoc-diff/src/web-component/index.ts` 增加 `allowed-image-schemes` 观测属性与逗号/空白分隔属性解析；`<kdoc-editor>` 同步补齐 `allow-loopback-http` / `allowed-image-schemes`；新增 Web Component 单测 |
| Standards smell：`render.ts` / `markdown.ts` 重复构造图片策略对象 | 两处改为复用 `resolveImageSrcPolicy(options)` |
| Standards smell：`pkg/kdoc/extract.go` 十处重复文本块 `TrimSpace` + append 逻辑 | 抽出 `indexWalker.recordTextBlock` 辅助函数，行为不变 |
| Standards smell：`pkg/kdoc/patch.go` 五处重复 `locateBlock` / `target_not_found` / 结构壳保护前缀；`BlockPatchOp.Op` 裸字符串 | 新增 `resolveEditableTarget` 辅助函数与 `BlockPatchOpType` 类型化常量（`PatchOpInsertAfter` 等）；`PatchError.Op` 保持字符串兼容 |
| Standards smell：`scripts/pack-editor-sdk.mjs` 608 行混合多职责 | 拆分为 `scripts/editor-sdk/{args,common,individual,bundle}.mjs` + 精简 CLI 入口 `scripts/pack-editor-sdk.mjs`，CLI 行为与参数不变 |
| Standards：ADR-081 / 实施计划仍写 `In Progress`、`Planned`，与 registry/STATUS 冲突 | 同步 ADR-081（`Accepted / Implemented`、`pkg/` 已落地、记录提交混改偏差）、实施计划（`Completed`、表格当前状态、执行纪律）、`registry.json` scope 与 `STATUS.md` 快照 |
| Standards：`P2-T168.md` Validation 仍写“待认领执行时运行…” | 替换为实际验证命令、cwd 与证据指引 |
| Standards：Docker 构建、`pnpm core:integration`、Playwright 冒烟、`/tmp` Vite 冒烟仅有叙述性退出码、无仓库内日志/报告产物 | 按仓库规则降级为**未验证**：更新 `P2-T164`～`P2-T168` 的证据文件与验收项/证据边界声明；本次整改实际执行的命令写入本文件与机读 JSON 报告 |

## 2. 未通过改写历史修复的发现（如实登记）

- **跨 Issue 混改（P2-T164 / P2-T165 同处 `d9372c91`）**：不重写既有提交历史，已在 ADR-081、实施计划、P2-T164/P2-T165 证据与本文件登记执行偏差；后续提交按独立 Issue 粒度拆分。
- **P2-T164 触碰前端测试文件 `packages/kdoc-renderer/tests/core-contract-negative.test.ts`**：属通过 Go `1.27.5` 门禁所必需的例外（移除硬编码旧 Go 路径），保留并在 P2-T164 证据登记。
- **Done 收尾要求下一候选 Issue 为 `Planned`/`Ready`**：当前 registry 全量为 `Done`，下一优先批次 `v1.2-B` 按项目既有交接约定“尚未立项”，且其 Phase/Epic 归属需用户确认；按 AGENTS“不自行发明产品规则 / 未经调度不自动开工”，本轮**未创建**占位 Issue，待用户调度立项后补 `<NEXT-ID>-next-session.md` 与 registry 登记。

## 3. 本次整改实际验证（未重跑项按未验证处理）

工作目录：`/Users/xiaogang/github/jacktea/DocFabric`（除非另注）

| 命令 | cwd | 退出码 | 结果摘要 |
| --- | --- | --- | --- |
| `pnpm exec prettier --write <修改的 TS/JS 文件>` | repo root | `0` | 修改文件均符合 Prettier |
| `pnpm --dir packages/kdoc-renderer run build && pnpm --dir packages/kdoc-diff run build && pnpm --dir packages/kdoc-editor run build` | repo root | `0` | `tsc` + 预编译 CSS 均成功 |
| `pnpm --dir packages/kdoc-renderer test` | repo root | `0` | `100/100` 通过 |
| `pnpm --dir packages/kdoc-diff test` | repo root | `0` | `88/88` 通过（含新增 `mergeKdocDiff` 强制校验与 `safeImageSrc` 策略用例、`<kdoc-diff>` 属性用例） |
| `pnpm --dir packages/kdoc-editor test` | repo root | `0` | `309/309` 通过（含新增 `<kdoc-editor>` 属性用例） |
| `cd pkg && GOWORK=off CGO_ENABLED=0 GOTOOLCHAIN=local go test -count=1 ./...` | `pkg` | `0` | 8 个测试包全通过（`kdoc`/`transfer`/`docx`/`epub`/`markdown`/`nativepkg`/`pkgschema`/`typst`） |
| `node scripts/pack-editor-sdk.mjs --skip-build --out-dir /tmp/docfabric-sdk-pack-review --version 0.1.0 --bundle` | repo root | `0` | 拆分后打包脚本输出 5 包 `.tgz` + `@docfabric/kdoc-editor-bundle` + `manifest.json` |
| `GOTOOLCHAIN=local pnpm lint` | repo root | `0` | Prettier / `tsc` / `go list` / `gofmt` / `go vet` / 逐包 lint / UI boundary 守卫全通过 |
| `GOTOOLCHAIN=local pnpm test` | repo root | `0` | 根测试全通过：scripts `163/163`、kdoc-renderer `100/100`、kdoc-diff `88/88`、kdoc-editor `309/309`、kdoc-tiptap `158/158`、admin-web `943/943`、site-renderer `288/288` 及 Go 多包全通过 |
| `GOTOOLCHAIN=local pnpm build` | repo root | `0` | 全量 TS/Go 构建与 `apps/admin-web` 生产构建通过 |
| Docker `build` / `cli-dist` 构建烟测 | — | — | **未验证**（本次未重跑；历史仅有叙述性记录，无仓库内日志产物） |
| `pnpm core:integration` | — | — | **未验证**（本次未重跑；历史仅有叙述性记录，无仓库内日志产物） |
| 仓库外 `/tmp` 双 Vite + React 项目与 Playwright Chromium 冒烟 | — | — | **未验证**（本次未重跑；历史未提交可复现脚本/日志/报告） |

## 4. 自审结论

- Review：`self_review_passed`（单模型自审，非独立审查）。
- 范围：整改严格收敛于上述审查发现涉及的前端包源码/单测、`pkg/kdoc` 内部重构、`scripts/editor-sdk/` 拆分与 `docs/` 状态/证据同步；未修改 OpenAPI、数据库迁移、KDoc Schema、`apps/admin-web` 运行时代码与历史 Gate；未执行 `git push` / 合并 / tag / 发布。
