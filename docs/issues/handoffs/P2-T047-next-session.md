# P2-T047 下一会话提示词

以下提示词由用户在新会话发送后，才构成该项实施授权；本轮未开始执行。

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T047「文档引用选择、章节定位与编辑闭环」。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、phase-2/README.md、phase-2/P2-T047.md、docs/design/document-links-spec.md，以及冻结 decisions、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、document-editor-v2。按 spec 阅读 ADR-001/003/004/007/045、KDoc/Publication/OpenAPI 正式合同。

规划基线为 codex/phase-7-internal-knowledge-access@828418c5d42a426817f045479a7292ea1537e470，规划时工作树干净；当前可能已有本轮规划文档或其他会话提交。先核对实际 Git 状态、HEAD、差异，不 reset/覆盖他人工作，沿用已有授权分支。

核对 P2-EXIT、P2-T034、P2-T046、P4-T009、P8-T002 的 Done 与实际证据；确认无冲突、规格完整后将本项 Planned → Ready → In Progress，登记 Owner 与实际基线。发现正式合同不足时先补合同与 fixtures，不写私有接口。

只实现现有 documentRef 的按权文档/章节选择、打开/更换/移除、保存保护、撤销重做和不可用状态。章节按当前 Locale 精确已批准修订；无批准变体仍可选整篇。遵循 spec L01/L02/L03/L11/L12，不实现 P3-T015、行内新语法、跨 Site/Project 或自动发布依赖文档。

运行适用的合同、lint/test/build、codegen:check 与真实 Core/浏览器验证，记录 cwd、命令、退出码、候选 SHA、失败/未验证项和证据。覆盖权限泄露、撤权缓存、保存失败/离线/冲突、键盘、390px/1440px。fixture 不代表集成。

完成后先标 Review，单独自审范围/差异/依赖/证据，通过才标 Done/self_review_passed（自审，非独立审查），同步 Issue、registry、STATUS。仅将本任务相关改动本地提交，不 push/merge/deploy；保留其他任务改动。报告本地提交与验证结果，并提供 P3-T015 的可复制下一会话提示词（目标、必读、Git 基线、范围、依赖、验收/自审、本地提交要求），不启动下一任务。
```
