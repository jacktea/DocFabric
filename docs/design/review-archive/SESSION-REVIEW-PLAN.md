# DocFabric 原型补全与评审 — 2026-10-17

本轮仅做设计与评审，等待用户人工核对后再进入功能开发。自动评审通过不等于人工批准，也不代表功能/交互已验证。

## 依据

- 当前 Stitch 项目：projects/933143542166263142（DocFabric）。
- 引用聊天：知识库平台规划，6ad07b09-e438-83e8-9e96-7820cf6dd9ba。read_thread 返回最近五轮且 hasMore=false；部分 assistant 文本截断。不能声称已取得完整前期会话。
- 仓库 PLAN.md、STATUS.md、docs/design/decisions.md、PROTOTYPE-REVIEW.md。
- 现有 32 项设计资源（31 个非零尺寸屏幕，其中含旧方案与规范稿）。
- ProjectAppShell 锁定来源：56ee1707da574ef894916e0c41cb9e51。

## 本轮覆盖清单

1. 现有 Operations 评审与修正。
2. API：数据模型、安全方案、修订差异与验证、设置/导入。
3. 内容：复用内容列表/编辑、素材库/素材选择器。
4. 项目：产品版本、管理端搜索、访问分析、内容治理。
5. 管理：成员与角色、项目设置、组织管理与身份集成。
6. 编校：修订审阅/差异/审核、自动保存/并发冲突。
7. 发布：预览与解析验证、Publication 详情/激活/回滚确认。
8. 读者端：Help Center 首页、文档、FAQ、站内搜索；Developer Portal API Reference；Internal Knowledge 阅读/登录/拒绝访问。
9. 首次使用与新建 Project/Space/Site 的关键流程。
10. 现有 Project Overview、Space Management、FAQ、API Overview 与 Site Access 的一致性收敛。
11. 空/加载/错误、长内容、无权限、发布失败、窄屏等关键状态设计依据。

## 评审与交付规则

- 每个实际交付屏幕都读取截图和 HTML；仅有元数据的页面不能做视觉批准。
- 问题记录：位置 → 证据 → 影响 → 修改建议 → 验收条件，按严重程度排序。
- 保留来源与修订结果，不删除旧稿，不把最新生成自动视为选定稿。
- 旧稿已经批准但仍有实现纠正项时，区分既有批准与本轮自动复审状态。
- 导航标签、Scope、WorkingCopy/Revision、Audience/RBAC/SiteAccess、ProductVersion/Publication 一致性优先。
- 尚未明确的产品细节标为设计提案交人工核对，不转化成已冻结领域合同。
- 所有数字均为原型示例，非产品实际指标。
- 不进入功能实现，不部署、不合并、不推送。
