# Document Editor V2 — APPROVED

Status: **APPROVED — DocFabric Design Baseline V1 / Document Editor V2 / Block-first**  
Date: 2026-10-16

## 1. 定位

Document Editor 只编辑一个 canonical Document，不拥有 Space 的内容树，也不负责 Site Navigation。

默认布局：

```text
Project Sidebar | Document Editor | Document Properties
```

可按需展开当前 Space 的上下文导航：

```text
Project Sidebar | Space Content Context | Document Editor | Document Properties
```

`Space Content Context` 默认收起，只用于定位和切换当前 Space 中的文档；Collection 的创建、重命名、移动、排序等结构管理仍在 `Space Detail / Content Structure` 完成。

## 2. Space / Collection / Document 约束

- 一个 Document 必须且只能属于一个 Space。
- Document 可属于同一 Space 下的 `0..N` 个 Collection。
- Document 最多有一个 Primary Collection，也可以没有。
- 多个 Collection 中出现的同名节点引用同一个 Document，不是副本、镜像或同步副本。
- Primary Collection 只作为没有显式导航上下文时的默认组织路径 / 面包屑来源，不决定 RBAC、Audience、Product Version 或 Site Navigation。

## 3. Space Context Tree 的选中语义

必须区分：

- `Current Document`：当前编辑的唯一 Document。
- `Active Structure Context`：当前用于导航上下文的某个 Collection membership。

同一个 Document 同时位于多个 Collection 时：

- 只有 Active Context 所在节点使用强高亮。
- 其它 occurrence 仅以弱标记表示“同一文档”。
- 从 Space Content Structure 进入 Editor 时，保留点击进入的 membership 作为 Active Context。
- 从 Document Management 进入 Editor 时，若存在 Primary Collection，则默认以其作为 Active Context。
- 若文档位于 Space 根节点，则根级 occurrence 为 Active Context。
- 多 Collection 且没有 Primary Collection 时，不得擅自选择或创建 Primary；仅弱标记所有 occurrence，直到用户明确选择上下文。
- 点击当前 Document 的另一个 occurrence 只切换 Active Structure Context，不切换 Document、不创建新 Working Copy。

## 4. Block-first 编辑模式

DocFabric 不采用 toolbar-first rich text editor，而采用 block-first structured knowledge editor。

- 顶部 Action Bar 不提供永久格式工具栏。
- 每个 Block 在 hover / focus 时显示 `+` 与 block handle。
- `+` 与 `/` 打开同一个 Block Insert Menu。
- block handle 菜单负责转换、复制、移动、评论、复制块链接、删除等块级操作。
- 选中文本时显示 Bubble Menu，仅放 B / I / U / Code / Link / Comment 等 inline 操作。
- Table、Image、Code、Callout、API Reference 等复杂 Block 使用自己的 contextual toolbar / popover。
- 空段落显示 `输入内容，或输入 “/” 插入内容…`，不永久显示 slash 提示。

## 5. Editor Action Bar

顶部 48px Action Bar 只承载动作：

```text
Undo | Redo | Focus                Preview Context | Submit Review | History | More
```

当前基准：

- 左侧：撤销、重做、专注/全屏。
- 右侧：`预览：帮助中心 ▾`、`提交审核`、修订历史、更多。
- 不在 Action Bar 显示草稿状态、保存状态、Revision、Space、Collection 等元数据。

Document Header 负责显示：

```text
草稿 · 已保存 · 基于修订 #17 · 最后编辑时间
标题
摘要
```

Document Properties 负责显示 Space、Collection memberships、Audience、Product Version、Owner、Locale 等元数据。

## 6. Working Copy / Revision / Publication

- Working Copy 可变。
- Revision 不可变。
- `草稿 · 基于修订 #17` 表示当前 Working Copy 基于 immutable Revision #17。
- Document editorial state 使用：`草稿 / 审核中 / 已批准 / 已归档`。
- `已发布` 不是 Document 的全局状态。
- Publication 属于 Site，并在一次发布中固定所使用的 Revision 与资源快照。
- Document Editor 不提供全局 Publish 按钮。

## 7. V1 必须应用的原型微修正

当前 Stitch 原型结构已批准，但实现前必须应用以下微修正，无需再次重做布局：

1. Audience 枚举统一为：`Public / Customer / Partner / Internal / Private`；删除 `Developer` Audience。
2. 次级 Collection membership 的右侧危险操作应为 `移除`，不能误写成 `次级归属`。
3. V1 不实现实时协同与 AI 写作；Top Bar 的协作头像、Bubble Menu 的 `AI 润色` 仅视为未来能力占位，Phase 9 前默认隐藏或删除。
4. Collection membership 文案禁止使用“同步”“镜像”“副本”等容易误解为复制内容的词。
5. GlobalTopBar 必须继续复用锁定的 Project App Shell；修订历史属于 Editor Action Bar，不应再在 GlobalTopBar 增加第二个 History 入口。

## 8. 页面边界

Document Editor：编辑 Document 内容。  
Space Content Structure：组织 Space 内 Collection 与 Document membership。  
Document Management：Project 范围统一检索、筛选和管理所有 Document。  
Site Navigation：组织发布端读者看到的导航。

这四者不得合并为同一棵树或同一套所有权模型。
