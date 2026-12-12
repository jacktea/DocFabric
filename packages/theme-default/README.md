# `@docfabric/theme-default`（占位，未实现）

Status: **Planned placeholder（无 package.json、无源码、不参与 workspace 构建）**。当前站点主题由 `apps/site-renderer` 内置的 5 套模板预设承担；本目录只保留「可独立分发的默认主题包」这一未来方向，不提前实现。

## 1. 定位

- 作为可版本化、可被宿主/站点构建引用的默认主题包占位；
- 未来若站点主题需要脱离 `apps/site-renderer` 独立演进（主题包、组件库生态或第三方主题），在本目录立项实现。

## 2. 边界（当前明确不做）

- 不复制或迁移 `apps/site-renderer` 现有模板、样式与布局；现有 5 套模板继续由 `site-renderer` 维护；
- 不引入 Tailwind 运行时以外的主题 DSL、不定义新的 Publication 字段或主题契约；
- 不修改冻结的视觉规范（[设计基线](../../docs/design/decisions.md)、[原型评审索引](../../docs/design/REVIEW-INDEX.md)）；
- 不创建空 `package.json` 让根 workspace 误以为存在可构建包。

## 3. 进入实现的前置

1. v1.2/v1.3 相关批次在 `registry.json` 登记 Issue 并获得执行授权；
2. 明确主题分发边界（独立包 vs `site-renderer` 内模块）与主题契约（是否新增 ADR）；
3. 设计基线确认默认主题与现有 5 套模板的迁移/兼容关系。

实现落地时才创建 `package.json`、`src/`、`tests/` 与根门禁脚本；在此之前本目录只是边界说明。
