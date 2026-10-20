# 下一会话提示词 — P2-T007（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T007 — 自动保存、离线恢复与冲突**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支，不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

前序任务 P2-T006 在 `codex/phase-2-editor-admin` 本地完成；新任务以现场 HEAD 为准。先运行：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T006-audit.mjs
```

确认分支正确、保护已有修改、固定实际 HEAD，且 P1-EXIT / P2-T004 / P2-T005 / P2-T006 均 Done，前序审计 exit 0 后才修改。开工后不改写、不重跑 P2-T006 的历史审计；新建固定实际 HEAD 的 P2-T007 审计与台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T007.md`。
- `docs/issues/evidence/P2-T006.md`、`P2-T006-review.md`、`P2-T006-commands.json`；P2-T005 / P2-T004 / P1-EXIT 交付与证据。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`；选定原型 `b6e1151d2e204b74982b204d931d1f32`（保存恢复与并发冲突）及纠正。
- `api/openapi.yaml`、ADR-012/014/015/016/017/018；WorkingCopy ETag 机制与 PROTOCOL.md。
- `apps/admin-web/src/components/editor/`、`src/editor/`、`src/services/editorService.ts`、`src/fixtures/editorFixture.ts`、`src/tests/document-editor.test.ts`；`scripts/admin-editor-core.mjs` 与 `scripts/admin-editor-browser.mjs`。

P2-T006 已交付 Properties 属性侧边栏（Space 唯一不可变展示、同 Space Collection 0..N membership 与 Primary ★ 设换、五类 Audience、适用产品版本标签增删随 WorkingCopy 保存、Owner 展示）、多语言变体切换与 OpenAPI 0.11.0 契约缺口明示、合法引用编辑与检视。

## 细化与范围

P2-T007 应保持 Planned / outline / owner=null / review=not_started；读依赖证据并完成 Refinement Before Ready，补齐模块、真实接口、权限/失败/状态验收和命令。规格复核后改 execution，Planned → Ready → In Progress，登记 Owner 和实际 HEAD。

只实现自动保存、离线恢复与冲突处理：
- 严格遵循同文档、同一批准基准（`approvedRevision`）比较；批准基准不一致时禁止自动合并，必须显式提示。
- 409/412 冲突保留本地输入，暂停自动重试覆盖，提供与服务器版本比较界面；丢弃本地输入前必须有二次确认。
- 离线/断网期间在 localStorage/IndexedDB 妥善缓存草稿与代际，网络恢复或重新进入时提示恢复，不静默覆盖。
- 乱序响应保护：网络延迟导致旧保存响应返回时，不覆盖较新的本地输入。
- 保持不产生 Revision、不创建分支（No Branch / No Revision on save）。
- 不实现修订差异与完整审批流（P2-T008）、站点构建发布（Phase 3）、实时协同/AI（Phase 9）。

## 验证、自审和本地提交

根六项 `pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`；专项 `pnpm --dir apps/admin-web test`、`node scripts/admin-editor-core.mjs`、`node scripts/admin-web-screenshots.mjs`，加 P2-T007 固定基线审计。

完成先 Review 并做本地候选提交，再单独自审（明确“自审，非独立审查”）；通过后 Done，同步 Issue Execution Record、registry、STATUS。只准备下一任务提示词，不自动启动下一项。
