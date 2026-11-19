# 管理端统一 UI：主干合并与规划证据

2026-11-17 · cwd `/Users/xiaogang/github/jacktea/DocFabric` · Owner Codex。

## 授权与交付边界

用户明确要求：相关技术栈统一升级至最新稳定版本；当前分支合入主干并提交远程，然后新建分支，改造前先准备具体 Spec、计划和任务。本轮交付旧分支合并/主干推送、新分支及本地规划；没有启动任何迁移实现、部署或外部模型调用。

## Git 操作

- 初始分支 `codex/phase-7-internal-knowledge-access@f02fb411a9d2d9929c3b327ea73279a79344cea7`，工作区干净。
- `git fetch origin` exit 0；`git rev-list --left-right --count origin/main...HEAD` 为 `0 64`；`git merge-base --is-ancestor origin/main HEAD` exit 0。远端原主干 `5511229691b379df139da74ccf5385f6b8aa3bd5`。
- 合并前维护提交 `3b1b1b96f5add9541500aa891e918b54fb10f093`：仅锁文件格式与 codegen 输入指纹，没有修改依赖版本或 API/产品代码。
- `git switch main`、`git merge --ff-only codex/phase-7-internal-knowledge-access`、`git push origin main` 均 exit 0，包含原 64 项与维护提交共 65 个提交，无冲突、无 force push。
- `git ls-remote --heads origin main` exit 0，返回 `3b1b1b96f5add9541500aa891e918b54fb10f093`，与本地主干相同。
- `git switch -c codex/admin-ui-shadcn` exit 0，新分支起点同上述主干；规划提交只留在此本地分支。

## 合并前验证与维护修复

[命令台账](admin-ui-system-planning-commands.json)保留首次环境失败、固定工具链首轮和最终轮命令、cwd、退出码、用时、完整本地日志位置/哈希及提交的日志节选。

1. 宿主默认 Go 是 1.26.10。仅设置 GOTOOLCHAIN 不足以通过根检查，因为版本检查显式使用 `local`；第一轮六项均 exit 1，未视为代码失败或通过。
2. 切换 PATH 到已安装 `/Users/xiaogang/.go/go1.25.5/bin`，Node 24.12.0、pnpm 10.27.0、TS 5.9.3。发现 `f02fb41` 的锁文件未遵循仓库 Prettier 格式，且生成 manifest 仍记录旧指纹。原锁文件 SHA-256 为 `3fe3c74fb244098e3957c70093e3002b664e7d08c31e52a1e9bd9c6853ca6d0c`，原 manifest 记录 `10fa98e62823341e2224e25097f50e3bdf62d1aa2359b46523d2fa16d4e8110f`，在修复前已经漂移。首轮 lint/test/合同/codegen 失败，build 通过。
3. `pnpm exec prettier --write pnpm-lock.yaml` exit 0；使用 js-yaml 分别解析 HEAD 和格式化后锁文件，`assert.deepEqual` exit 0。`pnpm codegen` exit 0，只有 manifest 锁文件哈希改变，Go/TS 生成代码不变。新增锁文件哈希 `75c21c711c3ff95cfd0e748f2d9c0198baeba4bf373787513559ba1da275db08`。
4. 完成全部维护修改后，按固定工具链顺序重跑六项，期间不再修改产品/配置文件，结果如下。

| 检查 | exit |
| --- | ---: |
| pnpm toolchain:check | 0 |
| pnpm lint | 0 |
| pnpm test | 0 |
| pnpm build | 0 |
| pnpm validate-contracts | 0 |
| pnpm codegen:check | 0 |

本轮是现有工作区根检查，不冒充干净 checkout、真实数据库/浏览器全验收或远端 CI。未重新运行 db:smoke/core:integration/完整 UI；没有据此改变 V1 release-readiness 的 not_ready 结论。

## 规划产物与依据

- [Spec](../../design/admin-ui-system-spec.md)、[ADR-051](../../adr/ADR-051-admin-ui-system.md)、[实施计划](../../plans/admin-ui-system-plan.md)、P2-T053～P2-T067（15 项 execution / Planned / 未认领）。
- [版本快照](../../design/admin-ui-dependency-baseline.md)：官方 npm registry 32 包均查询成功，无预发布；记录 source/时间/engine/peer。Node 26.13.1 最新 LTS 来自官方发布表。元数据核对不等于安装兼容验证。
- [迁移清单](../../design/admin-ui-migration-inventory.json)：101 个 admin TSX + 14 个共享 editor React TSX 全部有唯一任务归属和基线 SHA-256，全部 Planned。
- [U01–U12](../../design/admin-ui-acceptance-matrix.md)：主题/状态/并发/权限/发布/编辑器/可访问性/响应式/性能/清退/可复现证据；本轮没有运行新版组件验收。
- 读取既有 P2-EXIT 最终复判、P7-EXIT r2、P2-T046、P2-T052、P8-T007 及当前冻结设计。实施首项仍须现场核对依赖；规划不替代 Ready 认领。

## Review

规划先进入 Review，随后单独自审，现为 **self_review_passed（自审，非独立审查）**。实施 Issue 全部保持 Planned；不把规划完成记作迁移 Done。

- `python3 docs/issues/evidence/admin-ui-system-planning-check.py` 最终 exit 0：15 项 execution/Planned、旧 Issue/Gate/Epic 数据不变、依赖无环、115 个文件唯一归属/哈希匹配、32 个稳定版本、22 份新 Markdown 的 264 个本地链接有效。首轮检查器未展开历史 Epic 依赖 `P2-E07`，报 KeyError；补充 Epic→issue_ids 展开后复验通过，未修改历史依赖。
- `git diff --check` exit 0；首次暂存检查发现日志节选的行号前缀与原始尾空格引入 trailing whitespace，已仅去除节选尾空白并注明，完整原始日志哈希不变；最终 `git diff --cached --check` exit 0。自审确认本分支相对主干只新增/修改规划、证据和索引，未改产品代码、依赖或正式合同。registry 历史条目的原始排版也保留，避免全文件格式噪声。
- 自审补充 T053 升级前/后两份性能基线，避免仅用升级后的测量掩盖工具链升级自身退化；核对非发布操作与不可变性、最新版本不兼容处理、业务模块和编辑器依赖、旧组件清退与交接连续性。
- 交付边界：已主干推送的是旧分支及维护修复；新规划分支仅本地提交。远端 CI 未在本轮观察到完成，不声称通过；V1 readiness 仍需独立复判。

下一候选：[P2-T053 复制提示词](../handoffs/P2-T053-next-session.md)。每项完成后必须继续提供下一会话提示词，不自动执行后续任务。
