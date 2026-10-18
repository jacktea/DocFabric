# 下一会话提示词 — P0-T007（只准备，未认领、未执行）

本文用于下一次明确授权的本地任务；当前会话仅执行 P0-T006，不因准备提示词认领后续项。新会话先按实际 registry / 依赖 / PHASE-0 推荐顺序复核候选，不机械假定标题。

---

在 `/Users/xiaogang/github/jacktea/DocFabric` 仓库执行本地 Issue **P0-T007（定义 Publication Schema V1）**，仅完成这一项。先按实际注册表复核资格，不把候选建议当作已认领。T006 完成后的依赖候选为 P0-T007 / P0-T009 / P0-T016；P0-T008 仍依赖 T007。按 PHASE-0 推荐顺序，Publication 线 T007 → T008 优先于 KDoc 线的后续扩展。若实际状态已变化，按真实依赖与推荐顺序重选，遵循当次明确授权，不自动遍历 Backlog。

## 开工必读与 Git 交接

先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/phase-0/P0-T007.md`、`docs/plans/PHASE-0.md`。读 ADR 索引与八份正文（尤其 001/003/004/007/008）、最终设计决定的 2026-10-17 冻结章节、选定原型及附带纠正、状态矩阵；涉及具体页面时读取关联页面。冻结后不重新等待原型批准。

前置必读：`docs/issues/phase-0/P0-T004.md` 及其 `docs/issues/evidence/P0-T004.md` / commands.json / audit.mjs；P0-T005 的 Issue / evidence / commands / audit，以及 `P0-T005-review-fixes.md` / `P0-T005-review-fixes-commands.json`；P0-T006 的 Issue、`docs/issues/evidence/P0-T006.md` / `P0-T006-commands.json` / `P0-T006-audit.mjs`。读 `docs/development/toolchain.md`、KDoc README / MIGRATION.md / schema.json / examples / fixtures（含 cases.json 与三份诊断回归）/ migration/cases.json、现有 contract / validator / migration / toolchain 脚本与测试、Go validator / migration / 两个 matrix CLI。`packages/publication-schema/README.md` 必读；其余路径以实际前置交付为准，不把计划 Schema / OpenAPI / Migration 路径或预期命令当作现成交付或已验证证据。必要时回查 P0-T001～T005 原始记录。

沿用已授权分支 `codex/p0-t001-workspace`。历史交付：T004 为 `952c8b8d88ac522208f1f6657d50eca8fce707ea`；T005 初次从干净 `287b8f1571b005aec8d229eb095e5d4d5e5b555e` 开工，自审提交 `f7fb9b980c80c833a11cfcdfb99ec4fe5caa506d`；两项 P2 修正提交为 `6e5c2a6bd448ebd8d05a83373ec8faa545090b5c`，T006 从该干净基线开工。不能只复用 T005 首次自审结论。

最新 T006 本地提交用可复现命令定位，避免把提交自身 SHA 写进同一提交：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T007-next-session.md
git status --short --branch
git rev-parse HEAD
```

精确交付 SHA 同时见上轮最终回复。T006 提交后预期干净；新会话必须重核实际分支 / HEAD / 工作区，保留后来修改，不 reset、覆盖或清理其他任务工作。登记实际 cwd 和新基线，不机械沿用旧 SHA。优先复用适合的授权分支，新建时默认 `codex/`。最终另报精确 SHA、分支、工作区状态。

## 依赖与门禁

P0-T007 的唯一 registry 依赖为 P0-T004（Done）。必须读其交付物与验收证据后核实规格，再 Planned → Ready → In Progress，登记 Owner、模型、cwd、Git 基线。T006 不是其额外依赖，但其最新实物/工具链与兼容约束必须保留。

P0-T001/002 是 Review 后同一模型单独自审 Done，无独立审查；T003/004 自审后经 Gemini 4 Argon (High) 独立复核确认 Done；T005 初次自审后 Done，随后 Codex 评审发现 JSON Pointer 转义和跨端排序两项 P2，修正后先 Review，再由同一修正模型自审通过 Done（**自审，非独立审查**）。T006 同样先 Review，再由实施模型单独自审（自审，非独立审查），核对实际证据和最终 registry，不把交接叙述替代验证。

开工前干净交付可运行 `node docs/issues/evidence/P0-T006-audit.mjs`；其固定 T006 前置基线，支持提交后复跑，检查 T006 范围、旧 Schema/fixture/validator/修正证据不变、其他 93 Issue / 9 Gate / Epic 不变及链接。旧 T003/T004/T005 审计的“其他 Issue 不变”仅适用于各自当时交付；T006 后不要冒报旧审计为当前回归，也不要改旧审计来让后续任务变绿。T007 应使用本次实际前置基线建立自己可复现的审计。目录/任务调度/fixture 存在不证明业务集成或 Gate 通过；P0-EXIT 未放行。

## 已交付且不得回退的 KDoc / 工具链基线

- 正式 KDoc V1 2020-12 Schema：根 `schema=kdoc/version=1/type=document`，30 节点 / 7 Marks、封闭对象。KDoc 是长期领域格式；编辑器 JSON 只能通过后续 Adapter 转换。禁止任意 HTML，Embed 白名单。`link.attrs.href` 保持 ECMA-262 / RE2 行为对齐。
- 原共享 validator fixture 49 条（`packages/kdoc-schema/fixtures/`）与 TS/Go 两层验证：结构层，再在结构通过时检查单文档重复块 ID。实体存在、同作用域、批准/权限与跨保存 ID 稳定不由 Schema 证明。
- JSON Pointer 的 `~` / `/` 转义为 `~0` / `~1`。诊断排序：数字 token 优先，按无精度损失整数值排序，同值按原 token UTF-8 字节；其他 token 按 UTF-8 字节，短前缀优先。保留 `invalid-extra-property-pointer.json`、`invalid-extra-property-unicode-order.json`、`invalid-extra-property-numeric-order.json`，覆盖嵌套、Unicode、前导零、大整数和数字/非数字混排。
- T006：`scripts/kdoc-migration.mjs` 的 CURRENT_VERSION / createKDocMigrator 与 `backend/internal/kdoc/migration.go` 的 CurrentVersion / NewMigrator / Migrate，current version=1。只接受 decoded JSON；格式/版本分流在先，合法 V1 无损独立复制，当前非法结构沿用精确 validator issues；不支持版本不解释正文，失败 document=null、输入不变。没有实际 V2 / 历史转换 / 生产迁移或 Tiptap Adapter。两端 23 条共享迁移 fixture 完整输出一致，另外对原 49 条分别验证保护、诊断、幂等与隔离。
- T006 实际根 toolchain:check / lint / test（Node 29/29 + Go）/ build / validate-contracts exit 0；后续以实际运行和证据为准。`pnpm build` 真实 `go build ./...`，不得恢复 NOT_APPLICABLE。MJS 使用现有 TS checkJs/noEmit；KDoc 目录为纯 JSON/说明，没有占位 package。
- validate-contracts 接管原 `fixtures/**`、三个检查脚本（contract / validator / migration）、`migration/cases.json` 与必需 Go 迁移源码/CLI；缺输入、未接管合同、未登记 validator fixture、空/重复迁移 fixture 或错误期望均失败。新 Publication 合同必须**扩展真实覆盖**，不能绕过 unowned 检查。
- 引入 TS/Go 源码时同步真实发现/调度与检查；出现可构建内容必须真实 build。新依赖精确固定并保持 lockfile。不得用空测试、假 Schema、占位包、吞错、永久 exit 0 改绿；仍不适用部分记录真实退出码，不把 exit 2 当通过。

## 范围与非目标（P0-T007）

只完成 PHASE-0 / P0-T007 的完整 Manifest 合同：schema/version、site、theme、locales、product version context、navigation、documents、FAQ/API 占位、assets，交付 Schema、必要类型/说明、固定依赖示例；正式路径由实际实现确定。模块路径是边界，不是唯一编辑白名单；必要关联工具链/依赖/文档修改说明理由，不夹带重构。

完整验收必须承接：

- 固定精确 Document Revision、Snippet 修订、Asset 版本；API 使用独立 Definition Revision，不浮动 latest；不混可变 WorkingCopy。
- 目标 Locale、实际 Locale、显式回退标记；默认缺失目标语言已批准变体告警并隐藏，回退不得伪装已翻译。
- FAQ/API 为 Project 级独立来源；Space 只解析其 Document，不把 FAQ/API 放进 Space 文档池。
- Manifest 是固定快照；构建候选、当前激活指针、历史制品分离，边界写 ADR；构建成功不代表激活。
- Audience 分类与真实访问策略分开；公开包含非 Public 分类的管理员风险确认归 Phase 3。Renderer 不直接依赖业务数据库结构。

不做真实构建/激活/回滚、FAQ/API 完整业务、直接业务数据库访问、数据库 Migration 或服务器功能；不以合同正反例宣告业务引用存在/授权/批准或发布原子性完成。T008 后续完整 Publication fixture、其他 Ticket 与 P0-EXIT 不自动执行。两端共用行为需延续共享用例、双端一致断言与精确诊断约定，不能一端私自加规则。

保持全部冻结语义：Organization/Project、Space/Site 分离且 Project 内无组织切换器；Document 单 Space，Collection 同 Space/同 identity、Primary 最多一个可空，非 ACL/发布导航；WorkingCopy 保存不产生 Revision，精确修订审核、批准不发布，API 不套文档状态机；Snippet 精确已批准修订，显式升级只改消费者草稿并重新提审；Asset 替换新版本，旧 Publication 固定旧版本，引用 AltText 可覆写；四类角色，构建/激活/回滚归项目管理员或站点负责人；Audience 仅分类、公开非 Public 要管理员风险确认；Locale 默认告警隐藏、显式回退；构建/激活分离，事前主动勾选且无告警才自动激活，回滚复用历史成功制品；Project/Space 归档冻结新建/编辑/新构建，归档 Space 默认后续排除提示、既有线上保留、停站显式；默认产品版本仅初始化未来新建；管理按 Space 权限搜索所有编校状态、读者仅当前 Site Active Publication，两套索引和查询物理隔离、无标题/计数泄露；Analytics 依最终十项口径与明细 90 天/日聚合长期保留；Phase 9 前不实现 AI/实时协同。

发现与冻结规则或正式契约冲突，记录文件/冲突点/影响，暂停受影响实现并报告，可继续不受影响的已授权工作，不自创业务规则。不 push、发布、部署、调用外部执行模型或远程创建 Issue；授权限本地明确单项任务。

## 验收、自审、本地提交与继续交接

执行 Issue / PHASE-0 全部验收及适用 `pnpm toolchain:check`、lint、test、真实 build、validate-contracts。Publication 必须接入真实 Schema 校验和正反例/引用结构检查，含失败与适用权限边界；目录、分派或 mock 不当业务集成。UI 若有授权修改，核对冻结原型并实测适用加载/空/错/鉴权、冲突、焦点、响应式；纯合同无 UI 时明确不适用。

记录实际 cwd、完整命令、根退出码、结果、失败/未验证项和证据路径；工具缺失如实未验证。先实现/验证并进入 Review，再单独复核完整差异（含新文件）、范围、验收、前置证据、registry/STATUS/ADR 一致性。同一模型明确“**自审，非独立审查**”，通过后才 Done；真实缺项不强行 Done。同步 Issue Execution Record、registry、STATUS 与相关 ADR/Contract/fixture；Gate 由自己的联合证据判定，不自动放行。

最后创建本地 Git 提交，报告精确 SHA、分支、工作区状态、验证/限制，不启动后续 Ticket。每次完成必须准备下一任务新会话提示词并写仓库文件：按届时真实 registry/依赖和 PHASE-0 推荐顺序复核（T007 后通常优先 T008，但不机械假定），含仓库、Issue、必读、最新可定位基线、依赖证据、范围/非目标、真实验证/工具链/门禁/授权约束、自审、本地提交与继续交接。提交自身 SHA 用可复现 Git 定位命令和最终回复精确值交接；仅准备，不执行。
