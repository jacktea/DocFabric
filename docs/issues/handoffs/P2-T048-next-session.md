# P2-T048 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 仅执行 P2-T048「行内文档引用契约与兼容演进」。

接续基线是分支 `codex/phase-7-internal-knowledge-access` 上 P3-T015 的本地交付提交。先用 `git log -1 --format=%H --grep='^feat(publishing): validate document references in site candidates$'` 定位提交，核对实际 HEAD、暂存区和工作树差异，保留 P2-T048、P2-T049、P3-T016 的已有规划及其他会话改动。若 HEAD 有新提交，核对关系后记录实际基线。

必读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-2/README.md、docs/issues/phase-2/P2-T048.md，以及文档链接 Spec 第 6 节和 L10。读取已冻结 decisions、关联 REVIEW-INDEX 和状态矩阵、ADR-001/003/004/007/045、KDoc 与 Publication 正式 Schema、API 合同和 P3-T015 验收。核对 P3-T015、P0-T004～T007、P2-T001 的 Done 与实际证据。满足准入后登记 Planned → Ready → In Progress、Owner 与实际基线。

本项先比较 inline node 与 mark，再落正式 ADR、版本策略、文案与目标身份、稳定 occurrence、冻结 bindings、TS/Go 校验、共享正反 fixture 及必要的 OpenAPI/codegen。验证同块多引用、格式拆分和合并、嵌套链接拒绝、未知字段和版本处理、既有 V1 KDoc 与不可变历史 Publication 保真。梳理 Document / FAQ / Snippet、健康、发布预检、Worker、预览和 Reader 消费路径，明确旧读者兼容行为与生产写入启用顺序。允许依据实际合同细化 P2-T049 execution 规格，本次授权范围止于合同与兼容消费，写作入口、生产新写入、跨站引用和历史正文改写留待后续。

按 Issue 运行合同、TS/Go 共享矩阵、适用的 lint/test/build，以及有 API 变化时的 codegen:check。记录 cwd、命令、退出码、候选 SHA、失败及未验证项。先标 Review，再自审范围、差异、依赖、旧制品和证据，验收通过才标 Done/self_review_passed。同步 Issue、registry、STATUS，仅本地提交本项改动。报告结果并提供 P2-T049 可复制提示词。
