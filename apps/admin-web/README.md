# Admin Web

React + TypeScript + Vite 管理端应用骨架，由 [P0-T016](../../docs/issues/phase-0/P0-T016.md) 交付。

## P2-T005 编辑器

文档列表或空间目录的打开动作可进入 `#/project/airplm/documents?documentId=doc-1&demo=editor`。该模式明确标注内存演示；`context=<collectionId>` 保留目录 occurrence。取消 `demo` 使用真实 Core HTTP 客户端，默认同源 `/api/v1`。

## P7-T008/P7-T009 登录与控制台会话

管理端不再收集 API 地址或 Bearer 凭证。启动时调用 `GET /api/v1/auth/session`：未登录显示 `#/login` 登录页（邮箱+密码；可选企业 SSO 组织入口），登录后从 `GET /api/v1/auth/organizations` 选择/切换组织，所有请求使用同源 `/api/v1` 和 HttpOnly `docfabric_session` cookie。首次使用临时密码会进入强制改密页；用户菜单提供修改密码和退出登录。组织管理员在成员页创建本地账号、重置密码、停用/启用账号；身份集成页旁的“API 令牌”页为第三方集成签发组织范围 Bearer 令牌。

Core API 的 Bearer 令牌仍用于第三方集成和可信自动化，但控制台不再保存或传递它。生产入口必须将同源 `/api/v1` 反代至 Core（cookie 依赖同源）；自 P3-T028 起也可用 `pnpm console:embed` 把生产产物嵌入 `docfabric-server`，由 `/admin/` 同源托管，无需自建反代。本地开发使用 Vite 代理，若 Core 使用 HTTP 需设置 `DOCFABRIC_SESSION_COOKIE_SECURE=false`，并为写请求配置 `DOCFABRIC_CONSOLE_ORIGINS=http://127.0.0.1:5173,http://localhost:5173`。`?demo=fixture` 仍是显式离线夹具模式。

编辑器使用 Tiptap 3.34.0 与 `@docfabric/kdoc-tiptap`，草稿保存只写 WorkingCopy。提审先创建 Revision，再提交精确目标；中途失败保留幂等键与目标。Properties 已提供受众/适用版本、同 Space 集合归属与 Primary、合法引用编辑。追加 Locale 变体仍因正式契约缺口受控暂停；修订审阅与差异归 P2-T008。Snippet/Asset 节点保留精确引用，当前显示引用卡，不解析外部资源。历史窗口显示最近 100 条修订。

P2-T007：1200ms 自动保存，单请求串行并保护保存期间的新输入。断网、409/412 或网络错误暂停自动保存；重连后明确提示核对。未保存 KDoc 缓存在浏览器 localStorage，按服务地址、Organization、Project、当前账号、Document 和 Locale 隔离，各页面独立 writer/generation；不保存 Bearer 凭证。重新进入需先成功加载授权文档，再明确选择恢复或二次确认丢弃。浏览器禁用存储、缓存损坏或容量不足会明示，输入继续保留在页面中。

比较界面仅在同文档、同语言、同批准基准下展示双栏块/文本与行级差异。批准基准变化时保留本地输入并禁止差异比较/替换；可复制完整 KDoc 或返回编辑器。核对后完整替换服务器草稿是用户显式动作，继续使用强 If-Match 防止比较后再次发生的并发写入；不自动合并、不创建 Branch/Revision。不覆盖其他页面缓存，确认丢弃后禁止旧页面卸载回调重建缓存。

Project Hub、列表及 Space 入口默认使用真实 Core 服务；只有 `?demo=fixture` 才使用离线 fixture。登录后组织与项目上下文来自会话。真实编辑器严格校验 Document 的 Project 与当前 Shell 一致，未知/跨项目文档拒绝加载。可通过独立的真实集成脚本复验浏览器闭环：

```sh
pnpm build
node scripts/admin-editor-core.mjs
node scripts/admin-web-screenshots.mjs
```

前者使用一次性 PostgreSQL/RustFS、Core 进程和 Chrome，验证请求/响应的正式 OpenAPI，以及数据库修订数、冲突、离线恢复、批准基准变化、精确审核、权限撤销和父级归档；不会访问现有业务数据库。后者使用显式 fixture 验证浏览器交互并追加当前 Issue 截图，不覆盖前序图片。

## 架构与设计规范

本应用骨架严格遵守 [最终设计决定](../../docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved) 与 [选定原型索引](../../docs/design/REVIEW-INDEX.md)：

1. **作用域双层解耦（Scope Separation）**：
   - **Organization 级 — Project Hub（组织项目中心）**：
     - 原型来源：`40d2538ce25d448aa1792a7798d11432`，组织切换浮层 `5dd46fc9aeaf4c1b8296a782163f52b4`。
     - 负责企业/组织维度的项目聚合、统计横幅、最近访问、全部项目卡片/列表、新建项目入口与组织切换。
     - 组织的切换与新建入口**严格收敛于 Project Hub**。
   - **Project 级 — Project App Shell（统一项目壳）**：
     - 原型来源：`56ee1707da574ef894916e0c41cb9e51`，项目切换浮层 `31cf40a88063478583b8063f78d5694c`。
     - **Project 内不设组织切换器**（设计冻结决定 A.1）：侧栏顶部仅保留单一 **Project Switcher**（项目名称为第一标识，所属组织作为副标题上下文）。
     - 点击 Project Switcher 弹出浮层仅列出当前组织可访问的项目列表及返回项目中心入口，不提供跨组织切换。
     - 侧栏只承担导航与上下文，**不放持久业务创建 CTA**。
     - **不加入 AI 或实时协作占位动作**（Phase 9 前默认隐藏或删除）。
     - 复用单一 `ProjectAppShell` 实现。

2. **路由约定**：
   - `#/org`：组织项目中心（Project Hub）
   - `#/project/:projectId`：进入具体 Project 的统一 Project Shell
   - `#/project/:projectId/:routeId`：项目内各子模块插槽（如 `overview`, `documents`, `spaces` 等）

3. **开发 Fixture 边界声明**：
   - 骨架阶段使用明确前端开发 fixture（`src/fixtures/mockData.ts`），标注仅供离线前端开发与视觉原型验证；
   - 不连接业务数据库，也不实现后端业务端点；
   - 真实后端端点（Core 15 操作）在 Phase 0 如实返回 `501 Not Implemented`；
   - 静态壳或路由占位不声称为业务功能已完成，有效权限、编校流、发布归 Phase 1+。

## 开发与构建指令

在仓库根目录或本目录运行：

```sh
# 启动 Vite 开发服务器 (默认端口 5173)
pnpm --dir apps/admin-web dev

# TypeScript 类型检查与 Vite 生产构建 (产物输出至 dist/)
pnpm --dir apps/admin-web build

# 预览生产构建产物
pnpm --dir apps/admin-web preview

# 代码格式化与 Prettier 校验
pnpm --dir apps/admin-web lint
pnpm --dir apps/admin-web format

# 运行自动化单元测试与不变量断言
pnpm --dir apps/admin-web test
```

## 生产托管：内嵌 docfabric-server `/admin`（P3-T028）

仓库根执行 `pnpm console:embed` 会把本应用以 `/admin/` 为 base 构建、同步到 `backend/internal/console/dist/` 并编译 `docfabric-server`；server 在 `/admin/` 同源托管该 SPA（`/admin` 303 到 `/admin/`，未知路径回退 `index.html`）。缓存口径：`assets/` 下内容哈希资源 `immutable` + 内容 ETag，`index.html`/fallback `no-store`。

- base 由 `DOCFABRIC_ADMIN_BASE` 环境变量控制（`vite.config.ts`）；未设置时仍是根 base——`pnpm build`、`pnpm preview`、dev server 5173 与独立静态托管（根路径反代 `dist/`）行为不变。
- 仓库只提交 `backend/internal/console/dist/.gitignore` 标记，生成产物不入库；未构建时裸 `go build ./...` 通过，`/admin/` 返回占位说明页。
- 同源写请求由 Core 的 Origin 校验直接放行（同 Host 永远放行）；`DOCFABRIC_CONSOLE_ORIGINS` 仅用于额外放行外部托管前端源。

## 依赖声明与精确版本

所有直接依赖均精确固定于 `package.json`，传递依赖由根 `pnpm-lock.yaml` 锁定：

- `react`: `19.3.1`
- `react-dom`: `19.3.1`
- `vite`: `8.3.8`
- `@vitejs/plugin-react`: `6.3.0`
- `typescript`: `5.9.3`
- `tailwindcss`: `4.3.5`
- `@tailwindcss/vite`: `4.3.5`
- `prettier`: `3.10.1`
- `@types/react`: `19.3.0`
- `@types/react-dom`: `19.3.0`
- `@types/node`: `24.19.2`
- `@tiptap/core` / `@tiptap/pm` / `@tiptap/react`: `3.34.0`
- `@docfabric/ui`: `workspace:*`（`P2-T055` 起统一承接共享 shadcn/Radix 基础组件与四套语义主题；移除直接依赖的 `@radix-ui/react-popover`、`@radix-ui/react-select` 与 `react-day-picker`；`P2-T066` 起清退 `material-symbols` 并全量改由 `lucide-react` 映射图标；组件展示与交互验收入口见 `?demo=fixture#/ui-showcase`）

## P3-T001 — Site 管理（2026-10-23）

`#/project/<project>/sites` 默认连接真实 Core，提供列表、一次性模板新建、概览、独立草稿设置、负责人和最多三个固定项；`?siteId=<id>` 可进入同项目 Site 详情。凭证只在当前 Site 视图内存保存，列表/详情共享；跨模块使用各自的连接入口。Project Overview 读取真实 Site 列表及固定项，无固定时明确显示按 ID 排序的默认三个。Site API 使用 OpenAPI 0.13.0，草稿与 owner 的更新共享强 ETag，412 保留输入，服务端权限与归档始终生效。P3-T002 起"内容来源"页提供 Space/Collection 来源草稿配置与解析预览（同实体去重、归档 Space 排除、缺失语言隐藏/显式回退统计）；FAQ/API 来源保持显式未开放。构建、预览、激活、回滚、读者鉴权和 Audience 风险确认待相应后续任务。

`node scripts/admin-sites-core.mjs` 启动隔离 PostgreSQL/RustFS/Core 并驱动真实浏览器；19 张 P3-T001 截图独立保存，不改写历史截图。见 [P3-T001 证据](../../docs/issues/evidence/P3-T001.md)。
