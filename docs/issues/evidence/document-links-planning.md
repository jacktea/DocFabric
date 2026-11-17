# 文档链接规划记录 — 2026-11-16

## 范围与基线

仅按用户要求编写 spec、登记本地 Issue；没有实现、生产合同修改、GitHub Issue、推送或部署。
工作目录 `/Users/xiaogang/github/jacktea/DocFabric`；基线 `codex/phase-7-internal-knowledge-access@828418c5d42a426817f045479a7292ea1537e470`，开始时工作树干净。

交付：[Spec](../../design/document-links-spec.md)、P2-T047/T048/T049、P3-T015/T016、P2-E14/P3-E04，及 registry、阶段 README、依赖索引、追溯表、状态矩阵、STATUS 和下一会话交接。全部新增 Issue 为 Planned / 未认领，不改既有任务或 Gate 判定。

## 验证

| 命令／操作 | 退出码 | 实际结果 |
|---|---|---|
| `git status --short`、`git branch --show-current`、`git rev-parse HEAD` | 0 | 确认工作目录、干净基线与分支 |
| 首轮临时 Python 注册表检查 | 1 | 检查器漏计 Epic 依赖，遇既有 P2-T029 → P2-E07；不是注册表缺失。修正检查器同时纳入 issues/gates/epics，没有改历史依赖 |
| `python3 docs/issues/evidence/document-links-planning-check.py` | 0 | ID 唯一、依赖存在与无环、Epic 成员、5 项 Planned、新文档链接目标存在；所有旧 Issue/Epic/Gate 对象与 Git HEAD 一致 |
| `git diff --check` | 0 | 无空白差异错误 |

检查脚本比较执行时 HEAD 中的旧对象，供本规划提交前复验；未来任务认领后状态变化应按当时任务另行验证。链接检查仅验证目标文件存在，不宣称浏览器点击或所有 Markdown 锚点已测。

未运行功能测试、Core 集成、浏览器或构建：本轮只有文档和注册表修改，没有功能验收声明。

## 自审

规划自审通过（同一模型，非独立审查）：核对冻结规则、现有代码与待实现能力边界；行内引用合同先行，跨站点仅设计；旧 Publication 不改写，不自动扩大发布范围，不泄露不可读目标；章节选择采用已批准精确上下文，最终以发布快照校验；区分单份快照固定与跨激活请求行为。三个 execution 任务可在各自授权和依赖复核后开启；两个 outline 任务须先细化。自审不把任一实现 Issue 标 Done。

下一候选 [P2-T047](../phase-2/P2-T047.md)，仅提供 [下一会话提示词](../handoffs/P2-T047-next-session.md)，未启动。
