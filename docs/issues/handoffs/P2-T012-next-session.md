# 下一会话提示词 — P2-T012（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P2-T012 — 基础成员与有效权限 UI**。

沿用已授权 Phase 2 共用分支 `codex/phase-2-editor-admin`，不新建逐项分支；不推送、合并、部署或派发外部执行模型。完成后只准备下一可执行任务的新会话提示词，不自动执行其他 Backlog。

## Git 基线与准入

T011 已完成自审（Done / self_review_passed），所有变更均已包含在本地提交中。**以现场 HEAD 为新任务实际基线**：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-T011-audit.mjs
```

确认分支正确、工作树干净、固定实际 HEAD，且 P1-EXIT / P2-T002 / T004 均 Done（T005～T011 亦已 Done，可一并复核）且前序 P2-T011 审计 exit 0 后才开始修改。开工后不改写或重跑 T011 历史审计；新建固定实际 HEAD 的 T012 审计和台账。

## 必读与当前交付

- `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`registry.json`、`phase-2/README.md`、`phase-2/P2-T012.md`。
- `docs/issues/evidence/P2-T011.md`、`P2-T011-review.md`、`P2-T011-commands.json`。
- APPROVED `docs/design/decisions.md`、`REVIEW-INDEX.md`、`STATE-ACCEPTANCE-MATRIX.md`。
- 关联原型：项目成员与权限，选定 ID `0b523ac9fb0c4e389336e37402f5789f`（含明确修正）；空间权限，选定 ID `1f3ef54bcad747e49515014e99126178`（P2-T004 已交付 Space 权限页，先读其实现与证据，避免重复造轮子或语义漂移）。
- `api/openapi.yaml` 0.11.0、`api/PROTOCOL.md`、ADR-010（有效权限：四类默认角色、Project→Space 继承、Document 直接授权阻断继承、角色标签不是授权、最后合资格 Project 管理员保护）。权限正式操作仅两个：`GET /projects/{projectId}/permissions`（`getPermissions`，spaceId query 区分 Project/Space 范围）与 `PUT/PATCH /projects/{projectId}/permissions`（`updatePermissions`），P1-T010 已交付并有真实集成证据（`docs/issues/evidence/P1-T010-implementation.md`）。
- **Refinement 关键决策点（先核对再动手）**：正式契约目前没有成员名册（member roster/list）操作——原型“项目成员与权限”中的成员列表、邀请、组织身份集成等无契约支撑。不得用 mock 假装成员管理已完成；按 P2-T006 契约缺口先例处理（如实标注“后续开放”或受控暂停等待用户决策），把可交付的**有效权限展示 + 直接授权管理**（getPermissions/updatePermissions + 各页 `authorization` 上下文 + 403 拒绝路径）作为核心范围。
- 当前已有交付：T002 Shell/Hub、T004 Space 管理四页（含 Space 权限 tab 的 fixture 版）、T011 版本管理与项目设置（`services/projectAdminService.ts` 的 Fixture/HTTP 双实现与“连接 Core API”模式可复用）。

## 细化与范围

T012 目前保持 `Planned / outline / owner=null / review=not_started`。读取依赖证据并完成 Refinement Before Ready，补齐实际模块/接口、权限/失败/状态验收和命令；复核后才转为 `execution`，`Planned → Ready → In Progress`，登记 Owner 和实际 HEAD。

- **核心实现范围（以正式契约为准细化）**：
  1. Project 级成员与有效权限视图：按 `authorization`（四角色）与 `getPermissions` 展示当前主体的有效权限合成结果与来源（角色/继承/直接授权）；Document 直接授权与继承阻断（ADR-010）如实呈现。
  2. 直接授权管理：经 `updatePermissions`（含 If-Match/ETag 语义与 `permission_generation` 失效）添加/移除按文档/空间的直接授权；最后合资格 Project 管理员保护（409 `LAST_ADMINISTRATOR`）的拒绝路径可触达、可解释。
  3. 无权路径真实化：非管理员执行治理动作展示服务器 403（“无权操作不能仅靠前端隐藏”——按钮可点、由服务器拒绝并如实反馈）。
  4. 与既有页面交汇：Space 权限 tab（P2-T004 fixture 版）与真实 `getPermissions(spaceId)` 的对齐或明确差异说明；不得出现第五默认角色或 Collection ACL（冻结规则）。
- **业务不变量**：
  - 四类默认角色（administrator/editor/reviewer/viewer）；角色标签单独不构成授权；Organization 角色不自动进入 Project。
  - Collection 无 ACL；Team/OIDC 扩展留 Phase 7，不实现占位伪功能。
  - 权限变更经 `permission_generation` 传播后，既有页面的写路径拒绝同步生效（可复用 T008/T010 的 viewer 中途降级真实集成模式）。
  - 仅做本地提交，不推送、不合并、不部署、不跨 Issue 执行。

## 验证、自审与本地提交

- 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`。
- 专项测试：前端单测（权限合成展示、角色边界、403/409 路径、If-Match/generation 语义）、真实 Core 集成测试（在 `scripts/admin-editor-core.mjs` 追加权限 UI/接口段；复用既有 viewer 降级与 `retained-admin` 模式）、Headless Chrome 自动化截图（沿用 `scripts/admin-editor-browser.mjs`，把 always-capture 前缀切到本任务前确认 T011 的 9 张截图已在库）。
- 审计检查：新建 `docs/issues/evidence/P2-T012-audit.mjs`，保护所有历史文件、迁移与截图。
- 完成后先进行自审（单独自审，非独立审查），再转为 Done，并准备 P2-T013 交接。
