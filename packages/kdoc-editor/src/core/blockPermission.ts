// KDoc Block 级运行时权限控制插件（P2-T180 / ADR-083 / Spec §5～§7）。
// - 唯一底层事务总闸 `filterTransaction`（Fail-Closed）；
// - 三层来源分级：`BLOCK_PERMISSION_BYPASS_META`（"host" | "remote" | "system"）显式放行，
//   用户交互/NodeView/Undo/AI 严格受控，自愈插件按边界权限收敛；
// - 逐 Step（ReplaceStep / ReplaceAroundStep / AddMarkStep / RemoveMarkStep / AttrStep / DocAttrStep）
//   精确追踪受影响节点，隔离父只读子可写字节范围变动；
// - 显式 `BLOCK_PERMISSION_MOVE_META` 区分 `move: true && delete: false` 与 `move: false`；
// - 维护单调递增 `permissionVersion`、`sessionCreatedRootIds` 与只读 `DecorationSet`；
// - 高频边界快捷键：`Mod-a` 分层全选、边界 `Backspace`/`Delete` 防误合并。

import type { Editor, JSONContent } from "@tiptap/core";
import { history } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import {
  AllSelection,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import {
  AddMarkStep,
  AttrStep,
  DocAttrStep,
  RemoveMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
  type Step,
} from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  EDITABLE_PERMISSION,
  READONLY_PERMISSION,
  resolveBlockPermissions,
  type BlockPermissionBits,
  type BlockPermissionConfig,
  type KdocStructureConstraint,
} from "@docfabric/kdoc-tiptap/permissions";
import { safeNodeAt } from "./blockRail.ts";
import { NON_EMPTY_CONTAINER_PARENTS } from "./nestingPolicy.ts";

export type BlockPermissionBypassSource = "host" | "remote" | "system";

export const BLOCK_PERMISSION_BYPASS_META = "kdocBlockPermissionBypass";
export const BLOCK_PERMISSION_MOVE_META = "kdocBlockPermissionMove";
export const BLOCK_PERMISSION_SESSION_IDS_META =
  "kdocBlockPermissionSessionIds";

export interface BlockPermissionMoveMeta {
  kind: "move";
  sourceBlockId?: string | null;
  sourceBlockIds?: readonly string[];
  sourceParentId?: string | null;
  targetParentId?: string | null;
  targetIndex?: number;
}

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
  getBlockAttributes?(
    ctx: BlockChromeContext,
  ): Record<string, string> | undefined;
}

export interface BlockPermissionDeniedEvent {
  action:
    | "edit"
    | "delete"
    | "move"
    | "insert"
    | "insertBefore"
    | "insertAfter"
    | "insertChild"
    | "split"
    | "merge"
    | "paste"
    | "drop"
    | "structure";
  blockId: string | null;
  blockType: string | null;
  reason: string;
  requiredPermission:
    keyof BlockPermissionBits | "structure" | "not_split_section";
  source: string;
}

export interface BlockCreatedEvent {
  blockId: string;
  nodeType: string;
  parentId: string | null;
  index: number;
  origin: "user" | "paste" | "drop" | "system";
}

export interface SectionLifecycleEvent {
  type: "inserted" | "updated" | "deleted";
  sectionId: string;
  index: number;
  node: JSONContent;
  origin: "user" | "paste" | "drop" | "host" | "remote" | "system";
  previousNode?: JSONContent;
}

export interface BlockPermissionPluginOptions {
  config?: BlockPermissionConfig;
  structureConstraint?: KdocStructureConstraint;
  onPermissionDenied?: (event: BlockPermissionDeniedEvent) => void;
  onBlockCreated?: (events: BlockCreatedEvent[]) => void;
  onSectionInserted?: (event: SectionLifecycleEvent) => void;
  onSectionUpdated?: (event: SectionLifecycleEvent) => void;
  onSectionDeleted?: (event: SectionLifecycleEvent) => void;
  throttleMs?: number;
}

export interface BlockPermissionPluginState {
  config: BlockPermissionConfig;
  structureConstraint: KdocStructureConstraint | undefined;
  docDefault: BlockPermissionBits;
  rootInsertChild: boolean;
  permissions: Record<string, BlockPermissionBits>;
  sessionCreatedRootIds: Set<string>;
  permissionVersion: number;
  decorations: DecorationSet;
  hasReadonlyBlocks: boolean;
  lastCreatedEvents: BlockCreatedEvent[];
}

export const blockPermissionPluginKey =
  new PluginKey<BlockPermissionPluginState>("kdocBlockPermission");

const INLINE_HOST_BLOCK_TYPES = new Set(["paragraph", "heading", "codeBlock"]);
const PERMISSION_KEYS: readonly (keyof BlockPermissionBits)[] = [
  "edit",
  "delete",
  "move",
  "insertBefore",
  "insertAfter",
  "insertChild",
];

const SET_CONFIG_META = "kdocBlockPermissionSetConfig";
const MOD_A_EXPAND_META = "kdocBlockPermissionModA";
const DEFAULT_THROTTLE_MS = 120;
const MAX_DENIED_CACHE_SIZE = 256;

interface LightKdocNode {
  type: string;
  id?: string;
  content?: LightKdocNode[];
}

function docToLightTree(doc: ProseMirrorNode): LightKdocNode {
  const visit = (node: ProseMirrorNode): LightKdocNode => {
    const id =
      typeof node.attrs?.id === "string" && node.attrs.id.length > 0
        ? node.attrs.id
        : undefined;
    const out: LightKdocNode = { type: node.type.name };
    if (id) out.id = id;
    if (!INLINE_HOST_BLOCK_TYPES.has(node.type.name) && node.childCount > 0) {
      const children: LightKdocNode[] = [];
      for (let i = 0; i < node.childCount; i += 1) {
        const child = node.child(i);
        if (child.isBlock) {
          children.push(visit(child));
        }
      }
      if (children.length > 0) out.content = children;
    }
    return out;
  };
  const rootChildren: LightKdocNode[] = [];
  for (let i = 0; i < doc.childCount; i += 1) {
    rootChildren.push(visit(doc.child(i)));
  }
  return { type: "document", content: rootChildren };
}

function expandPresetOrPartial(
  override: BlockPermissionConfig["defaultPermission"],
): Partial<BlockPermissionBits> {
  if (!override) return {};
  if (override === "editable") return { ...EDITABLE_PERMISSION };
  if (override === "readonly") return { ...READONLY_PERMISSION };
  return override;
}

function resolveDocDefaults(config: BlockPermissionConfig): {
  docDefault: BlockPermissionBits;
  rootInsertChild: boolean;
} {
  const expanded = expandPresetOrPartial(config.defaultPermission);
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

function hasExplicitOverride(
  config: BlockPermissionConfig,
  nodeId: string,
  nodeType: string,
  depth: number,
  parentId: string | null,
  ancestorIds: readonly string[],
): boolean {
  if (config.blocks && Object.hasOwn(config.blocks, nodeId)) {
    const val = config.blocks[nodeId];
    if (val !== undefined && val !== null) return true;
  }
  if (config.resolve) {
    const val = config.resolve({
      blockId: nodeId,
      nodeType,
      depth,
      parentId,
      ancestorIds,
    });
    if (val !== undefined && val !== null) return true;
  }
  return false;
}

function pruneSessionCreatedRootIds(
  doc: ProseMirrorNode,
  config: BlockPermissionConfig,
  prevSessionIds: ReadonlySet<string>,
): Set<string> {
  if (prevSessionIds.size === 0) return new Set();
  const next = new Set(prevSessionIds);
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    const id = typeof child.attrs?.id === "string" ? child.attrs.id : "";
    if (!id || !next.has(id)) continue;
    if (hasExplicitOverride(config, id, child.type.name, 0, null, [])) {
      next.delete(id);
    }
  }
  return next;
}

function computePermissions(
  doc: ProseMirrorNode,
  config: BlockPermissionConfig,
  sessionCreatedRootIds: ReadonlySet<string>,
): {
  docDefault: BlockPermissionBits;
  rootInsertChild: boolean;
  permissions: Record<string, BlockPermissionBits>;
} {
  const { docDefault, rootInsertChild } = resolveDocDefaults(config);
  const permissions = resolveBlockPermissions(docToLightTree(doc), config, {
    sessionCreatedRootIds,
  });
  return { docDefault, rootInsertChild, permissions };
}

function bitsEqual(
  a: BlockPermissionBits | undefined,
  b: BlockPermissionBits | undefined,
): boolean {
  if (!a || !b) return a === b;
  return PERMISSION_KEYS.every((k) => a[k] === b[k]);
}

function hasEffectivePermissionDiff(
  prev: BlockPermissionPluginState,
  nextDocDefault: BlockPermissionBits,
  nextRootInsertChild: boolean,
  nextPermissions: Record<string, BlockPermissionBits>,
): boolean {
  if (prev.rootInsertChild !== nextRootInsertChild) return true;
  if (!bitsEqual(prev.docDefault, nextDocDefault)) return true;
  const prevKeys = Object.keys(prev.permissions);
  const nextKeys = Object.keys(nextPermissions);
  if (prevKeys.length !== nextKeys.length) return true;
  for (const key of nextKeys) {
    if (!bitsEqual(prev.permissions[key], nextPermissions[key])) return true;
  }
  return false;
}

function computeEffectiveBitsForNode(
  doc: ProseMirrorNode,
  pos: number,
  config: BlockPermissionConfig,
  permissions: Record<string, BlockPermissionBits>,
  docDefault: BlockPermissionBits,
  rootInsertChild: boolean,
  sessionCreatedRootIds: ReadonlySet<string>,
): BlockPermissionBits {
  const node = safeNodeAt(doc, pos);
  if (!node) return { ...READONLY_PERMISSION };
  const nodeId = typeof node.attrs?.id === "string" ? node.attrs.id : "";
  if (nodeId && Object.hasOwn(permissions, nodeId)) {
    return permissions[nodeId];
  }
  // 节点暂无 blockId（如新建尚未完成 id 补发）时沿祖先链即时推导
  let $pos;
  try {
    $pos = doc.resolve(pos);
  } catch {
    return { ...READONLY_PERMISSION };
  }
  let parentEffective: BlockPermissionBits | null = null;
  for (let d = $pos.depth; d >= 1; d -= 1) {
    const anc = $pos.node(d);
    const ancId = typeof anc.attrs?.id === "string" ? anc.attrs.id : "";
    if (ancId && Object.hasOwn(permissions, ancId)) {
      parentEffective = permissions[ancId];
      break;
    }
  }
  if (!parentEffective) {
    const isSessionRoot = Boolean(nodeId && sessionCreatedRootIds.has(nodeId));
    const newBlockPolicy = config.newBlockPolicy ?? "inherit";
    if (isSessionRoot && newBlockPolicy === "editable") {
      return { ...EDITABLE_PERMISSION };
    }
    const fallbackStruct =
      isSessionRoot && newBlockPolicy === "inherit" ? true : undefined;
    return {
      edit: docDefault.edit,
      delete: fallbackStruct ?? docDefault.delete,
      move: fallbackStruct ?? docDefault.move,
      insertBefore: fallbackStruct ?? docDefault.insertBefore,
      insertAfter: fallbackStruct ?? docDefault.insertAfter,
      insertChild: rootInsertChild,
    };
  }
  return {
    edit: parentEffective.edit,
    delete: parentEffective.insertChild,
    move: parentEffective.insertChild,
    insertBefore: parentEffective.insertChild,
    insertAfter: parentEffective.insertChild,
    insertChild: parentEffective.insertChild,
  };
}

function buildReadonlyDecorations(
  doc: ProseMirrorNode,
  config: BlockPermissionConfig,
  permissions: Record<string, BlockPermissionBits>,
  docDefault: BlockPermissionBits,
  rootInsertChild: boolean,
  sessionCreatedRootIds: ReadonlySet<string>,
): { decorations: DecorationSet; hasReadonlyBlocks: boolean } {
  const decos: Decoration[] = [];
  let hasReadonlyBlocks = false;
  doc.descendants((node, pos) => {
    if (!node.isBlock) return false;
    const perm = computeEffectiveBitsForNode(
      doc,
      pos,
      config,
      permissions,
      docDefault,
      rootInsertChild,
      sessionCreatedRootIds,
    );
    if (!perm.edit) {
      hasReadonlyBlocks = true;
      const attrs: Record<string, string> = {
        class: "kdoc-block-readonly",
        "data-kdoc-readonly": "true",
        "data-kdoc-perm-edit": "false",
      };
      if (!perm.delete) attrs["data-kdoc-perm-delete"] = "false";
      if (!perm.move) attrs["data-kdoc-perm-move"] = "false";
      decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
    }
    return !INLINE_HOST_BLOCK_TYPES.has(node.type.name);
  });
  return {
    decorations:
      decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty,
    hasReadonlyBlocks,
  };
}

interface BlockEntry {
  node: ProseMirrorNode;
  pos: number;
  parentId: string | null;
  index: number;
  depth: number;
  ancestorIds: string[];
}

function collectBlockEntries(doc: ProseMirrorNode): Map<string, BlockEntry> {
  const map = new Map<string, BlockEntry>();
  const walk = (
    container: ProseMirrorNode,
    containerStart: number,
    parentId: string | null,
    depth: number,
    ancestorIds: string[],
  ) => {
    let offset = 0;
    for (let i = 0; i < container.childCount; i += 1) {
      const child = container.child(i);
      const pos = containerStart + offset;
      offset += child.nodeSize;
      if (!child.isBlock) continue;
      const id = typeof child.attrs?.id === "string" ? child.attrs.id : "";
      if (id) {
        map.set(id, {
          node: child,
          pos,
          parentId,
          index: i,
          depth,
          ancestorIds,
        });
      }
      if (!INLINE_HOST_BLOCK_TYPES.has(child.type.name)) {
        const nextAncestors = id ? [...ancestorIds, id] : ancestorIds;
        walk(child, pos + 1, id || parentId, depth + 1, nextAncestors);
      }
    }
  };
  walk(doc, 0, null, 0, []);
  return map;
}

function isAllInline(content: Slice["content"]): boolean {
  for (let i = 0; i < content.childCount; i += 1) {
    if (!content.child(i).isInline) return false;
  }
  return true;
}

function sliceContainsNodeType(content: Slice["content"], typeName: string) {
  let found = false;
  content.descendants((node) => {
    if (found) return false;
    if (node.type.name === typeName) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

function makeFallbackState(): BlockPermissionPluginState {
  return {
    config: {},
    structureConstraint: undefined,
    docDefault: { ...EDITABLE_PERMISSION },
    rootInsertChild: true,
    permissions: {},
    sessionCreatedRootIds: new Set(),
    permissionVersion: 0,
    decorations: DecorationSet.empty,
    hasReadonlyBlocks: false,
    lastCreatedEvents: [],
  };
}

function pluginStateOrDefault(state: EditorState): BlockPermissionPluginState {
  return blockPermissionPluginKey.getState(state) ?? makeFallbackState();
}

function findEnclosingBlockPos(doc: ProseMirrorNode, pos: number): number {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const atNode = safeNodeAt(doc, clamped);
  if (atNode && atNode.isBlock) return clamped;
  const $pos = doc.resolve(clamped);
  for (let d = $pos.depth; d >= 1; d -= 1) {
    const node = $pos.node(d);
    if (node.isBlock) return $pos.before(d);
  }
  return -1;
}

/** 查询给定位置处块的完整 6 位有效权限；未挂载权限插件时返回全可写。 */
export function resolveBlockPermissionAt(
  state: EditorState,
  pos: number,
): BlockPermissionBits {
  const ps = blockPermissionPluginKey.getState(state);
  if (!ps) return { ...EDITABLE_PERMISSION };
  const targetPos = findEnclosingBlockPos(state.doc, pos);
  if (targetPos < 0) {
    return {
      ...ps.docDefault,
      insertChild: ps.rootInsertChild,
    };
  }
  return {
    ...computeEffectiveBitsForNode(
      state.doc,
      targetPos,
      ps.config,
      ps.permissions,
      ps.docDefault,
      ps.rootInsertChild,
      ps.sessionCreatedRootIds,
    ),
  };
}

export function canEditBlockAt(state: EditorState, pos: number): boolean {
  if (!blockPermissionPluginKey.getState(state)) return true;
  return resolveBlockPermissionAt(state, pos).edit;
}

export function canDeleteBlockAt(state: EditorState, pos: number): boolean {
  if (!blockPermissionPluginKey.getState(state)) return true;
  return resolveBlockPermissionAt(state, pos).delete;
}

export function canMoveBlockAt(state: EditorState, pos: number): boolean {
  if (!blockPermissionPluginKey.getState(state)) return true;
  return resolveBlockPermissionAt(state, pos).move;
}

export function canInsertChildAt(
  state: EditorState,
  parentPos: number | null,
): boolean {
  const ps = blockPermissionPluginKey.getState(state);
  if (!ps) return true;
  if (parentPos === null || parentPos < 0) return ps.rootInsertChild;
  return resolveBlockPermissionAt(state, parentPos).insertChild;
}

export function canInsertAtPos(
  state: EditorState,
  pos: number,
  placement: "before" | "after" = "after",
): boolean {
  const ps = blockPermissionPluginKey.getState(state);
  if (!ps) return true;
  const clamped = Math.max(0, Math.min(pos, state.doc.content.size));
  const atNode = safeNodeAt(state.doc, clamped);
  if (atNode && atNode.isBlock) {
    const perm = resolveBlockPermissionAt(state, clamped);
    const $pos = state.doc.resolve(clamped);
    const parentPos = $pos.depth > 0 ? $pos.before($pos.depth) : null;
    if (!canInsertChildAt(state, parentPos)) return false;
    return placement === "before" ? perm.insertBefore : perm.insertAfter;
  }
  const $pos = state.doc.resolve(clamped);
  const containerDepth =
    $pos.depth > 0 && $pos.parent.isTextblock ? $pos.depth - 1 : $pos.depth;
  const parentPos = containerDepth > 0 ? $pos.before(containerDepth) : null;
  if (!canInsertChildAt(state, parentPos)) return false;
  const index = $pos.index(containerDepth);
  const parent = $pos.node(containerDepth);
  const parentStart = containerDepth === 0 ? 0 : $pos.start(containerDepth);
  if (index > 0) {
    let leftOffset = 0;
    for (let i = 0; i < index - 1; i += 1) {
      leftOffset += parent.child(i).nodeSize;
    }
    const leftPos = parentStart + leftOffset;
    if (!resolveBlockPermissionAt(state, leftPos).insertAfter) return false;
  }
  if (index < parent.childCount) {
    let rightOffset = 0;
    for (let i = 0; i < index; i += 1) {
      rightOffset += parent.child(i).nodeSize;
    }
    const rightPos = parentStart + rightOffset;
    if (!resolveBlockPermissionAt(state, rightPos).insertBefore) return false;
  }
  return true;
}

/** 轻量读取当前权限版本号（仅有效权限位变化时递增）。 */
export function getBlockPermissionVersion(state: EditorState): number {
  return blockPermissionPluginKey.getState(state)?.permissionVersion ?? 0;
}

const permissionSyncListeners = new WeakMap<EditorView, Set<() => void>>();

/** 订阅某 EditorView 的权限版本变化（仅 permissionVersion 递增时触发），返回取消订阅函数。 */
export function subscribeBlockPermissionSync(
  view: EditorView | null | undefined,
  listener: () => void,
): () => void {
  if (!view || typeof view !== "object") return () => {};
  let listeners = permissionSyncListeners.get(view);
  if (!listeners) {
    listeners = new Set();
    permissionSyncListeners.set(view, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = permissionSyncListeners.get(view);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) permissionSyncListeners.delete(view);
  };
}

/** 统一判定某 NodeView 当前是否可写：兼顾整篇 `view.editable` 与逐块权限（兼容无 state/getPos 的离线单测）。 */
export function isBlockEditableInView(
  view: { editable: boolean; state?: EditorState } | null | undefined,
  getPos?: (() => number | undefined) | null,
  fallbackBlockId?: string | null,
): boolean {
  if (!view || !view.editable) return false;
  if (!view.state || typeof getPos !== "function") return true;
  let pos: number | undefined;
  try {
    pos = getPos();
  } catch {
    return false;
  }
  if (typeof pos !== "number") {
    const ps = blockPermissionPluginKey.getState(view.state);
    if (!ps) return true;
    if (fallbackBlockId && Object.hasOwn(ps.permissions, fallbackBlockId)) {
      return ps.permissions[fallbackBlockId].edit;
    }
    return ps.docDefault.edit;
  }
  return canEditBlockAt(view.state, pos);
}

/** 热更新文档级 Block 权限配置（与结构约束），不写入撤销栈。 */
export function setBlockPermissions(
  view: EditorView,
  config: BlockPermissionConfig,
  structureConstraint?: KdocStructureConstraint,
): void {
  if (view.isDestroyed) return;
  const tr = view.state.tr
    .setMeta(SET_CONFIG_META, {
      config,
      hasConstraint: structureConstraint !== undefined,
      structureConstraint,
    })
    .setMeta("addToHistory", false);
  view.dispatch(tr);
}

/** 清空 ProseMirror `history` 撤销/重做栈但不修改文档正文或其他插件状态。 */
export function clearEditorHistory(editor: Editor): boolean {
  if (editor.isDestroyed || !editor.view) return false;
  const { state } = editor;
  const histIndex = state.plugins.findIndex((plugin) => {
    const key = (plugin as unknown as { key?: string }).key;
    return typeof key === "string" && key.startsWith("history$");
  });
  if (histIndex < 0) return false;
  const prevHistory = state.plugins[histIndex];
  const prevConfig = (
    prevHistory.spec as {
      config?: { depth?: number; newGroupDelay?: number };
    }
  )?.config;
  const withoutHistory = state.plugins.filter((_, idx) => idx !== histIndex);
  const droppedState = state.reconfigure({ plugins: withoutHistory });
  const restoredPlugins = [...withoutHistory];
  restoredPlugins.splice(histIndex, 0, history(prevConfig));
  const nextState = droppedState.reconfigure({ plugins: restoredPlugins });
  editor.view.updateState(nextState);
  return true;
}

function getSourceName(tr: Transaction): string {
  if (tr.getMeta("history$")) return "history";
  if (tr.getMeta("paste")) return "paste";
  if (tr.getMeta("uiEvent") === "drop") return "drop";
  const uiEvent = tr.getMeta("uiEvent");
  if (typeof uiEvent === "string" && uiEvent) return uiEvent;
  if (tr.getMeta(BLOCK_PERMISSION_MOVE_META)) return "move";
  return "transaction";
}

function canonicalBlockAttrsAndInline(node: ProseMirrorNode): string {
  const attrs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node.attrs ?? {})) {
    if (v === undefined || v === null) continue;
    attrs[k] = v;
  }
  const inline = INLINE_HOST_BLOCK_TYPES.has(node.type.name)
    ? JSON.stringify(node.content.toJSON())
    : "";
  return `${node.type.name}|${JSON.stringify(attrs)}|${inline}`;
}

interface CheckContext {
  config: BlockPermissionConfig;
  structureConstraint?: KdocStructureConstraint;
  sessionCreatedRootIds: ReadonlySet<string>;
  source: string;
}

function permAt(
  doc: ProseMirrorNode,
  pos: number,
  ctx: CheckContext,
  cache: ReturnType<typeof computePermissions>,
): BlockPermissionBits {
  return computeEffectiveBitsForNode(
    doc,
    pos,
    ctx.config,
    cache.permissions,
    cache.docDefault,
    cache.rootInsertChild,
    ctx.sessionCreatedRootIds,
  );
}

function childOffsetPos(
  parent: ProseMirrorNode,
  parentStart: number,
  index: number,
): number {
  let offset = 0;
  for (let i = 0; i < index && i < parent.childCount; i += 1) {
    offset += parent.child(i).nodeSize;
  }
  return parentStart + offset;
}

function checkSiblingRelativeOrderPreserved(
  oldParent: ProseMirrorNode,
  newParent: ProseMirrorNode,
  ctx: CheckContext,
  oldCache: ReturnType<typeof computePermissions>,
): BlockPermissionDeniedEvent | null {
  const newIndexById = new Map<string, number>();
  for (let i = 0; i < newParent.childCount; i += 1) {
    const id = newParent.child(i).attrs?.id;
    if (typeof id === "string" && id) newIndexById.set(id, i);
  }
  let prevIdx = -1;
  for (let i = 0; i < oldParent.childCount; i += 1) {
    const child = oldParent.child(i);
    const id = typeof child.attrs?.id === "string" ? child.attrs.id : "";
    if (!id) continue;
    const nodePerm = oldCache.permissions[id];
    if (nodePerm?.move !== false) continue;
    const nextIdx = newIndexById.get(id);
    if (nextIdx === undefined) continue;
    if (nextIdx <= prevIdx) {
      return {
        action: "move",
        blockId: id,
        blockType: child.type.name,
        reason: `Block '${id}' cannot be reordered`,
        requiredPermission: "move",
        source: ctx.source,
      };
    }
    prevIdx = nextIdx;
  }
  return null;
}

function findParentNodeAndStart(
  doc: ProseMirrorNode,
  parentId: string | null,
): { node: ProseMirrorNode; start: number; pos: number | null } | null {
  if (parentId === null) return { node: doc, start: 0, pos: null };
  let found: {
    node: ProseMirrorNode;
    start: number;
    pos: number | null;
  } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.attrs?.id === parentId) {
      found = { node, start: pos + 1, pos };
      return false;
    }
    return true;
  });
  return found;
}

function hasExplicitAnchorInsertDeny(
  config: BlockPermissionConfig,
  anchorId: string,
  anchorEntry: BlockEntry | undefined,
  side: "insertBefore" | "insertAfter",
): boolean {
  if (config.resolve && anchorEntry) {
    const resolved = config.resolve({
      blockId: anchorId,
      nodeType: anchorEntry.node.type.name,
      depth: anchorEntry.depth,
      parentId: anchorEntry.parentId,
      ancestorIds: anchorEntry.ancestorIds,
    });
    if (resolved && typeof resolved === "object") {
      if (resolved[side] === true) return false;
      if (resolved[side] === false) return true;
    }
  }
  const blockOverride = config.blocks?.[anchorId];
  if (blockOverride && typeof blockOverride === "object") {
    return blockOverride[side] === false;
  }
  return false;
}

function checkMoveTransaction(
  oldDoc: ProseMirrorNode,
  newDoc: ProseMirrorNode,
  moveMeta: BlockPermissionMoveMeta,
  ctx: CheckContext,
): BlockPermissionDeniedEvent | null {
  const oldCache = computePermissions(
    oldDoc,
    ctx.config,
    ctx.sessionCreatedRootIds,
  );
  const oldEntries = collectBlockEntries(oldDoc);
  const newEntries = collectBlockEntries(newDoc);

  const requestedIds = new Set<string>();
  if (typeof moveMeta.sourceBlockId === "string" && moveMeta.sourceBlockId) {
    requestedIds.add(moveMeta.sourceBlockId);
  }
  if (Array.isArray(moveMeta.sourceBlockIds)) {
    for (const id of moveMeta.sourceBlockIds) {
      if (typeof id === "string" && id) requestedIds.add(id);
    }
  }
  if (requestedIds.size === 0) {
    return {
      action: "move",
      blockId: null,
      blockType: null,
      reason: "Move metadata missing source blockId",
      requiredPermission: "move",
      source: ctx.source,
    };
  }

  // 收集源块自身与其全部后代 ID（整体搬移允许子树一起搬动）
  const movingRootIds = new Set<string>();
  const movingSubtreeIds = new Set<string>();
  for (const id of requestedIds) {
    const entry = oldEntries.get(id);
    if (!entry) {
      return {
        action: "move",
        blockId: id,
        blockType: null,
        reason: `Move source block '${id}' not found`,
        requiredPermission: "move",
        source: ctx.source,
      };
    }
    const perm = permAt(oldDoc, entry.pos, ctx, oldCache);
    if (!perm.move) {
      return {
        action: "move",
        blockId: id,
        blockType: entry.node.type.name,
        reason: `Block '${id}' cannot be moved`,
        requiredPermission: "move",
        source: ctx.source,
      };
    }
    movingRootIds.add(id);
    movingSubtreeIds.add(id);
    entry.node.descendants((desc) => {
      if (desc.isBlock && typeof desc.attrs?.id === "string" && desc.attrs.id) {
        movingSubtreeIds.add(desc.attrs.id);
      }
      return true;
    });
  }

  // 防夹带私货：禁止借 move meta 删除其他块、修改任何块自身内容或删除源块本身
  for (const [id, oldEntry] of oldEntries) {
    const newEntry = newEntries.get(id);
    if (!newEntry) {
      return {
        action: "delete",
        blockId: id,
        blockType: oldEntry.node.type.name,
        reason: `Move transaction cannot delete block '${id}'`,
        requiredPermission: "delete",
        source: ctx.source,
      };
    }
    if (
      canonicalBlockAttrsAndInline(oldEntry.node) !==
      canonicalBlockAttrsAndInline(newEntry.node)
    ) {
      return {
        action: "edit",
        blockId: id,
        blockType: oldEntry.node.type.name,
        reason: `Move transaction cannot mutate block '${id}'`,
        requiredPermission: "edit",
        source: ctx.source,
      };
    }
    if (!movingSubtreeIds.has(id) && oldEntry.parentId !== newEntry.parentId) {
      return {
        action: "move",
        blockId: id,
        blockType: oldEntry.node.type.name,
        reason: `Block '${id}' was not declared in move metadata`,
        requiredPermission: "move",
        source: ctx.source,
      };
    }
  }

  // 允许的唯一新增块：源容器被抽空时 NON_EMPTY_CONTAINER_PARENTS 补回的 1 个空段落
  const newlyAddedByParent = new Map<string | null, number>();
  for (const [id, newEntry] of newEntries) {
    if (oldEntries.has(id)) continue;
    const isEmptyPara =
      newEntry.node.type.name === "paragraph" &&
      newEntry.node.content.size === 0;
    if (!isEmptyPara) {
      return {
        action: "insert",
        blockId: id,
        blockType: newEntry.node.type.name,
        reason: `Move transaction cannot insert non-placeholder block '${id}'`,
        requiredPermission: "insertChild",
        source: ctx.source,
      };
    }
    const count = (newlyAddedByParent.get(newEntry.parentId) ?? 0) + 1;
    newlyAddedByParent.set(newEntry.parentId, count);
    if (count > 1) {
      return {
        action: "insert",
        blockId: id,
        blockType: newEntry.node.type.name,
        reason: "Move transaction inserted multiple placeholder paragraphs",
        requiredPermission: "insertChild",
        source: ctx.source,
      };
    }
    const srcParent =
      newEntry.parentId === null ? null : oldEntries.get(newEntry.parentId);
    const parentType = srcParent ? srcParent.node.type.name : "doc";
    if (!NON_EMPTY_CONTAINER_PARENTS.has(parentType)) {
      return {
        action: "insert",
        blockId: id,
        blockType: newEntry.node.type.name,
        reason: "Move transaction inserted unexpected placeholder paragraph",
        requiredPermission: "insertChild",
        source: ctx.source,
      };
    }
  }

  // 逐个检查受影响的目标父容器（含同父重排与跨容器移入）
  const touchedSameParents = new Set<string | null>();
  const touchedCrossParents = new Set<string | null>();
  for (const id of movingRootIds) {
    const oldEntry = oldEntries.get(id)!;
    const newEntry = newEntries.get(id)!;
    if (oldEntry.parentId === newEntry.parentId) {
      touchedSameParents.add(newEntry.parentId);
      const oldP = findParentNodeAndStart(oldDoc, oldEntry.parentId);
      const newP = findParentNodeAndStart(newDoc, newEntry.parentId);
      if (oldP && newP) {
        const orderErr = checkSiblingRelativeOrderPreserved(
          oldP.node,
          newP.node,
          ctx,
          oldCache,
        );
        if (orderErr) return orderErr;
      }
      continue;
    }
    touchedCrossParents.add(newEntry.parentId);
  }

  const touchedParents = new Set<string | null>([
    ...touchedSameParents,
    ...touchedCrossParents,
  ]);

  // 同父重排与跨容器移入：统一检查目标槽位左右旧兄弟锚点与 structureConstraint.canInsertAt；
  // 跨容器移入额外检查目标父容器 insertChild。
  for (const targetParentId of touchedParents) {
    const targetParent = findParentNodeAndStart(oldDoc, targetParentId);
    const newTargetParent = findParentNodeAndStart(newDoc, targetParentId);
    if (!targetParent || !newTargetParent) {
      return {
        action: "move",
        blockId: null,
        blockType: null,
        reason: "Target container not found",
        requiredPermission: "insertChild",
        source: ctx.source,
      };
    }

    if (touchedCrossParents.has(targetParentId)) {
      const allowsInsertChild =
        targetParent.pos === null
          ? oldCache.rootInsertChild
          : permAt(oldDoc, targetParent.pos, ctx, oldCache).insertChild;
      if (!allowsInsertChild) {
        return {
          action: "insertChild",
          blockId: targetParentId,
          blockType: targetParent.node.type.name,
          reason: `Target container '${targetParentId ?? "doc"}' forbids inserting children`,
          requiredPermission: "insertChild",
          source: ctx.source,
        };
      }
    }

    const oldIds: string[] = [];
    const oldIndexById = new Map<string, number>();
    const oldStaticIdSet = new Set<string>();
    for (let i = 0; i < targetParent.node.childCount; i += 1) {
      const cid = targetParent.node.child(i).attrs?.id;
      const normId = typeof cid === "string" ? cid : "";
      oldIds.push(normId);
      if (normId) {
        oldIndexById.set(normId, i);
        if (!movingRootIds.has(normId)) {
          oldStaticIdSet.add(normId);
        }
      }
    }

    const oldAnchorsById = new Map<
      string,
      { left: string | null; right: string | null }
    >();
    for (let i = 0; i < oldIds.length; i += 1) {
      const cid = oldIds[i];
      if (!cid || !movingRootIds.has(cid)) continue;
      let left: string | null = null;
      for (let l = i - 1; l >= 0; l -= 1) {
        if (oldStaticIdSet.has(oldIds[l])) {
          left = oldIds[l];
          break;
        }
      }
      let right: string | null = null;
      for (let r = i + 1; r < oldIds.length; r += 1) {
        if (oldStaticIdSet.has(oldIds[r])) {
          right = oldIds[r];
          break;
        }
      }
      oldAnchorsById.set(cid, { left, right });
    }

    const nextIds: string[] = [];
    for (let i = 0; i < newTargetParent.node.childCount; i += 1) {
      const cid = newTargetParent.node.child(i).attrs?.id;
      nextIds.push(typeof cid === "string" ? cid : "");
    }

    for (let i = 0; i < nextIds.length; i += 1) {
      const cid = nextIds[i];
      if (!cid || !movingRootIds.has(cid)) continue;
      const oldEntry = oldEntries.get(cid);
      if (!oldEntry) continue;
      const isSameParentMove = oldEntry.parentId === targetParentId;

      let leftAnchor: string | null = null;
      for (let l = i - 1; l >= 0; l -= 1) {
        if (oldStaticIdSet.has(nextIds[l])) {
          leftAnchor = nextIds[l];
          break;
        }
      }
      let rightAnchor: string | null = null;
      for (let r = i + 1; r < nextIds.length; r += 1) {
        if (oldStaticIdSet.has(nextIds[r])) {
          rightAnchor = nextIds[r];
          break;
        }
      }

      if (isSameParentMove) {
        const prevAnchors = oldAnchorsById.get(cid);
        if (
          prevAnchors &&
          prevAnchors.left === leftAnchor &&
          prevAnchors.right === rightAnchor
        ) {
          continue;
        }
      }

      const checkLeftDeny =
        leftAnchor !== null &&
        (isSameParentMove
          ? hasExplicitAnchorInsertDeny(
              ctx.config,
              leftAnchor,
              oldEntries.get(leftAnchor),
              "insertAfter",
            )
          : oldCache.permissions[leftAnchor]?.insertAfter === false);
      if (checkLeftDeny && leftAnchor) {
        return {
          action: "insertAfter",
          blockId: leftAnchor,
          blockType: oldEntries.get(leftAnchor)?.node.type.name ?? null,
          reason: `Inserting after '${leftAnchor}' is forbidden`,
          requiredPermission: "insertAfter",
          source: ctx.source,
        };
      }
      const checkRightDeny =
        rightAnchor !== null &&
        (isSameParentMove
          ? hasExplicitAnchorInsertDeny(
              ctx.config,
              rightAnchor,
              oldEntries.get(rightAnchor),
              "insertBefore",
            )
          : oldCache.permissions[rightAnchor]?.insertBefore === false);
      if (checkRightDeny && rightAnchor) {
        return {
          action: "insertBefore",
          blockId: rightAnchor,
          blockType: oldEntries.get(rightAnchor)?.node.type.name ?? null,
          reason: `Inserting before '${rightAnchor}' is forbidden`,
          requiredPermission: "insertBefore",
          source: ctx.source,
        };
      }

      if (ctx.structureConstraint?.canInsertAt) {
        const insertIndex =
          leftAnchor !== null
            ? (oldIndexById.get(leftAnchor) ?? -1) + 1
            : rightAnchor !== null
              ? (oldIndexById.get(rightAnchor) ?? 0)
              : 0;
        const decision = ctx.structureConstraint.canInsertAt({
          doc: oldDoc,
          parentType: newTargetParent.node.type.name,
          parentId: targetParentId,
          parentPos: targetParent.pos,
          index: insertIndex,
          candidateType: oldEntry.node.type.name,
          candidateNode: oldEntry.node,
          source: "drop",
        });
        if (
          decision === false ||
          (typeof decision === "object" &&
            decision !== null &&
            decision.allowed === false)
        ) {
          return {
            action: "structure",
            blockId: targetParentId,
            blockType: oldEntry.node.type.name,
            reason:
              (typeof decision === "object" && decision?.reason) ||
              "Structure constraint rejected moved block",
            requiredPermission: "structure",
            source: ctx.source,
          };
        }
      }
    }
  }

  return null;
}

function checkMarkStep(
  doc: ProseMirrorNode,
  from: number,
  to: number,
  ctx: CheckContext,
  cache: ReturnType<typeof computePermissions>,
): BlockPermissionDeniedEvent | null {
  let denied: BlockPermissionDeniedEvent | null = null;
  doc.nodesBetween(from, to, (node, pos) => {
    if (denied) return false;
    if (!node.isTextblock) return true;
    const perm = permAt(doc, pos, ctx, cache);
    if (!perm.edit) {
      denied = {
        action: "edit",
        blockId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
        blockType: node.type.name,
        reason: "Formatting readonly block is forbidden",
        requiredPermission: "edit",
        source: ctx.source,
      };
      return false;
    }
    return false;
  });
  return denied;
}

function checkReplaceAroundStep(
  doc: ProseMirrorNode,
  step: ReplaceAroundStep,
  ctx: CheckContext,
  cache: ReturnType<typeof computePermissions>,
): BlockPermissionDeniedEvent | null {
  const { from, to, gapFrom, gapTo, slice } = step;

  // setNodeMarkup / 原位节点类型或属性变更（保留 gapFrom..gapTo 子树）
  const atFrom = safeNodeAt(doc, from);
  if (
    atFrom &&
    atFrom.isBlock &&
    to === from + atFrom.nodeSize &&
    gapFrom === from + 1 &&
    gapTo === to - 1
  ) {
    const perm = permAt(doc, from, ctx, cache);
    if (!perm.edit) {
      return {
        action: "edit",
        blockId: typeof atFrom.attrs?.id === "string" ? atFrom.attrs.id : null,
        blockType: atFrom.type.name,
        reason: "Modifying readonly block attributes/type is forbidden",
        requiredPermission: "edit",
        source: ctx.source,
      };
    }
    return null;
  }

  // 包裹（wrap）或提升（lift）
  let denied: BlockPermissionDeniedEvent | null = null;
  const checkGapChildrenMove = () => {
    if (gapFrom >= gapTo) return;
    const $gapFrom = doc.resolve(gapFrom);
    const parentDepth = $gapFrom.depth;
    const parentStart = parentDepth === 0 ? 0 : $gapFrom.start(parentDepth);
    const parent = $gapFrom.node(parentDepth);
    let offset = 0;
    for (let i = 0; i < parent.childCount; i += 1) {
      const child = parent.child(i);
      const pos = parentStart + offset;
      const end = pos + child.nodeSize;
      offset += child.nodeSize;
      if (end <= gapFrom || pos >= gapTo) continue;
      if (!child.isBlock) continue;
      const perm = permAt(doc, pos, ctx, cache);
      if (!perm.move) {
        denied = {
          action: "move",
          blockId: typeof child.attrs?.id === "string" ? child.attrs.id : null,
          blockType: child.type.name,
          reason: "Wrapping or lifting a non-movable block is forbidden",
          requiredPermission: "move",
          source: ctx.source,
        };
        return;
      }
    }
  };

  // 被撕开/移除的外层边界（from..gapFrom 与 gapTo..to）
  const checkRemovedShell = (rFrom: number, rTo: number) => {
    if (rFrom >= rTo || denied) return;
    doc.nodesBetween(rFrom, rTo, (node, pos) => {
      if (denied) return false;
      if (!node.isBlock) return false;
      const end = pos + node.nodeSize;
      if (pos < rFrom && end > rTo) {
        return !node.isTextblock;
      }
      if (pos >= rFrom && pos < rTo) {
        const perm = permAt(doc, pos, ctx, cache);
        if (!perm.delete) {
          denied = {
            action: "delete",
            blockId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
            blockType: node.type.name,
            reason: "Removing readonly container boundary is forbidden",
            requiredPermission: "delete",
            source: ctx.source,
          };
          return false;
        }
      }
      return true;
    });
  };

  checkRemovedShell(from, gapFrom);
  checkRemovedShell(gapTo, to);
  if (denied) return denied;

  if (slice.content.size > 0 || from < gapFrom || gapTo < to) {
    const $from = doc.resolve(from);
    const parentDepth = $from.sharedDepth(to);
    const parentPos = parentDepth === 0 ? null : $from.before(parentDepth);
    const allowsInsert =
      parentPos === null
        ? cache.rootInsertChild
        : permAt(doc, parentPos, ctx, cache).insertChild;
    if (!allowsInsert) {
      return {
        action: "insertChild",
        blockId:
          parentPos === null
            ? null
            : typeof $from.node(parentDepth).attrs?.id === "string"
              ? $from.node(parentDepth).attrs.id
              : null,
        blockType:
          parentPos === null ? "doc" : $from.node(parentDepth).type.name,
        reason: "Container forbids structural wrap/lift changes",
        requiredPermission: "insertChild",
        source: ctx.source,
      };
    }
    checkGapChildrenMove();
  }
  return denied;
}

function checkReplaceStep(
  doc: ProseMirrorNode,
  step: ReplaceStep,
  ctx: CheckContext,
  cache: ReturnType<typeof computePermissions>,
): BlockPermissionDeniedEvent | null {
  const { from, to, slice } = step;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);

  // A. 纯块内文本/行内修改（未触及块边界）：仅校验直接宿主 textblock 的 edit
  if (
    $from.sameParent($to) &&
    $from.parent.isTextblock &&
    slice.openStart === 0 &&
    slice.openEnd === 0 &&
    isAllInline(slice.content)
  ) {
    const blockPos = $from.before($from.depth);
    const perm = permAt(doc, blockPos, ctx, cache);
    if (!perm.edit) {
      const node = $from.parent;
      return {
        action: "edit",
        blockId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
        blockType: node.type.name,
        reason: "Editing readonly block is forbidden",
        requiredPermission: "edit",
        source: ctx.source,
      };
    }
    return null;
  }

  // B. 块拆分（Enter / splitListItem）
  if (
    from === to &&
    slice.openStart >= 1 &&
    slice.openEnd >= 1 &&
    $from.parent.isTextblock
  ) {
    // 严禁通过拆分将 section 一分为二
    for (let d = $from.depth; d >= 1; d -= 1) {
      if ($from.node(d).type.name === "section") {
        const depthDiff = $from.depth - d;
        if (slice.openStart > depthDiff || slice.openEnd > depthDiff) {
          return {
            action: "split",
            blockId:
              typeof $from.node(d).attrs?.id === "string"
                ? $from.node(d).attrs.id
                : null,
            blockType: "section",
            reason: "Splitting a section is forbidden",
            requiredPermission: "not_split_section",
            source: ctx.source,
          };
        }
      }
    }
    if (sliceContainsNodeType(slice.content, "section")) {
      return {
        action: "split",
        blockId: null,
        blockType: "section",
        reason: "Splitting a section is forbidden",
        requiredPermission: "not_split_section",
        source: ctx.source,
      };
    }

    const blockPos = $from.before($from.depth);
    const blockPerm = permAt(doc, blockPos, ctx, cache);
    if (!blockPerm.edit) {
      return {
        action: "split",
        blockId:
          typeof $from.parent.attrs?.id === "string"
            ? $from.parent.attrs.id
            : null,
        blockType: $from.parent.type.name,
        reason: "Splitting a readonly block is forbidden",
        requiredPermission: "edit",
        source: ctx.source,
      };
    }
    const parentDepth = $from.depth - 1;
    const parentInsertChild =
      parentDepth === 0
        ? cache.rootInsertChild
        : permAt(doc, $from.before(parentDepth), ctx, cache).insertChild;
    if (!parentInsertChild && !blockPerm.insertAfter) {
      return {
        action: "insertAfter",
        blockId:
          typeof $from.parent.attrs?.id === "string"
            ? $from.parent.attrs.id
            : null,
        blockType: $from.parent.type.name,
        reason: "Container and block forbid inserting a split sibling block",
        requiredPermission: "insertAfter",
        source: ctx.source,
      };
    }
    if (ctx.structureConstraint?.canInsertAt && slice.content.childCount >= 2) {
      const parentNode = $from.node(parentDepth);
      const parentId =
        parentDepth > 0 && typeof parentNode.attrs?.id === "string"
          ? parentNode.attrs.id
          : null;
      const candidate = slice.content.child(1);
      const decision = ctx.structureConstraint.canInsertAt({
        doc,
        parentType: parentNode.type.name,
        parentId,
        parentPos: parentDepth > 0 ? $from.before(parentDepth) : null,
        index: $from.index(parentDepth) + 1,
        candidateType: candidate.type.name,
        candidateNode: candidate,
        source: "command",
      });
      if (
        decision === false ||
        (typeof decision === "object" &&
          decision !== null &&
          decision.allowed === false)
      ) {
        return {
          action: "structure",
          blockId: parentId,
          blockType: candidate.type.name,
          reason:
            (typeof decision === "object" && decision?.reason) ||
            "Structure constraint rejected split block",
          requiredPermission: "structure",
          source: ctx.source,
        };
      }
    }
    return null;
  }

  // C. 通用删除 / 跨块合并 / 块插入：逐一探测 [from, to) 中真实被改动的节点
  let denied: BlockPermissionDeniedEvent | null = null;
  let fullReplacedSingleBlock = false;
  if (from < to) {
    const exactNode = safeNodeAt(doc, from);
    if (exactNode && exactNode.isBlock && to === from + exactNode.nodeSize) {
      fullReplacedSingleBlock = true;
    }
    doc.nodesBetween(from, to, (node, pos) => {
      if (denied) return false;
      if (!node.isBlock) return false;
      const end = pos + node.nodeSize;

      // 完全包裹替换区间的非 textblock 容器：字节范围变化不视为修改父节点！
      if (pos < from && end > to) {
        if (node.isTextblock) {
          const perm = permAt(doc, pos, ctx, cache);
          if (!perm.edit) {
            denied = {
              action: "edit",
              blockId:
                typeof node.attrs?.id === "string" ? node.attrs.id : null,
              blockType: node.type.name,
              reason: "Editing readonly block is forbidden",
              requiredPermission: "edit",
              source: ctx.source,
            };
            return false;
          }
          return false;
        }
        return true;
      }

      // 整个块落在删除区间 [from, to) 内
      if (pos >= from && end <= to) {
        const perm = permAt(doc, pos, ctx, cache);
        if (!perm.delete) {
          denied = {
            action: "delete",
            blockId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
            blockType: node.type.name,
            reason: "Deleting readonly/protected block is forbidden",
            requiredPermission: "delete",
            source: ctx.source,
          };
          return false;
        }
        return false;
      }

      // 部分重叠：起始标签被删除（被吞并/撕开）→ 要求 delete
      if (pos >= from && pos < to && end > to) {
        const perm = permAt(doc, pos, ctx, cache);
        if (!perm.delete) {
          denied = {
            action: "merge",
            blockId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
            blockType: node.type.name,
            reason: "Merging or removing protected block is forbidden",
            requiredPermission: "delete",
            source: ctx.source,
          };
          return false;
        }
        return !node.isTextblock;
      }

      // 部分重叠：左侧保留块尾部被截断/合并 → 要求 edit（非 textblock 容器边界撕开要求 delete）
      if (pos < from && end > from && end <= to) {
        const perm = permAt(doc, pos, ctx, cache);
        if (node.isTextblock) {
          if (!perm.edit) {
            denied = {
              action: "merge",
              blockId:
                typeof node.attrs?.id === "string" ? node.attrs.id : null,
              blockType: node.type.name,
              reason: "Merging into or modifying readonly block is forbidden",
              requiredPermission: "edit",
              source: ctx.source,
            };
            return false;
          }
          return false;
        }
        if (!perm.delete) {
          denied = {
            action: "delete",
            blockId: typeof node.attrs?.id === "string" ? node.attrs.id : null,
            blockType: node.type.name,
            reason: "Removing readonly container boundary is forbidden",
            requiredPermission: "delete",
            source: ctx.source,
          };
          return false;
        }
        return true;
      }

      return true;
    });
    if (denied) return denied;
  }

  // D. 块级插入检测（slice 含块节点或处于容器边界）
  if (slice.content.size > 0) {
    const isBlockInsert =
      !isAllInline(slice.content) ||
      slice.openStart > 0 ||
      slice.openEnd > 0 ||
      !$from.sameParent($to) ||
      !$from.parent.isTextblock;
    if (isBlockInsert) {
      const parentDepth = $from.sharedDepth(to);
      const parentNode = $from.node(parentDepth);
      const parentPos = parentDepth === 0 ? null : $from.before(parentDepth);
      const parentId =
        parentPos === null
          ? null
          : typeof parentNode.attrs?.id === "string"
            ? parentNode.attrs.id
            : null;
      const parentStart = parentDepth === 0 ? 0 : $from.start(parentDepth);

      // 若是原位一对一替换单个可删块，不重复阻断相邻锚点的 insertBefore/insertAfter
      const isSingleInPlaceReplace =
        fullReplacedSingleBlock && slice.content.childCount === 1;

      const allowsInsertChild =
        parentPos === null
          ? cache.rootInsertChild
          : permAt(doc, parentPos, ctx, cache).insertChild;
      if (!allowsInsertChild && !isSingleInPlaceReplace) {
        return {
          action: "insertChild",
          blockId: parentId,
          blockType: parentNode.type.name,
          reason: `Container '${parentId ?? "doc"}' forbids inserting children`,
          requiredPermission: "insertChild",
          source: ctx.source,
        };
      }

      if (!isSingleInPlaceReplace) {
        const leftIdx = $from.index(parentDepth);
        const rightIdx = $to.indexAfter(parentDepth);

        if (leftIdx > 0) {
          const leftPos = childOffsetPos(parentNode, parentStart, leftIdx - 1);
          const leftNode = parentNode.child(leftIdx - 1);
          if (!permAt(doc, leftPos, ctx, cache).insertAfter) {
            return {
              action: "insertAfter",
              blockId:
                typeof leftNode.attrs?.id === "string"
                  ? leftNode.attrs.id
                  : null,
              blockType: leftNode.type.name,
              reason: "Inserting after protected block is forbidden",
              requiredPermission: "insertAfter",
              source: ctx.source,
            };
          }
        }
        if (rightIdx < parentNode.childCount) {
          const rightPos = childOffsetPos(parentNode, parentStart, rightIdx);
          const rightNode = parentNode.child(rightIdx);
          if (!permAt(doc, rightPos, ctx, cache).insertBefore) {
            return {
              action: "insertBefore",
              blockId:
                typeof rightNode.attrs?.id === "string"
                  ? rightNode.attrs.id
                  : null,
              blockType: rightNode.type.name,
              reason: "Inserting before protected block is forbidden",
              requiredPermission: "insertBefore",
              source: ctx.source,
            };
          }
        }
      }
    }
  }

  return null;
}

function checkTransactionSteps(
  tr: Transaction,
  state: EditorState,
  ps: BlockPermissionPluginState,
): BlockPermissionDeniedEvent | null {
  const source = getSourceName(tr);
  const ctx: CheckContext = {
    config: ps.config,
    structureConstraint: ps.structureConstraint,
    sessionCreatedRootIds: ps.sessionCreatedRootIds,
    source,
  };

  const moveMeta = tr.getMeta(BLOCK_PERMISSION_MOVE_META) as
    BlockPermissionMoveMeta | undefined;
  if (moveMeta && moveMeta.kind === "move") {
    const moveErr = checkMoveTransaction(state.doc, tr.doc, moveMeta, ctx);
    if (moveErr) return moveErr;
  } else {
    let curDoc = state.doc;
    for (const step of tr.steps as readonly Step[]) {
      const cache = computePermissions(
        curDoc,
        ps.config,
        ps.sessionCreatedRootIds,
      );
      let err: BlockPermissionDeniedEvent | null = null;
      if (step instanceof ReplaceStep) {
        err = checkReplaceStep(curDoc, step, ctx, cache);
      } else if (step instanceof ReplaceAroundStep) {
        err = checkReplaceAroundStep(curDoc, step, ctx, cache);
      } else if (
        step instanceof AddMarkStep ||
        step instanceof RemoveMarkStep
      ) {
        err = checkMarkStep(curDoc, step.from, step.to, ctx, cache);
      } else if (step instanceof AttrStep) {
        const node = safeNodeAt(curDoc, step.pos);
        if (!node) {
          err = {
            action: "edit",
            blockId: null,
            blockType: null,
            reason: "Target node for attribute change not found",
            requiredPermission: "edit",
            source,
          };
        } else {
          const perm = permAt(curDoc, step.pos, ctx, cache);
          if (!perm.edit) {
            err = {
              action: "edit",
              blockId:
                typeof node.attrs?.id === "string" ? node.attrs.id : null,
              blockType: node.type.name,
              reason: "Changing attributes on readonly block is forbidden",
              requiredPermission: "edit",
              source,
            };
          }
        }
      } else if (step instanceof DocAttrStep) {
        if (!cache.docDefault.edit) {
          err = {
            action: "edit",
            blockId: null,
            blockType: "doc",
            reason: "Changing document attributes is forbidden",
            requiredPermission: "edit",
            source,
          };
        }
      } else {
        // Fail-Closed：未知 Step 类型拒绝放行
        err = {
          action: "edit",
          blockId: null,
          blockType: null,
          reason: "Unsupported transaction step rejected (fail-closed)",
          requiredPermission: "edit",
          source,
        };
      }
      if (err) return err;
      const applied = step.apply(curDoc);
      if (applied.failed || !applied.doc) {
        return {
          action: "edit",
          blockId: null,
          blockType: null,
          reason: applied.failed ?? "Step application failed",
          requiredPermission: "edit",
          source,
        };
      }
      curDoc = applied.doc;
    }
  }

  // 叠加通用结构约束（validateStructure）
  if (ps.structureConstraint?.validateStructure) {
    const violations = ps.structureConstraint.validateStructure(tr.doc);
    if (violations && violations.length > 0) {
      const first = violations[0];
      return {
        action: "structure",
        blockId: first.blockId ?? null,
        blockType: null,
        reason: first.message,
        requiredPermission: "structure",
        source,
      };
    }
  }

  return null;
}

function findEnclosingEditableScope(
  state: EditorState,
): { from: number; to: number } | null {
  const { $from } = state.selection;
  const clampInlineRange = (
    rawFrom: number,
    rawTo: number,
  ): { from: number; to: number } => {
    const startSel = TextSelection.near(state.doc.resolve(rawFrom), 1);
    const endSel = TextSelection.near(state.doc.resolve(rawTo), -1);
    return startSel.from <= endSel.to
      ? { from: startSel.from, to: endSel.to }
      : { from: rawFrom, to: rawTo };
  };
  // 优先选择当前可写且子树无只读块的平铺 section 内部，其次当前可写顶层/直接文本块
  for (let d = $from.depth; d >= 1; d -= 1) {
    const secNode = $from.node(d);
    if (secNode.type.name === "section") {
      const secPos = $from.before(d);
      let hasReadonlyChild = false;
      secNode.descendants((child, offset) => {
        if (hasReadonlyChild) return false;
        if (child.isBlock && !canEditBlockAt(state, secPos + 1 + offset)) {
          hasReadonlyChild = true;
          return false;
        }
        return true;
      });
      if (canEditBlockAt(state, secPos) && !hasReadonlyChild) {
        return clampInlineRange($from.start(d), $from.end(d));
      }
      break;
    }
  }
  for (let d = $from.depth; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (node.isTextblock) {
      const pos = $from.before(d);
      if (canEditBlockAt(state, pos)) {
        return { from: $from.start(d), to: $from.end(d) };
      }
    }
  }
  return null;
}

function isBoundaryCrossReadonlyKey(
  state: EditorState,
  key: "Backspace" | "Delete",
): { blocked: true; event: BlockPermissionDeniedEvent } | { blocked: false } {
  const { selection, doc } = state;
  if (!selection.empty) return { blocked: false };
  const { $from } = selection;
  if (!$from.parent.isTextblock) return { blocked: false };

  const blockPos = $from.before($from.depth);
  if (!canEditBlockAt(state, blockPos)) {
    return {
      blocked: true,
      event: {
        action: "edit",
        blockId:
          typeof $from.parent.attrs?.id === "string"
            ? $from.parent.attrs.id
            : null,
        blockType: $from.parent.type.name,
        reason: "Cannot edit readonly block",
        requiredPermission: "edit",
        source: key,
      },
    };
  }

  if (key === "Backspace" && $from.parentOffset === 0) {
    const parentDepth = $from.depth - 1;
    const idx = $from.index(parentDepth);
    if (idx === 0) {
      // 处于 section 内第一个块首：阻断跨 section 边界退格合并
      if (parentDepth >= 1 && $from.node(parentDepth).type.name === "section") {
        const secPos = $from.before(parentDepth);
        if (secPos > 0) {
          return {
            blocked: true,
            event: {
              action: "merge",
              blockId:
                typeof $from.node(parentDepth).attrs?.id === "string"
                  ? $from.node(parentDepth).attrs.id
                  : null,
              blockType: "section",
              reason: "Cannot merge across section boundary",
              requiredPermission: "delete",
              source: key,
            },
          };
        }
      }
      return { blocked: false };
    }
    const parentStart = parentDepth === 0 ? 0 : $from.start(parentDepth);
    const prevPos = childOffsetPos(
      $from.node(parentDepth),
      parentStart,
      idx - 1,
    );
    const prevNode = $from.node(parentDepth).child(idx - 1);
    const prevPerm = resolveBlockPermissionAt(state, prevPos);
    const curPerm = resolveBlockPermissionAt(state, blockPos);
    if (!prevPerm.edit || !curPerm.delete) {
      return {
        blocked: true,
        event: {
          action: "merge",
          blockId:
            typeof prevNode.attrs?.id === "string" ? prevNode.attrs.id : null,
          blockType: prevNode.type.name,
          reason: "Cannot merge across readonly block boundary",
          requiredPermission: !prevPerm.edit ? "edit" : "delete",
          source: key,
        },
      };
    }
  }

  if (key === "Delete" && $from.parentOffset === $from.parent.content.size) {
    const parentDepth = $from.depth - 1;
    const parent = $from.node(parentDepth);
    const idx = $from.index(parentDepth);
    if (idx === parent.childCount - 1) {
      if (parentDepth >= 1 && parent.type.name === "section") {
        const secEnd = $from.after(parentDepth);
        if (secEnd < doc.content.size) {
          return {
            blocked: true,
            event: {
              action: "merge",
              blockId:
                typeof parent.attrs?.id === "string" ? parent.attrs.id : null,
              blockType: "section",
              reason: "Cannot merge across section boundary",
              requiredPermission: "delete",
              source: key,
            },
          };
        }
      }
      return { blocked: false };
    }
    const parentStart = parentDepth === 0 ? 0 : $from.start(parentDepth);
    const nextPos = childOffsetPos(parent, parentStart, idx + 1);
    const nextNode = parent.child(idx + 1);
    const nextPerm = resolveBlockPermissionAt(state, nextPos);
    if (!nextPerm.delete || !nextPerm.edit) {
      return {
        blocked: true,
        event: {
          action: "merge",
          blockId:
            typeof nextNode.attrs?.id === "string" ? nextNode.attrs.id : null,
          blockType: nextNode.type.name,
          reason: "Cannot merge with following readonly block",
          requiredPermission: !nextPerm.delete ? "delete" : "edit",
          source: key,
        },
      };
    }
  }

  return { blocked: false };
}

function collectTopLevelSections(
  doc: ProseMirrorNode,
): Map<string, { node: ProseMirrorNode; index: number }> {
  const map = new Map<string, { node: ProseMirrorNode; index: number }>();
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    if (child.type.name !== "section") continue;
    const id = typeof child.attrs?.id === "string" ? child.attrs.id : "";
    if (!id) continue;
    map.set(id, { node: child, index: i });
  }
  return map;
}

function diffSectionLifecycleEvents(
  oldDoc: ProseMirrorNode,
  newDoc: ProseMirrorNode,
  origin: SectionLifecycleEvent["origin"],
): SectionLifecycleEvent[] {
  const oldSections = collectTopLevelSections(oldDoc);
  const newSections = collectTopLevelSections(newDoc);
  const events: SectionLifecycleEvent[] = [];

  for (const [id, oldEntry] of oldSections) {
    const nextEntry = newSections.get(id);
    if (!nextEntry) {
      events.push({
        type: "deleted",
        sectionId: id,
        index: oldEntry.index,
        node: oldEntry.node.toJSON() as JSONContent,
        origin,
      });
    } else if (!oldEntry.node.eq(nextEntry.node)) {
      events.push({
        type: "updated",
        sectionId: id,
        index: nextEntry.index,
        node: nextEntry.node.toJSON() as JSONContent,
        previousNode: oldEntry.node.toJSON() as JSONContent,
        origin,
      });
    }
  }

  for (const [id, nextEntry] of newSections) {
    if (oldSections.has(id)) continue;
    events.push({
      type: "inserted",
      sectionId: id,
      index: nextEntry.index,
      node: nextEntry.node.toJSON() as JSONContent,
      origin,
    });
  }

  return events;
}

export function createBlockPermissionPlugin(
  options: BlockPermissionPluginOptions = {},
): Plugin<BlockPermissionPluginState> {
  const throttleMs = options.throttleMs ?? DEFAULT_THROTTLE_MS;
  const lastDeniedAt = new Map<string, number>();
  let nextCreatedSeq = 0;
  let consumedCreatedSeq = 0;
  const pendingCreatedByState = new WeakMap<
    BlockPermissionPluginState,
    ReadonlyArray<{ seq: number; event: BlockCreatedEvent }>
  >();
  let nextSectionSeq = 0;
  let consumedSectionSeq = 0;
  const pendingSectionByState = new WeakMap<
    BlockPermissionPluginState,
    ReadonlyArray<{ seq: number; event: SectionLifecycleEvent }>
  >();
  const hasSectionLifecycle = Boolean(
    options.onSectionInserted ||
    options.onSectionUpdated ||
    options.onSectionDeleted,
  );

  const emitDenied = (event: BlockPermissionDeniedEvent) => {
    if (!options.onPermissionDenied) return;
    const key = `${event.action}:${event.blockId ?? ""}:${event.requiredPermission}`;
    const now = Date.now();
    const prev = lastDeniedAt.get(key);
    if (prev !== undefined && throttleMs > 0 && now - prev < throttleMs) return;
    if (prev !== undefined) lastDeniedAt.delete(key);
    lastDeniedAt.set(key, now);
    if (lastDeniedAt.size > MAX_DENIED_CACHE_SIZE) {
      if (throttleMs > 0) {
        for (const [k, ts] of lastDeniedAt) {
          if (now - ts >= throttleMs) lastDeniedAt.delete(k);
        }
      }
      while (lastDeniedAt.size > MAX_DENIED_CACHE_SIZE) {
        const oldestKey = lastDeniedAt.keys().next().value;
        if (oldestKey === undefined) break;
        lastDeniedAt.delete(oldestKey);
      }
    }
    options.onPermissionDenied(event);
  };

  let modALastScopeKey: string | null = null;

  return new Plugin<BlockPermissionPluginState>({
    key: blockPermissionPluginKey,
    state: {
      init(_config, instance) {
        const config = options.config ?? {};
        const sessionCreatedRootIds = new Set<string>();
        const { docDefault, rootInsertChild, permissions } = computePermissions(
          instance.doc,
          config,
          sessionCreatedRootIds,
        );
        const { decorations, hasReadonlyBlocks } = buildReadonlyDecorations(
          instance.doc,
          config,
          permissions,
          docDefault,
          rootInsertChild,
          sessionCreatedRootIds,
        );
        return {
          config,
          structureConstraint: options.structureConstraint,
          docDefault,
          rootInsertChild,
          permissions,
          sessionCreatedRootIds,
          permissionVersion: 0,
          decorations,
          hasReadonlyBlocks,
          lastCreatedEvents: [],
        };
      },
      apply(tr, value, oldState, newState) {
        const setConfigMeta = tr.getMeta(SET_CONFIG_META) as
          | {
              config: BlockPermissionConfig;
              hasConstraint: boolean;
              structureConstraint?: KdocStructureConstraint;
            }
          | undefined;
        const nextConfig = setConfigMeta ? setConfigMeta.config : value.config;
        const nextConstraint =
          setConfigMeta && setConfigMeta.hasConstraint
            ? setConfigMeta.structureConstraint
            : value.structureConstraint;

        const bypass = tr.getMeta(BLOCK_PERMISSION_BYPASS_META) as
          BlockPermissionBypassSource | undefined;
        const assignedSessionIds = tr.getMeta(
          BLOCK_PERMISSION_SESSION_IDS_META,
        ) as string[] | undefined;

        if (!tr.docChanged && !setConfigMeta && !assignedSessionIds) {
          return value;
        }

        const nextSessionIds = pruneSessionCreatedRootIds(
          newState.doc,
          nextConfig,
          value.sessionCreatedRootIds,
        );

        const createdEvents: BlockCreatedEvent[] = [];
        if (tr.docChanged && (!bypass || assignedSessionIds?.length)) {
          const oldIds = new Set(collectBlockEntries(oldState.doc).keys());
          const newEntries = collectBlockEntries(newState.doc);
          const origin: BlockCreatedEvent["origin"] = tr.getMeta("paste")
            ? "paste"
            : tr.getMeta("uiEvent") === "drop"
              ? "drop"
              : bypass === "system"
                ? "system"
                : "user";

          for (const [id, entry] of newEntries) {
            if (oldIds.has(id)) continue;
            if (
              assignedSessionIds &&
              assignedSessionIds.length > 0 &&
              !assignedSessionIds.includes(id)
            ) {
              continue;
            }
            if (bypass && !assignedSessionIds?.includes(id)) continue;
            if (
              entry.parentId === null &&
              !hasExplicitOverride(
                nextConfig,
                id,
                entry.node.type.name,
                0,
                null,
                [],
              )
            ) {
              nextSessionIds.add(id);
            }
            createdEvents.push({
              blockId: id,
              nodeType: entry.node.type.name,
              parentId: entry.parentId,
              index: entry.index,
              origin,
            });
          }
        }

        const { docDefault, rootInsertChild, permissions } = computePermissions(
          newState.doc,
          nextConfig,
          nextSessionIds,
        );
        const changedBits = hasEffectivePermissionDiff(
          value,
          docDefault,
          rootInsertChild,
          permissions,
        );
        const nextVersion = changedBits
          ? value.permissionVersion + 1
          : value.permissionVersion;

        const shouldRebuildDecos = tr.docChanged || changedBits;
        const decoResult = shouldRebuildDecos
          ? buildReadonlyDecorations(
              newState.doc,
              nextConfig,
              permissions,
              docDefault,
              rootInsertChild,
              nextSessionIds,
            )
          : {
              decorations: value.decorations,
              hasReadonlyBlocks: value.hasReadonlyBlocks,
            };

        const prevPending = options.onBlockCreated
          ? (pendingCreatedByState.get(value) ?? []).filter(
              (item) => item.seq > consumedCreatedSeq,
            )
          : [];
        const nextPending = options.onBlockCreated
          ? [
              ...prevPending,
              ...createdEvents.map((event) => ({
                seq: ++nextCreatedSeq,
                event,
              })),
            ]
          : [];
        const nextState: BlockPermissionPluginState = {
          config: nextConfig,
          structureConstraint: nextConstraint,
          docDefault,
          rootInsertChild,
          permissions,
          sessionCreatedRootIds: nextSessionIds,
          permissionVersion: nextVersion,
          decorations: decoResult.decorations,
          hasReadonlyBlocks: decoResult.hasReadonlyBlocks,
          lastCreatedEvents: options.onBlockCreated
            ? nextPending.map((item) => item.event)
            : createdEvents,
        };
        if (options.onBlockCreated && nextPending.length > 0) {
          pendingCreatedByState.set(nextState, nextPending);
        }
        if (hasSectionLifecycle) {
          const prevSectionPending = (
            pendingSectionByState.get(value) ?? []
          ).filter((item) => item.seq > consumedSectionSeq);
          const sectionEvents = tr.docChanged
            ? diffSectionLifecycleEvents(
                oldState.doc,
                newState.doc,
                bypass === "host" || bypass === "remote" || bypass === "system"
                  ? bypass
                  : tr.getMeta("paste")
                    ? "paste"
                    : tr.getMeta("uiEvent") === "drop"
                      ? "drop"
                      : "user",
              )
            : [];
          const nextSectionPending = [
            ...prevSectionPending,
            ...sectionEvents.map((event) => ({
              seq: ++nextSectionSeq,
              event,
            })),
          ];
          if (nextSectionPending.length > 0) {
            pendingSectionByState.set(nextState, nextSectionPending);
          }
        }
        return nextState;
      },
    },
    filterTransaction(tr, state) {
      if (!tr.docChanged) return true;
      const bypass = tr.getMeta(BLOCK_PERMISSION_BYPASS_META) as
        BlockPermissionBypassSource | undefined;
      if (bypass === "host" || bypass === "remote" || bypass === "system") {
        return true;
      }
      const ps = pluginStateOrDefault(state);
      const denied = checkTransactionSteps(tr, state, ps);
      if (denied) {
        emitDenied(denied);
        return false;
      }
      return true;
    },
    view(view) {
      // Tiptap initializes EditorView before reconfiguring plugins in a second phase;
      // notify NodeViews constructed during phase 1 when readonly blocks exist.
      queueMicrotask(() => {
        if (view.isDestroyed) return;
        const ps = blockPermissionPluginKey.getState(view.state);
        if (!ps?.hasReadonlyBlocks) return;
        const listeners = permissionSyncListeners.get(view);
        if (!listeners) return;
        for (const listener of listeners) {
          listener();
        }
      });
      return {
        update(view, prevState) {
          const prevPs = blockPermissionPluginKey.getState(prevState);
          const nextPs = blockPermissionPluginKey.getState(view.state);
          if (!nextPs || nextPs === prevPs) return;
          if (
            !prevPs ||
            nextPs.permissionVersion !== prevPs.permissionVersion
          ) {
            const listeners = permissionSyncListeners.get(view);
            if (listeners) {
              for (const listener of listeners) {
                listener();
              }
            }
          }
          if (options.onBlockCreated) {
            const pending = pendingCreatedByState.get(nextPs);
            const fresh = pending
              ? pending.filter((item) => item.seq > consumedCreatedSeq)
              : [];
            if (fresh.length > 0) {
              consumedCreatedSeq = fresh[fresh.length - 1].seq;
              options.onBlockCreated(fresh.map((item) => item.event));
            }
          }
          if (hasSectionLifecycle) {
            const pending = pendingSectionByState.get(nextPs);
            const fresh = pending
              ? pending.filter((item) => item.seq > consumedSectionSeq)
              : [];
            if (fresh.length > 0) {
              consumedSectionSeq = fresh[fresh.length - 1].seq;
              for (const { event } of fresh) {
                if (event.type === "inserted") {
                  options.onSectionInserted?.(event);
                } else if (event.type === "updated") {
                  options.onSectionUpdated?.(event);
                } else if (event.type === "deleted") {
                  options.onSectionDeleted?.(event);
                }
              }
            }
          }
        },
      };
    },
    props: {
      decorations(state) {
        return (
          blockPermissionPluginKey.getState(state)?.decorations ??
          DecorationSet.empty
        );
      },
      handleKeyDown(view, event) {
        const ps = blockPermissionPluginKey.getState(view.state);
        if (!ps) return false;

        // 1. Mod-a 分层全选：文档含只读块时首次选中当前可写块/section 内部，二次全选整篇
        const isModA =
          (event.metaKey || event.ctrlKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "a";
        if (isModA && ps.hasReadonlyBlocks) {
          const scope = findEnclosingEditableScope(view.state);
          if (scope) {
            const { selection } = view.state;
            const scopeKey = `${scope.from}:${scope.to}`;
            const alreadySelectedScope =
              selection.from === scope.from && selection.to === scope.to;
            if (!alreadySelectedScope && modALastScopeKey !== scopeKey) {
              event.preventDefault();
              modALastScopeKey = scopeKey;
              view.dispatch(
                view.state.tr
                  .setSelection(
                    TextSelection.create(view.state.doc, scope.from, scope.to),
                  )
                  .setMeta(MOD_A_EXPAND_META, true),
              );
              return true;
            }
            if (alreadySelectedScope || modALastScopeKey === scopeKey) {
              event.preventDefault();
              modALastScopeKey = null;
              view.dispatch(
                view.state.tr
                  .setSelection(new AllSelection(view.state.doc))
                  .setMeta(MOD_A_EXPAND_META, true),
              );
              return true;
            }
          }
          modALastScopeKey = null;
          return false;
        }
        if (modALastScopeKey !== null) modALastScopeKey = null;

        // 2. 边界 Backspace / Delete 防跨只读或 section 边界误合并
        if (event.key === "Backspace" || event.key === "Delete") {
          const check = isBoundaryCrossReadonlyKey(view.state, event.key);
          if (check.blocked) {
            event.preventDefault();
            emitDenied(check.event);
            return true;
          }
        }

        // 3. 拦截对只读节点的直接 NodeSelection 退格/删除
        if (
          (event.key === "Backspace" || event.key === "Delete") &&
          view.state.selection instanceof NodeSelection
        ) {
          const selPos = view.state.selection.from;
          if (!canDeleteBlockAt(view.state, selPos)) {
            const node = view.state.selection.node;
            event.preventDefault();
            emitDenied({
              action: "delete",
              blockId:
                typeof node.attrs?.id === "string" ? node.attrs.id : null,
              blockType: node.type.name,
              reason: "Deleting protected selected block is forbidden",
              requiredPermission: "delete",
              source: event.key,
            });
            return true;
          }
        }

        return false;
      },
    },
  });
}
