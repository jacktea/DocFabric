# P2-T030 自审记录（同模型，非独立审查）

- 复核范围：本 Issue 的完整 diff —— KDoc Schema/fixtures/README/MIGRATION、kdoc-tiptap 生成物、Go 内嵌 schema、OpenAPI 0.27.0 与 api fixtures、编辑器（`extensions.ts`/`imageResize.ts`/`imageNodeView.ts`/`DocumentEditor.tsx`/`editor.css`/`PreviewReader.tsx`）、单测与走查段、证据/台账/固定审计、registry/STATUS/Issue 文件。
- 复核方式：逐文件读 diff + 在最终工作区复跑验证命令 + 与冻结基线（AGENTS.md 的 KDoc/发布语义、ADR-017 素材语义）逐项对照。**本项为同一模型自审，不声称独立审查。**

## 逐项复核

1. **契约面方向正确且 image 限定**：本项必须改契约。复核 `git diff` 确认 schema/fixtures/cases.json/kdoc-tiptap 生成物（仅 `validator.js`，`nodes.ts`/`index.ts` 零变化——image attrs 本就是必填键）/schema.gen.go/openapi.yaml/api fixtures/manifest 全部在范围内；固定审计显式断言这些文件已变更，并断言 P2-T029 面（paragraph/heading align-justify、textStyle、attachment attrs）逐字段未动。
2. **仍是 V1**：`schema.json#/properties/version/const == 1`；`backend/internal/kdoc/migration.go` 与 `packages/kdoc-schema/migration/cases.json` 逐字节未改；`backend/migrations/` 仍 27 份；无 source-schema/转换步骤。扩展是加法式（image 可选 attrs），旧文档不需要迁移也不会被补默认值（MIGRATION.md 已续写）。
3. **封闭性与边界**：image attrs 仍 `additionalProperties:false`；`width`/`height` integer 1..2000（0/-120/512.5/"480px"/2001 反例齐备）；`align` 封闭 `left/center/right`（`justify` 反例——图片无两端对齐语义；paragraph 的四值不受影响）；`required` 仍只有 `assetId`；`src`/`srcset`/URL 依旧非法（既有 `invalid-image-src-url.json` 仍在矩阵中通过）。
4. **ADR-017 不动摇**：assetId 仍是唯一字节引用；altText 三态语义零改动（NodeView 的 meta 渲染与 resolveImageDisplay 未触碰其语义）；显示 attrs 不参与版本解析——发布冒烟恰好实证了 binding 口径不变（binding 需要精确 (assetId, version, altText)，与显示 attrs 无关）；替换素材/旧 Publication 固定旧版本的语义未触碰。
5. **缺省不落盘**：编辑器以 null 表示"左对齐/未设置尺寸"，唯一保存边界 `toKdocInput` 剥 image 的 null/undefined width/height/align；`alignAttr("left")===null`；单测覆盖"撤销后不落盘"与"合法值原样保留"。合同允许显式 `align:"left"`（README 写明编辑器不产生），旧文档零改写。
6. **唯一保存边界不变**：`toKdocInput` 仍是 JSON 深拷贝 → 单元格 display-only 剥离 → paragraph/heading 排版剥离 → **image 显示 attrs 剥离（新增分支）** → textStyle 剥离；未新增第二条写入路径；snippet 链路共用同一适配器（`KDocMark`/attrs 透传未动）。
7. **编辑器语义与不变量**：`data-block-id`/`reference-block`/`contenteditable=false`/可选中/占位与错误态/只读态 lightbox 全保持（走查既有 P2-T017 段仍 PASS 为证）；角柄只在 `view.editable` + 选中时挂载，CSS `:not(.image-block-selected)` 双保险，只读走查断言角柄计数 0；拖拽期间只改 DOM 预览不进历史，`pointerup` 一次性 `setNodeMarkup`（一个事务 = undo 一步），`pointercancel` 丢弃预览；无新依赖（手写 pointer 事件）。
8. **纯逻辑分层**：`imageResize.ts` 无 DOM 依赖（`aspectRatioOf` 接受 `Pick<HTMLImageElement,…>` 结构），9 条单测覆盖缺省回落、null 序列化、夹紧 [40,2000]、比例来源优先级（attrs 成对值须过 `displaySizeOf` 同一口径——自审修正项）、拖拽产出、渲染口径、保存边界、往返、fail-closed。
9. **PreviewReader 一致性**：发布预览 image 分支按同语义呈现（整数 px 防御性读取、center/right 用 margin auto + figure text-align、缺省保持 `max-w-full` 自适应）；快照 attrs 已过 KDoc 校验，读取仅防御。站点级视觉走查属站点 Renderer 批次，未声称。
10. **OpenAPI**：仅版本 0.26.0 → 0.27.0 + description + 2 条 KDoc 承载用例（valid 组合 / width 0 + justify 双违规）；操作数 90、路径 58 不变；`api-codegen check` 复现。fixtures 279→281 经手工文本插入，diff 纯增量 98 行（Python 整文件重写的字节漂移已 revert，见台账）。
11. **Publication 语义**：未改 publication schema；注入显示 attrs + binding 的 `airplm/normal.json` 经 `createPublicationValidator` 仍 valid。binding 失败的两轮真实失败反而确认了"显示 attrs 不参与版本解析、binding 口径不变"。
12. **证据口径**：screenshots 为 fixture 页面内存保存，未声称跨 reload 或真实 Core 通过；fixture 预览按种子重载、只读态 attrs 渲染无直接视觉证据，均如实登记在 Execution Record 未验证项；历史 PNG 逐字节恢复（含 P2-T022 重摄后 checkout 恢复）、`report.json` 历史 `sizeBytes` 保持基值（首版重建曾误写重摄值 331760，已回退基值 331759），仅新增 3 条 P2-T030 条目。
13. **命令复核（最终工作区）**：admin-web test 293/293、admin-web build 0、根 lint 0、validate-contracts 0（0.27.0/90）、根 test 0、`go test ./internal/kdoc/` ok、screenshots 0（110 张 0 页面异常）、publication smoke 0、fixed audit 0（关闭提交后运行）。8080 停复启前后 `/healthz`/未认证 401 一致。

## 自审发现与处置

| # | 级别 | 发现 | 处置 |
| --- | --- | --- | --- |
| S1 | 中（已修，正确性） | `aspectRatioOf` 初版自写数值校验，接受非整数 attrs 对（480.5/100）作为比例来源，与合同"整数 1..2000"口径漂移 | 改为委托 `displaySizeOf`（同一口径单点），单测钉住 480.5 拒绝 |
| S2 | 中（已修，产品交互） | 工具栏与气泡的对齐按钮共用 `[data-image-align]`，图片选中时两者同时挂载，走查 strict mode 冲突暴露"双入口无作用域" | 工具栏组加 `data-image-align-group` 唯一属性；走查按容器作用域定位；产品层两入口并存属设计（工具栏常驻 + 气泡跟随选中），非缺陷 |
| S3 | 中（已修，台账卫生） | api fixtures 首版用 Python `json.dump` 整文件重写，数组换行风格不同导致既有条目全量字节漂移 | revert 后手工文本插入，diff 纯增量 98 行；今后契约 fixture 增量一律文本插入 |
| S4 | 低（已修，证据卫生） | report.json 重建首版把 P2-T022 重摄后的 sizeBytes（331760）写入，与 checkout 恢复的 HEAD 字节 PNG（331759）矛盾；且运行产出的 UTF-8 形式翻转 HEAD 的 `\uXXXX` 转义（diff 288 行） | 按 HEAD `ensure_ascii` 形式合并 + sizeBytes 回退基值；最终 diff 纯增量 24 行 |
| S5 | 低（已修，tsc） | 气泡 `attrsOf` 返回类型缺 `align` 字段（TS2339） | 补齐字段；`imageAlignOf` 对未知值回落 left，无类型收窄问题 |
| S6 | 低（已登记，不修） | 编辑器拖拽下限 40px 比合同下限 1px 保守：合同合法的 1..39px 文档在编辑器中无法通过拖拽达到（只能经 API 写入） | UX 取舍（手柄 <40px 无法抓取）在代码注释与 README/证据写明；合同仍 1..2000，渲染按 attrs 忠实呈现 |
| S7 | 低（已登记，不修） | 显式 `align:"left"` 是缺省语义的合法持久形态（同一语义两种持久形态，与 T029 paragraph 的 align 同口径） | 合同不禁止冗余显式值；编辑器永不产生；README 写明 |
| S8 | 低（已登记，不修） | 只读态"按 attrs 渲染"无直接视觉证据（预览按种子重载且种子图无 attrs） | NodeView 渲染由可编辑段断言 + `displaySizeOf` 单测间接覆盖；如实登记未验证项 |

## 结论

范围、差异与验证证据一致；契约扩展为 V1 内加法式且严格限定 image attrs，旧文档与迁移边界可逐字节复核；ADR-017 素材语义、P2-T029 契约面、Publication/事件/HTTP 操作面未扩大。同意标记 Done / self_review_passed（自审，非独立审查）。
