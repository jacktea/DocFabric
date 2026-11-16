import { inspectDocumentLinks } from "./document-links.mjs";
import { inspectCrossSiteDocumentLinks } from "./cross-site-links.mjs";
import validate from "./generated/validator.js";
import validateV2 from "./generated/validator-v2.js";
import { nodeSpecs } from "./generated/nodes.ts";
import { nodeSpecsV2 } from "./generated/nodes-v2.ts";

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
export type KDocNodeType = keyof typeof nodeSpecs | keyof typeof nodeSpecsV2;
/** Closed V1 mark set; `link` requires href, `textStyle` carries the closed
 * color/fontSize pair, and `highlight` may carry an optional closed
 * color/opacity pair (P2-T033; absent attrs keeps the reader default). The
 * P3-T017 V2 language adds `crossSiteDocumentLink` with explicit Site and
 * Document identity and author-maintained text runs. */
export type KDocMark =
  | {
      type: "bold" | "italic" | "underline" | "strike" | "code";
    }
  | {
      type: "highlight";
      attrs?: { color?: string; opacity?: number };
    }
  | { type: "link"; attrs: { href: string } }
  | {
      type: "documentLink";
      attrs: { occurrenceId: string; documentId: string; blockId?: string };
    }
  | {
      type: "crossSiteDocumentLink";
      attrs: {
        occurrenceId: string;
        siteId: string;
        documentId: string;
        blockId?: string;
      };
    }
  | { type: "textStyle"; attrs: { color?: string; fontSize?: number } };
/** Runtime schema validation further constrains each node's attributes/children. */
export interface KDocNode {
  type: KDocNodeType;
  id?: string;
  attrs?: Record<string, Json>;
  content?: KDocNode[];
  text?: string;
  marks?: KDocMark[];
}
export interface KDocDocument {
  schema: "kdoc";
  version: 1 | 2;
  type: "document";
  content: KDocNode[];
}
/** Custom editor extensions must register these names and exact attributes. */
export interface TiptapNode {
  type: string;
  attrs?: Record<string, Json>;
  content?: TiptapNode[];
  text?: string;
  marks?: KDocMark[];
}
export interface TiptapDocument extends TiptapNode {
  type: "doc";
}
export interface AdapterIssue {
  /** JSON Pointer into the supplied input; empty string denotes the root. */
  path: string;
  code:
    | "invalid_json"
    | "unknown_node"
    | "unexpected_property"
    | "schema"
    | "duplicate_id";
  message: string;
}
export type AdapterResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: AdapterIssue[] };

type Obj = Record<string, Json>;
const record = (v: Json): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const escape = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");
const own = (v: object, key: string) => Object.hasOwn(v, key);
const issue = (
  path: string,
  code: AdapterIssue["code"],
  message: string,
): AdapterIssue => ({ path, code, message });

/** Take an independent JSON snapshot, rejecting non-JSON/cyclic data before walking. */
function snapshot(input: unknown): AdapterResult<Json> {
  const active = new Set<object>();
  const issues: AdapterIssue[] = [];
  const visit = (value: unknown, path: string, depth: number): Json => {
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean"
    )
      return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object" || depth > 128 || active.has(value)) {
      issues.push(
        issue(
          path,
          "invalid_json",
          "Expected finite, acyclic JSON data (maximum depth 128)",
        ),
      );
      return null;
    }
    if (
      Object.getOwnPropertySymbols(value).length ||
      (!Array.isArray(value) &&
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null)
    ) {
      issues.push(
        issue(path, "invalid_json", "Expected plain JSON object or array"),
      );
      return null;
    }
    active.add(value);
    const out: Obj = {};
    const arr: Json[] = [];
    const keys = Array.isArray(value)
      ? Array.from({ length: value.length }, (_, i) => String(i))
      : Object.keys(value);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      const nextPath = path + "/" + escape(key);
      if (!descriptor || !("value" in descriptor)) {
        issues.push(
          issue(nextPath, "invalid_json", "Expected JSON data property"),
        );
        continue;
      }
      const child = visit(descriptor.value, nextPath, depth + 1);
      if (Array.isArray(value)) arr.push(child);
      else
        Object.defineProperty(out, key, {
          value: child,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
    active.delete(value);
    return Array.isArray(value) ? arr : out;
  };
  const value = visit(input, "", 0);
  return issues.length ? { ok: false, issues } : { ok: true, value };
}

interface StandaloneValidate {
  (value: unknown): boolean;
  errors?:
    | {
        instancePath: string;
        keyword: string;
        params: Record<string, string>;
        message?: string;
      }[]
    | null;
}

function validateKDoc(
  value: Json,
  locate: (path: string) => string,
  v2 = false,
): AdapterIssue[] {
  const check: StandaloneValidate = v2
    ? (validateV2 as StandaloneValidate)
    : validate;
  if (!check(value)) {
    return (check.errors ?? []).map((error) => {
        let path = error.instancePath;
        const prop =
          error.params.additionalProperty ??
          error.params.missingProperty ??
          (error.keyword === "discriminator" ? error.params.tag : undefined);
        if (prop !== undefined) path += "/" + escape(prop);
        return issue(
          locate(path),
          "schema",
          error.message ?? "Invalid KDoc structure",
        );
      },
    );
  }
  const seen = new Set<string>();
  const issues: AdapterIssue[] = [];
  const walk = (node: KDocNode | KDocDocument, path: string) => {
    if ("id" in node && node.id !== undefined) {
      if (seen.has(node.id))
        issues.push(
          issue(
            locate(path + "/id"),
            "duplicate_id",
            "Block ID must be unique: " + node.id,
          ),
        );
      seen.add(node.id);
    }
    node.content?.forEach((child, i) => walk(child, path + "/content/" + i));
  };
  const document = value as unknown as KDocDocument;
  walk(document, "");
  for (const finding of inspectDocumentLinks(document).issues) {
    issues.push(issue(locate(finding.path), "schema", finding.message));
  }
  if (v2)
    for (const finding of inspectCrossSiteDocumentLinks(document).issues) {
      issues.push(issue(locate(finding.path), "schema", finding.message));
    }
  return issues;
}

/** The root `version` marker is the only version discriminator. */
function isV2(value: Json): boolean {
  return record(value) && value.version === 2;
}

/** V2 is produced exactly when the editor payload carries cross-site content;
 * removing every cross-site node/mark yields the explicit V1 projection. */
function containsCrossSite(value: Json): boolean {
  if (Array.isArray(value)) return value.some(containsCrossSite);
  if (!record(value)) return false;
  if (value.type === "crossSiteDocumentRef") return true;
  const marks = value.marks;
  if (Array.isArray(marks))
    for (const mark of marks)
      if (record(mark) && mark.type === "crossSiteDocumentLink") return true;
  return Object.values(value).some(containsCrossSite);
}

/** No I/O, ID generation, reference resolution, mutation or partial success. */
export function kdocToTiptap(input: unknown): AdapterResult<TiptapDocument> {
  const copied = snapshot(input);
  if (!copied.ok) return copied;
  const issues = validateKDoc(copied.value, (path) => path, isV2(copied.value));
  if (issues.length) return { ok: false, issues };
  const convert = (node: KDocNode): TiptapNode => {
    const { id, attrs, content, ...rest } = node;
    const out: TiptapNode = {
      ...rest,
      type: node.type === "divider" ? "horizontalRule" : node.type,
    };
    if (id !== undefined || attrs !== undefined)
      out.attrs = { ...(attrs ?? {}), ...(id !== undefined ? { id } : {}) };
    if (content !== undefined) out.content = content.map(convert);
    return out;
  };
  const doc = copied.value as unknown as KDocDocument;
  return {
    ok: true,
    value: { type: "doc", content: doc.content.map(convert) },
  };
}

export function tiptapToKdoc(input: unknown): AdapterResult<KDocDocument> {
  const copied = snapshot(input);
  if (!copied.ok) return copied;
  // The editor payload decides the emitted language: any cross-site node or
  // mark makes the document V2; removing all of them is the explicit V1
  // projection the write path may save with the switch closed.
  const v2 = containsCrossSite(copied.value);
  // Both generated metadata sets share one structural shape; the branch only
  // widens the known node names with the cross-site block.
  interface NodeSpec {
    block: boolean;
    attrs: boolean;
    content: boolean;
    emptyContent: boolean;
    attrsRequired: boolean;
  }
  const specs: Record<string, NodeSpec> = v2 ? nodeSpecsV2 : nodeSpecs;
  const issues: AdapterIssue[] = [];
  const paths = new Map<string, string>();
  const mapPath = (path: string): string => {
    let prefix = path;
    while (!paths.has(prefix) && prefix !== "")
      prefix = prefix.slice(0, prefix.lastIndexOf("/"));
    return (paths.get(prefix) ?? prefix) + path.slice(prefix.length);
  };
  const convert = (node: Json, path: string, root = false): Json => {
    paths.set(path, path);
    if (!record(node)) {
      issues.push(issue(path, "schema", "Expected editor node object"));
      return null;
    }
    const type = node.type === "horizontalRule" ? "divider" : node.type;
    if (
      root
        ? type !== "doc"
        : node.type === "divider" ||
          typeof type !== "string" ||
          !own(specs, type)
    ) {
      issues.push(
        issue(path + "/type", "unknown_node", "Unsupported editor node"),
      );
      return null;
    }
    const spec = root
      ? {
          block: false,
          attrs: false,
          content: true,
          emptyContent: true,
          attrsRequired: false,
        }
      : specs[type as string];
    const allowed = new Set(
      root
        ? ["type", "content"]
        : [
            "type",
            ...(spec.block || spec.attrs ? ["attrs"] : []),
            ...(spec.content ? ["content"] : []),
            ...(type === "text" ? ["text", "marks"] : []),
          ],
    );
    for (const key of Object.keys(node))
      if (!allowed.has(key))
        issues.push(
          issue(
            path + "/" + escape(key),
            "unexpected_property",
            "Unexpected editor node property",
          ),
        );
    const out: Obj = root
      ? { schema: "kdoc", version: v2 ? 2 : 1, type: "document" }
      : { type: type as string };
    if (spec.block || spec.attrs) {
      if (node.attrs !== undefined && !record(node.attrs)) {
        issues.push(
          issue(path + "/attrs", "schema", "Expected attributes object"),
        );
      } else {
        const attrs: Obj = { ...((node.attrs ?? {}) as Obj) };
        if (spec.block) {
          paths.set(path + "/id", path + "/attrs/id");
          if (own(attrs, "id")) out.id = attrs.id;
          delete attrs.id;
        }
        // P2-T029: paragraph attrs are optional in KDoc, so an id-only
        // paragraph must not gain `attrs: {}`. Nodes whose schema requires the
        // attrs key (codeBlock, heading, …) still emit it when empty.
        if (spec.attrs && (Object.keys(attrs).length || spec.attrsRequired))
          out.attrs = attrs;
        else if (!spec.attrs)
          for (const key of Object.keys(attrs))
            issues.push(
              issue(
                path + "/attrs/" + escape(key),
                "unexpected_property",
                "Unexpected editor attribute",
              ),
            );
      }
    }
    if (spec.content) {
      if (Array.isArray(node.content))
        out.content = node.content.map((child, i) =>
          convert(child, path + "/content/" + i),
        );
      else if (!own(node, "content") && spec.emptyContent) out.content = [];
      else if (own(node, "content")) out.content = node.content;
    }
    if (type === "text")
      for (const key of ["text", "marks"])
        if (own(node, key)) out[key] = node[key];
    return out;
  };
  const value = convert(copied.value, "", true);
  if (issues.length) return { ok: false, issues };
  issues.push(...validateKDoc(value, mapPath, v2));
  return issues.length
    ? { ok: false, issues }
    : { ok: true, value: value as unknown as KDocDocument };
}
