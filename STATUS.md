# DocFabric Status

Last updated: 2026-10-24

## Current Stage

2026-10-24（P3-T003 独立 Site Navigation Builder 执行完成，变更仅本地，本会话单任务直做模式）：按 [P3-T003 交接](docs/issues/handoffs/P3-T003-next-session.md) 在共享分支 `codex/phase-3-publishing` 从干净基线 `6b14273` 执行，Outline → execution → Ready → In Progress → Review（实现候选 `f09e840`）→ 单独自审通过 → **Done / self_review_passed（自审，非独立审查）**。开工准入：前任 `P3-T002-audit.mjs` exit 0（1230 历史文件逐字节保护）。交付：OpenAPI **0.14.0 / 62 操作**新增 `getSiteNavigation`/`replaceSiteNavigation`/`resolveSiteNavigation`（36 路径），**194 cases / 500 exchanges / 39 sequences**（历史 fixture 逐字节保留：protocol.json 纯增量 526 行、cases.json 纯增量 446 行）；迁移 **0018（18 份 / 49 表）**——`site_navigation` 单行 JSONB 树 + `core_site_navigation_shape` 递归形状触发器（越界/超深/重复 nodeId/route/保留 `/`/外域文档与集合引用连可信直连 SQL 也拒绝），`core_capture_change` CREATE OR REPLACE 追加 site_navigation 分支（既有 21 来源行为不变）；事件契约新增 `site-navigation-replace`/`site_navigation`（22 来源类型 / 30 写操作）。语义：导航为站点草稿，节点三形态 `group`（手动分组）/`page`（手动文档链接，同 Project）/`collection`（动态集合引用，同 Space 同 Project，子节点不入库只读生成）；读取/替换/解析限管理员或当前负责人（viewer/editor 403、跨项目同形 404）；独立强 ETag 428/400/412、归档写 409 读保留；一次替换单行 + 一条 metadata-only 配对事件，零 Space/Collection/Document/变体结构写入（集成与浏览器双计数断言）；写时 14 类 422 阻断；解析无存储重算：生成子节点 route=集合 route+documentId（契约无 slug，偏差如实登记）、label 取批准修订标题→回退→WorkingCopy→identity，逐子节点 publishable/fallback/unusableReason（ADR-021 默认语言口径），节点级 generated/publishable 计数，`lostSources` 显式 archived_space/outside_sources/missing_collection 三态，`conflicts` 告警生成-手动撞路，`available` 按来源去重输出可用文档面板。管理端「导航」三栏 Builder 按选定原型 `86c7725…` 本地语义修正版核对（偏差如实登记：拖拽改键盘可达移动按钮、无撤销栈、生成子节点路由以文档标识为段、可用面板按来源分组）：固定只读首页行、只读生成徽标+转手动、草稿路由冲突阻断、412 保留输入、403/409 状态、三档响应式。验证全绿：根六项、admin-web **192/192**（+6 纯逻辑单测）、`core:integration` **1429 响应 / 62 操作 / 508 事件**（22 来源 / 30 写操作）、四 smoke、真实浏览器 `admin-sites-core.mjs` **181 组契约校验交换** + nav-\* 11 张新截图（P3-T001/P3-T002 历史 PNG 与 report.json 字节恢复）、截图脚本 19 段 PASS / 96 张（2 张 P2-T022 PNG 恢复历史字节）；固定审计 [P3-T003-audit.mjs](docs/issues/evidence/P3-T003-audit.mjs) exit 0（49 owned 文件、**1254 历史文件逐字节保护**、101 Issue/9 Gate/17 旧迁移保留）。实现期如实入账的真实失败约 20 轮（401 缺 www-authenticate、prettier 重排致 manifest 摘要过期、触发器递归 CTE null children 两处、集成种子 FK/幂等键 16 字符下限/`document_variants` 无 title 列/nullable 零值 `unusableReason:""`、前端 core-client dist 未重建、旅程 9 轮选择器与断言修正含组件缺陷 addGroup CJK 标签被 slugify 清空等）见 [台账](docs/issues/evidence/P3-T003-commands.json)。**未验证项（如实登记）**：`admin-editor-core.mjs` :816"Core 无 site/publication 表"在案断言仍与 0016～0018 冲突（断言未修改，解冻留给 Phase 3 后续相应任务统一处置）；解析预览为默认语言单目标漏斗、无条目级枚举/快照/分页（P3-T005/T006 构建事务）。环境注记：截图旅程要求 8080 空闲，用户后端（go run 包装 PID 35154/二进制 35161）按既定授权 recipe SIGTERM → 旅程 → deploy/README.md recipe（`docfabric_app@15432`）复启，前后 `/healthz`=200 且未认证 401 一致。Phase 3 进度 **3/14**；下一候选仅准备 [P3-T004 提示词](docs/issues/handoffs/P3-T004-next-session.md)（Planned / outline / owner null，不自动执行）；P3-EXIT 未放行。证据：[P3-T003.md](docs/issues/evidence/P3-T003.md)。

2026-10-24（P3-T002 内容来源与 Locale 解析执行完成，变更仅本地，本会话单任务直做非调度者模式）：按 [P3-T002 交接](docs/issues/handoffs/P3-T002-next-session.md) 在共享分支 `codex/phase-3-publishing` 从干净基线 `b1dbdc6` 执行，Outline → execution（[ADR-021](docs/adr/ADR-021-content-source-resolution.md)）→ Ready → In Progress → Review（实现候选 `776798e`）→ 单独自审通过 → **Done / self_review_passed（自审，非独立审查）**。开工准入：前任 `P3-T001-audit.mjs` 恰失败于 P2-E05/E06 批次登记性漂移（epics/registry/STATUS 及其 owned 文件；`api/backend/packages` 契约/迁移/fixture 零改动，人工核对通过）。交付：OpenAPI **0.13.0 / 59 操作**新增 `getSiteSources`/`replaceSiteSources`/`resolveSiteSources`（34 路径），**185 cases / 479 exchanges / 39 sequences**（历史 fixture 逐字节保留，protocol.json 纯增量 793 行）；迁移 **0017（17 份 / 48 表）**——`site_sources` 单行 JSONB + scope 触发器（重复 scope/跨空间集合/跨项目空间/space 带 collection 连可信直连 SQL 也拒绝），`core_capture_change` 以 CREATE OR REPLACE 追加 site_sources 分支（既有 20 来源行为逐字节不变）；事件契约新增 `site-sources-replace`/`site_sources`。语义：来源为草稿配置（≤20 条有序 Space/Collection，FAQ/API 显式 Phase 5/6 未开放）；读取/替换/解析限管理员或当前负责人（viewer/editor 403、跨项目同形 404 实测）；独立强 ETag 428/400/412、归档 Project/Site 写 409 读保留；一次替换零部分写入/零审计泄漏 + 一条 metadata-only 配对事件（事件不含站点文本）。解析为无存储重算（词汇对齐 Publication V1 schema）：归档 Space `candidates:0`+`archivedSpaces` 提示；`rawReferences`（各来源和）vs `dedupedCandidates`（实体并集）重叠来源不重复计数；逐启用语言消费精确 `approved_revision` 与其冻结适用版本——usable（fallback 单列计数显式标注绝不伪装）/缺失隐藏（默认 hide 告警并隐藏）/无批准/版本不符（null 上下文不过滤）/归档变体，存在 WorkingCopy 不排除；条目级枚举保留给 P3-T005/T006 构建事务。管理端「内容来源」页按选定原型 `6ce728d…` 本地语义修正版核对（偏差如实登记：单语言静态统计改逐启用语言动态预览、FAQ/API 行显式未开放）：配置表/解析预览漏斗/显式回退徽标/412 保留输入/403 拒绝态/三档响应式。验证全绿：根六项、admin-web **186/186**（+5 纯逻辑单测）、`core:integration` **1385 响应 / 59 操作 / 499 事件**（21 来源 / 29 写操作）、四 smoke、真实浏览器 `admin-sites-core.mjs` **133 组契约校验交换** + 8 张新截图（P3-T001 历史 19 张字节恢复）、截图脚本 19 段 PASS（2 张 P2-T022 PNG 与 report 恢复历史字节）；固定审计 [P3-T002-audit.mjs](docs/issues/evidence/P3-T002-audit.mjs) exit 0（50 owned 文件、**1230 历史文件逐字节保护**、101 Issue/9 Gate/16 旧迁移保留）。实现期如实入账的真实失败 6 轮（迁移行首 BEGIN/分发 case 遗漏/token 撞哈希/双 WHERE/jsonb 键序 ETag/fallback 桶互斥等）及既有缺陷修复（`admin-sites-core.mjs` `openAs` 在 2026-10-23 全局 CoreConnection 改造后失效——该脚本自 P3-T001 关闭后从未重跑，改 goto+reload；组件集合下拉懒加载缺口）见 [台账](docs/issues/evidence/P3-T002-commands.json)。**未验证项（如实登记）**：`admin-editor-core.mjs` :816"Core 无 site/publication 表"在案断言仍与 0016/0017 冲突（断言未修改，其旅程覆盖编辑器而非来源，本项以 `admin-sites-core.mjs` 全量真实 Core 交换覆盖；解冻留给 Phase 3 后续相应任务统一处置）；解析无条目级枚举/快照/分页。环境注记：root go 需 `PATH=$HOME/.go/go1.25.5/bin`；截图旅程要求 8080 空闲，用户后端（PID 88709）按既定授权 recipe SIGTERM → 旅程 → deploy/README.md recipe（`docfabric_app@15432`）复启，前后 `/healthz`=200 且未认证 401 一致。Phase 3 进度 **2/14**；下一候选仅准备 [P3-T003 提示词](docs/issues/handoffs/P3-T003-next-session.md)（Planned / outline / owner null，不自动执行）；P3-EXIT 未放行。证据：[P3-T002.md](docs/issues/evidence/P3-T002.md)。

2026-10-24（P2-E06 第二批用户实测反馈修复批次执行完成，变更仅本地）：沿用 2026-10-23 用户拍板的调度者模式（主 agent 只调度与复验；每 Issue 派全新实现子 agent → 调度者抽查提交/registry/新审计/diff 范围 → 第二个全新上下文子 agent 只读评审并复跑验证命令 → 通过后关闭登记）完成 [P2-T022～P2-T023](docs/issues/phase-2/README.md#p2-e06) 两项 **Done / self_review_passed（自审（跨上下文），非独立审查；同模型仅上下文隔离）**，基线 `62092a5`（批次登记 + 交接文档后，工作区干净、开工审计漂移恰为允许的 5 登记文件 + 交接文档本身），实现+关闭各一笔：`1a5cce8`/`c3ba295`（P2-T023 审阅页头部返回按钮单处 DOM 修复——删 `<span>` 内字面量 `← ` 保留 `arrow_back` 图标，错误态按钮逐字节未动；旅程新增"恰一个箭头指示元素 + 按钮 DOM 无 `←` 字面量 + 点击返回编辑器"断言；如实登记偏差：`arrow_back` 不在 `Icon.tsx` 内联 svg 映射、走 Material Symbols 连字 span fallback 且无 `aria-hidden`，"svg 恰 1 个/可访问名称恰为 返回文档"两条与"按钮语义一律不变"互斥，断言按意图等价改写、组件零语义改动）、`e576ec3`/`cc38b7d`（P2-T022 修订全文只读查看——审阅视图新增"全文/差异"切换（共享头部与只读画布，全文经既有 `renderBlockContent` 只读管线渲染目标修订完整 body，无 Tiptap 实例/自动保存/保存路径，未变更内容不再折叠）+ 修订历史弹窗行内"查看全文"直达 + `mode=review&view=full` 深链（onBack 清理正则覆盖）；断言全文块数==修订 body 块数（fixture #24=7/#23=5，评审逐块人工复核）、切换不丢目标修订、无基准修订可达、缺失修订掩蔽 0 块（ADR-016 精确过滤不变量）；`revision=1` 深链与冻结 fixture（仅铸 #23/#24）不符按意图改写并如实登记，无基准路径以真实 #23 实测、解析由新增单测覆盖，单测 178→181）。每项验证 `pnpm lint`、tsc、admin-web 单测（178/181 全过）、`admin-web-screenshots.mjs`（93→96 张、无页面异常、历史 PNG 冻结）、各自固定审计 exit 0（逐字节保护 1246/1250 文件，历史 report 条目纯增量）；评审复跑全部符合预期（T022 含 build）。**未验证项（如实登记，未写"通过"）**：`admin-editor-core.mjs` 两项均恰失败于第 816 行"Core 无 site/publication 表"在案断言（断言未修改，真实 Core 相关验收按"未验证（已知冲突）"登记，留待 Phase 3 相应任务）。环境注记：旅程要求 8080 无后端，本机用户后端按会话内既定授权 recipe 停止/复启共 4 次（12373→48835→56489→76133→88709，含一次按旧 recipe 的真实失败），每次复启后 `/healthz`=200 且未认证 401 态核验一致。批次内既定漂移：更早的 P2-T021/T023 固定审计在本批次提交后复跑失败于后续任务 owned 文件/授权簿记（各审计在自身关闭时点 exit 0，批次内白名单冻结模式），无语义损坏。本批次零契约/迁移改动；不 gate Phase 3，P3-T002 依赖不受影响。证据：`docs/issues/evidence/P2-T022.md`、`P2-T023.md`（各含 -commands.json 真实失败台账与 -audit.mjs 固定审计）。

2026-10-24（用户第二轮实测反馈 → P2-E06 修复批次登记，本段仅计划准备，未改业务代码）：用户确认管理端缺少"按修订查看全文"能力——审阅视图（`RevisionReview.tsx`）为纯差异画布（变更卡片 + 未变更内容 `line-clamp-3` 折叠摘要，`RevisionReview.tsx:514-524`），修订历史弹窗仅"审阅差异"入口（`DocumentEditor.tsx:2681-2717`），全仓库无按修订只读渲染全文的界面且无任何 Planned Issue 覆盖；并报告审阅页"返回文档"按钮双箭头。逐一现场核实根因并登记 post-gate 修复批次 **P2-E06 / P2-T022～P2-T023**（Planned / execution，根因证据与文件行号已写入各 Issue；[phase-2 README](docs/issues/phase-2/README.md#p2-e06)）：全文缺口的数据侧已具备——`GET /documents/{id}/revisions?locale=…&revision=N` 返回完整 KDoc body（ADR-016 精确过滤语义），2026-10-24 经真实 Core 只读实测可用，作为登记前的过渡读取手段；双箭头根因为 `RevisionReview.tsx:393-401` 头部按钮同时渲染 `arrow_back` 图标与字面量 `←`（错误态按钮 `:346` 与 Snippet/Site 返回按钮均为纯文字无双箭头）。主落点定为审阅视图"全文/差异"切换 + 历史弹窗"查看全文"入口（T022，不引入任意双修订互选对比、不做 restore）；T023 为单处 DOM 修复。**本批次不阻塞 Phase 3**（P3-T002 依赖仍仅为 P2-E05 批次），可按用户调度延后执行。同日确认产品语义（仅口径说明，未登记任务）：已批准文档仍可编辑属设计内迭代路径（`working_copies.go:88` 仅拒 archived，`revisions.go:338` submit 允许 draft/approved 出发，ADR-016"保存保留指针与状态"）；文档列表"创建新草稿"按钮为占位 `alert`（`DocumentManagementView.tsx:412-414`），批量操作（负责人/受众）同为 alert 占位、归档仅本地假状态——此类占位本轮未登记（用户仅授权登记上述两项），是否扩批待用户拍板。

2026-10-24（P2-E05 用户实测反馈修复批次执行完成，变更仅本地）：按 2026-10-23 用户拍板的调度者模式（主 agent 不写码；每 Issue 派全新实现子 agent → 调度者复验提交/registry/新审计/抽查 → 第二个全新上下文子 agent 只读评审 diff/证据并复跑验证命令 → 通过后关闭登记）完成 [P2-T016～P2-T021](docs/issues/phase-2/README.md#p2-e05) 全部 6 项 **Done / self_review_passed（自审（跨上下文），非独立审查；同模型仅上下文隔离）**，基线 `f78af67`，实现+关闭各一笔：`6447ca2`/`9af6a78`（素材库/检查器/选择器图片真实预览：service fetch→Blob URL 共享 helper 与五态组件，无裸端点 `<img>`；fixture SVG 命名种子字节实为 1×1 PNG 的不自洽如实呈现不改种子）、`2f69b05`/`0dc7628`（编辑器图片节点显示期解析：所选版本会话内按块 pin、保存重开回退最新版本口径双处界面明示，文档 JSON/PUT 线缆体仍仅 `id/assetId/altText` 且有负断言）、`e38226f`/`7dc3dae`（空间结构页"进入编辑器/只读预览"接线 + `mode=preview` 只读模式 + `demo=editor` 仅 fixture 追加；顺带修复 Tiptap 3.32 `setEditable` 空事务写恢复缓存导致的退出预览锁死与挂载期幻影脏 PUT，P2-T007 自动保存/412 语义经真实段复验未破坏）、`49d796f`/`1d64fe1`（任务列表真实复选框 NodeView/undo/Tab 缩进/视觉区分；Adapter `taskItem attrs:true` 本就双向透传 checked，KDoc Schema/契约零改动）、`50fca7a`/`32812ec`（Callout 四类 `data-kind` 样式与引用拆分、snippet 预览同步、切换即时生效断言；纯 CSS+图标 mask 方案零改 DocumentEditor/extensions）、`379b501`/`d25dbb6`（块菜单补齐十类互转（块 ID 稳定、属性保留、80 组合 Adapter 往返）与复制块链接（blockId 深链定位高亮、与 preview 只读共存）+ 插入菜单三档标题 + 16 项系统交互走查：10 通过/4 项基线内缺陷当场修复（菜单方向键跳过禁用项、气泡键盘可达+Mod-b/i/u、原子块 `: 0` 锚定 ×4 处、高亮重绘 wipe）/1 项在案冲突登记/评论、AI、飞书式菜单项仅记偏差零实现；本项执行中前一实现子 agent 因使用限额中断留下未提交半成品，由续做者盘点保留续写并经评审核实 T016～T020 零损伤）。每项验证 `pnpm lint`、admin-web 单测（132→141→151→159→164→178 全过）、`admin-web-screenshots.mjs`（含各任务新增 Playwright 旅程段，历史 PNG 冻结零重写）、各自固定审计 exit 0（逐字节保护 1188→1230 文件，历史 report 条目纯增量）；评审复跑全部符合预期，评审发现的 3 条非阻塞缺陷（T018 证据措辞与 AC 勾选先例、T021 台账转录序列）均已修复后关闭。**未验证项（全部如实登记，未写"通过"）**：`admin-editor-core.mjs` 真实 Core 旅程在 6 项中均恰失败于第 816 行"Core 无 site/publication 表"断言与 P3-T001 `0016_sites.sql` 的在案冲突（断言未修改，留给 Phase 3 相应任务），真实 Core 服务器上的相关验收按"未验证（已知冲突）"登记，由契约形状路由仿真 + Authorization 捕获断言覆盖；T016 验收第 1 条与 T018 验收第 1 条（fixture+真实组合项）按先例保持未勾+注记。P3-T002 对本批次的依赖现已满足。证据：`docs/issues/evidence/P2-T016.md`～`P2-T021.md`（各含 -commands.json 真实失败台账、-audit.mjs 固定审计，T021 另含 -walkthrough.md）。

2026-10-23（用户实测反馈 → 修复批次登记，本段仅计划准备，未改业务代码）：用户实测报告素材图片无法预览、编辑器插图不显示、知识空间结构页"进入编辑器/只读预览"点击无响应、任务列表块与无序列表渲染相同、提示块与引用渲染相同且切换类型无视觉变化，并指出编辑器大量交互问题。逐一现场核实根因并登记为 post-gate 修复批次 **P2-E05 / P2-T016～P2-T021**（Planned / execution，根因证据与文件行号已写入各 Issue；[phase-2 README](docs/issues/phase-2/README.md#p2-e05)）：素材预览为纯图标占位且全仓库无 `<img>`（字节经 JSON base64 + Authorization 头，`<img src>` 直指端点不可行）；编辑器 image 节点本就是"引用保留"文本卡且无显示期解析、选择器所选版本被丢弃；两个按钮自 P2-T004 起即无 `onClick` 且从未被任何自动化脚本点击；任务列表 `checked` 属性从不进 DOM 且 CSS 只有 `ul{disc}`；Callout 切换实际已写入 `data-kind` 但零条按 kind 区分的样式，与引用共享同一条 CSS 规则。`P3-T002` 已改为依赖整批（Phase 3 后续任务在其完成前不开工）。**待用户拍板（不擅自实现）**：基线 §4 已批准但无后端模型的"评论"；用户反馈截图中超出冻结 V1 范围的功能（AI 助手/翻译/分享/子文档/模板/同步块/按钮/公式/视频附件插入/多维表格·看板·甘特图·画册等，经查截图 2/3 为飞书文档界面而非本仓库实现——当前插入菜单 12 项与块菜单 4 项均真实可用）。评审为何未拦住：按钮无点击类断言、预览以占位实现未被状态矩阵判违、块样式无像素级断言、门禁以契约闭环+状态矩阵为准、历次复核均为"自审（同模型，非独立审查）"。

2026-10-23（用户直接授权的管理端 UX 修复，非 registry Issue，变更仅本地）：按用户报告修复 admin-web 编辑器可用性与 Core 连接体验。**编辑器浮动层重构**（对应冻结设计 §12 "每个 Block hover/focus 显示 + 与 block handle / 选中文本时显示 inline Bubble Menu"）：移除按文档流静态渲染的 `block-rail` 装饰与 `block-controls` 粘性条，改为单一浮动手柄（按 hover/focus 块首行几何对齐）、插入/块菜单锚定到手柄或 `/` 光标并支持点击外部关闭与越界翻转、气泡工具栏绝对定位悬浮于选区上方（选中过程不再推动正文跳动）、空文档占位改为零高度 CSS 浮动（输入首字符不再移位）、Code/Table/Callout/Image/Snippet 上下文工具条改为锚定当前块的浮动条；修复 Tiptap React 视图未挂接时矩形为零导致手柄定位到负坐标的问题（`isConnected` 守卫 + 挂接后 rAF 重测）。**Core 连接会话级共享**：新增 `components/common/CoreConnection.tsx` 应用级 context（凭证仅存页面内存、不写浏览器存储；ADR-009 无登录/SSO 操作，token 输入无法去除但全应用只输入一次），App、编辑器、文档/空间/素材/选择器/复用内容/站点/版本/设置/成员/概览全部改为从共享连接派生 Http 服务，删除各视图本地凭证状态与 4 份本地 `CoreConnectDialog` 副本及 Space 列表↔详情的私有 `spaceService` 传递；`?demo=fixture` 仅在无连接时生效，任一视图连接后全应用切换真实 Core。验证：admin-web 126 项单测、prettier+tsc、自建 16 项编辑器交互 Playwright 检查（手柄对齐/菜单锚定/点外关闭/选区零位移/气泡悬浮/占位零移位）全过；`admin-editor-browser.mjs` 全旅程 P2-T005～T015 通过（72 张截图、无页面异常；其中 2 处 Esc 焦点断言在干净 HEAD 上同样失败，属无头 Chrome 环境漂移，已在脚本中按实测行为更新 `操作块 <id>`→悬浮块后点 `块菜单` 一处选择器）；结构化 Playwright 验证 Hub 一次连接后 10 个功能路由全部复用同一 Authorization 头且无任何路由自动弹连接框。已知非阻断：`scripts/admin-editor-core.mjs` 断言"Core 无 site 表"与 P3-T001 已落地的 `0016_sites.sql` 冲突，该 Phase 2 真实 Core 旅程在本分支预先不可运行（与本次改动无关），待 Phase 3 相应任务更新。`vite.config.ts` 的 `/api` 代理为本会话前已存在的未提交改动，保留未动。

2026-10-23：按用户授权，`codex/phase-2-editor-admin` 已从干净 HEAD `f38fa437e92bf12bde30180accd355ad0681c6c8` 快进合并到 `main` 并推送 origin/main。共享 `codex/phase-3-publishing` 从同一 HEAD 建立，本会话只执行 P3-T001。Site 统一模型/创建模板/负责人/独立草稿/最多 3 个总览固定项及真实 Project Overview 接线完成；OpenAPI 0.12.0 / 56 操作、16 份迁移 / 47 表。根六项、126 项前端单测、真实 Core、70 组 Site 浏览器交换和四项 smoke 全部通过，P3-T001 经过 `041d63a` Review 候选与 `062c043` 忙碌状态修正后单独自审通过，登记 **Done / self_review_passed**（自审，非独立审查）。最终真实 Core 为 1354 条响应 / 493 条事件与配对审计。[证据](docs/issues/evidence/P3-T001.md)、[台账](docs/issues/evidence/P3-T001-commands.json)、[审计](docs/issues/evidence/P3-T001-audit.mjs)。本项变更仅本地；Phase 3 后续任务和 P3-EXIT 未执行，仅准备 P3-T002 交接。Phase 2 的 S5/S6 跟进保持原记录。

2026-10-22 P2-EXIT 在 `codex/phase-2-editor-admin` 从 S1～S4 修复提交 `20a26320731267ca86ca78e02d0e8b6721133c71` 完成**第二轮联合门禁判定**：准入 `P2-EXIT-remediation-audit.mjs` exit 0（42 个修复文件、1111 个历史文件逐字节保护），`P2-T015-audit.mjs` 仅报告已登记的 P2-EXIT 门禁条目预期漂移；现场复跑根六项、126 项前端单测、真实 Core 47 段 PASS（其中 S1～S4 共 22 段、983 次请求/响应按 OpenAPI 0.11.0 校验；首次运行的 T015 UI-create 断言竞态已如实登记，同 HEAD 重跑 exit 0）、95 项截图场景与 72 张编辑器截图（首次运行选择器竞态后重跑 exit 0）全部通过。**退出标准 1、2、3 均 Pass**：Hub、Space、素材库/选择器、复用内容库/编辑器已全部默认真实 Core 并保留 `?demo=fixture`，文档、设置/版本、成员权限、概览、编辑器/审阅继续真实闭环；共享状态、键盘焦点、三档响应式与未开放模块标记复验通过。S5（Locale 追加变体契约缺口）与 S6/D1（Space 结构页内嵌新建文档的凭证共享，归属 P2-T004/P2-T015）登记为非阻断跟进项。Gate 登记 **Done / self_review_passed（单独自审，非独立审查）**；证据：[第二轮判定](docs/issues/evidence/P2-EXIT-rejudgment.md) 与 [命令台账](docs/issues/evidence/P2-EXIT-rejudgment-commands.json)。Phase 3 未启动，仅准备 [P3-T001 交接](docs/issues/handoffs/P3-T001-next-session.md)；变更仅本地，未推送/合并/部署。

2026-10-22 P2-EXIT 修复（S1～S4）在 `codex/phase-2-editor-admin` 从干净基线 `245209ed117229dcd607b47a59cf198bb1a20b6c` 执行：Hub、Space、素材库/选择器、复用内容库/独立编辑器四个模块默认切换到真实 Core（`?demo=fixture` 保留离线演示），新增共享连接对话框与 401/403 状态，并修复真实模式下的凭证共享、If-Match 412、归档冻结、viewer 403、幂等键与诚实口径（契约未提供的描述/统计/引用/成员名册显式标注未提供）。真实 Core 浏览器证据新增 22 段 PASS（990 次请求/响应按 OpenAPI 0.11.0 校验）；根六项、126 项前端单测、90 项历史截图场景 + 5 张新增 P2-EXIT 演示截图均 exit 0。`P2-EXIT` 仍登记 **Blocked / not_passed**，留给重新门禁判定；本轮未启动 Phase 3、未推送/合并/部署。证据：[修复记录](docs/issues/evidence/P2-EXIT-remediation.md) 与 [命令台账](docs/issues/evidence/P2-EXIT-remediation-commands.json)。

2026-10-22 P2-EXIT 在 `codex/phase-2-editor-admin` 从干净实际基线 `5c53e470ed1e970a812ef05d1ede90ed7434dda7` 完成联合门禁判定：P1-EXIT 与 P2-T001～P2-T015 均 Done / self_review_passed；现场复跑根六项、122 项前端单测、真实 Core 613 次请求/响应（25 段 PASS）、90 项截图场景与 T015 审计均 exit 0。**退出标准 1 判定 Fail**：Hub（`App.tsx` 仍用无凭证 `defaultProjectService`）、Space（`DefaultSpaceService`，`spaceService.ts` 无 HTTP 路径）、素材库/选择器（`FixtureAssetService`）、复用内容库/编辑器（`FixtureSnippetService`）未接入真实 Core；文档、项目设置/版本、成员权限、概览、编辑器/审阅已真实闭环。退出标准 2、3 Pass（含已登记的 Locale 契约缺口与 403 分支限制）。Gate 登记 **Blocked / not_passed**，补充验收项 S1～S4 归 P2-T002/T004/T009/T010；[判定证据](docs/issues/evidence/P2-EXIT.md) 与 [命令台账](docs/issues/evidence/P2-EXIT-commands.json)。未改业务代码/契约/迁移；截图脚本重摄的 T015 产物已恢复 HEAD。Phase 3 不启动，仅准备 [P2-EXIT 修复交接](docs/issues/handoffs/P2-EXIT-remediation-next-session.md)。变更仅本地，未推送/合并/部署。

2026-10-22 P2-T015 在 `codex/phase-2-editor-admin` 从干净实际基线 `150db03a0cb452d20a7d5f7171631fa161ede6e4` 开工，Owner ZCode (MiniMax M3.1)。前序 P2-T014 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。本项为横向闭环验收（不新增契约操作/领域模型/迁移，契约三文件与生成物零变更）：**闭合 T003 已知口径缺口**——文档管理聚合列表新增 `HttpDocumentService`（Fixture/HTTP 双服务，只消费既有 listProjectDocuments/listSpaces/listCollections/listProjectVersions/createDocument；契约 Idempotency-Key、KDoc 初始正文、省略 applicableProductVersionIds 即继承 Project 默认；`coreApiTypes` Audience 对齐契约枚举），`#/project/airplm/documents` 默认真实 Core 模式（共享 401 拒绝态 + 连接对话框），`?demo=fixture` 保留 T003 演示态；Fixture 与 HTTP 共享同一筛选/统计管线（`filterDocumentItems`/`summarizeDocuments`，T003 冻结 5 项单测零语义改动通过）。不发明统计：摘要/负责人显示名/时间戳/成员名册等契约没有的口径全部显式"未开放"（时间戳快捷视图禁用 + `UNAVAILABLE_VIEW` 读取前拒绝、负责人筛选 Phase 7 禁用），"我的文档"按 `ownerUserId === principalId` 真实口径实现。**真实 Core 端到端闭环**（`admin-editor-core.mjs` T015 段，累计 613 请求/响应契约校验）：未连接 401 → 连接 → 渲染行==契约授权全集 → UI 新建（创建不生成修订）→ 真实编辑器 WorkingCopy 保存（修订数 0）→ 真实 412 冲突本地输入逐字保留 → UI 提审恰生成精确修订 #1 → 列表行"即刻审核"进入审校模式 → 批准后行变"已批准" → 第二篇提审/退回与概览待审聚合数和契约集合互证增减 → viewer 只读：渲染行==viewer 授权读取且 T012 受限空间文档被掩码（列表级权限过滤实证）、UI 弹窗与契约直呼创建均 403。根六项、122 项前端单测（含 6 项新增）、5 张新增截图（always-capture 前缀切至 `P2-T015-`，85 张历史冻结复用）和固定审计通过（保护全部历史文件/迁移/契约）；自审发现并修复 9 处缺陷（断言目标过时、变量遮蔽、状态机误用、权限过滤误判、严格模式冲突等），[证据](docs/issues/evidence/P2-T015.md) 与 [自审记录](docs/issues/evidence/P2-T015-review.md)。**Phase 2 已完成 15/15**；下一步仅准备 [P2-EXIT 门禁判定交接](docs/issues/handoffs/P2-EXIT-next-session.md)，未执行 Gate。变更仅本地，未推送/合并/部署。
2026-10-22 P2-T014 在 `codex/phase-2-editor-admin` 从干净实际基线 `8600bf989c7277f528d3804d845b498324c7c6d8` 开工，Owner ZCode (GLM-5.3)。前序 P2-T013 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已将 `WorkspaceSlot` 的 `SHELL_LOCKED` 锁定占位替换为真实聚合 Project Overview（对应原型 `48767a8c08654052b7a7f1d3e6bee3e4` 本地语义修正版与状态矩阵"Project总览"行）：新增 `overviewService`（只消费既有 OpenAPI 0.11.0 六个列表/读取操作全量分页聚合，契约/迁移/生成物零变更）与 `ProjectOverviewView`（四卡：文档/复用内容真实计数、FAQ/API 定义显式未开放；"发布站点"3 个固定槽位显式"未开放 · Phase 3"；待审核修订计数 + 内容治理"未开放 · Phase 8" + 成员仅入口；我的待审逐变体精确修订并一键进入真实审阅编辑器；默认版本 key/默认语言/当前角色真实徽标与归档冻结横幅），状态全部复用 T013 公共实现（加载/401/403 分流/空态/连接对话框）。"最近更新"区域因契约无时间戳口径不实现（显式偏差记录）。根六项、116 项前端单测（含 9 项新增聚合口径/不伪数据断言）、真实 Core 444 次请求与响应契约校验（T013 时 384 + T014 段 60：未连接真实 401 共享拒绝态、聚合数与直连契约读取逐项对账 documents=4/spaces=2/snippets=1/assets=1/versions=5、待审空→有转变与精确修订 #1 点击进入真实审阅 UI、局外人 masked 404 不泄露项目名、不可达 base 重试后重连恢复）、`page.keyboard` 实测焦点+Enter 激活与 1024/768 无横向溢出、4 张新增截图（always-capture 前缀切至 `P2-T014-`，81 张历史冻结）和固定审计通过（1109 个历史文件逐字节保护）；自审发现并修复 1 处实现缺陷（并发 load 乱序响应守卫），[证据](docs/issues/evidence/P2-T014.md) 与 [自审记录](docs/issues/evidence/P2-T014-review.md)。Phase 2 已完成 14/15；下一候选只准备 [P2-T015 交接](docs/issues/handoffs/P2-T015-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-22 P2-T013 在 `codex/phase-2-editor-admin` 从干净实际基线 `d43239379d9766c166a916d7aeafdc06c678aed0` 开工，Owner ZCode (GLM-5.3)。前序 P2-T012 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。本项为横向整合（不新增业务能力，契约/迁移/生成物零变更）：新增共享状态公共实现 `components/common/`（四类列表互斥状态 + 401/403 拒绝态按 err.status 分流且文案不泄露资源、ViewSkeleton/ViewErrorState/ViewEmptyState/ViewNoResults、焦点 hook `useDialogAccessibility` 与 `OverlayDialog` 包装）并接入 13 个已交付视图；16 处手写浮层全部获得焦点移入/Tab 循环/Esc 关闭/焦点恢复（原生 EditorDialog 以真实浏览器断言核实基线）；报错与字段 aria-describedby/aria-invalid 关联；响应式三档落地（<1024 导航抽屉、<1280 两处检查器抽屉、4 张密集表格补横滚，无单字竖排）。根六项、107 项前端单测（含 10 项新增）、真实 Core 384 次请求与响应契约校验（T012 376 + T013 段 8：真实 401 拒绝态与重试如实再现、不可达 base 通用错误与重试恢复、viewer 治理横幅+按钮禁用+服务器 403 背书）、`page.keyboard` 实测键盘断言与 1280/1024/768 无横向溢出断言、5 张新增截图和固定审计通过，58 张历史截图冻结保留；自审发现并修复 2 处实现缺陷（焦点恢复目标须在渲染期捕获否则 Esc 后焦点落 body；768 档 CTA 单字竖排违规）与 2 处证据缺陷，[证据](docs/issues/evidence/P2-T013.md) 与 [自审记录](docs/issues/evidence/P2-T013-review.md)。Phase 2 已完成 13/15；下一候选只准备 [P2-T014 交接](docs/issues/handoffs/P2-T014-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-21 P2-T012 在 `codex/phase-2-editor-admin` 从干净实际基线 `133995f1c09047243bcf1fd2c6a67478b1e9ef40` 开工，Owner ZCode (GLM-5.3)。前序 P2-T011 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已交付选定原型 `0b523ac9fb0c4e389336e37402f5789f` 成员与有效权限主视图（当前主体生效权限检查器按 Project/Space/Document 作用域展示服务器合成的动作与来源、显式动作检查 200/403/422、直接授权管理表单含模式显式切换与 Project 模式锁定、严格四类角色矩阵、成员名册契约缺口横幅）与 `1f3ef54bcad747e49515014e99126178` Space 权限 tab 契约对齐（getPermissions 空间生效权限面板 + T004 演示数据差异说明），新增 `permissionService`（Fixture 与 `backend/internal/core/permissions.go` 逐行为对齐 + HTTP 双实现）。契约零变更。根六项、97 项前端单测（含 12 项新单测）、真实 Core 376 次请求与响应契约校验（含 428/412、generation 轮换与撤销再授予不复用、LAST_ADMINISTRATOR 409 零变更与替补晋升后自降级确认、降级后同页服务器 403、归档 409、masked 404、准入 422）、7 张新增截图和固定审计通过，69 张前序截图保留；自审发现并修复 3 处缺陷（连接后选择器仍为 fixture、面板模式过期、跨作用域残留 mode），[证据](docs/issues/evidence/P2-T012.md) 与 [自审记录](docs/issues/evidence/P2-T012-review.md)。Phase 2 已完成 12/15；下一候选只准备 [P2-T013 交接](docs/issues/handoffs/P2-T013-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-21 P2-T011 在 `codex/phase-2-editor-admin` 从干净实际基线 `1c3a9deea8179d0f9e5503341a0054c69cb3301f` 开工，Owner ZCode (GLM-5.3)。前序 P2-T010 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已交付选定原型 `f02bdc8ccb33426b8de9c424de5f7339` 产品版本管理主视图（key 一键锁定、状态徽章、★ 默认标记、单向状态推进、归档冻结终态详情、架构与语义约定页脚）与 `8c2535dcecfb4c51a60002373fcbfb38` 项目设置页（name/defaultLocale/defaultProductVersionId 三字段 Dirty/取消/保存、显式“无默认版本”、归档名称门控确认），新增 `projectAdminService`（Fixture + HTTP + 单向状态机纯函数）。契约零变更。根六项、85 项前端单测（含 14 项新单测）、真实 Core 339 次请求与响应契约校验（含重名 409 VERSION_KEY_EXISTS、幂等精确重放、428/412、逆向 422、归档默认守卫、默认切换 SQL 断言零 applicability 改写与版本令牌不轮换、viewer 403、归档 Project 冻结版本与设置写且读取保持）、9 张新增截图和固定审计通过，60 张前序截图保留；[证据](docs/issues/evidence/P2-T011.md) 与 [自审记录](docs/issues/evidence/P2-T011-review.md)。Phase 2 已完成 11/15；下一候选只准备 [P2-T012 交接](docs/issues/handoffs/P2-T012-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-21 P2-T010 在 `codex/phase-2-editor-admin` 从干净实际基线 `736936b4f395ab85530d38243b1b070a6700b276` 开工，Owner ZCode (GLM-5.3)。前序 P2-T009 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已交付选定原型 `63686ade1939488ba596880a439ccb65` 复用内容管理主视图（Project 隔离、统计条、搜索/状态/引用过滤、实时内容预览、被引用位置 固化/待升级 徽标）与 `ede9c4384b9646c786fbd4deb1dfd8a9` 复用内容独立编辑器（每语言独立 WorkingCopy 自动保存、提交审核冻结不可变修订、修订历史精确批准指针、单向归档冻结），以及消费者文档编辑器的显式升级（仅改消费者草稿节点并重新提审，修订选择收敛为仅已批准修订，无 latest 浮动引用）。契约零变更。根六项、71 项前端单测（含 9 项新单测）、真实浏览器/Core/PostgreSQL/RustFS 298 次请求与响应契约校验（含 viewer 403、归档冻结、无静默升级断言）、6 张新增截图和固定审计通过，54 张前序截图保留；自动化发现并修复 3 个前端缺陷（effect 取消竞态、加载前挂载 Tiptap、提审过期基线），[证据](docs/issues/evidence/P2-T010.md) 与 [自审记录](docs/issues/evidence/P2-T010-review.md)。Phase 2 已完成 10/15；下一候选只准备 [P2-T011 交接](docs/issues/handoffs/P2-T011-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-21 P2-T009 在 `codex/phase-2-editor-admin` 从干净实际基线 `77cd5f4fd9c0ad16631de3c943fab5c8d2d89084` 开工，Owner Codex (GPT-6)。前序 P2-T008 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已交付选定原型 `f5f6ecadf7ca4b28b1e19c302a8c1a86` 素材库管理主视图、任务队列横幅与超时重试、版本替换生成不可变新版本（v1/v2 独立共存）、引用计数与快照查询、默认 AltText 与文档节点覆写分离、以及文档编辑器素材选择器（AssetPickerModal）。根六项、62 项前端单测（含 8 项新单测）、真实浏览器/Core/PostgreSQL/S3 263 次请求与响应契约校验、5 张新增截图和固定审计通过，49 张前序截图保留；[证据](docs/issues/evidence/P2-T009.md) 与 [自审记录](docs/issues/evidence/P2-T009-review.md)。Phase 2 已完成 9/15；下一候选只准备 [P2-T010 交接](docs/issues/handoffs/P2-T010-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-21 P2-T008 在 `codex/phase-2-editor-admin` 从干净实际基线 `c56c486eefb96b47a23d3886ea99f31b2630c650` 开工，Owner Codex (GPT-6)。前序 P2-T007 审计 exit 0，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已交付选定原型 `8dc9c4d65ee340aaa13d9ce165f2ce5e` 精确修订审阅与只读差异主视图、处置说明 textarea、批准与退回（原因必填拦截）、决策历史、409/412/403 批注保留保护、以及批准不发布之发布隔离约束。根六项、54 项前端单测（含 8 项新单测）、真实浏览器/Core/PostgreSQL 253 次请求与响应契约校验、5 张新增截图和固定审计通过，44 张前序截图保留；[证据](docs/issues/evidence/P2-T008.md) 与 [自审记录](docs/issues/evidence/P2-T008-review.md)。Phase 2 已完成 8/15；下一候选只准备 [P2-T009 交接](docs/issues/handoffs/P2-T009-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-20 P2-T007 在 `codex/phase-2-editor-admin` 从干净实际基线 `36bf7dd5bab59a9fc934590cdfeb95ada069fea4` 开工，Owner Codex (GPT-6)。前序 P2-T006 开工审计 exit 0，依赖与冻结设计已复核；规格 outline → execution，Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已交付 1200ms 串行自动保存、按服务/账号/文档/Locale 隔离的代际本地缓存、离线重连/重入恢复提示、同批准基准双栏块与行级差异、完整草稿复制与二次丢弃确认、迟到响应及卸载回调保护。根六项、最终 46 项前端单测、真实浏览器/Core/PostgreSQL 208 次请求与响应契约校验、5 张新增截图和固定审计通过，39 张前序截图保留；[证据](docs/issues/evidence/P2-T007.md)。Review 候选 `7880573`、自审修复 `ea950ec`（独立 entryId 避免跨页清理误删新代际）已复核，[自审记录](docs/issues/evidence/P2-T007-review.md)。Phase 2 已完成 7/15；下一候选只准备 [P2-T008 交接](docs/issues/handoffs/P2-T008-next-session.md)，未认领。变更仅本地，未推送/合并/部署。

2026-10-20 P2-T006 在 `codex/phase-2-editor-admin` 从干净基线 `893ff07757886d11315434e5858a0c2106b90f76` 开工，Owner Codex (GPT-6)，前序 P2-T005 audit exit 0。已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。已交付 Properties 属性侧边栏（Space 唯一不可变归属、同 Space Collection memberships 0..N 与 Primary ★ 设换、“移除”非归档语义、五类 Audience、适用产品版本标签增删随 WorkingCopy 保存、Owner 展示）、多语言变体切换与 OpenAPI 0.11.0 契约缺口明示受控暂停、文档内合法引用（图片 AltText 三种语义、Snippet 精确已批准修订号）检视与编辑。根六项、34 项前端单元测试（含 5 项 P2-T006 测试）、真实浏览器/Core/PostgreSQL 111 次请求/响应契约校验、5 个新截图与固定基线审计通过；[证据](docs/issues/evidence/P2-T006.md)。Review 候选 `75adea5` 单独自审通过，[自审记录](docs/issues/evidence/P2-T006-review.md)。Phase 2 已完成 6/15；下一候选只准备 [P2-T007 交接](docs/issues/handoffs/P2-T007-next-session.md)，未认领。变更仅本地，未推送。

2026-10-20 P2-T005 在 `codex/phase-2-editor-admin` 从干净基线 `f5b86d1c0803c9a59e31c9eb68e0c2b8349e6a15` 开工，Owner Codex (GPT-6)，已完成 Refinement 与 Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审，非独立审查）**。Tiptap Block-first Editor、稳定块 ID、Context/Properties、草稿并发保存、精确两步提审与归档已实现。根六项、29 项前端测试、真实浏览器/Core/PostgreSQL 89 次请求/响应契约校验、16 个新截图与固定基线审计通过；[证据](docs/issues/evidence/P2-T005.md)。Review 实现候选 `ceea4c8` 与自审修复 `8445b3b` 后单独复核通过，[自审记录](docs/issues/evidence/P2-T005-review.md)。Phase 2 已完成 5/15；下一候选只准备 [P2-T006 交接](docs/issues/handoffs/P2-T006-next-session.md)，未认领。变更仅本地，未推送。

2026-10-20 P2-T004 从干净实际基线 `f64b164e93bb09ca6e583fd6f9b13911a5f587bb` 开工，Owner Gemini 3.8 Flash；开工前 `P2-T003-audit.mjs` exit 0（876 个历史文件逐字节保护）。Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审通过，非独立审查）**。已交付 Space 管理与内容结构四页体系（选定原型 5381cb407acd4f02b3c9dacdaa087597 空间管理列表、55434780443a4991890f936bc704e50c 空间概览、1677ec2b21ab4fd4b0f515b45758fb12 空间内容结构、1f3ef54bcad747e49515014e99126178 空间权限、fe3eb236c4dc46f6b843ff5a5cc600ff 空间设置），严格落实同一文档多 occurrence 不复制、移除 membership 与归档区分、Collection 无 ACL、归档写入限制及状态矩阵全覆盖。根六项检查、19 项前端单元测试全绿（含 7 项 Space 管理新增测试），18 个场景 Headless Chrome 自动化截图通过（含 6 个 P2-T004 全景与响应式场景），固定实际基线审计 exit 0（881 个历史文件逐字节保护）。Phase 2 当前已交付 4/15 项；仅准备 [P2-T005 Block-first Document Editor 交接](docs/issues/handoffs/P2-T005-next-session.md)，未启动。变更只在本地分支 `codex/phase-2-editor-admin`，未推送。

2026-10-20 P2-T003 从干净基线 `2a541b200ad7502a35c42c18c49a54a602ac7efe` 开工，Owner Gemini 3.8 Flash；开工前 `P2-T002-audit.mjs` exit 0。Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审通过，非独立审查）**。已交付文档管理聚合列表（选定 ID 1bfebb39ecba44d7bc775b4dd6c84205），实现单行一标识（Single Row per Document Identity）、多 Collection membership 聚合展示与 Primary 明确标识（★ 主集合）、多语言 Variant 聚合展示、严格四类编校状态（草稿/审核中/已批准/已归档，严格禁止 published）、Collection Filter 严格依赖 Space Filter 级联禁用与 422 拒绝、状态矩阵全覆盖（加载中/首个空状态/无结果/错误重试/有权操作）、安全批量操作栏与新建文档弹窗。根六项检查、12 项前端单元测试全绿，12 个场景 Headless Chrome 自动化截图通过（含 4 个 P2-T003 全景与响应式场景），固定实际基线审计 exit 0（876 个历史文件逐字节保护）。Phase 2 当前已交付 3/15 项；仅准备 [P2-T004 Space 管理与内容结构四页交接](docs/issues/handoffs/P2-T004-next-session.md)，未启动。变更只本地，未推送。

2026-10-20 P2-T002 从干净基线 `a414e4ae6b4871d92fef4419ebf42ec4555f834a` 开工，Owner Gemini 3.8 Flash；开工前 `P2-T001-audit.mjs` exit 0。Planned → Ready → In Progress → Review → **Done / self_review_passed（单独自审通过，非独立审查）**。已交付统一 Project App Shell（选定 ID 56ee1707da574ef894916e0c41cb9e51）、组织项目中心 Project Hub（选定 ID 40d2538ce25d448aa1792a7798d11432）、组织切换浮层（选定 ID 5dd46fc9aeaf4c1b8296a782163f52b4）、项目切换浮层（选定 ID 31cf40a88063478583b8063f78d5694c）及新建项目弹窗（CreateProjectModal），接入 ProjectService 及 Core API 契约适配，严格落实 Project 内无组织切换器、组织切换/新建收敛在 Hub、Project Template 只初始化不形成永久类型的冻结决议与状态矩阵。根六项检查、7 项前端单元测试全绿，8 个场景 Headless Chrome 截图捕获通过，固定实际基线审计 exit 0（871 个历史文件字节保护）。Phase 2 当时已交付 2/15 项。变更只本地，未推送。

2026-10-20 正式进入 Phase 2。用户授权 Phase 1 推送及合并：远端 `main` 与 `codex/phase-1-knowledge-core` 均为 `9b509bfaa99cdbf4fe6cecdfb9508c1046d0b27e`。Phase 2 共用分支为 `codex/phase-2-editor-admin`，已建立远端跟踪，后续 Phase 2 任务都在本分支完成。开工前 P1-EXIT 固定审计 exit 0；P2-T001 已完成 Outline → execution 细化与 Ready 复核，当前 Done / self_review_passed（候选 d598374 单独自审通过，非独立审查），Owner Codex（GPT-6），实际基线同上。根六项与 61 项专项测试、构建后 ESM 往返通过，见 [P2-T001 证据](docs/issues/evidence/P2-T001.md)。仅执行本项 Adapter；下方为 Phase 1 历史记录。

2026-10-20 P1-EXIT 从干净实际基线 `f15025588eab1224cb23ad8a0cd7125bbabaab95` 开工，Owner Gemini 4 Argon (High)；开工前 `P1-T012-audit.mjs` exit 0。逐项完成 `P1-T001`～`P1-T012` 的源码、15 份 SQL 迁移、OpenAPI `0.11.0` / Core Events V1 契约及证据的跨模型独立复核（受控补勾 `P1-T002`/`T003`/`T007`/`T009` 验收复选框并修正 `P1-T003` ADR-012 相对链接），Planned → Ready → In Progress → Review（候选 `65f11a5`）→ **Done / self_review_passed（对 T001～T012 为跨模型独立复核；对本 Gate 材料自身为单独自审，非独立审查）**。现场实测根六项、`pnpm core:integration`（12 套真实 PostgreSQL/HTTP/RustFS 套件、1260 条响应、49 操作、477 条配对事件/审计）及 `db:smoke`/`db:constraints`/`server:smoke`/`worker:smoke` 全部 exit 0；见 [P1-EXIT 门禁证据](docs/issues/evidence/P1-EXIT.md) 与 [复核记录](docs/issues/evidence/P1-EXIT-review.md)。**Phase 1（12/12 Issue + P1-EXIT）现已全部 Done**；仅准备 [P2-T001 下一会话提示词](docs/issues/handoffs/P2-T001-next-session.md)，保持 `Planned / outline`，不认领或启动 Phase 2，仅本地提交。

2026-10-20 P1-T012 从干净实际基线 `a4b38f8c5e66b77979659e43474d374f421929db`
开工，Owner Codex（GPT-6）；P0-EXIT / T001～T011 证据与 T011 固定审计已复核，
Planned → Ready → In Progress → Review → **Done / self_review_passed（自审，非独立审查）**。
十二套真实集成 1260 响应（旧 1140 + 联合 120）、477 事件/配对审计和全部十一条验收命令通过；
仅修正四类列表的 ASCII 排序，契约/fixture/生成物与十五迁移不变。
见 [联合矩阵与证据](docs/issues/evidence/P1-T012.md)。候选 `55e51e0` 经单独同模型自审，
`30f7e9b` 修正交接路径后 diff/链接/固定基线审计复验通过。
Phase 1 当前 **12/12 Done**，P1-EXIT 仍 Planned/unowned，未放行；仅准备
[下一会话门禁判定提示词](docs/issues/handoffs/P1-EXIT-next-session.md)。
本地提交，未推送/合并/部署，不启动 Phase 2。下方为历史执行记录。

2026-10-20 P1-T011 从干净基线 `ecacad5f47c1a0229827740e09e35238375ea4d7`
开工，Owner Codex（GPT-6），依赖证据及旧 T008 审计复核后 Planned → Ready → In Progress。
新增 [Core Events V1](api/events/README.md) / [ADR-019](docs/adr/ADR-019-core-change-events-audit.md)，
18 类来源 / 24 个实际写操作，事件/审计随业务事务提交或回滚，forward 0015（15 迁移 / 43 表）。
HTTP OpenAPI 0.11.0 与旧 fixture/生成代码不变。当前验证：1140 条真实 HTTP 响应、
391 条事件及配对审计；根六项与全部四项 smoke 均 exit 0，证据见 [T011](docs/issues/evidence/P1-T011.md)。
实现候选 `fb3d52e` 经单独同模型自审，`271ccee` 修正运行说明后 diff/固定审计复验通过；
**Done / self_review_passed（自审，非独立审查）**。Phase 1 当前 **11/12 Done**，
P1-EXIT 未放行。T012 全部依赖已复核，仅准备 [交接](docs/issues/handoffs/P1-T012-next-session.md)，
仍为 Planned/unowned，未执行。Phase 1 仅本地提交，未推送/合并/部署。
Worker 仅 probe registry；业务事件真实失败/重试/死信，无搜索/构建/发布消费者。
下方 T008 及更早段落保留当时状态，实时状态以本段与 registry 为准。

2026-10-20 P1-T008 已复核 P0-EXIT / T006 依赖和 T007 固定审计；从干净实际基线
`fde271ced6ef59fdb74fecc0a57d4685f45e1f6d` 开工，Owner Codex（GPT-6），
Planned → Ready → In Progress → Review → **Done / self_review_passed（自审，非独立审查）**。
OpenAPI 0.11.0 的
49 操作均有实现；Snippet 独立草稿/精确批准修订/归档与消费者引用校验、权限过滤位置查询，
forward 0014（14 迁移 / 42 表）、ADR-018。根六项检查、1113 条真实响应（原九套 986 保留）、
迁移/约束/server/worker smoke 均 exit 0。候选 `157993a` 经单独同模型自审，
`55654e8` 修正旧修订读取与响应元组约束后复验通过；840 历史文件、93 其他 Issue、
9 Gate 与十三旧迁移受固定基线保护。证据见 [T008](docs/issues/evidence/P1-T008.md)。
**当前 Phase 1 Done 10/12，P1-EXIT 未放行。下一候选仅准备
[P1-T011 交接](docs/issues/handoffs/P1-T011-next-session.md)，未认领/执行。**

2026-10-20 P1-T007 从干净实际基线 `c797e4c0b4809bd57286e4018199b605e3d01d21`
执行，Owner ZCode（GLM-5.3），Planned → Ready → In Progress → Review → **Done / self_review_passed（自审，非独立审查）**。
正式 OpenAPI 0.10.0（21 路径 / 39 操作）全部落地：Project 级 Asset 库（创建/列表/读取/默认
AltText、替换追加不可变版本、精确 (assetId, version) 元数据与字节读取），字节存于 S3 兼容
对象存储（本地 RustFS 固定摘要，零依赖 SigV4 客户端，server 必填配置并在 `/readyz` 报告），
对象先写入、元数据与重放记录同事务提交，存储故障 503 `STORAGE_UNAVAILABLE` 不留伪成功
元数据，提交失败删除新对象；forward 0013（13 迁移 / 39 表）、ADR-017。
九套真实集成 986 响应（含 RustFS 的 Assets 套件），根六项检查、迁移/约束/server/worker
smoke 全有 exit 0。历史 111 fixture / 264 交换 / 28 序列（纯文本追加）和十二旧迁移保留；
证据和失败修复见 [T007](docs/issues/evidence/P1-T007.md)。实现候选
`4b0db1ba40c507ee707316824d99112c461011f5` 经单独同模型自审发现并在
`6327972c1ea26548c848a53c6cb224b0ee396cb1` 修正两处缺口（显式 null 元数据、列表区域排序）
后通过；822 历史文件、93 其他 Issue、9 Gate 受固定基线审计保护。无 UI/Snippet/发布，只本地。
下一候选仅准备 [P1-T008 交接](docs/issues/handoffs/P1-T008-next-session.md)，未启动。

**（历史）Phase 1 当时已 Done 9/12：P1-T001 / T010 / T002 / T003 / T009 / T004 / T005 / T006 / T007。
P0-EXIT Done；Phase 1 门禁未放行，其他 Issue 未执行。下文保留历史交付记录。**

2026-10-20 P1-T006 从干净实际基线 `79871977db5b4468a3a373d929ca218bc312d458`
执行，Owner Codex（GPT-6），Planned → Ready → In Progress → Review → **Done / self_review_passed（自审，非独立审查）**。
正式 OpenAPI 0.9.0（17 路径 / 31 操作）全部落地：精确 Revision 创建/历史、
独立审核上下文与提交/批准/退回/Locale 归档；forward 0012（12 迁移 / 35 表）、ADR-016。
八套真实集成 886 响应，根六项检查、迁移/约束/server/worker smoke 全有 exit 0。
历史 102 fixture / 249 交换 / 28 序列和十一旧迁移保留；证据和失败修复见
[T006](docs/issues/evidence/P1-T006.md)。实现候选 `65a788d35b629cee65666750e44a437dd1800aca`
经单独同模型自审全部 40 文件与证据通过，822 历史文件、93 其他 Issue、9 Gate
受固定基线审计保护；原 16 路径合同逐字节不变。无 UI/发布服务，只本地。
下一候选仅准备 [P1-T007 交接](docs/issues/handoffs/P1-T007-next-session.md)，未启动。

**（历史）Phase 1 当时已 Done 8/12：P1-T001 / T010 / T002 / T003 / T009 / T004 / T005 / T006。**

2026-10-20 P1-T005 从干净实际基线 `7f021e78a1f24aab126a1192c3b27de67c2b211e`
执行，Owner Codex（GPT-6），Planned → Ready → In Progress → Review → **Done / self_review_passed（自审，非独立审查）**。
已实现正式 OpenAPI 0.8.0 GET/PUT draft、强条件保存、完整 412/409 冲突与精确批准比较、
Document 元数据 ETag 同事务轮换；forward 0011（11 迁移 / 32 表）保护批准基准变化和 ABA。
七套真实集成 706 响应（原六套 590 保留），根六项检查、迁移/约束/server/worker smoke
均有 exit 0；失败修复与边界见 [T005 证据](docs/issues/evidence/P1-T005.md)。无 UI/审核/发布，
仅两项 Revision 仍 501。实现候选 `5de4201ab029643457229d5f34e65c95b4ac924d` 经同模型
单独自审全部 27 文件与证据通过，固定基线审计保护 827 个历史文件、93 个其他 Issue、
全部 9 Gate、旧合同/fixture/迁移。只本地，不推送；下一候选仅准备
[P1-T006 交接](docs/issues/handoffs/P1-T006-next-session.md)，未认领/执行。

**Phase 1 — P1-T001 / P1-T010 / P1-T002 / P1-T003 / P1-T009 / P1-T004 / P1-T005 Done（7/12，均单独自审通过，非独立审查）；P0-EXIT Done，Phase 1 共用 `codex/phase-1-knowledge-core`。**

2026-10-20 P1-T004 实现候选 `b2fcdc0cf44413050f83fa72fd7f48943d79e90a` 在 Review 后单独自审通过，**Done / self_review_passed（自审，非独立审查）**。最终 590 条真实 HTTP 响应符合合同（原 494 回归保留），根 Node 57/57、Admin 3/3、Renderer 9/9、Go 测试、toolchain/lint/build/validate-contracts/codegen:check 与迁移/约束/server/worker smoke 全通过。固定实际基线审计保护 805 个历史文件、93 个其他 Issue、9 个 Gate、全部旧 fixture/协议/迁移。只本地提交，未推送/部署。下一候选仅准备 [P1-T005 交接](docs/issues/handoffs/P1-T005-next-session.md)，其依赖已满足但未认领/执行。下段保留进入 Review 时记录。

2026-10-20 本轮仅执行 P1-T004，Owner Codex（GPT-6），干净基线 `7d9e9bbd7c57daa26f5a4e846377329e2c37ca8a`；开工 P1-T009 固定基线审计 exit 0。Planned → Ready → In Progress → **Review / self_review_pending**。已实现 createDocument、listProjectDocuments、listSpaceDocuments；OpenAPI 0.8.0 正式补齐 Owner 与 Space/Collection 筛选，ADR-014、forward 0010（10 版本 / 32 表）、正式 KDoc Schema 编入二进制并复用 validator。真实创建、默认/显式空适用版本、权限过滤/Document 例外、cursor、幂等并发及晚期失败回滚已有实测；根检查、db:smoke/db:constraints/server:smoke/worker:smoke 均有 exit 0，最终差异复核与记录见 [本项证据](docs/issues/evidence/P1-T004.md)。只有四个 draft/Revision 操作仍为 501；不交付 UI/审核/发布。只本地，未推送；P1-T005 仅在完成自审后准备交接。

2026-10-20 用户授权按交接执行 P1-T009。开工工作区干净，实际基线 `f55ac41e2f89d81e7a185df61e1273f413f0613a`，P1-T003 审计 exit 0。OpenAPI 0.6.0 → 0.7.0：新增 listProjectVersions/createProjectVersion/getProjectVersion/updateProjectVersion 并实现全部四个产品版本操作（16 路径 29 操作）；forward 0009（`core_version_status` 枚举、`project_versions` 的 key/status/metadata_version 与 `UNIQUE(project_id,key)`、`project_version_create_requests` 24h 路径重放、`project_version_list_snapshots` 15 分钟快照 cursor）；ADR-013 记录版本=key+显示名+单向状态（active→maintenance→archived，直接归档允许、逆向 422、archived 冻结终态）、重名同 Project 409 `VERSION_KEY_EXISTS` 跨 Project 合法、治理为 manage_project/Project administrator、归档当前默认版本须先清除/切换默认、`updateProject` 默认值追加 archived 资格校验、默认切换不改写既有 applicability 也不轮换版本令牌。同形 404、cursor 绑定/generation 失效、幂等精确重放/换体拒绝/失败原子性、权限/并发单胜全部经真实 PostgreSQL/HTTP 验证：core:integration 494 条真实响应按正式 schema/头校验（原 424 回归保留），根六项检查、迁移/约束 smoke（9 版本 30 表）与四 smoke 通过；[本轮证据](docs/issues/evidence/P1-T009.md)。其余 7 个业务操作仍诚实 501；文档/FAQ/Site 消费默认值与 `applicableProductVersionIds` 引用校验归 P1-T004+。实现候选 `ecb8241bb343d8fbf470fd010aa11038bac10f16` 先 Review，后同模型单独自审（固定基线审计 exit 0，798 个历史文件字节保护）通过后 Done。下一候选 P1-T004（依赖 P0-EXIT / P1-T003 / P1-T009 已全部满足），仅准备[新会话提示词](docs/issues/handoffs/P1-T004-next-session.md)，不执行。变更只本地，未推送。

2026-10-19 用户授权按交接执行 P1-T002。开工工作区干净，实际基线 `f800c4689b26130cb55ceb3ee3aec389acccba9e`，P1-T010 实现审计 exit 0。OpenAPI 0.4.0 → 0.5.0：新增 getSpace/updateSpace/archiveProject/archiveSpace 并实现全部六个 Space 生命周期操作（列表/创建/详情/改名/双归档，12 路径 21 操作）；forward 0007（`spaces.metadata_version`、`space_create_requests` 含路径 Project 的 24h 原子重放、`space_list_snapshots` 权限 generation 快照 cursor）；ADR-011 记录表示/并发、显式单向归档命令（无 restore——无冻结语义，不发明）、已归档 no-op 终端冻结幂等与角色标签最高链值。归档冻结新建/编辑/后续构建，既有 Revision/Publication 不改写；权限过滤、同形 404、条件并发、cursor/重放、失败原子性与跨项目/撤销全部经真实 PostgreSQL/HTTP 验证：core:integration 309 条真实响应按正式 schema/头校验（原回归保留），根六项检查、迁移/约束 smoke 与四 smoke 通过；[本轮证据](docs/issues/evidence/P1-T002.md)。其余 9 个业务操作仍诚实 501。实现候选 `69eed8ccca7f51e30e47a6f620b06b912a0410c0` 先 Review，后同模型单独自审（固定基线审计 exit 0，781 个历史文件字节保护）通过后 Done。下一候选 P1-T003（依赖 P1-T002 已满足），仅准备[新会话提示词](docs/issues/handoffs/P1-T003-next-session.md)，不执行。变更只本地，未推送。

2026-10-19 用户确认 Document 自定义权限阻断普通成员上级继承、按文档直接授权，Project 管理员保留治理、Organization 角色不自动进入项目。P1-T010 从干净 `7a3029f641ab2ecc38dec6288dccfc8f0f255079` 恢复，Blocked → Ready → In Progress → Review → 单独自审通过 → Done（非独立审查）。已交付 ADR-010、OpenAPI 0.4.0 两个权限接口、forward 0006、真实权限合成/直接授权事务、最后合资格 Project 管理员保护、既有业务拒绝路径与权限 generation / ETag / 重放修正。212 条真实 HTTP 响应、原 107 回归、带授权存量升级、SQL/API 并发、根六项检查与四 smoke/constraints 通过；[本轮证据](docs/issues/evidence/P1-T010-implementation.md)。允许的 11 个后续业务操作仍诚实 501，不表示内容编辑、审核或发布完成。旧 Blocked/历史审计保持原字节；实现候选 `b71e1015dc38e4e5601e3e986b09a805ff082779` 先 Review 后单独自审，历史保护/契约/范围复核通过。下一候选 P1-T002，仅准备[新会话提示词](docs/issues/handoffs/P1-T002-next-session.md)，不执行。变更只本地，未推送。

以下保留早前规格复核与 P1-T001 交付记录，仅表示当时状态：

2026-10-19 用户授权按交接执行 P1-T010。开工工作区干净，实际基线 `9403c3f79495d4b69306623bdab5d5722e710d7e`，P1-T001 审计 exit 0。复核批准原型与正式契约后发现：Document 的“仅指定人员可编辑”与“只读受限”没有定义读取 / 编辑 / 审核如何覆盖上级继承，不能自行把任一解释写成实际访问规则。按交接要求暂停受影响实现，Planned → Blocked / not_started；已整理[具体场景、合成规则草案及恢复条件](docs/issues/evidence/P1-T010-permission-decision.md)，等待用户决策。只修改本项规格 / 证据与状态记录，业务代码、迁移、API、生成物及历史证据保持不变；不声明 Ready、实现完成或验收通过。下一步继续 P1-T010，不启动后续 Issue，未推送。

2026-10-19 用户授权自主选择分支方案并执行 P1-T001。选择方案 1：Phase 0 分支 `codex/p0-t001-workspace` 快进合并并推送到 main，固定基线 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`；Phase 1 建立 `codex/phase-1-knowledge-core`。P1-T001 完成真实身份/显式 Organization 与 Project 成员、四个项目 API、blank 初始化、ETag、原子幂等、快照 cursor、归档与信息隐藏；OpenAPI 0.3.0 / additive 0005 / ADR-009 同步。真实库升级/HTTP 107 响应及根检查、四 smoke/constraints 通过，先 Review，再单独自审范围/差异/证据与历史保护，通过后 Done（非独立审查）。[证据](docs/issues/evidence/P1-T001.md)。其他 Issue 未启动，P1 变更仅本地，不发布/部署；下一候选 P1-T010，只准备交接。

以下按时间倒序保留 Phase 0 历史执行记录；其中“未合并/Phase 1 未启动”等描述仅对应各次当时状态。

2026-10-19 本轮继续 P0-EXIT，经用户授权推送 main 与 `codex/p0-t001-workspace` 并跟踪 CI；Owner Codex（GPT-6），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `3606314c4241cda5f7c63efb9b6b64da5389d593`。main 保持 `6dbd7f14cbcce21b24313322013392ce800cb8ce`，未合并；工作分支首次 [CI 39216733177](https://github.com/jacktea/DocFabric/actions/runs/39216733177) 暴露 Renderer 测试依赖已有 dist（5 项失败）。只在 SSG 测试新增显式构建 normal fixture 的 before hook，修复提交 `7ba49cca99fe72c18474f2c7237c66809a0e1fb7` 本地冷输出/父 hide 环境 9/9、根 lint/test 通过，随后 [CI 39217290737](https://github.com/jacktea/DocFabric/actions/runs/39217290737) 在该精确 SHA 的 checks 与 migration-smoke 全通过。Blocked → In Progress → Review → 单独自审通过 → Done（自审，非独立审查）；P0-EXIT Done。正式契约/迁移/业务服务/Compose/workflow 未改，原证据保留；[本轮补证据](docs/issues/evidence/P0-EXIT-CI.md)与[新审计](docs/issues/evidence/P0-EXIT-CI-audit.mjs)。P1-T001 仅准备交接，不执行。

2026-10-19 本轮仅执行 P0-EXIT 本地证据复核，Owner Codex（GPT-6），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@07b11042175e6f78a7d9ffbeb36fd43562926a51`。21 项依赖 Done 的验收/Execution Record/复核证据已核对，开工 T021 审计 exit 0；Planned → Ready → In Progress → Review → 单独自审通过 → Blocked（材料自审通过，非独立审查，不表示 Gate 通过）。本轮 frozen install、六项根检查与四 Docker smoke 全 exit 0；完整持久栈及四入口启停沿用 T018/T019 实测，本轮未重启持久 Compose，[本轮审计](docs/issues/evidence/P0-EXIT-audit.mjs)保护 778 份前置文件字节、94 个 Issue、8 个其他 Gate 和 32 个 Epic。Gate 旧 MinIO 名称按 T018 已批准决定对齐 RustFS，并显式展开 PHASE-0 既有 CI 结果要求。[逐项退出证据与恢复条件](docs/issues/evidence/P0-EXIT.md)已记录：远端 CI 未运行、没有 run URL/head SHA/runner 结果，故 P0-EXIT 未放行；未推送、未远端执行、未启动 Phase 1。

2026-10-19 本轮仅执行 P0-T021（Contract Compatibility Tests），Owner Codex（GPT-6），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@e72f43fd728ba02f6e9e172bf841b5d4ce834cd4`。核对 T020 Done 与开工审计 exit 0 后 Planned → Ready → In Progress → Review → 单独自审通过 → Done（自审，非独立审查）。新增三组 Publication 内嵌正文原文/未来版本/非法 HTML 共 69 条 TS/Go validator/migrator 完整结果比较、Renderer 完整 expected 与精确依赖干扰验证、17 份正文加四种正式冲突上下文共 21 个生成 TS client / Go strict HTTP 交换；根自动发现，CI workflow/契约/生成物/迁移/Compose 字节未改。frozen install、六项根检查、四 Docker smoke 最终 exit 0（迁移 smoke 首次受应用 PGDATABASE 污染失败，显式选择临时库后通过，失败如实记录）；根 Node 56/56、Admin 3/3、Renderer 9/9、client/Go 测试通过。[证据与联合退出材料](docs/issues/evidence/P0-T021.md)。远端 CI 仍待验证，P0-EXIT 保持未放行。

2026-10-19 本轮仅执行 P0-T020（CI Baseline），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@11e63f021cc5050407e07809bf8a494037dabe03`（T019 交付提交）。T019 Done 依赖证据已复核，开工前复跑 T019 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner ZCode（GLM-5.3）。交付 [.github/workflows/ci.yml](.github/workflows/ci.yml)（`push`/`pull_request` 触发，`contents: read` 最小权限、`persist-credentials: false`、无缓存）：job `checks` 按序执行 frozen install → `toolchain:check` → `lint` → `test` → `build` → `validate-contracts` → `codegen:check`（覆盖 Go/TS test、lint/build 与 JSON Schema/OpenAPI/协议/codegen 校验，不需要 Docker）；job `migration-smoke` 同一固定工具链后运行 `pnpm db:smoke`（manifest 固定 digest 一次性 PostgreSQL 容器 = 可重现服务准备），失败步骤输出 `docker ps -a` 与残留容器日志。版本全部读取 `.go-version`/`.node-version`/`package.json#packageManager`，安装后首步 `toolchain:check` 强制一致；workflow 无 `|| true`/`continue-on-error`/`--if-present`，由固定基线审计以 Prettier YAML 往返 + 结构断言守护（[审计](docs/issues/evidence/P0-T020-audit.mjs)）。必要关联修改：`scripts/toolchain.mjs` 将 CI workflow 纳入根 lint/format 范围（新目录同步覆盖规则，9/9 工具链测试含新增回归断言），`docs/development/toolchain.md` 新增「CI 基线（P0-T020）」章节，README 修正过期 CI 表述。验证：CI 同命令序列 `install --frozen-lockfile`/六项根命令/`db:smoke` 全 exit 0（中间 lint 因文档格式漂移 exit 1 如实记录，修复后复跑通过）；[执行记录](docs/issues/evidence/P0-T020.md)。**远端 CI 从未实际运行**（仓库无 GitHub 远端授权，未 push、无远端运行记录）：本地同命令通过只证明 workflow 执行相同检查，远端结果保持待验证；CI 基线不含 db:constraints/server:smoke/worker:smoke（仍为本地验收），无生产部署与覆盖率门槛，不证明业务授权、并发或发布，P0-EXIT 未放行。

2026-10-19 本轮仅执行 P0-T019（Local Developer Workflow），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@e8e393f53191926951f8f0c58629f23a53f07c0a`（T018 交付提交）。T014～T018 Done 依赖证据已复核，开工前复跑 T018 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner ZCode（GLM-5.3）。交付根 [README § 本地开发工作流](README.md#本地开发工作流)（9 步闭环：前置工具→frozen install→Compose 三服务→版本化迁移→应用环境→四个入口 cwd/命令/端口/预期→健康与页面检查→四个 Docker smoke→停止退出与故障定位）与根级 [.env.example](.env.example)（server/worker 应用进程环境样例，与 `deploy/.env.example` 应用角色三元组逐字一致并由审计交叉断言；明确 Go 进程不解析 `.env` 须 source、`PGPORT` 须与 `POSTGRES_HOST_PORT` 一致）。实测驱动两处文档纠正：`go run` 不转发 SIGTERM（孤儿进程占用 8080 实证）→ 工作流改用 `go build -o bin/…` 二进制并记载坑位；Astro dev 仅绑定 `[::1]:4321` → 访问地址改 `localhost` 并注明 `--host` 替代。按 README 实测全部 9 步：三服务 healthy、`db:migrate` 幂等 no-op（0001–0004）、server `/healthz`/`/readyz database=up` 200 与 501/400/404 分流、SIGTERM 退出码 0、worker 领取循环启动/退出 0、Vite 5173 与 Astro 4321（localhost）HTTP 200、四个 Docker smoke 全 exit 0、`stop`/`down` 卷保留且无遗留进程（前端 dev 信号终止 143 如实记载为正常）；根六项命令全 exit 0；[执行记录](docs/issues/evidence/P0-T019.md)。工作流只验证启动/健康/页面/退出，不证明业务授权、并发、发布原子性；Admin/Renderer 仍为离线 fixture，CI 已由 T020 交付（远端待验证），P0-EXIT 未放行。

2026-10-19 本轮仅执行 P0-T018（Docker Compose），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@2ce5f3f1c3f263d74fd3a5ad47e63ea0316680d4`（T017 交付提交）。T012 Done 依赖证据已复核，开工前复跑 T017 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner ZCode（GLM-5.3）。交付 `deploy/compose.yaml`（项目 `docfabric-dev`）+ `deploy/.env.example` + `deploy/postgres/init/01-app-role.sh` + `deploy/README.md`：三服务镜像全部按 digest 固定——PostgreSQL 17.2（与 `backend/migrations/manifest.json` 同一 digest，审计交叉断言）、RustFS 1.0.3、Meilisearch v1.55.0；端口仅绑定 127.0.0.1 且可经 `deploy/.env` 覆盖；健康检查 `pg_isready` / `curl /health`；命名卷持久化，`stop`/`down` 不删数据（标记行跨 down/up 存活实测），`down -v` 仅限人工显式执行。**2026-10-19 人工决定：本地基础设施以 RustFS（S3 兼容）替代 MinIO**，S3 兼容边界不变，已同步 README/STATUS/PLAN/PHASE-0/ADR-002（保留原表述并注记）；实测 RustFS 1.0.3 控制台旗标不生效（9001 同为 S3 API），只发布 9000 并如实记录。验证：首次 up 因宿主 5432 被用户既有容器占用失败（退出码 1，未触碰该容器），按文档覆盖端口后三服务 healthy；Meilisearch 无密钥 401/带开发密钥 200、RustFS 未认证 403；`db:migrate` 恰建 0001–0004；应用角色 DML 放行、DDL 拒绝；`cmd/server`/`cmd/worker` 以同一 libpq 值连接 `/healthz`、`/readyz database=up` 200 并 SIGTERM 优雅退出 0；根六项命令（toolchain:check/lint/test/build/validate-contracts/codegen:check）全 exit 0；[执行记录](docs/issues/evidence/P0-T018.md)。Meilisearch/RustFS 应用消费方、S3 写入与搜索写入路径归 Phase 1+，P0-EXIT 未放行。

2026-10-19 本轮仅执行 P0-T017（Astro Renderer Skeleton），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@0f7c3d4f0c1743c8a2c99c409aca83ca8dfb2d89`（T016 交付提交）。T008 Done 依赖证据已复核，开工前复跑 T016 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner Codex（Gemini 3.8 Flash）。交付 `apps/site-renderer/` 独立前端子包（Astro 5.4.2 + TypeScript + Prettier，锁定依赖精确版本，并通过 `@types/js-yaml@4.0.9` 保持类型合规），遵循 ADR-005/ADR-007 严格实现渲染器隔离与纯离线静态生成（SSG）：以 `packages/publication-schema/fixtures/airplm/` 为纯离线静态输入，强校验 SVG 素材与 API payload 的 SHA-256 摘要（构建前自动同步至 `public/` 并由 Astro 拷贝至 `dist/`，产物摘要逐字节一致）；支持 normal、hide、fallback 三套包，实现 8 个静态页面完整构建；对齐选定原型 `556b55bfc8d04c4eb12c7f54b39b5832` 实现三栏式读者端布局、离线 CSS 系统与多语言切换；受控支持 KDoc Heading/Paragraph/Callout/Steps 及 Image（AltText 覆写与缺省）、SnippetRef（内联精准修订）、DocumentRef 与 ApiRef 节点；多语言未翻译页面醒目顶置回退告警 Banner 且绝不伪装已翻译；交付 9 组自动化单元/集成测试（测试 9/9 全绿）；交付自动化无头 Chrome 截图脚本生成 7 个全景场景高清截图与 report.json。逐包命令与根六项命令（toolchain:check/lint/test/build/validate-contracts/codegen:check）全部 exit 0；[执行记录](docs/issues/evidence/P0-T017.md)。渲染输入仅来自离线静态资产，绝无数据库连接，未连接草稿或最新修订，真实动态构建与发布编排归 Phase 1+，P0-EXIT 未放行。

2026-10-19 本轮仅执行 P0-T016（Admin Web Skeleton），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@cea9ee3345bbfcf542cd2988079967d3d59e26c8`（T015 交付提交）。T003 Done 依赖证据已复核，开工前复跑 T015 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner Codex（Gemini 3.8 Flash）。交付 `apps/admin-web/` 独立前端子包（React 19 + TypeScript + Vite + Tailwind CSS，锁定依赖精确版本），遵循设计冻结决定 A.1 严格实现组织级 Project Hub 与统一 Project App Shell 分离：项目内无组织切换器，顶栏仅设单一 Project Switcher（项目名称为第一视觉要素，所属组织次要展示，支持搜索过滤与星标）；组织切换与新建项目统一收敛在 Hub 主页；侧边栏仅承担导航与上下文，绝无持久创建 CTA 与 AI/实时协作占位；工作区插槽展示锁定的 `● SHELL_LOCKED` 声明及几何约束指标；封装自包含离线矢量 SVG 图标组件（40+ 路径，无外网依赖）；交付 3 组自动化测试断言导航隔离与状态矩阵不变量；交付自动化无头 Chrome 截图脚本生成 7 个全景场景高清截图与 report.json。逐包命令与根六项命令（toolchain:check/lint/test/build/validate-contracts/codegen:check）全部 exit 0；[执行记录](docs/issues/evidence/P0-T016.md)。骨架使用开发 fixture 并声明边界，后端 Core 15 操作如实保持 501，无真实数据库连接，业务编校与发布归 Phase 1+，P0-EXIT 未放行。

2026-10-18 本轮仅执行 P0-T015（Worker Skeleton），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@67b3af26bb94abac879d6c630840b783238bc09a`（T014 交付提交）。T013 Done 依赖证据已复核，开工前复跑 T014 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner ZCode（GLM-5.3）。交付 `backend/cmd/worker` + `internal/worker`（config/slog JSON 日志、Outbox 存储操作、领取循环；`FOR UPDATE SKIP LOCKED` 同事务领取/处理/落账，成功提交 `processed_at`、失败提交 `attempts+1`/`last_error`/指数退避 `available_at`，上限死信留在原地）与 forward migration `0004_outbox_worker.sql`（仅加 `outbox_events.last_error`）。投递明确为 at-least-once，不声称 exactly-once；唯一可完成类型 `outbox.probe` 无业务语义，未注册类型如实失败重试。无新 npm/Go 依赖（go.mod/go.sum/pnpm-lock 字节不变）。`pnpm worker:smoke` 在一次性 PostgreSQL 17.2 容器应用全部 4 份迁移后实测：配置诊断、不可达拒绝、门控真实库 Go worker 测试（领取/成功、重试+退避、死信、双池并发恰好一次）、双会话 psql 锁边界（锁定行跳过、回滚重投）、真实二进制成功/失败重试至死信稳定/双 worker 并发 8 事件各恰好一次/SIGTERM 优雅退出 0 且零残留连接。因迁移/manifest 变更复跑 db:smoke/db:constraints（T012 前缀显式固定为 0001–0002）/server:smoke 均 exit 0；最终六项根命令 + 四 smoke 全 exit 0；[执行记录](docs/issues/evidence/P0-T015.md)。业务 producer、搜索索引器、站点构建器与有效权限归 Phase 1+，P0-EXIT 未放行。

2026-10-18 本轮仅执行 P0-T014（Go Server Skeleton），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@3a8a0cc0dfaf04cc293f27fc20de83d6bc56e84d`（T013 交付提交）。T011/T013 Done 依赖证据已复核，开工前复跑 T013 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner ZCode（GLM-5.3）。交付 `backend/cmd/server` + `internal/server`（config 校验、slog JSON 日志、`/healthz`/`/readyz`、pgxpool 数据库连接、graceful shutdown）与 `internal/core`（绑定 T011 生成 strict interface，15 操作全部如实返回 501，不伪装业务成功；绑定错误保持生成器默认 400）。新增 Go 依赖 `github.com/jackc/pgx/v5 v5.11.0`（精确固定，npm/lockfile 字节不变）。`pnpm server:smoke` 在一次性 PostgreSQL 17.2 容器（仅 127.0.0.1 随机端口）应用全部迁移后实测：配置错误诊断 exit 1、不可达数据库 exit 1、health/readyz 200、业务 501/400 分流、真实连接存在、SIGTERM 优雅退出 0、退出后 pg_stat_activity 零残留。最终 server:smoke、根 toolchain:check/lint/test（52/52 + client TS/Go server/core 测试）/build/validate-contracts/codegen:check 全 exit 0；[执行记录](docs/issues/evidence/P0-T014.md)。业务授权、problem+json/428、事务并发与发布仍未验证，P0-EXIT 未放行。

2026-10-18 本轮仅执行 P0-T013（数据约束），cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@f2cd1bea77a3ff736b4982e19b5498044485ebd3`。T012 Done 依赖证据与交接要求已复核，开工前复跑 T012 审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner ZCode（GLM-5.3）。追加 `0003_data_constraints.sql`（不改写已交付迁移）：variant 状态精确目标 CHECK、`document_revisions`/`asset_versions` 普通 UPDATE/DELETE 拒绝、`snippet_revisions` 不可变正文/终态单向批准、Document 修订逐 `(document_id, locale)` 恰为 max+1 与 Snippet 修订 max+1/当前修订追加 locale 的单调分配触发器。`pnpm db:constraints` 在单一隔离容器对空库与 T012 升级库运行同一套正反例（归属/同 Space membership/单 Primary/可空、variant 唯一、跳号重号回填拒绝、同语句多行分配、历史篡改拒绝、状态目标、WorkingCopy 乐观并发谓词、Asset 保留、Snippet 多语言精确历史）。最终 db:constraints/db:smoke、根 toolchain:check/lint/test（52/52 + client TS/Go）/build/validate-contracts/codegen:check 全 exit 0；[执行记录](docs/issues/evidence/P0-T013.md)。有效 ACL/归档拒绝/运行时并发/持久化幂等/发布原子性仍未验证，P0-EXIT 未放行。

2026-10-18 本轮先执行 P0-T012，沿用干净的 `codex/p0-t001-workspace@e41e5b7f803834efde7c4ed6a243e891f772e378`，cwd `/Users/xiaogang/github/jacktea/DocFabric`。T010 Done 依赖与 T011 兼容证据已复核，开工前旧审计 exit 0；Planned → Ready → In Progress → Review → 自审通过 → Done，Owner Codex（GPT-6）。随后经 Gemini 4 Argon (High) 对 P0-T006～P0-T012 及 P0-T013 交接提示词完成独立复核，修正 `0001_core.sql` 中 `snippet_revisions` 主键为 `(snippet_id, revision_no, locale)`（对齐 Publication/AirPLM 同修订多语言 Snippet 契约并在真实库 smoke 补验双语同修订共存与重复拒绝）、补强 `publication-contract.mjs` 在 `fallback-to-default` 下的隐藏拒绝与宿主语言绑定校验（统一 `examples/fallback.json` 的 `targetLocale`）、补强 `api-protocol.mjs` 对 `401/403/404` 优先于缺条件头的校验，以及同步 `registry.json#scope`、`STATUS.md` 与 `toolchain.md`。[首批 PostgreSQL 迁移](backend/migrations/README.md)在真实隔离 PostgreSQL 17.2 空库按序建立 16 张核心表/3 张角色关系表与版本记录；最终 db:smoke、根 toolchain:check/lint/test（52/52 + client TS/Go）/build/validate-contracts/codegen:check 全 exit 0；[执行记录](docs/issues/evidence/P0-T012.md)。T013 约束深化与后续服务/发布尚未验证，P0-EXIT 未放行。

2026-10-18 本轮仅执行 P0-T011，实际 cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@07e5742cb1a14aae2f8c548335f1122bc743df73`。registry 依赖 T010 Done，开工前旧审计 exit 0；按 PHASE-0 顺序 Planned → Ready → In Progress，Owner Codex（GPT-6）。已完成 [可复现 Go/TS codegen spike](tools/codegen/README.md) 与全部 15 操作/158 个完整共享交换的 fixture-only HTTP 适配。本轮 frozen install、根 toolchain:check/lint/test（50/50 + client compile + Go）/真实 TS-Go build/validate-contracts/codegen:check 全部 exit 0；先 Review，再单独自审完整差异与依赖/验收/状态一致性，补强请求头/错误类型与 KDoc 引用作用域，复验通过后 Done/self_review_passed，并经后续独立复核确认。[证据](docs/issues/evidence/P0-T011.md)。无业务服务/ACL/事务并发/持久化幂等/发布原子性通过声明；P0-EXIT 未放行。

已完成全部 52 个页面/状态模板的原型评审、交互修正与 10 项核心业务规则的人工拍板确认，设计基线正式冻结（[decisions.md](docs/design/decisions.md)）。已按 `docs/plans/PHASE-0.md` 启动首项本地 workspace 初始化。

2026-10-17 已完成现有计划校准：总体阶段依赖/验收与 10 项规则归属已对齐，Phase 0 保留 9 个 Epic / 21 个 Ticket 并补齐契约承接。至当前会话已交付 KDoc、Publication、首批 OpenAPI/统一协议、codegen spike、首批 PostgreSQL Migration 及其数据约束（P0-T001～P0-T013 Done）。后续业务功能及 CI 运行证据仍未交付，未创建 GitHub Milestone / Issue。

2026-10-17 已准备 [本地任务包](docs/issues/README.md)：94 个 Issue、32 个 Epic（含 Phase 9 后置 Epic）、9 个退出门禁；52 个原型和 10 项冻结规则已有任务映射。Phase 0 的 21 项为完整执行规格，Phase 1 的 12 项为待正式契约复核的详细规格，Phase 2～8 为 outline，Phase 9 为 Deferred Epic。[P0-T001](docs/issues/phase-0/P0-T001.md) 已完成 Go/pnpm workspace 与必要目录初始化，按 Review → 自审通过 → Done 交付；基线为干净的 `main@6dbd7f14cbcce21b24313322013392ce800cb8ce`，执行分支为 `codex/p0-t001-workspace`。P0-T002～P0-T012 已完成，其余 Issue 保持 Planned，未派发给外部模型。

2026-10-17 [P0-T002](docs/issues/phase-0/P0-T002.md) 完成工具链实现与验收记录后进入 Review，再由同一模型单独自审，通过后 Done（非独立审查）。沿用干净的 `codex/p0-t001-workspace@8de5b1087159e8416cf2bbcd489f2e392dc9e46c`；Go 1.25.5、Node 24.12.0、pnpm 10.27.0、TypeScript 5.9.3 已固定。根 lint 通过、工具链测试 7/7；build/validate-contracts 显式 NOT_APPLICABLE（exit 2），业务/契约未验证。[证据](docs/issues/evidence/P0-T002.md)。

人工入口：[原型核对索引](docs/design/REVIEW-INDEX.md) · [截图画廊](docs/design/review-gallery.html) · [核对清单](docs/design/HUMAN-REVIEW-CHECKLIST.md)。

2026-10-17 [P0-T003](docs/issues/phase-0/P0-T003.md) 交付 [ADR-001～008 及十项规则关联](docs/adr/README.md)，Accepted 表示技术决策已采纳，非业务实现完成。沿用干净的 `codex/p0-t001-workspace@74f7aeced2d85cfab6eaa5e71b1d54434b2ff355`；先 Review 再由同一模型单独自审后提交 `a5f21ba7e8a8f3d03c26ed9f7fc4780ee0f4d7d2`，并经 Gemini 4 Argon (High) 独立复核修复审计脚本提交后复跑基线与 `registry.json#scope` 描述后 Done。该轮 lint 与工具链 7/7 通过，build / validate-contracts 均 exit 2（NOT_APPLICABLE）；正文/链接/差异检查通过，其他 Issue 与 Gate 未改。[证据](docs/issues/evidence/P0-T003.md)。当时优先候选 P0-T004，本会话获得其授权；P0-T016 仍未执行。

2026-10-18 本次明确授权仅执行 P0-T010，实际 cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@99ce1c311888bae1c9da0497c192e62dbac9b2fb`。T009 Done，设计/依赖/顺序复核与开工审计通过，登记 Planned → Ready → In Progress。交付 OpenAPI 0.2.0、统一 problem+json/ETag/If-Match、409/412 分流、Cursor/POST 幂等协议和完整交换验证；[本轮证据](docs/issues/evidence/P0-T010.md)。根 toolchain:check/lint/test（48/48 + Go）/真实 build/validate-contracts 全部 exit 0。先 Review，再单独自审全部差异含新文件，补强成功响应与分页顺序验证，复验通过后 Done，并经后续独立复核补强 `401/403/404` 优先于缺条件头校验。无运行服务、codegen 或 Gate 放行。

## Overall Progress

2026-10-18 本次明确授权仅执行 P0-T009。实际 cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@26a3368b1429db87e1227c3e5c69f50728eab23f`；依赖 T003/T004 Done、设计前置满足、T008 开工审计 exit 0，按推荐顺序 Planned → Ready → In Progress。已交付正式 OpenAPI 3.1、15 操作、56 条请求响应 fixture、授权/归档/状态与 T010 承接说明、真实根验证；根 frozen install/toolchain:check/lint/test（45/45 + Go）/真实 build/validate-contracts exit 0。实现后先 Review，再单独自审全部差异含新文件、范围、验收、前置证据与状态一致性；修正初始 Document 示例批准号及过期状态文字，复验通过后 Done，并经后续独立复核确认。[证据](docs/issues/evidence/P0-T009.md)；推荐下一项 T010，T010/T016/T017 保持 Planned、未认领；P0-EXIT 未放行。

2026-10-18 本次仅执行 P0-T008，Planned → Ready → In Progress → Review → 单独自审通过 → Done，并经后续独立复核确认。Owner Codex（GPT-6），实际 cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@a6c51527484f1f561491376ffc97a6626db43f0f`。实际依赖 T005/T007 均 Done，已复读修正后的前置证据，开工 T007 审计 exit 0。AirPLM 完整三包与真实资源/摘要/预期输出已交付，根 toolchain:check/lint/test（40/40 + Go）/真实 build/validate-contracts exit 0；[证据](docs/issues/evidence/P0-T008.md)。下一候选 T009（仍 Planned），T016/T017 未认领，仅准备提示词；P0-EXIT 未放行。

2026-10-18 本次仅执行 P0-T007，Planned → Ready → In Progress → Review → 单独自审通过 → Done，并经后续独立复核补强 `fallback-to-default` 隐藏拒绝与宿主语言绑定校验、统一 `examples/fallback.json` `targetLocale`；唯一 registry 依赖 T004 Done，复读其交付与 T005 修正/T006 工具链，T006 开工审计 exit 0。Owner Codex（GPT-6），实际 cwd `/Users/xiaogang/github/jacktea/DocFabric`，干净基线 `codex/p0-t001-workspace@4ed9d78859737fd427b6505909869730db2b5562`。Publication V1 Schema、四例与固定引用/Locale/导航补检已交付，根 toolchain:check/lint/test/真实 build/validate-contracts exit 0；[证据](docs/issues/evidence/P0-T007.md)。下一候选 T008（仍 Planned），仅准备交接，T009 / T016 未认领，P0-EXIT 未放行。

2026-10-18 从干净基线 `codex/p0-t001-workspace@6e5c2a6bd448ebd8d05a83373ec8faa545090b5c` 仅执行 P0-T006。开工复跑修正后 P0-T005 审计 exit 0，按依赖/推荐顺序选 T006；Planned → Ready → In Progress → Review → 单独自审通过 → Done，Owner Codex（GPT-6），并经后续独立复核确认。已交付 current version=1、TS/Go migration 边界、23 条共享用例，合法 V1 无损复制/输入隔离，不支持版本明确失败、失败正文为 null。根 lint / test（29/29 + Go）/真实 build / validate-contracts exit 0；[证据](docs/issues/evidence/P0-T006.md)。下一候选 P0-T007 仍 Planned，仅准备交接；P0-EXIT 未放行。

2026-10-17 Codex 从干净 `f7fb9b980c80c833a11cfcdfb99ec4fe5caa506d` 接手 P0-T005 评审修正：修复额外字段的 JSON Pointer 转义、Unicode/数字 token 诊断排序，保留原 46 条并新增 3 条共享反例，当前矩阵 49 条。修正前回归明确失败，修正后根 toolchain:check / lint / test（24/24 + Go）/ build / validate-contracts 及审计均 exit 0；先 Review 再由同一修正模型单独自审通过后 Done（自审，非独立审查）。正式 Schema 与可接受结构未变，其他 Issue / Gate / Epic 未变；[修正证据](docs/issues/evidence/P0-T005-review-fixes.md)。已更新 P0-T006 交接，其仍为 Planned，P0-EXIT 未放行。

2026-10-17 P0-T004 从干净 `codex/p0-t001-workspace@da62d8fe2d39cfdee70df3d94370d6ce5c9fc14b` 交付正式 KDoc V1 Schema、结构说明、最小样例及根真实校验，先 Review 再同一模型单独自审通过后提交 `952c8b8d88ac522208f1f6657d50eca8fce707ea`，并经 Gemini 4 Argon (High) 独立复核修复状态/证据文字尾差后 Done。frozen install / toolchain:check / lint / test / validate-contracts 通过，test 16/16；build 仍 NOT_APPLICABLE（exit 2），业务/TS-Go/发布未验证；其他 93 Issue、9 Gate 与 Epic 未改。[证据](docs/issues/evidence/P0-T004.md)；P0-EXIT 未放行。下一候选按实际依赖和推荐顺序选 P0-T005，仅准备交接。

2026-10-17 P0-T005 从干净 `codex/p0-t001-workspace@287b8f1571b005aec8d229eb095e5d4d5e5b555e` 交付 KDoc 共享 fixture 矩阵（minimal/help-guide/rich/invalid 四基线 + 42 个参数化正反例 + `cases.json`）、TS validator（`scripts/kdoc-validator.mjs`，Ajv strict 结构层 + oneOf 分支判别降噪 + 重复块 ID 补检）与 Go validator（`backend/internal/kdoc` + `cmd/kdocvalidate`），两端对全部 46 条矩阵结论与归一化错误逐条一致，并经 TS 测试直接比对。必要关联：`link.attrs.href` 正则改为显式 ECMA-262 空白字符类（Ajv 接受语言逐字符等价，修复 ECMA `\s` 与 Go RE2 `\s` 的 U+00A0 类分叉）、toolchain validate-contracts 接管 fixtures 并双脚本调度（含防孤儿内容）、根 build 因出现 Go 源码转为真实 `go build ./...`。toolchain:check / lint / test（node 24/24 + go test）/ build / validate-contracts 全根 exit 0。其他 93 Issue、9 Gate 与 Epic 未改。[证据](docs/issues/evidence/P0-T005.md)；P0-EXIT 未放行。实现后先 Review，再由同一模型单独自审（非独立审查）后 Done。

- [x] 产品定位：统一 Knowledge Core + 多站点发布
- [x] 核心领域模型
- [x] V1 技术方向
- [x] KDoc 核心原则
- [x] Working Copy / Revision 模型
- [x] Publication / Snapshot 模型
- [x] Search Projection 模型
- [x] OpenAPI First 原则
- [x] Master Plan
- [x] Organization / Project / Space / Site 信息架构边界确认
- [x] Project Hub 原型生成与评审（APPROVED）
- [x] Site Management 原型生成与评审（APPROVED）
- [x] Space Detail / Content Structure（APPROVED）
- [x] Space Detail / Permissions（APPROVED）
- [x] Space Detail / Settings（APPROVED）
- [x] Space Detail / Overview（APPROVED）
- [x] Document Management（APPROVED）
- [x] Document Editor V2 / Block-first（APPROVED，含少量实现时微修正）
- [x] Project Overview 最终冻结（APPROVED）
- [x] Knowledge Space Management 最终冻结（APPROVED）
- [x] Site Navigation Builder 既有稿复核（APPROVED）
- [x] V1 52 个页面/状态模板补全与原型评审（APPROVED）
- [x] Stitch Design Baseline 总体冻结（APPROVED，含导航切换收敛与 10 项业务规则拍板）
- [x] 现有计划校准：README / Master Plan / Phase 0 / ADR 索引与最终设计规则对齐
- [x] 全阶段本地 Issue 目录、依赖注册表与退出门禁
- [x] Phase 0 执行任务包与 Phase 1 详细任务规格
- [x] 52 个原型 / 10 项业务规则的任务覆盖与模型交接规则
- [x] P0-T001 workspace 与必要目录初始化（验收及自审通过；[证据](docs/issues/evidence/P0-T001.md)）
- [x] P0-T002 开发工具链与根入口（验收及自审通过；build/契约当前不适用；[证据](docs/issues/evidence/P0-T002.md)）
- [x] P0-T003 八份正式 ADR、索引与十项规则关联（验收、自审及独立复核通过；[证据](docs/issues/evidence/P0-T003.md)）
- [x] P0-T004 正式 KDoc V1 Schema、30 节点/7 Marks、结构说明、最小正反例与真实检查（自审及独立复核通过；[证据](docs/issues/evidence/P0-T004.md)）
- [x] P0-T005 KDoc 共享 fixture 矩阵、TS/Go validator 与跨端一致断言（自审通过，非独立审查；[证据](docs/issues/evidence/P0-T005.md)）
- [x] P0-T006 current-version migration 边界、TS/Go 一致的 23 条共享用例与输入保护（自审及独立复核通过；[证据](docs/issues/evidence/P0-T006.md)）
- [x] P0-T007 Publication V1 Schema、固定快照/引用/Locale/访问边界与最小正反例（自审及独立复核通过；[证据](docs/issues/evidence/P0-T007.md)）
- [x] P0-T008 AirPLM 完整三包、真实资源摘要与预期输出（自审及独立复核通过；[证据](docs/issues/evidence/P0-T008.md)）
- [x] P0-T009 正式 OpenAPI 3.1、15 操作/56 fixture、授权/状态说明与真实校验（自审及独立复核通过；[证据](docs/issues/evidence/P0-T009.md)）
- [x] P0-T010 统一 HTTP 错误/并发、Cursor/POST 幂等协议，140 个交换/22 个序列与 T009 全部示例复验（自审及独立复核通过；[证据](docs/issues/evidence/P0-T010.md)）
- [x] P0-T011 Go server/strict interface 与 TS client、15 操作/158 个完整 fixture transport 交换、可复现生成/编译（自审及独立复核通过；[证据](docs/issues/evidence/P0-T011.md)）
- [x] P0-T012 首批 PostgreSQL Migration、父计划 16 张核心表与必要角色关系、真实空库版本化执行及失败回滚（自审及独立复核通过；[证据](docs/issues/evidence/P0-T012.md)）
- [x] P0-T013 数据约束：不可变历史、修订单调分配、状态精确目标、membership/Primary/variant 唯一与 WorkingCopy 乐观并发（真实库空库/升级双路径正反例；自审通过，非独立审查；[证据](docs/issues/evidence/P0-T013.md)）
- [x] P0-T014 Go Server Skeleton：config/logging/health/数据库连接/graceful shutdown/module skeleton，生成 strict interface 对齐且业务空缺如实 501（真实容器启动/终止验收；自审通过，非独立审查；[证据](docs/issues/evidence/P0-T014.md)）
- [x] P0-T015 Worker Skeleton：Outbox 存储操作/FOR UPDATE SKIP LOCKED 领取/attempts+last_error/指数退避重试与上限死信/关停语义（真实容器启停/重试/并发验收，at-least-once；自审通过，非独立审查；[证据](docs/issues/evidence/P0-T015.md)）
- [x] Phase 0 执行
- [x] Phase 1 Knowledge Core（P1-T001～P1-T012 12/12 Done；P1-EXIT 门禁复核见 [证据](docs/issues/evidence/P1-EXIT.md)）

## Frozen Technical Direction

- Backend: Go Modular Monolith
- Admin: React + TypeScript + Vite
- Editor: Tiptap / ProseMirror
- Database: PostgreSQL
- Asset: S3 / RustFS (S3-compatible; local dev uses RustFS since 2026-10-19)
- Search: Meilisearch
- Renderer: Astro
- Background jobs: PostgreSQL Outbox + Worker
- Core document format: KDoc
- Contracts: JSON Schema + OpenAPI

## Frozen Product / Information Architecture Direction

- Organization 与 Project 是两个明确作用域。
- Project 是产品/系统级知识边界。
- 文档、FAQ、API 文档、复用内容、素材、Space、Site、Version 等均属于当前 Project。
- Project Workspace 左侧导航全部是 Project-scoped。
- Space 是内容组织边界；Site 是发布渠道；Site != Space。
- 一个 Site 可以消费多个 Space，同一个 Space 可以被多个 Site 使用。
- Help Center / Developer Portal / Internal Knowledge 是 Site Template，而不是硬编码 Site Type。
- Project Template 仅用于初始化，不形成永久 Project Type。
- Project App Shell 在 Project-level 页面中必须复用同一实现；Sidebar 只承担导航与上下文，不放持久业务创建 CTA。
- Project 内只保留 Project Switcher；组织切换与组织新建入口统一在组织级 Project Hub。
- 一个 Document 必须且只能属于一个 Space。
- 一个 Document 可属于同一 Space 下 `0..N` 个 Collection，最多有一个 Primary Collection。
- Collection 只负责 Space 内知识组织，不是权限边界，也不是 Site Navigation。
- Document Management 是 Project 范围对各 Space Document 的统一管理视图，不是独立内容仓库。
- Document Editor 默认不常驻 Space Tree；Space Content Context 是可选、可收起的导航面板。
- Document Editor 采用 block-first structured editing，不采用 toolbar-first rich text editing。
- Document editorial state 统一为：草稿 / 审核中 / 已批准 / 已归档；Publication 状态属于 Site。
- 保存 WorkingCopy 不生成 Revision；提审与批准以精确不可变 Revision 为目标，批准不自动发布。
- Snippet 引用固定精确已批准修订，升级只修改消费者草稿并重新提审；素材替换产生新 Asset 版本，Publication 保留旧版本，引用可覆写默认 AltText。
- 默认角色为管理员、编辑者、审核者、查看者；站点构建/激活/回滚归项目管理员或站点负责人。
- Audience 仅为分类，与站点鉴权分离；公开站点包含非 Public 分类需显式风险提示并由管理员确认。
- Locale 默认对缺失的目标语言已批准变体告警并隐藏，可配置显式回退且标记未翻译。
- 构建与激活默认分步；仅在构建前主动选择且无告警时可自动激活。回滚重新激活历史成功制品。
- Project / Space 归档冻结新建、编辑与新发布构建，不停用已有线上站点；归档 Space 默认从后续构建解析中排除并提示，停站需显式操作。
- 默认产品版本变更只影响后续新建文档/FAQ/站点的默认初始值，不改既有适用版本与来源规则。
- 管理搜索按 Space 权限检索全部编校状态，读者只搜索当前站点 Active Publication，两套索引与查询逻辑物理隔离。
- Analytics 口径及明细 90 天/日聚合长期保留已确认，实施归属见总体计划规则表。

详细记录见：`docs/design/decisions.md`。

## Current Prototype Review

| 范围                                             | 当前状态                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------ |
| Shell、组织/项目切换、项目入口、空间四页         | APPROVED（项目内仅保留项目切换，组织切换与新建收敛至组织项目中心） |
| 文档、FAQ、复用内容、素材、编校与冲突            | APPROVED（保存冲突采用 Stitch 原图视觉 + 本地修正版安全语义）      |
| API 管理、概览、接口、模型、安全、修订、导入     | APPROVED                                                           |
| 站点来源、导航、主题、访问、设置、发布/激活/回滚 | APPROVED                                                           |
| 帮助中心、开发者门户、内部站点与搜索             | APPROVED                                                           |
| 搜索、分析、治理、版本、成员、组织/项目设置      | APPROVED                                                           |
| 首次引导、响应式与共享空/错/加载/鉴权状态        | APPROVED                                                           |

逐页来源ID、选定截图、附带纠正及本地修正版均见原型核对索引。以下表格保留2026-10-16历史批准记录，不作为本轮下一步顺序。

## Prototype Status — Historical (2026-10-16)

| Screen                           | Status   | Notes                                                     |
| -------------------------------- | -------- | --------------------------------------------------------- |
| Project Overview                 | REVISE   | 主体方向已确定，待最终 Shell/文案一致性收敛               |
| Project Hub                      | APPROVED | Organization Scope 正式入口                               |
| Site Management                  | APPROVED | Site / Content Source / Publication 边界已冻结            |
| Knowledge Space Management       | REVISE   | 主体方向正确，仍需按最终 Shell/语义做最后收敛             |
| Space Detail / Content Structure | APPROVED | Space / Collection / Document membership 已冻结           |
| Space Detail / Permissions       | APPROVED | Project → Space → Document 权限继承边界已冻结             |
| Space Detail / Settings          | APPROVED | Space-owned settings 已冻结                               |
| Space Detail / Overview          | APPROVED | 只聚合已冻结能力，不引入新领域模型                        |
| Document Management              | APPROVED | Project-wide Document management view 已冻结              |
| Document Editor V2 / Block-first | APPROVED | 默认 Editor + Properties；Space Context 可选；block-first |
| Site Navigation Builder          | NEXT     | 下一张高风险核心原型                                      |
| Help Center                      | Pending  | 后续                                                      |
| Developer Portal                 | Pending  | 后续                                                      |

## Document Editor V2 Implementation Corrections

已批准的 Stitch 原型在实现前应用以下微修正，无需再次重做布局：

1. Audience 枚举统一为 `Public / Customer / Partner / Internal / Private`，删除原型中的 `Developer` Audience。
2. 次级 Collection membership 的危险操作应为“移除”，原型误写的“次级归属”按钮不得进入实现。
3. V1 不实现实时协同与 AI 写作；协作头像与 `AI 润色` 只视为未来占位，Phase 9 前默认隐藏或删除。
4. Collection membership 文案不得使用“同步 / 镜像 / 副本”等暗示内容复制的词。
5. GlobalTopBar 继续使用锁定的 Project App Shell；修订历史入口属于 Editor Action Bar，不在 GlobalTopBar 重复出现。

详细基准：`docs/design/screens/document-editor-v2.md`。

保存恢复/并发冲突另遵循最终决定：采用选定 Stitch 原图视觉，继承本地修正版安全语义。同文档、同批准基准比较本地缓存与服务器最新 WorkingCopy，保留/复制本地内容，重新加载前二次确认丢弃，不创建 Branch。

## Immediate Next Steps

设计审批前置已满足；本轮已取得精确候选实际远端 CI 成功结果，P0-EXIT 经单独自审已 Done。T018 已按人工决定使用 RustFS 替代 MinIO，Gate 名称已对齐。正式合同和历史证据保留；业务授权/problem+json 协议、运行时并发、真实发布编排仍属后续阶段。以下是后续路线，下一项仍需新会话授权与开工复核。

1. P0-EXIT、P1-EXIT 与 P2-EXIT 均已 **Done**；Phase 1 的 `P1-T001`～`P1-T012` 全部 **12/12 Done**（各任务原自审通过，且经 `P1-EXIT` 跨模型独立复核确认；见 [T012 证据](docs/issues/evidence/P1-T012.md) 与 [P1-EXIT 证据](docs/issues/evidence/P1-EXIT.md)）。Phase 2 的 `P2-T001`～`P2-T015` 全部 **15/15 Done / self_review_passed**；`P2-EXIT` 经 S1～S4 真实 Core 修复后于 2026-10-22 重新判定为 **Done / self_review_passed**（退出标准 1/2/3 均 Pass，[第二轮判定](docs/issues/evidence/P2-EXIT-rejudgment.md)；第一轮 Fail 保留在 [原判定](docs/issues/evidence/P2-EXIT.md)）。非阻断跟进项：S5 Locale 追加变体契约缺口；S6/D1 Space 结构页内嵌新建文档的凭证共享（归属 `P2-T004`/`P2-T015`）。Phase 2 已于 2026-10-23 按用户授权快进并推送 main 至 `f38fa43`。当前共享分支 `codex/phase-3-publishing` 的 P3-T001 已 Done / self_review_passed（1/14）。**2026-10-23 登记的用户实测反馈修复批次 [P2-T016～P2-T021](docs/issues/phase-2/README.md#p2-e05) 已于 2026-10-24 全部 Done / self_review_passed（自审（跨上下文），非独立审查；调度者模式见 Current Stage 2026-10-24 段），P3-T002 依赖满足**；**2026-10-24 登记的第二批用户实测反馈修复批次 [P2-T022～P2-T023](docs/issues/phase-2/README.md#p2-e06) 亦已于同日全部 Done / self_review_passed（同一调度者模式，见 Current Stage；本批次不 gate Phase 3）**；"评论"及飞书式菜单功能（AI/多维表格等）仍为待用户拍板的范围外项，未登记 Issue。下一执行对象为 Phase 3 剩余任务（P3-T002 起，均 outline，需先细化）。
2. 首批架构决策记录 [ADR-001～008](docs/adr/README.md)（`P0-E02`）已交付并经自审与独立复核确认，Accepted 仅表示决策采纳。
3. KDoc Schema V1、fixture/validator、current-version migration、Publication Schema V1 与完整 fixture、OpenAPI/统一协议/codegen spike、首批 PostgreSQL Migration 与数据约束（`P0-E06`）已交付；有效 ACL、归档写入拒绝与真实服务事务归 Phase 1+。
4. 完成 Go Server / Worker / Admin Web / Astro Renderer 最小骨架、Docker Compose 与 CI 契约测试（`P0-E07` ~ `P0-E09`）。
5. Phase 0 按 [P0-EXIT](docs/issues/GATES.md#p0-exit) 证据退出后，按正式契约复核 Phase 1 任务；Phase 2～8 在进入执行前细化 outline 并补齐实际验证命令。首个联合业务闭环为 Phase 1～4 的“创建内容 → 编辑保存 → 提审批准 → 构建预览 → 激活 → 读者检索”，不等同于完整 V1 发布。

## Phase Status

| Phase                          | Status      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 0 Architecture Bootstrap | Done        | P0-T001～P0-T021 Done（21/21）；P0-EXIT Done；Phase 0 已合并并推送 main                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Phase 1 Knowledge Core         | Done        | P1-T001～P1-T012 Done（12/12）；P1-EXIT Done（[证据](docs/issues/evidence/P1-EXIT.md)）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Phase 2 Editor & Admin         | Done        | 共用 codex/phase-2-editor-admin；P2-T001～P2-T015 Done（15/15）；P2-EXIT 经 S1～S4 真实 Core 修复后于 2026-10-22 重新判定 **Done / self_review_passed**（[第二轮判定](docs/issues/evidence/P2-EXIT-rejudgment.md)，[原判定](docs/issues/evidence/P2-EXIT.md)）；S5/S6 为非阻断跟进项。post-gate 修复批次 P2-E05（P2-T016～T021，用户实测反馈）已于 2026-10-24 全部 Done / self_review_passed（自审（跨上下文），非独立审查；真实 Core 服务器旅程因在案 816 行 site-table 断言冲突按"未验证"登记）；第二批 post-gate 修复批次 P2-E06（P2-T022～T023）已于 2026-10-24 全部 Done / self_review_passed（同一调度者模式；零契约改动，不 gate Phase 3） |
| Phase 3 Publishing             | In Progress | 共享 codex/phase-3-publishing；P3-T001～P3-T003 Done / self_review_passed（3/14：Site/草稿/Pin、内容来源与解析、导航 Builder）；其余 11 项 Planned，P3-EXIT 未执行                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Phase 4 Search                 | Not Started | 管理搜索依赖 Core/基础权限，读者搜索依赖 Phase 3 Active Publication                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Phase 5 FAQ                    | Not Started | 依赖编辑/编校基础、Phase 3 发布与 Phase 4 搜索                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Phase 6 Developer Portal       | Not Started | 依赖 Publication API 扩展、Phase 4 搜索及 API 原型                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Phase 7 Internal Knowledge     | Not Started | 在基础权限上增强 Team / OIDC / 私有站点与受限检索                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Phase 8 Governance             | Not Started | 依赖内容/发布/搜索/访问模型；按冻结口径验收治理与分析                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Phase 9 Collaboration & AI     | Not Started | 明确延后；V1 UI 不依赖该能力，另行制定计划                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

以上为阶段路线，尚未设定交付日期或完整 V1 发布批次；各阶段验收见 [PLAN.md](PLAN.md)与 [GATES.md](docs/issues/GATES.md)，任务状态以 [registry.json](docs/issues/registry.json) 为准。

## Risks / Watch Items

- 不要让 Tiptap JSON 直接成为永久领域格式。
- 不要把 Navigation 与 Collection Tree 合并。
- 不要让 Renderer 直接访问业务数据库。
- 读者端搜索不得索引 Draft，只消费当前 Site 的 Active Publication；管理端全状态按权检索已经确认，不得混用读者索引或泄露无权限标题/计数。
- 不要把 Site 与 Space 混为同一概念。
- 不要把 Document Management 误实现为独立于 Space 的文档仓库。
- 不要把 Collection 误实现成传统物理 Folder；多 Collection 是 membership，不是副本。
- 不要让 Document Editor 拥有一套独立内容树；可选树只能是当前 Space 的上下文导航。
- 不要把 Git/PR/CI 变成 DocFabric 的核心业务概念。
- 不要在作者操作界面暴露 AST、S3、Schema 等内部技术概念。
- 不要因为未来 AI/协同需求提前扩大 V1 Scope。
- 历史原型/自动评审记录中的 Pending 与提案仅作证据，不重开已拍板事项；实际实现仍须验证权限、并发、发布原子性、回滚、键盘焦点与响应式。
