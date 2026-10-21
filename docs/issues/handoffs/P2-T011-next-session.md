# 下一会话提示词 — P2-T011（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T011 — 产品版本与项目设置**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

T010 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中。**以现场 HEAD 为新任务实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T010-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT / P2-T002 / T005 / T006 / T007 / T008 / T009 / T010 均已 Done，前序 P2-T010 审计 exit 0 后才开始修改。开工后不改写或重跑 T010 历史审计；新建固定实际 HEAD 的 T011 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T011.md`。
- `docs/issues/evidence/P2-T010.md`、`P2-T010-review.md`、`P2-T010-commands.json`。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 关联原型：产品版本，选定 ID `f02bdc8ccb33426b8de9c424de5f7339`；项目设置，选定 ID `8c2535dcecfb4c51a60002373fcbfb38`（视觉与本地纠正以原型索引和最终决定共同判定）。
- `api/openapi.yaml` 0.11.0、`api/PROTOCOL.md`、ADR-013（产品版本=key+显示名+单向状态）、ADR-010/011（归档冻结），Project 版本四个操作（listProjectVersions/createProjectVersion/getProjectVersion/updateProjectVersion）P1-T009 已交付并有真实集成证据。
- 当前已有交付：T005-T008 编辑器与修订审校、T009 素材库、T010 Snippet 管理/编辑/引用升级；默认产品版本只影响后续新建文档/FAQ/站点初始值，不改既有适用版本/来源规则。

## 细化与范围

T011 目前保持 `Planned / outline / owner=null / review=not_started`。读取依赖证据并完成 Refinement Before Ready，补齐实际模块/接口、权限/失败/状态验收和命令；复核后才转为 `execution`，`Planned → Ready → In Progress`，登记 Owner 和实际 HEAD。

- **核心实现范围**：
  1. 版本管理视图：Project 范围版本列表、新建（key 唯一、同 Project 重名 409 `VERSION_KEY_EXISTS`）、显示名更新、状态单向流转（active→maintenance→archived，直接归档允许、逆向 422、archived 冻结终态）。
  2. 默认产品版本切换：默认只影响后续新建；归档当前默认须先清除/切换默认；切换不改写既有 applicability、不轮换版本令牌。
  3. 项目设置页：基础设置 Dirty/取消/保存、Project 归档确认（归档冻结新建/编辑/新发布构建，不停用既有线上站点）。
  4. 与既有编辑器的交汇：文档 Properties 适用版本标签来源（P2-T006 已接 `availableVersions`），设置页改动不得追写既有文档元数据。
- **业务不变量**：
  - 版本 key 跨状态不可复用（同 Project 409）；逆向状态流转 422；archived 默认版本不可作为默认值。
  - Project 归档后 Project/Space/Snippet/Asset 等全部写路径冻结（P1-T002/P1-T008 已有真实集成证据可复核），既有 Revision/Publication 不被追写。
  - 仅做本地提交，不推送、不合并、不部署、不跨 Issue 执行。

## 验证、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 专项测试：前端单测（版本状态机、默认切换、Dirty/取消一致性、归档确认）、真实 Core 集成测试（可在 `scripts/admin-editor-core.mjs` 追加版本操作段；注意 Identity ETag/If-Match 与 Idempotency-Key 语义）、Headless Chrome 自动化截图（沿用 `scripts/admin-editor-browser.mjs`，把 always-capture 前缀切到本任务）。
- 审计检查：新建 `docs/issues/evidence/P2-T011-audit.mjs`，保护所有历史文件、迁移与截图；把 `scripts/admin-editor-browser.mjs` 中的 always-capture 前缀从 `P2-T010-` 切到 `P2-T011-` 前先确认 T010 截图已在库。
- 完成后先进行自审（单独自审，非独立审查），再转为 Done，并准备 P2-T012 交接。
