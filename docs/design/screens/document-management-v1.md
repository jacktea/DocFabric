# Document Management V1 — APPROVED

Status: **APPROVED — DocFabric Design Baseline V1 / Document Management**  
Date: 2026-10-16

## 1. 定位

Project Sidebar 点击“文档”进入 Document Management。该页面是 Project 范围的 Document 统一管理视图，不是一个独立于 Space 的文档仓库。

Document 的领域所有权仍是：

```text
Project
└─ Space
   └─ Document
```

Document Management 是所有 Space 下 Document 的 Project-wide projection / management view。

## 2. 关键约束

- 一个 Document 必须且只能属于一个 Space。
- Collection membership 是同一 Space 内对 Document 的组织关系。
- 一个 Document 可属于多个 Collection，最多有一个 Primary Collection。
- Document Management 默认一行代表一个 Document identity，不按 Collection 或 Locale 复制行。
- Collection Filter 必须依赖 Space Filter；未选择具体 Space 时不扁平混合所有 Collection。

## 3. 状态模型

Document editorial state：

- 草稿
- 审核中
- 已批准
- 已归档

禁止使用 `已发布` 作为 Document 全局状态。

示例：

```text
草稿
基于修订 #17
```

```text
已批准
修订 #23
```

Publication 属于 Site，不能折叠进 Document List 的全局状态。

## 4. 页面能力

页面支持：

- Project 级搜索
- Saved Views
- Space / Collection / Status / Owner / Product Version / Audience / Locale 等筛选
- 多 Collection membership 展示
- 多语言 variant 摘要展示
- Owner / 最近更新展示
- 按状态进入编辑、审核、创建新草稿、查看归档等流程
- 安全的批量操作：更改负责人、调整受众、归档

V1 不提供批量发布、永久删除、普通“移动到其他 Space”。

## 5. 创建入口

从 Document Management 新建 Document 时：

- `所属知识空间` 必填。
- Collection 可选。
- 未选择 Collection 时，Document 直接位于 Space root。

从 Space Content Structure 新建 Document 时，当前 Space / Collection 上下文可自动带入。

两个入口创建的是同一种 Document，不形成两套内容源。
