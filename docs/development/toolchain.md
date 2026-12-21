# 本地工具链基线（P0-T002）

本页描述实际已交付的根工具链。P0-T004～010 已接入正式 KDoc/Publication/OpenAPI、TS/Go validator/migration、AirPLM 资源与统一 HTTP 协议验证。P0-T011 增加 [可复现 codegen](../../tools/codegen/README.md)、实际 TS 子包与 fixture-only Go strict HTTP probe。P0-T012 新增 [PostgreSQL Migration](../../backend/migrations/README.md)；P0-T013 追加数据约束迁移与真实库约束验收；P0-T014 交付 [Go Server 骨架](../../backend/README.md)；P0-T015 交付 Outbox Worker 骨架（含 `0004` forward migration）；P0-T016 交付 [Admin Web 前端应用骨架](../../apps/admin-web/README.md)；P0-T017 交付 [Astro 读者端静态渲染器骨架](../../apps/site-renderer/README.md)；P0-T020 交付 CI 基线（[.github/workflows/ci.yml](../../.github/workflows/ci.yml)，见下方 CI 基线章节）；目录 README 不算模块。

P0-T012 新增 `pnpm db:migrate` / `pnpm db:smoke`。Node 标准库加现有 Docker/镜像内 psql，无新 npm/Go 依赖；PostgreSQL 17.2 及镜像摘要固定于 migration manifest。根 lint/test/build/validate-contracts 检查迁移输入归属与顺序，真实库验收单独运行 db:smoke，不能把静态输入检查当成真实数据库通过。

P0-T013 新增 `pnpm db:constraints`：同一隔离容器内先建空库与"T012 已交付前缀"升级库，再对两库运行同一套正反例（归属/同 Space membership/单 Primary、Document+Locale 唯一、修订单调分配与不可变历史、Snippet 单向批准、状态精确目标、WorkingCopy 乐观并发）。约束对象由 `0003_data_constraints.sql` 追加交付，不改写已应用迁移；db:smoke 的版本/表计数改为按 manifest 推导。迁移输入检查额外约束 plpgsql 布局（块 BEGIN 与美元引号同行），避免 runner 保守事务控制扫描的误报；这不放松任何已交付检查。

P0-T014 新增 `pnpm server:smoke`：先用迁移 manifest 的同一镜像构建一次性 PostgreSQL 容器（仅发布 127.0.0.1 随机端口，供 server 进程经 TCP 连接，这是与 db:smoke/db:constraints 无网络容器模式的唯一差别），应用全部迁移后运行真实 `cmd/server` 二进制，验证配置错误诊断、不可达数据库拒绝、`/healthz`/`/readyz`、Core 业务端点 501（不伪装成功）与绑定错误 400 分流、运行中真实连接、SIGTERM 优雅退出 0 及退出后无残留连接。backend 新增首个 Go 运行时依赖 `github.com/jackc/pgx/v5`（精确固定版本，Go 标准库无 PostgreSQL 驱动；npm 依赖与 pnpm lockfile 未变）。server 骨架的 Go 单元测试（配置校验/health/strict interface 适配）随根 test 的 `go test ./...` 执行。

P0-T015 新增 `pnpm worker:smoke` 与 `0004_outbox_worker.sql`（forward migration，只加 `outbox_events.last_error` 列，不改写已交付迁移；db:constraints 的升级前缀因此从位置切片显式固定为 T012 已交付的 0001–0002）。同一镜像的一次性容器应用全部迁移后：先运行 `DOCFABRIC_WORKER_DB_TEST=1` 门控的真实库 Go worker 测试（领取/成功、重试+退避、死信、并发恰好一次领取；未设门控时显式 skip，因此 `pnpm test` 不需要 Docker），再以双会话 psql 证明 `FOR UPDATE SKIP LOCKED` 锁边界（锁定行被跳过、事务回滚后重新可见=at-least-once），最后用真实 `cmd/worker` 二进制验证启动/领取/probe 成功/未注册事件类型按重试上限死信（attempts/last_error 如实记录）/双 worker 并发消费各恰好一次/SIGTERM 优雅退出与零残留连接。无新 npm/Go 依赖，lockfile 字节不变。

## 版本来源与安装

| 工具                         | 固定版本         | 唯一版本来源                                           |
| ---------------------------- | ---------------- | ------------------------------------------------------ |
| Go                           | 1.27.5           | 根 `.go-version`                                       |
| Node                         | 24.12.0          | 根 `.node-version`                                     |
| pnpm                         | 12.21.0          | 根 `package.json#packageManager`                       |
| TypeScript                   | 5.9.3            | 根 `package.json#devDependencies.typescript`           |
| Prettier / Node 类型         | 3.10.1 / 24.19.2 | 根 `package.json#devDependencies`                      |
| Playwright                   | 1.65.1           | 根 `package.json#devDependencies.playwright`           |
| @axe-core/playwright         | 4.14.0           | 根 `package.json#devDependencies.@axe-core/playwright` |
| shadcn CLI                   | 4.23.0           | 根 `package.json#devDependencies.shadcn`               |
| Ajv（KDoc/Publication 结构） | 8.17.1           | 根 `package.json#devDependencies.ajv`                  |
| @apidevtools/swagger-parser  | 13.1.0           | 根 `package.json#devDependencies`                      |
| @types/js-yaml               | 4.0.9            | 根 `package.json#devDependencies`                      |

P2-T053（2026-11-17）已将前端工具链与验证依赖统一升级并锁定：`pnpm` 12.21.0、`Prettier` 3.10.1（及 `prettier-plugin-astro` 1.1.2）、`Playwright` 1.65.1、`@types/node` 24.19.2、`React/ReactDOM` 19.3.1（`@types/react` / `@types/react-dom` 19.3.0）、`Vite` 8.3.8、`@vitejs/plugin-react` 6.3.0、`Tiptap` 家族 3.34.0、`material-symbols` 0.49.0。P2-T054（2026-11-17）随后将管理端样式构建迁移至 `tailwindcss@4.3.5` 与 `@tailwindcss/vite@4.3.5`（CSS-first tokens + `@source`），移除 `postcss` 与 `autoprefixer`。按用户确认，Node 保持 **24.12.0**（满足所有已安装与后续待引入前端包的 `engines.node` 要求）；按 [ADR-051](../adr/ADR-051-admin-ui-system.md) 暂停升级 `TypeScript` 7.0.2，保留 5.x 最新稳定版 **5.9.3**（因 `openapi-typescript@7.13.0` 运行期直接依赖 TS 5 JS AST API；P3-T084 后 `astro@7.5.2` 已不再依赖 `tsconfck`/`zod-to-ts`，Astro 不再是 TS 7 的 peer 阻塞项）。`pnpm` 12 通过 [pnpm-workspace.yaml](../../pnpm-workspace.yaml) `allowBuilds` 显式审计放行 `esbuild` 与 `sharp` 构建脚本。新增开发依赖继续使用精确版本，传递依赖由 `pnpm-lock.yaml` 固定。`engines.node` 仅声明支持的主版本范围（`>=24 <25`），精确版本由 `.node-version` 与根命令检查。Go module/workspace 的 `go 1.27.0` 是语言/最低版本要求，不是运行时安装版本；根命令使用 `GOTOOLCHAIN=local`，不隐式下载升级。

2026-12-19 P3-T084 将 `apps/site-renderer` 从 `astro@5.4.2` / `@astrojs/node@9.0.0` 升级到 **`astro@7.5.2` / `@astrojs/node@11.2.1`**；根 `typescript@5.9.3`、`openapi-typescript@7.13.0` 与 `api/openapi.yaml` 保持不变。Astro 7 使用 Vite 8 / Rolldown，renderer 镜像的 runtime-deps 裁剪改为 es-module-lexer 静态图扫描，不再依赖 esbuild。

管理端最低浏览器支持范围（P2-T054 依据 Vite 8.3.8 默认 `build.target: "baseline-widely-available"` 与 Tailwind CSS 4.3.5 官方兼容基线取交集）：`Chrome >= 111`、`Edge >= 111`、`Firefox >= 128`、`Safari >= 16.4`、`iOS Safari >= 16.4`。

安装方式：从 [Go 官方下载](https://go.dev/dl/) 安装 `.go-version` 指定的系统/架构版本；从 [Node 官方历史发行版](https://nodejs.org/download/release/) 安装 `.node-version` 指定版本。也可用支持这些文件的本地版本管理器读取同一来源。安装后在仓库根目录运行：

```sh
npm install --global "$(node -p 'require("./package.json").packageManager')"
pnpm install --frozen-lockfile
pnpm toolchain:check
```

安装命令从 `packageManager` 读取 `pnpm@版本`，不要改用 latest；无需依赖 Corepack 是否随 Node 安装。当前机器已安装所选运行时，无需重装。P0-T020 已交付 CI 基线（[.github/workflows/ci.yml](../../.github/workflows/ci.yml)）：读取 `.go-version`、`.node-version`、`packageManager` 与 lockfile，frozen install 并调用相同根命令（见下方 CI 基线章节）。2026-10-19 经用户授权推送后，[精确候选的远端 CI](https://github.com/jacktea/DocFabric/actions/runs/39217290737) 两个 job 已通过，首次失败与修复见 [Gate 补证据](../issues/evidence/P0-EXIT-CI.md)。

## CI 基线（P0-T020）

CI 定义在 [.github/workflows/ci.yml](../../.github/workflows/ci.yml)，`push`/`pull_request` 触发，两个并行 job 全部调用与本地验证相同的根命令；任何步骤失败即 job 失败，没有空命令、没有失败吞没：

- **`checks`**：ubuntu-latest 上按序执行 `pnpm install --frozen-lockfile` → `pnpm toolchain:check` → `lint` → `test` → `build` → `validate-contracts` → `codegen:check`。这覆盖 Go/TS 测试、lint/build 与 JSON Schema/OpenAPI/协议/codegen 合同校验；不需要 Docker。
- **`migration-smoke`**：同样的固定工具链与 frozen install 后执行 `pnpm db:smoke`——按迁移 manifest 固定 digest 重建一次性 PostgreSQL 容器（可重现服务准备）；失败时另有诊断步骤输出 `docker ps -a` 与残留容器日志。

版本固定与强制：

- Go 经 `actions/setup-go` 的 `go-version-file: .go-version` 安装；Node 经 `actions/setup-node` 的 `node-version-file: .node-version` 安装；pnpm 用上文同一文档命令 `npm install --global "$(node -p 'require("./package.json").packageManager')"` 安装；依赖经 `pnpm install --frozen-lockfile` 安装。
- 安装后的第一个校验步骤是 `pnpm toolchain:check`：实际 Go/Node/pnpm/直接依赖版本与固定来源不符即失败，杜绝"装错版本再检查"的漂移。
- CI workflow YAML 本身纳入根 `lint`/`format` 范围（Prettier 解析），格式漂移即 `pnpm lint` 失败。

边界与注意事项（如实）：

- **远端实际结果**：2026-10-19 用户授权推送后，初次 run 39216733177 因 Renderer 测试依赖已有 dist 失败；新增测试 before hook 实际构建 normal fixture 后，run 39217290737 在精确 head `7ba49cca99fe72c18474f2c7237c66809a0e1fb7` 的两个 job 均 success。Runner 实测 Ubuntu 24.04.5，Action 运行时弃用与镜像迁移提示保留在 [元数据与日志摘要](../issues/evidence/P0-EXIT-CI-run.json)；不以本地同命令代替远端结果。P0-T020 历史未运行证据保持原文。
- CI 基线不含 `db:constraints`/`server:smoke`/`worker:smoke`（不在本 Issue 验证清单内，仍为本地 Docker 验收；后续 Issue 如需可扩展）；没有生产部署、没有覆盖率门槛、没有 `--if-present` 式空命令。
- 构建缓存关闭（`setup-go` 显式 `cache: false`、`setup-node` 未启用缓存）：基线以可复现优先；未来启用时必须显式指定依赖文件路径并补验证。
- `db:smoke` 按 digest 匿名拉取 Docker Hub 镜像，可能受匿名拉取限流影响；失败时查看该 job 的诊断步骤输出。

## 根入口与当前覆盖

`pnpm lint` 与 `pnpm test` 会先通过 pnpm 的工作区依赖图构建包级检查所需的 JS 和声明文件。`pnpm build` 通过同一依赖图构建全部工作区应用和包，再构建 Go 模块。三个入口均可在冻结安装后直接执行。

| 命令                          | 实际行为                                                                                                                                                                                                                             | 当前适用范围                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `pnpm toolchain:check`        | 核对实际 Go、Node、pnpm 及已安装开发依赖精确版本                                                                                                                                                                                     | 运行时与直接依赖；传递依赖由 frozen lockfile 固定                                        |
| `pnpm lint`                   | Prettier check + TypeScript checkJs/noEmit + Go workspace/module 解析 + gofmt check + go vet + 迁移输入检查；逐包 lint（含 `packages/core-client`）                                                                                  | 根元数据、工具脚本、KDoc/Publication/API 合同、迁移输入、core-client 与 backend Go       |
| `pnpm format`                 | 对相同格式范围 Prettier write + gofmt -w；逐包 format                                                                                                                                                                                | 可修改文件，提交前审查差异                                                               |
| `pnpm test`                   | Node 原生 test runner 执行工具链、KDoc/Publication/AirPLM/OpenAPI/协议/codegen/迁移测试（含 TS/Go 矩阵与 158 个 HTTP transport 交换）；go test ./...；逐包 test                                                                      | 工具链、合同/协议/codegen/迁移输入与跨端一致；不是服务业务验收                           |
| `pnpm build`                  | `go build ./...`（backend Go 模块）+ 迁移输入检查；逐包 build（`packages/core-client` 编译输出 JS/d.ts）                                                                                                                             | backend 与 core-client 可编译；仍无前端/服务运行应用可构建                               |
| `pnpm validate-contracts`     | 校验 KDoc（最小正反例、49 条 validator 与 23 条迁移 TS/Go 比对）、Publication（四例、AirPLM 三包与资源摘要）、OpenAPI/协议（56 条基础与 140 交换/22 序列）、`codegen:check` 零漂移及迁移输入检查；未接 validator 或缺输入/漂移即失败 | 正式 KDoc/Publication/OpenAPI/协议、codegen 与迁移输入；不证明引用权限、批准或发布资格   |
| `pnpm server:smoke`（Docker） | 构建真实 `cmd/server`，对迁移后的隔离 PostgreSQL 17.2 实测配置诊断、health/readiness、业务 501 缺口、SIGTERM 优雅退出与连接不泄露                                                                                                    | Server 骨架运行行为；不证明业务授权、problem+json/428、并发或发布                        |
| `pnpm worker:smoke`（Docker） | 构建真实 `cmd/worker`，对迁移后的隔离 PostgreSQL 17.2 实测配置诊断、门控真实库 Go worker 测试、双会话 `FOR UPDATE SKIP LOCKED` 锁边界、领取/成功/失败重试/死信、双 worker 并发恰好一次与优雅退出                                     | Worker 骨架运行行为（at-least-once）；不证明业务 producer、索引器、构建器或 exactly-once |

退出码：0 = 本次适用检查通过；1 = 配置/工具/覆盖缺失或检查失败（子命令非零原样传播）；2 = 本次无适用对象，未验证。外层 pnpm 可能将子命令非零规范化，执行证据同时记录根进程与底层码。不能把退出 2 当作测试/构建/契约通过；未来 CI 对不适用的阶段处理必须明确，不能 `|| true`。

格式范围为根 package/workspace/lockfile/tsconfig/Prettier 配置、`scripts/` 工具代码、本页、API/KDoc/Publication 合同及实际子包（含 P2-T055 新增共享组件包 `packages/ui`，`@docfabric/ui`，其 `lint`/`format`/`test`/`build` 均接入根命令调度，且 `pnpm-workspace.yaml` 记录了经 P2-T055 核验并显式豁免 24 小时冷窗期的 `lucide-react@1.74.0`）；Publication 包内 SVG/TXT 不可变资源不交给格式工具，真实字节由 fixture 检查校验摘要。历史设计导出 HTML、原型、规划文档不批量格式化；TypeScript 检查覆盖工具脚本与 core-client 子包，没有向未来 React/Astro 模块强加构建配置。

## 跨端兼容验证（P0-T021）

`pnpm test` 自动发现 `scripts/contract-compatibility.test.mjs`，现有 CI 的 `checks` job 因而执行同一套新增测试，无须修改 workflow 或生成物。单独复验可运行：

```sh
node --test scripts/kdoc-validator.test.mjs scripts/kdoc-migration.test.mjs scripts/api-codegen.test.mjs scripts/contract-compatibility.test.mjs
```

在原有 49 条 KDoc、23 条迁移与 158 个完整 HTTP 交换外，新增三组 Publication 的 23 份内嵌 KDoc 各自原文、未来版本、非法 HTML 共 69 条 TS/Go validator 与 migration 完整结果比较；Renderer 对照完整 expected，并验证新版本/修订/语言干扰不能替代固定依赖；17 份 Publication 文档正文与 4 种 WorkingCopy 冲突上下文通过生成 TS client / Go strict HTTP binding 往返，共 21 个完整交换。失败路径须保留调用方本地输入。

HTTP 使用 T011 fixture probe；合成 WorkingCopy 封套只测试传输兼容，回退正文使用 actual Locale，未实现 Publication 到草稿的产品功能。Renderer 静态输出及正常/隐藏/回退页面由原有子包 SSG 测试实际构建验证。精确候选远端 CI 已通过；业务服务 501、有效权限、真实保存并发、审核与发布原子性均未因此通过。原联合材料在 [T021 证据](../issues/evidence/P0-T021.md)，本轮实际远端结果与 Gate 复核在 [CI 补证据](../issues/evidence/P0-EXIT-CI.md)，不自动启动 Phase 1。

本地若已导出应用的 `PGDATABASE`，迁移 smoke 须用 `PGDATABASE=docfabric_migration_smoke pnpm db:smoke` 显式选择一次性容器的数据库。现有 `psql()` 读取该变量，应用库名不会自动转换为 smoke 库名；T021 首次裸命令因此失败，显式指定后复验。此处只说明执行环境，不改写旧迁移或工具证据。

## 新内容接入规则

`packages/core-client` 是 T011 实际 TS 子包，其余应用仍只有 README；KDoc/Publication 纯 JSON 无编译输出，不添加占位子包来伪造 build。新增 JS/TS/Astro/Vue/Svelte 源码而未交付 package.json 时根命令失败；新增真实子包后必须提供本次动作对应的真实 `lint/format/test/build` 脚本，缺失即失败，不使用 `--if-present`。子包按目录稳定顺序执行；需要依赖拓扑构建的任务应在交付依赖时调整调度并补验证，不得用空脚本过关。

`backend/` 出现 Go 源码后自动接入各 Go module 的格式、vet、test、build。新增源码目录、workspace glob、生成物目录或其他语言时，所属 Issue 必须同步发现/覆盖规则。Go 的 `[no test files]` 只能说明编译检查，不能声称业务测试通过。

`api/`、`packages/kdoc-schema/`、`packages/publication-schema/` 的非 Markdown 合同内容必须明确接入真实 validator（只忽略 package/tsconfig 元数据及依赖/构建输出）。KDoc 当前注册 `schema.json`、`examples/valid.json`、`examples/invalid.json`、`fixtures/` 全部内容（四份基线 fixture、`cases.json` 矩阵与 `cases/` 正反例）、`migration/cases.json` 及三个调度脚本 `scripts/kdoc-contract.mjs`、`scripts/kdoc-validator.mjs`、`scripts/kdoc-migration.mjs`；还要求实际 Go 迁移实现与 `cmd/kdocmigrate/main.go`。缺任一必需输入或任一检查脚本失败即失败。迁移脚本执行 TS/Go 矩阵并逐条比较完整输出，不是发现目录即通过。其余合同/样例出现即退出 1，要求所属任务扩展覆盖；`fixtures/` 目录整体由 KDoc validator 认领，未在 `cases.json` 登记的 fixture 文件由 validator 自身拒绝。新增 `migration/` JSON 不自动接管，必须显式扩展工具链覆盖。全部无合同时仍 NOT_APPLICABLE（exit 2）。

Publication 精确认领 `schema.json`、`examples/valid.json`、`examples/fallback.json`、`examples/invalid.json`、`examples/invalid-reference.json` 与 `scripts/publication-contract.mjs`。出现 Publication 合同即要求全部输入，调度真实 strict Schema 编译、KDoc 正文及固定引用/Locale/导航一致性检查；缺输入、孤儿/未接管内容、错误预期均失败。根 test 自动发现 `scripts/publication-contract.test.mjs`；Publication 本项没有新增 Go validator，不声称新增双端等价验证。KDoc 49 条及迁移 23 条双端矩阵保持不变。

工具链测试使用临时目录模拟未来内容与失败，只验证检查分派和错误传播，不代表任何正式契约、服务或业务功能已实现。

P0-T008 在上述 Publication 检查后要求 `scripts/publication-fixture.mjs` 与其导出的精确
`publicationFixtureFiles` 清单（fixtures/cases.json、三个 Manifest、三个 expected、SVG/TXT）。
根验证逐项核对原 T007 合同、资源 SHA-256、预期正文/导航/固定依赖/Locale 告警；
所有缺输入、错误预期、额外内容均失败，没有目录级豁免。根 test 自动发现 fixture 测试，
覆盖正常/隐藏/回退和失败路径，另比较 23 份嵌入 KDoc 的 TS/Go 完整结果。
Publication 整体仍只有 Node 离线检查，未增加 Go Publication 行为或业务解析器。

P0-T009 精确认领 `api/openapi.yaml`、`api/fixtures/cases.json` 与
`scripts/openapi-contract.mjs`。出现 API 输入或检查器即要求全部输入，额外非 Markdown
合同文件仍拒绝。根验证使用 swagger-parser 的真实 OAS 3.1 schema/ref 验证，禁用
HTTP resolver；Ajv 2020-12 编译全部模型并验证 15 个操作的参数/请求/成功响应。
KDoc 直接引用正式 Schema 并复用原 validator（含重复块 ID），不复制私有模型。
根 lint/format 增加 `api/`，其余 checkJs/noEmit、源码发现和 Go build 保留；根 test
自动发现 OpenAPI 测试，含错误元结构/引用、预期保护、缺输入/unowned 防护与
49 条既有 KDoc 在 API 中的接受结论。56 条 fixture 只证明离线合同，真实 ACL、
保存并发/批准/发布和完整统一错误协议不在本项通过声明内；T010 后须复验。

校验器用法依据 [Swagger Parser 官方选项](https://apidevtools.com/swagger-parser/options.html)，
实际 13.1.0 支持能力以本仓库正反例运行确认；不以旧网页标题推断 3.1 不可验证。

P0-T010 在同一真实入口增加 `api/PROTOCOL.md`、`api/fixtures/protocol.json` 与
`scripts/api-protocol.mjs` 为必需输入；未拥有文件和缺输入继续失败。原 56 条
请求响应已迁移并按全部 15 操作配对复验；新增 140 个完整协议交换和 22 个序列。
检查实际 OpenAPI 的请求头、错误媒体类型、强 ETag、状态/错误码、批准/Locale/
identity 一致性、分页链完整性与幂等精确响应；自动发现协议测试，保持 checkJs/
noEmit、Go 源码发现与真实 build。没有新依赖或 Go HTTP 行为，lockfile 不变。
这些是离线合同证据；真实事务并发、ACL、快照存储、24 小时持久化幂等仍待业务阶段。

P0-T011 增加 `pnpm codegen` / `pnpm codegen:check`；后者及根 validate-contracts 会临时重生成并比较全部 Go/TS/fixture glue/manifest 字节，缺输入或漂移失败。Go 工具模块在 `tools/codegen`，版本与 sum 固定且不进入 runtime workspace；`packages/core-client` 提供实际逐包 lint/format/test/build，build 发出 JS/declaration，test 执行编译正反例。根 test 另外真实启动短暂 loopback httptest server，实际客户端与全部 15 个生成操作比较 158 个完整共享交换。原协议的 invalid 交换/序列继续由原 validator 负责。新增依赖精确固定，Redocly 缺失声明通过精确 json-schema-to-ts 补齐，未启用 skipLibCheck；checkJs/noEmit、实际 go build、缺输入/unowned/错误预期与源码发现防护保留。API/KDoc/Publication 合同与旧证据不变。生成类型、fixture replay 与编译不证明业务 ACL、事务并发、24 小时持久化幂等、发布原子性或 Gate。

参考：[pnpm 安装与兼容性](https://pnpm.io/installation)、[Go toolchain 与最低版本](https://go.dev/doc/toolchain)、[TypeScript checkJs](https://www.typescriptlang.org/tsconfig/checkJs.html)、[Prettier 精确安装](https://prettier.io/docs/install)。
