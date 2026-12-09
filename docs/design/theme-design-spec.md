# 主题设计规范（颜色 / Color）

| | |
| --- | --- |
| 状态 | living（资产盘点规范，不含行为语义；产品语义仍以 `decisions.md` 冻结基线为准） |
| 整理依据 | AirEdge《颜色/Color》设计规范的分组与色阶语义（品牌色 / 中性色 / 功能色 / 其他色；-6 常规、-5 悬浮、-7 点击、-4 特殊场景、-3 一般禁用、-2 文字禁用、-1 浅色·白底悬浮） |
| 整理日期 | 2026-12-09（值取自 main @ `e7f8e227` 工作树源码） |
| 性质 | **仅盘点与对照，未修改任何代码。** 与 AirEdge 规范的结构差异见 §8，如需对齐属后续候选任务 |

---

## 1. 系统色彩架构总览

DocFabric 的色彩资产分三层，彼此通过 CSS 变量桥接、作用域严格隔离（`--console-*` 与 `--kdoc-*` / `--reader-*` / `--preview-*` 互不渗透，见 `packages/ui/src/styles/tokens.css` 头注）：

| 层 | 作用域 | Token 前缀 | 定义源 |
| --- | --- | --- | --- |
| **控制台主题**（Console） | 管理端 / 工作台 chrome、按钮、表单、弹窗 | `--console-*` → shadcn 语义（`--primary`、`--border`…） | `packages/ui/src/styles/tokens.css` + `packages/ui/src/theme/consoleThemes.ts` |
| **站点主题**（Site/Reader） | 读者端站点皮肤，8 token 封闭集（P3-T004 冻结，无自定义 CSS 逃生口） | `--reader-*` | `apps/admin-web/src/components/sites/siteTheme.ts`（管理面镜像）、`apps/site-renderer/src/lib/site.ts`（发布侧）、`backend/internal/core/site_theme.go`（权威预设） |
| **内容渲染语义色**（KDoc） | 文档正文块语义（引用、callout、代码、高亮） | `--kdoc-*`、`--kdoc-editor-*` | `packages/kdoc-renderer/src/styles.css`、`packages/kdoc-editor/src/core/theme.css` |

桥接方向：控制台 → 编辑器（`--kdoc-editor-*` 取 `--console-*`）；发布主题 → 渲染器（`--kdoc-*` 取 `--reader-*`，编辑器/预览取 `--preview-*`，无宿主时用冻结默认值）。

控制台共 **4 套主题**（等价于 PDF「主题色-天青 / 法翠 / 群青」的多主题机制）：

| ID | 名称 | 明暗 | Accent（品牌常规色） |
| --- | --- | --- | --- |
| `pine` | 深松绿 | light（默认） | `#1A5E48` |
| `slate` | 青黛石板 | light | `#2563EB` |
| `warm` | 暖纸墨韵 | light | `#9A4824` |
| `midnight` | 深邃松夜 | dark | `#4AC191` |

---

## 2. 品牌色 Brand Color

### 2.1 控制台品牌色（按 PDF 色阶语义对位）

系统不设完整七阶，品牌色由 4 个 token 承担。以 `pine` 为基线（其余主题同构，全值见 §7）：

| PDF 色阶语义 | 系统 Token | pine 值 | 说明 |
| --- | --- | --- | --- |
| -6 常规 | `--console-accent`（→ `--primary`） | `#1A5E48` | 主按钮、选中态、焦点环 |
| -5 悬浮 / -7 点击 | `--console-accent-strong`（→ `--primary-hover`） | `#124836` | 主按钮 hover 即加深到此色；无独立"悬浮/点击"两阶（点击态靠 `active` 压暗与焦点环表达） |
| 纯色上文字 | `--console-on-accent`（→ `--primary-foreground`） | `#FFFFFF` | accent 实底上的前景 |
| -1 浅色·白底悬浮 | `--console-selected` + `--console-selection-line` | `#E1EFE7` / `#B9D7C6` | 品牌浅色填充 + 品牌浅色描边（列表选中、导航选中） |
| -3 一般禁用 | 无独立色阶 | — | 统一用 `disabled:opacity-50`（`packages/ui/src/components/button.tsx`） |
| -2 文字禁用 / -4 特殊场景 | 无独立色阶 | — | 未设 |

### 2.2 站点品牌色（brandPrimary，读者端）

8 token 封闭集中的 `brandPrimary`，五套站点模板预设（后端 `site_theme.go` 为权威；管理面 `siteTheme.ts` 与发布面 `site.ts` 为镜像）：

| 模板 | Light 品牌色 | Dark 品牌色 |
| --- | --- | --- |
| help-center 帮助中心 | `#2563EB` | `#60A5FA` |
| developer-portal 开发者门户 | `#0F766E` | `#2DD4BF` |
| internal-knowledge 内部知识库 | `#4338CA` | `#818CF8` |
| partner-portal 合作伙伴门户 | `#15614B` | `#34D399` |
| blank 极简空白 | `#111827` | `#F4F4F5` |

预设中 `bodyLink` 存空值，运行时按 **follow-brand 规则**解析为 `brandPrimary`（`effectiveThemeTokens`）。自定义覆盖的品牌色在深色模式下由 `ensureDarkContrast` 确定性插值抬升至 ≥4.5:1 对比度（见 §6.3）。

### 2.3 导航色（PDF Brand2-1 `#303E47` 对位）

系统无固定深色导航条：侧栏底色走主题化 `--console-sidebar`（pine `#EAEFEC` 浅底深字；midnight `#141A17` 深底浅字），导航文字用 `--console-ink`。**与 PDF 的固定深色导航（Brand2-1）是结构性差异**。

---

## 3. 中性色 Neutral Color

### 3.1 边框 Border（PDF 边框 N4/N3/N2 对位）

| PDF 语义 | 系统 Token | pine | slate | warm | midnight(dark) |
| --- | --- | --- | --- | --- | --- |
| 边框-按钮 / 通用线 | `--console-line`（→ `--border`） | `#DBE2DD` | `#DAE1EB` | `#E0DAD0` | `#2E3A34` |
| 输入框 / 控件描边 | `--console-control-line`（→ `--input`） | `#BDCCC3` | `#BAC6D6` | `#C4BCAF` | `#42544B` |
| 浅 / 禁用 | 无独立色 | — | — | — | — |

### 3.2 填充 Fill（PDF 填充 N7/N5/N3/N2/N1 对位）

| PDF 语义 | 系统 Token | pine | slate | warm | midnight(dark) |
| --- | --- | --- | --- | --- | --- |
| 页面底层背景 | `--console-canvas`（→ `--background`） | `#F4F6F4` | `#F4F6F9` | `#F6F4EF` | `#101513` |
| 侧栏 / 容器背景 | `--console-sidebar`（→ `--muted`） | `#EAEFEC` | `#EBEFF5` | `#EEEAE2` | `#141A17` |
| 条目 / 图标悬浮背景 | `--console-hover`（→ `--secondary`） | `#EEF2EF` | `#EEF2F8` | `#F1EDE5` | `#202925` |
| 品牌浅色填充 | `--console-selected`（→ `--accent`） | `#E1EFE7` | `#E4EEFE` | `#F5E9E0` | `#193A2D` |
| 卡片 / 弹层表面 | `--console-surface`（→ `--surface`/`--card`） | `#FFFFFF` | `#FFFFFF` | `#FFFDFA` | `#181F1C` |

### 3.3 文字 Text（PDF 文字 N8/N7/N6/N5/N0 对位）

| PDF 语义 | 系统 Token | pine | slate | warm | midnight(dark) |
| --- | --- | --- | --- | --- | --- |
| N8 强调 / 正文标题 | `--console-ink`（→ `--foreground`） | `#1A2821` | `#162030` | `#26211C` | `#EBF2EE` |
| N7 次强调 | `--console-secondary`（→ `--secondary-foreground`） | `#394B41` | `#3A485E` | `#4D453C` | `#BDCCC4` |
| N6 次要 / N5 置灰 | `--console-muted`（→ `--muted-foreground`） | `#516459` | `#54637A` | `#695F54` | `#8D9F95` |
| N0 纯白文字 | `--console-on-accent` | `#FFFFFF` | `#FFFFFF` | `#FFFFFF` | `#0E1612`（深底上翻转为深字） |

> 注：PDF 中性色为固定灰阶（N0–N8），系统中性色**带主题色调**（pine 微绿、warm 微暖），是"主题化中性色"而非纯灰阶——这是与 AirEdge 规范的又一结构差异。

---

## 4. 功能色 Functional Color

### 4.1 状态色（success / warning / destructive / info）

系统采用 **5-token 结构**（实底 / 实底前景 / 浅底 / 浅底文字 / 浅底描边），对应 PDF 七阶中的「-6 常规」与「-1 浅色」两档合并表达；无独立悬浮/点击阶（按钮悬浮用 `hover:bg-*/90` 透明度近似）。状态色**不随控制台主题变化**，仅随明暗模式切换。

**Light（四套 light 主题共用）**：

| 语义 | 实底 | 实底前景 | 浅底 | 浅底文字 | 浅底描边 |
| --- | --- | --- | --- | --- | --- |
| success 成功 | `#15803D` | `#FFFFFF` | `#ECFDF5` | `#065F46` | `#A7F3D0` |
| warning 提示 | `#B45309` | `#FFFFFF` | `#FFFBEB` | `#92400E` | `#FDE68A` |
| destructive 错误 | `#DC2626` | `#FFFFFF` | `#FEF2F2` | `#991B1B` | `#FECACA` |
| info 链接/信息 | `#1D4ED8` | `#FFFFFF` | `#EFF6FF` | `#1E40AF` | `#BFDBFE` |

**Dark**：

| 语义 | 实底 | 实底前景 | 浅底 | 浅底文字 | 浅底描边 |
| --- | --- | --- | --- | --- | --- |
| success | `#34D399` | `#071C10` | `#132B20` | `#86EFAC` | `#166534` |
| warning | `#F59E0B` | `#1C1404` | `#2E220D` | `#FDE68A` | `#92400E` |
| destructive | `#DC2626` | `#FFFFFF` | `#36171A` | `#FECACA` | `#7F1D1D` |
| info | `#38BDF8` | `#082032` | `#112636` | `#BAE6FD` | `#1E40AF` |

对位 PDF：success↔Green 系、warning↔Orange 系（系统取 amber-700 深档 `#B45309`，保证浅底 AA）、destructive↔Red 系、info↔Blue 系。系统 warning 的「常规」实底比 PDF Orange-6 `#FF7D00` 深得多，属**对比度优先**的刻意选择（tokens.css 注：状态色按 WCAG AA ≥4.5:1 校准）。

### 4.2 链接色（PDF Link 蓝系对位）

系统链接色**不固定为蓝**，跟随主题品牌：

| 层 | Token | 取值 |
| --- | --- | --- |
| 控制台 | 链接 = primary / `--console-accent-strong` | pine `#124836`（编辑器内 `--kdoc-editor-link` 同源） |
| 读者端 | `bodyLink`（→ `--reader-link` / `--reader-brand-ink`） | 预设跟随 brandPrimary；`--reader-brand-ink` 为「品牌色文字可读版」 |
| KDoc 渲染默认 | `--kdoc-link` | `#5945D4`（无宿主时的冻结缺省） |

### 4.3 内容 Callout 语义色（KDoc 正文，`kdoc-renderer`）

| Callout | Accent | 浅底 |
| --- | --- | --- |
| info | `#2563EB` | `#EFF6FF` |
| tip | `#047857` | `#ECFDF5` |
| warning | `#B45309`（读者端 `--reader-warn-border` 缺省 `#D97706`） | `#FFFBEB` |
| danger | `#B91C1C` | `#FEF2F2` |

附注（源内注释）：callout 标题直接用 accent 色且 13px 加粗，须 ≥4.5:1；amber/emerald/red-600 在各自浅底仅 3.07/3.58/4.41:1，故统一下沉到 -700 档（4.84/5.21/5.91:1）。

### 4.4 读者端警示三件套（`reader.css`）

| 模式 | bg | border | text |
| --- | --- | --- | --- |
| light | `#FFFBEB` | `#D97706` | `#92400E` |
| dark | `rgba(245,158,11,0.14)` | `#FBBF24` | `#FDE68A` |

---

## 5. 其他色 Other Color

### 5.1 辅助色（PDF Yellow 系对位）

系统**无独立黄色辅助色阶**。最近似的固定值：

| 用途 | Token | 值 |
| --- | --- | --- |
| 高亮标记（mark） | `--kdoc-mark-bg` / `--kdoc-mark-text` | `#FEF08A` / `#111827` |
| 语法高亮数字 | `--kdoc-tok-num` | `#B45309` |
| 复制成功反馈 | `--kdoc-code-copied-fg` | `#047857` |

### 5.2 主题色机制（PDF「主题色-天青/法翠/群青」对位）

PDF 用三套预置主题色表达多品牌；系统的对应物是**双层主题包**：控制台 4 套（§1 表）+ 站点模板 5 套（§2.2 表）。每个模板 light/dark 各 8 token 全量成对给出（非派生）。

### 5.3 派生规则（PDF「主色 ± 白/黑固定百分比」对位）

PDF 群青色阶用固定混合（-5 主色+20% 白、-7 主色+30% 黑、-4 主色+40% 白、-3 主色+60% 白、-2 主色+80% 白、-1 主色+90% 白）。系统改为 **`color-mix` + WCAG 对比度驱动**的派生：

| 派生目标 | 规则 | 出处 |
| --- | --- | --- |
| 品牌加深（悬浮/点击对位） | light: `brand 82% + #000`；dark: `brand 84% + #FFF` | `reader.css` `--reader-brand-strong` |
| 品牌浅底（-1 浅色对位） | light: `brand 11% + page`；dark: `brand 16% + page` | `reader.css` `--reader-selected` |
| 品牌浅描边 | light: `brand 30% + page`；dark: `brand 38% + page` | `reader.css` `--reader-selection-line` |
| 次级文字 | light: `text 78% + page`；dark: `text 82% + page` | `reader.css` `--reader-secondary` |
| 控件描边 | light: `border 72% + text`；dark: `border 74% + text` | `reader.css` `--reader-control-line` |
| 引用条 / 引用底（编辑器） | `accent 65% + border` / `selected 36% + surface` | `kdoc-editor/theme.css` |
| 代码底 | `inline-bg 55% + page` | `kdoc-renderer/styles.css` |
| 自定义品牌色深色可用性 | 40 步线性插值，直到对容器底与页面底同时 ≥4.5:1 | `siteTheme.ts` `ensureDarkContrast`（镜像后端） |
| 实底品牌色上文字 | 白 vs 深底 ink 取对比度高者 | `siteTheme.ts` `bestOnSolidColor` |

**结论**：同「主色」输入下，系统的派生值不是 PDF 的固定百分比，而是随宿主底色与对比度约束动态确定——对齐 AirEdge 固定公式会破坏现有 AA 保证，不建议直接替换。

### 5.4 代码块与语法高亮固定色

读者端代码块为固定深色卡（不随站点主题）：bg `#0F172A`、bar `#162033`、border `#25334A`、text `#E2E8F0`、muted `#94A3B8`。
KDoc 语法高亮：关键字 `#7C3AED`、字符串 `#047857`、数字 `#B45309`、注释 `#64748B`、函数 `#1D4ED8`、属性 `#0369A1`、标点 `#475569`。
编辑器杂项：toast `#1C2333`/`#E2E8F0`、lightbox 遮罩 `rgb(15 23 42 / 0.72)`、KaTeX 复制反馈 `#047857`。

### 5.5 未主题化遗留（KDoc 渲染器冻结缺省）

无宿主主题时（离线 fixture、独立预览）`kdoc-renderer` 使用冻结缺省：text `#263044`、muted `#64748B`、border `#D8DBE7`、page `#FFFFFF`、brand `#5540D9`、link `#5945D4`、inline-bg `#EEECF8`、quote `#BCB1ED`/`#F5F3FF`、mark `#FEF08A`。这些值偏紫靛（pine 定稿前的旧基线），仅作兜底，不属任何现行主题。

另有一组**旧预设回退基线**（仅当站点携带无法识别的遗留 `themePreset` 时使用，`siteTheme.ts` `THEME_BASELINE` / 后端 `themeBaseline`）：brand `#4338CA` 系靛蓝家族。与 §2.2 现行模板无关。

---

## 6. PDF 语义 → 系统 Token 对照总表

| PDF 角色 | 系统承载 | 层 |
| --- | --- | --- |
| 品牌色 -6 常规 | `--console-accent` / `brandPrimary` | Console / Site |
| 品牌色 -5 悬浮 + -7 点击 | `--console-accent-strong`（hover 合并）/ `--reader-brand-strong`（color-mix 加深） | Console / Reader |
| 品牌色 -1 浅色·白底悬浮 | `--console-selected` + `selection-line` / `--reader-selected` | Console / Reader |
| 品牌色 -3/-2 禁用阶 | `opacity-50`（无独立色） | Console |
| Brand2-1 导航色 | `--console-sidebar` + `--console-ink`（主题化，非固定深色） | Console |
| 中性色 边框 N4/N3 | `--console-line` / `--console-control-line` | Console |
| 中性色 填充 N2/N1 | `--console-canvas` / `--console-hover` / `--console-sidebar` / `--console-surface` | Console |
| 中性色 文字 N8/N7/N6/N5/N0 | `--console-ink` / `--console-secondary` / `--console-muted` / `--console-on-accent` | Console |
| 功能色 七阶（Green/Orange/Red/Blue） | 5-token：`--success` / `--warning` / `--destructive` / `--info` ×（fg/surface/surface-fg/border） | Console |
| 链接 Link | `bodyLink`（follow-brand）/ `--kdoc-link` | Site / KDoc |
| 辅助色 Yellow | 无独立阶（最近似 `--kdoc-mark-bg` `#FEF08A`） | KDoc |
| 主题色-天青/法翠/群青 | 4 控制台主题 + 5 站点模板品牌色 | Console / Site |
| 主色 ± 白/黑固定百分比 | `color-mix` 固定配方 + `ensureDarkContrast` WCAG 驱动插值 | Reader / Site |

---

## 7. 控制台四主题全量 token 值

| Token | pine | slate | warm | midnight(dark) |
| --- | --- | --- | --- | --- |
| surface | `#FFFFFF` | `#FFFFFF` | `#FFFDFA` | `#181F1C` |
| canvas | `#F4F6F4` | `#F4F6F9` | `#F6F4EF` | `#101513` |
| sidebar | `#EAEFEC` | `#EBEFF5` | `#EEEAE2` | `#141A17` |
| hover | `#EEF2EF` | `#EEF2F8` | `#F1EDE5` | `#202925` |
| line | `#DBE2DD` | `#DAE1EB` | `#E0DAD0` | `#2E3A34` |
| control-line | `#BDCCC3` | `#BAC6D6` | `#C4BCAF` | `#42544B` |
| ink | `#1A2821` | `#162030` | `#26211C` | `#EBF2EE` |
| secondary | `#394B41` | `#3A485E` | `#4D453C` | `#BDCCC4` |
| muted | `#516459` | `#54637A` | `#695F54` | `#8D9F95` |
| accent | `#1A5E48` | `#2563EB` | `#9A4824` | `#4AC191` |
| accent-strong | `#124836` | `#1D4ED8` | `#7C381A` | `#36A679` |
| on-accent | `#FFFFFF` | `#FFFFFF` | `#FFFFFF` | `#0E1612` |
| selected | `#E1EFE7` | `#E4EEFE` | `#F5E9E0` | `#193A2D` |
| selection-line | `#B9D7C6` | `#B8D1F8` | `#E3C7B3` | `#2E634D` |

状态色四主题共用（见 §4.1）。shadcn 映射：`--primary=accent`、`--primary-hover=accent-strong`、`--secondary=hover`、`--muted=sidebar`、`--accent=selected`、`--border=line`、`--input=control-line`、`--ring=accent`（`tokens.css` §Shadcn）。

按钮状态实现（`button.tsx`）：primary `hover:bg-primary-hover`；destructive `hover:bg-destructive/90`；outline/ghost `hover:bg-secondary`；统一 `disabled:opacity-50`；焦点 `ring-ring/20`。

---

## 8. 与 AirEdge 规范的差异清单（对照结论，未改代码）

1. **品牌色无七阶**：仅有「常规 / 悬浮点击合并 / 浅色」三档 + on-accent；缺 -4 特殊场景、-3 一般禁用、-2 文字禁用独立色阶（禁用现用 `opacity-50`）。
2. **功能色为 5-token 结构**：实底/浅底两档合并表达 PDF 的 6/1 阶；无 5 悬浮、7 点击独立阶（hover 用 90% 透明度近似）。
3. **导航色非固定深色**（Brand2-1 `#303E47` 无对应物）：侧栏是主题化通道，浅色主题为浅底深字。
4. **无辅助色 Yellow 阶**。
5. **中性色带主题色调**，非 PDF 的固定灰阶 N0–N8。
6. **派生公式不同**：PDF 固定白/黑百分比 vs 系统 color-mix 配方 + WCAG 驱动插值（AA 优先）。
7. **多主题机制同构**：PDF「主题色-天青/法翠/群青」≈ 系统「4 控制台主题 + 5 站点模板」，此维度天然对齐。
8. **已知的镜像漂移**：help-center 的 `bodyLink` 在发布面镜像（`site.ts`）硬编码 `#1D4ED8`，而管理面镜像与后端预设均为空值（follow-brand → `#2563EB`）。运行时以服务端预设为准，该漂移仅影响离线 fixture 场景；如需收敛属小修任务。

## 9. 源锚点与核验方式

- 控制台 token：`packages/ui/src/styles/tokens.css`、`packages/ui/src/theme/consoleThemes.ts`
- Tailwind 映射：`apps/admin-web/src/index.css`（`@theme inline`）
- 按钮：`packages/ui/src/components/button.tsx`
- 编辑器桥接：`packages/kdoc-editor/src/core/theme.css`
- 内容语义色：`packages/kdoc-renderer/src/styles.css`
- 站点主题（管理面）：`apps/admin-web/src/components/sites/siteTheme.ts`
- 站点主题（发布面）：`apps/site-renderer/src/lib/site.ts`、`apps/site-renderer/src/styles/reader.css`
- 权威后端预设：`backend/internal/core/site_theme.go`
- 核验方式：全部色值直接摘自上述源文件（main @ `e7f8e227` 工作树）；本文档为盘点产出，未运行测试、未改动代码。
