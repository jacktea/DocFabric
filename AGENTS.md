# DocFabric — Agent Execution Rules

适用于在本仓库工作的任何执行模型或工具，包括 Codex、Gemini 等。规则以仓库文件为依据，不要求专用插件、隐藏会话或特定模型能力。

## 开始一个任务

按 [文档地图](docs/README.md) 的分层阅读协议加载资料，不要全量通读文档树：

1. **必读**：本文件 → [文档地图](docs/README.md)（各文件职责与生命周期）→ [任务注册表](docs/issues/registry.json) 中目标 Issue 条目 → 目标 Issue 文件与所属 [Phase Plan](docs/issues/README.md)（阶段目录）。
2. **按需**：阶段/门禁背景读 [总体计划](PLAN.md) 与 [GATES](docs/issues/GATES.md)；当前整体状态读 [STATUS](STATUS.md)（快照）；涉及 ADR / Contract 时只读相关条目。
3. **涉及产品行为或 UI 时**：读取 [最终设计决定](docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、[选定原型及纠正](docs/design/REVIEW-INDEX.md)、[状态矩阵](docs/design/STATE-ACCEPTANCE-MATRIX.md)及 Issue 关联页面。`docs/history/`、`docs/design/review-archive/` 与已完成任务的 handoffs/evidence 为归档，默认不读，按链接进入才读。
4. 检查当前 Git 状态和依赖证据。保留已有修改，不 reset、覆盖或清理其他任务的工作。已有授权的分支/工作区继续使用；需要新建分支时默认使用 `codex/` 前缀。
5. 确认目标处于 Ready、依赖与所属阶段前置门禁均已完成；认领时登记 Owner、开始状态和基线。不要把 Planned / Deferred 当成已授权执行任务。

## 任务边界

- 一次完成明确指定的 Issue，不自动遍历整个 Backlog。完成后报告结果和下一条可执行任务，由后续调度继续。
- 只依赖正式 Contract；fixture/mock 可用于独立开发，但不能把 mock 通过当成业务集成完成。
- 正式 Schema、OpenAPI、Migration 尚未生成时，不把计划中的文件或命令说成已存在。缺失前置交付不能用临时私有格式绕过。
- 目标 Issue 指定的文件是模块边界，不是唯一可编辑文件白名单。必要关联修改可以做，说明原因；不得借机重构无关模块。
- 发现与冻结规则或已发布契约冲突时，记录具体文件、冲突点和影响，暂停受影响的实现并报告；可继续不受影响的已授权工作，不自行发明产品规则。
- 当前授权为本地计划/Issue 准备。未来实现以相应任务授权为准。不得仅凭本文件推断已经获准发布、推送、部署或调用其他外部执行模型。

## 必须保持的产品语义

- Organization / Project、Space / Site 分离；Project 内无组织切换器。
- Document 只属于一个 Space；Space 内为单父级统一树（`space_nodes`：`folder` + `document`），每篇 Document 在树中有且仅有一个父级位置，`folder` 仅可位于空间根或其他 `folder` 下；树不产生 ACL 继承，也不构成发布导航。多对多 Collection 已退役（[ADR-056](docs/adr/ADR-056-space-unified-tree-and-authoring.md)）。
- Document / FAQ 编校与 Site Publication 分离。WorkingCopy 保存不生成 Revision；审核固定精确 Revision，批准不发布；API 不套用文档提审状态机。
- KDoc 为长期领域格式，Tiptap JSON 只通过 Adapter 转换；块 ID 稳定，禁止任意 HTML。
- Snippet 固定精确已批准修订；显式升级只改消费者草稿并重新提审。Asset 替换产生新版本，旧 Publication 固定旧版本；引用 AltText 可覆写素材默认值。
- 四类默认角色；构建/激活/回滚归项目管理员或站点负责人。Audience 只是分类，公开站点非 Public 来源需管理员风险确认。
- Locale 默认缺失告警并隐藏，可选显式回退。构建与激活分离；可选自动激活仅在事前勾选且无告警时发生；回滚复用历史成功制品。
- Project / Space 归档冻结新建、编辑、新发布构建；归档 Space 默认从后续解析排除并提示，既有线上站点保留，停用需显式执行。
- ProjectVersion 与默认产品版本规则已彻底退役（[ADR-057](docs/adr/ADR-057-retire-product-versions-and-publication-v3.md)）；新构建产出不含产品版本字段的 Publication V3 / FAQ Payload V3，历史 V1/V2 仅只读兼容，站点来源不再按产品版本过滤。
- 管理搜索按 Space 权限检索全部编校状态；读者仅检索当前 Site 的 Active Publication；两套索引和查询物理隔离，禁止无权限标题/计数泄露。
- Analytics 遵循最终 10 项规则的口径与保留期；AI 1·2 期（`P9-E02`～`P9-E06`）已落地，仅 Yjs 实时协同（`P9-E01`）维持 `Deferred`。

## 验证与交付

- 执行 Issue 指定的验证，并覆盖相关业务不变量、失败和权限路径；不写只重复实现的测试。
- UI 需核对批准原型及附带纠正，实测适用的加载/空/错/鉴权、保存冲突、键盘焦点和响应式状态。截图不能证明权限或发布原子性。
- 记录实际工作目录、命令、退出码、结果、未通过项及证据路径。工具缺失或环境不可用如实记为未验证，不写“通过”。
- Phase 0 的根命令以 P0-T002 实际落地为准。Issue 中的预期命令在落地前是执行要求，不是现成测试证据。
- 完成实现后先标记 Review；复核范围、差异、验证证据与依赖后才可标记 Done。无第二执行者时可由同一模型单独复核，但要注明“自审”，不得声称独立审查。
- 同步目标 Issue 的 Execution Record 与 `registry.json` 状态；`STATUS.md` 只更新快照章节（Current Stage / Phase Status / Immediate Next Steps / Risks），过程记录不写入 STATUS（归 evidence）。涉及契约/架构时同步 ADR/fixture。依赖门禁由相应 Gate 的证据判定，不因文档生成或测试目录存在而自动放行。
- **每项任务完成收尾（标记 Done）时，必须为下一条优先可执行/候选任务生成交接文件 `docs/issues/handoffs/<NEXT-ID>-next-session.md`（含当前进度摘要、代码与契约锚点、非目标边界与可直接复制使用的下一会话启动提示词），同时更新对应 Issue 的 `Next candidate` 与 `registry.json` 中的 `handoff` 字段，并在交付回复中附上可直接复制的启动提示词；保持下一任务仍处于 `Planned` / `Ready` 待授权状态，不得未经用户明确调度自动开始执行下一任务。**
