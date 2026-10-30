# P3-EXIT — Phase 3 Publishing 联合门禁判定

- 日期：2026-10-30（Asia/Shanghai）；Owner / model：ZCode (GLM-5.3)
- 实际 cwd：`/Users/xiaogang/github/jacktea/DocFabric`
- 分支 / 基线：`codex/phase-3-publishing` @ `28d59fb35e7de31575b971977a9379043172f8c0`（P3-T014 关闭提交；开工与判定全程工作树干净，未 push/merge/deploy）
- 判定性质：对 `P3-T001`～`P3-T014` 十四项交付做**同模型证据复核 + 现场 HEAD 验收复跑**；对本 Gate 判定材料自身为**单独自审，非独立审查**。Gate 原状态 Planned / unowned / not_started（判定前 registry 核对）。
- 命令台账：[P3-EXIT-commands.json](P3-EXIT-commands.json)（17 条，含 1 条如实保留的环境失败重跑）；独立持久日志 `logs/P3-EXIT/`（000～015，`docs/issues/evidence/logs/P3-EXIT/`，`*.log` 按仓库惯例不入库）；台账分配/回写以 mkdir 互斥锁串行化；无超时判过。

## 1. 准入与基线

| 项 | 结果 |
| --- | --- |
| registry 状态 | P3-T001～T014 全部 Done / self_review_passed（14/14），P3-EXIT Planned / owner null |
| 交付基线固定审计 | `node docs/issues/evidence/P3-T014-audit.mjs` exit 0：13 changed / **1665 protected** / 101 Issue / 9 Gate / 26 迁移 / 89 操作 / 57 路径——契约（0.24.0）、fixtures、events schema、migration manifest 逐字节等于基线 |
| 前置 Gate | P1-EXIT、P2-EXIT 均 Done（registry） |
| 更早 P3 审计 | 未运行判定用途：T001～T013 固定审计在其各自关闭时点 exit 0，其后合法交付（含本判定登记）必然产生登记性漂移，失败属预期，不作阻塞（P2-EXIT 第二轮同类先例） |

## 2. 验收复跑（全部现场 HEAD，Go PATH=`$HOME/.go/go1.25.5/bin`）

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm toolchain:check` | 1 → 0 | 首跑 exit 1 为**环境失败**：login shell profile 重新前置 `~/.go/current/bin`（go1.26.10）覆盖注入 PATH；改 `bash -c` 后重跑 **Toolchain OK: Go 1.25.5; Node 24.12.0; pnpm@10.27.0; TypeScript 5.9.3**。如实保留两轮（001 / 001.r2） |
| `pnpm lint` | 0 | prettier / tsc(checkJs) / kdoc-tiptap-codegen check / gofmt -l（零输出）/ go vet 全过 |
| `pnpm test` | 0 | Node 61/61 + backend `go test ./...` 全 ok |
| `pnpm build` | 0 | 根构建通过 |
| `pnpm validate-contracts` | 0 | OpenAPI 0.24.0 / 89 操作 / 57 路径 |
| `pnpm codegen:check` | 0 | 生成物与契约一致 |
| `pnpm --dir apps/admin-web test` | 0 | **227/227** |
| `pnpm --dir apps/admin-web build` | 0 | 通过 |
| `pnpm db:smoke` | 0 | 26 有序版本、空库/升级/replay/drift 拒绝/事务性 DDL 回滚；表数断言恰 **71** 通过。注：脚本 PASS 文案硬编码 "66 tables" 为 T008 期滞后文案（断言与期望表清单已验 71）——非验证缺口，如实登记为观感项 |
| `pnpm db:constraints` | 0 | 冒烟 + 升级探针双通道全过 |
| `pnpm server:smoke` | 0 | 配置诊断/启动/健康/未认证拒绝/优雅退出零泄漏 |
| `pnpm worker:smoke` | 0 | claim/success/failure/retry/dead-letter/并发边界/优雅停机 |
| `pnpm core:integration` | 0 | **1975 真实 HTTP 响应（1855 前序 + 120 joint）/ 89 操作全覆盖 / 110 条来自 publishing-joint / 78 份真实 manifest 冻结 Ajv 校验 valid / 831 事件配对审计（31 来源 / 40 写操作）**——与 T014 交付基线计数完全一致；Go 侧 25 套件（133 个 RUN）全 PASS，含 `TestPublishingJointIntegration` |
| `node scripts/site-reader-core.mjs` | 0 | **14 PASS 段 / 183 组契约校验交换**（一次性 PostgreSQL+RustFS+真实 Core+真实 Worker+Astro 真实远程导出+无头浏览器） |
| `node scripts/admin-sites-core.mjs` | 0 | T001～T013 全部段落 PASS（6 条 PASS 行，合计 629+ 组交换）；重摄历史 PNG 119+ 张已恢复 HEAD 字节（`git status` 干净） |

## 3. 退出标准逐条判定

### 标准 1 — 真实公开 Help Center 从精确已批准内容构建、预览、激活与历史制品回滚：**Pass**

现场运行证据（当前 HEAD，013/014 日志）：

- `TestPublishingJointIntegration` 一条链走完：真实编校 API 产出三篇批准文档 → sources 解析（rawReferences=dedupedCandidates=3、en usable=3）→ Audience 门禁 422 → 确认 201 → 不可变快照 → 鉴权预览 → 真实 Worker 构建 ZIP → 比较令牌确认显式激活 → 匿名 `getPublicSitePublication`（manifest + pinned 资源字节）→ 精确修订冻结（pin #1 → 新快照 pin #2 → 回滚回 #1）→ 默认版本 future-only → 升级失效 → 故障注入构建失败零 head 变化 → 显式重试成功 → 二激活 → 制品回滚（双方 sha256 不变）→ 历史 → Space 归档排除 → Project 归档保站 → 停用 404 先于存储。
- 读者旅程：`publication built and activated` → `anonymous public reader serves the exact activation head (manifest + pinned resource)` → `astro remote export complete; internal ids absent` → 桌面/键盘/三档响应式阅读 → `second publication live; first artifact byte-identical` → `rollback reuses the historical artifact for readers` → P3-T014 联合段（预览门禁 422 → 管理员确认 → 真实 Renderer 匿名服务 Customer 分类）→ 归档保站/显式停用。
- 前置链路证据：P3-T005 快照 Ajv 校验、T006 Worker 制品、T007 预览过期、T008 激活、T009 回滚复用、T010 匿名 API + Astro 读者模式（各 Issue 证据）。

### 标准 2 — 来源去重、Locale 缺失/回退、Audience 风险确认、站点负责人授权、归档/停用均验证：**Pass**

- **来源去重**：联合套件 rawReferences=dedupedCandidates=3；T002 套件 raw 9 vs 去重 7（重叠来源不重复计数）；管理端旅程 `dedup 5→4 vs archived 4→3`。
- **Locale 缺失/回退**：T002 套件逐语言六桶（usable 2 / 缺失 1 / 无批准 2 / 版本不符 1 / 归档变体 1；zh-CN 显式回退 2 且缺失隐藏 4）；旅程 `zh hide/no-approval and en explicit fallback 2`；T005 manifest `actual=default·fallback=true`；T010 读者端显式回退徽标。
- **Audience 风险确认**：T011 套件（集合完全相等、缺失/多余逐指针、仅管理员确认、幂等/换体 409、失效派生重算）；联合链路快照 422（publications 0 行零副作用）→ 管理员精确集 201 → 快照 201；读者段 `preview gate 422 → admin-confirmed Customer classification publicly served`；旅程 `administrator-only confirm, live gate relaxation and staleness re-422, non-admin owner read-only`。
- **站点负责人授权**：viewer 403 全链 12 处（sources 读/解析/风险读确认/快照/构建/激活比较与执行/回滚/停用/预览列表）；非管理员负责人解析/预览/构建/激活准入、风险确认 403；跨组织管理员掩蔽 404；激活/回滚令牌主体绑定（跨主体 409）。
- **归档/停用**：Space 归档——head 不动、新快照排除（archivedSpaces=1）、旧快照新构建 409 ARCHIVED、历史制品 sha 不变、`archived_sources` 告警；Project 归档——公开读取仍 200、新构建 409、回滚 409、仍可显式停用；停用——同形 404（type/code/title 全等）**判定先于存储访问**（删除 head 制品后仍 404 不暴露 503）、停用期间 head 切换不改 404、viewer 停用 403。

### 标准 3 — 固定依赖与原子激活在失败/重试/并发下保持，旧 Publication 不被编辑/批准/替换素材追写：**Pass**

- **不可变**：`publications_immutable` 触发器拒绝可信直连 SQL UPDATE/DELETE（T005 套件正反例 + db:constraints）；后续批准/素材 v2/主题编辑后既有快照**字节不变**（T005 套件 + 旅程 `byte-stable under later approvals`）。
- **失败/重试**：删除 RustFS 被固定素材 → 真实 Worker 终态 failed、零制品、**当前 head 与制品摘要不变、公开读取不变**；显式重试（retryOf=failed）新候选成功（联合套件）；投递重试耗尽原子落账 BUILD_INTERRUPTED/失败历史/inbox/死信且显式重试仍可用（T006 套件）。
- **原子激活/并发**：Org/Project/Site 锁下单事务切指针与 head；并发单胜、A→B→A 由 head generation 防护；激活/回滚令牌绑定 principal/Site/target，跨主体 409 ACTIVATION_CONFLICT（联合套件第 1 轮失败即该语义运行证据）；24h 幂等重放保原记录、换体/换目标拒绝（T008/T009 套件）。
- **旧 Publication 不追写**：批准修订 #2 后旧 manifest 字节不变、旧制品 sha 不变、公开读取仍 pin #1；素材替换新版本不改旧制品；回滚复用历史 ZIP 不重建（双方 sha256 不变）；快照后站点草稿行与 `current_publication_id` 零写入（集成逐字节断言）。

## 4. 判定

**退出标准 1、2、3 均 Pass。** 三条标准均以当前 HEAD 现场运行证据判定（不引用过期结论），前置 Issue 证据作为语义链索引核对一致。无超时判过；唯一失败（001 首跑）为环境 PATH 解析，非产品缺陷，重跑通过后如实双录。

## 5. 限制与如实登记（不改变判定）

- 读者搜索（Phase 4）、FAQ（Phase 5）、API 阅读（Phase 6）、受限站点运行时鉴权（Phase 7）、分析（Phase 8）保持诚实未开放态，不在本 Gate 范围。
- 自动激活（事前勾选+零告警）与并发激活竞争深矩阵、停用幂等重放/指纹冲突深矩阵保留在 T008/T012 各自套件内持续验证，本 Gate 以其现场复跑通过为据。
- `scripts/db-smoke.mjs` PASS 文案硬编码 "66 tables" 与真实断言（71，T012 起更新）不一致——观感滞后，非验证缺口，留待后续任务顺手修正（不属本 Gate 修复范围）。
- 截图不证明权限或发布原子性；原子性/权限结论以 Go 套件与契约校验交换的运行断言为准。
- 本判定为同模型自审复核，非独立审查。

## 6. Gate review

**Done / self_review_passed（自审，非独立审查）**。判定材料复核范围：本文件与台账逐条对照运行日志、GATES/registry/STATUS/phase-3 README 同步差异、日志目录与引用一致、历史文件零改写（截图恢复 HEAD 字节后 `git status` 干净）。固定基线审计 [P3-EXIT-audit.mjs](P3-EXIT-audit.mjs) exit 0（8 changed / **1674 protected** / 102 Issue / 8 其他 Gate / 26 迁移 / 89 操作 / 57 路径 / 17 台账条目）——契约/迁移/事件与业务代码零改写、三条退出标准勾选与登记一致、台账必备命令最新轮全 0。放行 Publishing 阶段；不自动启动 Phase 4，不 push/merge/deploy。下一候选仅准备 [P4-T001 交接](../handoffs/P4-T001-next-session.md)。
