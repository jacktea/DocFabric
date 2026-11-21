# P3-T036 — 下一会话执行提示词

> 将本文件全文作为新会话的初始提示词交给执行模型。只执行 P3-T036；不要自动启动后续批次或其他任务。

你是 DocFabric 仓库的执行模型。本会话只执行 **P3-T036「链接与摘录真实栈联合验收与数据清理演练」**；用户以本提示词授权开工。

## 一、开工前阅读与状态确认

1. 按 AGENTS.md 阅读协议加载：
   - `AGENTS.md` → `docs/README.md`
   - `docs/issues/registry.json` 中 P3-T036 条目
   - `docs/issues/phase-3/P3-T036.md`
   - `docs/issues/phase-3/README.md#p3-e09`
2. 读设计与已完成合同：
   - `docs/adr/ADR-055-author-centric-document-links-and-excerpts.md`（唯一产品依据）
   - `docs/plans/document-links-excerpts-plan.md`（§3 构建语义、§4 数据清理与部署顺序）
   - `docs/issues/evidence/P3-T032.md`、`P3-T033.md`、`P3-T034.md`、`P3-T035.md`
   - 真实栈基线：`P3-T025`（多站点全栈 E2E）、`P3-T031`（Admin/地址 E2E）、`P3-E06`（入口生命周期联合收口）；ADR-003、ADR-007、ADR-045、ADR-028/041
3. 检查 git 状态与工作树：
   - 分支 `codex/site-runtime-delivery`，基线为 P3-T035 交付提交（以 `git log` 为准）
   - 工作树应干净；如不干净先确认归属，保留他人修改，不 reset/clean
   - 不替用户推送、部署或合并；任务完成后提交代码并生成交接（用户已授权此工作流）

## 二、认领与登记

- 将 registry 中 P3-T036 从 Planned 改为 In Progress，登记 Owner `ZCode (Execution)`、基线（当前 HEAD）、开工时间。
- 只在 P3-T036 范围内工作；完成后登记 Review/Done 所需证据与 Execution Record，并报告批次状态（P3-E09 是否可收口），不自动开始新任务。

## 三、本任务范围

### 1. 真实栈准备
- 隔离 PostgreSQL（当前迁移头 `0057` / 57 迁移 / 128 表；**P3-T036 Issue 正文里的“迁移到 0056 / 127 表”是 T033 之前的旧口径，以 registry、迁移 manifest 与实际为准**）、真实 RustFS/Meilisearch（涉及搜索回归时）、真实 Core/Worker、生产 Admin 构建、单一多站点 Renderer、Chromium。
- 数据清理演练：按实施计划 §4.1 预检查 → §4.2 事务重写 → 校验 `crossSite`/`version:2` 为 0、作者文字保留 → 先在隔离库完整执行并提交，再部署新代码；开发库现有的 dry-run 不是“已清理”。
- 迁移空库与存量库各一次，记录表数/迁移计数。

### 2. 链接矩阵
- 同文档 `#blockId`：存在 → 点击滚动/高亮；删除锚点块后重新发布 → 文字 + `anchor_missing` 告警；不产生悬空锚点。
- 文档间 `documentLink`：目标在 Publication 可见集合 → 链接 + 锚点；目标不在来源/被版本排除/Locale 隐藏/无批准修订/归档/块不存在/构建者不可读 → 作者文字 + 对应告警，构建成功。
- 把目标 Space 加入来源并重新发布 → 链接出现；旧 Publication 字节不变。
- 同一文档被两个 Site 发布，各自独立解析。

### 3. 摘录矩阵
- 目标在站点来源：`documentRef` 浮层显示冻结内容 + 「打开原文」。
- 目标不在站点来源：浮层仍显示内容、无跳转，`excerpt_outside_sources` 告警。
- 目标编辑/批准/归档/撤权后重新发布：新 Publication 更新；已激活旧 Publication 不变；回滚复用历史成功 V2 制品。
- 目标无批准修订、块缺失、绑定型块（图片/Snippet/documentRef 等）：中性占位 + 对应告警，不泄露目标身份。
- 目标 Space/Document 为受限/自定义权限：未列入来源时不可用 + `excerpt_scope_restricted`；明确列入后可用；公开站点仍需 Audience 风险确认。
- 公开站点 + 非 Public Audience 摘录目标：风险报告包含目标；未确认不能激活/自动激活；显式确认后可激活。
- 摘录内容中的链接为文字；无重复 DOM ID；浮层内容不逃逸。

### 4. 浮层交互与可访问性
- 公开与受限站点各验证：hover、键盘聚焦/Enter/Space、触屏点按打开；Escape/外部点击关闭；焦点回到标记；`aria-expanded`/`aria-controls` 正确。
- 1440/390 无横向溢出；浮层不被裁剪；axe 0 违规（公开/受限、文档/FAQ 至少覆盖代表性页面）。

### 5. 发布生命周期
- 生成快照 → 构建 → 显式激活；有告警时自动激活不成立；显式确认后激活。
- V1 Publication 在新 Reader 下继续服务；新 Publication 为 V2；回滚到 V2 成功构建；历史跨站点构建不可作为回滚目标（预期失败/不可选）。
- 权限：项目管理员/站点负责人可发布；普通成员 403/只读；链接不绕过受限站点鉴权。

### 6. 数据清理与部署
- 隔离库清理 SQL 达到“`crossSite` 与 `version:2` 全 0、作者文字保留”；迁移 `0056` 已删除三张跨站点表；部署后旧 V1 站点可读、新站可发布 V2。
- 记录命令、cwd、退出码、日志与截图路径；未验证项如实登记。

### 7. 文档收口
- 目标 Issue Execution Record、`docs/issues/evidence/P3-T036.md`、P3-E09 README 状态、registry 与 STATUS 快照章节；跨站点文档已标记历史。

## 四、明确不做

- 不重写跨站点历史证据；不恢复跨站点能力。
- 不做并发压测、跨组织压测或生产迁移演练。
- 不扩展 FAQ/Snippet 摘录、素材/Snippet 冻结、递归摘录。
- 不改 Core/Worker/Admin/Reader 的产品行为；发现缺陷先记录并报告，不在本任务夹带功能扩展（允许修复验收中暴露的明确回归，需在 evidence 说明）。

## 五、当前基线事实（T035 交付后）

- OpenAPI `0.77.0` / 189 操作 / 599 cases / 1339 protocol；迁移 `0057` / 57 迁移 / 128 表；KDoc V1-only；Publication V2 `excerpts[]`（`sourceBlockId`、`sourceLocale`、`available`、可用时 `target`）。
- 共享渲染器（`packages/kdoc-renderer`）：`resolveExcerpt`、V2 标记/浮层、`attachExcerptPopovers`、`emitIds`/`emitBlockIds`/`suppressLinks`、`blockHref` 返回 `undefined` 的锚点降级。Admin 站点预览已改为消费共享渲染（保留 T034 的 React 交互）。
- Reader（`apps/site-renderer`）：接受 V1/V2 manifest；`lib/loader.ts` 校验 `excerpts[]` 闭合；离线 V2 fixture `packages/publication-schema/fixtures/airplm/reader-v2.json`；`/_docfabric/follow|arrive` 已删除（通用 404），`_gateway`/受限登录/多站点解析/mountPrefix 保留。
- 开发库可能仍有 T032 dry-run 的 6 行 `crossSite`/`version:2` 内容；T032 只做了 ROLLBACK，不得当作已清理。
- 搜索索引不单独索引摘录；Analytics 归属来源页面。
- 已知未做：真实浏览器 1440/390、axe、真实栈构建/激活/回滚、数据清理落盘、V1 站点升级演练——全部归本任务。

## 六、验证命令（按实际工具链与 cwd 登记）

- 真实栈：`node scripts/p3-t036-links-excerpts-e2e.mjs`（建议按 P3-T025/T031 脚本结构新建，证据目录参数化）
- `pnpm core:integration`、`pnpm validate-contracts`、`pnpm codegen:check`
- `pnpm --dir apps/admin-web lint test build`、`pnpm --dir apps/site-renderer lint test build`、`pnpm --dir packages/kdoc-renderer test`
- 清理演练：隔离库按实施计划 §4.1–§4.2 执行；迁移空库/存量库各一次
- Go 版本必须用 `/Users/xiaogang/.go/go1.25.5/bin` 置前；默认 PATH 的 go1.26.10 会被 `toolchain:check` 拒绝。

## 七、交付与报告

- 更新 P3-T036 Execution Record、`docs/issues/evidence/P3-T036.md`、registry 状态、Phase 3 README、DEPENDENCIES 与 STATUS 快照章节（只改快照段落）。
- 报告实际工作目录、命令、退出码、结果、未通过项与证据路径；工具缺失/环境不可用记为未验证，不写“通过”。
- 完成后标记 Review，复核 Scope/Acceptance/Non-goals 与依赖；无第二执行者时注明“自审”。
- 任务完成后提交所有代码/文档（默认不 push）并生成下一任务交接（如 P3-E09 已满足收口条件，则生成批次收口提示词；否则生成剩余的后续任务提示词）；最后报告结果与下一条可执行任务/批次状态，等待用户调度，不自动开工。
