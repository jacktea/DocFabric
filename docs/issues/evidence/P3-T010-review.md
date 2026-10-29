# P3-T010 自审记录 — 单独自审，非独立审查

- 自审人：ZCode (GLM-5.3)（与实现同一模型、同一会话，明确非独立审查）。
- 实现候选：`0440395`（基线 `50beb73`）。
- 自审时间：2026-10-29，候选提交后进行。

## 范围与方法

1. 复读 `backend/internal/core/publication_public.go` 全文与 `scripts/openapi-contract.mjs` 豁免 diff。
2. 核对契约层匿名声明的合同可见性（security 数组）与历史 fixture 字节冻结。
3. 核对交付边界：admin-web / migrations / events / kdoc-schema / publication-schema 零改动；`apps/site-renderer/dist` gitignore；工作树干净。
4. 复跑固定审计（Review 与 Done 双状态）、`git diff --check`、关键验证链（lint/test/build/core:integration/site-reader-core.mjs）。

## 发现与处置

| #   | 发现                                                                                                                                       | 处置                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 实现候选前（审计编写阶段）发现两个公开操作未在合同层声明显式 `security: []`——匿名性仅由传输实现保证，合同经全局 security 仍宣称需要 Bearer | 候选提交前已修正：补显式空 security 数组；收紧检查器强制 `getPublicSite*` 必须声明匿名 security、其余操作匿名覆盖仍被禁止；codegen 重生成并复跑验证（登记于证据 Self-review finding 节） |
| 2   | `loadPublicHead` 对 manifest JSON 解析失败返回 404（与 restricted 同形）                                                                   | 确认为 fail-closed 正确语义：publications.manifest 受 jsonb CHECK 约束恒为对象，解析失败即异常数据，不泄露区别                                                                           |
| 3   | 资源响应 byteSize 契约上限 8 MiB 而 `loadPublicHead` 未做单资源上限                                                                        | 确认无实际暴露：Worker 构建时已拒绝 >8 MiB 资源（RESOURCE_INTEGRITY），成功制品不可能携带超限资源；与 activationCandidate 校验口径一致，不另造口径                                       |
| 4   | 静态导出泄漏扫描覆盖面                                                                                                                     | 确认 walk 遍历全部 `.html`（含抽屉副本），且先剥离合同规定的 `assets/{assetId}/v{n}.ext` 传输路径再扫描；documentId/spaceId/snippet/asset id/revision 均为零命中                         |
| 5   | 台账诚实性                                                                                                                                 | 中间失败（lint 竞态、stale 清单哈希、spike 500、snippet/编校流程契约误用、浏览器断言多轮修正、security 缺口）全部保留于 commands.json，未删改                                            |

## 复跑结果（候选 `0440395`，安全注记修正后）

- 固定审计 exit 0（Review 与 Done 状态）：57 changed / 1579 protected / 101 其他 Issue / 9 Gate / 25 迁移不变 / 87 操作 / 56 路径 / 2 匿名操作。
- `git diff --check` 干净；fixtures 相对基线零删除行（纯增量）。
- 最终验证链（台账 22–26）全 exit 0：`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm core:integration`（1821 响应 / 87 操作全覆盖 / 61 Manifest 冻结校验 valid / 712 事件配对 / 30 来源 39 写操作不变）、`node scripts/site-reader-core.mjs`（73 组契约校验交换、9 张截图、激活/回滚一致性）。

## 结论

自审通过，**Done / self_review_passed（自审，非独立审查）**。范围、证据、依赖与历史保护复核无遗留缺陷；未验证边界（读者检索 Phase 4、FAQ Phase 5、API 阅读 Phase 6、受限运行时鉴权 Phase 7、反馈统计 Phase 8、显式停站 T012、部署/CDN）在证据 Boundaries 节如实登记。
