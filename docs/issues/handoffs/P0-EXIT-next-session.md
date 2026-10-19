# 下一会话提示词 — P0-EXIT 证据复核（只准备，不执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 仅复核 **P0-EXIT（Architecture Bootstrap Exit）**。本文件只准备，不执行；须由新会话明确授权 Gate 复核，不能据此启动 Phase 1 或远端执行。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、registry.json、GATES.md#p0-exit、PHASE-0 全部退出标准、ADR 索引与正文、最终冻结决定/选定稿及纠正/状态矩阵，以及 P0-T018/T019/T020/T021 的 Issue、evidence、commands 和审计。核对实际 Git 状态与全部 21 项依赖的 Done/复核证据，保留修改，沿用 `codex/p0-t001-workspace`。

T021 从固定实际基线 `e72f43fd728ba02f6e9e172bf841b5d4ce834cd4` 完成；本地交付 SHA 通过下列命令定位，不把自身 SHA 写入同一提交：

```sh
git log -1 --format='%H %s' -- docs/issues/evidence/P0-T021.md
git status --short --branch
git rev-parse HEAD
node docs/issues/evidence/P0-T021-audit.mjs
```

T021 审计仅在新变更前复跑；后续若修改 Gate/registry，建立该轮固定实际基线审计，不改旧 audit/commands/evidence。T021 新增 69 条 Publication KDoc TS/Go validator/migration 比较、完整 Renderer expected/精确依赖干扰测试、21 个跨契约生成 HTTP 交换；根自动发现，CI workflow、全部正式契约/生成物/四份迁移/Compose 未改。

T021 本地 frozen install/六项根检查/四个 Docker smoke 最终 exit 0。迁移 smoke 注意环境：若已有应用 PGDATABASE，显式 `PGDATABASE=docfabric_migration_smoke pnpm db:smoke`；首次裸命令失败已如实保留。Server/Worker 是真实隔离库 smoke，HTTP 兼容使用 fixture probe，不混淆为真实业务保存。持久 Compose/四个入口的完整启动与退出证据在 T018/T019，本轮未再启动持久栈。

**明确缺口与边界：**

- 远端 CI 从未实际运行，无 run URL/runner 结果。本地同命令通过不证明 GitHub Actions 已通过。当前没有 push/远端执行授权；准备完整、可审阅材料后，如需要获取远端证据，由用户另行授权，不自行 push、创建远端 Issue 或派发外部模型。
- Gate 旧文字 MinIO 与 T018 已批准 RustFS 替代决定需在本轮 Gate 复核范围内对齐，参考 ADR-002/PHASE-0/deploy 及 T018 实测，不重开产品决策。
- 启动、fixture、编译与文档不证明有效权限、真实业务并发、审核、搜索物理隔离运行路径或发布原子性；这些验收留相应后续阶段。

按实际标准记录 Gate 的 Owner/model、cwd/分支/HEAD、依赖和运行证据，核对缺口。证据不满足时保持未放行并明确恢复条件；满足后先 Review，再独立审查或单独自审并注明性质，通过才可 Done。不得因 21 项 Issue 全 Done 自动放行。只提交本地结果，报告精确 SHA 与限制。完成后提供下一新会话的可复制提示词（Gate 未放行则继续补缺口；放行后才准备 P1-T001，并核对正式契约、阶段依赖、范围、验收及本地提交要求），只准备，不自动执行。
