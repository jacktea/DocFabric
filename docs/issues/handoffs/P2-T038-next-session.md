# P2-T038 新会话提示词

> 在 `/Users/xiaogang/github/jacktea/DocFabric` 仅实施 P2-T038「管理列表、网格与选择器接入轻量查询」。先读 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`、Issue 执行约定、`registry.json`、Phase 2 P2-E12、P2-T038 Issue、素材库重构计划与设计参考、冻结的设计决定、原型纠正与状态矩阵。再读 ADR-017、OpenAPI 0.50.0，以及 P2-T035、P2-T036、P2-T037 的验收证据。核对 P2-EXIT 和 P2-T037、P2-T016、P2-T026、P7-T008 的 Done 与实际证据。
>
> P2-T037 已交付精确版本图片识别、原始宽高、缩略图与大图预览，见 [验收](../evidence/P2-T037.md) 与 [命令台账](../evidence/P2-T037-commands.json)。以现场 Git 为准。预期基线为 `codex/phase-7-internal-knowledge-access`（以现场 HEAD 为准，P2-T037 本地收尾提交），OpenAPI 0.50.0，迁移 0040。检查 HEAD、暂存区及工作区，逐项核对并保留现有素材 UI、选择器、测试、依赖锁文件及规划改动。规格复核后标 Ready，认领时记录 Owner、实际基线与 In Progress。
>
> 管理列表与文档、FAQ 选择器使用 `queryAssets` 的服务端筛选和游标。插图用 `canInsertImage=true`，附件可按 PDF 类型筛选。列表读 `currentVersion.image`，历史版本读精确版本详情。网格与选择器按可视范围读 `GET /assets/{assetId}/versions/{version}/previews/thumbnail`，详情打开后读 `large`。用精确素材 ID、版本和规格绑定请求，处理占位、撤权和切换 Project 的过期响应。只有明确的原图或下载动作读取原件。保留现有上传、替换、AltText、版本历史及清理入口，沿用 KDoc 引用语义。文件夹、批量移动、全屏及上传类型规则分别留给 P2-T039、P2-T040。
>
> 跑根六项和管理端测试。以隔离 PostgreSQL、RustFS、Core、Worker 和 Chromium，用真实会话检查约 2,400 个素材的首屏、翻页、视口网络请求与响应字节，验证无逐行查询、无隐式原件读取，并走查文档和 FAQ 两个选择入口、乱序、错误重试、鉴权、键盘和窄屏。记录 cwd、退出码、证据与未验证项。先标 Review，按自审结果同步 Issue、registry、STATUS。仅本地提交，完成后提供 P2-T039 的可复制交接。
