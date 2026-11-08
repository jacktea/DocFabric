# P6-T003 OpenAPI 导入测试样例

用于在管理端 **API 定义 → 打开定义 → 设置与导入 → 导入修订** 界面上传验证。全部为单文档、UTF-8、OpenAPI 3.0.x/3.1.x；服务端按「首个非空白字符是 `{`/`[` 则按 JSON，否则按 YAML」自动检测格式。

上传路径（相对仓库根 `/Users/xiaogang/github/jacktea/DocFabric`）：

```
docs/issues/evidence/P6-T003-import-samples/<文件名>
```

每个样例文件开头都写了「预期结果」注释；JSON 不支持注释，`valid-3.1.json` 用根级扩展字段 `x-expected-result` 表达同样的信息。

## 速查表

| 文件 | 格式 | 预期 HTTP | validation.state | canImport / blocking | 预期统计 & 诊断要点 |
|---|---|---|---|---|---|
| `valid-3.0.yaml` | YAML 3.0.3 | 201 | `valid` | `true` / 0 | 6 操作 / 2 tag / 4 schema；0 诊断 |
| `valid-3.1.json` | JSON 3.1.0 | 201 | `valid` | `true` / 0 | 0 诊断；归一化后 `Pet.tag` 为 nullable；pathItem `$ref` 解析为 `getPet` |
| `blocked-syntax.yaml` | YAML | 422 | `invalid` | `false` / 1 | 1 条阻塞诊断：`invalid YAML: line 16 ...`，line=16、column=1 |
| `blocked-missing-info.yaml` | YAML 3.0.3 | 422 | `invalid` | `false` / 2 | 2 条阻塞诊断（`/info`、`/paths`）+ 1 条 suggestion，位于根映射第 4 行 |
| `semantic-warnings.yaml` | YAML 3.0.3 | 201 | `invalid` | `true` / 0 | error=14、warning=0、suggestion=1；导入为不可变 Revision，不可发布 |
| `edge-large.yaml` | YAML 3.0.3 | 201 | `warning` | `true` / 0 | 80 操作 / 0 tag / 4 schema；warning=240、suggestion=80；诊断列表截断为 200 条，计数完整 |

## 逐文件说明

### 1. `valid-3.0.yaml` — 合法 3.0.3

- 3 个路径（`/lessons`、`/lessons/{lessonId}`、`/lessons/{lessonId}/enrollment`）、6 个操作。
- 路径级 `parameters`、query/header 参数、`requestBody`、`200`/`400` 响应、两个 tag（`lessons` / `enrollments`）、`components.schemas` 的 `$ref` 复用、一个 `apiKey` 安全方案（根 `security` 引用）。
- 所有操作都带 `operationId`/`tags`/`summary`/`description`，且每个 tag 有 description、根 `servers` 存在，所以 **errors=warnings=suggestions=0**，界面应显示“有效”。

### 2. `valid-3.1.json` — 合法 3.1.0（JSON）

- `webhooks.petTagged`、可空字段 `Pet.tag`/`Pet.age`/`Owner.email`（`type: ["string","null"]` 等）、pathItem 级 `$ref`（`/pets/{petId}` → `#/components/pathItems/PetItem`）。
- 预解析：`state=valid`、`canImport=true`、0 诊断。预解析的 `stats.operations=2`（现有统计不展开 pathItem `$ref`）。
- P6-T004 归一化（不需要持久化）：`operations=3`（pathItem `$ref` 被解析出 `getPet`），`Pet.tag` 归一化为 `type=string`、`nullable=true`。
- 若界面的“规模（接口）”与阅读页操作数不一致时，按上述口径解释：前者是预解析统计，后者是归一化契约。

### 3. `blocked-syntax.yaml` — YAML 语法错误（阻塞）

- 第 8 行 `version: "1.0.0` 缺少闭合引号；解析器在后续 `"200":` 处报 `mapping values are not allowed in this context`。
- 预期 422 `API_DEFINITION_IMPORT_BLOCKED`，不写 Revision；诊断 `blocking=true`、`line=16`、`column=1`。YAML 解析错误只暴露行号，column 按现有实现回落为 1。

### 4. `blocked-missing-info.yaml` — 缺少 info / paths（阻塞）

- 缺 `info` 对象，且 3.0.3 缺 `paths` 对象；两条阻塞诊断分别落在 `/info` 与 `/paths`，另有一条 `servers` suggestion。
- 缺失字段本身没有位置，行列指向最近的父级节点：根映射第 4 行、第 1 列。预期 422，不写 Revision。

### 5. `semantic-warnings.yaml` — 结构合法但语义有问题（非阻塞）

预期 201、`state=invalid`、`canImport=true`、`blocking=0`：Revision 会被写入并标记 `invalid`，不参与发布。共 error=14、warning=0、suggestion=1（`servers` 缺失）。14 条 error 覆盖：

1. `info.title` 为空；
2. `/things/{thingId}` 的 GET/POST 各缺 `in:path` 参数（2 条）；
3. 参数 `in: body` 非法（2 条）；
4. 同一操作重复参数 `filter`（1 条）；
5. 响应键 `999` 非法；
6. 重复 `operationId: listThings`；
7. `tags` 不是字符串数组；
8. `responses` 为空对象；
9. 路径键 `things` 不以 `/` 开头；
10. `security` 引用未定义的 `MissingScheme`；
11. path 参数 `ownerId` 未设 `required: true`；
12. `/broken` 缺 `responses`。

**口径说明（重要）**：按 P6-T002 / ADR-036，远程或相对引用（如 `./other.yaml#/...`）是**阻塞**错误，会得到 422，因此本文件不放外部引用。文件仍包含循环 schema `A → B → A` 与未知安全方案类型 `type: magic`，但预解析**不会**为它们产生诊断（既不阻塞也无 error）：它们只影响 P6-T004 归一化，验证输出为 `A/B Cycle=true` 与安全方案 `unknown`。

### 6. `edge-large.yaml` — 较大文档（性能 / 诊断上限）

- 40 个路径、80 个操作、4 个嵌套 schema（`Node → NodeChild → NodeLeaf`、`NodeSibling`），约 654 行。
- 每个操作都缺 `operationId`/`tags`/`summary`/`description`，共 40×2×4 = 320 条诊断：warning=240、suggestion=80、error=0，`state=warning`、`canImport=true`。
- 服务端返回列表最多 200 条（`MaxDiagnostics`），但 `warningCount`/`suggestionCount` 统计全部 320 条；界面应能体现“列表截断、计数完整”。
- 生成思路：按 `for index := 1..40` 拼出 `/resources/rXX` 的 GET/POST 与嵌套 `components.schemas`，再写入文件；文件本身已落盘，无需重新生成。

## 自证方式与结果

未新增仓库测试、未修改生产代码。用临时 Go 测试直接调用现有 `openapiimport.Assess`（预解析）与 `Contract`（P6-T004 归一化），读取本目录文件后完成验证，随后删除临时测试文件。

执行环境与命令：

```bash
# cwd: /Users/xiaogang/github/jacktea/DocFabric/backend
# go1.26.10 darwin/arm64
go test ./internal/openapiimport -run TestVerifyImportSamples -count=1 -v
```

结果：`PASS`，`ok github.com/jacktea/DocFabric/backend/internal/openapiimport 0.329s`，退出码 0。关键输出：

```
valid-3.0.yaml: state=valid errors=0 warnings=0 suggestions=0 blocking=0 canImport=true stats=6/2/4
valid-3.1.json: state=valid errors=0 warnings=0 suggestions=0 blocking=0 canImport=true stats=2/2/2
valid-3.1.json: normalized Pet.tag type=string nullable=true operations=3 schemas=2
blocked-syntax.yaml: state=invalid errors=1 blocking=1 canImport=false diagnostics=1
  diag: blocking=true line=16 column=1 path=# message=invalid YAML: line 16: mapping values are not allowed in this context
blocked-missing-info.yaml: state=invalid errors=2 suggestions=1 blocking=2 canImport=false diagnostics=3
  /info blocking line=4 column=1; /paths blocking line=4 column=1; /servers suggestion
semantic-warnings.yaml: state=invalid errors=14 warnings=0 suggestions=1 blocking=0 canImport=true diagnostics=15 stats=6/2/2
semantic-warnings: normalization marked A cycle=true B cycle=true
edge-large.yaml: state=warning errors=0 warnings=240 suggestions=80 blocking=0 canImport=true diagnostics=200 stats=80/0/4
```

## 与请求预期的偏差（如实记录）

1. `semantic-warnings.yaml` 不能同时“包含外部引用”和“导入成功”：外部/相对 `$ref` 是阻塞错误。已按冻结规则移除外链，保留其余可复现的语义错误；外链阻塞行为可用任意 `blocked-*` 样例之外的文档单独粘贴验证。
2. 循环 schema 与未知 securityScheme 类型在预解析中不产生诊断，只影响归一化字段，因此不计入 `errorCount`。
3. JSON 文件不支持注释，`valid-3.1.json` 使用根级 `x-expected-result` 扩展字段说明预期。
4. YAML 语法错误的 `column` 回落为 1（现有解析器只提供行号）。
5. `valid-3.1.json` 的预解析 `stats.operations=2` 与归一化契约的 `operations=3` 不同，原因是预解析统计不展开 pathItem `$ref`。
