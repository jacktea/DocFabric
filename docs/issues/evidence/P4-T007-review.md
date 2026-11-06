# P4-T007 自审记录（self-review）

- 复核者: ZCode (deepseek-v4.1-flash-eco)，**同一执行者自审，非独立审查**
- 日期: 2026-11-06（Asia/Shanghai）
- 基线: `codex/phase-4-search` @ `659710369bfb10aa81099d29fb0bca2e045f8ef3`（继承交付物未 commit，按工作树 sha256 pin）
- 结论: 通过（自审）；未发现需要阻断交付的产品缺陷；发现并修正的均为本项脚本/断言自身问题（见下），产品实现与契约未被修改。

## 范围与差异复核

1. `git status` 与 `P4-T007-audit.mjs` 的 owned/pinned 划分一致：本项新增 5 个证据/交接文件，修改 8 个文件（STATUS、ADR-030、registry、P4-T007 规格、phase-4 README、三个真实栈脚本）；其余 82 个继承交付文件按认领时 sha256 pin 未漂移（截图 pin 因复跑刷新已单独登记）；基线受保护文件 1944 个逐字节不变。
2. 零生产代码变更：`git diff --stat` 不含 `backend/`、`api/`、`packages/`、`apps/`；OpenAPI 0.30.0/91 操作/59 路径、cases 289、protocol 694、迁移 28/73、事件 31/40、投影矩阵 17 条全部不变。
3. registry 仅两处漂移：P4-T004 依赖口径更正（Done/execution/owner/review，证据与交付物不动）与 P4-T007 自身推进；其余 Issue/Gate 与基线逐字段一致（审计断言）。

## 冻结产品语义逐条对照

1. **Project/Space 分离与 Document 归属**：矩阵只读/只改既有结构，未引入跨 Space/Collection 行为。
2. **编校与发布分离**：管理端重建覆盖四编校态；读者重建只读 `publications.manifest`，候选快照/构建/WorkingCopy 编辑不进入读者索引（M4/M5 + 既有 PASS 复跑）。
3. **KDoc/Tiptap**：本项不触碰编校格式。
4. **Snippet/Asset**：本项不触碰。
5. **角色与构建/激活/回滚**：矩阵验证停用（授权撤回）与激活 head 绑定；未新增角色规则。
6. **Locale 回退**：读者重建沿用既有 manifest 投影，未改回退呈现。
7. **构建与激活分离**：候选构建未激活时读者重建仍只写 serving head（M5）；未把构建事件当读者触发。
8. **归档语义**：管理端归档 Space 文档仍可检索（P4-T002 场景复跑 PASS），读者侧不涉及。
9. **默认产品版本**：本项不改版本适用规则。
10. **两套索引/查询物理隔离**：管理端重建不触碰 reader 索引（M1 内 404 断言）；读者重建前后 admin 索引字节不变（M7）；权限只在查询期解析（M11）；浏览器不直连引擎（未改前端）。
11. **Analytics 口径**：拒绝路径零明细（M11/M12/M13），空 `q` 不计数（M11 用空 `q` 浏览器断言保持 P4-T006 的 8 条精确证据）；未新增指标面。
12. **Phase 9 能力**：未引入 AI/实时协同。

## 对抗式检查（逐项）

| 检查                                         | 结果                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 重建「第二次 deleted=0」是否真实而非断言空转 | 首轮发现 `filter=` 前缀缺失导致 `JSON.stringify(undefined)` 让断言空转；修正为显式 200/`results` 校验后，两次真实重建均通过（M1 日志 PASS） |
| 引擎故障时重建是否可能先删后写               | 读实现确认 Reconcile 均「先写、成功后才删除」；真实栈 exit 1 后重启逐字节比对旧索引不变（M2/M6）                                            |
| 收件箱命中是否真的没有引擎任务               | 用 `/tasks` 总数不变断言（M8）；崩溃重放要求任务数增加 + 文档字节不变（M9），两者区分去重与重放                                             |
| 权限事件是否真的零投影                       | 先授予再删除直接授权（0006 触发器产生 `space_grant` 事件），Worker 冻结时事件 pending、解冻后 inbox 0 行、索引字节不变（M11）               |
| 授权撤回是否可能依赖索引重建                 | Worker 停止时撤权/停用后立即断言查询结果（M11/M12），family 在停用时仍物理存在（M12）                                                       |
| 停用后旧 family 是否可能被查询命中           | 查询期 `LoadServingPublication` gate + 停用即时 404 断言（M12）；重建删除 family 后 Worker 只确认                                           |
| 读者重建是否可能混入候选                     | cycle4 候选构建存在且未激活时重建仍写 cycle3（M5），索引无 cycle4 键                                                                        |
| 重复投递是否可能产生重复结果                 | 收件箱 `(consumer,event_id)` 唯一行断言 + `documentKey` 唯一性 + 文档集合字节不变（M8/M9）                                                  |
| 历史审计是否被放宽                           | 未改任何历史审计文件；三个历史审计 exit 1 如实登记，未把失败说成通过                                                                        |
| 截图 pin 漂移是否被隐藏                      | 4/6 张 P4-T005 截图因复跑重写，审计 pin 刷新并在证据/偏差中登记（内容仍为同一搜索页状态）                                                   |
| 指标计数是否被矩阵污染                       | M11 的裁剪/恢复用空 `q` 浏览与 404（ADR-031 不计检索），管理端仍为 8 条明细/1 条零结果（P4-T006 断言原样通过）                              |
| 是否新增未授权契约面                         | 无新 OpenAPI/事件/迁移/索引字段；`pnpm validate-contracts`/`codegen:check` 通过                                                             |
| 浏览器直连引擎扫描                           | 未改 apps/packages；`pnpm validate-contracts` 的隔离扫描 0 违规                                                                             |
| 未 commit 继承交付物是否被破坏               | 82 个 pin 全部匹配；未 reset/覆盖/清理；本项在用户授权下另做本地 commit                                                                     |

## 发现的缺陷与处理（均为本项脚本自身）

1. `admin-search-core` 新增列表断言首轮漏 `filter=` 且未校验状态码 → 修正并重跑。
2. `reader-search-core` 跨投影快照断言首轮在 200 场景提前消费 response body（`Body is unusable`）→ 改为仅非 200 读 text。
3. `reader-search-core` 的 `rebuildEnv` 捕获了重启前的 Meilisearch 端口 → 改为每次调用重建环境（Docker 重启会重分配端口）。
4. 管理端撤权矩阵首轮只设置 `permission_mode` 并删除不存在授权 → 无事件产生，断言失败；改为真实的「授予→删除」生命周期（这也是 0006 触发器语义的正确体现）。
5. 首轮用非空 `q` 裁剪断言导致 P4-T006 的 8 条明细计数变为 10 → 改用空 `q` 浏览与 404，保持 P4-T006 证据精确（ADR-031：空 `q` 不计检索）。

产品代码未因上述问题修改；`backend/` 无 diff。

## 终态复跑

见 [台账](P4-T007-commands.json)。全部 cwd=仓库根：

- `node docs/issues/evidence/P4-T007-audit.mjs`（In Progress/Review/Done）exit 0；
- `pnpm toolchain:check`、`lint`、`test`、`build`、`validate-contracts`、`codegen:check`、四项 smoke、`pnpm core:integration`、`cd backend && go test ./...` 全部 exit 0；
- 四个真实栈脚本 exit 0，新增与既有 PASS 行齐全；
- 历史 `P4-T004/T005/T006-audit.mjs` exit 1（预期漂移，如实双录）。

## 自审结论

- 交付范围与 Phase 4 授权一致：只做 P4-T007，不启动 P4-T008，不 push/merge/deploy。
- 三条业务验收（读者不混入 Draft、重复投递无重复结果、授权撤回不依赖旧索引）均有真实栈证据且与冻结隔离语义一致。
- 未验证项已在证据文「矩阵未覆盖/未验证项」如实登记；独立复核未发生。
