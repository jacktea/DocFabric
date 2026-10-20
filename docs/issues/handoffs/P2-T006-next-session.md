# 下一会话提示词 — P2-T006（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T006 — Properties、Locale 与引用编辑**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支，不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

前序实现候选 `ceea4c8bf11d805d0bc7fd13dfed692b4b8dcbcc`，自审修复候选 `8445b3b10cd638f8a3691e15dd24982db6bfac6c`，随后有本地 Done/自审收尾提交；新任务以现场 HEAD 为准。

P2-T005 开工基线为 `f5b86d1c0803c9a59e31c9eb68e0c2b8349e6a15`，它不是本新任务的开工 HEAD。P2-T005 本地完成的候选与自审提交以 Git 为准。先运行：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T005-audit.mjs
```

确认分支正确、保护已有修改、固定实际 HEAD，且 P1-EXIT / P2-T005 / P2-T004 均 Done，前序审计 exit 0 后才修改。开工后不改写、不重跑 P2-T005 的历史审计；新建固定实际 HEAD 的 P2-T006 审计与台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T006.md`。
- `docs/issues/evidence/P2-T005.md`、`P2-T005-review.md`、`P2-T005-commands.json`；P2-T004 / P1-EXIT 的交付与证据。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md` 和 `screens/document-editor-v2.md`；选定原型 `2a1a373c9e1b44b6a5c595b7ebe21bdc` 及纠正。
- `api/openapi.yaml`、ADR-010/012/014/015/016/017/018、`packages/core-client`、`packages/kdoc-tiptap`；实际归属/元数据/Locale/引用契约。
- `apps/admin-web/src/components/editor/`、`src/editor/`、`src/services/editorService.ts`、`src/fixtures/editorFixture.ts`、`src/tests/document-editor.test.ts`、`apps/admin-web/README.md`；`scripts/admin-editor-core.mjs` 与 `scripts/admin-editor-browser.mjs`。

P2-T005 已交付真实 Tiptap、稳定块 ID、可收起 Context/Properties、草稿自动/手动保存、并发保护、精确两步提审、归档与真实浏览器/Core/PostgreSQL 验证。Properties 目前只读，保留了合法引用卡；Hub/列表/Space 服务仍是显式 fixture。生产编辑器使用同源 `/api/v1` 或显式 API 根地址，内存 Bearer 凭证，无失败回退 fixture。

## 细化与范围

P2-T006 应保持 Planned / outline / owner=null / review=not_started；读依赖证据并完成 Refinement Before Ready，补齐模块、真实接口、权限/失败/状态验收和命令。规格复核后改 execution，Planned → Ready → In Progress，登记 Owner 和实际 HEAD。

只实现 Properties 中 Space 归属展示、同 Space Collection memberships/Primary、五类 Audience、适用产品版本、Owner、Locale 与合法引用编辑。

- 一个 Document 只能属于一个 Space；禁止通过属性面板擅自跨 Space 移动。Collection 无 ACL，移除 membership 不归档文档，Primary 最多一个且可空。多集合无 Primary 时不自动补一个；只改变归属不复制 identity/WorkingCopy。
- Audience 精确为 `Public / Customer / Partner / Internal / Private`；不是 RBAC。产品默认版本只影响后续新建，Owner 元数据不授予权限。
- Locale Variant 与同一 identity 绑定；**先核实正式创建 Variant 入口**。若现有契约缺失，不用私有格式或重复 createDocument 绕过；记录具体缺口，暂停受影响部分并继续其他已授权内容。
- Snippet 固定精确已批准 Revision，Asset 引用保持 AltText 省略/空串/覆写语义；显式升级只改消费者草稿并重新提审。复杂库/上传与升级流程仍归 P2-T009/T010，不以引用卡假称资源解析完成。
- 保留 P2-T005 Action Bar/Header/Properties 分工、occurrence 不复制、保存不生成 Revision、精确提审与归档冻结。避免在组件中绕过 EditorSession 的保存串行化及 pending 操作保护。
- 不实现离线恢复/三方合并（P2-T007）、修订差异（P2-T008）、站点构建发布（Phase 3）、AI/实时协同（Phase 9）。

## 验证、自审和本地提交

根六项 `pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`；专项 `pnpm --dir apps/admin-web test`、`node scripts/admin-editor-core.mjs`、`node scripts/admin-web-screenshots.mjs`，加 P2-T006 固定基线审计。

按新增属性交互扩展真实 Core/PostgreSQL、浏览器和权限/失败测试；截图不可证明业务权限。仅追加 P2-T006 证据，保留前序图片和报告条目。记录 cwd、命令、退出码、失败及修复，不把未验证写为通过。必要依赖变更应仅刷新对应 codegen provenance，不改历史生成源。

完成先 Review 并做本地候选提交，再单独自审（明确“自审，非独立审查”）；通过后 Done，同步 Issue Execution Record、registry、STATUS。只准备下一任务的完整可复制提示词并本地提交，不自动启动下一项。
