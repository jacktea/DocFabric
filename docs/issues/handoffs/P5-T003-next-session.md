# 下一会话提示词 — P5-T003（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P5-T003 — FAQ 管理与结构化编辑**。本提示词在用户授权后执行；一次只完成 `P5-T003` 一项任务，不自动遍历 Phase 5 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、正式契约与 30 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（Phase 5）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p5-exit`。
2. 读取 `docs/issues/phase-5/README.md`、`docs/issues/phase-5/P5-T003.md`（当前 **Planned / outline / owner null**，须先按 Refinement 补齐 execution，经复核后才可从 Planned 转 Ready）、`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md`（`faq-management` / `faq-editor` 行）。
3. 读取 P5-T002 交付与边界：[证据](../evidence/P5-T002.md)、[自审](../evidence/P5-T002-review.md)、[台账](../evidence/P5-T002-commands.json)、[ADR-033](../../adr/ADR-033-faq-categories-related-documents.md)、`docs/issues/phase-5/P5-T002.md` Execution Record。确认分类 0..N/未分类/归档终态、关联文档掩码与事件边界已交付。
4. 读取 P5-T001 交付与边界：[证据](../evidence/P5-T001.md)、[ADR-032](../../adr/ADR-032-project-faq-editorial.md)、`docs/issues/phase-5/P5-T001.md` Execution Record。确认 FAQ identity/Locale、WorkingCopy、Revision、归档与批准不发布/不索引。
5. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型 FAQ 管理 `ada5d4798422499096023a1174c57049` 与 FAQ 编辑器 `40155919caa34f0285b7c49a3212501d`（视觉以原型索引与最终决定共同判定；原型里的 Stitch Shell、内部 ID、`已索引`/`站点使用=已发布` 等文案按冻结修正处理）。
6. 读取正式契约与架构：`api/openapi.yaml`（**0.32.0 / 109 操作 / 70 路径**）、`api/PROTOCOL.md`（FAQ editorial 与 categories 节）、`api/fixtures/cases.json`（**333**）与 `protocol.json`（**833**）、`api/events/change.schema.json`（**38 来源 / 49 写操作**）、ADR-004/010/015/016/029/030/032/033、`backend/migrations/manifest.json`（**30 迁移 / 84 表 / 38 触发器**）。重点阅读 `apps/admin-web/src/components/editor/DocumentEditor.tsx`、`apps/admin-web/src/editor/*`、`kdocRefNodeViews.ts`、`apps/admin-web/src/services/*` 与 FAQ 相关现有服务/类型（P5-T001 已交付 API，但尚无 FAQ UI）。
7. 现场检查 Git 状态并固定开工 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
```

## 分支

继续使用 Phase 5 共享分支 `codex/phase-5-faq`（P5-T002 交付 `4d7080e` 为本地提交，未 push）。不从 main 或 Phase 4 分支重新开线；不在 `codex/phase-4-search` 上提交。

## 任务边界

- 本项只交付 **admin-web FAQ 管理与结构化编辑器 UI**，消费 P5-T001/P5-T002 已交付 API；不新增发布/读者页面、不写 Publication、不进入读者索引、不实现 FAQ 搜索（P5-T004/P5-T005）。
- 分类是 Project 组织元数据：UI 不做 Primary、不做分类 ACL、不把分类做成 Space/Collection 树或站点导航；分类归档会解除全部分类关联（ADR-033），必须用明确确认文案提示，不静默误导。
- 关联文档只选择同 Project 且当前主体可读的 Document；UI 显示 `available/archived/unavailable/missing` 状态；后两者不显示标题/摘要，不得用缓存标题补全；保存期 422 `/answer` 必须把错误呈现到答案/关联文档区域。
- 不伪造“已发布/已索引/站点使用”状态：P5-T004 前站点使用必须显式“未接入/未发布”，不得读取不存在的 Publication。

## 实现要点（进入 execution 细化时以正式契约为准）

- 复用 canonical `ProjectAppShell`、现有导航与 `DocumentEditor` 的成熟交互（Tiptap、气泡、斜杠菜单、保存/冲突、修订历史、属性面板），但 FAQ 编辑器必须更轻：问题为纯文本框；答案只用受限块集合（段落、项目符号/编号列表、引用/callout、相关文档、图片、代码、提示块），默认不暴露 H1/复杂表格/Tabs/API Reference/Steps。
- FAQ 管理列表：状态摘要/筛选（状态、分类（含“未分类”）、Audience、适用版本、语言、负责人、更多筛选）、高密度表格、分页 50、空/加载/错误/无权限状态；分类列为普通 chips（无星标/Primary）；语言列显示同 identity 的 Locale；站点使用显式未接入。
- FAQ 编辑器：Editor + FAQ Properties 两栏；问题独立轻字段；答案 KDoc block-first；右侧编校（状态/基于修订/查看历史）、组织（分类 0..N 添加/移除）、适用范围（Audience/产品版本）、负责人、站点使用；Locale 是同一 identity 的 Variant，`当前编辑` 不写成 `当前激活`；语言缺失状态明确。
- 保存/冲突：沿用 `saveFaqWorkingCopy` 的 If-Match + `expectedApprovedRevision`；冲突面板保留本地输入、展示服务端最新与已批准基准、明确“保留/复制本地/重新载入”后果；离线/失败可重试；离开未保存提示。
- 编校：创建 Revision（冻结精确草稿）、提审、批准/退回（理由）、归档；审核中保存不移动审核目标；批准不显示“已发布”；修订历史只读差异；强 ETag 冲突按既有口径。
- 分类管理：创建/重命名/排序提示/归档；归档需确认并说明“会解除该分类的全部 FAQ 关联”；已归档分类只读；不做层级/权限/站点导航。
- 关联文档：从同 Project 文档中选择；插入 `documentRef`；卡片展示标题+简短摘要；`unavailable`/`missing` 显示无标题的明确状态；编辑器/预览/修订历史一致使用共享 `kdoc-renderer` 语义。
- 状态覆盖：加载/空/筛选无结果/错误重试/401/403/404 掩码、保存中/已保存/离线未保存/失败重试、并发冲突、审核中、已批准、已归档、语言缺失、响应式 1280/1024/768、键盘焦点/Esc/对话框焦点锁定。
- UI 验收不能只用截图：权限/发布原子性由既有后端证据；本项需实际浏览器走查（fixture 离线与真实 Core 可行时分离，真实 Core 不可用要如实登记）。

## 验证要求

- `pnpm toolchain:check` / `lint` / `test` / `build` / `validate-contracts` / `codegen:check`；Go PATH 用显式 `PATH=$HOME/.go/go1.25.5/bin:$PATH`。
- admin-web 单测/构建；如新增截图走查，登记脚本、截图与 report；不得用静态页面替代业务完成。
- 若 UI 需要 additive 契约（例如新增只读摘要/列表字段），按既有 additive 规则、fixture 追加、codegen 与计数更新；不得改写历史条目/迁移。
- 异步命令持久独立日志（`docs/issues/evidence/logs/P5-T003/`），台账加锁；失败日志保留、如实登记 exit code。
- 完成后更新 Issue Execution Record、`registry.json` 与 `STATUS.md`；实现后先 Review，自审通过才 Done（无第二执行者时注明“自审”）；准备 P5-T004 交接提示词，不自动开始。

## 已知基线风险

- `admin-web-screenshots.mjs` 与浏览器走查依赖 8080 空闲；沿用既有授权 recipe 停/复启本机后端，前后 `/healthz`=200 与未认证 401 一致。
- `DocumentEditor.tsx` 很大且历史断言密集；FAQ 编辑器优先抽取共享逻辑/组件，避免复制整份编辑器与重复样式；改动共享编辑器时逐项跑既有 admin 单测与截图。
- 共享 `kdoc-renderer` 的样式合同（P2-T034 的 54 选择器 0 差异）不得回退；FAQ 答案预览/历史应复用同一渲染层。
- 原型中的 `已索引`、`站点使用=已发布`、内部 ID/`KDoc v2`、App Shell 复制版均为冻结修正对象，不照抄。
- 分类列表 API 按 `categoryId` 升序、`sortOrder` 为展示提示；UI 排序必须客户端按 `sortOrder` 呈现，不要假设服务端已按 sortOrder 排序。
