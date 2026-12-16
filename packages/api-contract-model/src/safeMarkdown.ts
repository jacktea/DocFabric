/**
 * Safe lightweight Markdown AST parser & HTML renderer for OpenAPI contract
 * descriptions. Zero runtime dependencies; never interprets raw HTML tags and
 * escapes every text and attribute node.
 */

export type MarkdownInlineNode =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; children: MarkdownInlineNode[] }
  | { kind: "em"; children: MarkdownInlineNode[] }
  | { kind: "link"; label: string; href: string };

export type MarkdownBlockNode =
  | { kind: "paragraph"; lines: MarkdownInlineNode[][] }
  | { kind: "heading"; level: 1 | 2 | 3 | 4; inlines: MarkdownInlineNode[] }
  | { kind: "ul"; items: MarkdownInlineNode[][] }
  | { kind: "ol"; items: MarkdownInlineNode[][] }
  | { kind: "blockquote"; lines: MarkdownInlineNode[][] }
  | { kind: "code"; lang: string | null; code: string };

/**
 * Validate URL safety for Markdown links:
 * Allows only `http:`, `https:`, `mailto:`, single-slash site-relative paths
 * (excluding protocol-relative `//`), and fragment anchors `#`.
 */
export function isSafeMarkdownUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (trimmed.includes("\\")) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !/[a-zA-Z0-9_]/.test(ch);
}

function pushText(nodes: MarkdownInlineNode[], text: string): void {
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (last && last.kind === "text") {
    last.text += text;
  } else {
    nodes.push({ kind: "text", text });
  }
}

export function parseMarkdownInlines(
  input: string,
  depth = 0,
): MarkdownInlineNode[] {
  if (!input) return [];
  if (depth > 4) return [{ kind: "text", text: input }];

  const nodes: MarkdownInlineNode[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    // Backslash escape for punctuation
    if (ch === "\\" && i + 1 < input.length) {
      const next = input[i + 1];
      if ("\\`*_{}[]()#+-.!>".includes(next)) {
        pushText(nodes, next);
        i += 2;
        continue;
      }
    }

    // Inline code `code`
    if (ch === "`") {
      const close = input.indexOf("`", i + 1);
      if (close > i + 1) {
        nodes.push({ kind: "code", text: input.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }

    // Safe links [label](url); unsafe URLs downgrade to plain text label
    if (ch === "[") {
      const closeBracket = input.indexOf("]", i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === "(") {
        const closeParen = input.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket);
          const href = input.slice(closeBracket + 2, closeParen).trim();
          if (isSafeMarkdownUrl(href)) {
            nodes.push({ kind: "link", label, href });
          } else {
            pushText(nodes, label);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Strong emphasis **text** or __text__
    if (
      (ch === "*" && input[i + 1] === "*") ||
      (ch === "_" && input[i + 1] === "_")
    ) {
      const marker = ch + ch;
      const close = input.indexOf(marker, i + 2);
      if (close > i + 2) {
        const inner = input.slice(i + 2, close);
        if (inner.trim().length > 0) {
          nodes.push({
            kind: "strong",
            children: parseMarkdownInlines(inner, depth + 1),
          });
          i = close + 2;
          continue;
        }
      }
    }

    // Emphasis *text* or word-bounded _text_ (preserves snake_case identifiers)
    if (ch === "*" || ch === "_") {
      const allowUnderscore =
        ch === "*" ||
        (isWordBoundaryChar(input[i - 1]) &&
          input[i + 1] !== undefined &&
          !/\s/.test(input[i + 1]));
      if (allowUnderscore) {
        let searchFrom = i + 1;
        let close = -1;
        while (searchFrom < input.length) {
          const candidate = input.indexOf(ch, searchFrom);
          if (candidate === -1) break;
          if (candidate > i + 1 && !/\s/.test(input[candidate - 1])) {
            if (ch === "*" || isWordBoundaryChar(input[candidate + 1])) {
              close = candidate;
              break;
            }
          }
          searchFrom = candidate + 1;
        }
        if (close > i + 1) {
          const inner = input.slice(i + 1, close);
          nodes.push({
            kind: "em",
            children: parseMarkdownInlines(inner, depth + 1),
          });
          i = close + 1;
          continue;
        }
      }
    }

    pushText(nodes, ch);
    i += 1;
  }

  return nodes;
}

const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const UL_RE = /^[-*+]\s+(.+)$/;
const OL_RE = /^\d+\.\s+(.+)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^```([a-zA-Z0-9_-]+)?\s*$/;

export function parseSafeMarkdown(input: string): MarkdownBlockNode[] {
  const normalized = input.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const blocks: MarkdownBlockNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (!trimmed) {
      idx += 1;
      continue;
    }

    const fenceMatch = FENCE_RE.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? null;
      const codeLines: string[] = [];
      idx += 1;
      while (idx < lines.length && !lines[idx].trim().startsWith("```")) {
        codeLines.push(lines[idx]);
        idx += 1;
      }
      if (idx < lines.length && lines[idx].trim().startsWith("```")) {
        idx += 1;
      }
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4;
      blocks.push({
        kind: "heading",
        level,
        inlines: parseMarkdownInlines(headingMatch[2].trim()),
      });
      idx += 1;
      continue;
    }

    if (QUOTE_RE.test(trimmed)) {
      const quoteLines: MarkdownInlineNode[][] = [];
      while (idx < lines.length) {
        const m = QUOTE_RE.exec(lines[idx].trim());
        if (!m) break;
        if (m[1].trim()) {
          quoteLines.push(parseMarkdownInlines(m[1]));
        }
        idx += 1;
      }
      if (quoteLines.length > 0) {
        blocks.push({ kind: "blockquote", lines: quoteLines });
      }
      continue;
    }

    if (UL_RE.test(trimmed)) {
      const items: MarkdownInlineNode[][] = [];
      while (idx < lines.length) {
        const m = UL_RE.exec(lines[idx].trim());
        if (!m) break;
        items.push(parseMarkdownInlines(m[1]));
        idx += 1;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    if (OL_RE.test(trimmed)) {
      const items: MarkdownInlineNode[][] = [];
      while (idx < lines.length) {
        const m = OL_RE.exec(lines[idx].trim());
        if (!m) break;
        items.push(parseMarkdownInlines(m[1]));
        idx += 1;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    const paraLines: MarkdownInlineNode[][] = [];
    while (idx < lines.length) {
      const cur = lines[idx].trim();
      if (
        !cur ||
        FENCE_RE.test(cur) ||
        HEADING_RE.test(cur) ||
        QUOTE_RE.test(cur) ||
        UL_RE.test(cur) ||
        OL_RE.test(cur)
      ) {
        break;
      }
      paraLines.push(parseMarkdownInlines(cur));
      idx += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: "paragraph", lines: paraLines });
    }
  }

  return blocks;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInlinesHtml(nodes: MarkdownInlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "text":
          return escapeHtml(node.text);
        case "code":
          return `<code class="api-md-code">${escapeHtml(node.text)}</code>`;
        case "strong":
          return `<strong>${renderInlinesHtml(node.children)}</strong>`;
        case "em":
          return `<em>${renderInlinesHtml(node.children)}</em>`;
        case "link": {
          const safeHref = escapeHtml(node.href);
          const isExternal =
            node.href.startsWith("http://") || node.href.startsWith("https://");
          const attrs = isExternal
            ? ` target="_blank" rel="noopener noreferrer"`
            : "";
          return `<a class="api-md-link" href="${safeHref}"${attrs}>${escapeHtml(node.label)}</a>`;
        }
      }
    })
    .join("");
}

/**
 * Parse Markdown using the whitelist AST and render strict HTML-escaped output.
 * Headings downgrade to styled `<p>` elements so surrounding document TOCs are
 * unaffected.
 */
export function renderSafeMarkdownHtml(
  input: string | null | undefined,
  options?: { compact?: boolean },
): string {
  if (!input) return "";
  const blocks = parseSafeMarkdown(input);
  if (blocks.length === 0) return "";

  const html = blocks
    .map((block) => {
      switch (block.kind) {
        case "heading": {
          const cls =
            block.level <= 2
              ? "api-md-heading api-md-heading-major"
              : "api-md-heading api-md-heading-minor";
          return `<p class="${cls}">${renderInlinesHtml(block.inlines)}</p>`;
        }
        case "paragraph":
          return `<p>${block.lines.map(renderInlinesHtml).join("<br />")}</p>`;
        case "blockquote":
          return `<blockquote class="api-md-quote">${block.lines
            .map((line) => `<p>${renderInlinesHtml(line)}</p>`)
            .join("")}</blockquote>`;
        case "ul":
          return `<ul class="api-md-list">${block.items
            .map((item) => `<li>${renderInlinesHtml(item)}</li>`)
            .join("")}</ul>`;
        case "ol":
          return `<ol class="api-md-list api-md-list-ordered">${block.items
            .map((item) => `<li>${renderInlinesHtml(item)}</li>`)
            .join("")}</ol>`;
        case "code": {
          const langAttr = block.lang
            ? ` data-lang="${escapeHtml(block.lang)}"`
            : "";
          return `<pre class="api-md-pre"><code${langAttr}>${escapeHtml(block.code)}</code></pre>`;
        }
      }
    })
    .join("");

  const cls = options?.compact ? "api-md api-md-compact" : "api-md";
  return `<div class="${cls}">${html}</div>`;
}

function inlinesToPlainText(nodes: MarkdownInlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "text":
        case "code":
          return node.text;
        case "strong":
        case "em":
          return inlinesToPlainText(node.children);
        case "link":
          return node.label;
      }
    })
    .join("");
}

/** Extract single-line plain-text summary without Markdown markers. */
export function markdownPlainText(input: string): string {
  const blocks = parseSafeMarkdown(input);
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "paragraph":
        case "blockquote":
          return block.lines.map(inlinesToPlainText).join(" ");
        case "heading":
          return inlinesToPlainText(block.inlines);
        case "ul":
        case "ol":
          return block.items.map(inlinesToPlainText).join("；");
        case "code":
          return block.code;
      }
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
