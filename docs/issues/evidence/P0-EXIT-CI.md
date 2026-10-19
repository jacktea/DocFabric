# P0-EXIT — 远端 CI 补证据与 Gate 复核

日期：2026-10-19（Asia/Shanghai）；Owner / model：Codex（GPT-6）；cwd `/Users/xiaogang/github/jacktea/DocFabric`；沿用 `codex/p0-t001-workspace`。仅继续 P0-EXIT，不启动 Phase 1。

## Authorization, baseline and branches

用户连接 `https://github.com/jacktea/DocFabric.git` 后，执行者明确询问推送当前分支、跟踪 CI 并补齐 P0-EXIT 的授权；用户确认推送 main 与 `codex/p0-t001-workspace`。按其上下文将“确认退出”解释为“确认推送”，已在执行前说明。授权范围是本轮分支推送、CI 与 Gate 补证据，不包含合并、部署、发布或后续 Phase 1 实现。

开工工作区干净，实际基线 `3606314c4241cda5f7c63efb9b6b64da5389d593`；开工前旧 P0-EXIT 审计 exit 0。已核对仓库规则、原 Gate 交接与全部退出标准，沿用上一轮 21 项依赖的逐项复核，确认其 registry/Issue/evidence 未漂移。本轮建立独立固定基线审计，旧 evidence/commands/audit 均保留，不在变更后重新运行旧审计冒充当前结果。

远端原无分支与 CI 记录；`git push --atomic --set-upstream origin main codex/p0-t001-workspace` 成功创建两个分支并配置 tracking：

- `main`：`6dbd7f14cbcce21b24313322013392ce800cb8ce`，保持原提交，未合并或快进。
- 工作分支初次推送：`3606314c4241cda5f7c63efb9b6b64da5389d593`，随后仅此分支推进到修复候选 `7ba49cca99fe72c18474f2c7237c66809a0e1fb7`。

首次传输较慢，诊断时它已成功退出；终止命令仅报告进程不存在，没有实际终止进程。带进度的幂等重试返回 Everything up-to-date，未改全局 Git 配置，未 force push。完整命令与失败/超时观察见 [commands](P0-EXIT-CI-commands.json)。

## First remote result and repair

[首次 CI 39216733177](https://github.com/jacktea/DocFabric/actions/runs/39216733177)，push，精确 head SHA 为本轮基线。`migration-smoke` success；`checks` 的 Test 步骤失败，后续 build/contracts/codegen 被跳过，不计为通过。Root 56、Admin 3 通过；Renderer 4 通过/5 失败，首个断言 `dist/index.html must exist`，其余缺少 normal fixture 的生成页面。

原因：`apps/site-renderer/src/tests/renderer-ssg.test.ts` 在 normal SSG 断言前没有构建步骤。此前本地 `dist` 已存在，所以本地通过未能证明干净 checkout 的测试可执行。此处修正这一验证缺口，不改写原历史证据或把失败归为业务缺陷。

修复提交 `7ba49cca99fe72c18474f2c7237c66809a0e1fb7` 只修改该测试文件：新增 Node `before` hook，在所有断言前显式以 `DOCFABRIC_FIXTURE=normal` 调用实际 Astro build。保留现有 normal/fallback/hide 输出、固定资源哈希与内容断言，不改变测试数量、跳过失败或调整 workflow 顺序。

本地将旧生成目录移到 `/tmp/docfabric-p0-exit-ci-dist-3606314`，从不存在 `dist` 且父环境 `DOCFABRIC_FIXTURE=hide` 的状态运行 Renderer 测试，9/9 通过；根 lint 与完整 test 通过（56/56、3/3、9/9，client/Go 通过）。旧生成目录已保存，不删除来源文件。修复提交经暂存差异复核后仅推送工作分支。

## Exact candidate remote evidence

[第二次 CI 39217290737](https://github.com/jacktea/DocFabric/actions/runs/39217290737) 对应精确候选 `7ba49cca99fe72c18474f2c7237c66809a0e1fb7`，已 completed / success，attempt 1。`checks` 与 `migration-smoke` 两个 job 均 success，frozen install、toolchain:check、lint、test、build、validate-contracts、codegen:check 与 db:smoke 全部实际完成；只有仅失败时运行的容器诊断步骤正常 skipped。两个 run 的 API 元数据、job/step 状态、runner 信息和日志摘录保存在 [run record](P0-EXIT-CI-run.json)，不以本地同命令代替远端结果。

已观察的 runner 环境是 GitHub-hosted Ubuntu 24.04.5（`ubuntu-latest` 标签、镜像 `ubuntu-24.04`、image version `20261012.334.1`、runner `2.337.0`）。工具链检查报告 Go 1.25.5、Node 24.12.0、pnpm 10.27.0、TypeScript 5.9.3。GitHub 提示三份 Action 原 Node 20 运行时被强制置于 Node 24，并提示 ubuntu-latest 将迁移 Ubuntu 26；保留这些非失败提示，当前证据不证明未来 runner/action 变化仍兼容。未借机改动 workflow 或依赖版本。

## Gate criteria and evidence scope

原十项 PHASE-0 标准与 21 项依赖证据见 [上一轮逐项复核](P0-EXIT.md)。本轮追加远端 CI 实测与干净构建测试修复；正式 ADR/Schema/fixture/OpenAPI/生成绑定、四份迁移、业务服务、Compose 和原启停说明均保持字节不变。完整持久三服务/四入口启停继续引用 T018/T019；上一轮四项 Docker smoke 的服务实现与迁移字节未变，本轮没有重新启动持久栈。

本轮代码候选与基线唯一差异是 SSG 测试前置构建；其后的 Gate 记录、README/工具链状态与交接都是复核文档或审计辅助文件，不是新增业务实现。审计分别核对候选 test blob、其余交付字节、94 个 Issue、8 个其他 Gate 和 32 个 Epic。本轮记录的 CI 覆盖精确候选 SHA，不把后续文档提交的 HEAD 冒充该 run 的 head SHA；最终推送若触发新 run，其结果单独核对。

Phase 0 只验证架构基础，不代表有效权限、服务并发/持久化幂等、提审批准、两套搜索物理隔离运行路径或发布原子性通过；HTTP fixture probe 不是业务 Server，真实业务仍诚实返回 501，Worker 仍是 probe/at-least-once。

## Review and disposition

本轮 Blocked → In Progress；精确候选两个远端 job 全通过后先进入 Review / self_review_pending，再由同一模型单独自审完整差异、所有新增文件、依赖/历史保护、首次失败与修复验证、CI head SHA/job/runner 与状态一致性。Review 审计、lint、显式格式检查、diff --check 均 exit 0；133 个修改文档内本地链接目标存在。审计确认 11 个本轮文件（唯一代码变更是测试 before hook）、779 份前置文件字节不变、94 个 Issue/8 个其他 Gate/32 个 Epic 不变，工作树的测试代码与通过 CI 的候选 blob 一致。此为自审，非独立审查。

最终 **Done / self_review_passed**：PHASE-0 全部退出标准已具备可定位证据，CI 缺口关闭；Gate 批准仅表示 Architecture Bootstrap 退出，不表示业务功能、完整 V1 发布、部署或合并获批。Gate 记录/registry/STATUS/README/工具链说明同步，历史证据保持原文。后续文档提交与已通过候选的差异被审计明确限制；不把候选 CI 结果伪称为后来提交的运行结果。

下一候选仅准备 [P1-T001 新会话提示词](../handoffs/P1-T001-next-session.md)；其 registry 仍 Planned、Owner 空，不自动领取或执行。本仓库没有 `docs/plans/PHASE-1.md`，交接使用 PLAN.md 与 `docs/issues/phase-1/README.md` 的实际阶段计划，并要求按正式 P0 合同复核身份/组织/项目规格后再认领。
