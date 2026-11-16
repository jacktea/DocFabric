# P7-T011 下一会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P7-T011「组织设置页面与导航闭环」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-7/README.md、docs/issues/phase-7/P7-T011.md、docs/issues/settings-completion-plan.md、docs/design/space-organization-settings-spec.md、docs/design/decisions.md 的最终人工决定、docs/design/REVIEW-INDEX.md、docs/design/STATE-ACCEPTANCE-MATRIX.md、ADR-010/039/042/043/050，以及现行 api/openapi.yaml 和 api/PROTOCOL.md。核对 P7-T010 的 Done、自审、真实 Core/PostgreSQL 验收、命令台账与兼容边界，同时查看 P7-EXIT r2、P7-T009、P2-T046 和 P2-T051 的证据。

在 codex/phase-7-internal-knowledge-access 复核 git status、最新 HEAD（完整 SHA）以及 P7-T010 的实施候选 5439b740de2b6a9190554113633bc9700c6af53c 和其本地自审交付是否在当前基线中。复核现行合同与应用实际迁移（已交付基线 OpenAPI 0.66.0，迁移 0048）。保留他人已有 STATUS、状态矩阵、DEPENDENCIES、TRACEABILITY、文档链接规划与其他工作。仅在本会话授权、依赖及门禁证据满足、规格与冻结决定一致后登记 Owner 和完整基线，按 Planned → Ready → In Progress 认领。记录并暂停遇到冻结冲突的部分。

复用 Organization Shell 和正式生成客户端，交付独立 #/org/settings，通过当前已验证组织会话限定范围。基本资料卡显示名称、纯文本描述及只读组织 ID。接入真实 GET/PATCH 和强 ETag/If-Match，按返回的组织角色区分更新与只读。保存后从真实 /auth/session 和 /auth/organizations 重新获取组织名，更新 Hub、TopBar、组织切换器。支持深链、刷新、后退/前进、切换组织和登出，隔离组织缓存与草稿。412 保留输入，查看最新值并二次确认后重载；覆盖 401/403/404/422、网络故障和离开有修改。衔接团队、成员、身份集成和 API 令牌现有四个入口及原有授权。范围限此 UI 和导航，组织删除/账单/SCIM、项目内组织切换、空间/发布语义调整和 P2-T052 联合验收留待相应授权。

对照批准的 Organization Shell 与补充设计，在真实 Core/PostgreSQL 和 Chromium 验证 O01–O03/U01–U02、四个入口、组织与项目管理员区分、撤权、保存与刷新、冲突保留输入和跨组织草稿隔离。覆盖 1440/1024/768/390px、键盘焦点、读屏错误播报和空/错/加载状态。按 Issue 运行正式合同、生成、根检查和实际浏览器路径，记录 cwd、命令、退出码、候选 SHA、证据与限制。既有根 lint/根 TypeScript 问题按实际输出登记。

先标 Review，再单独复核候选差异、依赖、状态和证据。通过后标 Done / self_review_passed，明确是自审，同步 Execution Record、registry、STATUS、证据并本地提交。仅本地交付，结束提供 P2-T052 下一会话提示词。
```
