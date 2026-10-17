# DocFabric Design Baseline V1 — Project Hub

Status: **APPROVED**

Approved: 2026-10-16

## Scope

Organization 级项目中心，用于浏览、搜索、创建和进入 Project。

## Frozen Layout

- Organization-scoped Top Bar / Sidebar
- 新建项目主入口
- Organization 汇总指标
- 最近访问
- 搜索 / 项目状态 / 团队过滤 / 排序
- Grid / List 视图切换
- 全部项目
- Project Card
- Project Template 辅助入口

## Frozen Project Card Semantics

- Project 名称
- 当前产品版本
- 简介
- 内容数量
- 发布站点数量
- 知识健康度
- 最多 3 个发布站点名称，超过后使用 `+N`
- Owner Team
- Last Updated
- 进入项目

## Terminology Corrections Applied at Implementation

- `组织空间` → `组织管理`
- `企业版工作空间` → `企业版`
- 聚合内容计数：`篇` → `项`；明确为 Document 时保留“篇文档”
- Project Template != Project Type

## Non-goals

- Project Hub 不展示 Project 内的 Document / FAQ / API / Space / Site 管理导航。
- Git / Branch / PR / CI 不是 Project 的核心状态。
- Help Center / Developer Portal / Internal Knowledge 不是 Project Template，它们属于 Site Template。
