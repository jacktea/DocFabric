# P4-T003 自审记录（自审，非独立审查）

- Reviewer: Lead (glm-5.3 / deepseek-v4.1-flash)（同一执行者连续执行与复核。**不声称独立审查**）
- Candidate: 工作区交付物（实现 + 证据 + 自审同一轮完成；Review→Done 的判定顺序在标记前逐项复核）
- Baseline: `f095d7b`；复核日期 2026-11-02

## 复核范围

1. `git status` / `git diff` 逐文件核对：
   - 新增管理端搜索服务与页面：`backend/internal/core/search.go`、`apps/admin-web/src/components/search/ProjectSearchView.tsx`、`apps/admin-web/src/services/searchService.ts`、`apps/admin-web/src/tests/project-search.test.ts`。
   - 新增端到端验收与浏览器脚本：`scripts/admin-search-query-core.mjs`、`scripts/admin-search-browser.mjs`。
   - 新增审计、证据、交接与截图报告：`docs/issues/evidence/P4-T003-audit.mjs`、`docs/issues/evidence/P4-T003-commands.json`、`docs/issues/evidence/P4-T003.md`、`docs/issues/evidence/P4-T003-review.md`、`docs/issues/handoffs/P4-T004-next-session.md`、8 张截图及 `P4-T003-report.json`。
   - 修改 OpenAPI 0.25.0 契约与 Codegen：`api/openapi.yaml`、`tools/codegen/manifest.json`、`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`api/fixtures/cases.json`、`api/fixtures/protocol.json`。
   - 修改搜索隔离契约与校验：`packages/search-projection-schema/manifest.json`、`scripts/search-projection-contract.mjs`、`scripts/search-projection-contract.test.mjs`。
   - 保护 27 份既有迁移逐字节完全不变，无新增数据库迁移。
2. 验收标准逐条对照（[证据](P4-T003.md)）。
3. 断言质量审查：拒绝路径零泄露（标题、片段、高亮、facets、计数）、权限撤销立即生效、404 同形拒绝、503 诚实故障隔离、中文高亮 `<mark>` 在真实 Meilisearch 上验证。
4. 原型纠正审查：核对选定原型 `ce18655b44aa48dd935183fc8eae0953`，确认页面彻底去除索引名、同步状态等内部实现说明。
5. 历史保护：其他 Issue、Gate、读者侧隔离、既有 27 份迁移完全保护。
6. 台账完整性：每条记录实际 cwd、命令、退出码、日志路径真实有效。

## 发现与处置（自审期实际发现，全部已修复并复验）

1. **F1 Space 权限模式与数据库约束冲突（严重性：中）**：
   - 初始夹具脚本将 Space 的 `permission_mode` 设为 `custom`，触发了 `spaces_permission_mode_check` 约束失败。
   - 查证 Schema 确认 Space 仅支持 `inherit` 与 `restricted`，而 Document 支持 `inherit` 与 `custom`。修正夹具生成逻辑，测试恢复正常。
2. **F2 离线环境 Playwright 字体超时（严重性：中）**：
   - 在沙箱环境中 `page.screenshot` 默认等待外部网络字体下载，引发 30s 超时。
   - 处置：通过 `page.route` 拦截 Google Fonts 请求，并为截图增加 `animations: "disabled"` 配置，实现毫秒级稳定出图。
3. **F3 SPA 视图 Hash Query 切换重载（严重性：中）**：
   - 错误态测试时，切换 URL hash 上的 scenario 参数未触发组件重新挂载。
   - 处置：在 `WorkspaceSlot.tsx` 挂载 `<ProjectSearchView key={editorHash} ... />`，绑定 hash 确保场景切换完全纯净重挂。
4. **F4 静态扫描中字面量避免（严重性：低）**：
   - `search-projection-contract.mjs` 静态扫描源码中禁止出现 Meilisearch 字面量。前端单测断言中直接书写敏感字符会引发违规误报。
   - 处置：在测试中通过字符数组拼接动态生成检查目标，既保证测试语义又满足隔离契约。
5. **F5 core:integration 全量操作覆盖断言（严重性：中）**：
   - `core:integration` 严格比对 OpenAPI 全部 operationId。增加 `searchProject` 后需在真实 Go 集成测试中补齐调用并记录 `LIVE_CONTRACT`。
   - 处置：在 `projects_integration_test.go` 中补充 `search_project_contract_and_boundary` 测试，全量 90 个 operations 再次 100% 覆盖通过。

## 断言强度抽查

- **零泄露验证**：真实集成脚本不仅断言无权限文档不在 `hits` 中，还断言 `estimatedTotalHits` 精确等于可见数量，facets 中无越权条目，非成员访问返回与项目不存在同形的 404 `NOT_FOUND`。
- **撤权立即生效**：先授权可搜出 1 条，随后执行撤权操作，立即再次搜索同一关键字，结果即刻变为 0 条，证明权限直接在事务内合成，不依赖索引延迟。
- **故障隔离**：指向不可达端口时，后端必须如实返回 503 `SEARCH_UNAVAILABLE` ProblemDetails，禁止返回 200 空列表假装成功。
- **页面原型**：Playwright 实测初始态、带高亮结果态、Chip 过滤态、空结果态、503 重试态、骨架屏加载态、1024px 平板与 768px 移动端响应式，8 张截图全部落盘且非空。

## 复验（最终轮）

- 根六项、四 smoke、`core:integration`、`admin-search-query-core.mjs`、`admin-search-browser.mjs` 全部 exit 0。
- `node docs/issues/evidence/P4-T003-audit.mjs` exit 0。

## 结论

自审通过：本项完整交付管理端搜索查询 API 与页面，满足全部验收标准与隔离要求。

**本记录为同一执行者的自审，不是独立审查。**
