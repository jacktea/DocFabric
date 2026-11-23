# 退役项目产品版本（ProjectVersion）与 Publication V3 收敛 — 功能规格（Spec）

- 状态：**Approved**（2026-11-23 用户确认方案 A 及 Publication V3 / 迁移 `0060` 彻底清理 / 先出规划待授权开工；已同步冻结至 [`docs/design/decisions.md`](decisions.md) 并登记批次 `P2-E19`）
- 关联决策：[ADR-057](../adr/ADR-057-retire-product-versions-and-publication-v3.md)（Supersedes [ADR-013](../adr/ADR-013-product-versions.md)）
- 实施计划：[retire-product-versions-plan.md](../plans/retire-product-versions-plan.md)

---

## 1. 变更后的核心产品模型

移除 `ProjectVersion` 后，DocFabric 的项目内领域结构彻底收敛为**内容组织、资产复用、站点发布**三条清晰主线，不再存在“产品版本标签过滤层”：

```text
Organization（组织）
 └─ Project（产品 / 项目）
     ├─ Spaces（知识空间：单父级统一树 folder + document）
     │   └─ Document
     │       └─ DocumentVariant (locale) → WorkingCopy → Revision (immutable)
     ├─ 全部文档（跨空间聚合台账）
     ├─ FAQ（多分类 + 多语言变体 + 审校 Revision）
     ├─ API 文档（OpenAPI 3.x + 独立 api_version + 不可变 Definition Revision）
     ├─ 复用内容（Snippet 精确修订）/ 素材库（Asset 不可变版本）
     └─ Sites（发布站点：消费 Space / Subtree / FAQ Category / API Definition）
         ├─ Navigation / Theme / Entrypoints
         └─ Publication V3（不可变快照；历史 V1/V2 仅只读与回滚兼容）
```

### 明确区分的保留概念（不受本次退役影响）
1. **Document / FAQ Revision**：文档与 FAQ 的不可变编校修订号（整数 `1, 2, ...`），继续作为审校与发布精确锁定依据。
2. **API `apiVersion` 与 `definitionRevision`**：OpenAPI `info.version` 与不可变定义修订号，继续完整保留。
3. **Snippet Revision / Asset Version**：复用片段修订号与素材不可变版本号，继续完整保留。
4. **Publication 序号与回滚**：每次不可变站点发布快照及历史成功制品回滚机制完整保留。

---

## 2. 站点发布与内容解析规则变化

### 2.1 发布漏斗（不再按版本剔除）
站点解析来源（`space`、`subtree`、`faq_category`、`api_definition`）并构建快照时，收录判定简化为：
1. **归档边界**：归档 Space / 归档 FAQ 分类 / 归档 API 定义默认排除并记录对应诊断；
2. **编校/有效资格**：
   - Document / FAQ：必须存在未归档且已批准的 `approved_revision`（Locale 缺失按 `hide` 或 `fallback-to-default` 策略处理）；
   - API Definition：必须存在最新非 `invalid` 的 `definition_revision`；
3. **不再执行产品版本匹配**：彻底移除 `excludedVersionMismatch` 计数与 `version_excluded` 引用诊断原因。

### 2.2 存量站点升级行为
- 升级前已经激活的线上站点（V1/V2 Publication）：**原样保留、零断网、支持继续回滚**；
- 升级前草稿曾绑定 `productVersionId` 的站点：迁移 `0060` 清理草稿中的 `productVersionId` 后，**下次重新预览或构建**将收录所选来源下的全部已批准内容（操作者在「内容来源 → 解析预览」与构建预览中可直观核对数量后再显式激活）。

---

## 3. 管理端信息架构与界面变化

### 3.1 Project Sidebar 导航收敛

| 分组 | 变更前 | 变更后 |
| --- | --- | --- |
| 概览 | 总览 | 总览 |
| 知识空间 | 知识空间 | 知识空间 |
| 内容资产 | FAQ、API 文档、复用内容、素材库、全部文档 | FAQ、API 文档、复用内容、素材库、全部文档 |
| 发布与运营 | 发布站点、**版本管理**、搜索、访问分析、内容治理 | 发布站点、搜索、访问分析、内容治理 |
| 项目管理 | 成员与权限、项目设置 | 成员与权限、项目设置 |

- `#/projects/{projectId}/versions` 旧深链访问时自动平滑回落至项目总览（不报错、不出现死页）。

### 3.2 各页面字段与交互清理清单

| 页面 / 模块 | 移除内容 | 保持不变 |
| --- | --- | --- |
| **版本管理页** | 删除整个页面、抽屉与服务方法 | — |
| **Project Hub / 项目总览 / 切换器** | 移除默认版本徽章与假版本兜底字段 | 项目名称、默认语言、内容计数、固定站点、健康度 |
| **项目设置** | 移除“默认产品版本”只读展示与编辑下拉框 | 项目名称、默认语言、归档操作、强 `If-Match` 冲突恢复 |
| **文档编辑器 / 空间工作台 / 全部文档** | 属性抽屉移除“适用产品版本”多选与徽章；修订对比移除版本字段 diff；创建文档/新增语言变体弹窗不再携带版本字段 | Space、标题、Slug、Audience、Owner、Locale、KDoc 正文、审校流 |
| **FAQ 管理与编辑器** | 列表与编辑器移除“适用产品版本”标签与多选 | 分类、关联文档、Audience、Locale、审校流 |
| **API 定义管理与详情** | 列表、新建/编辑抽屉与详情页移除“适用产品版本”多选与徽章 | OpenAPI `apiVersion`、`definitionRevision`、导入校验、契约阅读 |
| **站点管理（配置 / 来源 / 导航 / 预览 / 发布）** | 移除“产品版本上下文”选择器、预览摘要中的“产品版本 xxx”、解析与快照统计中的“版本不匹配排除”计数及 `version_excluded` 诊断原因 | 基本设置、Locale 策略、Audience 风险确认、`space`/`subtree`/FAQ/API 来源、构建/激活/回滚、域名入口 |
| **管理端搜索** | 筛选工具条移除“产品版本”下拉；搜索结果卡片移除适用版本 Key 徽章 | 关键词高亮、类型/空间/语言/编校态筛选、Space 权限过滤与零泄露 |

---

## 4. 读者端（Site-Renderer）行为变化

- **视觉收敛**：顶栏（`Header.astro`）、首页 Hero（`index.astro`）、文档/FAQ 详情页（`[...slug].astro`）与搜索页（`search.astro`）**彻底移除产品版本徽章与“适用版本”元数据行**。
- **多版本制品兼容**：
  - 统一加载并校验 **Publication V1 / V2 / V3** Manifest 与 **FAQ Payload V1 / V3**；
  - 消费历史 V1/V2 制品时自动忽略其中旧的 `productVersion` / `applicableProductVersionIds` 字段，呈现与 V3 一致的界面，保证历史快照和回滚体验零回归。
- **读者端搜索与统计**：本无产品版本字段，保持物理隔离与统计口径完全不变。

---

## 5. 验收与状态矩阵要点

- **全栈契约一致性**：OpenAPI `0.80.0`、Publication V1/V2/V3、FAQ Payload V1/V3、Search Projection Schema、Core Events V1 均通过离线校验与代码生成检查；
- **升级兼容性**：空库 `0001..0060` 与含存量 `project_versions` / 绑定版本的 `sites.draft` / 历史 V1·V2 Publication 的 `0059 → 0060` 升级均无损通过；
- **界面无障碍与响应式**：受影响管理端页面（项目设置、空间编辑器、FAQ、API、站点配置/来源/预览、管理搜索）与读者端页面在 `1440px` / `390px` 视口下无残余版本控件、无布局塌陷且 axe-core 0 违规。
