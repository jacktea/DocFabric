# KDoc Block 级运行时权限控制、通用分段容器（`section`）与双轨多文档聚合 — 功能规格

- 状态：**Accepted / Implemented（2026-12-25 批次 `P2-E37`：`P2-T178`～`P2-T183` 全部 `Done / self_review_passed` 自审，未推送未合并 `main`）**
- 关联文档：[ADR-083](../adr/ADR-083-kdoc-block-permissions-sections-and-document-composition.md) · [实施计划](../plans/kdoc-block-permissions-and-composition-plan.md) · [Phase 2 目录](../issues/phase-2/README.md#p2-e37) · [首项交接](../issues/handoffs/P2-T178-next-session.md) · [KDoc Editor 规范](kdoc-editor/spec.md) · [嵌套容器块规格](nested-container-blocks-spec.md) · [可嵌入编辑器与独立 Diff 规格](embeddable-editor-and-standalone-diff-spec.md) · [可复用 KDoc/Transfer SDK 规格](reusable-kdoc-transfer-and-editor-sdk-spec.md)
- 适用范围：`packages/kdoc-schema`、`packages/kdoc-tiptap`、`packages/kdoc-editor`（`core` / `react` / `vanilla` / `web-component` 与 `block` / `classic` 双外壳）、`packages/kdoc-renderer`、`packages/kdoc-markdown`、`packages/kdoc-diff`、`pkg/kdoc`（Go 独立子模块）。

---

## 1. 背景、设计原则与非目标

### 1.1 驱动场景

外部类 IBM DOORS 需求管理工具拟嵌入 `@docfabric/kdoc-editor` 承担需求文档的编辑与浏览能力，其典型业务层次如下：

- **部件 ⊃ 模块 ⊃ 需求** 三层业务包含关系，部件与模块均支持独立浏览；
- 需求在文档内部表现为**平铺条目**（业务上的父子层级在表现层映射为首标题 `h1` / `h2` / `h3` 的视觉层级，文档物理结构不存在容器嵌套）；
- 每条需求（以及更细粒度的块）需要按当前用户动态控制读、写、删、移及插入权限；
- 一个模块可被多个部件复用，且引用需同时支持**动态最新（Live）**与**固定基线版本（Pinned Revision）**两种模式；
- 在部件视图中，用户期望既可连贯只读浏览，也可按权限**原地编辑**各模块中的需求。

### 1.2 五大核心原则

1. **彻底领域无关**：KDoc 套件本身不引入“部件 / 模块 / 需求”或“至多一个标题”等业务概念与专用字段；所有能力均抽象为通用文档/块原语，业务约束全权交由使用者通过通用配置与回调钩子注入。
2. **权限纯运行时外置**：Block 级权限属于“当前用户 × `blockId`”的运行时宿主态视图，由宿主动态传入并支持热更新，**不写入 KDoc V1 JSON**，不污染版本历史与 Diff。
3. **既有契约零冲突**：与 [ADR-055](../adr/ADR-055-author-centric-document-links-and-excerpts.md)（`documentRef` 语义层强制 `blockId` 非空、专职块摘录）和 `snippetRef`（强制正整数 `revision`、专职定版审批片段）完全正交，零破坏性修改既有契约。
4. **单源事务总闸 + 后端防篡改闭环**：前端以 ProseMirror `filterTransaction` 为唯一底层事务总闸，配合 UI / NodeView 前置降级；同时提供零 DOM 的 **TS 纯函数校验器**与 **Go `pkg/kdoc` 同构校验器**，杜绝仅靠前端拦截的信任边界漏洞。
5. **面向未来协同预留**：当前服务单用户编辑与运行时权限热更新（如签出 / 签入 / 抢锁变化），通过显式 Transaction 来源分级（`blockPermissionBypass` meta）为未来多人实时协同（Yjs / ProseMirror Collab）预留无侵入通道。

### 1.3 明确非目标

- 不在编辑器内部实现“无读权限（不可见 / 脱敏占位）”渲染（由宿主在加载文档前裁剪或替换）；
- 不在本次交付 Yjs / CRDT 实时多人协同协议与服务端同步引擎（仅预留事务放行契约）；
- 不在 DocFabric 自身 `backend/` 新增 DOORS 业务表、数据库迁移或管理端 OpenAPI（全阶段零迁移、零 OpenAPI 变更）；
- 不在编辑器内实现嵌套多 ProseMirror 实例的可编辑子文档编辑器（部件级原地编辑统一走 Track 2 单实例复合组装架构）。

---

## 2. KDoc V1 Schema 扩展规范（`section` 与 `documentInclude`）

两类新增节点均保持 KDoc V1 `additionalProperties: false` 全封闭约束。

### 2.1 顶层平铺分段容器 `section`

#### Schema 定义（JSON Schema 2020-12）

```json
"section": {
  "type": "object",
  "properties": {
    "type": {
      "const": "section"
    },
    "id": {
      "$ref": "#/$defs/id"
    },
    "content": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/block"
      },
      "minItems": 1
    }
  },
  "required": ["type", "id", "content"],
  "additionalProperties": false
}
```

#### 结构与语义规则

1. **顶层专属约束**：根 `document.content.items` 扩展为：
   ```json
   "oneOf": [
     { "$ref": "#/$defs/section" },
     { "$ref": "#/$defs/block" }
   ]
   ```
   **`section` 严禁列入 `$defs/block`**。由此在 Schema 层零成本保证：
   - 文档顶层允许 `section` 与普通 `block` 混排；
   - 禁止 `section` 嵌套 `section`；
   - 禁止 `section` 落入 `tableCell` / `tableHeader` / `callout` / `blockquote` / `details` / `tabs` / `columns` / `listItem` / `taskItem` 等任意容器内部。
2. **零业务假设**：`section` 无任何 `attrs`，无任何“至多 1 个标题”或首块类型限制；使用者可在其中放置任意合法 `block`。
3. **嵌套预算豁免**：`section` **不加入** `STRUCTURAL_CONTAINERS`（`packages/kdoc-tiptap/src/nesting.mjs`、`packages/kdoc-editor/src/core/nestingPolicy.ts`、`pkg/kdoc/nesting.go`），保持 `MAX_STRUCTURAL_NESTING_DEPTH = 3` 全部留给内部 `table` / `callout` / `details` / `tabs` / `steps` / `blockquote` / `columns`。
4. **保底容器与防误拆微交互**：
   - 将 `section` 加入 `NON_EMPTY_CONTAINER_PARENTS` 与 `EXPANDED_INNER_CONTAINERS`（`nestingPolicy.ts`）：删空 `section` 内部全部子块时，在同一事务内原位补回空段落并置入光标，绝不误删 `section` 自身；
   - 在 `section` 内按 `Enter`（含末尾连续回车）始终留在当前 `section` 内，**绝不自动跳出或拆裂 `section`**；
   - 新建相邻 `section` 仅通过显式 `+` / 块菜单 / 命令 API / 专用快捷键 / 宿主按钮触发。
5. **跨 `section` 目录、编号与折叠**：
   - `packages/kdoc-editor/src/core/toc.ts`（`extractDocumentToc`）与 `headingNumbering.ts`（`computeHeadingNumbersFromPmDoc`）天然通过 `doc.descendants` 扫描全树，自动跨平铺 `section` 连续计算多级标题编号与目录（`headingNumbering` 交互弹窗须改为按块权限判定）；
   - 扩展 `packages/kdoc-editor/src/core/blockFold.ts`（`foldableRangeAt`）：当平铺 `section` 的首块为 `heading`（层级 `L`）时，折叠范围不仅包含当前 `section` 内该标题之后的后续子块，还联动包含紧随其后且首块非 `heading` 或首块 `heading.level > L` 的后续平铺 `section`，直至遇到下一个首块 `heading.level <= L` 的 `section`（或顶层同级/更高级 `heading`）。折叠纯以 Decoration 实现，不修改文档、不写入历史栈。

### 2.2 跨文档只读展开节点 `documentInclude`

`documentInclude` 列入 `$defs/block`，可在顶层或任意合法容器内引用展开其他文档（或指定块 / `section`）。

#### Schema 定义（JSON Schema 2020-12）

```json
"documentInclude": {
  "type": "object",
  "properties": {
    "type": {
      "const": "documentInclude"
    },
    "id": {
      "$ref": "#/$defs/id"
    },
    "attrs": {
      "type": "object",
      "properties": {
        "documentId": {
          "$ref": "#/$defs/id"
        },
        "blockId": {
          "$ref": "#/$defs/id"
        },
        "revision": {
          "type": "integer",
          "minimum": 1,
          "maximum": 9007199254740991,
          "description": "Optional pinned revision number; omitted means live latest content."
        },
        "headingOffset": {
          "type": "integer",
          "minimum": 0,
          "maximum": 5,
          "description": "Optional heading level offset when expanding included headings; omitted means 0."
        }
      },
      "required": ["documentId"],
      "additionalProperties": false
    }
  },
  "required": ["type", "id", "attrs"],
  "additionalProperties": false
}
```

#### 字段语义与契约正交性

- **`documentId`**（必填）：目标文档不透明 ID。
- **`blockId`**（可选）：省略时展开整篇目标文档；传入时仅展开目标文档中的指定块或 `section`。
- **`revision`**（可选）：省略时引用实时最新版本（Live）；正整数时锁定固定基线版本（Pinned Revision）。
- **`headingOffset`**（可选，0..5）：展开渲染及汇入主文档目录/编号时，目标标题层级按 `clamp(level + headingOffset, 1, 6)` 视觉偏移，不改变源文档。
- **正交于既有节点**：不改动 `documentRef`（ADR-055 语义层要求 `blockId` 必填）与 `snippetRef`（Schema 要求正整数 `revision`），既有全部正反例 fixture 零改动。

### 2.3 全契约同步链路

新增 `section` 与 `documentInclude` 需同步更新以下契约与生成链路：

- 权威源：`packages/kdoc-schema/schema.json`、`packages/kdoc-schema/README.md`、`packages/kdoc-schema/fixtures/cases.json` 与新增正反例 JSON；
- Adapter 与 Validator：`scripts/kdoc-tiptap-codegen.mjs`（生成 `packages/kdoc-tiptap/src/generated/{nodes.ts,validator.js}`）、`scripts/kdoc-validator.mjs`；
- API 与 Go 同步：`scripts/api-codegen.mjs`（刷新 `tools/codegen/manifest.json` 与 `pkg/kdoc/schema.gen.go` 等生成物）、`pkg/kdoc/{kdoc.go,nesting.go,extract.go,patch.go}`。

---

## 3. 纯通用结构约束机制（业务完全解耦）

为使使用者自行定义容器组织规则而不向 KDoc 植入业务语义，扩展 `EditorBlockRestriction`（`packages/kdoc-editor/src/core/extensions.ts` / `nestingPolicy.ts`）。

### 3.1 声明式通用拓扑白名单

在 `EditorBlockRestriction` 新增纯通用字段：

```ts
export interface EditorBlockRestriction {
  containers?: readonly string[];
  leaves?: readonly string[];
  allowHorizontalRule?: boolean;
  allowMention?: boolean;
  allowTables?: boolean;
  /** 领域无关的父节点 -> 允许直接子节点类型白名单（如 { doc: ["section"] }）。 */
  allowedChildTypesByParent?: Readonly<Record<string, readonly string[]>>;
}
```

### 3.2 宿主可插拔通用约束钩子

```ts
export interface KdocStructureViolation {
  code: string;
  message: string;
  path?: string;
  blockId?: string | null;
}

export interface KdocStructureInsertContext {
  doc: unknown; // ProseMirrorNode（运行期）或 KDocDocument（纯校验期）
  parentType: string;
  parentId: string | null;
  parentPos: number | null;
  index: number;
  candidateType: string;
  candidateNode?: unknown;
  source: "menu" | "slash" | "paste" | "drop" | "command" | "inputRule" | "transform";
}

export interface KdocStructureConvertContext {
  doc: unknown;
  pos: number;
  node: unknown;
  targetType: string;
}

export interface KdocStructureConstraint {
  canInsertAt?(
    ctx: KdocStructureInsertContext,
  ): boolean | { allowed: false; reason?: string; code?: string };
  canConvertBlock?(
    ctx: KdocStructureConvertContext,
  ): boolean | { allowed: false; reason?: string; code?: string };
  validateStructure?(
    doc: unknown,
    ctx?: { changedBlockIds?: ReadonlySet<string> },
  ): KdocStructureViolation[];
}
```

### 3.3 四处统一对齐

所有约束规则必须在以下 4 个入口保持同源一致，避免“菜单隐藏了但粘贴能塞进去”：

1. **UI 入口裁剪**：`canInsertBlockKindAt` / `canConvertBlockAt`（驱动 `+` 块菜单、Slash 菜单、Classic 工具栏与转换网格）；
2. **粘贴与拖放净化**：`sanitizeSliceForPos` / `clipboardPaste.ts` / `dragReorder.ts`；
3. **底层事务总闸**：`blockPermissionPlugin` 的 `filterTransaction` 兜底调用 `validateStructure`（失败则整体原子拒绝）；
4. **保存前与后端校验**：TS 防篡改校验器与宿主后端保存校验直接复用同一套 `validateStructure`。

### 3.4 非规范性示例：DOORS 宿主注入“顶层仅 `section` + 每 `section` 至多 1 个首标题”

> 以下仅为宿主侧使用示例，KDoc 自身不包含任何类似规则：

```ts
const doorsRestriction: EditorBlockRestriction = {
  allowedChildTypesByParent: { doc: ["section"] },
};

const doorsStructureConstraint: KdocStructureConstraint = {
  canInsertAt({ doc, parentType, parentId, index, candidateType }) {
    if (parentType !== "section" || candidateType !== "heading") return true;
    const section = findNodeById(doc, parentId);
    const hasHeading = section?.content?.some((n) => n.type === "heading");
    if (index !== 0 || hasHeading) {
      return {
        allowed: false,
        code: "section_heading_position",
        reason: "每个条目最多允许在首位包含一个标题",
      };
    }
    return true;
  },
  validateStructure(doc) {
    // 遍历顶层 section，校验 heading 数量 <= 1 且仅出现在 index === 0
    return checkSectionSingleLeadingHeading(doc);
  },
};
```

未注入此约束的普通使用者，其 `section` 内可自由放置任意数量、任意位置的标题与其他块。

---

## 4. 双轨多文档聚合架构（支撑“部件 ⊃ 模块 ⊃ 需求”）

针对“部件包含模块、模块包含需求、部件与模块均可独立浏览，且一模块可被多部件复用（Live / Pinned）”的诉求，采用两条互补解耦的轨道：

| 维度 | Track 1：`documentInclude`（跨文档只读展开） | Track 2：`composeKdocDocuments` / `decomposeKdocDocument` |
| --- | --- | --- |
| 适用场景 | 静态/跨文档嵌入引用、只读汇总浏览、多处复用 Live 或 Pinned 文档 | 部件视图下连贯浏览 + **按权限原地编辑各模块需求** |
| 编辑器实例数 | 单实例（展开区 `contenteditable="false"` 只读） | 单实例（多模块拼为平铺 `section` 连续文档） |
| 数据落盘 | 部件 KDoc 中持久化 `documentInclude` 节点 | 部件仅存模块清单/关系，保存时按溯源映射拆解回各源模块 |
| 基线语义 | 支持省略 `revision`（Live）或指定正整数（Pinned） | 固定基线模块或只读模块在合成权限中自动锁定 `readonly` |
| 跨源拖拽/合并 | 天然隔离 | 由 `structureConstraint` 与边界权限阻断跨模块拖拽与合并 |

### 4.1 Track 1：`documentInclude` 宿主服务、防环与目录/编号联动

#### 宿主解析服务（扩展 `packages/kdoc-editor/src/core/services.ts`）

在 `KdocPreviewHost` 中新增可选字段 `documentIncludes`：

```ts
export interface KdocDocumentIncludeResolution {
  title: string;
  content: KDocNode[];
  /** 实际解析到的修订号（Pinned 时等于请求 revision，Live 时为当前最新修订号）。 */
  resolvedRevision?: number;
  isLive: boolean;
  /** 无权、缺失、命中环路或超出深度上限时返回中性提示。 */
  unavailableReason?: "missing" | "forbidden" | "cycle" | "max_depth" | "error";
}

export interface KdocDocumentIncludeHost {
  resolveInclude(req: {
    documentId: string;
    blockId?: string;
    revision?: number;
    locale: string;
    signal?: AbortSignal;
  }): Promise<KdocDocumentIncludeResolution | null>;
  onOpenIncludedDocument?(req: {
    documentId: string;
    blockId?: string;
    revision?: number;
  }): void;
}
```

#### 防环、深度上限与中性降级

- 递归展开维护两条防线：
  1. 祖先栈环检测：同时记录完整节点键 `${documentId}@${revision ?? "live"}#${blockId ?? "*"}` 与文档引用链，一旦出现回指立即终止该分支；
  2. 最大递归深度：`MAX_INCLUDE_DEPTH = 16`。
- 命中引用环、超深、目标缺失或无权限时，统一渲染 `.kdoc-missing` 中性占位卡片，绝不泄露未授权目标文档标题或内容。

#### 目录（TOC）与标题自动编号联动

- `kdoc-editor`（`toc.ts` / `headingNumbering.ts`）与 `kdoc-renderer`（`render.ts`）新增可选参数 `includeEmbeddedHeadings?: boolean`（默认 `true`）；
- 开启时按 `headingOffset`（`clamp(level + offset, 1, 6)`）将已解析展开文档中的标题汇入主文档 TOC 与连续多级自动编号；异步解析完成后通过不入历史栈（`addToHistory: false`）的 Decoration 刷新序号与目录。

#### 编辑器内只读语义

- `DocumentIncludeNodeView` 根节点为 `contenteditable="false"`，展示轻量源头部（标题、Live / 基线标签、“打开源文档”回调按钮）与只读展开正文；
- 若 `documentInclude` 节点自身处于只读父级或 `delete: false` / `move: false`，同步隐藏/禁用删除、替换与拖拽入口。

### 4.2 Track 2：零 DOM 多文档复合组装 / 拆解纯函数工具

#### 交付位置

- 独立零 DOM、零 React 子路径：**`@docfabric/kdoc-tiptap/compose`**（供浏览器、Node.js、Edge 与后端工具链直接复用）；
- `@docfabric/kdoc-editor/core` 进行 re-export，保持编辑器接入一站式体验。

#### 核心接口

```ts
export interface ComposeSourceInput {
  /** 本次组装内的唯一源标识（同一模块被多次复用时须不同）。 */
  sourceId: string;
  documentId: string;
  /** 传入时表示固定基线版本，该源下全部块自动强制 readonly。 */
  revision?: number;
  readOnly?: boolean;
  document: KDocDocument;
  blockPermissions?: BlockPermissionConfig;
  /** 可选模块头部平铺 section（通常为 h1/h2 标题段），标记为合成头不写回源正文。 */
  headerSection?: KDocNode;
  headingOffset?: number;
  /** 默认 false：阻断跨 sourceId 拖拽移动与边界合并。 */
  allowCrossBoundaryMove?: boolean;
}

export interface ComposeSourceMappingEntry {
  sourceId: string;
  documentId: string;
  originalBlockId: string;
  revision?: number;
  headingOffset: number;
  isSyntheticHeader?: boolean;
  readOnly: boolean;
}

export interface ComposeSourceMap {
  version: 1;
  sources: ReadonlyArray<{
    sourceId: string;
    documentId: string;
    revision?: number;
    readOnly: boolean;
    headingOffset: number;
    allowCrossBoundaryMove: boolean;
    headerBlockId?: string;
    rootBlockIds: string[];
  }>;
  /** compositeBlockId -> 原始归属映射 */
  byCompositeId: Readonly<Record<string, ComposeSourceMappingEntry>>;
  /** `${sourceId}::${originalBlockId}` -> compositeBlockId */
  bySourceKey: Readonly<Record<string, string>>;
}

export function composeKdocDocuments(
  sources: readonly ComposeSourceInput[],
  options?: {
    boundaryInsertPolicy?: "previous" | "next" | "reject";
  },
): {
  document: KDocDocument;
  sourceMap: ComposeSourceMap;
  permissionPolicy: BlockPermissionConfig;
  structureConstraint: KdocStructureConstraint;
};

export interface DecomposeSourceResult {
  sourceId: string;
  documentId: string;
  revision?: number;
  document: KDocDocument;
  changed: boolean;
  insertedBlockIds: string[];
  violations: PermissionViolation[];
}

export function decomposeKdocDocument(
  editedCompositeDoc: KDocDocument,
  sourceMap: ComposeSourceMap,
  options?: {
    attachTo?: "previous" | "next" | "reject";
    validateWithPolicy?: Readonly<Record<string, BlockPermissionConfig>>;
    baseDocuments?: Readonly<Record<string, KDocDocument>>;
  },
): {
  ok: boolean;
  sources: DecomposeSourceResult[];
  unassignedBlockIds: string[];
  violations: PermissionViolation[];
};
```

#### 核心算法保证

1. **顶层平铺保持**：所有模块头部 `section` 与各源文档内容均以顶层平铺 `section`（或顶层 `block`）展开，绝不产生 `section` 嵌套 `section`；
2. **跨源 `blockId` 防冲突与确定性映射**：全树首次出现的源块保留原 `blockId`；若不同源或同一模块重复引用产生冲突，生成确定性命名空间 ID（例如 `${sourceId}__${origId}`，超长时截断并拼接短哈希确保满足 `KDOC_ID` 正则 `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`），并记录双向 `sourceMap`；
3. **自动合成边界权限**：`revision !== undefined` 或 `readOnly: true` 的源，其所有块（及可选合成头）自动合成 `readonly`；`allowCrossBoundaryMove === false`（默认）时，由 `structureConstraint` 与权限策略共同阻断跨 `sourceId` 拖拽搬移、跨源块合并与非授权边界插入；
4. **无损回写拆解**：`decomposeKdocDocument` 自动剔除合成头部、还原原始 `blockId` 与 `headingOffset`；对编辑期新增的块，若位于某源区间内部则自动归属该源，若落在两源交界处则按 `attachTo` 策略（默认优先归属允许 `insertAfter` 的前源或允许 `insertBefore` 的后源，均不明确时报错拒收）；支持串联 `validateBlockPermissionChanges` 对每个源文档输出独立防篡改校验报告。

---

## 5. Block 级权限模型、继承透传与动态生命周期

### 5.1 权威 TypeScript 类型定义

权限纯模型与防篡改校验器导出自零 DOM 子路径 **`@docfabric/kdoc-tiptap/permissions`**：

```ts
export type BlockPermissionPreset = "editable" | "readonly";

export interface BlockPermissionBits {
  edit: boolean;
  delete: boolean;
  move: boolean;
  insertBefore: boolean;
  insertAfter: boolean;
  insertChild: boolean;
}

export const EDITABLE_PERMISSION: Readonly<BlockPermissionBits> = {
  edit: true,
  delete: true,
  move: true,
  insertBefore: true,
  insertAfter: true,
  insertChild: true,
};

export const READONLY_PERMISSION: Readonly<BlockPermissionBits> = {
  edit: false,
  delete: false,
  move: false,
  insertBefore: false,
  insertAfter: false,
  insertChild: false,
};

export type BlockPermissionOverride =
  | BlockPermissionPreset
  | Partial<BlockPermissionBits>;

export interface BlockPermissionContext {
  blockId: string;
  nodeType: string;
  depth: number;
  parentId: string | null;
  ancestorIds: readonly string[];
}

export type BlockPermissionResolver = (
  ctx: BlockPermissionContext,
) => BlockPermissionOverride | null | undefined;

export interface BlockPermissionConfig {
  /** 文档级默认策略（缺省 "editable"，可设 "readonly" 启用白名单模式）。 */
  defaultPermission?: BlockPermissionOverride;
  /** 文档根容器是否允许插入新顶层块（缺省跟随 defaultPermission.insertChild）。 */
  documentRoot?: {
    insertChild?: boolean;
  };
  /** 静态 blockId -> 权限覆盖表。 */
  blocks?: Readonly<Record<string, BlockPermissionOverride>>;
  /** 动态权限解析回调；返回非空值时优先于 blocks 同字段。 */
  resolve?: BlockPermissionResolver;
  /** 本地新建且未在宿主策略中登记的新块策略（默认 "inherit"）。 */
  newBlockPolicy?: "inherit" | "editable" | "default";
}
```

### 5.2 形式化继承与透传算法（区分“自身结构位”与“子树继承位”）

6 个能力位分为两类，严格避免“锁死容器删除却误锁容器内段落编辑/删除”的语义陷阱：

- **子树继承位**：`edit`、`insertChild`（默认自顶向下继承，子节点显式覆写时就近生效，同时支持“父只读子可写”与“父可写子只读”）。
- **节点自身结构位**：`delete`、`move`、`insertBefore`、`insertAfter`（**绝不向下透传**）。

#### 解析规则（`resolveEffectivePermission`）

```text
function expandOverride(override):
  if override === "editable": return { ...EDITABLE_PERMISSION }
  if override === "readonly": return { ...READONLY_PERMISSION }
  return override ?? {}

// 1. 文档根兜底
docDefault = { ...EDITABLE_PERMISSION, ...expandOverride(config.defaultPermission) }
rootInsertChild = config.documentRoot?.insertChild ?? docDefault.insertChild

// 2. 计算某节点 self（按祖先从外到内递推）
function resolveNode(node, parentEffective):
  explicit = merge(expandOverride(config.blocks?.[node.id]),
                   expandOverride(config.resolve?.(ctx)))

  // 子树继承位：继承父级（顶层继承 docDefault）
  parentEdit = parentEffective ? parentEffective.edit : docDefault.edit
  parentInsertChild = parentEffective ? parentEffective.insertChild : rootInsertChild
  edit = explicit.edit ?? parentEdit
  insertChild = explicit.insertChild ?? parentInsertChild

  // 节点自身结构位：不复制父级的 delete/move/insertBefore/insertAfter！
  // - 顶层节点默认取 docDefault（若为会话新建顶层块且无显式覆写，则取 editable）
  // - 容器内子块默认由直接父容器的 effective.insertChild 派生
  fallbackStruct = parentEffective
    ? parentEffective.insertChild
    : (isSessionCreatedUnregistered(node.id) ? true : undefined)

  delete       = explicit.delete       ?? (fallbackStruct ?? docDefault.delete)
  move         = explicit.move         ?? (fallbackStruct ?? docDefault.move)
  insertBefore = explicit.insertBefore ?? (fallbackStruct ?? docDefault.insertBefore)
  insertAfter  = explicit.insertAfter  ?? (fallbackStruct ?? docDefault.insertAfter)

  return { edit, delete, move, insertBefore, insertAfter, insertChild }
```

#### 典型场景核验表

| 场景 | 节点配置 | 子块未配置时的有效权限 | 业务效果 |
| --- | --- | --- | --- |
| 需求可改正文，但条目本身不可删/不可移 | `section#req1 = { edit: true, delete: false, move: false, insertBefore: false, insertAfter: true, insertChild: true }` | `p1` 得到全 `true`（派生自 `req1.insertChild = true`） | 可在 `req1` 内自由增删改段落/表格，不可删/移 `req1` 本身 |
| 父只读 + 子可写（局部解锁） | `section#req2 = "readonly"`，`table#t1 = { edit: true }` | `t1` 内单元格 `edit: true`、`insertChild: false`；`t1` 自身 `delete/move/insertBefore/insertAfter: false`（因父 `insertChild: false`） | 可编辑表格单元格内容，不可改 `req2` 其他段落，不可删/移 `t1` |
| 父可写 + 子只读（局部锁定） | `section#req3 = "editable"`，`callout#c1 = "readonly"` | `c1` 内段落 `edit: false, delete: false, ...` | 可改 `req3` 其他段落，`c1` 内部及自身均锁定 |
| `default-readonly` 白名单模式 | `defaultPermission: "readonly"`, `blocks: { "req9": "editable" }` | 除 `req9` 外全锁 | 仅 `req9` 及其子块可写 |

### 5.3 动态新建块与权限热更新

1. **会话新建顶层块追踪**：`blockPermissionPlugin` 维护 `sessionCreatedRootIds: Set<string>`，仅记录本地会话在顶层新建且宿主尚未在 `blocks` / `resolve` 中显式给出配置的块 ID（如 `newBlockPolicy === "inherit"` 且在允许插块的顶层槽位新建段落/条目）。一旦宿主在后续更新中对该 `blockId` 返回显式策略，立即从会话临时豁免中移除并以宿主策略为准，绝不形成永久特权。
2. **容器内新建块**：自动按祖先继承，无需临时豁免。
3. **新建事件回调**：每次事务产生新 `blockId` 时，触发 `onBlockCreated(events: Array<{ blockId, nodeType, parentId, index, origin }>)`，便于宿主及时向服务端注册或初始化权限表。
4. **权限热更新收口**：宿主变更 `blockPermissions` prop 或调用 `setBlockPermissions()` 时，编辑器派发带专用 meta 的状态刷新事务（`addToHistory: false`），同步更新 `DecorationSet`；若当前焦点或已打开的任何编辑浮层（取色器、Slash 菜单、表格/分栏气泡工具栏、AI 写作面板、公式/Mermaid/裁剪弹窗）所属块从可写切换为只读，**立即关闭所有写浮层并保留光标只读浏览**。

---

## 6. ProseMirror 事务总闸（`blockPermissionPlugin`）、跨边界语义与并发预留

### 6.1 唯一底层总闸与三层事务来源分级

在 `packages/kdoc-editor/src/core/extensions.ts` 的 `editorStatePlugins` 中接入 `blockPermissionPlugin`（模块 `packages/kdoc-editor/src/core/blockPermission.ts`），实现 `filterTransaction(tr, state)`：

- **非文档修改事务**（`!tr.docChanged`）：直接放行（选区移动、折叠、批注高亮、块高亮、滚动、权限热刷新零阻断）。
- **三层事务来源分级**：
  1. **显式放行层**：命中 `tr.getMeta(BLOCK_PERMISSION_BYPASS_META)`（取值 `"host" | "remote" | "system"`）直接放行。`setValue` / `replaceDocument` / `appendKdocDocument` 及未来 Yjs / Collab 远端同步事务走此通道；细粒度 ref 命令（如 `insertImage` / `replaceAsset`）默认**不**设 bypass，但提供可选参数 `{ bypassPermission?: boolean }`。
  2. **严格受控层**：用户键盘输入/删除/格式化/粘贴/拖拽/InputRules、Undo/Redo、7 类可写 NodeView 控件、标题/列表编号弹窗、AI 写作（`aiAuthoring`）全部强制进入逐 Step 权限校验。
  3. **自愈收敛层**：`trailingLinePlugin`、`documentLinks` 等内部自愈插件在生成修复事务前必须查询 `canInsertChildAt(state, parentPos)` / `canEditBlockAt(state, pos)`，无权时不生成写事务（例如末尾只读且不允许末尾插入时不自动补空段）。

### 6.2 逐 Step 受影响节点探测与校验规则

按 `tr.steps` 顺序追踪文档变化（沿 `Step.getMap()` 计算每次变更前的节点树位置，覆盖 `ReplaceStep`、`ReplaceAroundStep`、`AddMarkStep`、`RemoveMarkStep`、`AttrStep`、`DocAttrStep`）：

1. **块内文本 / Mark / Attr 修改**：选区或 `AttrStep` 落入的直接宿主块必须满足 `edit === true`。
2. **块级删除**：凡在 `step.from..step.to` 中被完整或部分移除的块，必须满足 `delete === true`。
3. **跨块合并（Backspace / Delete / 选区替换跨越 `openStart`/`openEnd`）**：保留块必须 `edit === true`，且被吞并块必须 `delete === true`；任一不满足则整笔事务拒绝。
4. **块拆分（Enter / `splitListItem`）**：目标块必须 `edit === true`，且父容器允许插入或目标块 `insertAfter === true`；**严禁通过拆分将 `section` 一分为二**（由 `section` 键盘行为与结构约束双重保障）。
5. **块级插入（新增 / 粘贴 / 复制副本）**：定位插入槽位 `(parentPos, index)`，检查 `parent.insertChild === true` 且对应相邻锚点 `insertBefore` / `insertAfter` 满足要求，并执行通用 `structureConstraint.canInsertAt` / `validateStructure`。
6. **块级移动（拖拽 `dragReorder` / 上下移 `moveBlockTransaction`）**：由于移动在底层表现为 `delete` + `insert` 双步，移动事务必须附带元信息 `{ kind: "move", sourceBlockId, sourceParentId, targetParentId, targetIndex }`，由总闸按**移动语义**单独校验：`source.move === true` 且目标槽位允许插入——**明确区分 `move: true, delete: false` 允许移动但禁止删除、`move: false` 禁止移动**。
7. **父只读 + 子可写精确隔离**：校验只针对被 Step 实际修改内容/属性或增删直接子节点的节点本身；子块内容增减导致的祖先节点字节范围变化**不视为修改祖先节点**。

### 6.3 原子拒绝（Fail-Closed）、拒绝回调与高频边界快捷键

- **Fail-Closed**：任一 Step 违规 → `filterTransaction` 返回 `false`，整体原子拒绝，绝不部分执行。
- **拒绝回调**：触发 `onPermissionDenied(event: BlockPermissionDeniedEvent)`（含 `{ action, blockId, blockType, reason, requiredPermission, source }`），内部附带轻量节流避免连续长按按键刷屏。
- **高频边界优化**：
  - `Mod-a`（全选）：若文档包含只读块，首次 `Mod-a` 优先选中当前可写块 / 当前可写 `section` 内部全部内容，再次 `Mod-a` 才扩展至整篇供全文复制；
  - 边界 `Backspace` / `Delete`：在可写块首按 `Backspace` 且上方相邻为只读块（或 `section` 边界）时拦截消费事件，阻断误合并；在可写块尾按 `Delete` 且下方为只读块时同理；
  - `handlePaste` / `handleDrop`：前置检查目标槽位权限，无权时立即阻断并触发 `onPermissionDenied`。

### 6.4 Undo / Redo 策略

- `history` 插件产生的 `undo` / `redo` 事务不携带 bypass meta，同样经过 `blockPermissionPlugin` 校验；
- 某块在编辑中途被宿主热切为只读后，**不自动清空整篇历史栈**；若用户按 `Ctrl/Cmd+Z` 触及已锁块，该次 Undo 原子拒绝并触发 `onPermissionDenied`；
- 三端对外 API 新增显式 **`clearHistory()`** 方法，供宿主在签入 / 交锁等业务时机按需重置撤销栈。

---

## 7. 前端交互、NodeView、双外壳、三端适配与定制插槽

### 7.1 只读块允许的非写入交互

只读块在编辑态文档中仍支持：

- 进入光标、方向键连续上下浏览、鼠标拖选与复制；
- 点击超链接、块链接跳转；
- 折叠 / 展开（`blockFold` 标题及跨 `section` 折叠、`details` 折叠）、切换 `tabs`；
- 打开图片 / 画板 Lightbox、查看 `snippetRef` / `documentRef` / `documentInclude` 展开预览；
- 浏览与新建批注（`annotations`）。

> 同时修复现状中整篇 `disabled` 下 `NestedBlockHandles` 整体卸载导致无法点击折叠三角的问题：在块级只读模式下，只读标题 / 只读 `section` 仍保留纯视图折叠按钮入口。

### 7.2 只读视觉与 Decoration

- `blockPermissionPlugin` 为 `edit: false` 的块挂载 `Decoration.node`：
  - `data-kdoc-readonly="true"`
  - `data-kdoc-perm-edit="false"`（按需附带 `data-kdoc-perm-delete` / `data-kdoc-perm-move`）
  - `.kdoc-block-readonly` class
- 默认提供轻量锁态样式（微弱左边框指示与只读底色变量 `--kdoc-editor-readonly-bg`、`--kdoc-editor-readonly-border` + 只读锁徽标），兼容浅色 / 暗色 / Shadow DOM；宿主可通过 CSS 变量或自定义插槽完全覆盖。

### 7.3 NodeView 与 插件逐块权限改造清单

新增统一查询助手 `canEditBlockAt(state, pos)` 与 `resolveBlockPermissionAt(state, pos)`，取代各处原先单一的 `view.editable` / `editor.isEditable` 判定：

- **7 类可写 NodeView**：`TaskItemNodeView`（checkbox）、`CodeBlockNodeView`（语言 / 标题 / 换行 / 高度拖拽）、`ImageNodeView`（缩放 / altText / 裁剪）、`DrawingBlockNodeView`（缩放 / 标题 / 打开画板）、`MathBlockNodeView` & `InlineMathNodeView`（公式编辑 / 互转）、`MermaidBlockNodeView`（源码弹窗）、`ColumnsNodeView`（分隔线拖宽）；
- **引用类 NodeView**：`SnippetRefNodeView`、`DocumentRefNodeView`、新增 `DocumentIncludeNodeView`；
- **命令与辅助插件**：`tableCommands.ts`、`tableColumnResize.ts`、`columnsCommands.ts`、`headingNumbering.ts`、`listNumbering.ts`、`blockRail.ts`、`BlockHandleMenu.tsx`、`SlashMenu`、`SelectionBubble`、`AiAuthoringPanel`。

### 7.4 双外壳与三端 API 扩展

- **`variant="block"`**：左侧块轨按当前块权限动态控制——若全锁（无 `edit`/`delete`/`move`/`insertBefore`/`insertAfter`），隐藏写手柄，仅保留折叠三角 / 复制链接 / 只读锁标；若部分授权，菜单项精确禁用或隐藏无权操作。
- **`variant="classic"`**：`ClassicToolbar` 订阅选区与权限状态变化，光标落入只读块时保持工具栏可见并实时置灰相关写按钮；划词且启用批注时仍弹出批注气泡。
- **双层宿主定制插槽（`section` / 通用块装饰）**：
  - **Core DOM 挂载回调**（React / Vanilla / Web Component 三端通用）：
    ```ts
    export interface BlockChromeContext {
      blockId: string;
      nodeType: string;
      permission: BlockPermissionBits;
      effectiveReadOnly: boolean;
      dom: HTMLElement;
    }
    export interface BlockChromeAdapter {
      renderHeader?(ctx: BlockChromeContext): HTMLElement | null | void;
      updateHeader?(el: HTMLElement, ctx: BlockChromeContext): void;
      destroyHeader?(el: HTMLElement, ctx: BlockChromeContext): void;
      renderFooter?(ctx: BlockChromeContext): HTMLElement | null | void;
      updateFooter?(el: HTMLElement, ctx: BlockChromeContext): void;
      destroyFooter?(el: HTMLElement, ctx: BlockChromeContext): void;
      getBlockAttributes?(ctx: BlockChromeContext): Record<string, string> | undefined;
    }
    ```
    插槽容器标记 `contenteditable="false"` 并通过 `stopEvent` 阻断冒泡，确保宿主在需求头部放置“签出 / 签入 / 查看追踪”等按钮点击不干扰光标；权限热更新时自动调用 `updateHeader` / `updateFooter`。
  - **React 便捷封装**：`<KdocEditor>` 额外支持 `renderBlockHeader?: (ctx: BlockChromeContext) => ReactNode` 与 `renderBlockFooter?: (ctx: BlockChromeContext) => ReactNode`，底层通过 `createPortal` 挂载至 NodeView 槽位容器（兼容 Light DOM 与 Shadow DOM）。
- **三端 API 增量汇总**：
  - **React**：`KdocEditorProps` 新增 `blockPermissions`、`structureConstraint`、`blockChrome`、`renderBlockHeader`、`renderBlockFooter`、`includeEmbeddedHeadings`、`onPermissionDenied`、`onBlockCreated`；`KdocEditorHandle` 新增 `clearHistory()`、`setBlockPermissions(config)`（受控/命令式双支持）。
  - **Vanilla**：`KdocEditorVanillaOptions` 透传上述 Core 选项；`KdocEditorInstance` 新增 `setBlockPermissions(config)`、`clearHistory()`。
  - **Web Component（`<kdoc-editor>`）**：映射对应 JS 属性 getter/setter 与 `clearHistory()` / `setBlockPermissions()` 方法，派发 `bubbles: true, composed: true` 自定义事件 `kdoc-permission-denied` 与 `kdoc-blocks-created`。

### 7.5 配套包适配（Renderer / Markdown / Diff）

- **`packages/kdoc-renderer`**：
  - `render.ts` 新增 `section` → `<section class="kdoc-section" data-block-id="...">...</section>` 与 `documentInclude` 渲染（复用 `resolveInclude` 上下文与防环深度 16，可选汇入主文档标题编号）；
  - `KdocRenderOptions` 新增轻量装饰钩子：
    ```ts
    decorateBlock?: (
      node: KDocNode,
      ctx: { depth: number; path: string },
    ) => {
      className?: string;
      attrs?: Record<string, string>;
      headerHtml?: string;
      footerHtml?: string;
    } | null | void;
    ```
- **`packages/kdoc-markdown`**：`section` 导出 Markdown 时默认透明展开子块；`documentInclude` 若提供已解析内容则透明展开，否则降级为标准引用占位文本。
- **`packages/kdoc-diff`**：`section` 纳入 `buildKdocDocumentDiff` 与 `diffKdocBlocks` 作为可对齐结构块；`documentInclude` 纳入叶子对比与语义摘要。

---

## 8. 前后端确定性防篡改校验器（TS + Go `pkg/kdoc` 同构）

### 8.1 为何不直接复用 `buildKdocDocumentDiff`

`packages/kdoc-diff` 的 `buildKdocDocumentDiff` 为阅读体验设计，默认启用 Stage 1.5 / Stage 2 的 ID 剥离精确匹配与 bigram Dice 相似度配对，会把“删除原只读块 + 新建相似 ID 块”配对成修改或未变更；且 Go 服务端无法直接调用 TS 包。因此防篡改校验必须使用独立的**确定性全树 `blockId` 映射对比器**。

### 8.2 双端交付接口

- **TS 零 DOM 纯函数**（`@docfabric/kdoc-tiptap/permissions`）：
  `validateBlockPermissionChanges(baseDoc, nextDoc, policy, options?) => PermissionValidationResult`
- **Go 独立子模块**（`pkg/kdoc/permissions.go`）：
  `ValidateBlockPermissionChanges(baseDoc, nextDoc map[string]any, policy BlockPermissionPolicy, opts ...PermissionCheckOption) []PermissionViolation`

### 8.3 确定性校验算法（由共享 JSON fixture 矩阵双向锁定）

1. **合法性前置与全树索引**：确认 `baseDoc` 与 `nextDoc` 为合法 KDoc 且无重复 `blockId`，构建 `Map<blockId, IndexedBlock>`（记录 `node`、`parentId`、`indexInParent`、`directChildIds`、`ancestorIds`、`canonicalSelfSignature`）。
2. **规范化自身签名（`canonicalSelfSignature`）**：
   - 仅编码节点自身的 `type`、规范化后的 `attrs`（容忍等价默认值归一，如 `paragraph.align === "left"`、`heading.indent === 0`、`opacity === 100`、`colspan/rowspan === 1`、hex 颜色大写归一）以及直属 inline 文本/标准化后的 marks（合并相邻同 mark 文本段）；
   - **不包含子块内容**，子块独立递归比对，保证“父只读、子可写”时修改子块不误报父节点违规。
3. **6 类权限不变量核验**：
   - **`edit: false`**：若 `base` 块仍存在于 `next`，其 `canonicalSelfSignature` 必须相等；否则报 `edit_forbidden`；
   - **`delete: false`**：若 `base` 块在 `next` 中消失，报 `delete_forbidden`；
   - **`move: false`**：若 `base` 块仍存在于 `next`，其 `parentId` 必须不变；且同一父容器内所有同时存在于 `base` 与 `next` 的 `move: false` 兄弟块序列在 `next` 中的**相对顺序必须保持严格递增**（相邻可写块的增删或跨位移动只要未改变受保护块之间的先后顺序，不算违规）；否则报 `move_forbidden`；
   - **`insertChild: false`**：若某容器在 `next` 中新增了原本不在其 `directChildIds` 中的块（新建或从他处移入），报 `insert_child_forbidden`；
   - **`insertBefore: false` / `insertAfter: false`**：对紧邻某块前/后新插入的直接兄弟块，按 `base` 原相邻锚点判定，落入受禁侧时分别报 `insert_before_forbidden` / `insert_after_forbidden`；
   - **可选结构约束回调**：叠加执行 `validateStructure(nextDoc)`，合并输出按 JSON Pointer 确定性排序的结构化诊断 `{ blockId, code, path, message, detail? }`。

---

## 9. 验收边界矩阵

| # | 验收场景 | 核心断言 |
| --- | --- | --- |
| 1 | 普通只读块全写入口拦截 | 打字、粘贴、格式化、拖拽、InputRules 全部被拒，触发 `onPermissionDenied` |
| 2 | 跨“可写 + 只读”选区操作 | 删除、替换、输入整体原子拒绝（Fail-Closed），可写部分不被误改 |
| 3 | 跨边界 `Backspace` / `Delete` | 可写块首 `Backspace`（上方只读）与块尾 `Delete`（下方只读）不触发合并 |
| 4 | `Mod-a` 分层全选 | 含只读块文档首次 `Mod-a` 选中当前可写块/`section`，二次 `Mod-a` 全选整篇供复制 |
| 5 | `section` 自身结构锁 + 正文可写 | `{ edit: true, delete: false, move: false, insertChild: true }` 下内部可增删改，外部不可删/移 `section`；删空子块保留空段落且 `section.id` 不变 |
| 6 | `section` 回车防拆裂 | 块内与末尾连续回车均留在当前 `section`，不拆出新 `section` |
| 7 | 父只读 + 子可写 | `section` 只读、内部 `table` 覆写 `edit: true`：可改单元格，不可改其他段落、不可删/移表格 |
| 8 | 父可写 + 子只读 | `section` 可写、内部 `callout` 设为 `readonly`：外部段落可改，`callout` 不可改不可删 |
| 9 | `default-readonly` 白名单新建 | 允许槽位新建顶层块可立即连续输入并触发 `onBlockCreated`；宿主下发显式锁后立即生效 |
| 10 | 权限热收紧与 Undo / Redo | 可写→只读自动关闭浮层/弹窗/AI 面板；`Ctrl+Z` 触及已锁块原子拒绝且不清空整栈；`clearHistory()` 可显式清空 |
| 11 | 远端协同预留通道 | `blockPermissionBypass: "remote"` 事务可无阻更新只读块 |
| 12 | 7 类可写 NodeView 与命令 | `taskItem`、`codeBlock`、`image`、`drawing`、`math`/`inlineMath`、`mermaid`、`columns` 及表列宽/编号弹窗只读态均禁用且底层事务不可绕过 |
| 13 | 只读非写交互保留 | 光标浏览、拖选复制、链接跳转、折叠（含跨 `section`）、切 Tab、Lightbox、浏览与新建批注均可用 |
| 14 | 双外壳 × 三端 × 定制插槽 | `block`/`classic` 工具栏与块手柄联动；React/Vanilla/WC 三端与 `section` 头部插槽随权限热更新且按钮点击不干扰光标 |
| 15 | `documentInclude` 展开与防环 | Live/Pinned 渲染、16 层深度上限、循环引用中性卡片、TOC 与连续标题编号按 `headingOffset` 联动 |
| 16 | Track 2 复合组装 / 拆解 | 跨源 ID 防冲突映射、Pinned 源自动锁定、跨模块拖拽阻断、保存拆分与回写闭环 |
| 17 | TS / Go 防篡改校验一致性 | 共享跨语言 fixture 矩阵 100% 逐条一致（覆盖规范化等价、相对顺序与 6 类违规码） |
| 18 | 通用结构约束解耦 | 宿主样例配置“顶层仅 `section` + 至多 1 个首标题”在菜单/粘贴/事务/校验四处对齐；无约束的普通 `section` 允许多标题 |

---

## 10. 关键技术风险与防线

| 风险 | 影响 | 缓解措施 |
| --- | --- | --- |
| ProseMirror Step 组合复杂导致 `filterTransaction` 漏判或误判 | 越权篡改或合法编辑被误拦 | 按 `Step.getMap()` 逐 Step 跟踪；移动事务显式附带 `move` meta；针对合并/拆分/表格结构编辑建立高覆盖回归单测 |
| 权限热更新与内部 `appendTransaction`（`trailingLine` / `documentLinks` / `id` 补发）相互冲突 | 死循环或意外报错弹窗 | 自愈插件前置查询权限无权则静默跳过；`id` 补发仅跟随已放行事务执行 |
| NodeView 逐块订阅权限引起大文档重渲染卡顿 | 输入掉帧 | 插件状态维护单调递增 `permissionVersion`，仅当对应块有效权限位发生变化时触发目标 NodeView 刷新与 Decoration 重建 |
| 跨 `section` 折叠与只读选区/光标跳转交互异常 | 焦点落入隐藏区域或跳不出 | 复用 `blockFold.ts` 既有的 `unfoldForSelection` 机制，确保深链跳转与光标移动落入折叠区时自动展开 |
| TS 与 Go 规范化等价签名出现细微口径漂移 | 前端放行但后端校验拒绝 | 抽取共享 JSON 跨语言测试矩阵（正反例与边界归一），CI 同时驱动 `packages/kdoc-tiptap` 与 `go test ./pkg/kdoc/...` 逐条比对 |
