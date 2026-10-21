# P2-T011 单独自审记录（Review → Done）

- 自审类型：**单独自审（同一执行模型 ZCode (GLM-5.3) 复核自身交付），非独立审查**。
- 自审时间：2026-10-21；复核基线 `1c3a9deea8179d0f9e5503341a0054c69cb3301f`（与开工基线一致，`git merge-base` 校验通过）。
- Review 状态登记后复核；复核项、差异与结论如下。

## 1. 范围与差异复核

- `git diff 1c3a9de --stat` + 未跟踪文件清单逐项核对：7 个修改文件 + 新增 `services/projectAdminService.ts`、`components/versions/`、`components/settings/`、`tests/project-version-settings.test.ts`、`evidence/P2-T011-*`、9 张截图。全部落在 Issue 声明的模块边界与必要关联内（WorkspaceSlot/ProjectAppShell 接线、两个集成脚本追加段），无无关重构。
- 固定基线审计 exit 0：1060 个历史文件 SHA-1 逐字节保护；93 个其他 Issue 与 9 个 Gate 在 registry 中逐项 deep-equal 不变；15 个迁移与 `api/openapi.yaml`（0.11.0）、`api/PROTOCOL.md`、`schema.gen.ts` 零变更——本项纯消费既有契约。
- 截图核对：60 张前序截图（含 T010 的 6 张）与 report.json 历史条目 deep-equal 保留；always-capture 前缀切换前确认 T010 截图在库（交接要求）。

## 2. 语义与冻结规则复核

- 逐一对照 ADR-013 状态矩阵：允许 active→maintenance / maintenance→archived / 直接 active→archived；逆向 422、同值 no-op 轮换令牌、archived 冻结 409 且可读、归档默认 422、archived 默认候选 422——fixture、HTTP 服务映射与真实 Core 断言三方一致（真实行为以后者为准，fixture 仅为离线开发保真）。
- 逐一对照 decisions.md 规则 8 与页脚“架构与语义约定”：默认切换真实 SQL 断言零 applicability 改写、版本 ETag 不变；两页面无任何 Document/FAQ/Site 写路径，P2-T006 `availableVersions` 数据源未动。
- 原型纠正执行到位：无“解除归档”（原型 pre-decision 元素，ADR-013 覆盖）、无创建即设默认/Site 关联/description/使用计数（契约无字段，界面如实注明而非伪造）。归档确认为显式幂等命令 + 输入项目名解锁 + 取消不归档（SQL 断言）。
- 权限：非管理员全页只读说明；viewer 真实 403；成员可读注册表；与 ADR-010 manage_project 边界一致。

## 3. 验证证据复核

- 根六项复跑记录与 [命令台账](P2-T011-commands.json) 一致，全部最终 exit 0；8 次中间失败（tsc×2、admin-web test×1、lint×2、screenshots×3、core×2）全部如实登记并附修复方式，无“通过”造假。
- `pnpm --dir apps/admin-web test` 自审时复跑：85/85（14 项 P2-T011）。
- `node scripts/admin-editor-core.mjs` 最终 339 次请求/响应契约校验（较 T010 +41），覆盖全部验收路径含 SQL 级断言（默认指针、applicability 零改写、归档后 lifecycle）。
- 9 张截图逐一人工查验 3 张关键图（注册表主视图、设置保存、归档确认）：布局符合选定原型视觉、状态徽章/★ 标记/冻结说明正确、确认按钮解锁门控正确。

## 4. 自审中发现并当场修复/确认的事项

1. fixture `updateVersion` 最初遗漏“归档 Project 冻结版本写”守卫（单测抓出）→ 补 `assertProjectWritable()`，与后端 409 ARCHIVED 语义对齐。
2. HTTP 测试 header 断言使用 `Headers` 规范化前的大小写（`Authorization`/`If-Match`）→ 改为迭代后的小写键。
3. 三个表单视图 label 未与 input 建立 DOM 关联（无障碍 + 自动化可定位性缺陷）→ `htmlFor`/`id` 修复，截图与真实 Core UI 段随之通过。
4. `admin-editor-core.mjs` 的 428 探测原走 `contractFetch` 会在客户端被契约校验器正确拒绝（无法到达服务器）→ 改用 raw fetch 并注明原因，实测服务器返回 428。
5. 确认非缺陷：设置页保存往返未触碰项目 name，Shell 的 hash 路由名不受影响；`currentProject` 视图模型刷新属 Shell 既有行为，已在证据“边界”中如实记录。

## 5. 结论

范围、语义、验证证据与依赖四项复核通过，未发现未记录的偏差或未验证的声明。P2-T011 具备转 **Done / self_review_passed** 条件（自审，非独立审查）；下一候选 P2-T012 仅准备交接，不自动执行。
