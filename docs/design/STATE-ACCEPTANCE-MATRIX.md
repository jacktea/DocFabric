# DocFabric V1 关键状态与交互验收

本表是设计验收约定，不代表功能已经实现或通过测试。主流程配套截图见最终 REVIEW-INDEX；若原型只用 inset 表达替代状态，实现时不得把互斥状态同时显示。

| 场景 | 必要状态/行为 | 人工核对与实现验收 |
|---|---|---|
| Organization/Project 切换 | Org项目中心与Project工作区分开；Org切换显示可访问Org；Project切换只列当前Org可访问Project | 不引入Workspace第三层；切换后scope和面包屑一致 |
| Project列表 | 最近访问、全部、Grid/List、过滤空结果；新建/无权限/空组织 | 初始化模板不成为永久类型；内容单位项 |
| Project总览 | 最多3个固定Site、查看全部、我的待审、内容治理入口 | 不显示API运行监控、全局Published内容状态 |
| 内容列表 | 加载/首个空状态/筛选无结果/错误重试/有权限操作 | 全局四种编校状态；FAQ/API不归Space |
| Space结构 | 根文档、多集合引用、Primary可空；移除membership与归档文档区分 | 同一文档identity不复制；不引入CollectionACL |
| Editor默认 | Editor+Properties；SpaceContext可展开/收起 | 格式菜单上下文出现；无常驻AI/实时协作头像 |
| 工作副本保存 | 保存中/已保存/离线未保存/失败重试 | 失败保留输入；保存不生成Revision |
| 并发冲突 | 本地/服务端更改对比、保留/复制本地内容、明确重新载入后果 | 不静默覆盖或丢弃；离开页面未保存提示 |
| 提交审核 | 校验、确认、生成不可变Revision、等待审核 | 提审本身不改变Site；审批权限控制 |
| 审阅修订 | 只读差异、批准/退回理由、过期审核上下文 | 审核目标是精确Revision；批准不发布 |
| 多语言 | 当前编辑Locale、创建缺失Variant、语言缺失状态 | 同identity；不把Locale“激活”混同Publication |
| FAQ分类 | 0..N普通分类、未分类 | 无Primary分类；分类不控制权限 |
| API导入 | 文件读取/解析/有效/警告/无效/取消；真实字段行定位 | 精确不可变DefinitionRevision；无效不参与发布；旧Publication不变 |
| API契约阅读 | Revision切换、Tag过滤空、已弃用、Schema循环折叠/未解析ref | OpenAPI3.1 null与security语义准确；无TryIt/密钥 |
| 素材 | 上传进度/失败重试、未引用、引用保留、替换版本、选择器插入 | AltText可编辑；现有Publication资产不变；版本机制待确认 |
| 复用内容 | 草稿/已批准、被引用位置、更新引用 | 在消费者草稿更新并重新审核；具体固定时机待确认 |
| 产品版本 | 新建/重名/默认/维护/归档 | 不创建分支、不复制文档；默认变更仅影响将来 |
| 管理搜索 | 当前Project/类型/版本/Locale/编校态/授权过滤、无结果/错误 | 不泄露无权限标题或计数；与读者搜索区分 |
| 项目顶部搜索 | 桌面顶栏原位直接输入与下方结果浮层、窄屏图标弹层、加载/空/错、标题与正文命中摘要高亮、结果直达 | 打开和关闭保留当前页面及编辑状态。结果展示命中上下文片段并受当前 Project 授权约束。「查看全部」带关键词进入完整搜索页。 |
| 内容治理 | 到期复审、过期、坏链、无负责人 | 健康标记不自动改编校态或当前Publication |
| Site草稿 | 自动保存/未发布差异/无更改 | 保存不改变当前激活Publication |
| 内容来源解析 | 候选→实体去重→可用/排除；缺Locale/未批准/版本不符 | 重叠来源不能重复计数；结果固定精确修订 |
| 公开访问范围 | 展示匿名访客可读取的来源分类 | Customer标签本身不等同登录权限；公开组合需人工核对 |
| 导航 | 手动/动态Collection引用、只读生成节点、路由冲突、来源丢失 | 动态节点编辑需转手动；不会反向修改Space结构 |
| 主题 | 桌面/移动预览、对比度提示、未发布差异 | 不复制系统技术说明为读者文案；无任意JS |
| 草稿预览 | 解析有效/阻断错误/内容变化后预览过期 | 预览非发布；身份限制；不可拿旧预览覆盖新草稿 |
| Publication构建 | 排队/解析/验证/构建/成功待激活/失败 | 失败不影响当前激活；成功也不等于已激活 |
| 激活 | 比较当前与目标、确认/失败/成功 | 原子切换精确Publication，保留审计 |
| 回滚 | 可用历史成功制品、访问策略差异、无权限/制品缺失 | 重新激活历史制品，不重建、不覆盖历史、不改Draft |
| Reader Help Center | 首页/文档/FAQ/站内搜索、版本/Locale切换 | 内容来自当前Publication；无后台Shell |
| Reader文档 | 长标题/目录/Steps/Callout/Table/Code/PreviousNext/反馈 | 阅读优先；代码横滚；窄屏抽屉 |
| Reader搜索 | 加载/无结果/错误重试/过滤/分页 | 只查当前Publication与读者授权；无草稿和隐藏结果泄漏 |
| Developer Portal | API导航/参数/请求响应/Schema/代码语言/复制 | API版本来自Publication固定Revision，与ProductVersion分开 |
| Internal Site | 未登录/登录过期/已登录有权/已登录无权403 | 拒绝页不泄露文档标题；保留安全返回地址 |
| 成员权限 | 直接/Org继承/Space补充/Document例外、有效权限解释 | 移除直接授权不移除继承；最后管理员保护 |
| Project设置 | Dirty/校验/取消/保存、归档确认 | 不篡改不可变Revision或已有SitePublication |
| Organization管理 | 成员/团队/身份集成、无权限 | Org与Project角色不混用；不在原型放秘密凭证 |
| Onboarding | 可恢复步骤、创建Project/Space/Doc/Site、图片、审核、预览、激活 | Skip不伪造完成；不用Git/部署术语；显式激活 |
| 全局可访问性 | Tab顺序/焦点环/对话框焦点锁定/Esc关闭/标签与报错关联 | 后续实现实测，截图不足以证明WCAG达标 |
| 响应式 | ≥1280主桌面；1024检查器抽屉；≤768单栏/导航抽屉 | 密集管理表格提供有意义横滚或详情，不把短标签挤成竖排 |

## 空间与组织设置增补（2026-11-16）

[完整字段、状态与 S01–S05/O01–O03/U01–U02](space-organization-settings-spec.md)。空间创建/设置覆盖合法字段、默认值继承、冲突、归档和负责人非授权；组织设置覆盖独立路由、只读/编辑、组织切换隔离、名称刷新。2026-11-17，P2-T052 使用真实 Core、PostgreSQL、Worker 和 Chromium 复验，S01–S05、O01–O03、U01–U02 均通过，单独自审 Done。角色隔离、强 ETag 与持久化、归档拒写和发布边界均有运行证据。两条设置旅程和两次归档的五个观测点返回同一 Active Publication、build 和固定内容摘要。键盘、错误播报及 1440/1024/768/390px 的结论覆盖本机 Chromium。 [联合验收及限制](../issues/evidence/P2-T052.md) · [实际对照](../issues/evidence/P2-T052-observations.json)
