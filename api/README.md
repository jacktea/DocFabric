# API Contracts

[openapi.yaml](openapi.yaml) 是 [P0-T009](../docs/issues/phase-0/P0-T009.md)
交付的正式 OpenAPI 3.1.0 合同，版本 0.1.0。当前只有离线合同，无运行服务、生成
客户端或服务端绑定；T010 统一协议后必须复验，T011 才做 codegen spike。

相对 server 为 `/api/v1`。父计划 14 个操作全部覆盖，本次明确授权额外要求
Document 更新，增加 `PATCH /documents/{documentId}`（只更新 Collection membership）。
共 8 条路径、15 个操作：

| 路径（省略 /api/v1）              | 操作        | 含义                                                     |
| --------------------------------- | ----------- | -------------------------------------------------------- |
| /projects                         | GET / POST  | Organization 内可见项目列表 / 创建                       |
| /projects/{projectId}             | GET / PATCH | 项目详情 / 设置更新                                      |
| /projects/{projectId}/spaces      | GET / POST  | 可见 Space 列表 / 创建                                   |
| /projects/{projectId}/documents   | GET         | Project 聚合文档管理视图                                 |
| /spaces/{spaceId}/documents       | GET / POST  | 单 Space 文档列表 / 创建 identity 与初始 WorkingCopy     |
| /documents/{documentId}           | GET / PATCH | 唯一归属、membership、Locale 概览 / membership 更新      |
| /documents/{documentId}/draft     | GET / PUT   | 精确 Locale WorkingCopy 读取 / 替换保存                  |
| /documents/{documentId}/revisions | POST / GET  | 固定保存版本为不可变 Revision / 列表或精确 revision 筛选 |

Project Hub 的 GET query / POST body 显式携带 organizationId，Project 内不重新
选择组织。Space/Document 的上级归属由路径及服务端解析，不接受客户端伪造多个
Space 或跨项目重挂。Document identity、Locale、适用产品版本、内容 Revision、
API DefinitionRevision 与 Publication 分离。FAQ/API 是 Project 独立来源；本项
不为它们生成端点、Space 文档、批准流程或 payload 协议。

Document 只属于一个 Space；membership 的 collectionIds 为同 Space、同 identity
的 0..N 个组织位置，primaryCollectionId 可为 null，否则须为集合中的唯一一个。
PATCH 原子替换 membership，不改变 Document identity/Space。Collection 不是 ACL
也不构成 Site 导航。JSON Schema 检查结构、重复 ID、单值/null；同 Space、实体存在、
Primary 属于集合、Locale 唯一与引用归属由 Phase 1 服务验证，当前未验证。

title、Audience、适用版本和 KDoc 正文属于 Locale WorkingCopy；Document 详情列出
各 Locale 编校状态、精确 reviewRevision/approvedRevision。/draft 与 /revisions
必须指定 locale，无隐式回退。编辑侧缺失变体为不可用；发布侧缺失语言默认告警隐藏、
显式回退并标记未翻译的规则仍由 Publication 合同和未来解析器负责。

创建 Document 时省略 applicableProductVersionIds 才以当前 Project 默认产品版本
初始化（默认 null 时 []）；显式 [] 为没有选择，不表示 latest。保存请求必须明确
完整适用版本集合。修改 Project 默认值不改已有 Document/FAQ/Site、来源或历史修订。
真实产品版本存在性、归属与解析留在业务阶段；不在此发明产品版本分支。

WorkingCopy 的 workingCopyVersion 是独立 opaque 并发基准，不能用 approvedRevision
代替。PUT 要求 expectedWorkingCopyVersion 与 nullable expectedApprovedRevision，
成功只保存 WorkingCopy；失败保留本地输入。客户端仅比较同 documentId/locale/
批准基准的上下文，基准改变时不能假造同源比较或自动合并。重新加载前二次丢弃确认、
复制/保留及离线恢复 UI 属于 Phase 2，本项无浏览器行为证据。

POST revisions 只接受精确保存版本与批准比较基准，不接受另一份未保存正文。返回
不可变 documentId/locale/revision，后续提审/批准必须固定此元组，不随 WorkingCopy
移动。创建不等于提审批准，批准只赋予未来解析资格，不触发发布/激活；本项无审核
动作端点或全局 Published 状态。API DefinitionRevision 走自己的验证流程。

所有操作继承 bearerAuth；服务端解析 principal 与 Organization/Project/Space/Document
有效权限，响应 authorization 仅表达服务端上下文，不作为下一请求的授权声明。
四类默认角色 administrator/editor/reviewer/viewer，不增加 Publisher；继承/例外及
动作矩阵由 Phase 1 落地，不能仅用角色名、Audience 或 Collection 推导权限。
Project 创建检查 Organization 权限；Project 设置检查项目管理权限；Space 创建、
Document 创建/编辑/提交检查相应有效权限。列表在标题、内容和计数前过滤权限。
文档批准权限不自动赋予站点构建/激活/回滚权限（项目管理员或站点负责人）。

错误响应目前只定义 HTTP 状态与语义，不提供临时私有错误正文。401 身份无效，
403 有效权限拒绝/撤销，404 对象或精确 Locale 不可用，422 输入不合法，409 写入
因归档或并发基准失效拒绝。拒绝不泄露无权标题、计数、WorkingCopy 或批准内容。
归档 Project/Space 冻结新建与内容写入（Document 归档也禁止内容写入），不改现有
线上站点；新发布构建/归档来源排除/显式停站仍在后续阶段。

T010 承接并复验：application/problem+json、ETag/If-Match 与上述保存基准字段的
唯一映射、409 DOCUMENT_CONFLICT 的授权后最新 WorkingCopy/精确批准基准、归档与
权限失败分流、不泄露对象的 masking、Cursor、Idempotency-Key 以及 metadata
PATCH 并发约定。当前列表只有 items 初始封套，不宣称完整无分页集合；不提前定义
游标、幂等键或统一冲突正文。T011/codegen 必须等待 T010，T009 完成不放行 P0-EXIT。

[fixture 矩阵](fixtures/cases.json) 是离线测试索引，不是新 API wire format；56 条
显式完整输入，覆盖每个 operation 的 request/response 成功形状及 24 条反例。
包含 nullable 批准基准、零 membership/默认初始化输入、缺 Space/Locale/保存基准、
伪造授权、多个 Primary、重复版本、HTML/Tiptap、重复块 ID 和 moving latest。
反例只证明合同拒绝，不证明服务端真实拒绝、批准、并发事务或发布原子性。

根 `pnpm validate-contracts` 使用精确固定的 @apidevtools/swagger-parser 验证 OAS
元结构与本地引用，禁用 HTTP resolver，再用既有 Ajv 2020-12 编译全部 Schema、
按实际 operation 参数/正文/成功响应验证 fixture，KDoc 继续使用现有 validator。
未解析引用、未拥有输入、缺输入、未知 expectation 或错误预期均失败；根 lint 继续
checkJs/noEmit，test 核对 49 条既有 KDoc 在 API 中的接受结论。没有新增 Go API
validator 或双端 API 行为；原 TS/Go 诊断与迁移完整输出比较保留。
