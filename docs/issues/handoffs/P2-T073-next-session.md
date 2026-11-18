# 下一会话提示词 · P2-T073

```text
在 /Users/xiaogang/github/jacktea/DocFabric 仅执行 P2-T073「Document/Collection 可读 Slug 体系、动态集合路由与联合验收」（P2-E17 Phase C-2）。

先读 AGENTS.md、README.md、STATUS.md、PLAN.md、docs/issues/README.md、docs/issues/registry.json、docs/issues/phase-2/README.md、docs/issues/phase-2/P2-T073.md、docs/issues/id-readability-plan.md、docs/design/id-readability-and-slug-spec.md、docs/adr/ADR-052-entity-id-readability-slugs.md、ADR-021、ADR-028、冻结设计决定与相关页面/状态矩阵。读 P2-T069 与 P2-T072 的最终 Done 证据、命令台账和实现差异。

沿用 codex/admin-ui-shadcn。本地 P2-T072 实现候选为 a075e013fa9ee2fca55b4de0f85741c4eeb1a2e6；开工前执行 git status --short --branch 和 git rev-parse HEAD，以实际 HEAD（应包含 P2-T072 的 Done 收口提交）登记精确基线，保留既有工作。确认 registry 中 P2-T069、P2-T072 均为 Done 并复核门禁后，只把 P2-T073 由 Planned → Ready → In Progress，登记 Owner。

按 Issue 增量实现 Document/Collection 的同 Space 唯一 Slug、正式 Additive OpenAPI 与 0050 正向迁移、自动中文/英文转写与并发安全冲突消歧、受控属性编辑以及手动/动态集合导航对已持久化 Slug 的消费。覆盖历史无 Slug 数据的兼容回退、跨 Space 路由冲突、输出路径安全、幂等、权限和保存冲突。保留长短 ID、UUID 块、引用绑定、历史 Publication、现役站点与历史回滚制品。Collection 仍是内容组织，不形成 ACL。P2-E17 收口不替代 V1 发布就绪结论。

按 Issue 在干净 detached worktree 使用 pnpm install --frozen-lockfile，执行 toolchain:check、format、lint、test、build、validate-contracts、codegen:check。真实 PostgreSQL/RustFS/Meilisearch/Core/Worker/Admin Web/Astro Renderer 验证空库和升级至 0050、旧 ID 与新 ID 混用、真实读者 URL、旧快照/制品可访问且字节无漂移、四主题、适用浏览器和 axe 0 违规。运行 db:smoke、db:constraints、core:integration、site-reader-core.mjs 与真实浏览器联合验收。记录 cwd、实际命令、退出码、候选 SHA、证据路径和未验证项至 docs/issues/evidence/P2-T073.md 与 P2-T073-commands.json。

实现和验证后先标 Review，再单独自审范围、差异、验收及依赖（注明自审，非独立审查），符合才标 Done。同步 Execution Record、registry、STATUS、Phase 2、ADR-052 与 P2-E17 收口状态。仅本地提交，不 push、merge 或 deploy，不开启其他任务。
```
