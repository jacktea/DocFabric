# P2-T009 — 单独自审记录

- 审查者：Codex (GPT-6)，**自审，非独立审查**；2026-10-21。
- cwd：`/Users/xiaogang/github/jacktea/DocFabric`。
- 固定原始基线：`77cd5f4fd9c0ad16631de3c943fab5c8d2d89084`。
- 流程：实现/双重验证完成 → Review 状态 → 单独复核差异/源码/证据 → self_review_passed。

## 发现与修复

1. **草稿恢复缓存隔离清理**：在执行浏览器全流程回归时，前序 P2-T007 模拟离线崩溃后遗留在浏览器 `localStorage` 中的草稿恢复标记（`recoveryPending`）会导致文档编辑器渲染“发现本地未保存草稿”提示并禁用“＋”（插入内容块）按钮。修复为：在截图自动化脚本进入编辑器时，检测到该提示后显式调用“丢弃缓存并重新加载”以干净状态加载文档，确保块插入菜单与素材选择器稳定可用。
2. **模态框 Escape 键全局捕获**：在选定原型 `f5f6ecadf7ca4b28b1e19c302a8c1a86` 对话框交互核对中，原实现仅在 `role="dialog"` 容器的局部按键事件中监听 Esc，若焦点落于外部元素则可能漏触发。修复为：在 `AssetManagementView` 和 `AssetPickerModal` 中均增加 `useEffect` 全局 `keydown` 监听，确保无障碍（a11y）标准下的键盘 Esc 操作在任意焦点状态下均能可靠关闭模态框。
3. **Core 集成测试 JSDoc 强类型签名**：针对 Core 物理集成测试脚本 `admin-editor-core.mjs` 中对素材列表条目的类型推断，明确补充 `(/** @type {{assetId: string, currentVersion: number}} */ a)` JSDoc 注解，彻底杜绝隐式 any，顺利通过根项目 strict `tsc` 校验。

## 逐项复核

1. **准入与范围**：前序依赖 P1-EXIT、P2-T004/T005/T006/T007/T008 均已 Done，固定基线已审计；严格局限于 P2-T009。未修改 93 个其他 Issue、9 个 Gate、15 个历史迁移与 49 张历史截图。
2. **素材版本不可变性与替换语义**：素材版本采用递增编号（v1, v2...），替换素材绝不覆盖旧版本二进制或哈希；旧 Publication 与历史 Revision 固定锁定旧版本快照；物理 S3 (RustFS) 存储核实验证新旧两版二进制内容独立共存。
3. **AltText 分离架构**：素材库元数据维护全局默认 AltText，文档正文图片块节点可独立覆写 AltText，覆写后不反向污染素材库默认元数据，满足两层分离语义。
4. **上传进度与超时重试恢复**：落实异步任务队列横幅，直观呈现上传中、进度百分比、网络超时/503 错误状态及单项重试恢复功能。
5. **文档编辑器集成**：在文档编辑器块菜单及右侧属性面板图片引用上均提供素材选择器入口，支持网格缩略图预览与搜索过滤。
6. **视觉与设计规范**：严格对齐选定原型 `f5f6ecadf7ca4b28b1e19c302a8c1a86`；768px 单栏移动适配无横向溢出；键盘 Tab 与 Esc 焦点无障碍流转。

## 复验与结论

- 根六项检查 `pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check` 全部 exit 0。
- 前端测试 60/60 全部通过（包含 6 项素材管理单元测试）。
- 真实 Core / PostgreSQL / S3 集成 263 次请求/响应契约校验通过。
- 浏览器截图生成 5 张 P2-T009 截图，49 张历史截图保留，report 累计 54 项。
- 固定基线审计脚本 `P2-T009-audit.mjs` 验证 1028 个历史文件字节级一致，exit 0。

结论：**self_review_passed**，范围内无未决阻断项，允许流转至 Done。变更仅本地提交，未推送、未合并、未部署。
