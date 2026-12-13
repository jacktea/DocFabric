# V1 整改分支合入本地 main（下一会话启动提示词）

`P8-EXIT.release_readiness` 已在 r4 转正为 `ready`（基线 `codex/perf-bugfix` @ `1160cd37`，[r4 证据](../evidence/P8-EXIT-release-readiness-r4.md)）。`codex/perf-bugfix` 仍是本地分支：未 push、未合并 `main`、未打 tag、未部署；`P9-E01` 维持 `Deferred`。下一步是把整改分支合入本地 `main`，需要用户明确授权。

## 当前进度摘要

- **就绪状态**：`ready`。r3 关闭了两项 r2 残余（素材目录切换原件竞态、ADR-047 例外对齐），r4 把两套历史验收脚本同步到现行契约并各实跑一轮，均退出 `0`。
- **分支关系**：`main` @ `2f5cdb67` 是 `codex/perf-bugfix` 的祖先，可快进合并。`origin/main` @ `8d1efca6`（标签 `v1.0.6`）；本地 `main` 已领先它 16 个提交（`P3-E14`、`P3-E15`，未 push），整改分支又领先本地 `main` 36 个提交（含 r4 两笔），合并后本地 `main` 将领先 `origin/main` 50 余个提交。
- **契约基线（分支）**：OpenAPI `0.101.0` / 292 操作；迁移 `0001`～`0010` / 148 表。
- **证据**：产品代码的 10/10 根门禁见 [r3 台账](../evidence/P8-EXIT-release-readiness-r3-gates.json)（19:07–19:15，其后产品代码未变）；两套验收脚本与 `lint` 见 [r4 台账](../evidence/P8-EXIT-release-readiness-r4-gates.json)。

## 合并前需要处理或核对的事项

1. **`deploy/README.md` 的迁移基线表述有误（未修，留给下一任务）**。第 137 行标题写「升级停机窗口（`0005` → `0010`）」，第 139 行正文写「从已发布的 `0005` 基线升级到当前 `0010`」。实际已发布的 `v1.0.6`（`8d1efca6`）只有 `0001`～`0004`，`0005` 只存在于未推送的本地 `main`。升级应表述为从 `0004` 起、单事务应用 `0005`～`0010`。
2. **停机实测口径不覆盖完整的升级路径**。[P8-T027 证据](../evidence/P8-T027.md) 记载的实测是 `0005→0009`。从已发布的 `0004` 升到 `0010` 还要应用 `0005` 与 `0010`，按 `deploy/README.md` 的描述二者是新增表与索引，但未包含在那次实测内。
3. **`STATUS.md` 第 9 行**写「发布镜像基线仍为 `v1.0.5`（`71a9ea07`）」，而 `origin/main` 上有 `v1.0.6` 标签，需核对后统一。
4. **合并方式由用户决定**：`--ff-only` 直接快进，或 `--no-ff` 保留一个合并提交。两种方式合并后的树都与分支头一致。

## 契约与代码锚点

- 就绪判定：[registry.json](../registry.json) 的 `gates[P8-EXIT].release_readiness` · [GATES.md#p8-exit](../GATES.md#p8-exit)
- 证据链：[r4](../evidence/P8-EXIT-release-readiness-r4.md) · [r3](../evidence/P8-EXIT-release-readiness-r3.md) · [P8-T028](../evidence/P8-T028.md) · [P8-T027](../evidence/P8-T027.md)
- 升级说明：[deploy/README.md](../../../deploy/README.md) · [backend/migrations/README.md](../../../backend/migrations/README.md)
- 迁移文件：`backend/migrations/0001_core.sql` ～ `0010_cleanup_tombstones_and_indexes.sql`

## 非目标边界

- 未经用户明确授权，**不得** push、合并到 `main`、打发布 tag、部署镜像或开启 `P9-E01`（`Deferred`）。
- push、打 tag、发布、部署是四个各自独立的授权，合并的授权不连带其余三项。
- 不得修改 `0001`～`0010` 已发布迁移的校验和；新增只允许前向迁移。
- 本任务不重开 `P8-EXIT` 判定，也不重跑历史验收脚本；`release_readiness` 已为 `ready`。

## 可直接复制使用的下一会话启动提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 执行 V1 整改分支合入本地 main 的合并前准备（仅在用户明确授权范围执行；不自动 push / 打 tag / 发布 / 部署 / 开始 P9-E01）：

先读：AGENTS.md → STATUS.md → docs/issues/registry.json 中 P8-EXIT.release_readiness 条目 → docs/issues/GATES.md#p8-exit → docs/issues/evidence/P8-EXIT-release-readiness-r4.md → docs/issues/handoffs/V1-merge-to-main-next-session.md。

背景：P8-EXIT.release_readiness 已为 ready（r4）。codex/perf-bugfix 是本地分支；main 是它的祖先，可快进。

先做只读核对并向用户报告，再按用户本轮的明确授权执行：
1. 核对分支状态：工作区是否干净；codex/perf-bugfix 相对 main 与 origin/main 的提交数；是否仍可快进；OpenAPI 与迁移基线（0.101.0 / 292 操作；0001～0010 / 148 表）。
2. 核对升级说明：已发布的 v1.0.6（8d1efca6）止于迁移 0004，而 deploy/README.md「升级停机窗口」写成从 0005 起；确认 P8-T027 停机实测的口径（0005→0009）是否覆盖 0004 → 0010 的完整升级路径。发现与事实不符处，列出具体文件与行号。
3. 核对 STATUS.md 第 9 行「发布镜像基线 v1.0.5」与 origin/main 上的 v1.0.6 标签是否一致。
4. 仅当用户明确授权合并时：按用户指定的方式（--ff-only 或 --no-ff）把 codex/perf-bugfix 合入本地 main，并在合并后复核 main 的树与分支头一致。push、打 tag、发布、部署各自需要单独的明确授权，不得连带执行。
5. 任务完成后本地提交本次任务产生的代码与文档（按任务范围 add、提交后工作区干净、不 push），并按 AGENTS.md 为下一条候选任务生成交接文件（其启动提示词同样写入本条要求），在交付回复中附上可直接复制的启动提示词。
```
