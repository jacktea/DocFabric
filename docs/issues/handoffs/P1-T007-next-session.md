# 下一会话提示词 — P1-T007（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P1-T007 — Asset 存储、版本与默认 AltText**。
本提示词仅供下一会话获授权后执行，不启动其他 Issue，不推送、合并或部署。
继续使用 `codex/phase-1-knowledge-core`，保留已有修改。

## 必须读取与实际基线

读取 AGENTS.md、README.md、STATUS.md、PLAN.md Phase 1、docs/issues/README.md、
registry.json、phase-1/README.md、P1-T007.md；核实依赖 P0-EXIT / P1-T001 /
P1-T010 的 Done 与实际验收证据。阅读 T006 的 Issue/evidence/commands/audit、
全部 ADR（重点 001/003/004/006/008/009/010/016）、正式 OpenAPI 0.9.0、
api/PROTOCOL.md、111 cases / 264 exchanges / 28 sequences、生成 Go/TS 与 codegen 文档。
读取前 12 个迁移及 manifest/README、现有存储/worker/server 入口和 Docker/环境配置、
core 身份/权限/Document/draft/Revision 路由和八套真实集成。
读取最终 APPROVED 设计决定、REVIEW-INDEX、STATE-ACCEPTANCE-MATRIX、素材库/选择器
原型 `f5f6ecadf7ca4b28b1e19c302a8c1a86` 及附带纠正；本项不交付完整 UI。

现场记录：

```sh
git status --short --branch
git rev-parse HEAD
git log -1 --format='%H %s' -- backend/internal/core/revisions.go
node docs/issues/evidence/P1-T006-audit.mjs
```

T006 从实际 `79871977db5b4468a3a373d929ca218bc312d458` 开工，之后有实现与收尾提交；
实现候选为 `65a788d35b629cee65666750e44a437dd1800aca`，已 Review 后单独自审通过。
不要把该旧基线当成当前 HEAD。固定实际开工 HEAD 建 T007 新审计，保护旧审计/证据、
其余 Issue/Gate 与十二个旧迁移。main/origin/main/P0 分支保持
`ccd4c73cfead70bde532e6acd03796dc5267a6e3`，Phase 1 仅本地。
复核依赖与规格后 Planned → Ready → In Progress，登记 Owner/model/cwd/实际 SHA。

## 当前交付与本项范围

T006 已完成精确不可变 Revision、历史、正式提交/批准/退回/Locale 归档；
OpenAPI 0.9.0 的 31 操作均有 PostgreSQL 实现，12 迁移/35 表。
WorkingCopy 保存不建 Revision、不移动审核目标。批准只赋予未来发布解析资格；
无 Site/Publication 服务，无 Snippet/Asset 业务验证。T006 的 Locale 归档冻结该 Locale
的保存、建 Revision 和审核写入；Project/Space 归档继续冻结其范围写入。
draft token 仍是完整表示+actor/effective-role 派生的 wire token，不是数据库 nonce；
editorial ETag 又是独立上下文。保留 T005/T006 的完整冲突和触发器语义。

本项只交付 Asset 上传/读取元数据、替换生成新版本、默认 AltText、精确引用标识和
失败恢复。现场核实实际采用的 S3-compatible 开发服务（仓库使用 RustFS，不能凭旧计划
中的 MinIO 名称假设已换服务）。当前 OpenAPI 没有 Asset 业务端点；按本项授权先扩展
正式 OpenAPI/fixture/ADR/必要 forward migration 并生成，再实现。不以私有 DTO、
任意文件路径/公开 bucket、mock 上传或临时进程内状态冒充正式交付。
凭证只走实际环境配置，不写入代码、合同、证据、日志或提示词。

Asset identity 属 Project；替换追加不可变版本与不同对象键，保留旧字节/元数据；
引用默认 AltText 与 KDoc 节点覆写独立。无 Asset 审核状态机、不原位覆盖历史，
不自动改旧 Document Revision / Publication。沿四角色动作及 Project admission 鉴权，
不以 Audience/Owner/Collection/Organization 角色代替 Project grant。
先对照冻结规则明确上传/替换的归档与失败恢复边界；若正式依据冲突，记录文件/影响，
暂停受影响部分，不自行发明产品规则。不得扩到 Snippet、发布、搜索、翻译或完整 UI。

## 验收、本地交付和下一项

以真实 PostgreSQL + 真实 S3-compatible 服务 + HTTP 验证初次上传/读、替换追加、旧版本
可读且字节/hash 不变、默认/引用 AltText 分离、权限撤销/跨 Project masking/归档、
并发/幂等/失败重试、数据库与对象存储中间失败的一致性和清理，不用离线 fixture
替代集成。不声称尚不存在的 Publication 服务已经实测；保留八套 886 响应回归，
新增合同/表时更新所有显式清单与计数。

执行 pnpm toolchain:check/lint/test/build/validate-contracts/codegen:check、
core:integration、`PGDATABASE=docfabric_migration_smoke pnpm db:smoke`、
db:constraints、server:smoke、worker:smoke，以及本项真实对象存储验证；只用临时库与
隔离 bucket/对象前缀。记录 cwd/命令/退出码/失败修复/证据，超时或环境缺失记未验证。
实现后先 Review，再单独自审（明确非独立）或独立复核，通过才 Done；同步本 Issue
Execution Record、registry、STATUS、契约/ADR/fixture。只本地提交并报告实际 SHA。
完成后复核下一候选依赖，给出可复制新会话提示词，只准备、不自动执行。
