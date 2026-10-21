# P2-T008 — 单独自审记录

- 审查者：Codex (GPT-6)，**自审，非独立审查**；2026-10-21。
- cwd：`/Users/xiaogang/github/jacktea/DocFabric`。
- 固定原始基线：`c56c486eefb96b47a23d3886ea99f31b2630c650`。
- 流程：实现/双重验证完成 → Review 状态 → 单独复核差异/源码/证据 → self_review_passed。

## 发现与修复

1. **Fixture 多语言状态隔离**：开发初期 `editorFixture.ts` 在初始化时如果将 `isReview` 广泛置为 true，会导致文档语言切换及常规编辑场景受到审阅界面劫持。修复为收敛判定：仅当 `this.scenario.startsWith("review")` 时启用审阅模式，其余场景严格保持标准编校模式。
2. **Postgres 字段名与表结构核实**：在 Core 集成测试脚本 `admin-editor-core.mjs` 中，实测确认 `document_revisions` 的版本号字段名称为 `revision_no` 而非 `revision`。SQL 查询已全部精准匹配物理模式，并在数据库层面确认不存在 `publications` 或 `sites` 表（证明 Phase 2 批准动作与 Phase 3 站点发布物理隔离）。
3. **Approved 跃迁后 WorkingCopy 基线一致性**：在验证连续编辑流（批准 Revision 1 -> 提审并批准 Revision 2 -> 再次编辑）时，变体在批准后其 `expected_approved_revision` 自动跃迁为 2。后续编辑必须通过 `client.load(...)` 加载新基准下的 WorkingCopy 才能避免合法的 412 前置条件检查。脚本已核实此生命周期并增加相应断言。

## 逐项复核

1. **准入与范围**：前序依赖 P1-EXIT、P2-T005/T006/T007 均 Done，固定基线已审计；严格局限于 P2-T008。未修改 93 个其他 Issue、9 个 Gate、15 个历史迁移与 44 张历史截图。
2. **不可变快照机制**：审阅视图只读绑定目标精确 Revision，后续 WorkingCopy 草稿保存无论如何变更正文，`document_revisions` 中的对应记录哈希与内容均物理不可变。
3. **批准不发布语义**：`approve` 动作仅更新 `document_variants.approved_revision` 并清空 `review_revision`，不生成发布制品、不修改站点发布指针。界面明确呈现隔离提示条。
4. **退回强制原因校验**：退回理由为空或仅空白字符时前端即时拦截并报错，后端集成测试同样验证拦截有效；有效理由退回后文档回到 `draft` 状态并保留既有 `approved_revision`。
5. **异常与冲突下的批注保留**：403（权限不足）、409（审阅状态被并发修改）、412（ETag 冲突）等异常路径下，textarea 内部用户输入的审校批注完整保留，未发生重置或丢失。
6. **视觉与设计规范**：严格核对选定原型 `8dc9c4d65ee340aaa13d9ce165f2ce5e`；统计 4 处变更并展开行级差异；768px 单栏移动适配无横向溢出；键盘焦点可顺利在 textarea、批准、退回和返回按钮之间流转。

## 复验与结论

- 根六项检查 `pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check` 全部 exit 0。
- 前端测试 54/54 全部通过（包含 8 项审阅单元测试）。
- 真实 Core / PostgreSQL 集成 253 次请求/响应契约校验通过。
- 浏览器截图生成 5 张 P2-T008 截图，44 张历史截图保留，report 累计 49 项。
- 固定基线审计脚本 `P2-T008-audit.mjs` 验证 1008 个历史文件字节级一致，exit 0。

结论：**self_review_passed**，范围内无未决阻断项，允许流转至 Done。变更仅本地提交，未推送、未合并、未部署。
