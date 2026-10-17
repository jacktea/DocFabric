# 下一会话提示词 — P0-T005（只准备，未授权执行）

将下文交给新会话才构成该项授权；本会话未启动 P0-T005，不自动遍历 backlog。

---

在 `/Users/xiaogang/github/jacktea/DocFabric` 仓库执行本地 Issue **P0-T005（KDoc Fixture 与 Validator）**，仅完成这一项。先按实际注册表复核资格，不把候选建议当作已认领。

## 开工必读与 Git 交接

先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/phase-0/P0-T005.md`、`docs/plans/PHASE-0.md`。再读 ADR 索引与八份正文（尤其 001/003/004/008）、前置 `docs/issues/phase-0/P0-T004.md`、`docs/issues/evidence/P0-T004.md`、其 commands.json / audit.mjs、`docs/development/toolchain.md`、`packages/kdoc-schema/README.md`、`schema.json`、`examples/*.json`、`scripts/kdoc-contract.mjs`、`scripts/kdoc-contract.test.mjs`、`scripts/toolchain.mjs`、`scripts/toolchain.test.mjs`。读最终设计决定、选定原型及纠正、状态矩阵、`docs/design/screens/document-editor-v2.md`；必要时回查 P0-T001/002/003 及证据。正式 Contract 以实际文件为准，不把计划路径说成现成交付。

沿用已授权分支 `codex/p0-t001-workspace`。P0-T003 初次交付 `a5f21ba7e8a8f3d03c26ed9f7fc4780ee0f4d7d2`（父 `74f7aeced2d85cfab6eaa5e71b1d54434b2ff355`），复核修正 `da62d8fe2d39cfdee70df3d94370d6ce5c9fc14b`（标题 `docs: fix P0-T003 post-commit audit and registry scope`）。P0-T004 从后者干净基线开工，初次交付 `952c8b8d88ac522208f1f6657d50eca8fce707ea`（标题 `feat: define KDoc V1 JSON Schema`），并经独立复核修正文档尾差。最新复核提交 SHA 可在本地定位，避免把提交自身 SHA 写进同一提交：

```sh
git log -1 --format='%H %s' -- docs/issues/handoffs/P0-T005-next-session.md
git status --short --branch
git rev-parse HEAD
```

P0-T004 提交后预期干净。新会话必须重核实际分支/HEAD/工作区，保留后来修改，不 reset、覆盖或清理其他任务工作。登记实际 cwd 与新基线，不机械沿用旧 SHA；优先沿用适合的授权分支，新建时默认 `codex/`。最终另报精确 SHA、分支、工作区状态。

## 依赖、门禁与既有交付

P0-T001/002 Review 后同一模型单独自审 Done（无独立审查）；P0-T003/004 自审后均经 Gemini 4 Argon (High) 独立复核确认 Done。核验 P0-T004 实物/证据/状态后，P0-T005 的唯一依赖满足；干净交付可运行 `node docs/issues/evidence/P0-T004-audit.mjs`（固定前置基线，支持提交后复跑）。P0-T003 审计已在 P0-T004 开工前干净基线上通过，旧审计“其他 Issue 不变”作用域不适用于新任务修改，不能冒报为当前业务回归。

当时依赖候选 P0-T005 / P0-T007 / P0-T009 / P0-T016，按 PHASE-0 推荐顺序优先 P0-T005，均仍 Planned。本提示词只授权 P0-T005；核验规格/依赖/适用门禁后才 Planned → Ready → In Progress，登记 Owner、模型、cwd 和 Git 基线。设计已冻结，不再等待原型批准；P0-EXIT 未放行。

P0-T004 已交付正式 KDoc V1 Schema（2020-12）、结构说明、两份最小正反例与根 Ajv strict 检查；完整 TS/Go validator、四类基线 fixture 和迁移尚未实现。父计划完整清单不得删减：

```text
document heading paragraph blockquote codeBlock divider
bulletList orderedList listItem taskList taskItem
image attachment table tableRow tableCell tableHeader
callout steps step tabs tab details
snippetRef documentRef apiRef embed text hardBreak mention
Marks: bold italic underline strike code highlight link
```

根 schema=kdoc/version=1/type=document；块 ID 稳定，封闭对象/父子结构以正式 Schema 为准。ID 为 1..128 个受限 ASCII 字符；Snippet 使用 snippetId + 精确正整数 revision，拒绝 latest/客户端 approved。documentRef / apiRef 使用 ID；API 为 Project 独立来源，不套用 Document/FAQ 编校状态机。image/attachment 用 assetId，不存 URL/assetVersionId；image.altText 省略为默认值、空串为显式空覆写、非空为上下文覆写，null 非法。Publication 解析绑定具体 Asset 版本并快照有效文本，字段仍待 P0-T007，不私设替代合同。Embed 白名单 YouTube/Vimeo provider/resourceId，不存 URL/HTML/iframe；HTML 字面量可作为文本，后续 Renderer 仍需安全转义。

Schema 不证明递归 ID 唯一、跨保存稳定、实体存在/归属/已批准/权限、循环引用或发布有效。根最小脚本在结构成功后补检重复 ID；compileKDoc 仅结构验证。两端 validator 应明确且一致地实现结构与语义补检层次（含树内重复块 ID 报错路径/去重一致性、针对 `block`/`inline`/`mark` 等 `oneOf` 节点内部错误定位时的分支 `const` 降噪、以及 `link.attrs.href` 正则跨 ECMA-262 与 Go RE2 的行为一致），不能一端偷偷增加规则或声称业务有效。表格消费者语义、资源上限等按正式说明区分。遇冻结/契约真实冲突，记录文件/冲突/影响，暂停受影响实现并报告，可继续未受影响授权工作，不发明新产品规则。

## 工具链与真实检查

唯一版本来源：`.go-version` Go 1.25.5、`.node-version` Node 24.12.0、根 packageManager pnpm 10.27.0、精确 devDependencies TypeScript 5.9.3 / Ajv 8.17.1，传递依赖由 lockfile 固定，frozen install 已验。go.work 引 backend/go.mod，module `github.com/jacktea/DocFabric/backend`，go 1.25.0 是最低语言要求；当前无 Go 源码/服务。根私有 package.json 为唯一 pnpm 入口，workspace 发现 apps/_ / packages/_；KDoc 为纯 JSON，无占位子包。

P0-T004 frozen install / toolchain:check / lint / test / validate-contracts 均根 exit 0；test 16/16（8 KDoc 测试组+8工具链回归）。build 仍真实 NOT_APPLICABLE、根 exit 2，未验证业务构建。首轮 checkJs 类型与 lockfile 格式失败已修正复验，不隐去失败。

validate-contracts 已实际编译 Schema并接受合法/拒绝非法样例，不能恢复 no-op 或 NOT_APPLICABLE。当前仅注册 schema.json、examples/valid.json、examples/invalid.json；缺输入/脚本失败，新合同/fixture 未接覆盖即失败。P0-T005 必须扩展覆盖，不能绕过保护。源码无 manifest/子包缺动作脚本须失败；引入 TS/Go 源码后同步真实发现/调度、精确依赖/锁文件和检查，出现可构建内容要真实 build。不得用空测试、假 Schema、占位包、吞错、永久 exit 0 改绿；仍不适用部分如实记录。

## 范围与非目标

仅 P0-T005：共享 minimal-document.json / help-guide.json / rich-document.json / invalid-document.json 与必要参数化正反例；TS/Go 对同一 fixture 验证结论一致、有失败断言和定位错误；覆盖块 ID、Snippet 精确修订、AltText、非法 HTML/结构/属性、全部适用父计划验收。模块路径是边界，不是唯一可改白名单；必要包元数据/根命令/精确依赖可改并解释原因，不夹带无关重构。

不实现 P0-T006 迁移框架、Tiptap UI/Adapter、业务授权/审批、生产迁移、Publication Schema、OpenAPI、运行骨架、发布、CI、AI/实时协同。保持四类角色、归档、Locale、默认产品版本、搜索隔离、Analytics 口径与保留期及全部冻结语义：Organization/Project 与 Space/Site 分离，Document 单 Space/同 identity membership/Primary 至多一且可空，Collection 非 ACL/站点导航；WorkingCopy 保存不生成 Revision，精确提审批准不发布；Snippet 显式升级只改消费者草稿并重新提审，Asset 替换不追写旧 Publication；Audience 仅分类，公开非 Public 需管理员风险确认；构建/激活/回滚属管理员或站点负责人，自动激活须事前选择且无警告，回滚复用历史成功制品；归档冻结新建编辑新构建、保留线上、停用须显式；管理/读者搜索物理隔离且不得泄露标题/计数。不得 push、发布、部署或调用外部执行模型。

## 验收、Review 与本地提交

执行 Issue/PHASE-0 全部验收与适用 lint/test/build/validate-contracts，记录 Go/TS 各自正反例及不一致处理；实际 cwd、完整命令、根退出码、结论、失败/未验证项和证据路径必须可定位。工具缺失如实未验证，目录/原型/工具链 fixture 调度不是业务证据，不放行 P0-EXIT。

实现和验证后先 Review，再单独复核完整差异、范围、验收、前置证据/注册表一致性；同一模型明确“自审，非独立审查”，通过后才 Done。真实缺项就如实记录，不强行 Done；同步目标 Execution Record、registry、STATUS 与相关合同/ADR，Gate 只按其实际证据判定。最后创建本地 Git 提交，报告精确 SHA、分支、状态、验证和限制；不启动后续 Ticket。

**每次完成后必须准备可供新会话直接使用的下一任务提示词**：按届时 registry/真实依赖选候选，不机械假定 P0-T006；包含仓库、Issue、必读、最新分支/提交/工作区基线、依赖证据、范围/非目标、验收、自审、本地提交及继续交接，并传递本文全部 Git/门禁/真实验证/工具链/授权约束。写仓库文件并在最终回复链接。自身 SHA 可用可复现 Git 定位命令与最终回复精确值交接，只准备不执行下一项。
