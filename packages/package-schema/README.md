# `@docfabric/package-schema` (`.dfpkg` V1 Formal Contract)

正式定义 DocFabric 原生无损导入导出包（`.dfpkg`，`application/vnd.docfabric.package+zip`）的 JSON 载荷契约（参见 [ADR-078](../../docs/adr/ADR-078-native-lossless-package-format.md) 与 [功能规格](../../docs/design/native-lossless-package-spec.md)）。

## Schema 文件

| 文件                    | `$id`                                                            | 校验目标                                                   |
| ----------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- |
| `manifest.schema.json`  | `https://docfabric.dev/schemas/package/v1/manifest.schema.json`  | 包根 `manifest.json`                                       |
| `space.schema.json`     | `https://docfabric.dev/schemas/package/v1/space.schema.json`     | `space.json`（仅 `kind="space"`）                          |
| `document.schema.json`  | `https://docfabric.dev/schemas/package/v1/document.schema.json`  | `documents/<docId>/document.json`                          |
| `variant.schema.json`   | `https://docfabric.dev/schemas/package/v1/variant.schema.json`   | `documents/<docId>/variants/<locale>.json`（引用 KDoc V1） |
| `resources.schema.json` | `https://docfabric.dev/schemas/package/v1/resources.schema.json` | `#/$defs/{assets,drawings,snippets}` 资源清单              |

## 版本与兼容性策略

- **主版本强拒绝**：`formatVersion > 1` 或 `kdocSchemaVersion > 1` 直接在结构层拒绝。
- **同大版本前向兼容**：包外层 JSON 对象默认不设 `additionalProperties: false`，允许同大版本（V1.x）新增可选属性被旧版本忽略；文档正文与 Snippet 正文通过 `packages/kdoc-schema/schema.json` 严格封闭校验 KDoc V1。
- **JS/Go 关键字对齐**：仅使用 `backend/internal/kdoc` 与 Ajv Draft 2020-12 共同支持的关键字与 RE2/ES 兼容正则表达式。

## TS / Go 双端校验入口

- TypeScript：`node scripts/package-contract.mjs`（纳入根 `pnpm validate-contracts`）
- Go：`backend/internal/transfer/pkgschema` 与 `go run ./backend/cmd/pkgvalidate`
- 一致性测试：`node --test scripts/package-contract.test.mjs`
