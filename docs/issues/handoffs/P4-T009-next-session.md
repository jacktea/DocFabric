# P4-T009 新会话提示词

```text
在 /Users/xiaogang/github/jacktea/DocFabric 本地执行 P4-T009「管理端搜索入口与文档结果跳转」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-4/P4-T009.md 和同目录 Phase Plan。核对 P4-EXIT、P4-T003、P2-T003 的 Done 与证据，再读 Issue 关联的 ADR-030、OpenAPI searchProject / ProjectSearchHit、冻结决定规则 9、选定原型和状态矩阵。

复现基线是 codex/phase-7-internal-knowledge-access@b76df73f45cae0a61c2ed4b25ddadab021829a68。开工先核对实际分支、HEAD 和工作树，登记 Owner、实际基线及 In Progress，保留其他修改和未跟踪日志。

限定管理端顶部搜索入口、输入焦点和文档结果跳转。激活入口后直接输入并提交，在搜索页再次激活要保留查询和筛选。文档标题与「查看详情」打开命中语言的现有文档入口，沿用现有权限检查。覆盖 FAQ/API 既有跳转。检索契约、索引、读者端、发布和历史修订功能在本次范围之外。

按 Issue 运行管理端 lint/test/build，并用真实 Core、Worker、Meilisearch 和 Chromium 验证中文提交、键盘焦点、窄屏、两种文档入口、非默认语言、撤权和空/错状态。记录命令、cwd、退出码、证据和缺口。先标 Review，再自审并按证据更新目标 Issue、注册表和 STATUS。仅本地提交本 Issue 改动；不推送、不合并、不部署。完成后报告提交、验证和下一条可执行任务，另附可复制的新会话提示词。
```
