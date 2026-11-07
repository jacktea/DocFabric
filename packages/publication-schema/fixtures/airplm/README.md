# AirPLM Publication fixture

这是遵循[正式 Publication V1](../../README.md)的完整离线输入包，供后续
P0-T017 Renderer 独立开发。三份 Manifest 均可直接读取，不依赖数据库、服务、
聊天记录或 T007 的说明用资源。不要把 expected 文件当成另一份 Manifest。

## 入口与预期结果

| Manifest                       | 目标 Locale | 可见 Document | 预期结果                                                                                                        |
| ------------------------------ | ----------- | ------------- | --------------------------------------------------------------------------------------------------------------- |
| [normal.json](normal.json)     | en / zh-CN  | 6             | 三篇文章均有两个语言的正文；0 告警                                                                              |
| [hide.json](hide.json)         | en / zh-CN  | 5             | 创建用户缺少已批准 zh-CN 变体，隐藏正文与导航；1 条 missing_approved_translation 告警                           |
| [fallback.json](fallback.json) | en / zh-CN  | 6             | 同样缺少创建用户 zh-CN 变体，但事先选择 fallback-to-default；目标 zh-CN、实际 en、fallback=true；1 条未翻译告警 |

每份 Manifest 包含 Getting Started、用户指南、创建用户文章、嵌套 Navigation Tree、
基础 Theme Token、产品版本上下文、Callout、Steps、Image、Related Document 及
API 引用。正常中文创建用户为 r2；英文为 r3，回退仍固定英文 r3，不冒充中文 r2。
隐藏包没有创建用户中文的标题、路由或正文，hidden 只记录 identity/原因；英文仍可见。
回退文章标题和正文保持英文，其路由仍在目标 `/zh-CN/v1/create-user` 下。

对应的 [normal-expected.json](normal-expected.json)、[hide-expected.json](hide-expected.json)、
[fallback-expected.json](fallback-expected.json) 是测试预期：逐项固定正文块类型/ID/文字、
全部绑定、Related Document 的精确修订/Locale/路由、导航、主题、依赖封套和告警。
它们描述**已经解析好的**输入，不运行“选最新/查批准/选语言”的业务解析。
[cases.json](../cases.json) 是检查索引，不是领域协议；未知文件和未注册输入会失败。

## 固定依赖与消费方法

1. 选择一个 Manifest，只消费该份包内的 `documents` / `navigation` / `theme`。
   导航 page 按 identity 和该树的 targetLocale 查本 Manifest 的可见记录，route 来自记录。
   group 是阅读导航分组，不是 Space / Collection，也不产生权限。
2. 正文使用原生 KDoc V1。heading 建立文章目录，callout / steps 按节点语义呈现。
   普通文字需转义，不能作为 HTML。Reader 页面不展示内部 Publication/Revision/Space ID；
   产品版本可显示为 AirPLM 1.0。布局与交互以后续任务核对批准原型及纠正，不由本包定义。
3. `snippetRef` 按 blockId 查 bindings.snippets，再精确匹配
   `(snippetId, revision, locale)`：本包固定 airplm-sample-data r2，en / zh-CN 各一份。
   回退正文使用 en Snippet；不查询 latest，不升级消费者，不修改历史包。
4. `image` 按 binding 的 `(assetId, version)` 读取素材。本包固定 airplm-users v2；
   [真实 SVG](assets/airplm-users-v2.svg) 是无脚本、无外链的示例图。用户指南缺省 AltText，
   使用 `AirPLM sample user management screen`；创建用户图片显式覆写为按钮位置，
   en 和 zh-CN 各自保留上下文文字。有效值来自 binding，不能以全局默认覆盖引用值。
   文件是不可变字节，修改文件时须显式更新摘要及预期；格式工具不改 SVG 与 API payload 资源。
5. `documentRef` 按 binding 的 identity / targetLocale 查本包，KDoc blockId 指向目标
   `overview` 标题。隐藏包中的可见文章不引用被隐藏的中文文章。
6. API 固定独立 `airplm-users-api` Definition r9、API version 2026-01，与产品版本、
   Document r4/r6/r3 分开。`scope=project`，无 spaceId 或 approved 状态。
   [API payload](api/airplm-users-r9-en.json) 是封闭 `api-payload` V1 信封（P6-T006）：
   逐字节 OpenAPI 文档、原文摘要/大小与归一化 contract；读者页只消费该固定字节，
   不猜测、不回查 Definition 最新 Revision。两种语言的指南都明确绑定 API en/r9；
   本例不扩展 API 翻译生命周期。`faqs=[]`；FAQ 完整业务和正文协议均不在本项范围。
7. 每个 resource/payload.path 相对于所选 Manifest 所在目录。读取后以 SHA-256 校验
   **原字节**，再按 mediaType 安全消费；禁止从 Core 数据库或网络补齐资源。
   复制整个 `airplm/` 目录可独立读取三个包，实际运行检查还需保留其上级 cases.json。

在仓库根运行：

```sh
pnpm install --frozen-lockfile
pnpm validate-contracts
pnpm test
node scripts/publication-fixture.mjs
```

根检查编译原 T007 Schema、验证 KDoc/引用/导航/Locale，再校验两份真实资源的摘要，
逐项比较完整 expected 输出。测试另将三个包的 23 份嵌入 KDoc 正文送入既有 TS/Go
matrix CLI，比较完整结果；原 49 条 validator 和 23 条 migration 矩阵保持不变。
错误预期、缺输入、资源变更、孤儿文件、空/重复索引与路径越界均不得通过。

## 边界与设计依据

Document/Snippet 的修订在此作为“精确已批准修订”的虚构前提数据，不是批准证明；
没有 WorkingCopy/latest。Audience 均为 Public，与 `site.access.mode=public` 独立表达。
公开站点的非 Public 风险确认仍归 Phase 3。Manifest 无构建状态、Active 指针或
自动激活意图。告警不能因输入有效而被清除，回退不能表现为已翻译。

本包承接[冻结决定](../../../../docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved)、
[选定原型及纠正](../../../../docs/design/REVIEW-INDEX.md)、
[状态矩阵](../../../../docs/design/STATE-ACCEPTANCE-MATRIX.md)的读者文章、站点导航和主题边界。
AirPLM 文章是示例内容，不定义 DocFabric 角色规则。完整 UI、响应式/键盘状态、真实
批准/归属/权限、构建/激活/回滚、FAQ/API 完整业务、搜索隔离与发布原子性未在此验证。
P0-EXIT 未放行。实际验证与自审见 [T008 证据](../../../../docs/issues/evidence/P0-T008.md)。
