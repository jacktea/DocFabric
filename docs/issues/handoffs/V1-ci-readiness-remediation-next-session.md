# V1 · 恢复干净 CI 与根检查

下一条候选是单独授权的工程任务，拟题「V1 发布阻塞：恢复冻结安装后的根检查、测试与构建」。按本地 Issue 流程登记后分配正式 ID。当前发布复判已给出失败证据和恢复条件。以下提示词可直接复制到下一会话。

```text
在 /Users/xiaogang/github/jacktea/DocFabric，仅在另行授权后执行「V1 发布阻塞：恢复冻结安装后的根检查、测试与构建」。先按仓库约定登记单独本地 Issue，核对 Ready、Owner 和依赖。复判任务的候选 3a644e8a6d29431dd7162282d632c9c728d1a04e 是复现锚点，开工使用 codex/phase-7-internal-knowledge-access 最新完整 HEAD，检查已包含 P8-EXIT r2 复判提交、P2-T052 自审和相关前置。记录完整 SHA、已有工作区与暂存差异，保留其他会话的修改。

必读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、GATES.md、P8-EXIT.md、本次 P8-EXIT-release-readiness-r2.md 及其命令台账、.github/workflows/ci.yml、docs/development/toolchain.md 和 scripts/toolchain.mjs。核对 P8-EXIT 的本地退出与 V1 发布就绪两套记录，沿用已有阶段退出证据。

仅处理 pnpm-lock.yaml 格式、scripts/kdoc-render-consistency.mjs 的根 checkJs、管理端已复现的两处格式和冻结安装后依赖包产物顺序。只纳入使正式根检查通过的直接关联改动。保持冻结锁文件依赖语义与产品契约。Analytics UTC 日界、Portal/发布标识、素材目录原件请求、历史 UI 与目标环境验收分别由单独任务授权处理。

验收用干净 detached worktree 与固定 Go、Node、pnpm。按实际 CI 顺序运行 pnpm install --frozen-lockfile、pnpm toolchain:check、pnpm lint、pnpm test、pnpm build、pnpm validate-contracts、pnpm codegen:check。无额外人工预构建前置。再从干净安装独立首跑正式 pnpm build 和 pnpm test，覆盖包入口及声明依赖。逐条登记候选 SHA、cwd、命令、退出码、证据及失败条件。核心和目标环境剩余缺口按 r2 台账跟踪，由另一次发布复判统筹。

先登记 Review，单独自审差异、依赖、干净环境及生成物后更新 Issue Execution Record、registry.json 和 STATUS.md。只提交本任务范围内实现与证据，提交仅本地。交接下一个需单独授权的任务并附可复制提示词。
```
