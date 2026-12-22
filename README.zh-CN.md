# DocFabric

[English](./README.md) | 简体中文

DocFabric 是一个面向产品、项目与组织的统一文档知识平台。它用一套知识核心维护内容，再把同一份内容按不同受众与渠道发布为独立站点：产品帮助中心、FAQ 站点、Developer Portal / API 文档、内部知识库。

内容与站点是解耦的：一篇文档可以同时被多个站点使用；一次发布是一个完整的站点版本，基于不可变快照，可以随时激活、回滚或停用。全部数据保存在你自己的数据库与对象存储里，支持完全私有化部署。

## 功能特性

### 内容创作

- 块级富文本编辑器：表格（合并/拆分、列宽、底色）、图片上传与裁剪、画板绘图、LaTeX 公式、标题自动编号、多栏布局、代码块等。
- 文档模板库：从模板新建文档、把文档另存为模板、按分类管理模板。
- 复用内容（Snippet）：一段内容多处引用、统一维护。
- 文档间链接与块级摘录：引用其他文档的段落，源文档更新后引用同步冻结快照。
- 多语言内容：同一文档维护多个语言变体，站点按读者语言展示。
- 导入与导出：Markdown 导入（单篇与目录压缩包）、`.dfpkg` 原生无损包导入/导出、PDF、Word（DOCX）与 Markdown 文档导出、站点静态导出（可托管到 CDN/OSS）。

### 审校与发布

- 编校工作流：草稿 → 审阅 → 批准 → 发布。编校批准与线上发布是两个独立动作，草稿内容不会影响线上站点。
- 审阅协作：审阅人指派、「待我审阅」清单、批注、修订版本与差异对比、项目级批准门槛（警告/阻断）。
- 批量操作：文档管理视图（树形表格）与按目录批量管理。
- 多站点发布：一个项目可生成多个站点；发布基于不可变快照，支持显式/自动激活、历史版本回滚。
- 站点管理：公开站点与受限站点（需登录访问）、站点入口 slug 与域名管理、SEO 与重定向。

### 读者端站点

- 独立站点渲染器：一个进程按域名与路径服务全部站点，无状态、可水平扩展。
- 阅读体验：目录树导航、全文搜索与快捷搜索面板、目录位置高亮、图片画廊全屏预览。
- 读者洞察：访问分析（PV/UV）、内容反馈投票。
- 站点级 MCP：开放后 AI 代理可以直接检索已发布内容（可匿名访问）。

### FAQ 与 API 文档

- FAQ：多分类、关联文档、多语言变体，可发布为独立 FAQ 站点。
- Developer Portal：OpenAPI 结构化导入、API 参考阅读、Try-It 在线调试，API 文档不退化为普通文章。

### 内部知识库

- 组织 → 项目 → 空间的层级结构与 RBAC 权限，检索与访问全程权限感知。
- Team 与成员管理、OIDC 单点登录。
- 受限站点支持本地账号与组织身份登录。

### AI 辅助

- 作者侧 AI 生成：管理员配置模型连接（支持内网/本地端点）后，作者可在文档等内容上使用 AI 辅助生成。
- 管理端 MCP：AI 代理可探查知识空间、检索内容、起草文档与 FAQ、提交人工审核（AI 产物不绕过人工审阅直接上线）。
- `docfabric agent install`：一条命令为 Claude Code / Codex 等 Agent 客户端安装 Skill 与 MCP 注册。

### 集成与自动化

- REST API：OpenAPI First 契约，管理端与读者端双端点。
- Outbound Webhooks：业务事件推送到外部系统，失败投递可在界面重放。
- `docfabric` CLI：Markdown 批量导入、发布构建、素材上传，适合在 CI/CD 中推送内容到已部署的 DocFabric。

### 治理与运维

- 操作审计日志：双账本留存，支持 CSV/JSON 导出。
- 后台队列（Outbox DLQ）可视化：失败任务分类重放、批量重试、显式核销。
- 备份与恢复：数据库 + 对象存储的备份/恢复/校验工具与操作手册。
- 可观测性：server / worker / renderer 三进程 Prometheus `/metrics`，附 Grafana 看板与告警模板。
- 内容治理：坏链检测、负责人与复审日期、过期规则、项目治理看板。
- 高并发部署基线：PgBouncer 事务级连接池、快慢 Worker 分离、多副本拓扑。

## 快速开始（自托管）

一台装有 Docker + Compose v2 的主机即可，无需源码、无需 Go / Node.js / pnpm：

```sh
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash
```

安装脚本会自动完成：拉取预构建镜像（默认阿里云 ACR 公开源，可改 GHCR 需登录）、生成随机密钥、执行数据库迁移、启动全部服务，并引导创建首个组织管理员。默认所有端口只绑定 `127.0.0.1`；交互安装时可确认开放局域网访问。

安装完成后的典型使用路径：

1. 浏览器打开管理端 `http://localhost:8080/admin/`，用首个管理员账号登录。
2. 创建组织、项目与知识空间，开始编写文档（也可用 CLI 或导入功能批量迁移已有 Markdown）。
3. 文档提交审阅并批准后，创建站点、选择内容范围、构建并激活发布。
4. 在站点页面点击「访问真实站点 ↗」，打开读者站点 `http://localhost:4321/s/<slug>`。

常用运维命令（同一脚本）：

```sh
# 升级到新版本（自动执行前向数据库迁移；升级需停机，窗口估算见部署文档）
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash -s -- upgrade

# 查看服务状态
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash -s -- status

# 卸载（数据卷默认保留；--purge-data 连数据一起删除，不可逆）
curl -fsSL https://raw.githubusercontent.com/jacktea/DocFabric/main/deploy/install.sh | bash -s -- uninstall
```

更多安装选项（安装目录、端口、绑定地址、非交互参数）、反向代理与 HTTPS 拓扑、升级停机窗口、高并发扩展，见[部署与运维手册](./deploy/README.md)。

## 文档

使用者与运维：

- [部署与运维手册](./deploy/README.md)：一键安装/升级、compose 编排、反代拓扑、升级停机窗口、排障。
- [备份与恢复手册](./deploy/BACKUP-RESTORE.md)：备份策略、恢复与校验流程。
- [高并发多副本部署基线](./docs/development/high-concurrency-deployment.md)：PgBouncer、多副本与数据库治理。
- [docfabric CLI 与 CI 集成指南](./docs/development/cli-and-ci.md)：安装、凭证、命令示例、GitHub Actions / Gitea Actions 配方。

开发者：

- [本地开发工作流](./docs/development/getting-started.md)：从克隆仓库到四个入口全部启动、健康检查与故障定位。
- [仓库结构与技术栈](./docs/development/workspace.md)：技术选型、架构原则、Workspace 目录说明。
- [文档地图](./docs/README.md)：全部文档的职责、生命周期与分层阅读协议。
- [架构决策记录（ADR）索引](./docs/adr/README.md)。
- [API 契约](./api/openapi.yaml)：OpenAPI 3.1 正式契约。

## 许可协议

DocFabric 是自由软件：你可以在 Free Software Foundation 发布的 [GNU Affero General Public License](./LICENSE)（第 3 版或你自行选择的更高版本）条款下重新分发与修改它。

该许可证要求修改版本的源代码以相同许可开放，包括通过网络提供服务时的使用场景（AGPL 特有的网络条款），因此本平台的衍生版本同样保持开源。
