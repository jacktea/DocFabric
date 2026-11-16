# P3-T018 下一会话提示词

以下提示词由用户在新会话发送后，才构成该项实施授权；本轮未开始执行。

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P3-T018「跨站点发布解析与受控读者导航」。收到本项执行授权后，接续 codex/phase-7-internal-knowledge-access 上 `git log -1 --format=%H --grep='^feat(publishing): deliver cross-site reference contracts$'` 定位的 P3-T017 本地提交；先核对分支、实际 HEAD、暂存区与工作树，保留其他任务改动。若实际 HEAD 已前进，核对祖先关系并记录实际基线。

必读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-3/README.md、P3-T018、ADR-049（D1–D6）、X01–X14 验收矩阵、docs/design/cross-site-document-links-contract-v2.md、P3-T017 证据与 fixtures、KDoc／Publication／FAQ payload／OpenAPI 正式合同，以及 ADR-001/003/007/008/041/045 和 P7-EXIT 受限 Reader 证据。复核 P3-T017、P7-EXIT 均 Done、合同与 fixtures 可用、OpenAPI 0.62.0 的三条计划路径形状（components.pathItems，带 x-docfabric-planned-path），登记 Ready 后再登记 Owner、实际基线和 In Progress。

只实现公开与受限 Reader 的受管入口、目标导航、来源和目标的实时 serving 与授权判定；接通预检、候选、Worker 固定绑定及 reader 投影、告警和健康检查边界。使用本地受管 HTTPS 测试配置验证新旧域、路径和拒绝响应。遵守正式合同和 ADR-049：来源 Host／受管前缀先确定来源 Site，先鉴权再查句柄；目标落点重验来源绑定、来源／目标 Active 与访问模式；受限来源交接只在服务端引用授权上下文，浏览器不转交来源凭证；读者字节只能含作者文字、格式和不透明 64 位十六进制 handle。所有写入口保持关闭；作者选择器、编辑与提交属于 P3-T019。生产部署、域名采购、历史迁移、跨 Project 和外部链接抓取不在本项范围。

按 X03–X07、X09–X10、X12、X14 验收，覆盖真实候选、激活／回滚竞态、授权前查找拒绝、投影泄漏、缓存与重定向边界、停用与目标转 restricted、旧域撤销和并发 head 切换。运行 pnpm validate-contracts、pnpm codegen:check、pnpm test、pnpm build、适用 lint 与 pnpm core:integration；记录实际 cwd、命令、退出码、候选 SHA、真实 Worker／公开入口／受限 SSR／Chromium 证据和未验证项。fixture 或合同通过不代表运行时完成。

完成后先标 Review，单独自审范围、差异、依赖和证据；通过才标 Done / self_review_passed（自审，非独立审查），同步 Issue、registry、STATUS。仅将本任务相关改动本地提交，不 push／merge／deploy；保留其他任务改动。报告本地提交与验证结果，并提供 P3-T019 的可复制下一会话提示词（目标、必读、Git 基线、范围、依赖、X01–X14／L01–L12 验收与自审、本地提交要求），不启动下一任务。
```
