# 下一会话提示词 — P1-T005（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P1-T005 — WorkingCopy 保存与乐观并发**。
不启动其他 Issue，不推送、合并或部署。继续共用 `codex/phase-1-knowledge-core`。

## 必须读取与开工基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、registry.json、
phase-1/README.md、P1-T005.md；核实 P0-EXIT / P1-T004 Done 的实际证据，重点读取
P1-T004.md、P1-T004-commands.json、P1-T004-audit.mjs 和 ADR-014。
读取所有 ADR（重点 004/006/008/009/010/011/012/013/014）、api/openapi.yaml **0.8.0**、
api/PROTOCOL.md、api/README.md、102 个 fixture / 249 个协议交换及 28 个序列；
backend/migrations/manifest.json、0001～0010 和 README；core 的 projects/permissions/
permissions_guard/projects_http/collections/documents/versions、kdoc validator 与生成 Schema；
server 真实路由、六份 integration tests、生成 coreapi 和 core-client、codegen 文档。
不要把旧审计的固定断言改为迁就当前状态。

P1-T004 实现候选为 `b2fcdc0cf44413050f83fa72fd7f48943d79e90a`，之后有 Done/交接记录提交，
它不是下一会话的真实最新 HEAD。开工记录实际输出，工作区干净与否须现场核实：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/documents.go
node docs/issues/evidence/P1-T004-audit.mjs
```

main / origin/main / codex/p0-t001-workspace 仍固定
`ccd4c73cfead70bde532e6acd03796dc5267a6e3`；Phase 1 只本地。
保留现有修改。建立 T005 自己固定实际 HEAD 的审计。

产品依据：最终 APPROVED 决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、保存恢复与并发冲突
原型 `b6e1151d2e204b74982b204d931d1f32` 及本地纠正、Editor V2 五条微修正。
没有 UI 授权；保存恢复界面仍属 Phase 2，原型仅约束业务语义。

## 已有交付与本项范围

T004 已实现真实 HTTP 创建初始 Locale Document/Variant/WorkingCopy，Project/Space 管理列表，
Owner 初始标签、同 Space membership、正式 KDoc validator、同 Project 版本引用、默认值
仅作新建初始值、24h 持久幂等、15m 权限快照 cursor。T003 getDocument/updateDocument
仍只读取 identity/替换完整 membership，If-Match 绑定完整 Document 表示。
T004 六套真实集成 **590 条响应**，10 迁移 / 32 表、根检查和所有 smoke 通过（同模型自审）。
额外 Locale 聚合测试的第二 Locale 是 SQL seed，不代表已有翻译创建接口；Owner 更新
也无端点，不能把这些当成已经交付或自行扩大范围。

核实依赖与真实规格后 Planned → Ready → In Progress，登记 Owner/model/实际 HEAD/cwd。
实现合同已有的 `getWorkingCopy` GET `/documents/{id}/draft?locale=...` 与
`saveWorkingCopy` PUT 同路径。保留独立 opaque workingCopyVersion 与强 ETag/If-Match，
nullable expectedApprovedRevision，完整 title/Audience/适用版本/KDoc 替换。
通过正式 Go validator（含重复 block ID），版本引用复用 ADR-013/014；保存不得重新套用
Project 默认值，必须携带完整集合，不生成 Revision，不批准/发布。

严格按 PROTOCOL 处理 If-Match 缺失 428、畸形 400、HTTP 412 与领域 409 DOCUMENT_CONFLICT，
授权之后才暴露同 Document/Locale 最新 WorkingCopy 与可比较的精确批准基准；基准变化
不得伪造同源比较或静默覆盖。缺失变体、跨项目/不可见应同形 404；沿 ADR-010 Document
例外链，归档 Project/Space 冻结写入。请求失败保持原服务端正文；允许的合法重试可成功。
本项不是 POST，不凭空增加 Idempotency-Key 或新私有 DTO。

GET/PUT draft 表示/上下文变化需要同步 Document 元数据表示的 ETag 与未来列表快照语义；
当前 documentETag 绑定完整 identity 表示（含 Variant title/Audience/适用版本），不要留下
已变表示却可复用的旧条件值。批准基准变更的真实审核动作归 T006，本项可用显式 SQL
种子验证冲突上下文，诚实区分测试构造与已实现业务。
`/revisions` POST/GET 保持 501，提审/批准/退回、UI、Asset/Snippet/发布不在本项。
确需扩展正式 Contract 时先 OpenAPI/fixture/生成，再实现；发现冻结规则冲突时记录来源、
影响并暂停受影响部分，继续其余授权工作。

## 验证、复核与本地交付

实际 PostgreSQL/HTTP 验证：读写新建初始 Locale、精确读取/替换、双客户端相同 ETag
竞争恰一次成功、过期保存拒绝与合法重试、批准基准 null/相同/变化/已有精确修订的完整
冲突 payload、错误信息不跨 Document/Locale、权限撤销不泄露正文；非法 KDoc、重复块 ID、
不完整/非法版本集合、无权限/归档、持久化晚期失败均不破坏原草稿，不新增 Revision。
既有六套回归与 590 条真实响应保持；离线 fixture/mock 不代替集成。

运行根 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、core:integration、
`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、db:constraints、server:smoke、worker:smoke。
若新增迁移/fixture，所有显式清单/计数须同步。记录实际 cwd、命令、退出码、失败修复与
未验证项，不用应用数据库跑迁移 smoke。

实现后先 Review，再单独自审或独立复核（如实注明；同模型不能声称独立审查），通过后才
Done。同步本项 Execution Record、registry、STATUS、相关 ADR/正式合同/fixture，并建立
固定实际基线保护其他 Issue、Gate、历史审计与迁移。只本地提交，报告实际 SHA。
完成后按届时依赖选择下一候选，提供可复制新会话提示词，只准备、不自动执行。
