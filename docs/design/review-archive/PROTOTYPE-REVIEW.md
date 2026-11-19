# DocFabric UI Prototype Review Checklist

本文件用于评审 Google Stitch 生成的原型。

原型的作用是冻结视觉与交互，不决定后端架构、领域模型或存储模型。

## 1. 全局设计原则

通过原型前必须满足：

- 面向企业 SaaS，而不是消费类应用。
- 普通业务用户无需理解 Markdown、AST、Git、S3、Schema 等技术概念。
- 信息密度适中，不把每个数字和功能都做成大卡片。
- 层级清晰，重要动作明显，次要操作不过度抢占视觉注意力。
- 桌面端优先，同时保留合理响应式行为。
- Light/Dark 均可扩展。
- 基本可访问性满足 WCAG AA 方向。
- 不滥用渐变、大圆角、阴影和装饰性视觉。

## 2. Admin Shell

必须验证：

- Organization / Project 切换是否清晰。
- Content、Spaces、Sites、Versions、Search、Members、Settings 的层次是否合理。
- 左侧导航是否支持收缩。
- 全局搜索/Command Palette 是否有明确入口。
- 页面 Header 不重复堆叠导航信息。
- 面向普通用户的术语是否自然。

## 3. Project Hub — APPROVED

Project Hub V1 已通过原型评审，作为 Organization 级正式入口，不属于任何具体 Project。

实现时直接应用以下术语修正：

- “组织空间” → “组织管理”。
- “企业版工作空间” → “企业版”（不引入 Workspace 领域概念）。
- 聚合内容数量使用“项”，只有明确统计 Document 时才使用“篇”。
- Project Template 不得演化为永久 Project Type。
- Project Card 最多展示 3 个 Site 名称，更多使用 `+N`。

必须验证：

- 页面能清楚表达“当前 Organization 下有哪些 Project”。
- 可以搜索、浏览、最近访问、创建和进入 Project。
- Organization 级页面不能出现文档、FAQ、API 文档、Space、Site 等 Project-scoped 导航。
- Project 摘要可展示 Owner、内容数量、Site 数量、当前产品版本、最近更新时间。
- “新建项目”是明确的一级操作。
- Project Switcher 中也应能进入“查看全部项目”和“新建项目”。
- 无 Project 的首次使用场景应自然进入创建第一个 Project，而不是显示空 Project Workspace。

Card/List 结构已冻结；实现不得在无新评审的情况下重新设计主要布局。

## 4. Document Editor — APPROVED

Document Editor V2 已通过评审，正式采用 **block-first structured editor**，不采用 toolbar-first rich text editor。

### 默认布局

```text
Project Sidebar | Document Editor | Document Properties
```

当前 Space 的内容结构只作为可选上下文面板：

```text
Project Sidebar | Space Content Context | Document Editor | Document Properties
```

要求：

- `Space Content Context` 默认收起。
- 它属于当前 Space 的导航上下文，不是 Document Editor 自己拥有的 Document Tree。
- Collection 的创建、重命名、移动、排序等结构管理必须回到 `Space Detail / Content Structure`。
- 左右辅助面板可收缩，编辑区保持舒适阅读宽度。

### Space / Collection / Document

- 一个 Document 必须且只能属于一个 Space。
- Document 可属于同一 Space 下多个 Collection。
- 多个 Collection occurrence 引用同一个 Document identity，不得表现为副本、镜像或同步副本。
- 一个 Document 最多有一个 Primary Collection，也可以没有。
- Space Tree 中必须区分 `Current Document` 与 `Active Structure Context`。
- 只有 Active Context occurrence 使用强高亮；其他 occurrence 仅弱标记“同一文档”。

### 编辑体验

必须具备或能自然容纳：

- Heading / Paragraph
- List
- Link
- Image
- Table
- Code Block
- Callout
- Steps
- Tabs
- Related Document
- Snippet / API Reference 后续扩展

交互冻结为：

- Block hover / focus 显示 `+` 与 block handle。
- `+` 与 `/` 打开同一个 Block Insert Menu。
- block handle 承载转换、复制、移动、评论、复制块链接、删除等操作。
- 选中文本时才显示 Bubble Menu，承载 B / I / U / Code / Link / Comment 等 inline 操作。
- Table / Image / Code / Callout / API Reference 等复杂块使用 block-specific contextual toolbar / popover。
- 空段落可提示 `输入内容，或输入 “/” 插入内容…`，不永久显示 slash 提示。

### 顶部 Action Bar

顶部 48px Action Bar 只承载动作，不承载文档元数据：

```text
Undo | Redo | Focus       Preview Context | Submit Review | History | More
```

状态、保存结果、基准 Revision 放在 Document Header；Space / Collection / Audience / Product Version / Owner / Locale 放在 Document Properties。

### 状态与流程

用户应能直观看到：

- 草稿 / 审核中 / 已批准 / 已归档
- Saved / Saving / Conflict
- 基于哪个 immutable Revision
- Owner
- Locale
- Applicable Versions
- Audience
- Tags

Document Editor 不得使用 `已发布` 作为 Document 全局状态，也不提供全局 Publish 按钮。Publication 属于 Site。GlobalTopBar 必须复用锁定的 Project App Shell；修订历史入口放在 Editor Action Bar，不在 GlobalTopBar 重复出现。

### V1 Scope 修正

- Audience 枚举统一为 `Public / Customer / Partner / Internal / Private`。
- V1 不实现实时协同与 AI 写作；协作头像与 AI 润色只视为未来占位，Phase 9 前默认隐藏。
- Collection membership 文案禁止使用“同步 / 镜像 / 副本”。

### 不应出现

- Markdown 双栏编辑作为默认体验。
- 直接显示 KDoc JSON。
- 常驻的大型格式工具栏。
- 每输入一步都需要明确 Save 按钮才能保存。
- Document Editor 自己拥有独立内容树。
- Site Navigation Tree。

正式设计基准：`docs/design/screens/document-editor-v2.md`。

## 5. Site Management

必须能表达：

- 一个 Project 可以有任意数量的 Site。
- Help Center / Developer Portal / Internal Knowledge Base 是 Site，不是 Space，也不是 Project。
- Site 可分别配置 Content Sources、Navigation、Theme、Domain、Auth、Version、Locale。
- 一个 Site 可以消费多个 Space，同一个 Space 也可以被多个 Site 使用。
- Help Center / Developer Portal / Internal Knowledge / Partner Portal 等应作为创建模板，而不是不可扩展的硬编码 Site Type。
- Preview、Publish、Publication History、配置与“固定到总览”容易找到。
- 完整 Site Management 应使用适合扩展到大量 Site 的 Table/List，不依赖无限 Card。

Project Overview 的站点区域：

- 必须明确标注“发布站点”。
- 最多展示 3 个重点/固定 Site。
- 提供“查看全部 N 个”进入完整 Site Management。
- 不使用 Carousel，不因 Site 数量增长而无限扩展 Overview。

不要让用户误以为 Site 自己拥有独立内容副本。

## 6. Site Navigation Builder

这是第二个高风险页面。

必须明确区分：

- Content Tree
- Site Navigation Tree

Navigation 需要能容纳：Folder、Document、Collection、Generated Page、External Link。

评审重点：

- Drag & Drop 是否直观。
- 大型文档树是否仍可使用。
- 选中节点后的属性是否放在稳定区域。
- 不应该因为修改导航就修改内容归属。

## 7. Theme Editor

目标是“文档站点主题配置”，不是营销网站 Page Builder。

必须支持：

- Preset
- Logo / Favicon
- Brand Color
- Typography
- Header / Sidebar / Content Width
- Component Style
- Light / Dark Preview

首版不需要暴露任意 Custom JS。

## 8. Help Center

必须具备：

- Search 突出但不过度占位。
- Version / Language 清晰。
- 左侧导航易扫描。
- 正文阅读体验优先。
- On This Page 适合长文档。
- Previous / Next、Last Updated、Feedback 自然存在。
- Callout / Steps / Code / Table 的视觉需要统一。

## 9. Developer Portal

应明显区别于普通 Help Center：

- 信息密度更高。
- API Navigation 更清晰。
- Code Example 有更高视觉优先级。
- Request / Response / Schema 易浏览。
- API Identifier 保持英文，说明性文字可以中文。
- Try API 不能挤压文档阅读空间。

## 10. Internal Knowledge Base

首页重点是知识发现，不是指标看板。

建议验证：

- Global Search
- Recently Updated
- Frequently Used
- My Documents
- Needs Review
- Popular Spaces
- Knowledge Health Notice

内部访问状态应可见，但不要反复强调安全 UI。

## 11. First-time Onboarding

必须让非技术用户能够完成：

```text
Create Project
 -> Create Space
 -> Create Document
 -> Write Content
 -> Upload Image
 -> Create Help Center
 -> Choose Theme
 -> Preview
 -> Publish
```

流程中不应该要求理解部署、对象存储或 Git。

## 12. Prototype Approval Levels

每张原型使用以下状态：

- `DRAFT`：Stitch 首轮输出，未评审。
- `REVISE`：方向可用，但存在必须修改项。
- `APPROVED`：可作为实现依据。
- `SUPERSEDED`：已被新版本替代。

只有 `APPROVED` 原型可以作为正式 UI 实现依据。

## 13. 保存原型材料

批准后建议归档：

```text
docs/design/
  DESIGN.md
  screens/
  prototypes/
  decisions.md
```

`decisions.md` 记录原型评审中形成但不属于系统架构 ADR 的 UI/UX 决策。

## 14. 首轮评审顺序

建议按以下顺序，而不是一次评全部页面：

1. Design System
2. Admin Shell / Project Overview
3. Project Hub
4. Site Management
5. Document Editor
6. Site Navigation Builder
7. Help Center
8. Developer Portal
9. Theme Editor
10. Internal Knowledge Base
11. Onboarding

当前阶段 Project Hub、Site Management、Space Detail、Document Management 与 Document Editor V2 已完成核心评审。下一优先级是 **Site Navigation Builder**，用于冻结 Content Source 与发布导航之间的边界。

在 **Site Navigation Builder** 通过前，不建议批量生成其余发布端与主题类页面。
