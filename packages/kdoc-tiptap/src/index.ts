import { inspectDocumentLinks } from "./document-links.mjs";
import { nestingIssues } from "./nesting.mjs";
import validate from "./generated/validator.js";
import { nodeSpecs } from "./generated/nodes.ts";

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type KDocNodeType = keyof typeof nodeSpecs;
/** Closed V1 mark set; `link` requires href, `textStyle` carries the closed
 * color/fontSize pair, and `highlight` may carry an optional closed
 * color/opacity pair (P2-T033; absent attrs keeps the reader default).
 * Document references use `documentLink`; cross-site V2 was retired in
 * P3-T032 and no site identity is stored in the body. */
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
  version: 1;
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
    | "duplicate_id"
    | "nested_table"
    | "nested_tabs"
    | "nested_columns"
    | "columns_in_table"
    | "max_nesting_depth";
  message: string;
}
export type AdapterResult<T> =
  { ok: true; value: T } | { ok: false; issues: AdapterIssue[] };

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

function sortAdapterIssues(issues: AdapterIssue[]): AdapterIssue[] {
  return issues.sort(
    (a, b) =>
      comparePaths(a.path, b.path) ||
      compareCodePoints(a.code, b.code) ||
      compareCodePoints(a.message, b.message),
  );
}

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
): AdapterIssue[] {
  const check = validate as StandaloneValidate;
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
    });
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
  for (const finding of documentRefIssues(document)) {
    issues.push(issue(locate(finding.path), "schema", finding.message));
  }
  for (const finding of nestingIssues(document)) {
    issues.push(issue(locate(finding.path), finding.code, finding.message));
  }
  return sortAdapterIssues(issues);
}

/** P3-T032: a documentRef block always identifies the target block it excerpts.
 * Mirrors the semantic layer in scripts/kdoc-validator.mjs and Go. */
function documentRefIssues(
  document: KDocDocument,
): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  const visit = (node: KDocNode, path: string) => {
    if (node.type === "documentRef") {
      const blockId = node.attrs?.blockId;
      if (typeof blockId !== "string" || blockId === "")
        issues.push({
          path: path + "/attrs/blockId",
          message: "documentRef must carry a non-empty blockId",
        });
    }
    node.content?.forEach((child, i) => visit(child, path + "/content/" + i));
  };
  document.content.forEach((node, i) => visit(node, "/content/" + i));
  return issues;
}

/** Validate a candidate KDoc V1 document without converting to Tiptap JSON. */
export function validateKdocDocument(
  input: unknown,
): AdapterResult<KDocDocument> {
  const copied = snapshot(input);
  if (!copied.ok) return copied;
  const issues = validateKDoc(copied.value, (path) => path);
  if (issues.length) return { ok: false, issues };
  return { ok: true, value: copied.value as unknown as KDocDocument };
}

export { nodeSpecs };

/** No I/O, ID generation, reference resolution, mutation or partial success. */
export function kdocToTiptap(input: unknown): AdapterResult<TiptapDocument> {
  const copied = snapshot(input);
  if (!copied.ok) return copied;
  const issues = validateKDoc(copied.value, (path) => path);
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
  interface NodeSpec {
    block: boolean;
    attrs: boolean;
    content: boolean;
    emptyContent: boolean;
    attrsRequired: boolean;
  }
  const specs: Record<string, NodeSpec> = nodeSpecs;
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
      ? { schema: "kdoc", version: 1, type: "document" }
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
  issues.push(...validateKDoc(value, mapPath));
  return issues.length
    ? { ok: false, issues }
    : { ok: true, value: value as unknown as KDocDocument };
}
