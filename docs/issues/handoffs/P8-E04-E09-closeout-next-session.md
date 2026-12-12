# 交接 — P8-E04～E09 全系统整改批次收口（P8-T026 验收完成，V1 复判 not_ready）

- 交接生成时间：2026-12-13
- 交接来源：[P8-T026](../phase-8/P8-T026.md)（Wave 5 / P8-E09，最后一项；验收完成 / `self_review_passed`（自审），registry 条目由主 agent 最终同步）
- 下一动作：**用户明确授权后的 V1 发布就绪残余关闭与批次合并/发布**
- 当前工作树：`/Users/xiaogang/github/jacktea/DocFabric-wt/t026`，分支 `codex/p8-t026`（基于 `codex/perf-bugfix` @ `1a033793`）；本地提交，未 push、未合并 `main`

## 1. 当前进度摘要

- Wave 0～5 的 17 个 Issue（`P8-T009`～`P8-T025`）均已完成并合入 `codex/perf-bugfix` 本地基线；`P8-T026` 在本工作树完成两轮真实隔离全栈验收、10/10 根门禁与 V1 发布就绪复判。
- `P8-T026` 两轮（`round-1` 203s / `round-2` 199s）各 **19 checks / 0 fail / 0 unverified / 0 pageerror / axe critical+serious 0**；数据集为 **1,030 文档 / 50 空间 / 200 FAQ（40 批准）/ 200 Snippet / 500 素材 / 150 成员**，公开站 1,000 文档大构建 ZIP `2.08MB`，受限站 FAQ payload 按需，历史激活→V2→回滚 V1 通过。
- Plan §5 全部定量 SLA 实测达标：登录首屏 JS `338,888` raw / `108,131` gzip；总览聚合请求 `6`（Governance 顺序读 `1` 单独记录）；spaces `1`、snippets `3`；5 万字输入 P99 `4.4ms`；counts/spaces/documents P95 `9/8/10ms`（R1，R2 `9/6/10ms`）；零快照写；20 并发 960 请求 0 fail/0 deadlock/0 lock waiter；1,000 文档 Worker 构建 `51/55s`、RSS 峰值 `118.6/134.9MB`、0 死信；renderer 两轮各 10,000 随机 404、RSS 峰值 `402.3/403.2MB`、第二波增量 `9.3/12.2MB`、GC 堆增量负值；304 零 Core/零读盘；401 零组织标识；Mermaid XSS 0；回滚复用保留制品。
- 全仓 10/10 根门禁退出码 `0`（以 [P8-T026-gates.json](../evidence/P8-T026-gates.json) 为准）。
- **V1 发布就绪复判：`not_ready`**。`P8-EXIT.release_readiness` 已更新为 baseline `a89686c8`（验收代码 `73fbc35d`）/ result `not_ready` / evidence `evidence/P8-T026.md` / commands `evidence/P8-T026-gates.json`。T026 范围内全部通过；未 ready 的唯一依据是 **P8-EXIT r2 两项未关闭的验收残余**（见 §3）。
- 验收暴露并已最小修复 3 类真实回归：组织成员并发创建 `40P01` 死锁、真实登录后 `demo services requested before loadDemoServices()` 空屏、Overview spaces 重复读与虚拟树非法 `aria-rowcount`。对应提交与回归测试见 [P8-T026.md §6](../evidence/P8-T026.md)。

## 2. 代码、契约与证据锚点

- 验收脚本：[P8-T026-acceptance.mjs](../evidence/P8-T026-acceptance.mjs)（`--run round-1|round-2|gates`；`P8T026_FRESH` / `P8T026_KEEP_STACK`）
- 两轮机读报告：[P8-T026-report.json](../evidence/P8-T026-report.json)（`passed: true` / `runs: 2`）
- 门禁台账：[P8-T026-gates.json](../evidence/P8-T026-gates.json)
- 证据正文：[P8-T026.md](../evidence/P8-T026.md)（SLA 对照、门禁、回归修复、限制与就绪判定）
- V1 旧残余：[P8-EXIT-release-readiness-r2.md](../evidence/P8-EXIT-release-readiness-r2.md)
- registry：`P8-EXIT.release_readiness`（P8-T026 条目状态待主 agent最终同步）
- 状态快照：[STATUS.md](../../../STATUS.md)
- 产品修复提交：`f5668eeb`（core 成员并发锁）、`bafaa1d8`（admin-web 真实登录/首屏 spaces/ARIA）
- 验收冻结提交：`73fbc35d`；报告提交 `25b1ae67` / `6f849eff`

## 3. 未关闭的 V1 发布残余（not_ready 依据）

以下两项来自 P8-EXIT r2，**不在 P8-T026 的 Plan §5 SLA 与 10 门禁清单**，本轮未关闭、也未复跑其原版脚本：

1. **Portal 公开制品内部标识**：公开页 `data-reader-analytics-config` 仍写入真实 `siteId`；P6-T006 的“制品无内部标识”验收与 ADR-047 的 `/public/sites/{siteId}/analytics` 寻址冲突未对齐。恢复条件：独立任务先对齐两者，再重跑原版 Portal 导出验收与 Reader 同源/跨域访问/反馈。
2. **素材目录窗口原件请求**：r2 四次运行中一次在目录切换窗口计到 `/versions/1/content`；P8-T015/T018 可能降低了预览请求，但未复跑该 Chromium 断言，目录切换瞬间“零原件请求”仍无本轮证据。恢复条件：保留显式下载/精确版本/焦点恢复，验证网格与目录切换期间不请求原件，再重跑原版脚本。

另：无独立第二审查；生产 TLS/反向代理/CDN、目标企业 IdP、非 Chromium、真实屏幕阅读器与触屏仍待目标环境验收。P8-T023 的 50MB+ 站点构建与 S3 503 退避注入不在本轮数据集内。

## 4. 非目标与边界

- 不自动 push、合并 `main`、打 tag、发布镜像或部署；等待用户明确授权。
- 不改冻结产品语义；关闭 r2 残余时如涉及 P6-T006/ADR-047 口径，先记录设计对齐，不自行发明规则。
- 不自动开始 `P9-E01`（Yjs 实时协同，保持 `Deferred`）或其他新路线图任务。
- `P8-T026` 的 registry 状态/owner/review 字段由主 agent最终同步；本工作树已登记验收证据与 `release_readiness`。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 的 P8-T026 验收完成后，继续 V1 发布就绪收口（不要自动 push/merge/tag/部署，也不要自动开始 P9-E01）。

先读：AGENTS.md → STATUS.md → docs/issues/evidence/P8-T026.md → docs/issues/evidence/P8-EXIT-release-readiness-r2.md → docs/issues/registry.json 中 P8-EXIT.release_readiness 与 P8-T026 条目 → 本交接文件。

当前事实：
- P8-T026 两轮真实隔离全栈各 19 checks / 0 fail / 0 unverified / 0 pageerror / axe 0；10/10 根门禁 exit 0；Plan §5 全部 SLA 实测达标；数据集 1,030 文档 / 50 空间 / 200 FAQ / 200 Snippet / 500 素材 / 150 成员，公开站 1,000 文档 ZIP 2.08MB，受限站 FAQ payload 按需，历史激活→V2→回滚 V1 通过。
- P8-EXIT.release_readiness 已复判为 not_ready：T026 范围内全过，仅剩 r2 的 Portal 公开制品 siteId 断言与素材目录切换窗口原件请求两项未关闭；P8-T026 registry 条目等待主 agent最终标记 Done / self_review_passed。

请在用户明确授权后：
1) 为上述两项各开最小独立 Issue：先对齐 P6-T006 的“制品无内部标识”与 ADR-047 的 analytics 寻址口径（或记录正式设计例外），并修复/验证素材目录切换的预览请求边界；不得放宽原断言。
2) 重跑 P8-EXIT r2 的原版 Portal、素材目录与干净安装验收，结合本轮 P8-T026 两轮报告和 10/10 门禁更新 release_readiness；结果仍须如实写 ready/not_ready。
3) 若复判 ready 且用户明确授权，再合并 codex/p8-t026 到 codex/perf-bugfix / main、push 并构建发布镜像；否则仅交付残余关闭证据与下一提示词。
```
