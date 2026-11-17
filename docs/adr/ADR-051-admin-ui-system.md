# ADR-051 — 管理端 shadcn/ui 组件体系与稳定版本升级

- 日期：2026-11-17。
- 状态：Accepted（方向与升级策略由用户明确授权；具体实现和兼容性尚未验证）。
- 关联：P2-E16 / P2-T053～P2-T067；[Spec](../design/admin-ui-system-spec.md) · [实施计划](../issues/admin-ui-system-plan.md)。

## Context

管理端已有 React/Radix/Tailwind、自定义主题及公共组件，但基础控件与页面模式仍大量散落。现状统计和模块归属见 Spec。用户决定统一使用最新稳定版本，并先合并原开发分支、推送主干，再在新分支准备 Spec、计划与任务。

## Decision

1. 在 `codex/admin-ui-shadcn` 开展完整管理端迁移；采用 shadcn/ui 的 Radix 实现，Tailwind 4、React/Vite/TypeScript 与相关前端工具链升级至执行基线日最新稳定版本，版本可复验且精确锁定。Node 用最新稳定 LTS。预发布不纳入。
2. 新增 `packages/ui` / `@docfabric/ui` 作为唯一基础组件来源。admin 与 kdoc-editor React chrome 依赖它；UI 包不依赖业务 API/KDoc/admin，React 为 peer，源码与类型输出显式导出。现有纯 KDoc renderer/adapter 不反向依赖 UI。
3. 语义 tokens + 基础组件 + 管理端页面模式三层；保留 pine/slate/warm/midnight/system、既有业务布局和原型纠正。技术替换授权不等于重新设计全部产品流程。
4. CLI/组件上游来源分别记录。生成源码由仓库负责维护，新增统一从配置入口获取并审查，不允许覆盖本地定制后直接提交；升级走差异、交互和主题验证。
5. 全量目标、分模块实施；短期适配层必须有消费者清单与 T066 清退要求。基础控件集中封装，业务层用 variants；允许页面布局 Tailwind 与经过记录的编辑器专用交互。
6. 稳定升级不改变正式 KDoc/Publication/OpenAPI/数据库合同；根工具链与锁文件变化需重新生成 codegen manifest 并核对生成代码无语义漂移。已知 V1 发布缺口单独跟踪。

## Alternatives and consequences

继续逐页手写不利于统一；一次性重写全页面增加回归面；引入另一套业务重型组件库会更大幅度改变视觉/交互。选定方案复用现有 React/Radix 基础，可覆盖共享编辑器 chrome，但承担源码维护、上游同步、TS/Node/Vite 大版本适配和全管理端验收成本。

共享 UI 包、主题映射与清退规则为本次可执行技术设计。若最新稳定依赖间出现 peer/API 冲突，暂停受影响升级，提交具体证据与替代方案，不静默选旧版本、绕过 peer 检查或削弱测试。无需为常规实现细节重复申请方向批准。

## Acceptance and rollback

[U01–U12](../design/admin-ui-acceptance-matrix.md) 与 T067 共同决定本活动退出；不得替代 V1 发布批准。每项本地提交可独立审计；代码回退按依赖顺序 revert，依赖/锁文件/生成清单同步回退，不修改持久化内容或历史 Publication。新分支不自动合并或部署。
