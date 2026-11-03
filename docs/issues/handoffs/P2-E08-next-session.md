# 下一会话提示词 — P2-E08（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 执行 **P2-E08 — air-editor 能力吸收批次 2（KDoc 契约扩展）**。按用户调度逐项执行（推荐顺序 P2-T032 → P2-T029 → P2-T030 → P2-T031），一次只完成认领的一项，不自动遍历，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约文件与 27 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`docs/issues/README.md`、`docs/issues/registry.json`。
2. 读取本批各项规格：[P2-T029](../phase-2/P2-T029.md)、[P2-T030](../phase-2/P2-T030.md)、[P2-T031](../phase-2/P2-T031.md)、[P2-T032](../phase-2/P2-T032.md)；前置批次 [P2-E07 各规格与 Execution Record](../phase-2/README.md#p2-e07)（含 `toKdocInput` 保存边界、EditorHostHooks、TableActions 等机制）。
3. **必读契约链路**：`packages/kdoc-schema/schema.json`、`packages/kdoc-schema/fixtures/cases.json`、`packages/kdoc-schema/README.md` + `MIGRATION.md`、`scripts/kdoc-tiptap-codegen.mjs`、`scripts/api-codegen.mjs`、`scripts/kdoc-validator.mjs`、`backend/internal/kdoc/schema.gen.go`（DO NOT EDIT 生成物）。
4. 先现场检查 Git 状态：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P2-E07-audit.mjs
```

`P2-E07-audit.mjs` **exit 0 才可开工**（它以当前 HEAD 为 head 动态审计；认领后 registry 推进会使既有审计按预期失败，开工判定用认领前那次运行并双录入账）。

## 分支

新建 `codex/editor-absorption-batch2`，自 `codex/editor-absorption-batch1` 的 HEAD（`0f1580e`，含未合并的 P2-E07 批次）切出——batch1 尚未合并，叠在其上避免冲突。不要动 `codex/phase-4-search`。

## 契约扩展全链路（T029/T030/T031 通用，顺序即依赖）

1. `packages/kdoc-schema/schema.json` 改 $defs（封闭枚举，执行时定案项见各 Issue）。
2. `fixtures/cases.json` 增正反用例（含向后兼容：无新 attrs 的旧文档合法）。
3. `packages/kdoc-schema/README.md`（语义边界）+ `MIGRATION.md`（V1 内扩展、version 仍 1）。
4. `node scripts/kdoc-tiptap-codegen.mjs`（再生 TS generated）→ `node scripts/kdoc-tiptap-codegen.mjs check`。
5. `node scripts/api-codegen.mjs write`（再生 `backend/internal/kdoc/schema.gen.go`）→ `node scripts/api-codegen.mjs check`。
6. `scripts/kdoc-validator.mjs` 共享矩阵 TS/Go 一致（经 `pnpm validate-contracts`）。
7. 编辑器注册与 UI（`apps/admin-web/src/editor/extensions.ts` 等）+ 保存边界决策（T031 的 toKdocInput 简化，定案并同步单测）。
8. openapi 版本 bump（0.25.0 → 0.26.0）+ fixture 惯例增量。
9. 全量门禁：`pnpm lint`、`pnpm --filter @docfabric/admin-web test`、`pnpm validate-contracts`、根 `pnpm test`（Node+Go）、`node scripts/admin-web-screenshots.mjs`（新增各 Issue 走查段）。

## 任务边界（严格）

- T032 先行（零契约变更，与契约项无依赖）；T029/T030/T031 每项独立完整走链路并独立提交（实现一笔 + 关闭登记一笔）。
- 每项各自产出固定审计脚本 `docs/issues/evidence/P2-T03x-audit.mjs`（沿用 P2-E07-audit 模式：契约 diff 方向反转——本批**必须**有契约变更且历史文件保护不变）。
- Execution Record 如实登记：实现期失败台账、执行时定案项（字号范围/indent 档位/合并完整性校验层/toKdocInput 简化）、未验证项。

## 必须保持的产品语义

1. KDoc 哲学不变：封闭枚举、additionalProperties:false、未知值 fail-closed——扩展即"显式更新合同与验证"（README 既定要求）。
2. version 仍为 1：V1 内 attrs/marks 扩展不触发迁移（`backend/internal/kdoc/migration.go` 不动）。
3. ADR-017/022 不动摇：图片 assetId/altText/版本语义不受显示 attrs 影响；发布快照整体携带 KDoc，attrs 自然进快照（publication-schema 冒烟核对即可）。
4. 编辑器保存边界唯一（`editorJSON` → `toKdocInput` → 适配器 fail-closed）不被绕过；snippet 链路共用该边界。

## 交付前自检清单

- [ ] 每项：`node docs/issues/evidence/P2-T03x-audit.mjs` exit 0。
- [ ] 契约链路全绿（validate-contracts / codegen check 新版本 / go test / admin-web test）。
- [ ] 旧文档向后兼容（无新 attrs 合法，正反 fixture 钉死）。
- [ ] 浏览器走查新增段全过、历史 PNG 白名单外逐字节不变。
- [ ] 未 push/merge/deploy；未启动后续任务；registry/STATUS 同步。
