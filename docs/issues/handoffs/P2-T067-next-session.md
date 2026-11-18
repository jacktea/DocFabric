# P2-T067 下一会话交接提示词

可直接复制以下提示词到下一独立会话启动 **P2-T067**：

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T067「管理端改造联合验收与退出评审」（P2-E16 最终关口）。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/TRACEABILITY.md、docs/issues/GATES.md（P2-EXIT / P3-EXIT / P5-EXIT / P7-EXIT 相关证据）、docs/issues/phase-2/{README,P2-T067}.md、docs/issues/admin-ui-system-plan.md。再读 docs/design/ 下的 admin-ui-system-spec.md、admin-ui-dependency-baseline.md、admin-ui-acceptance-matrix.md（U01–U12 全矩阵与 Tier 3 最终联合验收关口）、admin-ui-migration-inventory.json、decisions.md 最终冻结章节、REVIEW-INDEX.md、STATE-ACCEPTANCE-MATRIX.md。读 docs/development/toolchain.md、ADR-051 与 P2-T053～P2-T066 交付证据（尤其 P2-T053/054/055/056/061/064/065/066 的 .md 与 *-commands.json）。

沿用 codex/admin-ui-shadcn（P2-T066 实现候选 37b420175928024a46f57e2a63efdd6887e903db，docs 收口提交在其后；活动起点 main/origin/main@3b1b1b96f5add9541500aa891e918b54fb10f093）。先核对实际分支、HEAD、工作区与前序 P2-T053～P2-T066 全部 Done 证据，保留已有未提交修改，不 reset、覆盖或清理其他任务工作；以实际 HEAD 登记 Owner 与精确基线，按 Planned → Ready → In Progress 执行。

严格限定 P2-T067 范围与 Tier 3 最终联合验收关口要求：
1) 冻结 SHA 干净复现：使用独立 `detached worktree` 检出最终冻结候选 SHA，干净执行 `pnpm install --frozen-lockfile`、`pnpm peers check`、唯一 `react` 依赖图审计（`pnpm why react react-dom -r`），并运行**完整根六项**（`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`，均需显式 `PATH="$HOME/.go/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`）。
2) 全量后端与跨端联合回归（真实 Docker PostgreSQL / RustFS / Meilisearch / Core / Worker / Reader / 浏览器，不得用 mock 或截图代替权限、并发与发布原子性）：
   - 执行 `pnpm db:smoke`、`pnpm db:constraints`、`pnpm core:integration`、`node scripts/kdoc-render-consistency.mjs`；
   - 按 U01–U12 矩阵跑齐关键管理端脚本与跨浏览器校验：Chromium 全模块 + `@axe-core/playwright` 0 违规（含 `pine`/`slate`/`warm`/`midnight` + `system`、`1440/1024/768/390px`、键盘与焦点恢复、P2-T064 §5 观察项复核：图片 lightbox/crop 真实栈交互及表格末尾插入立即撤销边界）+ WebKit 代表链 + Firefox 状态核验（如受当前 macOS 沙箱阻塞须如实登记 `NOT_VERIFIED` 与具体错误信息，不得伪造或跳过判断）；
   - U11 性能与构建产物基线对照：与 P2-T053/P2-T054/P2-T066 构建体积、冷构建耗时及交互响应基线对照。
3) 文档与追溯收口：逐项检查 `admin-ui-migration-inventory.json` 155 TSX 与 11 项 `retired_shims` 最终证据、`docs/issues/TRACEABILITY.md`（若适用）与 U01–U12 验收结论；明确标注 P2-E16 退出通过不等于 V1 发布就绪，继续如实保留既有独立 V1 readiness 缺口（Analytics UTC、Portal 标识、素材请求、企业 IdP 等）。

完成后先标 Review，单独自审（明确“自审，非独立审查”）范围、差异、U01–U12 证据、冻结 worktree 复现与前置依赖，满足验收后标 Done。同步 P2-T067 Execution Record、registry、STATUS、P2-T067.md/P2-T067-commands.json 证据（如无后续 Backlog 任务则明确 P2-E16 已收口及后续可选动作）。仅本地提交，禁止自动 push、merge 或 deploy；不重开已完成的 P2/P7/P8 Gate，不修改无关业务。
```
