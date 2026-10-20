# 下一会话提示词 — P1-T008（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P1-T008 — Snippet 修订与消费者引用 API**。
本提示词仅供下一会话获授权后执行，不启动其他 Issue，不推送、合并或部署。
继续使用 `codex/phase-1-knowledge-core`，保留已有修改。

## 必须读取与实际基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、
registry.json、phase-1/README.md、P1-T008.md；核实依赖 P0-EXIT / P1-T006 的 Done 与
实际验收证据。阅读 T006/T007 的 Issue/evidence/commands/audit、全部 ADR（重点
001/003/004/006/008/010/015/016/017）、正式 OpenAPI 0.10.0、api/PROTOCOL.md、
135 cases / 323 exchanges / 32 sequences、生成 Go/TS 与 codegen 文档。
读取前 13 个迁移及 manifest/README（`snippets`/`snippet_revisions` 自 0001/0003 已有
表与不可变/单调触发器）、现有 core 身份/权限/Document/draft/Revision/Asset 路由、
`backend/internal/storage`、server 入口与 Docker/环境配置、九套真实集成。
读取最终 APPROVED 设计决定（规则 1：Snippet 精确已批准修订、消费者显式升级并重新提审）、
REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、复用内容原型 `63686ade1939488ba596880a439ccb65`
与复用内容编辑器原型 `ede9c4384b9646c786fbd4deb1dfd8a9` 及附带纠正；本项不交付完整 UI。

现场记录：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/assets.go
node docs/issues/evidence/P1-T007-audit.mjs
```

T007 从实际 `c797e4c0b4809bd57286e4018199b605e3d01d21` 开工，实现候选
`4b0db1ba40c507ee707316824d99112c461011f5`，单独自审修正提交
`6327972c1ea26548c848a53c6cb224b0ee396cb1`（显式 null 元数据拒绝、Asset 列表按
`COLLATE "C"` 字节序），随后有收尾提交。不要把这些旧提交当成当前 HEAD。固定实际开工
HEAD 建 T008 新审计，保护旧审计/证据、其余 Issue/Gate 与十三个旧迁移。
main/origin/main/P0 分支保持 `ccd4c73cfead70bde532e6acd03796dc5267a6e3`，Phase 1 仅本地。
复核依赖与规格后 Planned → Ready → In Progress，登记 Owner/model/cwd/实际 SHA。

## 当前交付与本项范围

T007 已完成 Project 级 Asset 库：OpenAPI 0.10.0 的 39 操作均有 PostgreSQL 实现，
13 迁移/39 表；Asset 字节存于 S3 兼容对象存储（本地 RustFS，server 必填配置），
`(assetId, version)` 为精确引用身份，替换追加不可变版本、默认 AltText 与 KDoc 节点
覆写独立。T006 的精确 Revision/编校、T005 的 WorkingCopy 条件保存、T010 的 ADR-010
权限链全部保留。KDoc `snippetRef` 已在正式 Schema 中要求 `snippetId` + 精确整数
`revision`；Publication 合同按 `(snippetId, revision, locale)` 绑定；`snippet_revisions`
主键为 `(snippet_id, revision_no, locale)`，批准为一次性配对 `(approved_at, approved_by)`。

本项只交付 Project 级 Snippet 的最小业务能力：Snippet identity 与草稿/批准修订 API、
引用位置查询、消费者 WorkingCopy 中 `snippetRef` 的精确已批准修订校验与显式升级校验。
当前 OpenAPI 没有 Snippet 业务端点；按本项授权先扩展正式 OpenAPI/fixture/ADR/必要
forward migration 并生成，再实现。不以私有 DTO、mock 或临时进程内状态冒充正式交付。

Snippet 归 Project；`snippetRef` 只能绑定同 Project、精确、已批准的 Snippet 修订，
引用校验沿 ADR-010 权限链；新 Snippet 批准不静默改写任何消费文档、已提交 Revision
或 Publication；显式升级只修改消费者 WorkingCopy（经 T005 的条件保存与 T006 的
重新提审路径），旧 Revision 的引用保持不变。不实现浮动 latest、自动同步、Snippet
发布或完整 UI。先对照冻结规则明确 Snippet 批准/归档与 Project 归档的写入边界；若正式
依据冲突，记录文件/影响，暂停受影响部分，不自行发明产品规则。

T007 自审记录的跨模块观察：其他列表查询（Project/Space/Collection/Version/Document）
按数据库区域排序而非协议的 ASCII 身份序，尚未被小写固定 id 的测试触发；本项若新增
Snippet 列表须用 `COLLATE "C"`，既有列表的修正归 P1-T012 联合验收判定，不在本项越界。

## 验收、本地交付和下一项

以真实 PostgreSQL + HTTP 验证 Snippet 创建/修订/批准、合法/未批准/无权限/跨 Project
引用拒绝、消费者保存与提审时的引用校验、显式升级前后历史正文与引用不变性、
并发/幂等/失败回滚，不用离线 fixture 替代集成。保留九套 986 响应回归（含 RustFS 的
Assets 套件，core:integration 已自动启动 RustFS）；新增合同/表时更新所有显式清单与计数。

执行 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、
core:integration、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、
db:constraints、server:smoke、worker:smoke；只用临时库与隔离容器。记录 cwd/命令/
退出码/失败修复/证据，超时或环境缺失记未验证。实现后先 Review，再单独自审（明确非独立）
或独立复核，通过才 Done；同步本 Issue Execution Record、registry、STATUS、契约/ADR/fixture。
只本地提交并报告实际 SHA。完成后复核下一候选依赖（P1-T011 需 T007/T008/T009 等全部
Done），给出可复制新会话提示词，只准备、不自动执行。
