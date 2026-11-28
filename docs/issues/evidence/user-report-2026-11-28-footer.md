# 用户直报 2026-11-28（第三批：页脚）

## 用户原话

> 底部太高了，如果设计成当前这样的，我宁愿没有底部，文章的链接也不需要在底部展示。我们先讨论下底部要放什么内容

> 1. 同意（未配置默认隐藏）2. 按后台配置的来 3. 不改契约 4. 未来优化丰富管理端配置，现在不需要

## 决策

| # | 决策 |
| --- | --- |
| 1 | `appearance.footer = null`（默认）→ **不渲染 `<footer>`** |
| 2 | 页脚内容完全按后台配置：只放 `copyright` 与作者自己的链接组，**不派生文章/FAQ/API/搜索链接，不生成技术文案** |
| 3 | **不改契约**：仍只用 `SiteAppearance.footer { copyright?, columns? }`（≤2 列 × ≤6 链接） |
| 4 | 管理端只加一个「显示站点页脚」开关 + 现有字段，不做更丰富的页脚编辑能力 |

## 实现

### 渲染端（`apps/site-renderer`）

- `src/lib/footer.ts` 重写：`resolveFooterLayout({ footer })` 只读 `appearance.footer`；
  删除了 `orderedPages` / `homeGroups` / `faqIndexRoute` / `apiIndexRoute` 派生、文档数门槛、
  模板特例、多 Locale 取最大值的全部逻辑——这些正是上一版把文章链接塞进页脚的原因。
  现在返回 `{ visible, mode, copyright, columns, inlineLinks, linkCount }`。
- 规则：版权与链接都为空 → `visible: false`；**两组都带标题**的链接组才分栏，否则所有链接拍平成一行
  （链接不因所在组缺标题被丢弃）；同目标去重；≤2 组；单行 ≤6 条。
- `src/components/Footer.astro` 重写：`visible` 为假时不输出任何 DOM；`compact` 形态为
  `版权 + 一行链接`，版权为空时显示站点名（不伪造版权文字）；`columns` 形态为 `版权 + 作者两列`。
- `src/lib/site.ts`：`footer.copyright` 不再回退为「站点名 · 内容来自当前激活发布的不可变快照」，
  空就是空——回退文案已删除。
- `src/lib/readerI18n.ts`：删除 `footer.fallbackCopyright / docsColumn / resourcesColumn / search`，
  只保留 `footer.navAria`。
- `src/styles/reader.css`：页脚重写。高度从 106.5px 降到 **47–48px**（1440）、46px（390）；
  与 `.header-inner` 同宽（1440 容器、左右 24px），基线对齐，不再 `space-between`。
- **分栏形态改为单行 flex（作者反馈"两个横框要横排、居左+居右"）**：`.footer-columns .footer-inner`
  由 `display: block`（版权在上、链接组在下，堆成两行、115px）改为
  `display: flex; justify-content: space-between`——版权居左、作者链接组居右，同一行内；
  高度 115px，链接组自身多行时右侧按列布局展开。
  实测 1440：版权 `x=24`、链接组 `x=1152` 同一 `y`；390px 下改为纵向堆叠（`flex-direction: column`），
  因为窄屏没有并排空间。

### 管理端（`apps/admin-web`）

- `SiteThemeTab.tsx`：页脚区块改为「显示站点页脚」复选框（`#appearance-footer-enabled`）。
  勾选 → 写入 `footer` 对象并预填 `© {当前年} {站点名}`（可编辑的**表单初值**，不是读者端伪造）；
  取消 → 写回 `footer: null`。区块内文案改为「1 组链接显示为一行；2 组带标题的链接显示为分栏」，
  按钮「添加页脚列」→「添加链接组」，版权占位提示改为「留空则只显示站点名」。
- `siteTheme.ts`：主题差异对比的页脚描述从「已定制 / 默认页脚」改为
  「不显示 / 有版权声明 · N 组链接」，因为 `null` 现在的含义是"没有页脚"而不是"默认页脚"。
- `p3-t042` 增加断言：`footer: null` 归一化后仍为 `null`；只有链接没有版权时保留对象。

### 脚本与测试

- `scripts/p3-t043-site-templates-e2e.mjs`：页脚编辑前先勾选开关，按钮名改为「添加链接组」。
- `src/tests/footer-layout.test.ts` 重写为 7 例：未配置不渲染、只有版权、只有链接（不伪造版权）、
  两组带标题分栏、**文章导航永不进入页脚**（回归上一版错误）、去重/上限/空标题降级、超长列表裁剪。
- `p3-t040` 的「小站 vs 大站」对照改为「未配置 → 两种规模的站点都不渲染页脚」。

## 验证

| 命令 / 检查 | 结果 |
| --- | --- |
| `pnpm --dir apps/site-renderer lint` | exit 0 |
| `pnpm --dir apps/site-renderer test` | **204/204 pass** |
| `pnpm --dir apps/site-renderer exec astro build`（fixture） | exit 0，10 pages |
| `dist/**` 抽查 | 未配置站点 0 处 `site-footer`、0 处 `footer-inline-link` |
| Playwright 实测页脚高度 | 仅版权 47 / 46px；版权+一行链接 48 / 46px；两组标题 115 / 144px（版权与链接组同排） |
| Playwright：6 页面 × 1440/768/390 × 明暗 = 36 组合 | 全量 axe **0 critical / 0 serious** |
| 5 档视口（1440/1024/768/390/320） | `docOverflow = 0` |
| `pnpm --dir apps/admin-web lint` / `test` | exit 0 / **671 pass** |

## 未验证

- 真实栈 E2E（`p3-t043`）未在本机重跑：需隔离 PostgreSQL + RustFS + Meilisearch + 真实 Core。
  已同步脚本的选择器与按钮文案（`#appearance-footer-enabled`、`添加链接组`）。
- 管理端站点预览（`PreviewReader.tsx`）不渲染页脚，本次不涉及。
- 「页脚显示范围（全站 / 仅首页）」「发布/更新时间」等更丰富的配置按决策 3、4 不做，
  需要时作为独立任务（会涉及 OpenAPI 与 Publication 契约）。
