import {
  validateKdocDocument,
  type Json,
  type KDocDocument,
  type KDocMark,
  type KDocNode,
} from "./index.ts";

export type BlockPermissionPreset = "editable" | "readonly";

export interface BlockPermissionBits {
  edit: boolean;
  delete: boolean;
  move: boolean;
  insertBefore: boolean;
  insertAfter: boolean;
  insertChild: boolean;
}

export const EDITABLE_PERMISSION: Readonly<BlockPermissionBits> = Object.freeze(
  {
    edit: true,
    delete: true,
    move: true,
    insertBefore: true,
    insertAfter: true,
    insertChild: true,
  },
);

export const READONLY_PERMISSION: Readonly<BlockPermissionBits> = Object.freeze(
  {
    edit: false,
    delete: false,
    move: false,
    insertBefore: false,
    insertAfter: false,
    insertChild: false,
  },
);

export type BlockPermissionOverride =
  BlockPermissionPreset | Partial<BlockPermissionBits>;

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

export interface KdocStructureViolation {
  code: string;
  message: string;
  path?: string;
  blockId?: string | null;
}

export interface KdocStructureInsertContext {
  doc: unknown;
  parentType: string;
  parentId: string | null;
  parentPos: number | null;
  index: number;
  candidateType: string;
  candidateNode?: unknown;
  source:
    "menu" | "slash" | "paste" | "drop" | "command" | "inputRule" | "transform";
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

export type PermissionViolationCode =
  | "edit_forbidden"
  | "delete_forbidden"
  | "move_forbidden"
  | "insert_child_forbidden"
  | "insert_before_forbidden"
  | "insert_after_forbidden";

export interface PermissionViolation {
  blockId: string | null;
  code: PermissionViolationCode | (string & {});
  path: string;
  message: string;
  detail?: Record<string, Json>;
}

export interface PermissionValidationResult {
  ok: boolean;
  violations: PermissionViolation[];
}

export interface PermissionResolutionOptions {
  sessionCreatedRootIds?: ReadonlySet<string> | readonly string[];
}

export interface PermissionValidationOptions {
  structureConstraint?: KdocStructureConstraint;
  sessionCreatedRootIds?: ReadonlySet<string> | readonly string[];
}

const PERMISSION_KEYS: readonly (keyof BlockPermissionBits)[] = [
  "edit",
  "delete",
  "move",
  "insertBefore",
  "insertAfter",
  "insertChild",
];

const INLINE_HOST_BLOCK_TYPES = new Set(["paragraph", "heading", "codeBlock"]);
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const HEX_COLOR_ATTRS = new Set(["color", "backgroundColor", "borderColor"]);
const OPACITY_ATTRS = new Set([
  "opacity",
  "backgroundOpacity",
  "borderOpacity",
]);

function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(j)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  return a.length - i - (b.length - j);
}

function comparePaths(a: string, b: string): number {
  const split = (pointer: string) =>
    pointer === "" ? [] : pointer.slice(1).split("/");
  const left = split(a);
  const right = split(b);
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const x = left[i];
    const y = right[i];
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    let order = 0;
    if (xNumeric && yNumeric) {
      const px = x.replace(/^0+/, "");
      const py = y.replace(/^0+/, "");
      order = px.length - py.length || compareCodePoints(px, py);
    }
    if (order === 0) order = compareCodePoints(x, y);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

function sortViolations(
  violations: PermissionViolation[],
): PermissionViolation[] {
  return violations.sort(
    (a, b) =>
      comparePaths(a.path, b.path) ||
      compareCodePoints(a.code, b.code) ||
      compareCodePoints(a.blockId ?? "", b.blockId ?? "") ||
      compareCodePoints(a.message, b.message),
  );
}

function toSessionSet(
  input?: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> {
  if (!input) return new Set();
  return input instanceof Set ? input : new Set(input);
}

function expandOverride(
  override: BlockPermissionOverride | null | undefined,
): Partial<BlockPermissionBits> {
  if (override === undefined || override === null) return {};
  if (override === "editable") return { ...EDITABLE_PERMISSION };
  if (override === "readonly") return { ...READONLY_PERMISSION };
  const out: Partial<BlockPermissionBits> = {};
  for (const key of PERMISSION_KEYS) {
    const value = override[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

function mergeOverrides(
  base: Partial<BlockPermissionBits>,
  overlay: Partial<BlockPermissionBits>,
): Partial<BlockPermissionBits> {
  const out: Partial<BlockPermissionBits> = { ...base };
  for (const key of PERMISSION_KEYS) {
    if (overlay[key] !== undefined) out[key] = overlay[key];
  }
  return out;
}

function resolveDocDefaults(config: BlockPermissionConfig): {
  docDefault: BlockPermissionBits;
  rootInsertChild: boolean;
} {
  const expanded = expandOverride(config.defaultPermission);
  const docDefault: BlockPermissionBits = {
    edit: expanded.edit ?? EDITABLE_PERMISSION.edit,
    delete: expanded.delete ?? EDITABLE_PERMISSION.delete,
    move: expanded.move ?? EDITABLE_PERMISSION.move,
    insertBefore: expanded.insertBefore ?? EDITABLE_PERMISSION.insertBefore,
    insertAfter: expanded.insertAfter ?? EDITABLE_PERMISSION.insertAfter,
    insertChild: expanded.insertChild ?? EDITABLE_PERMISSION.insertChild,
  };
  const rootInsertChild =
    config.documentRoot?.insertChild ?? docDefault.insertChild;
  return { docDefault, rootInsertChild };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 解析 KDoc 文档中每个带 `id` 块的有效权限。
 * - `edit`、`insertChild` 为子树继承位（向下继承，允许就近覆写）；
 * - `delete`、`move`、`insertBefore`、`insertAfter` 为节点自身结构位，
 *   绝不向下透传；容器内子块未覆写时由直接父容器的 `effective.insertChild` 派生。
 */
export function resolveBlockPermissions(
  doc: unknown,
  config: BlockPermissionConfig = {},
  options?: PermissionResolutionOptions,
): Record<string, BlockPermissionBits> {
  const result: Record<string, BlockPermissionBits> = {};
  if (!isPlainObject(doc) || !Array.isArray(doc.content)) {
    return result;
  }

  const { docDefault, rootInsertChild } = resolveDocDefaults(config);
  const sessionSet = toSessionSet(options?.sessionCreatedRootIds);
  const newBlockPolicy = config.newBlockPolicy ?? "inherit";

  const walk = (
    rawNode: unknown,
    parentEffective: BlockPermissionBits | null,
    parentId: string | null,
    depth: number,
    ancestorIds: readonly string[],
  ) => {
    if (!isPlainObject(rawNode)) return;
    const nodeType = typeof rawNode.type === "string" ? rawNode.type : "";
    const nodeId = typeof rawNode.id === "string" ? rawNode.id : null;
    if (!nodeId) return;

    const hasStatic = Boolean(
      config.blocks && Object.hasOwn(config.blocks, nodeId),
    );
    const staticOverride = hasStatic ? config.blocks?.[nodeId] : undefined;
    const dynamicOverride = config.resolve?.({
      blockId: nodeId,
      nodeType,
      depth,
      parentId,
      ancestorIds,
    });
    const hasAnyExplicit =
      (staticOverride !== undefined && staticOverride !== null) ||
      (dynamicOverride !== undefined && dynamicOverride !== null);
    const explicit = mergeOverrides(
      expandOverride(staticOverride),
      expandOverride(dynamicOverride),
    );

    const isSessionUnregisteredRoot =
      parentEffective === null && !hasAnyExplicit && sessionSet.has(nodeId);
    const sessionEditableAll =
      isSessionUnregisteredRoot && newBlockPolicy === "editable";
    const sessionEditableStruct =
      isSessionUnregisteredRoot &&
      (newBlockPolicy === "inherit" || newBlockPolicy === "editable");

    const parentEdit = parentEffective ? parentEffective.edit : docDefault.edit;
    const parentInsertChild = parentEffective
      ? parentEffective.insertChild
      : rootInsertChild;

    const edit = explicit.edit ?? (sessionEditableAll ? true : parentEdit);
    const insertChild =
      explicit.insertChild ?? (sessionEditableAll ? true : parentInsertChild);

    const fallbackStruct = parentEffective
      ? parentEffective.insertChild
      : sessionEditableStruct
        ? true
        : undefined;

    const effective: BlockPermissionBits = {
      edit,
      delete: explicit.delete ?? fallbackStruct ?? docDefault.delete,
      move: explicit.move ?? fallbackStruct ?? docDefault.move,
      insertBefore:
        explicit.insertBefore ?? fallbackStruct ?? docDefault.insertBefore,
      insertAfter:
        explicit.insertAfter ?? fallbackStruct ?? docDefault.insertAfter,
      insertChild,
    };

    Object.defineProperty(result, nodeId, {
      value: effective,
      enumerable: true,
      writable: true,
      configurable: true,
    });

    if (
      !INLINE_HOST_BLOCK_TYPES.has(nodeType) &&
      Array.isArray(rawNode.content)
    ) {
      const nextAncestors = [...ancestorIds, nodeId];
      for (const child of rawNode.content) {
        walk(child, effective, nodeId, depth + 1, nextAncestors);
      }
    }
  };

  for (const child of doc.content) {
    walk(child, null, null, 0, []);
  }
  return result;
}

function normalizeJsonValue(value: unknown, key?: string): Json | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    if (key && HEX_COLOR_ATTRS.has(key) && HEX_COLOR_PATTERN.test(value)) {
      return value.toUpperCase();
    }
    return value;
  }
  if (typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (Array.isArray(value)) {
    const arr: Json[] = [];
    for (const item of value) {
      const normalized = normalizeJsonValue(item);
      arr.push(normalized === undefined ? null : normalized);
    }
    return arr;
  }
  if (isPlainObject(value)) {
    const obj: Record<string, Json> = {};
    for (const k of Object.keys(value)) {
      const normalized = normalizeJsonValue(value[k], k);
      if (normalized !== undefined) obj[k] = normalized;
    }
    return obj;
  }
  return undefined;
}

function normalizeAttrs(
  nodeType: string,
  rawAttrs: Record<string, Json> | undefined,
): Record<string, Json> | undefined {
  if (!rawAttrs) return undefined;
  const out: Record<string, Json> = {};
  for (const key of Object.keys(rawAttrs)) {
    const value = rawAttrs[key];
    if (value === undefined || value === null) continue;
    if (OPACITY_ATTRS.has(key) && value === 100) continue;

    if (
      (nodeType === "paragraph" || nodeType === "heading") &&
      ((key === "align" && value === "left") ||
        (key === "indent" && value === 0))
    ) {
      continue;
    }
    if (nodeType === "heading" && key === "numbering" && value === false) {
      continue;
    }
    if (
      nodeType === "codeBlock" &&
      ((key === "wrap" && value === false) ||
        (key === "collapsed" && value === false) ||
        (key === "title" && value === "") ||
        (key === "language" && value === ""))
    ) {
      continue;
    }
    if (nodeType === "image" && key === "align" && value === "left") {
      continue;
    }
    if (
      (nodeType === "tableCell" || nodeType === "tableHeader") &&
      ((key === "colspan" && value === 1) || (key === "rowspan" && value === 1))
    ) {
      continue;
    }
    if (
      (nodeType === "mathBlock" ||
        nodeType === "mermaidBlock" ||
        nodeType === "drawingBlock") &&
      key === "align" &&
      value === "center"
    ) {
      continue;
    }
    if (
      nodeType === "documentInclude" &&
      key === "headingOffset" &&
      value === 0
    ) {
      continue;
    }

    const normalized = normalizeJsonValue(value, key);
    if (normalized !== undefined) {
      out[key] = normalized;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function canonicalStringify(value: Json): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalStringify).join(",") + "]";
  }
  const keys = Object.keys(value).sort(compareCodePoints);
  return (
    "{" +
    keys
      .map((key) => JSON.stringify(key) + ":" + canonicalStringify(value[key]))
      .join(",") +
    "}"
  );
}

function normalizeMarks(rawMarks: readonly KDocMark[] | undefined): Json[] {
  if (!rawMarks || rawMarks.length === 0) return [];
  const entries: { key: string; value: Json }[] = [];
  const seen = new Set<string>();

  for (const mark of rawMarks) {
    const type = mark.type;
    const rawAttrs =
      "attrs" in mark && mark.attrs && isPlainObject(mark.attrs)
        ? (mark.attrs as Record<string, Json>)
        : undefined;
    const attrs = normalizeAttrs(type, rawAttrs);
    if (type === "textStyle" && !attrs) {
      continue;
    }
    const normalizedMark: Record<string, Json> = attrs
      ? { type, attrs }
      : { type };
    const key = canonicalStringify(normalizedMark);
    if (!seen.has(key)) {
      seen.add(key);
      entries.push({ key, value: normalizedMark });
    }
  }

  entries.sort((a, b) => compareCodePoints(a.key, b.key));
  return entries.map((entry) => entry.value);
}

function normalizeInlineContent(
  rawContent: readonly KDocNode[] | undefined,
): Json[] {
  if (!rawContent || rawContent.length === 0) return [];
  const out: Json[] = [];
  let prevMarksKey: string | null = null;

  for (const item of rawContent) {
    if (item.type === "text") {
      const text = typeof item.text === "string" ? item.text : "";
      if (text === "") continue;
      const marks = normalizeMarks(item.marks);
      const marksKey = canonicalStringify(marks);
      const last = out.at(-1);
      if (
        last &&
        !Array.isArray(last) &&
        typeof last === "object" &&
        last.type === "text" &&
        prevMarksKey === marksKey
      ) {
        last.text = String(last.text) + text;
        continue;
      }
      const nextText: Record<string, Json> =
        marks.length > 0
          ? { type: "text", text, marks }
          : { type: "text", text };
      out.push(nextText);
      prevMarksKey = marksKey;
      continue;
    }

    const attrs = normalizeAttrs(item.type, item.attrs);
    const nextInline: Record<string, Json> = attrs
      ? { type: item.type, attrs }
      : { type: item.type };
    out.push(nextInline);
    prevMarksKey = null;
  }

  return out;
}

function canonicalSelfSignature(node: KDocNode): string {
  const payload: Record<string, Json> = { type: node.type };
  const attrs = normalizeAttrs(node.type, node.attrs);
  if (attrs) payload.attrs = attrs;
  if (INLINE_HOST_BLOCK_TYPES.has(node.type)) {
    payload.content = normalizeInlineContent(node.content);
  }
  return canonicalStringify(payload);
}

interface IndexedBlock {
  blockId: string;
  nodeType: string;
  path: string;
  parentId: string | null;
  indexInParent: number;
  directChildIds: string[];
  selfSignature: string;
}

interface IndexedDocument {
  blocks: Map<string, IndexedBlock>;
  rootChildIds: string[];
}

function indexDocument(doc: KDocDocument): IndexedDocument {
  const blocks = new Map<string, IndexedBlock>();
  const rootChildIds: string[] = [];

  const visit = (
    node: KDocNode,
    path: string,
    parentId: string | null,
    indexInParent: number,
  ) => {
    const blockId = typeof node.id === "string" ? node.id : null;
    if (!blockId) return;

    const directChildIds: string[] = [];
    if (
      !INLINE_HOST_BLOCK_TYPES.has(node.type) &&
      Array.isArray(node.content)
    ) {
      node.content.forEach((child, childIndex) => {
        if (typeof child.id === "string") {
          directChildIds.push(child.id);
        }
        visit(child, `${path}/content/${childIndex}`, blockId, childIndex);
      });
    }

    blocks.set(blockId, {
      blockId,
      nodeType: node.type,
      path,
      parentId,
      indexInParent,
      directChildIds,
      selfSignature: canonicalSelfSignature(node),
    });
  };

  doc.content.forEach((child, index) => {
    if (typeof child.id === "string") {
      rootChildIds.push(child.id);
    }
    visit(child, `/content/${index}`, null, index);
  });

  return { blocks, rootChildIds };
}

function checkSiblingContainer(
  parentId: string | null,
  parentAllowsInsertChild: boolean,
  baseChildIds: readonly string[],
  nextChildIds: readonly string[],
  basePerms: Record<string, BlockPermissionBits>,
  nextBlocks: Map<string, IndexedBlock>,
  reportedMoveIds: Set<string>,
  violations: PermissionViolation[],
) {
  const baseSet = new Set(baseChildIds);

  // 1. 同父下 move: false 兄弟相对顺序必须严格递增
  let prevNextIdx = -1;
  for (const id of baseChildIds) {
    if (basePerms[id]?.move !== false) continue;
    const nextEntry = nextBlocks.get(id);
    if (!nextEntry || nextEntry.parentId !== parentId) continue;
    if (nextEntry.indexInParent <= prevNextIdx) {
      if (!reportedMoveIds.has(id)) {
        reportedMoveIds.add(id);
        violations.push({
          blockId: id,
          code: "move_forbidden",
          path: nextEntry.path,
          message: `Block '${id}' cannot be reordered`,
        });
      }
    } else {
      prevNextIdx = nextEntry.indexInParent;
    }
  }

  // 2. 新增 / 移入直接子块：检查容器 insertChild 与相邻老锚点 insertBefore / insertAfter
  for (let i = 0; i < nextChildIds.length; i += 1) {
    const childId = nextChildIds[i];
    if (baseSet.has(childId)) continue;
    const nextEntry = nextBlocks.get(childId);
    if (!nextEntry) continue;

    if (!parentAllowsInsertChild) {
      violations.push({
        blockId: childId,
        code: "insert_child_forbidden",
        path: nextEntry.path,
        message:
          parentId === null
            ? "Inserting top-level blocks is forbidden"
            : `Inserting child blocks into '${parentId}' is forbidden`,
      });
    }

    let leftAnchorId: string | null = null;
    for (let l = i - 1; l >= 0; l -= 1) {
      if (baseSet.has(nextChildIds[l])) {
        leftAnchorId = nextChildIds[l];
        break;
      }
    }
    let rightAnchorId: string | null = null;
    for (let r = i + 1; r < nextChildIds.length; r += 1) {
      if (baseSet.has(nextChildIds[r])) {
        rightAnchorId = nextChildIds[r];
        break;
      }
    }

    if (
      leftAnchorId !== null &&
      basePerms[leftAnchorId]?.insertAfter === false
    ) {
      violations.push({
        blockId: childId,
        code: "insert_after_forbidden",
        path: nextEntry.path,
        message: `Inserting a block after '${leftAnchorId}' is forbidden`,
      });
    }
    if (
      rightAnchorId !== null &&
      basePerms[rightAnchorId]?.insertBefore === false
    ) {
      violations.push({
        blockId: childId,
        code: "insert_before_forbidden",
        path: nextEntry.path,
        message: `Inserting a block before '${rightAnchorId}' is forbidden`,
      });
    }
  }
}

/**
 * 确定性防篡改校验器：对比 baseDoc 与 nextDoc 的全树稳定 blockId 映射，
 * 核验全部 6 类权限不变量及可选通用结构约束。
 */
export function validateBlockPermissionChanges(
  baseDoc: unknown,
  nextDoc: unknown,
  policy: BlockPermissionConfig = {},
  options?: PermissionValidationOptions,
): PermissionValidationResult {
  const baseChecked = validateKdocDocument(baseDoc);
  const nextChecked = validateKdocDocument(nextDoc);
  if (!baseChecked.ok || !nextChecked.ok) {
    const violations: PermissionViolation[] = [];
    if (!baseChecked.ok) {
      for (const issue of baseChecked.issues) {
        violations.push({
          blockId: null,
          code: issue.code,
          path: issue.path,
          message: `baseDoc: ${issue.message}`,
        });
      }
    }
    if (!nextChecked.ok) {
      for (const issue of nextChecked.issues) {
        violations.push({
          blockId: null,
          code: issue.code,
          path: issue.path,
          message: `nextDoc: ${issue.message}`,
        });
      }
    }
    return { ok: false, violations: sortViolations(violations) };
  }

  const baseValid = baseChecked.value;
  const nextValid = nextChecked.value;
  const basePerms = resolveBlockPermissions(baseValid, policy, {
    sessionCreatedRootIds: options?.sessionCreatedRootIds,
  });
  const { rootInsertChild } = resolveDocDefaults(policy);

  const baseIndex = indexDocument(baseValid);
  const nextIndex = indexDocument(nextValid);
  const violations: PermissionViolation[] = [];
  const reportedMoveIds = new Set<string>();

  for (const baseBlock of baseIndex.blocks.values()) {
    const perm = basePerms[baseBlock.blockId];
    if (!perm) continue;
    const nextBlock = nextIndex.blocks.get(baseBlock.blockId);

    if (!nextBlock) {
      if (!perm.delete) {
        violations.push({
          blockId: baseBlock.blockId,
          code: "delete_forbidden",
          path: baseBlock.path,
          message: `Block '${baseBlock.blockId}' cannot be deleted`,
        });
      }
      continue;
    }

    if (!perm.edit && baseBlock.selfSignature !== nextBlock.selfSignature) {
      violations.push({
        blockId: baseBlock.blockId,
        code: "edit_forbidden",
        path: nextBlock.path,
        message: `Block '${baseBlock.blockId}' cannot be edited`,
      });
    }

    if (!perm.move && baseBlock.parentId !== nextBlock.parentId) {
      reportedMoveIds.add(baseBlock.blockId);
      violations.push({
        blockId: baseBlock.blockId,
        code: "move_forbidden",
        path: nextBlock.path,
        message: `Block '${baseBlock.blockId}' cannot be moved to another container`,
      });
    }
  }

  checkSiblingContainer(
    null,
    rootInsertChild,
    baseIndex.rootChildIds,
    nextIndex.rootChildIds,
    basePerms,
    nextIndex.blocks,
    reportedMoveIds,
    violations,
  );

  for (const baseBlock of baseIndex.blocks.values()) {
    const nextBlock = nextIndex.blocks.get(baseBlock.blockId);
    if (!nextBlock) continue;
    if (
      baseBlock.directChildIds.length === 0 &&
      nextBlock.directChildIds.length === 0
    ) {
      continue;
    }
    const perm = basePerms[baseBlock.blockId];
    checkSiblingContainer(
      baseBlock.blockId,
      perm ? perm.insertChild : true,
      baseBlock.directChildIds,
      nextBlock.directChildIds,
      basePerms,
      nextIndex.blocks,
      reportedMoveIds,
      violations,
    );
  }

  if (options?.structureConstraint?.validateStructure) {
    const structural = options.structureConstraint.validateStructure(nextValid);
    for (const item of structural) {
      violations.push({
        blockId: item.blockId ?? null,
        code: item.code,
        path: item.path ?? "",
        message: item.message,
      });
    }
  }

  sortViolations(violations);
  return { ok: violations.length === 0, violations };
}
