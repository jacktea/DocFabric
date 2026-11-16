# P3-T019 下一会话提示词

以下提示词由用户在新会话发送后，才构成该项实施授权；本轮未开始执行。

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T019「跨站点作者入口与端到端联合验收」。接续 codex/phase-7-internal-knowledge-access 上的 P3-T018 本地提交 `199d969106e1de4079157c1a731956debdaa4c78`（候选）；先核对分支、实际 HEAD、暂存区与工作树，保留其他任务改动。若 HEAD 已前进，核对祖先关系并记录实际基线。

必读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-3/README.md、P3-T019、ADR-049（D1–D6）、X01–X14 验收矩阵、L01–L12 站内链接回归矩阵、docs/design/cross-site-document-links-contract-v2.md、docs/design/cross-site-reader-runtime.md、P3-T017 与 P3-T018 证据及 fixtures、KDoc／Publication／FAQ payload／OpenAPI 正式合同，以及 ADR-001/003/007/008/041/045/048 和 P7-EXIT 受限 Reader 证据。复核 P3-T018 Done / self_review_passed、正式合同与 fixtures 可用、OpenAPI 0.63.0 的三条计划路径形状（components.pathItems，带 x-docfabric-planned-path）与 `PublicSitePublication.links` 读取封套；登记 Ready 后再登记 Owner、实际基线和 In Progress。

只实现作者入口与端到端联合验收：联合权限筛选、块与行内引用的写入／修改／删除／回读、审批路径、作者文字与可定位诊断、管理预览与健康反馈；实现授权写入开关并仅在隔离验收环境开启，交付消费端先行和停写回退的启用顺序。接通 P3-T018 已交付的候选、Worker 固定绑定、reader 投影、受管 follow／arrive 与告警边界；不得回退或重写 P3-T018 的运行时语义。作者选择器、编辑与提交属于本项；生产部署、域名采购、历史迁移、跨 Project 和外链抓取仍不在范围。

按 X01–X14 验收，补跑 L01–L12；重点覆盖双重读取（可读 Site／Document、不可读组合、跨 Project／缺失／撤权／过期分页）、精确章节与锚点、丢失授权后的整份提交拒绝与保留输入、移除引用后保字保存、离线、412、保存冲突、焦点恢复，以及 390px／1440px 键盘与指针路径。使用真实两站发布、公开静态入口、受限 SSR 与 Chromium；核验服务端结果、拒绝体、响应头、原始制品摘要与审计，记录实际 cwd、命令、退出码、候选 SHA、用例和未验证项。fixture 或合同通过不代表运行时完成。

运行 pnpm validate-contracts、pnpm codegen:check、pnpm test、pnpm build、适用 lint 与 pnpm core:integration；写开关测试须在隔离环境完成，并验证停写回退仍可读取已写内容。完成后先标 Review，单独自审范围、差异、依赖和证据；通过才标 Done / self_review_passed（自审，非独立审查），同步 Issue、registry、STATUS。仅将本任务相关改动本地提交，不 push／merge／deploy；保留其他任务改动。报告本地提交与验证结果，不启动下一任务。
```
