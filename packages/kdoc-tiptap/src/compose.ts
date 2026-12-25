import {
  validateKdocDocument,
  type KDocDocument,
  type KDocNode,
} from "./index.ts";
import {
  resolveBlockPermissions,
  validateBlockPermissionChanges,
  type BlockPermissionBits,
  type BlockPermissionConfig,
  type BlockPermissionOverride,
  type KdocStructureConstraint,
  type KdocStructureInsertContext,
  type KdocStructureViolation,
  type PermissionViolation,
} from "./permissions.ts";

const KDOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const INLINE_HOST_BLOCK_TYPES = new Set(["paragraph", "heading", "codeBlock"]);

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
  /** 仅针对标题节点记录原始层级，确保发生 clamp(1..6) 后拆解仍无损还原。 */
  originalHeadingLevel?: number;
}

export interface ComposeSourceMeta {
  sourceId: string;
  documentId: string;
  revision?: number;
  readOnly: boolean;
  headingOffset: number;
  allowCrossBoundaryMove: boolean;
  headerBlockId?: string;
  rootBlockIds: string[];
}

export interface ComposeSourceMap {
  version: 1;
  sources: ReadonlyArray<ComposeSourceMeta>;
  /** compositeBlockId -> 原始归属映射 */
  byCompositeId: Readonly<Record<string, ComposeSourceMappingEntry>>;
  /** `${sourceId}::${originalBlockId}` -> compositeBlockId */
  bySourceKey: Readonly<Record<string, string>>;
}

export interface ComposeKdocOptions {
  boundaryInsertPolicy?: "previous" | "next" | "reject";
}

export interface ComposeKdocResult {
  document: KDocDocument;
  sourceMap: ComposeSourceMap;
  permissionPolicy: BlockPermissionConfig;
  structureConstraint: KdocStructureConstraint;
}

export interface DecomposeSourceResult {
  sourceId: string;
  documentId: string;
  revision?: number;
  document: KDocDocument;
  changed: boolean;
  insertedBlockIds: string[];
  violations: PermissionViolation[];
}

export interface DecomposeKdocOptions {
  attachTo?: "previous" | "next" | "reject";
  validateWithPolicy?: Readonly<Record<string, BlockPermissionConfig>>;
  baseDocuments?: Readonly<Record<string, KDocDocument>>;
}

export interface DecomposeKdocResult {
  ok: boolean;
  sources: DecomposeSourceResult[];
  unassignedBlockIds: string[];
  violations: PermissionViolation[];
}

function clampHeadingLevel(level: number): number {
  if (!Number.isFinite(level)) return 2;
  return Math.max(1, Math.min(6, Math.trunc(level)));
}

function normalizeHeadingOffset(offset: number | undefined): number {
  if (typeof offset !== "number" || !Number.isFinite(offset)) return 0;
  return Math.trunc(offset);
}

/** 零依赖确定性短哈希（双 32-bit FNV-1a，输出 16 位十六进制字符串）。 */
function fnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

function sanitizeIdPart(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "blk";
}

function allocateCompositeId(
  originalId: string,
  sourceId: string,
  usedIds: Set<string>,
): string {
  if (KDOC_ID_RE.test(originalId) && !usedIds.has(originalId)) {
    usedIds.add(originalId);
    return originalId;
  }

  let base = `${sanitizeIdPart(sourceId)}__${sanitizeIdPart(originalId)}`;
  if (!/^[A-Za-z0-9]/.test(base)) {
    base = `b_${base}`;
  }
  if (base.length <= 128 && KDOC_ID_RE.test(base) && !usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }

  const hash = fnv1a64Hex(`${sourceId}::${originalId}`);
  const maxPrefixLen = 128 - 1 - hash.length;
  const prefix = base.slice(0, maxPrefixLen).replace(/[_-]+$/, "") || "b";
  let candidate = `${prefix}_${hash}`;
  if (!/^[A-Za-z0-9]/.test(candidate)) {
    candidate = `b_${candidate}`.slice(0, 128);
  }
  let attempt = 2;
  while (usedIds.has(candidate)) {
    const suffix = `_${hash}_${attempt}`;
    const trimmed =
      base.slice(0, Math.max(1, 128 - suffix.length)).replace(/[_-]+$/, "") ||
      "b";
    candidate = `${trimmed}${suffix}`;
    attempt += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function cloneNodeWithTransform(
  node: KDocNode,
  visit: (cloned: KDocNode, original: KDocNode) => KDocNode,
): KDocNode {
  const cloned: KDocNode = { ...node };
  if (node.attrs) {
    cloned.attrs = structuredClone(node.attrs);
  }
  if (node.marks) {
    cloned.marks = structuredClone(node.marks);
  }
  if (Array.isArray(node.content)) {
    cloned.content = node.content.map((child) =>
      cloneNodeWithTransform(child, visit),
    );
  }
  return visit(cloned, node);
}

function readNodeType(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const rec = node as { type?: unknown };
  if (typeof rec.type === "string") return rec.type;
  if (rec.type && typeof rec.type === "object") {
    const name = (rec.type as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

function readNodeId(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const rec = node as { id?: unknown; attrs?: unknown };
  if (typeof rec.id === "string" && rec.id.length > 0) return rec.id;
  if (rec.attrs && typeof rec.attrs === "object") {
    const attrId = (rec.attrs as { id?: unknown }).id;
    if (typeof attrId === "string" && attrId.length > 0) return attrId;
  }
  return null;
}

function readNodeChildren(node: unknown): unknown[] {
  if (!node || typeof node !== "object") return [];
  const rec = node as {
    content?: unknown;
    childCount?: unknown;
    child?: (i: number) => unknown;
  };
  if (Array.isArray(rec.content)) return rec.content;
  if (typeof rec.childCount === "number" && typeof rec.child === "function") {
    const out: unknown[] = [];
    for (let i = 0; i < rec.childCount; i += 1) {
      out.push(rec.child(i));
    }
    return out;
  }
  if (rec.content && typeof rec.content === "object") {
    const pmFragment = rec.content as {
      childCount?: unknown;
      child?: (i: number) => unknown;
    };
    if (
      typeof pmFragment.childCount === "number" &&
      typeof pmFragment.child === "function"
    ) {
      const out: unknown[] = [];
      for (let i = 0; i < pmFragment.childCount; i += 1) {
        out.push(pmFragment.child(i));
      }
      return out;
    }
  }
  return [];
}

function readNodeSourceId(
  node: unknown,
  byCompositeId: Readonly<Record<string, ComposeSourceMappingEntry>>,
): string | null {
  const id = readNodeId(node);
  if (!id) return null;
  return byCompositeId[id]?.sourceId ?? null;
}

function setOwnEntry<T>(
  record: Record<string, T>,
  key: string,
  value: T,
): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys
      .filter((key) => obj[key] !== undefined)
      .map((key) => JSON.stringify(key) + ":" + canonicalJson(obj[key]))
      .join(",") +
    "}"
  );
}

function createComposeStructureConstraint(
  sourceMap: ComposeSourceMap,
  boundaryInsertPolicy: "previous" | "next" | "reject" | undefined,
): KdocStructureConstraint {
  const sourceById = new Map<string, ComposeSourceMeta>();
  for (const meta of sourceMap.sources) {
    sourceById.set(meta.sourceId, meta);
  }
  const { byCompositeId } = sourceMap;

  const isSourceReadOnly = (sourceId: string): boolean =>
    sourceById.get(sourceId)?.readOnly ?? true;

  const isCrossBoundaryBlocked = (sourceId: string): boolean =>
    !(sourceById.get(sourceId)?.allowCrossBoundaryMove ?? false);

  return {
    canInsertAt(ctx: KdocStructureInsertContext) {
      const parentType = ctx.parentType;
      const candidateSourceId = readNodeSourceId(
        ctx.candidateNode,
        byCompositeId,
      );

      if (parentType === "doc" || parentType === "document") {
        const topChildren = readNodeChildren(ctx.doc);
        const clampedIndex = Math.max(
          0,
          Math.min(topChildren.length, ctx.index),
        );
        const leftSourceId =
          clampedIndex > 0
            ? readNodeSourceId(topChildren[clampedIndex - 1], byCompositeId)
            : null;
        const rightSourceId =
          clampedIndex < topChildren.length
            ? readNodeSourceId(topChildren[clampedIndex], byCompositeId)
            : null;

        if (candidateSourceId && isCrossBoundaryBlocked(candidateSourceId)) {
          const matchesLeft = leftSourceId === candidateSourceId;
          const matchesRight = rightSourceId === candidateSourceId;
          if (!matchesLeft && !matchesRight) {
            return {
              allowed: false,
              code: "cross_boundary_move_forbidden",
              reason: `Block from source '${candidateSourceId}' cannot cross source boundaries`,
            };
          }
          if (
            (leftSourceId && leftSourceId !== candidateSourceId) ||
            (rightSourceId && rightSourceId !== candidateSourceId)
          ) {
            // 仅当紧贴同源另一侧且另一侧为不同源时允许放在源自身边界内；
            // 若两侧均存在且不同，检查目标是否落入外源区域。
            if (
              leftSourceId &&
              rightSourceId &&
              leftSourceId !== rightSourceId
            ) {
              return matchesLeft || matchesRight
                ? true
                : {
                    allowed: false,
                    code: "cross_boundary_move_forbidden",
                    reason: `Block from source '${candidateSourceId}' cannot cross source boundaries`,
                  };
            }
          }
          return true;
        }

        if (leftSourceId && rightSourceId && leftSourceId === rightSourceId) {
          if (isSourceReadOnly(leftSourceId)) {
            return {
              allowed: false,
              code: "readonly_source_insert_forbidden",
              reason: `Source '${leftSourceId}' is read-only`,
            };
          }
          return true;
        }

        // 两源交界处或文档最外侧
        if (boundaryInsertPolicy === "reject") {
          return {
            allowed: false,
            code: "boundary_insert_forbidden",
            reason: "Inserting at source boundary is rejected",
          };
        }
        if (boundaryInsertPolicy === "previous") {
          if (!leftSourceId || isSourceReadOnly(leftSourceId)) {
            return {
              allowed: false,
              code: "boundary_insert_forbidden",
              reason: "Previous source does not accept boundary insertion",
            };
          }
          return true;
        }
        if (boundaryInsertPolicy === "next") {
          if (!rightSourceId || isSourceReadOnly(rightSourceId)) {
            return {
              allowed: false,
              code: "boundary_insert_forbidden",
              reason: "Next source does not accept boundary insertion",
            };
          }
          return true;
        }

        const prevWritable = leftSourceId
          ? !isSourceReadOnly(leftSourceId)
          : false;
        const nextWritable = rightSourceId
          ? !isSourceReadOnly(rightSourceId)
          : false;
        if (!prevWritable && !nextWritable) {
          return {
            allowed: false,
            code: "boundary_insert_forbidden",
            reason: "Adjacent sources are read-only",
          };
        }
        return true;
      }

      // 非顶层容器插入
      const parentEntry = ctx.parentId
        ? byCompositeId[ctx.parentId]
        : undefined;
      if (parentEntry) {
        if (parentEntry.readOnly || parentEntry.isSyntheticHeader) {
          return {
            allowed: false,
            code: "readonly_source_insert_forbidden",
            reason: `Container '${ctx.parentId}' belongs to a read-only source or synthetic header`,
          };
        }
        if (
          candidateSourceId &&
          candidateSourceId !== parentEntry.sourceId &&
          (isCrossBoundaryBlocked(candidateSourceId) ||
            isCrossBoundaryBlocked(parentEntry.sourceId))
        ) {
          return {
            allowed: false,
            code: "cross_boundary_move_forbidden",
            reason: `Cannot move or merge block from '${candidateSourceId}' into '${parentEntry.sourceId}'`,
          };
        }
      }
      return true;
    },

    validateStructure(doc: unknown): KdocStructureViolation[] {
      const violations: KdocStructureViolation[] = [];
      const topChildren = readNodeChildren(doc);

      // 1. 检查全树：合成头错位 + 非顶层跨源归属冲突
      const walkSubtree = (
        node: unknown,
        path: string,
        ancestorSourceIds: readonly string[],
        depth: number,
        syntheticHeaderRootId: string | null,
      ) => {
        const type = readNodeType(node);
        const id = readNodeId(node);
        const entry = id ? byCompositeId[id] : undefined;

        let nextSyntheticHeaderRootId = syntheticHeaderRootId;
        if (entry) {
          const expectedHeaderRootId = sourceById.get(
            entry.sourceId,
          )?.headerBlockId;
          if (entry.isSyntheticHeader) {
            const isHeaderRoot =
              expectedHeaderRootId !== undefined && id === expectedHeaderRootId;
            if (isHeaderRoot) {
              if (depth > 0) {
                violations.push({
                  code: "synthetic_header_misplaced",
                  blockId: id,
                  path,
                  message: `Synthetic header '${id}' must remain at the document top level`,
                });
              } else {
                nextSyntheticHeaderRootId = id;
              }
            } else if (syntheticHeaderRootId !== expectedHeaderRootId) {
              violations.push({
                code: "synthetic_header_misplaced",
                blockId: id,
                path,
                message: `Synthetic header child '${id}' must remain inside '${expectedHeaderRootId ?? "header"}'`,
              });
            }
          }
          for (const ancSourceId of ancestorSourceIds) {
            if (
              ancSourceId !== entry.sourceId &&
              (isCrossBoundaryBlocked(entry.sourceId) ||
                isCrossBoundaryBlocked(ancSourceId))
            ) {
              violations.push({
                code: "cross_boundary_move_forbidden",
                blockId: id,
                path,
                message: `Block '${id}' from source '${entry.sourceId}' cannot be nested under source '${ancSourceId}'`,
              });
              break;
            }
          }
        }

        if (INLINE_HOST_BLOCK_TYPES.has(type)) return;
        const nextAncestors = entry
          ? [...ancestorSourceIds, entry.sourceId]
          : ancestorSourceIds;
        const children = readNodeChildren(node);
        children.forEach((child, idx) =>
          walkSubtree(
            child,
            `${path}/content/${idx}`,
            nextAncestors,
            depth + 1,
            nextSyntheticHeaderRootId,
          ),
        );
      };

      topChildren.forEach((child, idx) =>
        walkSubtree(child, `/content/${idx}`, [], 0, null),
      );

      // 2. 检查顶层源区间是否交错（跨源拖拽搬移）
      const seenRange = new Map<string, { first: number; last: number }>();
      const topSourceIds: (string | null)[] = topChildren.map((child) =>
        readNodeSourceId(child, byCompositeId),
      );

      topSourceIds.forEach((sourceId, idx) => {
        if (!sourceId) return;
        const current = seenRange.get(sourceId);
        if (!current) {
          seenRange.set(sourceId, { first: idx, last: idx });
        } else {
          current.last = idx;
        }
      });

      for (const [sourceId, range] of seenRange.entries()) {
        if (!isCrossBoundaryBlocked(sourceId)) continue;
        for (let i = range.first; i <= range.last; i += 1) {
          const otherSourceId = topSourceIds[i];
          if (otherSourceId && otherSourceId !== sourceId) {
            const offendingId = readNodeId(topChildren[i]);
            violations.push({
              code: "cross_boundary_move_forbidden",
              blockId: offendingId,
              path: `/content/${i}`,
              message: `Source '${sourceId}' blocks cannot be interleaved with source '${otherSourceId}'`,
            });
          }
        }
      }

      // 3. 若显式开启 boundaryInsertPolicy: "reject"，拒绝出现在跨源交界处或最外侧的未知新块
      if (boundaryInsertPolicy === "reject") {
        for (let i = 0; i < topChildren.length; i += 1) {
          if (topSourceIds[i] !== null) continue;
          let leftSource: string | null = null;
          for (let l = i - 1; l >= 0; l -= 1) {
            if (topSourceIds[l]) {
              leftSource = topSourceIds[l];
              break;
            }
          }
          let rightSource: string | null = null;
          for (let r = i + 1; r < topSourceIds.length; r += 1) {
            if (topSourceIds[r]) {
              rightSource = topSourceIds[r];
              break;
            }
          }
          if (!leftSource || !rightSource || leftSource !== rightSource) {
            violations.push({
              code: "boundary_insert_forbidden",
              blockId: readNodeId(topChildren[i]),
              path: `/content/${i}`,
              message:
                "New top-level block is not allowed at a source boundary",
            });
          }
        }
      }

      return violations;
    },
  };
}

/**
 * 将多篇独立 KDoc 文档复合组装为单篇顶层平铺 `section` / `block` 的复合文档，
 * 同时生成确定性防冲突双向 `sourceMap`、合成权限策略与跨源结构约束。
 */
export function composeKdocDocuments(
  sources: readonly ComposeSourceInput[],
  options?: ComposeKdocOptions,
): ComposeKdocResult {
  const usedIds = new Set<string>();
  const seenSourceIds = new Set<string>();
  const byCompositeId: Record<string, ComposeSourceMappingEntry> = {};
  const bySourceKey: Record<string, string> = {};
  const sourceMetas: ComposeSourceMeta[] = [];
  const compositeContent: KDocNode[] = [];
  const mergedBlocks: Record<string, BlockPermissionOverride> = {};

  const boundaryInsertPolicy = options?.boundaryInsertPolicy;
  let allReadOnly = sources.length > 0;

  for (const source of sources) {
    if (!source.sourceId || typeof source.sourceId !== "string") {
      throw new Error("Compose source must specify a non-empty sourceId");
    }
    if (seenSourceIds.has(source.sourceId)) {
      throw new Error(
        `Duplicate sourceId in compose input: '${source.sourceId}'`,
      );
    }
    seenSourceIds.add(source.sourceId);

    const validated = validateKdocDocument(source.document);
    if (!validated.ok) {
      throw new Error(
        `Invalid KDoc document for source '${source.sourceId}': ${validated.issues[0]?.message ?? "schema error"}`,
      );
    }

    const effectiveReadOnly =
      source.readOnly === true || source.revision !== undefined;
    if (!effectiveReadOnly) {
      allReadOnly = false;
    }

    const headingOffset = normalizeHeadingOffset(source.headingOffset);
    const allowCrossBoundaryMove = source.allowCrossBoundaryMove === true;
    const sourceResolvedPerms: Record<string, BlockPermissionBits> =
      effectiveReadOnly
        ? {}
        : resolveBlockPermissions(validated.value, source.blockPermissions);

    let headerBlockId: string | undefined;
    if (source.headerSection) {
      if (source.headerSection.type !== "section") {
        throw new Error(
          `headerSection for source '${source.sourceId}' must be a 'section' node`,
        );
      }
      if (
        !source.headerSection.id ||
        !Array.isArray(source.headerSection.content) ||
        source.headerSection.content.length === 0
      ) {
        throw new Error(
          `headerSection for source '${source.sourceId}' must have an id and non-empty content`,
        );
      }
      const transformedHeader = cloneNodeWithTransform(
        source.headerSection,
        (cloned, original) => {
          if (original.id) {
            const compositeId = allocateCompositeId(
              original.id,
              source.sourceId,
              usedIds,
            );
            cloned.id = compositeId;
            setOwnEntry(byCompositeId, compositeId, {
              sourceId: source.sourceId,
              documentId: source.documentId,
              originalBlockId: original.id,
              ...(source.revision !== undefined
                ? { revision: source.revision }
                : {}),
              headingOffset: 0,
              isSyntheticHeader: true,
              readOnly: true,
            });
            setOwnEntry(
              bySourceKey,
              `${source.sourceId}::${original.id}`,
              compositeId,
            );
            setOwnEntry(mergedBlocks, compositeId, "readonly");
          }
          return cloned;
        },
      );
      headerBlockId = transformedHeader.id;
      compositeContent.push(transformedHeader);
    }

    const rootBlockIds: string[] = [];
    for (const topNode of validated.value.content) {
      const transformedTop = cloneNodeWithTransform(
        topNode,
        (cloned, original) => {
          let originalHeadingLevel: number | undefined;
          if (original.type === "heading") {
            const rawLevel =
              typeof original.attrs?.level === "number"
                ? original.attrs.level
                : 2;
            originalHeadingLevel = clampHeadingLevel(rawLevel);
            if (headingOffset !== 0) {
              cloned.attrs = {
                ...(cloned.attrs ?? {}),
                level: clampHeadingLevel(originalHeadingLevel + headingOffset),
              };
            }
          }

          if (original.id) {
            const compositeId = allocateCompositeId(
              original.id,
              source.sourceId,
              usedIds,
            );
            cloned.id = compositeId;
            const entry: ComposeSourceMappingEntry = {
              sourceId: source.sourceId,
              documentId: source.documentId,
              originalBlockId: original.id,
              ...(source.revision !== undefined
                ? { revision: source.revision }
                : {}),
              headingOffset,
              readOnly: effectiveReadOnly,
              ...(originalHeadingLevel !== undefined
                ? { originalHeadingLevel }
                : {}),
            };
            setOwnEntry(byCompositeId, compositeId, entry);
            setOwnEntry(
              bySourceKey,
              `${source.sourceId}::${original.id}`,
              compositeId,
            );

            if (effectiveReadOnly) {
              setOwnEntry(mergedBlocks, compositeId, "readonly");
            } else {
              const effectivePerm = sourceResolvedPerms[original.id];
              if (effectivePerm) {
                setOwnEntry(mergedBlocks, compositeId, { ...effectivePerm });
              }
            }
          }
          return cloned;
        },
      );
      if (transformedTop.id) {
        rootBlockIds.push(transformedTop.id);
      }
      compositeContent.push(transformedTop);
    }

    sourceMetas.push({
      sourceId: source.sourceId,
      documentId: source.documentId,
      ...(source.revision !== undefined ? { revision: source.revision } : {}),
      readOnly: effectiveReadOnly,
      headingOffset,
      allowCrossBoundaryMove,
      ...(headerBlockId !== undefined ? { headerBlockId } : {}),
      rootBlockIds,
    });
  }

  const document: KDocDocument = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: compositeContent,
  };

  const sourceMap: ComposeSourceMap = {
    version: 1,
    sources: sourceMetas,
    byCompositeId,
    bySourceKey,
  };

  const permissionPolicy: BlockPermissionConfig = allReadOnly
    ? {
        defaultPermission: "readonly",
        documentRoot: { insertChild: false },
        blocks: mergedBlocks,
      }
    : {
        defaultPermission: "editable",
        documentRoot: { insertChild: true },
        blocks: mergedBlocks,
      };

  const structureConstraint = createComposeStructureConstraint(
    sourceMap,
    boundaryInsertPolicy,
  );

  return {
    document,
    sourceMap,
    permissionPolicy,
    structureConstraint,
  };
}

function sourceBoundaryAllowsInsert(
  sourceMeta: ComposeSourceMeta,
  side: "before" | "after",
  options: DecomposeKdocOptions | undefined,
): boolean {
  if (sourceMeta.readOnly) return false;
  const policy =
    options?.validateWithPolicy?.[sourceMeta.sourceId] ??
    options?.validateWithPolicy?.[sourceMeta.documentId];
  if (!policy) return true;

  const baseDoc =
    options?.baseDocuments?.[sourceMeta.sourceId] ??
    options?.baseDocuments?.[sourceMeta.documentId];
  const rootDefaultInsertChild =
    policy.documentRoot?.insertChild ??
    (policy.defaultPermission === "readonly"
      ? false
      : typeof policy.defaultPermission === "object" &&
          policy.defaultPermission !== null &&
          typeof policy.defaultPermission.insertChild === "boolean"
        ? policy.defaultPermission.insertChild
        : true);
  if (!rootDefaultInsertChild) return false;

  if (baseDoc && baseDoc.content.length > 0) {
    const resolved = resolveBlockPermissions(baseDoc, policy);
    const anchor =
      side === "after"
        ? baseDoc.content[baseDoc.content.length - 1]
        : baseDoc.content[0];
    if (anchor?.id && resolved[anchor.id]) {
      return side === "after"
        ? resolved[anchor.id].insertAfter
        : resolved[anchor.id].insertBefore;
    }
  }
  return true;
}

/**
 * 将编辑后的复合文档按 `sourceMap` 拆解还原回各源文档：
 * 剔除合成头部、还原原始 `blockId` 与 `headingOffset`、归属内部与边界新增块，
 * 并可串联 `validateBlockPermissionChanges` 输出逐源防篡改校验报告。
 */
export function decomposeKdocDocument(
  editedCompositeDoc: KDocDocument,
  sourceMap: ComposeSourceMap,
  options?: DecomposeKdocOptions,
): DecomposeKdocResult {
  const checked = validateKdocDocument(editedCompositeDoc);
  if (!checked.ok) {
    const violations: PermissionViolation[] = checked.issues.map((issue) => ({
      blockId: null,
      code: issue.code,
      path: issue.path,
      message: issue.message,
    }));
    return {
      ok: false,
      sources: [],
      unassignedBlockIds: [],
      violations,
    };
  }

  const validDoc = checked.value;
  const { byCompositeId } = sourceMap;
  const sourceMetaById = new Map<string, ComposeSourceMeta>();
  const sourceBuckets = new Map<
    string,
    {
      meta: ComposeSourceMeta;
      nodes: KDocNode[];
      insertedBlockIds: string[];
      violations: PermissionViolation[];
      usedRestoredIds: Set<string>;
    }
  >();

  for (const meta of sourceMap.sources) {
    sourceMetaById.set(meta.sourceId, meta);
    sourceBuckets.set(meta.sourceId, {
      meta,
      nodes: [],
      insertedBlockIds: [],
      violations: [],
      usedRestoredIds: new Set<string>(),
    });
  }

  const topNodes = validDoc.content;
  const topOwnerIds: (string | null)[] = topNodes.map((node) =>
    node.id ? (byCompositeId[node.id]?.sourceId ?? null) : null,
  );

  const unassignedBlockIds: string[] = [];
  const globalViolations: PermissionViolation[] = [];

  const restoreSubtree = (
    node: KDocNode,
    ownerSourceId: string,
    ownerHeadingOffset: number,
    path: string,
  ): KDocNode => {
    const bucket = sourceBuckets.get(ownerSourceId)!;
    const entry = node.id ? byCompositeId[node.id] : undefined;

    let restoredId = node.id;
    if (entry) {
      if (entry.sourceId !== ownerSourceId) {
        const violation: PermissionViolation = {
          blockId: node.id ?? null,
          code: "cross_boundary_move_forbidden",
          path,
          message: `Block '${node.id}' from source '${entry.sourceId}' cannot be moved into source '${ownerSourceId}'`,
        };
        bucket.violations.push(violation);
        globalViolations.push(violation);
      }
      restoredId = entry.originalBlockId;
    } else if (node.id) {
      if (!bucket.insertedBlockIds.includes(node.id)) {
        bucket.insertedBlockIds.push(node.id);
      }
    }

    if (restoredId && bucket.usedRestoredIds.has(restoredId) && node.id) {
      restoredId = node.id;
    }
    if (restoredId) {
      bucket.usedRestoredIds.add(restoredId);
    }

    const restored: KDocNode = { ...node };
    if (restoredId !== undefined) restored.id = restoredId;
    if (node.attrs) restored.attrs = structuredClone(node.attrs);
    if (node.marks) restored.marks = structuredClone(node.marks);

    if (node.type === "heading") {
      if (entry?.originalHeadingLevel !== undefined) {
        restored.attrs = {
          ...(restored.attrs ?? {}),
          level: entry.originalHeadingLevel,
        };
      } else if (ownerHeadingOffset !== 0) {
        const currentLevel =
          typeof node.attrs?.level === "number" ? node.attrs.level : 2;
        restored.attrs = {
          ...(restored.attrs ?? {}),
          level: clampHeadingLevel(currentLevel - ownerHeadingOffset),
        };
      }
    }

    if (Array.isArray(node.content)) {
      restored.content = node.content.map((child, idx) =>
        restoreSubtree(
          child,
          ownerSourceId,
          ownerHeadingOffset,
          `${path}/content/${idx}`,
        ),
      );
    }
    return restored;
  };

  for (let i = 0; i < topNodes.length; i += 1) {
    const node = topNodes[i];
    const entry = node.id ? byCompositeId[node.id] : undefined;

    if (entry) {
      // 剔除合成头部，不写回任何源正文。
      if (entry.isSyntheticHeader) {
        continue;
      }
      const bucket = sourceBuckets.get(entry.sourceId);
      if (!bucket) {
        if (node.id) unassignedBlockIds.push(node.id);
        continue;
      }
      bucket.nodes.push(
        restoreSubtree(
          node,
          bucket.meta.sourceId,
          bucket.meta.headingOffset,
          `/content/${i}`,
        ),
      );
      continue;
    }

    // 新增顶层块：判断处于哪两源之间
    let prevSourceId: string | null = null;
    for (let l = i - 1; l >= 0; l -= 1) {
      if (topOwnerIds[l]) {
        prevSourceId = topOwnerIds[l];
        break;
      }
    }
    let nextSourceId: string | null = null;
    for (let r = i + 1; r < topOwnerIds.length; r += 1) {
      if (topOwnerIds[r]) {
        nextSourceId = topOwnerIds[r];
        break;
      }
    }

    let targetSourceId: string | null = null;
    if (prevSourceId && nextSourceId && prevSourceId === nextSourceId) {
      targetSourceId = prevSourceId;
    } else if (options?.attachTo === "previous") {
      targetSourceId = prevSourceId;
    } else if (options?.attachTo === "next") {
      targetSourceId = nextSourceId;
    } else if (options?.attachTo === "reject") {
      const id = node.id ?? `index-${i}`;
      unassignedBlockIds.push(id);
      globalViolations.push({
        blockId: node.id ?? null,
        code: "unassigned_boundary_block",
        path: `/content/${i}`,
        message: `New block '${id}' at source boundary was rejected by attachTo="reject"`,
      });
      continue;
    } else {
      // 缺省：优先归属允许 insertAfter 的前源或允许 insertBefore 的后源，均不明确时报错拒收。
      const prevMeta = prevSourceId
        ? sourceMetaById.get(prevSourceId)
        : undefined;
      const nextMeta = nextSourceId
        ? sourceMetaById.get(nextSourceId)
        : undefined;
      const prevAllows = prevMeta
        ? sourceBoundaryAllowsInsert(prevMeta, "after", options)
        : false;
      const nextAllows = nextMeta
        ? sourceBoundaryAllowsInsert(nextMeta, "before", options)
        : false;

      if (prevAllows && !nextAllows) {
        targetSourceId = prevSourceId;
      } else if (!prevAllows && nextAllows) {
        targetSourceId = nextSourceId;
      } else {
        const id = node.id ?? `index-${i}`;
        unassignedBlockIds.push(id);
        globalViolations.push({
          blockId: node.id ?? null,
          code: "ambiguous_boundary_block",
          path: `/content/${i}`,
          message: `New block '${id}' at source boundary has ambiguous ownership`,
        });
        continue;
      }
    }

    if (!targetSourceId) {
      const id = node.id ?? `index-${i}`;
      unassignedBlockIds.push(id);
      globalViolations.push({
        blockId: node.id ?? null,
        code: "unassigned_boundary_block",
        path: `/content/${i}`,
        message: `New block '${id}' could not be assigned to any source`,
      });
      continue;
    }

    const bucket = sourceBuckets.get(targetSourceId)!;
    bucket.nodes.push(
      restoreSubtree(
        node,
        bucket.meta.sourceId,
        bucket.meta.headingOffset,
        `/content/${i}`,
      ),
    );
  }

  const sources: DecomposeSourceResult[] = [];
  for (const meta of sourceMap.sources) {
    const bucket = sourceBuckets.get(meta.sourceId)!;
    const decomposedDoc: KDocDocument = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: bucket.nodes,
    };

    const baseDoc =
      options?.baseDocuments?.[meta.sourceId] ??
      options?.baseDocuments?.[meta.documentId];
    const explicitPolicy =
      options?.validateWithPolicy?.[meta.sourceId] ??
      options?.validateWithPolicy?.[meta.documentId];

    const changed = baseDoc
      ? canonicalJson(baseDoc) !== canonicalJson(decomposedDoc)
      : bucket.insertedBlockIds.length > 0;

    if (baseDoc && (explicitPolicy !== undefined || meta.readOnly)) {
      const effectivePolicy: BlockPermissionConfig = meta.readOnly
        ? {
            defaultPermission: "readonly",
            documentRoot: { insertChild: false },
          }
        : explicitPolicy!;
      const checkedPerms = validateBlockPermissionChanges(
        baseDoc,
        decomposedDoc,
        effectivePolicy,
      );
      for (const violation of checkedPerms.violations) {
        bucket.violations.push(violation);
        globalViolations.push(violation);
      }
    }

    sources.push({
      sourceId: meta.sourceId,
      documentId: meta.documentId,
      ...(meta.revision !== undefined ? { revision: meta.revision } : {}),
      document: decomposedDoc,
      changed,
      insertedBlockIds: bucket.insertedBlockIds,
      violations: bucket.violations,
    });
  }

  return {
    ok: globalViolations.length === 0 && unassignedBlockIds.length === 0,
    sources,
    unassignedBlockIds,
    violations: globalViolations,
  };
}
