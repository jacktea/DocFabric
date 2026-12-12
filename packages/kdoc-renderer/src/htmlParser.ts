// Zero-dependency deterministic HTML5-subset tokenizer and tree builder.
// Runs identically in Node, SSR, happy-dom, and browsers without triggering
// network loads or script execution, and never throws on arbitrary input.

export interface HtmlElementNode {
  kind: "element";
  tag: string;
  attrs: Record<string, string>;
  children: HtmlAstNode[];
}

export interface HtmlTextNode {
  kind: "text";
  text: string;
}

export type HtmlAstNode = HtmlElementNode | HtmlTextNode;

const VOID_TAGS = new Set([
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

const RAW_TEXT_TAGS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "noscript",
]);

const P_CLOSING_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "details",
  "div",
  "dl",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  laquo: "\u00ab",
  raquo: "\u00bb",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  times: "\u00d7",
  divide: "\u00f7",
  plusmn: "\u00b1",
  larr: "\u2190",
  uarr: "\u2191",
  rarr: "\u2192",
  darr: "\u2193",
  bull: "\u2022",
  middot: "\u00b7",
};

const MAX_PARSE_DEPTH = 256;

// Hoisted scope sets: `applyImplicitClosing` runs for every opening tag, so
// allocating fresh Sets per tag made a 1MB paste allocate tens of thousands of
// throwaway collections.
const P_SCOPE_TARGETS = new Set(["p"]);
const P_SCOPE_STOPS = new Set([
  "li",
  "td",
  "th",
  "blockquote",
  "aside",
  "details",
  "div",
]);
const LI_SCOPE_TARGETS = new Set(["li"]);
const LI_SCOPE_STOPS = new Set(["ul", "ol"]);
const DL_SCOPE_TARGETS = new Set(["dt", "dd"]);
const DL_SCOPE_STOPS = new Set(["dl"]);
const CELL_SCOPE_TARGETS = new Set(["td", "th"]);
const CELL_SCOPE_STOPS = new Set(["tr", "tbody", "thead", "tfoot", "table"]);
const ROW_SCOPE_TARGETS = new Set(["td", "th", "tr"]);
const ROW_SCOPE_STOPS = new Set(["tbody", "thead", "tfoot", "table"]);
const SECTION_SCOPE_TARGETS = new Set([
  "td",
  "th",
  "tr",
  "thead",
  "tbody",
  "tfoot",
  "colgroup",
]);
const SECTION_SCOPE_STOPS = new Set(["table"]);
const OPTION_SCOPE_TARGETS = new Set(["option"]);
const OPTION_SCOPE_STOPS = new Set(["select", "optgroup"]);

// Sticky regexes read the original string in place instead of copying the
// entire remaining document (`html.slice(lt)`) for every tag.
const OPEN_TAG_RE = /<([A-Za-z][A-Za-z0-9:-]*)(?=[\s/>]|$)/y;
const CLOSE_TAG_NAME_RE = /^\s*([A-Za-z][A-Za-z0-9:-]*)/;
const RAW_TEXT_CLOSE_RES = new Map<string, RegExp>();

function rawTextCloseRe(tag: string): RegExp {
  let re = RAW_TEXT_CLOSE_RES.get(tag);
  if (!re) {
    re = new RegExp(`</${tag}\\s*>`, "gi");
    RAW_TEXT_CLOSE_RES.set(tag, re);
  }
  return re;
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g,
    (match, body: string) => {
      if (body.startsWith("#x") || body.startsWith("#X")) {
        const code = Number.parseInt(body.slice(2), 16);
        if (
          Number.isFinite(code) &&
          code > 0 &&
          code <= 0x10ffff &&
          !(code >= 0xd800 && code <= 0xdfff)
        ) {
          return String.fromCodePoint(code);
        }
        return "\uFFFD";
      }
      if (body.startsWith("#")) {
        const code = Number.parseInt(body.slice(1), 10);
        if (
          Number.isFinite(code) &&
          code > 0 &&
          code <= 0x10ffff &&
          !(code >= 0xd800 && code <= 0xdfff)
        ) {
          return String.fromCodePoint(code);
        }
        return "\uFFFD";
      }
      const mapped = NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()];
      return mapped ?? match;
    },
  );
}

function parseAttributes(raw: string): {
  attrs: Record<string, string>;
  selfClosing: boolean;
} {
  const attrs: Record<string, string> = {};
  let selfClosing = false;
  let i = 0;
  const len = raw.length;

  while (i < len) {
    while (i < len && /[\s/]/.test(raw[i])) {
      if (raw[i] === "/" && i === len - 1) {
        selfClosing = true;
      }
      i += 1;
    }
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(raw[i])) {
      i += 1;
    }
    const name = raw.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }

    while (i < len && /\s/.test(raw[i])) i += 1;
    let value = "";
    if (i < len && raw[i] === "=") {
      i += 1;
      while (i < len && /\s/.test(raw[i])) i += 1;
      if (i < len && (raw[i] === '"' || raw[i] === "'")) {
        const quote = raw[i];
        i += 1;
        const valStart = i;
        while (i < len && raw[i] !== quote) i += 1;
        value = decodeHtmlEntities(raw.slice(valStart, i));
        if (i < len && raw[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(raw[i])) i += 1;
        let slice = raw.slice(valStart, i);
        if (slice.endsWith("/") && i >= len) {
          slice = slice.slice(0, -1);
          selfClosing = true;
        }
        value = decodeHtmlEntities(slice);
      }
    }
    if (!(name in attrs)) {
      attrs[name] = value;
    }
  }

  return { attrs, selfClosing };
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function popToTag(stack: HtmlElementNode[], targetTag: string): void {
  for (let i = stack.length - 1; i >= 1; i -= 1) {
    if (stack[i].tag === targetTag) {
      stack.length = i;
      return;
    }
  }
}

function popIfInScope(
  stack: HtmlElementNode[],
  targets: ReadonlySet<string>,
  stopAt: ReadonlySet<string>,
): void {
  for (let i = stack.length - 1; i >= 1; i -= 1) {
    const tag = stack[i].tag;
    if (stopAt.has(tag)) return;
    if (targets.has(tag)) {
      stack.length = i;
      return;
    }
  }
}

function applyImplicitClosing(stack: HtmlElementNode[], nextTag: string): void {
  if (P_CLOSING_TAGS.has(nextTag)) {
    popIfInScope(stack, P_SCOPE_TARGETS, P_SCOPE_STOPS);
  }
  if (nextTag === "li") {
    popIfInScope(stack, LI_SCOPE_TARGETS, LI_SCOPE_STOPS);
  } else if (nextTag === "dt" || nextTag === "dd") {
    popIfInScope(stack, DL_SCOPE_TARGETS, DL_SCOPE_STOPS);
  } else if (nextTag === "td" || nextTag === "th") {
    popIfInScope(stack, CELL_SCOPE_TARGETS, CELL_SCOPE_STOPS);
  } else if (nextTag === "tr") {
    popIfInScope(stack, ROW_SCOPE_TARGETS, ROW_SCOPE_STOPS);
  } else if (
    nextTag === "thead" ||
    nextTag === "tbody" ||
    nextTag === "tfoot"
  ) {
    popIfInScope(stack, SECTION_SCOPE_TARGETS, SECTION_SCOPE_STOPS);
  } else if (nextTag === "option") {
    popIfInScope(stack, OPTION_SCOPE_TARGETS, OPTION_SCOPE_STOPS);
  }
}

export function parseHtmlDocument(rawHtml: string): HtmlElementNode {
  const html = typeof rawHtml === "string" ? rawHtml.replace(/\0/g, "") : "";
  const root: HtmlElementNode = {
    kind: "element",
    tag: "#root",
    attrs: {},
    children: [],
  };
  const stack: HtmlElementNode[] = [root];

  const appendText = (raw: string) => {
    if (!raw) return;
    const text = decodeHtmlEntities(raw);
    if (!text) return;
    const parent = stack[stack.length - 1];
    const last = parent.children[parent.children.length - 1];
    if (last && last.kind === "text") {
      last.text += text;
    } else {
      parent.children.push({ kind: "text", text });
    }
  };

  let cursor = 0;
  const len = html.length;
  while (cursor < len) {
    const lt = html.indexOf("<", cursor);
    if (lt === -1) {
      appendText(html.slice(cursor));
      break;
    }
    if (lt > cursor) {
      appendText(html.slice(cursor, lt));
    }

    // Comment
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      cursor = end === -1 ? len : end + 3;
      continue;
    }

    // Declaration / processing instruction
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const end = html.indexOf(">", lt + 2);
      cursor = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag
    if (html.startsWith("</", lt)) {
      const gt = html.indexOf(">", lt + 2);
      if (gt === -1) {
        appendText(html.slice(lt));
        break;
      }
      const match = CLOSE_TAG_NAME_RE.exec(html.slice(lt + 2, gt));
      if (match) {
        popToTag(stack, match[1].toLowerCase());
      }
      cursor = gt + 1;
      continue;
    }

    // Opening tag
    OPEN_TAG_RE.lastIndex = lt;
    const tagMatch = OPEN_TAG_RE.exec(html);
    if (!tagMatch) {
      appendText("<");
      cursor = lt + 1;
      continue;
    }

    const tag = tagMatch[1].toLowerCase();
    const afterName = lt + 1 + tagMatch[1].length;
    const gt = findTagEnd(html, afterName);
    if (gt === -1) {
      appendText(html.slice(lt));
      break;
    }

    const rawAttrs = html.slice(afterName, gt);
    const { attrs, selfClosing } = parseAttributes(rawAttrs);
    const hasTrailingSlash = rawAttrs.trimEnd().endsWith("/");
    cursor = gt + 1;

    applyImplicitClosing(stack, tag);

    const node: HtmlElementNode = {
      kind: "element",
      tag,
      attrs,
      children: [],
    };
    stack[stack.length - 1].children.push(node);

    if (RAW_TEXT_TAGS.has(tag) && !(selfClosing || hasTrailingSlash)) {
      const closeRe = rawTextCloseRe(tag);
      closeRe.lastIndex = cursor;
      const closeMatch = closeRe.exec(html);
      if (closeMatch) {
        if (closeMatch.index > cursor) {
          node.children.push({
            kind: "text",
            text: html.slice(cursor, closeMatch.index),
          });
        }
        cursor = closeMatch.index + closeMatch[0].length;
      } else {
        if (cursor < len) {
          node.children.push({ kind: "text", text: html.slice(cursor) });
        }
        cursor = len;
      }
      continue;
    }

    if (VOID_TAGS.has(tag) || selfClosing || hasTrailingSlash) {
      continue;
    }

    if (stack.length < MAX_PARSE_DEPTH) {
      stack.push(node);
    }
  }

  return root;
}
