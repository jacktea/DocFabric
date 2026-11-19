# 管理端改造依赖版本快照

查询日：2026-11-17（Asia/Shanghai）。P2-E16 批次已收口（2026-11-18），本快照转为**历史参考**；实际采用版本以各 `package.json` 与 `pnpm-lock.yaml` 冻结值为准，工具链口径见 [../development/toolchain.md](../development/toolchain.md)。**规划与实现的分歧（如实记录）**：本快照提议 Node 升至 26.13.1，实际收口经用户确认**保持 24.12.0**（满足全部升级包 `>=22.x` 要求，见 [P2-T053 证据](../issues/evidence/P2-T053.md) 版本表）；pnpm 由 10.27.0 升至 **12.21.0**，其余依赖按快照表升级。[原始快照](admin-ui-dependency-snapshot.json) 记录官方 npm registry 地址、`dist-tags.latest`、发布时间、engines 与 peers；本次读取全部成功且无预发布版本。仅核实发布元数据，未安装、未声称组合兼容通过。

查询时点的工作指令（历史）：用户已明确采用最新稳定版本，T053 开工须重新核对并冻结精确版本。当时 Node 24.12.0、目标最新稳定 LTS **26.13.1**（27 为 Alpha 不选用），pnpm 当时 10.27.0、目标见下表。

| 依赖                     | 仓库当前直接版本 | 本次最新稳定快照 | 用途/范围             |
| ------------------------ | ---------------- | ---------------- | --------------------- |
| shadcn                   | 未安装           | 4.23.0           | 本轮技术栈            |
| tailwindcss              | 3.4.17           | 4.3.5            | 本轮技术栈            |
| @tailwindcss/vite        | 未安装           | 4.3.5            | 本轮技术栈            |
| react                    | 19.0.0           | 19.3.1           | 本轮技术栈            |
| react-dom                | 19.0.0           | 19.3.1           | 本轮技术栈            |
| vite                     | 6.2.0            | 8.3.8            | 本轮技术栈            |
| @vitejs/plugin-react     | 4.3.4            | 6.3.0            | 本轮技术栈            |
| typescript               | 5.9.3            | 7.0.2            | 本轮技术栈            |
| @types/react             | 19.0.10          | 19.3.0           | 本轮技术栈            |
| @types/react-dom         | 19.0.4           | 19.3.0           | 本轮技术栈            |
| radix-ui                 | 未安装           | 1.8.1            | 本轮技术栈            |
| @radix-ui/react-select   | 2.4.1            | 2.4.1            | 本轮技术栈            |
| @radix-ui/react-popover  | 1.3.1            | 1.3.1            | 本轮技术栈            |
| class-variance-authority | 未安装           | 0.7.1            | 本轮技术栈            |
| clsx                     | 未安装           | 2.1.1            | 本轮技术栈            |
| tailwind-merge           | 未安装           | 3.7.0            | 本轮技术栈            |
| tw-animate-css           | 未安装           | 1.4.0            | 本轮技术栈            |
| lucide-react             | 未安装           | 1.74.0           | 本轮技术栈            |
| react-day-picker         | 10.0.2           | 10.0.2           | 本轮技术栈            |
| @tiptap/core             | 3.32.0           | 3.34.0           | 本轮技术栈            |
| @tiptap/react            | 3.32.0           | 3.34.0           | 本轮技术栈            |
| @tiptap/pm               | 3.32.0           | 3.34.0           | 本轮技术栈            |
| prettier                 | 3.6.2            | 3.10.1           | 本轮技术栈            |
| playwright               | 1.64.1           | 1.65.1           | 本轮技术栈            |
| @axe-core/playwright     | 未安装           | 4.14.0           | 按需引入              |
| pnpm                     | 未安装           | 12.21.0          | 本轮技术栈            |
| @types/node              | 24.10.1          | 26.6.6           | 本轮技术栈            |
| @fontsource/inter        | 5.3.0            | 5.3.0            | 本轮技术栈            |
| material-symbols         | 0.48.3           | 0.49.0           | 逐步移除/过渡期间升级 |
| @tanstack/react-table    | 未安装           | 9.3.1            | 按需引入              |
| sonner                   | 未安装           | 2.0.8            | 按需引入              |
| prettier-plugin-astro    | 1.1.1            | 1.1.2            | 本轮技术栈            |

## 升级约束

- shadcn 是 CLI/源码分发工具，`4.23.0` 不能证明所有复制组件在该版本下冻结。T055 须记录 registry URL、获取时刻、原始源码指纹/可获取提交、许可证和本地定制。
- Radix 聚合包和独立包按生成组件实际使用选择；最终消除业务页直接导入和重复依赖，不为了版本表同时安装两套实现。选择 Radix base，不在同次迁移混入 Base UI 实现。
- React/ReactDOM、类型包、所有 Tiptap 家族包保持匹配；已经是最新的依赖不人为更换版本。
- 可选表格/Toast/axe 按任务实际需求引入。保留既有业务状态管理，不强制引入 React Hook Form、Zod 或新的请求库。
- Tailwind 4 / Vite 8 / TS 7 / pnpm 12 / Node 26 是显式大版本迁移，不用只改 package.json 代替兼容修复；浏览器支持矩阵按 Tailwind 和 Vite 要求的交集测试。
- TypeScript 7.0.2 来自 npm 官方元数据；常见 `/docs/handbook/release-notes/typescript-7-0.html` URL 在本次返回 404，不将其视为已读迁移指南。T053 应从官方仓库/版本发布记录取得与实际包一致的迁移依据，记录不支持的配置和工具行为。
- Prettier 升级可能产生跨 workspace 格式变化，只接受可证明的纯格式变动；锁文件变更需更新 codegen manifest，不能改变正式 API/KDoc/Publication 语义。
- Go、PostgreSQL、Meilisearch、RustFS、Astro 运行框架、业务合同/codegen 库不主动追新。共享前端工具链涉及的 workspace 均须回归；不能靠保留第二套旧 TS/React 回避统一目标。

## 官方来源

- [shadcn Vite 安装](https://ui.shadcn.com/docs/installation/vite)、[Monorepo](https://ui.shadcn.com/docs/monorepo)、[主题](https://ui.shadcn.com/docs/theming)。
- [Tailwind 升级指南](https://tailwindcss.com/docs/upgrade-guide)：CSS-first、Vite 插件、Preflight 与 utility 变化。
- [Vite 8 迁移指南](https://vite.dev/guide/migration)：构建工具与浏览器目标变化；从 Vite 6 起还需逐代阅读。
- [Node 官方发布表](https://nodejs.org/en/about/previous-releases)：26.13.1 Latest LTS；24.12.0 为 Node 24 LTS。
- 每个 npm 包的原始版本地址见 JSON，不以搜索摘要或记忆代替精确版本来源。

## P2-T053 实施冻结结果（2026-11-17）

- **Node 维持 `24.12.0`**（用户确认）：满足全部升级后与 T054/T055 待引入包的 `engines.node`（最高要求 `>=22.19.0` / `>=22.12.0`）；`@types/node` 对齐 Node 24 最新稳定版 **`24.19.2`**。
- **TypeScript 暂停升级 `7.0.2`、固定 `5.9.3`**（按 [ADR-051](../adr/ADR-051-admin-ui-system.md#p2-t053-实施基线修订2026-11-17) 并经用户确认）：`typescript@7.0.2` 移除 JS Programmatic API（`"main": null`），实测 `openapi-typescript@7.13.0`（已是 `latest`）运行期崩溃 `TypeError: Cannot read properties of undefined (reading 'createKeywordTypeNode')` 且 `pnpm peers check` 报 3 处 `unmet peer typescript`（根 `openapi-typescript@7.13.0` 与 `apps/site-renderer` 下 `zod-to-ts@1.2.0`/`tsconfck@3.1.6`）。保留 `5.9.3` 后 `pnpm peers check` 零冲突。
- **本批（P2-T053）已锁定并安装验证通过的最新稳定版本**：
  - `pnpm`: `12.21.0`（MIT；`pnpm-workspace.yaml` `allowBuilds` 显式放行 `esbuild`、`sharp`）
  - `react` / `react-dom`: `19.3.1`（MIT），`@types/react` / `@types/react-dom`: `19.3.0`（MIT）
  - `vite`: `8.3.8`（MIT），`@vitejs/plugin-react`: `6.3.0`（MIT）
  - `@tiptap/core` / `@tiptap/pm` / `@tiptap/react`: `3.34.0`（MIT）
  - `prettier`: `3.10.1`（MIT），`prettier-plugin-astro`: `1.1.2`（MIT）
  - `playwright`: `1.65.1`（Apache-2.0）
  - `material-symbols`: `0.49.0`（Apache-2.0）
  - 已为最新未改动：`@radix-ui/react-popover` (`1.3.1`)、`@radix-ui/react-select` (`2.4.1`)、`react-day-picker` (`10.0.2`)、`@fontsource/inter` (`5.3.0`)、`@apidevtools/swagger-parser` (`13.1.0`)、`@types/js-yaml` (`4.0.9`)、`json-schema-to-ts` (`3.1.1`)、`openapi-typescript` (`7.13.0`)、`openapi-fetch` (`0.17.0`)。
  - 合同/框架边界未升级：`ajv` (`8.17.1`)、`astro` (`5.4.2`)、`@astrojs/node` (`9.0.0`)。
  - 留待 T055：`shadcn` (`4.23.0`) 及共享 UI 组件包依赖。

## P2-T054 实施冻结结果（2026-11-17）

- **Tailwind CSS 4 精确锁定并验证通过**：
  - `tailwindcss`: `3.4.17` → **`4.3.5`**（MIT，npm `latest`；2026-11-06 发布）
  - `@tailwindcss/vite`: **`4.3.5`**（MIT，npm `latest`；peer `vite: ^5.2.0 || ^6 || ^7 || ^8`，与 `vite@8.3.8` 完全匹配）
- **已移除的 Tailwind 3 / PostCSS 依赖与配置**：
  - 移除 `apps/admin-web/package.json` 中的 `postcss` (`8.5.3`) 与 `autoprefixer` (`10.4.20`)；
  - 删除 `apps/admin-web/tailwind.config.js` 与 `apps/admin-web/postcss.config.js`；生产链路仅保留 `@tailwindcss/vite` 单一版本编译。
- **最低浏览器支持交集**：按 Vite 8.3.8（`Chrome/Edge >= 111`、`Firefox >= 114`、`Safari/iOS Safari >= 16.4`）与 Tailwind CSS 4.3.5（`Chrome >= 111`、`Safari >= 16.4`、`Firefox >= 128`）取交集，收口为 `Chrome >= 111`、`Edge >= 111`、`Firefox >= 128`、`Safari >= 16.4`、`iOS Safari >= 16.4`（同步写入 [toolchain.md](../development/toolchain.md)）。

## P2-T055 实施冻结结果（2026-11-17）

- **共享组件包（`packages/ui`，`@docfabric/ui`）精确安装并验证**：
  - 根 `package.json#devDependencies`：`shadcn` `4.23.0`（MIT）、`@axe-core/playwright` `4.14.0`（MPL-2.0）。
  - `packages/ui` 运行依赖：`radix-ui` `1.8.1`（MIT）、`class-variance-authority` `0.7.1`（Apache-2.0）、`clsx` `2.1.1`（MIT）、`tailwind-merge` `3.7.0`（MIT）、`tw-animate-css` `1.4.0`（MIT）、`lucide-react` `1.74.0`（ISC，发布于 `2026-11-17T06:12:51.800Z`，已在 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 显式豁免）、`sonner` `2.0.8`（MIT）、`react-day-picker` `10.0.2`（MIT）。
  - `packages/ui` `peerDependencies`：`react` `>=19.3.1 <20`、`react-dom` `>=19.3.1 <20`（实测工作区仅存在唯一 `react@19.3.1` / `react-dom@19.3.1`，`@docfabric/ui` 与 `apps/admin-web`、`packages/kdoc-editor` 解析同一实例）。
  - `packages/ui` `devDependencies`：`happy-dom` `21.0.4`（MIT，`engines.node >=20.0.0`，用于 Node 24.12.0 原生 `node --test` 真实 DOM / Portal / Keyboard 交互单测；`jsdom@31.0.1` 因要求 `node >=24.15.0` 不适用当前 `.node-version` `24.12.0` 而放弃）。
- **单一 Radix 原语收口与冲突剔除**：
  - `apps/admin-web/package.json` 已移除 `@radix-ui/react-popover`、`@radix-ui/react-select` 与 `react-day-picker`，统一改为依赖 `@docfabric/ui`（`workspace:*`）。
  - `shadcn@4.23.0` 上游 `new-york-v4/combobox.json` 依赖 `@base-ui/react`，违背单一 Radix base 冻结规则；本仓 `@docfabric/ui` `Combobox` 改用已冻结的 Radix `Popover` + `Input` + `ScrollArea` 原生组合实现，不引入 `@base-ui/react` 或 `@radix-ui/react-*` 散装重复依赖。
  - `apps/admin-web` 与 `packages/kdoc-editor` 已配置 lint 边界检查（[check-ui-boundaries.mjs](../../apps/admin-web/scripts/check-ui-boundaries.mjs) 与 [boundary.test.ts](../../packages/kdoc-editor/tests/boundary.test.ts)），禁止消费代码直接导入 `radix-ui`、`@radix-ui/*` 或 `@base-ui/*`。
- **上游 Registry 溯源**：28 项已获取的 `https://ui.shadcn.com/r/styles/new-york-v4/<item>.json` 与 3 项本地组合实现（`combobox` / `date-picker` / `icon`）的逐文件 SHA-256、CLI 版本、获取时间、上游提交 `e62c9435fff729a175f38983dee73b2cb4f6a069`、许可证（MIT）与本地定制说明已记录在 [packages/ui/UPSTREAM-PROVENANCE.json](../../packages/ui/UPSTREAM-PROVENANCE.json)。

## P2-T056 实施冻结结果（2026-11-17）

- **可选复杂表格适配器依赖精确安装并隔离验证**：
  - `apps/admin-web/package.json#dependencies` 安装 `@tanstack/react-table`: **`9.3.1`**（MIT；传递核心 `@tanstack/table-core@9.3.1` MIT；`engines.node >=20`、`peerDependencies.react >=18`，在工作区仅解析唯一 `react@19.3.1`）。
  - **严格服务端分页与隔离边界**：`@tanstack/react-table` 仅由 [TanStackDataTable.tsx](../../apps/admin-web/src/components/patterns/TanStackDataTable.tsx) 导入使用（v9 `useTable` + `tableFeatures({ rowPaginationFeature, rowSortingFeature, rowSelectionFeature })`，强制 `manualPagination: true` 与 `manualSorting: true`，严禁任何客户端分页/排序/过滤 row model），且未从 [patterns/index.ts](../../apps/admin-web/src/components/patterns/index.ts) 重导出；基础列表（如 `VersionManagementView`）保持使用轻量 [DataTable.tsx](../../apps/admin-web/src/components/patterns/DataTable.tsx)，实现构建产物与依赖完全分离（`VersionManagementView-*.js` 不包含 `@tanstack/react-table`）。
  - [check-ui-boundaries.mjs](../../apps/admin-web/scripts/check-ui-boundaries.mjs) 在 `lint`/`test` 期强制禁止除 `TanStackDataTable.tsx` 外的任何业务/模式文件导入 `@tanstack/react-table`，并全仓禁止导入任何客户端排序/分页/过滤 row model。
- **锁文件、Peer 与 Codegen 零漂移**：安装后执行 `pnpm peers check`（`No peer dependency issues found`）、Prettier 格式化 `pnpm-lock.yaml`、`pnpm codegen && pnpm codegen:check`，`tools/codegen/manifest.json` 仅更新 `package.json`/`pnpm-lock.yaml` 摘要，OpenAPI `0.66.0` / `175` operations 与全部 Go/TS 契约生成物零语义漂移。

## P2-T066 实施冻结结果（2026-11-18）

- **依赖清退与单 React 收口**：从 [apps/admin-web/package.json](../../apps/admin-web/package.json) 与 [apps/admin-web/src/main.tsx](../../apps/admin-web/src/main.tsx) 移除 `material-symbols` (`0.49.0`) 及字体 CSS 导入，全量图标由 `packages/ui/src/components/icon.tsx` 映射到 `lucide-react@1.74.0`（137 项显式映射 + `HelpCircleIcon` SVG 回退）。刷新 `pnpm-lock.yaml` 并执行 `pnpm peers check`（`No peer dependency issues found`）与 `pnpm why react react-dom -r`（工作区仅解析唯一 `react@19.3.1` 与 `react-dom@19.3.1`），`pnpm codegen && pnpm codegen:check` 后 `tools/codegen/manifest.json` 仅同步 `pnpm-lock.yaml` SHA-256，Go/TS 契约零漂移。
- **全局边界收口**：删除 11 个遗留 `common/*`/`theme/*`/`dialogA11y` 兼容层并撤销 `@docfabric/kdoc-editor/react` 的 `EditorDialog` 导出，同时在 [check-ui-boundaries.mjs](../../apps/admin-web/scripts/check-ui-boundaries.mjs) 接入全量 `admin-ui-migration-inventory.json`（155 现存 TSX + 3 保留 TS 辅助件 + 11 `retired_shims`）与原生 HTML/SVG/`contenteditable` 白名单约束，覆盖 `pnpm lint` 与 `pnpm test`。
