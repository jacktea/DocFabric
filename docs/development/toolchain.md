# 本地工具链基线（P0-T002）

本页只描述实际已交付的根工具链。没有服务、前端应用、正式 Schema/OpenAPI、Migration 或 CI 实现；目录 README 不算模块。

## 版本来源与安装

| 工具                 | 固定版本        | 唯一版本来源                                 |
| -------------------- | --------------- | -------------------------------------------- |
| Go                   | 1.25.5          | 根 `.go-version`                             |
| Node                 | 24.12.0         | 根 `.node-version`                           |
| pnpm                 | 10.27.0         | 根 `package.json#packageManager`             |
| TypeScript           | 5.9.3           | 根 `package.json#devDependencies.typescript` |
| Prettier / Node 类型 | 3.6.2 / 24.10.1 | 根 `package.json#devDependencies`            |

保留 P0-T001 已用运行时，不追逐 latest。新增开发依赖使用精确版本，传递依赖由 `pnpm-lock.yaml` 固定。Node 24 满足 pnpm 10.27.0 的 Node >=18.12 要求；TypeScript/Prettier 均支持此运行时，实际安装与根检查另见执行证据。`engines.node` 仅声明支持的主版本范围，精确版本由 `.node-version` 与根命令检查。Go module/workspace 的 `go 1.25.0` 是语言/最低版本要求，不是运行时安装版本；根命令使用 `GOTOOLCHAIN=local`，不隐式下载升级。

安装方式：从 [Go 官方下载](https://go.dev/dl/) 安装 `.go-version` 指定的系统/架构版本；从 [Node 官方历史发行版](https://nodejs.org/download/release/) 安装 `.node-version` 指定版本。也可用支持这些文件的本地版本管理器读取同一来源。安装后在仓库根目录运行：

```sh
npm install --global "$(node -p 'require("./package.json").packageManager')"
pnpm install --frozen-lockfile
pnpm toolchain:check
```

安装命令从 `packageManager` 读取 `pnpm@版本`，不要改用 latest；无需依赖 Corepack 是否随 Node 安装。当前机器已安装所选运行时，无需重装。未来 P0-T020 的 CI 必须读取 `.go-version`、`.node-version`、`packageManager` 与 lockfile，使用 frozen install 并调用相同根命令；本项未创建 workflow，也没有 CI 运行证据。

## 根入口与当前覆盖

| 命令                      | 实际行为                                                                                                              | 当前适用范围                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `pnpm toolchain:check`    | 核对实际 Go、Node、pnpm 及已安装开发依赖精确版本                                                                      | 运行时与直接依赖；传递依赖由 frozen lockfile 固定 |
| `pnpm lint`               | Prettier check + TypeScript checkJs/noEmit + Go workspace/module 解析；已有 Go 源码时 gofmt check + go vet；逐包 lint | 根元数据与工具脚本；尚无业务模块                  |
| `pnpm format`             | 对相同格式范围 Prettier write；已有 Go 源码时 gofmt -w；逐包 format                                                   | 可修改文件，提交前审查差异                        |
| `pnpm test`               | Node 原生 test runner 执行工具链回归；已有 Go 源码时 go test；逐包 test                                               | 工具链防漏检/错误传播测试；不是业务测试           |
| `pnpm build`              | 已有 Go 源码时 go build；逐包 build                                                                                   | 当前无可构建模块，NOT_APPLICABLE，退出 2          |
| `pnpm validate-contracts` | 检测正式契约内容；未接真实 validator 时失败                                                                           | 当前无正式契约，NOT_APPLICABLE，退出 2            |

退出码：0 = 本次适用检查通过；1 = 配置/工具/覆盖缺失或检查失败（子命令非零原样传播）；2 = 本次无适用对象，未验证。外层 pnpm 可能将子命令非零规范化，执行证据同时记录根进程与底层码。不能把退出 2 当作测试/构建/契约通过；未来 CI 对不适用的阶段处理必须明确，不能 `|| true`。

格式范围为根 package/workspace/lockfile/tsconfig/Prettier 配置、`scripts/` 工具代码与本页。历史设计导出 HTML、原型、规划文档不批量格式化；TypeScript 检查目前只适用于工具脚本，没有向未来 React/Astro 模块强加构建配置。

## 新内容接入规则

`apps/*`、`packages/*` 当前均只有 README。新增 JS/TS/Astro/Vue/Svelte 源码而未交付 package.json 时根命令失败；新增真实子包后必须提供本次动作对应的真实 `lint/format/test/build` 脚本，缺失即失败，不使用 `--if-present`。子包按目录稳定顺序执行；需要依赖拓扑构建的任务应在交付依赖时调整调度并补验证，不得用空脚本过关。

`backend/` 出现 Go 源码后自动接入各 Go module 的格式、vet、test、build。新增源码目录、workspace glob、生成物目录或其他语言时，所属 Issue 必须同步发现/覆盖规则。Go 的 `[no test files]` 只能说明编译检查，不能声称业务测试通过。

`api/`、`packages/kdoc-schema/`、`packages/publication-schema/` 出现非 Markdown 契约内容时，当前 `validate-contracts` 会退出 1，要求相应正式交付接入真实 validator（只忽略 package/tsconfig 元数据及依赖/构建输出）。该保护没有假 Schema 或私有契约格式；P0-T004/T005/T007/T008/T009 等交付时必须替换此检测分支，验证有效与无效 fixture 并传播失败，不能永久保留 bootstrap skip。Migration 的实际校验由其所属任务交付。

工具链测试使用临时目录模拟未来内容与失败，只验证检查分派和错误传播，不代表任何正式契约、服务或业务功能已实现。

参考：[pnpm 安装与兼容性](https://pnpm.io/installation)、[Go toolchain 与最低版本](https://go.dev/doc/toolchain)、[TypeScript checkJs](https://www.typescriptlang.org/tsconfig/checkJs.html)、[Prettier 精确安装](https://prettier.io/docs/install)。
