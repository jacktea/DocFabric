# P5-T003 — 自审记录（self_review_passed；自审，非独立审查）

- 日期：2026-11-07
- 审查者：ZCode (GLM-5.3-Flash)（实现者同一模型自审；无第二执行者）
- 范围：全部交付 diff（契约/后端/admin-web/走查脚本/文档）复核 + 走查复验

## 1. 契约与后端复核

- `Faq` 增可选 `variants`、`FaqVariantSummary` 新 schema：**additionalProperties:false、required 封闭、无 Primary/owner/publication 语义泄露**；描述明确"consumers must not infer a published, indexed or site-usage state"。历史 schema/操作/迁移/事件逐字节未动（`git diff` 复核：openapi.yaml 仅 +41/-1 行）。
- cases.json 纯增量 +91 行（2 条 valid）；invalid 102 不变；历史条目 0 改写（revert 过一次整文件重写漂移，教训入台账）。
- `faqRepresentation` JOIN 复核：`faq_variants` × `faq_working_copies` 内联（两表同事务成对插入，join 全覆盖）；audience 非 enum 值不设置指针（防御）；applicable_product_version_ids JSON 解析失败 fail-closed。**确认创建/幂等重放路径同样返回 variants**（faqRepresentation 单点）。
- 发现并处理：prettier 重排 openapi.yaml 后 manifest 哈希漂移 → codegen 再生；最终 `api-codegen check: 0.33.0, 109 operations` exit 0。

## 2. admin-web 复核

- **extensions.ts 白名单裁剪**：键盘快捷键对 listItem/taskItem/table 缺失防御——复核确认与原语义等价（nextCell/insertTableRowBelow 自带 isInTableContext 守卫，原外层 gate 冗余）；既有 356 admin 单测 + 文档/片段走查零回退佐证。
- **编辑器两步提审**（真实 Core 走查揪出的缺陷）：原实现只 `createFaqRevision` 不调 `applyFaqEditorialAction(submit)`，编校状态永远不进审核中、批准入口无从出现 → 修复后走查实证 freeze+submit → 审核中 → 批准 #N → 已批准。
- **保存失败提示保留**：提审前置保存失败时不再用笼统文案覆盖具体 403/412/422 提示（真实 Core viewer 403 路径实证）。
- **fixture 漂移修复**：RelatedDocumentPicker demo 模式误走 Http 服务；faqService 关联文档种子与文档列表 mockData 双清单漂移 → 共享 `FIXTURE_DOCUMENTS`，missing/archived/available 三态单测覆盖。
- 冲突面板契约对齐：409/412 conflict 上下文（latestWorkingCopy/latestETag/approvedBase/comparable）单测逐项断言；"保留本地"以冲突上下文最新 ETag 重放。浏览器双会话并发场景无法稳定构造——登记为未验证项，不声称已实测。
- 状态覆盖核对：加载/空/筛选无结果/错误重试/401 连接/404 掩码/保存中/已保存/失败保留/审核中/已批准/已归档/语言缺失/当前编辑标记/站点使用未接入——fixture 走查 13 PASS + 真实 Core 14 PASS 逐项过；键盘（行 Enter、Esc 关闭对话框走 OverlayDialog 既有 a11y）、1024/768 响应式截图在案。
- 遗留代码扫描：`setApproving`/`localSignature`/`markDirty`/`toolbarButton`/`FixtureEditorService` 等补丁遗留已全部清除（grep 复核 0 命中）；tsc --noEmit 0 错误兜底。

## 3. 复核期发现与处置（6 项）

1. 提审缺 submit 动作（产品缺陷）→ 修复 + 单测/走查复验。
2. 保存失败提示被覆盖（UX 缺陷）→ 修复 + 真实 Core viewer 403 实证。
3. fixture 双清单漂移 → 共享 mockData 种子。
4. 走查脚本 4 处选择器/断言错误（`<main>` 不存在、exact 按钮名、aside 多匹配、筛选种子口径）→ 修正后 ALL GREEN。
5. harness contractFetch boolean query 参数未收窄 → 与 integer 同口径补齐。
6. FaqEditorView `onEditorReady` effect 依赖内联回调导致每渲染重挂——净效果正确（cleanup 置 null 后同步回填），未改（避免为微优化增加重渲染风险）；登记备注。

## 4. 结论

自审通过：交付面与 Issue execution 细化一致；冻结修正逐项落实（无内部 ID/无 Reviewed/无已索引/批准不显示已发布/站点使用未接入/分类无 Primary/当前编辑措辞）；契约 additive 边界守住（无新操作/迁移/事件）；验证全部实跑并保留台账与日志。**self_review_passed（自审，非独立审查）**。
