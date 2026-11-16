# P3-T017 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 仅执行 P3-T017「跨站点文档引用正式合同与消费兼容」。收到本项执行授权后，按 2026-11-16 已确认的 [ADR-049 D1–D6](../../adr/ADR-049-cross-site-document-links.md#人工决策) 执行。接续 `codex/phase-7-internal-knowledge-access` 上 `git log -1 --format=%H --grep='^docs(publishing): record cross-site reference decisions$'` 定位的 ADR 确认提交，核对分支、实际 HEAD、暂存区及工作树，保留其他改动。若实际 HEAD 已前进，核对祖先关系并记录实际基线。

必读 AGENTS.md、README.md、STATUS.md、PLAN.md、Issue 执行约定与 registry、Phase 3 增补、P3-T016 及其证据、P3-T017、ADR-049、验收矩阵、文档链接 Spec、ADR-001/003/007/008/041/045/048、冻结设计与状态矩阵，以及 KDoc、Publication、FAQ payload、OpenAPI 正式合同和 P2-T049 证据。复核 P3-T016、P2-T049 均 Done 及适用历史 Gate，登记 Ready，再登记 Owner、实际基线和 In Progress。

只做获批正式合同、TS／Go 一致校验、生成物、正反 fixture 和只读兼容，明确版本演进、投影掩码及消费端先行。写入默认关闭。生产导航、域名部署、作者入口、历史正文迁移与历史制品重写在本项范围外。按 X09、X11 的合同及兼容要求验收，运行适用根合同、codegen、测试、构建和 lint。记录实际命令、cwd、退出码、候选和未验证项，先登记 Review，通过自审后同步 Issue、registry、STATUS，提交仅含本项的本地 commit，并交付 P3-T018 的可复制提示词。
