# 交接 — 下一任务 P8-T024（前 6 大巨型单体组件拆分、三套 Markdown 序列化器收口、空壳包处置与旧 Hash/硬编码清理）

- 交接生成时间：2026-12-13
- 交接来源：[P8-T021](../phase-8/P8-T021.md) 收口（Done / `self_review_passed`）
- 下一任务：[P8-T024](../phase-8/P8-T024.md)（Wave 5 / [P8-E09](../phase-8/README.md#p8-e09)，当前 `Planned` / `outline`，**未开工**）
- 当前分支：`codex/perf-bugfix`（本地，未 push、未合并 `main`）

## 1. 当前进度摘要

- Wave 0～4 与 Wave 5 的 `P8-T025` 已全部 Done 并合入；仅余 `P8-T024` 与 `P8-T026`。
- `admin-web` 已完成请求层、服务端分页、编辑器热路径、轮询/SSE/Blob/吞错、路由拆包 + Fixture 动态剥离 + DataTable 行级 memo + 树虚拟滚动（首屏 338.9KB raw / 107.8KB gzip）。
- 六个巨型组件仍在：`DocumentEditor.tsx`（约 6,803 行）、`AssetManagementView.tsx`（约 3,623）、`FaqEditorView.tsx`（约 3,470）、`SiteThemeTab.tsx`（约 3,050）、`MembersPermissionsView.tsx`（约 2,743）、`OrganizationNotificationsView.tsx`（约 2,320）。
- 两套 KDoc→Markdown 序列化器仍在：`packages/kdoc-renderer/src/markdown.ts`（约 1,054 行）与 `packages/kdoc-diff/src/core/kdocToMarkdown.ts`（约 1,075 行）；`packages/kdoc-markdown`、`packages/site-sdk`、`packages/theme-default` 仍是空壳/占位。
- 共享源码断言测试大量引用上述文件名；拆分时必须一次性同步测试路径，避免多代理并行改同一批测试。

## 2. 下一任务的目标与拆分建议

规格以 [P8-T024.md](../phase-8/P8-T024.md) 为准，开工时把 Specification 从 `outline` 升为 `execution`。

- **切片 A（组件拆分）**：按职责子域/Tab/Dialog/Hook 拆分 6 个文件，不改变外部 props 接口与行为；优先从 `DocumentEditor` 的右侧面板/工具栏/批注/冲突弹窗/hooks 与 `OrganizationNotificationsView` 的订阅/投递/Tab 开始；每拆一个组件立即提交。
- **切片 B（Markdown/包/遗留清理）**：抽取 `kdoc-renderer` 与 `kdoc-diff` 的重复序列化到唯一共享模块（与后端 `transfer/markdown` 对齐边界）；处置三个空壳包；清理 `WorkspaceSlot`/`ProjectOverviewView`/`SpacePermissionsTab`/`SnippetManagementView` 的旧 `/project/${name.toLowerCase()}` Hash 路径、假团队/假人名与 `DISPLAY_LOCALE="zh-CN"` 硬编码，改用真实启用语种与动态成员目录。
- 两切片文件域基本不重叠；若并行执行，A 统一更新被拆文件的共享测试，B 更新清理点相关测试；UI inventory 由主 agent 最终合并去重。

## 3. 非目标与边界

- 不改后端业务接口/OpenAPI、KDoc V1 Schema 语义、冻结产品语义与视觉规范。
- `packages/site-sdk` 若留作 v1.2 占位，仅完善目录边界说明，不提前实现 v1.2 功能。
- 只做本地提交；严禁 push、合并 `main`。按切片提交，避免外部清理丢工。

## 4. 环境与常用命令

- 根目录 `pnpm test` / `pnpm lint` / `pnpm build`；Go 命令带 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`，Go 测试 cwd 为 `backend`。
- `pnpm lint` 含 prettier + `tsc --noEmit` + UI 边界（新 TSX 必须登记 `docs/design/admin-ui-migration-inventory.json`）+ 卫生守卫；改完先格式化。
- 测试使用 `node --experimental-strip-types --test src/tests/*.test.ts`。
- 不要删除开发栈 `docfabric-dev-*` 与其他项目栈；新 worktree 放在 `/Users/xiaogang/github/jacktea/DocFabric-wt/`。

## 5. 可直接复制的下一会话启动提示词

```text
在 DocFabric 仓库分支 codex/perf-bugfix 上执行 P8-T024（拆分 6 个巨型组件、收口两套 KDoc→Markdown 序列化器、处置空壳包、清理旧 Hash 路径/假团队/假人名/zh-CN 硬编码）。

先读：AGENTS.md → docs/README.md → docs/issues/registry.json 中 P8-T024 条目 → docs/issues/phase-8/P8-T024.md → 本交接文件 → docs/issues/evidence/P8-T021.md。

要求：
1. 开工前把 P8-T024.md 的 Specification 从 outline 升为 execution，在 registry.json 登记 Owner、In Progress 与基线提交；清点 Issue 引用行号。
2. 先拆 DocumentEditor 与 OrganizationNotificationsView（最大且测试引用最多），逐组件提交；再拆 AssetManagementView/FaqEditorView/SiteThemeTab/MembersPermissionsView。保持外部 props 接口与行为不变，同步更新共享源码断言测试与 UI inventory。
3. 收口 kdoc-renderer/kdoc-diff 的重复 Markdown 序列化到唯一共享实现，callout/details/tabs/steps/underline 语法一致并有单测对齐；明确 kdoc-markdown/site-sdk/theme-default 三个占位包的处置。
4. 清理 admin-web 旧 /project/${name.toLowerCase()} Hash 路径、假团队/假人名、DISPLAY_LOCALE="zh-CN" 硬编码（改用真实启用语种/动态成员目录），删除无效占位组件。
5. 不改后端接口/OpenAPI/KDoc Schema/视觉规范；跑 pnpm test、pnpm lint、pnpm build；完成后自审并注明「自审」，写 evidence、填 Execution Record、同步 registry/STATUS/phase README，并为 P8-T026 生成收口交接。只做本地提交，严禁 push 或合并 main。
```
