# DocFabric 下一批视觉打磨交接

在 `/Users/xiaogang/github/jacktea/DocFabric` 继续 P2-E13。下一候选「读者端与 API 定义详情视觉收敛」；编号 P2-T045 为建议值，收到单独执行授权后先核对注册表编号与依赖，再细化规格、登记 Ready 并认领开工。

- 阅读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md` 的 Phase 3 与 Phase 6、`docs/issues/README.md`、`registry.json`、P2-E13、P2-T041～P2-T044 及各自验收证据。复核冻结决定、原型索引、状态矩阵中读者端 Help Center / 文档 / FAQ / 站内搜索 / 内部知识站，以及 API 定义管理、定义概览、契约阅读、修订与验证、设置与导入的选定原型和附带纠正。视觉基线沿用松绿主题与仓库 `unslop` skill。
- 核对本分支最新的 P2-T044 本地交付，记录实际 HEAD、Owner 和工作基线，保留既有工作区修改。复核 P3-EXIT、P4-EXIT、P6-EXIT、P7-EXIT 与相关权限门禁、真实读者证据和现行 Core OpenAPI（0.52.0 / 162 操作）。
- 范围限管理台与读者端已有的：读者 Help Center 首页、文档阅读、FAQ 阅读、站内搜索、内部知识站认证状态；管理台 API 定义详情、不可变 Definition Revision 阅读/过滤、验证与导入入口。读者端与 API 定义共用控制台现有的表面、状态与焦点规则，但读者端不引入后台 Shell。
- 保持：读者只读取当前 Site 的 Active Publication 与读者授权，不泄露草稿/无权限标题或计数；Locale 缺失隐藏或显式回退；内部站点拒绝页不泄露文档标题；API 版本来自 Publication 固定 Revision，Definition Revision 不可变，无效契约不参与发布，不提供 Try It/密钥。Analytics 与 AI/实时协同不在本批。
- 运行 Reader 与管理端的 lint、test、build 及适用的读者/API 回归；结合 1440/1024/768/390px Chromium 走查加载、空、无结果、错误、鉴权拒绝、键盘焦点和响应式。隔离真实 Core/Worker（必要时 Meilisearch）复验 Active Publication 读取、内部站点鉴权与 API 固定 Revision。分别记录 fixture 与真实服务命令、工作目录、退出码、截图、限制及证据。
- 交付证据齐备后标 Review，按冻结原型、差异、权限及契约证据自审。按结果同步目标 Issue、注册表和 STATUS，作本地提交，并返回下一项的可复制交接。
