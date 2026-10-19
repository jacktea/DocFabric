# Admin Web

React + TypeScript + Vite 管理端应用骨架，由 [P0-T016](../../docs/issues/phase-0/P0-T016.md) 交付。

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

## 依赖声明与精确版本

所有直接依赖均精确固定于 `package.json`，传递依赖由根 `pnpm-lock.yaml` 锁定：
- `react`: `19.0.0`
- `react-dom`: `19.0.0`
- `vite`: `6.2.0`
- `@vitejs/plugin-react`: `4.3.4`
- `typescript`: `5.9.3`
- `tailwindcss`: `3.4.17`
- `postcss`: `8.5.3`
- `autoprefixer`: `10.4.20`
- `prettier`: `3.6.2`
- `@types/react`: `19.0.10`
- `@types/react-dom`: `19.0.4`
- `@types/node`: `24.10.1`
