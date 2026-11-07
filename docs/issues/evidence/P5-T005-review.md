# P5-T005 — 自审记录（非独立审查）

- 日期：2026-11-07
- Reviewer：ZCode (deepseek-v4.1-flash-eco)（与实现同一执行者；**无第二执行者，因此是自审而非独立审查**）
- 复核对象：`codex/phase-5-faq` 工作树（基线 `e9c1193`，P5-T004 交付未提交）

## 复核范围

- 契约：OpenAPI 0.35.0（109/70 不变）、cases 348、投影 manifest/两份 FAQ Schema/矩阵 29、事件分类与重建真源、codegen 字节一致。
- 后端：admin/reader FAQ 文档构建与校验、Meili 设置与写入、Worker 消费者、两个 rebuild、query handler 权限/head 绑定/过滤。
- UI：admin FAQ 列表服务端检索与命中导航；reader `/search` FAQ 结果/分类 facet/`<mark>`/入口；URL 状态与内部 id 拒绝。
- 证据：root 六项、四 smoke、`core:integration`、真实栈脚本与截图、失败日志/台账、STATUS/registry/Issue 记录。

## 通过项（复核后确认）

1. **隔离不降级**：FAQ 仍是两套既有索引内的第二种文档类型；无新索引/入口/消费者。Document 键 `adm:`/`rdr:` 与历史 17 条投影用例字节合法；FAQ 键族独立，跨投影文档仍只得到单条 `projection` 诊断。
2. **权限只在查询期**：admin FAQ 对 Project 成员可见、不继承 Space/Audience/分类 ACL；Document 仍按 Space + custom Document 例外裁剪；非成员 404 同形；读者只按 DB serving head + `access.mode=public`，拒绝零标题/计数/片段；`categoryId`/`category` 不接受内部 ID 或非法组合。
3. **Publication 一致性**：读者 FAQ revision/route/Audience/Locale 全部来自 manifest，正文来自 sha256 校验后的不可变 payload；WorkingCopy/未批准内容在 admin 命中、reader 0；激活/回滚/停用后查询随 head 切换；分类 facet 与同一 payload 的 opaque 键计数一致。
4. **文档闭环未破坏**：同一切换后 document 搜索仍返回 fpdoc；`core:integration` 的 109 操作、88 manifest、971 事件、search-joint 66 条与 publishing-joint 110 条不回归；`go test` 全包、投影矩阵 29 条双端一致。
5. **重建/幂等**：admin rebuild 覆盖 WorkingCopy FAQ（含 draft），reader rebuild 只读当前 manifest + payload；真实栈第二次收敛与分类归档后过滤为 0；无跨侧真源读取。
6. **UI 边界**：reader 页面 HTML 扫描 0 内部 faq/category/project/space id；`<mark>` 只在转义后还原；admin 检索空/加载/错误/分页/Escape/键盘/768px 在 fixture 走查；错误态与 503 无伪造结果。
7. **记录诚实**：失败轮次、未验证项（独立复核、Phase 6/7/8、真实 Core 的管理检索浏览器点击、非 Chromium）均登记；未把 fixture 通过说成业务集成。

## 复核中发现并已修正

- **管理搜索 filter 的 OR 优先级（真实缺陷）**：`projectId AND (faq) OR (document …)` 会被 Meilisearch 解析为 `(projectId AND faq) OR (document …)`，Document 分支可返回其他 Project 的内容。已把整个 scope 包成单一括号，并在集成中新增第二 Project 同 token 文档：fpproj 返回 0、fppro2 返回 1（2240→2242 响应）。这是本项最重要的自审发现。
- **FAQ 管理检索的受众过滤**：初版 `searchRows` 只过滤“未分类”，受众 select 在检索态无效果；复核补上 `audienceFilter` 客户端派生并重置分页偏移。修正后 admin 369/369、fixture 走查 5 PASS。
- 其余真实缺陷（`searchProject` 自定义参数解析漏 `categoryId`、`faq_working_copy` 操作族不足、读者收敛 503、React #31、strict locator）均在实现/验证阶段发现，见证据第 3 节。

## 结论

- 范围内实现、验证与证据齐全；**self_review_passed（自审）**。
- 建议标记 Done，但不得表述为独立审查；P5-EXIT 不在本项自动执行，仅准备交接提示词。
