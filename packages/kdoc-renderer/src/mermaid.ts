// Mermaid diagram → SVG rendering helper shared by kdoc-renderer, kdoc-editor,
// admin previews and the published reader.
//
// Primary path: `beautiful-mermaid` renders core diagrams (flowchart, sequence,
// state, class, ER, XY chart) synchronously with zero DOM dependencies and CSS
// variables so SSR, Node tests and browser surfaces share identical markup.
// Progressive browser path: extended Mermaid diagram types (pie, gantt, mindmap,
// gitGraph, timeline, etc.) or syntax variants fall back to `mermaid` dynamically
// in the browser via `attachKdocMermaid` / `renderMermaidInBrowser`.
//
// `mermaid` is a devDependency of this package on purpose: the dynamic import
// lives in this package's compiled output, so bundlers resolve it upward from
// here at build time. Production installs (`pnpm deploy --prod`) never contain
// it, because the server bundle tree-shakes the browser branch and the browser
// copy is bundled into the consumer's client assets.
import { renderMermaidSVG } from "beautiful-mermaid";

export interface MermaidDiagramTypeInfo {
  kind: string;
  labelZh: string;
  labelEn: string;
  coreSupported: boolean;
}

export interface MermaidRenderResult {
  ok: boolean;
  svg: string;
  diagramType: MermaidDiagramTypeInfo;
  pendingBrowser?: boolean;
  error?: string;
}

export interface MermaidPngResult {
  ok: boolean;
  pngBase64: string;
  widthPx: number;
  heightPx: number;
  diagramType: MermaidDiagramTypeInfo;
  error?: string;
}

const MAX_MERMAID_LENGTH = 50_000;

export function canonicalMermaidCode(code: string): string {
  return (typeof code === "string" ? code : "").replace(/\r\n?/g, "\n").trim();
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-JS SHA-256 fallback for plain HTTP LAN origins where crypto.subtle is unavailable. */
function sha256HexFallback(bytes: Uint8Array): string {
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLen = bytes.length * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    hash[0] = (hash[0] + a) | 0;
    hash[1] = (hash[1] + b) | 0;
    hash[2] = (hash[2] + c) | 0;
    hash[3] = (hash[3] + d) | 0;
    hash[4] = (hash[4] + e) | 0;
    hash[5] = (hash[5] + f) | 0;
    hash[6] = (hash[6] + g) | 0;
    hash[7] = (hash[7] + h) | 0;
  }

  return Array.from(hash, (v) => (v >>> 0).toString(16).padStart(8, "0")).join(
    "",
  );
}

export async function hashMermaidCodeSha256(code: string): Promise<string> {
  const canonical = canonicalMermaidCode(code);
  const bytes = new TextEncoder().encode(canonical);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  }
  return sha256HexFallback(bytes);
}

const DIAGRAM_TYPES: ReadonlyArray<{
  pattern: RegExp;
  kind: string;
  labelZh: string;
  labelEn: string;
  coreSupported: boolean;
}> = [
  {
    pattern: /^(?:flowchart|graph)(?:-[a-z]+)?\b/i,
    kind: "flowchart",
    labelZh: "流程图",
    labelEn: "Flowchart",
    coreSupported: true,
  },
  {
    pattern: /^sequenceDiagram\b/i,
    kind: "sequence",
    labelZh: "时序图",
    labelEn: "Sequence Diagram",
    coreSupported: true,
  },
  {
    pattern: /^classDiagram(?:-v2)?\b/i,
    kind: "class",
    labelZh: "类图",
    labelEn: "Class Diagram",
    coreSupported: true,
  },
  {
    pattern: /^stateDiagram(?:-v2)?\b/i,
    kind: "state",
    labelZh: "状态图",
    labelEn: "State Diagram",
    coreSupported: true,
  },
  {
    pattern: /^erDiagram\b/i,
    kind: "er",
    labelZh: "ER 图",
    labelEn: "ER Diagram",
    coreSupported: true,
  },
  {
    pattern: /^xychart(?:-beta)?\b/i,
    kind: "xychart",
    labelZh: "XY 图表",
    labelEn: "XY Chart",
    coreSupported: true,
  },
  {
    pattern: /^gantt\b/i,
    kind: "gantt",
    labelZh: "甘特图",
    labelEn: "Gantt Chart",
    coreSupported: false,
  },
  {
    pattern: /^pie\b/i,
    kind: "pie",
    labelZh: "饼图",
    labelEn: "Pie Chart",
    coreSupported: false,
  },
  {
    pattern: /^mindmap\b/i,
    kind: "mindmap",
    labelZh: "思维导图",
    labelEn: "Mindmap",
    coreSupported: false,
  },
  {
    pattern: /^gitGraph\b/i,
    kind: "gitGraph",
    labelZh: "Git 分支图",
    labelEn: "Git Graph",
    coreSupported: false,
  },
  {
    pattern: /^timeline\b/i,
    kind: "timeline",
    labelZh: "时间线",
    labelEn: "Timeline",
    coreSupported: false,
  },
  {
    pattern: /^journey\b/i,
    kind: "journey",
    labelZh: "用户旅程图",
    labelEn: "User Journey",
    coreSupported: false,
  },
  {
    pattern: /^quadrantChart\b/i,
    kind: "quadrant",
    labelZh: "象限图",
    labelEn: "Quadrant Chart",
    coreSupported: false,
  },
  {
    pattern: /^requirementDiagram\b/i,
    kind: "requirement",
    labelZh: "需求图",
    labelEn: "Requirement Diagram",
    coreSupported: false,
  },
  {
    pattern: /^sankey(?:-beta)?\b/i,
    kind: "sankey",
    labelZh: "桑基图",
    labelEn: "Sankey Diagram",
    coreSupported: false,
  },
  {
    pattern: /^C4(?:Context|Container|Component|Dynamic|Deployment)\b/i,
    kind: "c4",
    labelZh: "C4 架构图",
    labelEn: "C4 Diagram",
    coreSupported: false,
  },
  {
    pattern: /^(?:block-beta|packet-beta|kanban|architecture-beta)\b/i,
    kind: "diagram",
    labelZh: "Mermaid 图表",
    labelEn: "Mermaid Diagram",
    coreSupported: false,
  },
];

function stripMermaidHeaderNoise(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  if (lines[0]?.trim() === "---") {
    i = 1;
    while (i < lines.length && lines[i].trim() !== "---") i += 1;
    if (i < lines.length) i += 1;
  }
  let inInitDirective = false;
  for (; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (inInitDirective) {
      if (trimmed.includes("}%%")) inInitDirective = false;
      continue;
    }
    if (trimmed.startsWith("%%{")) {
      if (!trimmed.includes("}%%")) inInitDirective = true;
      continue;
    }
    if (trimmed.startsWith("%%")) continue;
    return trimmed;
  }
  return "";
}

export function detectMermaidDiagramType(code: string): MermaidDiagramTypeInfo {
  const firstLine = stripMermaidHeaderNoise(
    typeof code === "string" ? code : "",
  );
  for (const entry of DIAGRAM_TYPES) {
    if (entry.pattern.test(firstLine)) {
      return {
        kind: entry.kind,
        labelZh: entry.labelZh,
        labelEn: entry.labelEn,
        coreSupported: entry.coreSupported,
      };
    }
  }
  return {
    kind: "mermaid",
    labelZh: "Mermaid 图表",
    labelEn: "Mermaid Diagram",
    coreSupported: false,
  };
}

function shortCodeHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

let svgCounter = 0;

const SVG_TAG_CANONICAL: Record<string, string> = {
  svg: "svg",
  g: "g",
  defs: "defs",
  symbol: "symbol",
  switch: "switch",
  title: "title",
  desc: "desc",
  path: "path",
  rect: "rect",
  circle: "circle",
  ellipse: "ellipse",
  line: "line",
  polyline: "polyline",
  polygon: "polygon",
  text: "text",
  tspan: "tspan",
  textpath: "textPath",
  marker: "marker",
  clippath: "clipPath",
  mask: "mask",
  pattern: "pattern",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  stop: "stop",
  filter: "filter",
  fegaussianblur: "feGaussianBlur",
  fedropshadow: "feDropShadow",
  feoffset: "feOffset",
  femerge: "feMerge",
  femergenode: "feMergeNode",
  feblend: "feBlend",
  fecolormatrix: "feColorMatrix",
  fecomposite: "feComposite",
  feflood: "feFlood",
  use: "use",
  style: "style",
  a: "a",
};

const SVG_ATTR_CANONICAL: Record<string, string> = {
  id: "id",
  class: "class",
  style: "style",
  role: "role",
  tabindex: "tabindex",
  lang: "lang",
  xmlns: "xmlns",
  "xmlns:xlink": "xmlns:xlink",
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  width: "width",
  height: "height",
  x: "x",
  y: "y",
  x1: "x1",
  y1: "y1",
  x2: "x2",
  y2: "y2",
  cx: "cx",
  cy: "cy",
  r: "r",
  rx: "rx",
  ry: "ry",
  dx: "dx",
  dy: "dy",
  d: "d",
  points: "points",
  transform: "transform",
  "transform-origin": "transform-origin",
  fill: "fill",
  "fill-opacity": "fill-opacity",
  "fill-rule": "fill-rule",
  stroke: "stroke",
  "stroke-width": "stroke-width",
  "stroke-opacity": "stroke-opacity",
  "stroke-linecap": "stroke-linecap",
  "stroke-linejoin": "stroke-linejoin",
  "stroke-dasharray": "stroke-dasharray",
  "stroke-dashoffset": "stroke-dashoffset",
  "stroke-miterlimit": "stroke-miterlimit",
  opacity: "opacity",
  color: "color",
  display: "display",
  visibility: "visibility",
  "pointer-events": "pointer-events",
  "shape-rendering": "shape-rendering",
  "vector-effect": "vector-effect",
  "paint-order": "paint-order",
  "font-family": "font-family",
  "font-size": "font-size",
  "font-weight": "font-weight",
  "font-style": "font-style",
  "text-anchor": "text-anchor",
  "dominant-baseline": "dominant-baseline",
  "alignment-baseline": "alignment-baseline",
  "letter-spacing": "letter-spacing",
  textlength: "textLength",
  lengthadjust: "lengthAdjust",
  startoffset: "startOffset",
  "clip-path": "clip-path",
  "clip-rule": "clip-rule",
  mask: "mask",
  filter: "filter",
  "marker-start": "marker-start",
  "marker-mid": "marker-mid",
  "marker-end": "marker-end",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  markerunits: "markerUnits",
  refx: "refX",
  refy: "refY",
  orient: "orient",
  patternunits: "patternUnits",
  patterntransform: "patternTransform",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  spreadmethod: "spreadMethod",
  offset: "offset",
  "stop-color": "stop-color",
  "stop-opacity": "stop-opacity",
  stddeviation: "stdDeviation",
  in: "in",
  in2: "in2",
  result: "result",
  mode: "mode",
  type: "type",
  values: "values",
  operator: "operator",
  "flood-color": "flood-color",
  "flood-opacity": "flood-opacity",
  clippathunits: "clipPathUnits",
  maskunits: "maskUnits",
  maskcontentunits: "maskContentUnits",
  filterunits: "filterUnits",
  primitiveunits: "primitiveUnits",
  href: "href",
  "xlink:href": "xlink:href",
  target: "target",
  rel: "rel",
};

const LOCAL_FRAGMENT_RE = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/;
const SAFE_DATA_ATTR_RE = /^data-[a-z0-9_-]{1,64}$/;
const SAFE_ARIA_ATTR_RE = /^aria-[a-z0-9_-]{1,64}$/;
const URL_FUNC_ATTRS = new Set([
  "fill",
  "stroke",
  "clip-path",
  "mask",
  "filter",
  "marker-start",
  "marker-mid",
  "marker-end",
]);

function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi,
    (full, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower === "amp") return "&";
      if (lower === "lt") return "<";
      if (lower === "gt") return ">";
      if (lower === "quot") return '"';
      if (lower === "apos") return "'";
      if (lower.startsWith("#x")) {
        const cp = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : "";
      }
      if (lower.startsWith("#")) {
        const cp = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : "";
      }
      return full;
    },
  );
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function compactLowerValue(value: string): string {
  return decodeXmlEntities(value)
    .replace(/[\u0000-\u0020\u007f]+/g, "")
    .toLowerCase();
}

function containsDangerousProtocol(value: string): boolean {
  const compact = compactLowerValue(value);
  return (
    compact.includes("javascript:") ||
    compact.includes("vbscript:") ||
    compact.includes("data:text/html") ||
    compact.includes("data:image/svg+xml")
  );
}

function isSafeLinkHref(raw: string): boolean {
  const decoded = decodeXmlEntities(raw).trim();
  if (!decoded || containsDangerousProtocol(decoded)) return false;
  if (LOCAL_FRAGMENT_RE.test(decoded)) return true;
  if (decoded.startsWith("/") && !decoded.startsWith("//")) return true;
  return /^(?:https?:|mailto:)/i.test(decoded);
}

function decodeCssEscapes(raw: string): string {
  let current = raw;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = current
      .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex: string) => {
        const cp = Number.parseInt(hex, 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : "";
      })
      .replace(/\\([^\r\n\f0-9a-fA-F])/g, "$1");
    if (next === current) break;
    current = next;
  }
  return current;
}

function sanitizeSvgStyleText(raw: string): string {
  // Strip CSS comments and iteratively decode CSS escapes before both
  // inspection and output so escaped directives/tags cannot bypass stripping.
  let text = decodeCssEscapes(raw.replace(/\/\*[\s\S]*?\*\//g, ""));
  // Never emit `<` or `>` inside `<style>` (CDATA wrappers are stripped before
  // reaching here, so a literal `</style>` would break out into raw SVG/HTML).
  text = text.replace(/[<>]/g, "");
  const compactLower = text
    .replace(/[\u0000-\u0020\u007f]+/g, "")
    .toLowerCase();
  if (
    compactLower.includes("@import") ||
    compactLower.includes("expression(") ||
    compactLower.includes("-moz-binding") ||
    compactLower.includes("behavior:") ||
    compactLower.includes("javascript:") ||
    compactLower.includes("vbscript:") ||
    compactLower.includes("data:text/html") ||
    compactLower.includes("data:image/svg+xml")
  ) {
    // Strip dangerous rules/declarations line/statement-wise.
    text = text
      .replace(/@import[^;\n]*;?/gi, "")
      .replace(
        /[a-z-]+\s*:\s*[^;{}]*(?:expression\s*\(|-moz-binding|behavior\s*:|javascript:|vbscript:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml)[^;{}]*/gi,
        "",
      );
  }
  text = text.replace(/url\s*\(([^)]*)\)/gi, (_full, inner: string) => {
    const trimmed = inner
      .trim()
      .replace(/^(['"])([\s\S]*)\1$/, "$2")
      .trim();
    return LOCAL_FRAGMENT_RE.test(trimmed)
      ? `url(#${trimmed.slice(1)})`
      : "none";
  });
  // Neutralize any remaining unclosed `url(` calls.
  return text.replace(
    /url\s*\((?!#[A-Za-z_][A-Za-z0-9_.:-]*\))[^;\n}]*/gi,
    "none",
  );
}

function hasUnsafeUrlFunction(value: string): boolean {
  const decoded = decodeCssEscapes(decodeXmlEntities(value));
  let unsafe = false;
  decoded.replace(/url\s*\(([^)]*)\)/gi, (_full, inner: string) => {
    const trimmed = inner
      .trim()
      .replace(/^(['"])([\s\S]*)\1$/, "$2")
      .trim();
    if (!LOCAL_FRAGMENT_RE.test(trimmed)) {
      unsafe = true;
    }
    return "";
  });
  if (unsafe) return true;
  // Also catch unclosed/malformed url( attempts.
  if (/url\s*\(/i.test(decoded)) {
    const matches = decoded.match(
      /url\s*\(\s*(['"]?)#[A-Za-z_][A-Za-z0-9_.:-]*\1\s*\)/gi,
    );
    const totalCalls = decoded.match(/url\s*\(/gi);
    if (!matches || !totalCalls || matches.length !== totalCalls.length) {
      return true;
    }
  }
  return false;
}

interface ParsedSvgAttr {
  name: string;
  value: string;
}

function parseTagAttributes(rawAttrs: string): ParsedSvgAttr[] {
  const attrs: ParsedSvgAttr[] = [];
  const attrRe =
    /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of rawAttrs.matchAll(attrRe)) {
    const rawName = match[1];
    if (!rawName || rawName === "/") continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.push({ name: rawName, value: rawValue });
  }
  return attrs;
}

const HTML_VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/**
 * 严格白名单净化 Mermaid 生成的 SVG：
 * - 拒绝 `on*=`、`javascript:`/`vbscript:`/`data:text/html`、`<script>`、
 *   `<foreignObject>`、`<animate*>`/`<set>`、`<iframe>`/`<object>`、外部 `<use>`；
 * - 剥离远程 `@import` 与非本地 `url(...)`（离线/内网红线）；
 * - 当提供 `scopePrefix` 时，单次 $O(N)$ 回调重写定义 ID 及全部 `url(#id)` / `href="#id"`。
 */
export function sanitizeMermaidSvg(
  rawSvg: string,
  scopePrefix?: string,
): string {
  if (typeof rawSvg !== "string" || !rawSvg.trim()) return "";
  const cleanedInput = rawSvg
    .replace(/^\uFEFF/, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\]\s*)?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const tokenRe =
    /<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)\s*([A-Za-z_][A-Za-z0-9_.:-]*)([\s\S]*?)(\/?)\s*>|([^<]+)/g;

  const output: string[] = [];
  const openStack: string[] = [];
  const dropStack: string[] = [];
  const collectedIds = new Set<string>();
  let seenRootSvg = false;
  let rootClosed = false;

  const pushDropTag = (tagLower: string, selfClosing: boolean) => {
    if (!selfClosing && !HTML_VOID_TAGS.has(tagLower)) {
      dropStack.push(tagLower);
    }
  };

  for (const match of cleanedInput.matchAll(tokenRe)) {
    const cdata = match[1];
    const isClose = match[2] === "/";
    const rawTag = match[3];
    const rawAttrs = match[4] ?? "";
    const selfClosing = match[5] === "/";
    const textChunk = match[6];

    if (cdata !== undefined) {
      if (dropStack.length > 0 || !seenRootSvg || rootClosed) continue;
      const inStyle = openStack[openStack.length - 1] === "style";
      output.push(inStyle ? sanitizeSvgStyleText(cdata) : escapeXmlAttr(cdata));
      continue;
    }

    if (textChunk !== undefined) {
      if (dropStack.length > 0 || !seenRootSvg || rootClosed) continue;
      const inStyle = openStack[openStack.length - 1] === "style";
      output.push(inStyle ? sanitizeSvgStyleText(textChunk) : textChunk);
      continue;
    }

    if (!rawTag) continue;
    const rawTagLower = rawTag.toLowerCase();
    let normalizedTag = rawTagLower;
    let hasForeignPrefix = false;
    if (normalizedTag.includes(":")) {
      if (normalizedTag.startsWith("svg:")) {
        normalizedTag = normalizedTag.slice(4);
      } else {
        hasForeignPrefix = true;
      }
    }

    const canonicalTag = hasForeignPrefix
      ? undefined
      : SVG_TAG_CANONICAL[normalizedTag];

    if (isClose) {
      if (dropStack.length > 0) {
        const dropIdx = dropStack.lastIndexOf(rawTagLower);
        if (dropIdx !== -1) {
          dropStack.length = dropIdx;
          continue;
        }
      }
      if (!canonicalTag) continue;
      const idx = openStack.lastIndexOf(canonicalTag);
      if (idx === -1) continue;
      while (openStack.length > idx) {
        const popped = openStack.pop()!;
        output.push(`</${popped}>`);
        if (popped === "svg" && openStack.length === 0) {
          rootClosed = true;
        }
      }
      continue;
    }

    if (dropStack.length > 0 || rootClosed) {
      pushDropTag(rawTagLower, selfClosing);
      continue;
    }

    if (!canonicalTag) {
      pushDropTag(rawTagLower, selfClosing);
      continue;
    }

    if (!seenRootSvg) {
      if (canonicalTag !== "svg") {
        pushDropTag(rawTagLower, selfClosing);
        continue;
      }
      seenRootSvg = true;
    }

    const parsedAttrs = parseTagAttributes(rawAttrs);
    const safeAttrs: string[] = [];
    let hasSafeUseHref = false;
    let sawUseHrefAttr = false;

    for (const attr of parsedAttrs) {
      const lowerName = attr.name.toLowerCase();
      if (/^on[a-z0-9_:-]*$/i.test(lowerName)) continue;

      let canonicalAttr = SVG_ATTR_CANONICAL[lowerName];
      if (
        !canonicalAttr &&
        (SAFE_DATA_ATTR_RE.test(lowerName) || SAFE_ARIA_ATTR_RE.test(lowerName))
      ) {
        canonicalAttr = lowerName;
      }
      if (!canonicalAttr) continue;

      const decoded = decodeXmlEntities(attr.value);
      if (containsDangerousProtocol(decoded)) continue;

      if (canonicalAttr === "xmlns") {
        if (
          canonicalTag !== "svg" ||
          decoded.trim() !== "http://www.w3.org/2000/svg"
        ) {
          continue;
        }
      }
      if (canonicalAttr === "xmlns:xlink") {
        if (
          canonicalTag !== "svg" ||
          decoded.trim() !== "http://www.w3.org/1999/xlink"
        ) {
          continue;
        }
      }

      if (canonicalAttr === "href" || canonicalAttr === "xlink:href") {
        if (canonicalTag === "use") {
          sawUseHrefAttr = true;
          const trimmed = decoded.trim();
          if (!LOCAL_FRAGMENT_RE.test(trimmed)) {
            hasSafeUseHref = false;
            continue;
          }
          hasSafeUseHref = true;
          safeAttrs.push(`${canonicalAttr}="${escapeXmlAttr(trimmed)}"`);
          continue;
        }
        if (canonicalTag === "a") {
          if (!isSafeLinkHref(decoded)) continue;
          safeAttrs.push(`${canonicalAttr}="${escapeXmlAttr(decoded.trim())}"`);
          continue;
        }
        continue;
      }

      if (canonicalAttr === "target" && canonicalTag === "a") {
        const trimmedTarget = decoded.trim();
        if (
          trimmedTarget !== "_blank" &&
          trimmedTarget !== "_self" &&
          trimmedTarget !== "_parent" &&
          trimmedTarget !== "_top"
        ) {
          continue;
        }
      }

      if (canonicalAttr === "style") {
        const sanitizedStyle = sanitizeSvgStyleText(decoded).trim();
        if (!sanitizedStyle) continue;
        safeAttrs.push(`style="${escapeXmlAttr(sanitizedStyle)}"`);
        continue;
      }

      if (URL_FUNC_ATTRS.has(canonicalAttr) && hasUnsafeUrlFunction(decoded)) {
        continue;
      }

      if (canonicalAttr === "id") {
        const trimmedId = decoded.trim();
        if (!trimmedId) continue;
        collectedIds.add(trimmedId);
        const scopedId = scopePrefix
          ? `${scopePrefix}-${trimmedId}`
          : trimmedId;
        safeAttrs.push(`id="${escapeXmlAttr(scopedId)}"`);
        continue;
      }

      safeAttrs.push(`${canonicalAttr}="${escapeXmlAttr(decoded)}"`);
    }

    if (canonicalTag === "use" && (!sawUseHrefAttr || !hasSafeUseHref)) {
      pushDropTag(rawTagLower, selfClosing);
      continue;
    }

    const attrText = safeAttrs.length > 0 ? ` ${safeAttrs.join(" ")}` : "";
    if (selfClosing) {
      output.push(`<${canonicalTag}${attrText}/>`);
      if (canonicalTag === "svg" && openStack.length === 0) {
        rootClosed = true;
      }
    } else {
      output.push(`<${canonicalTag}${attrText}>`);
      openStack.push(canonicalTag);
    }
  }

  while (openStack.length > 0) {
    output.push(`</${openStack.pop()!}>`);
  }

  let sanitized = output.join("");
  if (!sanitized) return "";

  if (scopePrefix && collectedIds.size > 0) {
    // 单次 O(N) 扫描替换全部 url(#id)、href="#id" 与 <style> 中的 #id。
    sanitized = sanitized.replace(
      /(url\(\s*['"]?#)([A-Za-z_][A-Za-z0-9_.:-]*)(['"]?\s*\))|((?:xlink:)?href=["']#)([A-Za-z_][A-Za-z0-9_.:-]*)(["'])/g,
      (
        full,
        urlPrefix: string | undefined,
        urlId: string | undefined,
        urlSuffix: string | undefined,
        hrefPrefix: string | undefined,
        hrefId: string | undefined,
        hrefSuffix: string | undefined,
      ) => {
        if (urlPrefix && urlId && urlSuffix) {
          return collectedIds.has(urlId)
            ? `${urlPrefix}${scopePrefix}-${urlId}${urlSuffix}`
            : full;
        }
        if (hrefPrefix && hrefId && hrefSuffix) {
          return collectedIds.has(hrefId)
            ? `${hrefPrefix}${scopePrefix}-${hrefId}${hrefSuffix}`
            : full;
        }
        return full;
      },
    );
    sanitized = sanitized.replace(
      /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (_full, open: string, css: string, close: string) => {
        const scopedCss = css.replace(
          /#([A-Za-z_][A-Za-z0-9_.:-]*)/g,
          (sel, id: string) =>
            collectedIds.has(id) ? `#${scopePrefix}-${id}` : sel,
        );
        return `${open}${scopedCss}${close}`;
      },
    );
  }

  return sanitized;
}

/**
 * Strip remote font `@import`s, sanitize SVG strictly by allowlist, and scope
 * SVG `<defs>` marker IDs per diagram instance in O(N) time.
 */
function sanitizeAndScopeSvg(rawSvg: string, scopePrefix: string): string {
  return sanitizeMermaidSvg(rawSvg, scopePrefix);
}

/**
 * 将已净化的 Mermaid SVG 通过 XML DOMParser + importNode 安全挂载到 DOM 容器，
 * 避免对不可信或扩展渲染 SVG 直接赋值 `.innerHTML`。
 */
export function mountSanitizedMermaidSvg(
  container: HTMLElement,
  rawSvg: string,
  scopePrefix?: string,
): boolean {
  const safeSvg = sanitizeMermaidSvg(rawSvg, scopePrefix);
  if (!safeSvg) {
    container.replaceChildren();
    return false;
  }
  const ownerDoc = container.ownerDocument ?? document;
  if (typeof DOMParser === "function") {
    try {
      const parsed = new DOMParser().parseFromString(safeSvg, "image/svg+xml");
      const root = parsed.documentElement;
      if (
        root &&
        root.tagName.toLowerCase() === "svg" &&
        !parsed.querySelector("parsererror")
      ) {
        const imported = ownerDoc.importNode(root, true);
        container.replaceChildren(imported);
        return true;
      }
    } catch {
      // Fall through to fail-closed cleanup.
    }
  }
  container.replaceChildren();
  return false;
}

/**
 * Synchronous, zero-DOM Mermaid → SVG renderer for core diagram types.
 * Extended diagram types return `pendingBrowser: true` so client hydration or
 * `renderMermaidInBrowser` can upgrade them with official `mermaid`.
 */
export function renderMermaidToHtml(code: string): MermaidRenderResult {
  const source = typeof code === "string" ? code : "";
  const diagramType = detectMermaidDiagramType(source);
  if (!source.trim()) {
    return { ok: true, svg: "", diagramType };
  }
  if (source.length > MAX_MERMAID_LENGTH) {
    return {
      ok: false,
      svg: "",
      diagramType,
      error: `Mermaid 图表源码超出上限（${MAX_MERMAID_LENGTH} 字符）`,
    };
  }
  if (!diagramType.coreSupported && diagramType.kind !== "mermaid") {
    return {
      ok: true,
      svg: "",
      diagramType,
      pendingBrowser: true,
    };
  }
  try {
    const rawSvg = renderMermaidSVG(source, {
      bg: "var(--kdoc-page, #ffffff)",
      fg: "var(--kdoc-text, #263044)",
      line: "var(--kdoc-muted, #64748b)",
      accent: "var(--kdoc-brand, #5540d9)",
      muted: "var(--kdoc-muted, #64748b)",
      surface: "var(--kdoc-container, #f8fafc)",
      border: "var(--kdoc-border, #cbd5e1)",
      font: "var(--kdoc-font, system-ui, -apple-system, sans-serif)",
      transparent: true,
    });
    svgCounter += 1;
    const scope = `km-${shortCodeHash(source)}-${svgCounter}`;
    return {
      ok: true,
      svg: sanitizeAndScopeSvg(rawSvg, scope),
      diagramType,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      svg: "",
      diagramType,
      pendingBrowser: true,
      error: message,
    };
  }
}

let mermaidInitTheme: string | null = null;

async function getBrowserMermaid(dark: boolean) {
  const mod = await import("mermaid");
  const api = mod.default;
  const theme = dark ? "dark" : "default";
  if (mermaidInitTheme !== theme) {
    api.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      theme,
      fontFamily: "var(--kdoc-font, system-ui, -apple-system, sans-serif)",
    });
    mermaidInitTheme = theme;
  }
  return api;
}

/**
 * Browser-capable Mermaid renderer: uses synchronous `beautiful-mermaid` first,
 * and falls back to official `mermaid.render()` in real browser DOMs for
 * extended diagram types (pie/gantt/mindmap/gitGraph) or complex syntax.
 */
export async function renderMermaidInBrowser(
  code: string,
  options: { dark?: boolean } = {},
): Promise<MermaidRenderResult> {
  const sync = renderMermaidToHtml(code);
  if (sync.ok && sync.svg) {
    return sync;
  }
  const source = typeof code === "string" ? code : "";
  if (!source.trim() || source.length > MAX_MERMAID_LENGTH) {
    return sync;
  }
  if (typeof document === "undefined") {
    return sync;
  }
  try {
    const api = await getBrowserMermaid(Boolean(options.dark));
    svgCounter += 1;
    const renderId = `kdoc-mermaid-svg-${shortCodeHash(source)}-${svgCounter}`;
    const result = await api.render(renderId, source);
    const safeSvg = sanitizeAndScopeSvg(
      result.svg,
      `km-br-${shortCodeHash(source)}-${svgCounter}`,
    );
    if (!safeSvg) {
      return {
        ok: false,
        svg: "",
        diagramType: sync.diagramType,
        pendingBrowser: false,
        error: "Mermaid rendered SVG failed security sanitization",
      };
    }
    return {
      ok: true,
      svg: safeSvg,
      diagramType: sync.diagramType,
      pendingBrowser: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      svg: "",
      diagramType: sync.diagramType,
      pendingBrowser: false,
      error: message || sync.error,
    };
  }
}

function isElementDark(el: Element): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.getAttribute("data-mode") === "dark") {
    return true;
  }
  return Boolean(el.closest('[data-mode="dark"], .dark'));
}

const LIGHT_PRINT_PALETTE = {
  bg: "#ffffff",
  fg: "#1e293b",
  line: "#475569",
  accent: "#1d4ed8",
  muted: "#64748b",
  surface: "#f8fafc",
  border: "#cbd5e1",
  font: "Noto Sans SC, PingFang SC, Microsoft YaHei, system-ui, -apple-system, sans-serif",
  transparent: false,
} as const;

function parsePositiveLength(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const n = Number.parseFloat(trimmed);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizeSvgForRaster(rawSvg: string): {
  svg: string;
  width: number;
  height: number;
} {
  const doc = new DOMParser().parseFromString(rawSvg, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") {
    return { svg: rawSvg, width: 640, height: 360 };
  }
  const vbRaw = (root.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  let width =
    vbRaw.length === 4 && Number.isFinite(vbRaw[2]) && vbRaw[2] > 0
      ? vbRaw[2]
      : (parsePositiveLength(root.getAttribute("width")) ?? 640);
  let height =
    vbRaw.length === 4 && Number.isFinite(vbRaw[3]) && vbRaw[3] > 0
      ? vbRaw[3]
      : (parsePositiveLength(root.getAttribute("height")) ?? 360);
  width = Math.max(1, Math.ceil(width));
  height = Math.max(1, Math.ceil(height));
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  const serialized = new XMLSerializer().serializeToString(root);
  return { svg: serialized, width, height };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function svgToPngBase64(
  rawSvg: string,
  scale: number,
  maxWidthPx: number,
): Promise<{ pngBase64: string; widthPx: number; heightPx: number }> {
  const { svg, width, height } = normalizeSvgForRaster(rawSvg);
  const effectiveScale = Math.max(
    1,
    Math.min(scale, maxWidthPx / Math.max(1, width)),
  );
  const targetW = Math.max(1, Math.round(width * effectiveScale));
  const targetH = Math.max(1, Math.round(height * effectiveScale));
  const img = new Image();
  const dataUrl = `data:image/svg+xml;base64,${encodeUtf8Base64(svg)}`;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () =>
      reject(new Error("Failed to decode Mermaid SVG into image"));
    img.src = dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context is unavailable");
  }
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  const pngUrl = canvas.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  if (!pngUrl.startsWith(prefix)) {
    throw new Error("Canvas failed to encode PNG");
  }
  return {
    pngBase64: pngUrl.slice(prefix.length),
    widthPx: targetW,
    heightPx: targetH,
  };
}

/**
 * Browser-only Mermaid → light-theme high-DPI PNG renderer for PDF/Word export.
 */
export async function renderMermaidToPng(
  code: string,
  options: { scale?: number; maxWidthPx?: number } = {},
): Promise<MermaidPngResult> {
  const source = canonicalMermaidCode(code);
  const diagramType = detectMermaidDiagramType(source);
  if (!source) {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: "Mermaid diagram source is empty",
    };
  }
  if (source.length > MAX_MERMAID_LENGTH) {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: `Mermaid 图表源码超出上限（${MAX_MERMAID_LENGTH} 字符）`,
    };
  }
  if (typeof document === "undefined") {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: "Browser DOM is required to rasterize Mermaid PNG",
    };
  }

  let svg = "";
  let syncError: string | undefined;
  if (diagramType.coreSupported || diagramType.kind === "mermaid") {
    try {
      const rawSvg = renderMermaidSVG(source, LIGHT_PRINT_PALETTE);
      svgCounter += 1;
      svg = sanitizeAndScopeSvg(
        rawSvg,
        `km-exp-${shortCodeHash(source)}-${svgCounter}`,
      );
    } catch (err) {
      syncError = err instanceof Error ? err.message : String(err);
    }
  }

  if (!svg) {
    try {
      const api = await getBrowserMermaid(false);
      svgCounter += 1;
      const renderId = `kdoc-mermaid-export-${shortCodeHash(source)}-${svgCounter}`;
      const rendered = await api.render(renderId, source);
      svg = sanitizeAndScopeSvg(
        rendered.svg,
        `km-exp-${shortCodeHash(source)}-${svgCounter}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        pngBase64: "",
        widthPx: 0,
        heightPx: 0,
        diagramType,
        error: message || syncError || "Mermaid render failed",
      };
    }
  }

  try {
    const scale = options.scale ?? 2;
    const maxWidthPx = options.maxWidthPx ?? 2400;
    const png = await svgToPngBase64(svg, scale, maxWidthPx);
    return {
      ok: true,
      pngBase64: png.pngBase64,
      widthPx: png.widthPx,
      heightPx: png.heightPx,
      diagramType,
    };
  } catch (err) {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Progressively hydrate pending Mermaid blocks (`data-mermaid-pending="true"`)
 * inside a rendered container (reader page, site preview, diff view, full text).
 */
export function attachKdocMermaid(
  root: ParentNode | null | undefined,
  options: { includeEditorNodes?: boolean } = {},
): () => void {
  if (!root || typeof document === "undefined") return () => {};
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      ".kdoc-mermaid-block[data-mermaid-pending='true']",
    ),
  ).filter(
    (el) =>
      options.includeEditorNodes ||
      !el.classList.contains("kdoc-mermaid-block-editor"),
  );
  if (candidates.length === 0) return () => {};

  let cancelled = false;
  void (async () => {
    for (const el of candidates) {
      if (cancelled || !el.isConnected) return;
      const code = el.getAttribute("data-mermaid-code") ?? "";
      if (!code.trim()) continue;
      const res = await renderMermaidInBrowser(code, {
        dark: isElementDark(el),
      });
      if (cancelled || !el.isConnected) return;
      const renderHost = el.querySelector<HTMLElement>(".kdoc-mermaid-render");
      if (!renderHost) continue;
      if (res.ok && res.svg && mountSanitizedMermaidSvg(renderHost, res.svg)) {
        el.removeAttribute("data-mermaid-pending");
        el.removeAttribute("data-mermaid-error");
      } else {
        el.removeAttribute("data-mermaid-pending");
        el.setAttribute("data-mermaid-error", "true");
        const errorNode = el.querySelector<HTMLElement>(
          ".kdoc-mermaid-error-msg",
        );
        if (errorNode && res.error) {
          errorNode.textContent = res.error;
          errorNode.hidden = false;
        }
      }
    }
  })();

  return () => {
    cancelled = true;
  };
}
