# 管理端 UI 改造验收矩阵

2026-11-17 · 全部待实施/待验证。本表补充[既有状态矩阵](STATE-ACCEPTANCE-MATRIX.md)，不覆盖旧业务断言。模块任务完成适用项，T067 在冻结候选上联合复验。历史截图/fixture 仅作对照，不记本轮通过。

| ID | 验收 | 必须观测的结果/证据 | 责任 |
| --- | --- | --- | --- |
| U01 | 工具链/依赖/构建 | stable 精确版本、peer/engines、唯一 React、冻结安装、clean 首次 test/build、CI checks 顺序、生产产物；CLI 与组件来源独立记录 | T053/054/066/067 |
| U02 | 主题与视觉 | pine/slate/warm/midnight 和 system；切换/刷新/Portal/Toast 同步；颜色/密度/字号统一；正文/预览主题隔离；前后截图和可计算样式 | T054–067 |
| U03 | 常规异步状态 | loading/empty/no-results/error/retry、disabled/readOnly/submitting、重复点击、取消、失序响应、切项目卸载；失败不假成功、不丢输入 | 各模块 |
| U04 | 表单/并发 | 标签/错误关联、dirty/cancel/提交、422/409/412/428 等现有合同适用状态、幂等重放、断网、明确丢弃确认、焦点到错误 | T056–065 |
| U05 | 可访问性 | 完整键盘旅程、焦点环/Tab/Esc/返回焦点、嵌套 Portal/scroll lock、axe 扫描、必要屏幕阅读器 smoke；新回归不能仅凭截图判通过 | T055–067 |
| U06 | 响应式/浏览器 | Chromium 全模块；Firefox/WebKit 覆盖登录、嵌套弹层、列表表单、中文编辑/冲突、发布确认代表链；1440/1024/768/390px；短标签不竖排、表格可读、触屏目标 | T054–067 |
| U07 | 权限与范围 | 四角色/组织与项目交叉角色、撤权/过期/跨项目、隐藏标题计数掩码、只读/归档、最后管理员；真实 Core 返回和 DOM 双重观测 | 各业务模块 |
| U08 | 发布与不可变性 | WorkingCopy/Revision、固定 Snippet/Asset/API 修订、归档、风险确认、精确 build 激活/失败/历史回滚；对照 Active Publication/build/manifest 不被非发布操作改变 | T060–065/067 |
| U09 | 编辑器与内容 | KDoc V1/V2、块 ID/occurrence、跨站/站内/章节引用、IME/selection/undo/redo、TOC、表格/图片/附件、三编辑器保存冲突；四表面正文一致 | T053/054/063–065/067 |
| U10 | 复用与清退 | 组件与模式展示页；清单全覆盖；旧包装/样式兼容层零剩余；原生例外有理由；禁止业务直连 Radix 和重复控件样式的真实 lint 约束 | T055/056/066/067 |
| U11 | 性能与网络 | 同环境同数据 baseline vs final；构建 JS/CSS gzip、关键页/编辑器加载与交互至少五次中位数、素材按需请求；超过 Spec 触发阈值有定位和评审结论 | T053/054/061/062/066/067 |
| U12 | 证据与退出 | cwd/命令/退出码/版本/候选 SHA、真实服务/测试数据、截图与 API 观测、已知失败/未验证、Review→自审→Done、清退清单、可回退本地提交 | 全部 |

## 场景组和覆盖要求

1. **入口**：登录/强制改密/组织选择→Hub→Project→顶部搜索→结果导航，保持打开搜索前草稿；含 session 失效、无权与移动抽屉。
2. **设置与权限**：组织和空间资料条件写、版本默认值、团队/继承权限、最后管理员、归档前后线上制品；复用 S01–S05/O01–O03 等既有证据结构。
3. **内容**：Document/FAQ/Snippet 列表→创建→编辑→冲突恢复→精确修订审核；Snippet 显式升级与 Asset 旧版本保持。
4. **素材与 API**：素材列表不提前拉原件、上传/失败/替换/精确预览；API 导入有效/警告/无效、Schema 循环/引用、精确 DefinitionRevision 阅读。
5. **发布**：来源→预检→构建→精确激活→历史回滚；公开风险确认、缺 Locale、过期预览、权限/失败；真实 Core/Worker 与制品指针对照。
6. **治理分析**：授权过滤、日期区间与 UTC 业务日、零分母/空数据、详情发起复核不自动改状态；沿用既定统计口径。

各模块保存四主题代表页面截图，Chromium 覆盖全部适用状态与四宽度；Firefox/WebKit 按上述代表链实测，不要求所有状态做主题×浏览器×宽度笛卡尔积，但必须列明未覆盖组合与选择理由。最新浏览器环境不足不得记通过；最低浏览器支持范围由 T053 依据 Tailwind/Vite 要求写入开发文档。

## 分层验证策略（自 P2-T058 起执行）

为避免在纯 UI 模块迁移中重复执行跨端全量校验造成高耗时，自 `P2-T058` 起将验证拆分为三层，不再要求每个业务模块任务重复全域门槛：

1. **Tier 1 — 常规模块迁移（`P2-T058`～`P2-T062`）**：
   - **代码与构建**：仅执行受影响前端包校验（如 `pnpm --filter @docfabric/ui --filter @docfabric/admin-web lint`、`test`、`build` 及 `check-ui-boundaries.mjs`）。若未改动 `package.json`、`pnpm-lock.yaml`、`api/`、`backend/`、`packages/kdoc-*`、`apps/site-renderer` 或根脚本，**不执行** `detached worktree` 干净重装、`pnpm peers check`、`go test/vet/build`、`validate-contracts`、`codegen:check` 与 `kdoc-render-consistency.mjs`。
   - **浏览器与真机**：仅使用 **Chromium** 运行**本模块核心链路**的真机或既定回归脚本（覆盖本模块主要页面/弹层、表单错误/并发保留、权限/撤权、键盘 Esc 焦点恢复、`@axe-core/playwright` 扫描及 `1440px`/`390px` 零溢出）；对默认/暗色（`pine`/`midnight`）抽检代表页即可，**不要求**每任务跑全四主题 × 四宽度 × WebKit，**不再**重复探测已知受沙箱阻塞的 Firefox，**不重跑**非本模块历史回归脚本。
2. **Tier 2 — 高风险/跨包模块（`P2-T063`、`P2-T064`、`P2-T065`）**：
   - 在 Tier 1 基础上叠加领域关键校验：`P2-T063` 必测发布/回滚指针对照与 Preview 样式隔离；`P2-T064` 因涉及 `packages/kdoc-editor` 共享包，必跑 `@docfabric/kdoc-*` + `admin-web` 构建与测试、`kdoc-render-consistency.mjs`、中文 IME/ProseMirror 选区/undo-redo 真机链及 **WebKit** 代表链；`P2-T065` 必测精确 Revision 审核/冲突恢复/双栏 diff 及 KDoc 四表面一致。未改依赖/契约/Go 时同样免跑 `detached worktree` 重装与 Go/契约全量测试。
3. **Tier 3 — 关键收敛关口（`P2-T066`、`P2-T067`）**：
   - **`P2-T066`（静态清退关口）**：集中执行完整根六项、`pnpm peers check`、唯一 `react` 审计、全量 `admin-ui-migration-inventory.json` 清退与白名单检查。
   - **`P2-T067`（最终联合验收关口）**：在最终冻结候选 SHA 上一次性执行 `detached worktree` 干净 `pnpm install --frozen-lockfile`、完整根六项、`db:smoke`、`db:constraints`、`core:integration`、U11 性能/Bundle 基线对照、全模块串联真机与跨浏览器矩阵（Chromium 全量 + WebKit 代表链 + Firefox 环境结论）。

> 模块任务中按上述分层跳过的全局校验（如 U01 clean worktree、WebKit、Go/契约校验等），必须在证据与交接中显式标注 `DEFERRED_TO_T066` 或 `DEFERRED_TO_T067`（而非伪标 PASS）。

可访问性目标沿用可见焦点/可读对比/标签与错误关联；axe 无严重/致命新增问题，并人工完成键盘/读屏代表旅程。自动检查通过不等于完整 WCAG 认证。mock 可用于错误与响应竞态注入，但授权、持久化、发布原子性必须真实链路验证。

已知 V1 readiness 缺口继续记录，不以技术栈升级自动结案。若缺口与本次迁移验收交叉，明确阻塞条目及需独立修复的归属，不把未验证填成 PASS。
