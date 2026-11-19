# 全任务模型推荐表

建议日期：2026-10-17（Asia/Shanghai）

建议先由 GPT-6.1 Sol 主导契约与核心业务参考实现，GLM-5.3 承接已有模式的后端扩展；Gemini 3.8 Flash、GLM-5.3-Flash 和 DeepSeek-V4.1-Flash 执行明确边界下的页面、装配与规则实现；Astra / Gemini 4 Argon 用于关键复核和疑难升级。

本表逐项覆盖 [registry.json](../issues/registry.json) 中的 **94 个 Issue、9 个 Gate 与 Phase 9 后置 Epic**。按任务粒度统计：GPT 主执行 45 项（Sol 44、Astra 1），GLM-5.3 主执行 14 项，三类 Flash 主执行 35 项。Gate 审查另列。任务大小不同，数量比例不代表工时、token 或总成本比例。

推荐来自任务依赖、契约影响、并发/权限/不可变性风险及官方型号定位，是工程判断；尚无这些模型在本仓库的对照实验，不是能力排行榜或通过保证。用户确认了可用模型系列，未逐一确认具体 SKU/额度；下列精确型号需以实际账号与客户端可选择项为准，不能从“GPT 系列可用”推定 Astra 一定可用。

## 使用边界

- 本表只给建议，不认领任务、不改变注册表状态/Owner/依赖，不派发外部模型。准备时仅 P0-T001 Ready。
- Phase 0 的 execution 规格仍按依赖逐项开放。Phase 1 在正式 Contract 交付后复核；Phase 2～8 的 61 项 outline 先由 Sol high 或 Argon high 细化/复核，再交表中执行模型。
- “备选”表示可评估替换，不代表实测等效。若实际账号无所列型号，先用同角色备选完成一个依赖已满足的代表任务，再扩大分配；不要悄悄换成旧型号仍沿用本表结论。
- 高/关键任务建议另开审查会话，读取完整差异、契约及实际验证证据并复跑适用路径。换模型本身不证明独立；只有同一会话自审时明确写“自审”。
- 常规任务可合并为模块级审查，但仍须逐项满足验收。模型更强也不能替代真实测试、授权矩阵、发布原子性、焦点/响应式验证。
- GLM-5.3 是文本模型；涉及选定截图的视觉核对交给表中的多模态执行/审查模型，不把只读文字当视觉验收。

## 型号与档位

以下“角色”是本项目建议；官方依据只用于核对型号、参数和厂商定位。不同厂商的 high / max 没有统一性能标尺。

| 模型 | API 模型名 | 建议推理档位 | 本项目角色及官方依据 |
|---|---|---|---|
| GPT-6.1 Sol | `gpt-6.1-sol` | `reasoning.effort=high` | 核心契约、复杂实现与常规审查。复杂编程主力；支持 high 等推理档位。 [官方文档](https://developers.openai.com/api/docs/guides/latest-model#gpt-6-astra-gpt-61-sol) |
| GPT-6 Astra | `gpt-6-astra` | `reasoning.effort=high` | 最高影响的架构/跨阶段审查与完整 V1 证据汇总。官方定位为最具能力模型，面向最困难工作；支持 high 等推理档位。 [官方文档](https://developers.openai.com/api/docs/models/gpt-6-astra) |
| Gemini 4 Argon | `gemini-4-argon` | `thinking_level=high` | 复杂实现备选与跨模型审查。当前页面为 Gemini 4 Argon，high 面向最困难的推理/编程任务。 [官方文档](https://ai.google.dev/gemini-api/docs/latest-model) |
| Gemini 3.8 Flash | `gemini-3.8-flash` | `thinking_level=medium` | 已定契约下的视觉页面与交互实现。Gemini 3.8 Flash 的 medium 是复杂编程/Agent 的推荐起点；支持 high。 [官方文档](https://ai.google.dev/gemini-api/docs/whats-new-gemini-3.8) |
| GLM-5.3-Flash | `glm-5.3-flash` | `reasoning_effort=max` | 已定边界下的组件、管理页与工程装配。GLM-5.3-Flash 支持原生多模态与视觉编程；官方建议 max。 [官方文档](https://docs.z.ai/guides/vlm/glm-5.3-flash) |
| DeepSeek-V4.1-Flash | `deepseek-flash` | `reasoning_effort=high` | 共享 fixture、工具脚本和规则明确的数据实现。官方当前调用名 deepseek-flash 对应 V4.1-Flash；示例采用启用思考及 high。 [官方文档](https://api-docs.deepseek.com/quick_start/pricing-details-cny/) |
| GLM-5.3 | `glm-5.3` | `reasoning_effort=max` | 已有核心模式下的后端能力扩展。GLM-5.3 为旗舰文本模型；复杂编程推荐 max。 [官方文档](https://docs.z.ai/guides/llm/glm-5.3) |

Gemini Flash 的交互实现从 medium 起步；复杂焦点/异步状态或首次失败可升 high。GPT 关键疑难先从 high 升 xhigh/max，再视任务转 Astra，不因首次工具/环境失败就更换模型。GLM 按当前官方建议使用 max；DeepSeek 使用启用思考的 high，`deepseek-flash` 是别名，执行记录同时写下实际服务型号/日期。具体协议与客户端推理设置映射以实际工具为准，不把一个厂商的参数原样传给另一个厂商。

DeepSeek V4 Pro 并未因“Pro”后缀被自动排在更新的 V4.1 Flash 前面；本表不将旧代 Pro 或未核实的后缀视为可靠升级。GLM FlashX 也未被默认选用，因为官方注明 Coding Plan 可用范围与普通 Flash 不同。

## 风险定义

| 级别 | 判定 | 推荐审查重点 |
|---|---|---|
| 常规 | 输入/输出已明确，局部实现可直接验收 | 契约遵守、实际命令、页面/数据一致性 |
| 高 | 新建参考模式或涉及状态/资源/权限交互 | 正反例、真实集成、历史保持与权限拒绝 |
| 关键 | 长期契约、授权隔离、并发、发布原子性或跨阶段门禁 | 事务/竞争/撤权、不可变快照、跨端/跨模块证据与缺口 |

风险统计：常规 22 项，高 31 项，关键 41 项。这个级别描述任务影响，并不表示某模型天然不能完成。

## 阶段总览

| 阶段 | Issue 数 | GPT-6.1 Sol | GPT-6 Astra | GLM-5.3 | Gemini 3.8 Flash | GLM-5.3-Flash | DeepSeek-V4.1-Flash |
|---|---|---|---|---|---|---|---|
| [Phase 0](#phase-0) | 21 | 10 | 0 | 3 | 2 | 3 | 3 |
| [Phase 1](#phase-1) | 12 | 8 | 0 | 4 | 0 | 0 | 0 |
| [Phase 2](#phase-2) | 15 | 4 | 0 | 0 | 7 | 4 | 0 |
| [Phase 3](#phase-3) | 14 | 8 | 0 | 1 | 5 | 0 | 0 |
| [Phase 4](#phase-4) | 8 | 5 | 0 | 0 | 1 | 1 | 1 |
| [Phase 5](#phase-5) | 5 | 0 | 0 | 3 | 0 | 1 | 1 |
| [Phase 6](#phase-6) | 7 | 4 | 0 | 0 | 2 | 1 | 0 |
| [Phase 7](#phase-7) | 6 | 5 | 0 | 0 | 1 | 0 | 0 |
| [Phase 8](#phase-8) | 6 | 0 | 1 | 3 | 1 | 1 | 0 |

下表“主执行”列包含建议推理档位；“复核”是建议的审查模型，不意味着已启动审查。Argon 在此方案主要担任备选/跨模型审查，因此主执行计数为 0，并不表示能力较弱。

## Phase 0

Architecture Bootstrap，21 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P0-T001 — 初始化 Monorepo 结构](../issues/phase-0/P0-T001.md) | 高 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 首个工程骨架决定后续目录、包边界与可复现约定。 |
| [P0-T002 — 开发工具链基线](../issues/phase-0/P0-T002.md) | 高 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 固定 Go/TS 工具链与根验证命令，防止后续各自生成工具链。 |
| [P0-T003 — 建立 ADR](../issues/phase-0/P0-T003.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 八份 ADR 跨领域约束，应统一取舍并复核契约边界。 |
| [P0-T004 — 定义 KDoc V1 JSON Schema](../issues/phase-0/P0-T004.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 长期 KDoc 格式和稳定引用的错误会传播到全部消费者。 |
| [P0-T005 — KDoc Fixture 与 Validator](../issues/phase-0/P0-T005.md) | 常规 | DeepSeek-V4.1-Flash · high | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 正式 Schema 已定后实现 Go/TS validator 与共享正反例，适合明确规格的执行。 |
| [P0-T006 — KDoc Migration Framework](../issues/phase-0/P0-T006.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 迁移接口要保持版本和输入语义，需验证未知版本拒绝。 |
| [P0-T007 — 定义 Publication Schema V1](../issues/phase-0/P0-T007.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 发布快照合同涉及内容、资源、Locale 与 Renderer 隔离。 |
| [P0-T008 — Publication Fixture](../issues/phase-0/P0-T008.md) | 常规 | GLM-5.3-Flash · max | DeepSeek-V4.1-Flash · high | GPT-6.1 Sol · high | 按既定合同制作 fixture，必须核对精确引用和语言预期。 |
| [P0-T009 — 创建 `api/openapi.yaml`](../issues/phase-0/P0-T009.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | API 是多条开发线共同依赖，领域与请求/响应语义需要统一。 |
| [P0-T010 — 统一错误与并发协议](../issues/phase-0/P0-T010.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 并发冲突、幂等与错误协议难靠页面成功路径发现缺陷。 |
| [P0-T011 — Client/Server Codegen Spike](../issues/phase-0/P0-T011.md) | 常规 | DeepSeek-V4.1-Flash · high | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 生成链路与编译结果可验证；不允许另起私有接口。 |
| [P0-T012 — 第一批 PostgreSQL Migration](../issues/phase-0/P0-T012.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 归属、版本和审批模型进入数据库后迁移代价较高。 |
| [P0-T013 — 数据约束](../issues/phase-0/P0-T013.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 跨实体约束与历史不可变性需要真实数据库反例。 |
| [P0-T014 — Go Server Skeleton](../issues/phase-0/P0-T014.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 首个 Go Server 应建立配置、日志、模块与退出的参考模式。 |
| [P0-T015 — Worker Skeleton](../issues/phase-0/P0-T015.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | Outbox 领取、重试、并发与停机需要真实数据库验证。 |
| [P0-T016 — Admin Web Skeleton](../issues/phase-0/P0-T016.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 最小 Shell 可依批准原型实现，复核组织/项目切换边界。 |
| [P0-T017 — Astro Renderer Skeleton](../issues/phase-0/P0-T017.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 固定 fixture 的最小 Renderer 范围明确，复核无数据库依赖。 |
| [P0-T018 — Docker Compose](../issues/phase-0/P0-T018.md) | 常规 | DeepSeek-V4.1-Flash · high | GLM-5.3-Flash · max | GPT-6.1 Sol · high | Compose 与就绪检查可按命令验收，禁止越界成生产部署。 |
| [P0-T019 — Local Developer Workflow](../issues/phase-0/P0-T019.md) | 常规 | GLM-5.3-Flash · max | DeepSeek-V4.1-Flash · high | GPT-6.1 Sol · high | 按真实入口整合开发说明与启动记录，检查命令可复现。 |
| [P0-T020 — CI Baseline](../issues/phase-0/P0-T020.md) | 高 | GLM-5.3-Flash · max | DeepSeek-V4.1-Flash · high | GPT-6.1 Sol · high | CI 配置可以执行型模型落实，需复核真实检查覆盖及失败诊断。 |
| [P0-T021 — Contract Compatibility Tests](../issues/phase-0/P0-T021.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 跨 Go/TS/Renderer/API 的兼容性需检查实际结果而非文件存在。 |

## Phase 1

Knowledge Core，12 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P1-T001 — 组织/项目作用域与基础身份](../issues/phase-1/P1-T001.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 组织/项目隔离与初始身份模式是后续授权基础。 |
| [P1-T002 — Space 生命周期与归档约束](../issues/phase-1/P1-T002.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | Space/归档限制影响后续写入与发布解析，不能只加状态字段。 |
| [P1-T003 — Collection membership 与结构操作](../issues/phase-1/P1-T003.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 同 identity 多 membership 与 Primary/跨 Space 约束需事务一致。 |
| [P1-T004 — Document identity、Variant 与元数据](../issues/phase-1/P1-T004.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | Document/Variant/Space 与元数据关系构成长期内容模型。 |
| [P1-T005 — WorkingCopy 保存与乐观并发](../issues/phase-1/P1-T005.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | WorkingCopy 并发、批准基准与重试会直接影响输入保存。 |
| [P1-T006 — 精确 Revision 提审与批准/退回](../issues/phase-1/P1-T006.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 精确不可变审核目标、过期上下文与批准不发布必须同时成立。 |
| [P1-T007 — Asset 存储、版本与默认 AltText](../issues/phase-1/P1-T007.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 素材替换、历史版本与 AltText 继承需真实存储和失败测试。 |
| [P1-T008 — Snippet 修订与消费者引用 API](../issues/phase-1/P1-T008.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | Snippet 精确修订及消费方草稿升级涉及跨实体不可变性。 |
| [P1-T009 — 产品版本与默认初始值](../issues/phase-1/P1-T009.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 默认值仅影响后续新建，需要对照既有文档/站点数据。 |
| [P1-T010 — 四类角色与基础有效权限](../issues/phase-1/P1-T010.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 四角色、继承/例外和最后管理员保护必须在真实服务生效。 |
| [P1-T011 — 核心变更事件与审计边界](../issues/phase-1/P1-T011.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 业务事务、Outbox、重复消费与审计需要跨模块一致。 |
| [P1-T012 — Knowledge Core API 联合验收](../issues/phase-1/P1-T012.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 真实 API 联合验收应主动检查权限、竞争和历史保持。 |

## Phase 2

Editor & Admin Foundation，15 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P2-T001 — KDoc ↔ Tiptap Adapter](../issues/phase-2/P2-T001.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | KDoc 与 Tiptap 往返转换必须保持稳定 ID 和精确引用语义。 |
| [P2-T002 — Project Hub、Shell 与切换](../issues/phase-2/P2-T002.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 按批准 Hub/Shell 实现页面与切换，复核真实作用域。 |
| [P2-T003 — 文档管理聚合列表](../issues/phase-2/P2-T003.md) | 常规 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 列表/过滤/分页契约已明确，检查聚合 identity 与权限返回。 |
| [P2-T004 — Space 管理与内容结构四页](../issues/phase-2/P2-T004.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 多页结构操作需联调 membership、归档与真实授权，不能只还原视觉。 |
| [P2-T005 — Block-first Document Editor](../issues/phase-2/P2-T005.md) | 高 | GPT-6.1 Sol · high | Gemini 4 Argon · high | Gemini 3.8 Flash · medium | 首个结构化编辑器建立后续 block/UI 扩展参考，需保持上下文语义。 |
| [P2-T006 — Properties、Locale 与引用编辑](../issues/phase-2/P2-T006.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 属性与 Locale/引用编辑按正式 API 实现，复核身份及版本保持。 |
| [P2-T007 — 自动保存、离线恢复与冲突](../issues/phase-2/P2-T007.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 离线缓存、异步响应和重新加载丢弃确认涉及输入丢失风险。 |
| [P2-T008 — 精确修订审阅与差异](../issues/phase-2/P2-T008.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 审阅 UI 可按精确协议落实，必须覆盖无权/过期目标。 |
| [P2-T009 — 素材库、上传与选择器](../issues/phase-2/P2-T009.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 上传/选择器偏交互实现，需保留版本和 AltText 语义。 |
| [P2-T010 — Snippet 管理、编辑与引用升级](../issues/phase-2/P2-T010.md) | 高 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 复用管理与升级按 Core 参考实现接入，复核只改消费者草稿。 |
| [P2-T011 — 产品版本与项目设置](../issues/phase-2/P2-T011.md) | 常规 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 设置与版本表单可复用模式，复核默认值不追写既有配置。 |
| [P2-T012 — 基础成员与有效权限 UI](../issues/phase-2/P2-T012.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 权限展示与真实服务拒绝必须一致，禁止用隐藏按钮替代授权。 |
| [P2-T013 — 共享状态、键盘焦点与响应式](../issues/phase-2/P2-T013.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | Gemini 4 Argon · high | 共享交互与响应式适合视觉工具闭环，需实测焦点/键盘而非只看截图。 |
| [P2-T014 — Project Overview 与真实聚合](../issues/phase-2/P2-T014.md) | 常规 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 概览聚合已实现数据，禁止补虚构运行监控或伪造后续模块数据。 |
| [P2-T015 — 管理端文档闭环验收](../issues/phase-2/P2-T015.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 文档编辑闭环同时穿过真实 API、冲突、审核与共享状态。 |

## Phase 3

Publishing，14 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P3-T001 — Site 管理、概览与草稿设置](../issues/phase-3/P3-T001.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | Site 草稿、负责人、固定到总览与当前 Publication 必须分离。 |
| [P3-T002 — 内容来源与 Locale 解析](../issues/phase-3/P3-T002.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 来源去重、批准/版本/Locale 策略及归档排除是发布语义核心。 |
| [P3-T003 — 独立 Site Navigation Builder](../issues/phase-3/P3-T003.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 导航交互可按原型接入，但需复核动态/手动及路由与 Space 分离。 |
| [P3-T004 — 主题与读者呈现配置](../issues/phase-3/P3-T004.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | Theme Token 和双端预览适合视觉实现，草稿不得影响线上。 |
| [P3-T005 — 不可变 Publication 快照生成](../issues/phase-3/P3-T005.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | Snapshot 固定 Revision/Snippet/Asset，禁止浮动依赖追写历史。 |
| [P3-T006 — Outbox 构建任务与候选制品](../issues/phase-3/P3-T006.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 构建 Worker 的重试、状态/产物与当前激活指针需一致。 |
| [P3-T007 — 草稿预览与过期检测](../issues/phase-3/P3-T007.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 受限预览与过期检测需防止旧结果误用到新草稿/候选。 |
| [P3-T008 — 显式激活与无告警自动激活](../issues/phase-3/P3-T008.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 原子切换与无告警自动激活必须同时满足授权与事前选择。 |
| [P3-T009 — 发布历史与历史制品回滚](../issues/phase-3/P3-T009.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 回滚复用历史制品且不改 Draft，需覆盖策略差异和缺制品。 |
| [P3-T010 — 公开 Help Center 与文档阅读](../issues/phase-3/P3-T010.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 公开读者页按固定 Manifest 渲染，重点验证正文呈现与窄屏。 |
| [P3-T011 — 公开访问与 Audience 风险确认](../issues/phase-3/P3-T011.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 风险提示 UI 按既定访问规则落实，不能把 Audience 当鉴权。 |
| [P3-T012 — 归档影响、站点停用与读者访问](../issues/phase-3/P3-T012.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 归档与停站影响线上访问，需确保已有 Publication 保持。 |
| [P3-T013 — 首次使用引导闭环](../issues/phase-3/P3-T013.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 引导复用已实现业务步骤，需验证可恢复与 Skip 不伪造完成。 |
| [P3-T014 — 发布联合验收](../issues/phase-3/P3-T014.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 联合验证真实构建、激活/失败、权限、并发、回滚及快照保持。 |

## Phase 4

Search，8 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P4-T001 — 管理/读者搜索隔离契约](../issues/phase-4/P4-T001.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 物理隔离的管理/读者投影边界必须先于索引实现确定。 |
| [P4-T002 — 管理端内容投影与权限](../issues/phase-4/P4-T002.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 全状态管理投影与授权撤回不得泄露内容或计数。 |
| [P4-T003 — 管理端搜索 API 与页面](../issues/phase-4/P4-T003.md) | 高 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 在既定隔离 API 上实现查询/过滤与页面，复核权限语义。 |
| [P4-T004 — 读者 Publication 索引与切换](../issues/phase-4/P4-T004.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | Publication 索引切换与激活/回滚一致，不能混用多个发布上下文。 |
| [P4-T005 — 读者搜索 API 与界面](../issues/phase-4/P4-T005.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 读者检索按固定上下文接入，需覆盖过滤/分页和拒绝路径。 |
| [P4-T006 — 基础搜索指标](../issues/phase-4/P4-T006.md) | 常规 | DeepSeek-V4.1-Flash · high | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 明确统计定义下实现检索/零结果计数与测试，复核保留期。 |
| [P4-T007 — 索引重建、事件重试与授权变更](../issues/phase-4/P4-T007.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 重建、重试、事件顺序和撤权必须保持查询授权边界。 |
| [P4-T008 — 首个文档闭环与搜索联合验收](../issues/phase-4/P4-T008.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 首个跨内容/发布/搜索真实闭环，需验证失败与历史回滚。 |

## Phase 5

FAQ，5 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P5-T001 — Project 级 FAQ 与编校修订](../issues/phase-5/P5-T001.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 复用既有编校模式实现独立 Project FAQ，避免混入 Space。 |
| [P5-T002 — 普通多分类与关联文档](../issues/phase-5/P5-T002.md) | 常规 | DeepSeek-V4.1-Flash · high | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 普通多分类与关联文档可按既定约束实现，验证无 Primary/副本。 |
| [P5-T003 — FAQ 管理与结构化编辑](../issues/phase-5/P5-T003.md) | 常规 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 管理/编辑 UI 复用现有 KDoc 与编校组件，保持作用域。 |
| [P5-T004 — FAQ 发布来源与读者页面](../issues/phase-5/P5-T004.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 将 FAQ 精确修订接入既有发布协议，复核旧快照保持。 |
| [P5-T005 — FAQ 搜索与端到端验收](../issues/phase-5/P5-T005.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 新增 FAQ 类型后回归两类索引与读者 Publication 一致性。 |

## Phase 6

Developer Portal / OpenAPI，7 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P6-T001 — API Definition 版本与修订模型](../issues/phase-6/P6-T001.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | API 定义版本/修订与产品版本、文档审核、Publication 必须区分。 |
| [P6-T002 — OpenAPI 导入与验证](../issues/phase-6/P6-T002.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | OpenAPI 解析、引用验证与取消语义易出现规范和状态错配。 |
| [P6-T003 — API 管理、概览、设置与修订](../issues/phase-6/P6-T003.md) | 常规 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 定义管理页面按既有契约实现，复核同修订计数与导入状态。 |
| [P6-T004 — 接口/模型/安全契约阅读](../issues/phase-6/P6-T004.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 契约阅读含 Schema/security 语义，需专项复核实际定义而非视觉猜测。 |
| [P6-T005 — API 来源解析与精确发布](../issues/phase-6/P6-T005.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 独立 API 来源必须固定 DefinitionRevision，拒绝无效定义参与发布。 |
| [P6-T006 — Developer Portal 读者页面](../issues/phase-6/P6-T006.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 读者 API 页面适合视觉实现，复核同一快照版本与复杂表格。 |
| [P6-T007 — API 搜索与版本联合验收](../issues/phase-6/P6-T007.md) | 高 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | 导入/取消/发布/回滚与两类搜索联合验证固定 API 修订。 |

## Phase 7

Internal Knowledge & Access，6 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P7-T001 — Team 与继承授权增强](../issues/phase-7/P7-T001.md) | 关键 | GPT-6.1 Sol · high | GLM-5.3 · max | Gemini 4 Argon · high | Team/继承/例外及管理员保护改变有效授权，不能只扩展成员表。 |
| [P7-T002 — 成员与有效权限解释](../issues/phase-7/P7-T002.md) | 高 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 成员/权限解释 UI 需与真实继承来源及服务端动作一致。 |
| [P7-T003 — OIDC/SSO 基础身份集成](../issues/phase-7/P7-T003.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 身份集成、登录返回、会话过期与组织权限需要统一验证。 |
| [P7-T004 — Private Site SSR/Hybrid 与访问控制](../issues/phase-7/P7-T004.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 私有 SSR/Hybrid 的读者鉴权直接决定受限内容是否泄露。 |
| [P7-T005 — 受限搜索与权限收回](../issues/phase-7/P7-T005.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 权限收回和读者索引之间需保持实时拒绝边界。 |
| [P7-T006 — 身份/授权/访问联合验收](../issues/phase-7/P7-T006.md) | 关键 | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 跨组织/项目/Team/站点的授权矩阵需要实际正反例与回归。 |

## Phase 8

Governance & Analytics，6 项。

| Issue / 任务 | 风险 | 主执行 | 备选 | 复核 | 分配理由 |
|---|---|---|---|---|---|
| [P8-T001 — 负责人、复审日期与过期规则](../issues/phase-8/P8-T001.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 复审/过期标记按既有编校模型实现，禁止自动改发布或审批状态。 |
| [P8-T002 — 坏链与依赖健康检测](../issues/phase-8/P8-T002.md) | 高 | GLM-5.3 · max | GPT-6.1 Sol · high | Gemini 4 Argon · high | 坏链/依赖检测必须区分当前内容与固定历史快照上下文。 |
| [P8-T003 — 治理列表、详情与发起复核](../issues/phase-8/P8-T003.md) | 常规 | GLM-5.3-Flash · max | Gemini 3.8 Flash · medium | GPT-6.1 Sol · high | 治理列表与详情按已定义动作实现，复核无工单/复杂 Workflow 扩展。 |
| [P8-T004 — 访问/反馈事件与保留期](../issues/phase-8/P8-T004.md) | 高 | GLM-5.3 · max | DeepSeek-V4.1-Flash · high | GPT-6.1 Sol · high | 事件去重、统计分母及 90 天保留与长期聚合需数据反例。 |
| [P8-T005 — Analytics 展示与统计一致性](../issues/phase-8/P8-T005.md) | 常规 | Gemini 3.8 Flash · medium | GLM-5.3-Flash · max | GPT-6.1 Sol · high | 分析呈现复用真实聚合，需核对单位、分母、过滤和计数。 |
| [P8-T006 — 治理/分析联调与完整 V1 证据汇总](../issues/phase-8/P8-T006.md) | 关键 | GPT-6 Astra · high | Gemini 4 Argon · high | GPT-6.1 Sol · high | 完整 V1 证据需跨全部阶段检查缺口，不能以映射行数代替运行验证。 |

## 阶段门禁复核

Gate 只在全部依赖 Done 且联合验收证据完整后复核；推荐模型不改变 Gate 的 Planned 状态，也不触发发布。

| Gate | 验收负责人模型 | 备选 | 复核 | 重点 |
|---|---|---|---|---|
| [P0-EXIT](../issues/GATES.md#p0-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 检查工程/正式契约/迁移与跨端兼容，不以文档或目录放行。 |
| [P1-EXIT](../issues/GATES.md#p1-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 独立复核本阶段真实联合场景、失败/权限路径及未验证缺口。 |
| [P2-EXIT](../issues/GATES.md#p2-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 独立复核本阶段真实联合场景、失败/权限路径及未验证缺口。 |
| [P3-EXIT](../issues/GATES.md#p3-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 独立复核本阶段真实联合场景、失败/权限路径及未验证缺口。 |
| [P4-EXIT](../issues/GATES.md#p4-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 独立复核本阶段真实联合场景、失败/权限路径及未验证缺口。 |
| [P5-EXIT](../issues/GATES.md#p5-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 独立复核本阶段真实联合场景、失败/权限路径及未验证缺口。 |
| [P6-EXIT](../issues/GATES.md#p6-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 独立复核本阶段真实联合场景、失败/权限路径及未验证缺口。 |
| [P7-EXIT](../issues/GATES.md#p7-exit) | GPT-6.1 Sol · high | Gemini 4 Argon · high | GPT-6 Astra · high | 独立复核本阶段真实联合场景、失败/权限路径及未验证缺口。 |
| [P8-EXIT](../issues/GATES.md#p8-exit) | GPT-6 Astra · high | Gemini 4 Argon · high | Gemini 4 Argon · high | 跨全部功能与状态核对完整 V1 证据，不自动部署或发布。 |

## Phase 9

| Epic | 当前安排 | 后续规划模型 | 说明 |
|---|---|---|---|
| [P9-E01 — Collaboration & AI](../issues/phase-9/README.md#p9-e01) | Deferred，无执行模型 | GPT-6.1 Sol high；疑难决策由 Astra high / Argon high 复核 | 先另行冻结协同/AI 的范围、数据/权限边界与验证，不能从本表推断已开放执行。 |

## 试运行与调整

先用当前 Ready 的 P0-T001 建立工程参考，再按依赖落实 Phase 0 的核心契约。Flash 试运行选前置已完成、输入输出明确的一项（例如 P0-T005/008/011），对照契约检查初次验收、修正量与实际总成本。不要为了横向比较而绕过依赖执行未开放任务。

出现契约冲突、历史被改写、未授权读写、并发丢失或发布指针不一致时，转 Sol/Argon/Astra 处理根因并回归；工具未装好或单次测试报错先诊断环境，不当作模型能力结论。若同类型任务持续出现相同语义偏差，缩小 Issue、增加参考实现/正反例，再调整执行模型。

所有推荐后续都应依据仓库实测更新，不按厂商 benchmark 百分比推算本项目成功率。模型与 API 别名可能变化，执行前核对当前型号；这份日期明确的建议不永久绑定新版本。

## 可读与可处理版本

- 本文件为完整建议表。
- [MODEL-ASSIGNMENTS.json](MODEL-ASSIGNMENTS.json) 保存相同建议、理由和模型资料，供后续调度工具读取；它不是状态注册表，不允许据此自动派发。
- 任务状态/Owner/依赖仍以 [registry.json](../issues/registry.json) 为准，设计以最终人工决定为准。
