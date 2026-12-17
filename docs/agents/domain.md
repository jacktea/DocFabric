# Domain Docs

工程技能在探索代码库前，按以下规则消费本仓库的领域文档。

## Before exploring, read these

- **`GLOSSARY.md`**（仓库根目录）。该文件当前尚未创建；如果不存在，静默继续，不要主动提示缺失。
- **`docs/adr/`**：读取与即将工作的区域相关的 ADR。索引见 `docs/adr/README.md`。
- 仓库为单 bounded context：领域文档集中放在仓库根目录与 `docs/adr/`，不存在按 `src/<context>/` 拆分的多 context 结构。

如果上述文件不存在，静默继续，不要指出缺失，也不要提议提前创建。`/domain-modeling` 技能会在术语或决策真正确定时按需创建它们。

## File structure

单 context 布局：

```
/
├── GLOSSARY.md          ← 领域术语表（按需创建）
├── docs/adr/            ← 架构决策记录（ADR-001 …）
├── api/                 ← OpenAPI 与协议契约
├── backend/             ← Go 后端服务
├── packages/            ← 共享包与 Schema
├── apps/                ← 前端应用
└── docs/design/         ← 设计基线、Spec 与验收矩阵
```

## Use the glossary's vocabulary

当输出（Issue 标题、重构提案、假设、测试名称等）提到领域概念时，使用 `GLOSSARY.md` 中定义的术语，不要漂移到术语表明确避免的同义词。

如果需要的概念还没有进入术语表，这是信号：要么你正在发明项目不用的语言（重新考虑），要么存在真实缺口（留给 `/domain-modeling` 记录）。

## Flag ADR conflicts

如果输出与现有 ADR 矛盾，明确指出来，不要静默覆盖：

> _与 ADR-0007（event-sourced orders）矛盾，但值得重新评估，因为……_

同时遵循 `AGENTS.md`：发现与冻结设计基线或已发布契约冲突时，记录具体文件与冲突点、暂停受影响实现并报告。
