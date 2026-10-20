# P2-T005 — 单独自审记录

- 自审：Codex (GPT-6)，2026-10-20。**同一执行者自审，非独立审查**。
- 固定开工 HEAD：`f5b86d1c0803c9a59e31c9eb68e0c2b8349e6a15`。
- Review 实现候选：`ceea4c8bf11d805d0bc7fd13dfed692b4b8dcbcc`。
- 自审修复候选：`8445b3b10cd638f8a3691e15dd24982db6bfac6c`，提交时仍为 Review / self_review_pending。

## 发现与修复

1. 归档若遇到先前进行中的保存，而本地又有更新输入，须完成第二次串行保存后才能归档。已与 submit 一样按输入代际检查；新增单元回归验证最后输入落库、dirty 清除、归档冻结、Revision 数仍 0。29/29 前端单元测试通过；同时显示明确的保存中状态。
2. 带稳定 key 的 ProseMirror widget 会被复用，handle 闭包不能保存旧绝对位置。已使用 getPos 与当前节点；真实浏览器先增长前文，再按第二块 ID 打开 handle 删除，断言只删目标且首块 ID 保留。通过。
3. 补查空文档删除后块菜单、无 Primary 的多 occurrence 面包屑、失败归档重试与连接切换草稿保护。已加空节点保护、未选择目录上下文文案、原幂等归档重试与离开草稿确认。

## 范围与契约复核

- Editor 仅通过正式 Adapter 保存 KDoc；不存 Tiptap 私有领域格式。块 ID、精确引用与可省略属性经真实编辑器往返验证；邻接同 Mark 文本合并、Mark 集合排序和空 Marks 属于 ProseMirror 规范化，不改字符/块/引用。
- WorkingCopy 保存使用原 ETag 与批准基准，不创建 Revision。submit 单独冻结并提审精确目标，pending 键/目标保留；后续草稿不替换审核目标。提审两步之间非原子这一限制已明示。
- PermissionView.actions 与 Project/Space/Locale archive 冻结共同控制写入口，Core 仍是实际授权方。401/403/404 不回退 fixture；跨 Project 文档拒绝。截图不作为业务授权证据。
- 只读 Properties 和资源引用卡的范围清楚；完整 Locale/引用、资源解析、离线恢复和差异未提前宣称完成；无 Publish/AI/实时协同。
- 根锁文件所有既有 packages/snapshots 逐项比较，**零项改变**；只新增所需依赖。根 package 与 lock 的 provenance 摘要按实际字节更新；正式 OpenAPI/Schema/生成源/backend/15 迁移保留。
- 独立于截图的真实集成脚本覆盖 89 次请求和响应校验，直接查询数据库并由实际 Chrome 操作 Core；Hub/列表/Space 仍使用 fixture 的全站集成限制保留在证据及应用 README。

## 复验和保护

根六项全部 exit 0。归档修复后再次执行 root lint/test/build、29 项前端测试、真实 Core 集成与浏览器场景；widget 最终修复后再执行 admin lint/build、根 strict checkJs、完整浏览器交互；最终 root lint 亦 exit 0。无禁用类型检查、跳过失败项或改写契约。详见 [命令台账](P2-T005-commands.json)。

固定基线 audit 在 Review 下 exit 0：957 个历史文件逐字节保护，93 个其他 Issue、9 个 Gate、15 迁移、18 张旧截图及其报告条目不变；16 张本项截图新增。审查包含已跟踪与新文件，差异无超界路径。未使用外部执行模型或额外审查者。

早期测试 harness exit 13 曾使两只临时容器未被 finally 清理；自审发现后显式删除本任务的 `docfabric-editor-9611` 与 `docfabric-editor-9611-storage`。后续正常运行验证 finally 清理；临时目录无残留。

自审结论：**self_review_passed**，范围内无尚未修复的阻断项，可标 Done。P2-T006 为下一候选，其依赖在本项 Done 后满足，保持 Planned / outline / 未认领，仅交付新会话提示词。全部变更仅本地提交，不推送、合并或发布。
