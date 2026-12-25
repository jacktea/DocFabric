// 粘贴用 Markdown → 受限 HTML（2026-11-10 用户反馈修复）。
//
// 目的不是实现完整的 KDoc/Markdown 适配器（保留在 packages/kdoc-markdown），
// 而是让"从 Markdown 源复制纯文本粘贴"保留常见格式：标题、段落、强调、
// 行内代码、链接、引用、代码块、列表（含任务列表）、水平线与 GFM 表格。
// 输出只使用 KDoc 已注册的 HTML 标签；宿主再用 ProseMirror schema 解析，
// 未注册标签与属性不会进入文档（安全边界仍在 schema，而不是字符串拼接）。
//
// 仅当文本明确带有 Markdown 块级标记时才转换，避免普通文本中的 * / _ / #
// 被误改写。

import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { KdocStructureConstraint } from "@docfabric/kdoc-tiptap/permissions";
import {
  normalizeSafeHref,
  planPasteSliceTransaction,
} from "./clipboardPaste.ts";
import { newBlockId, type EditorBlockRestriction } from "./extensions.ts";

const LIST_ITEM = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
const HEADING = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)\s*([A-Za-z0-9_+.#-]*)\s*$/;
const MATH_FENCE_OPEN = /^\s*\$\$(.*)$/;
const HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 文本是否带有可安全识别的 Markdown 块级结构。 */
export function looksLikeMarkdown(text: string): boolean {
  if (!text.trim()) return false;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (text.includes("```")) return true;
  if (/(?:^|\n)\s*\$\$/.test(text)) return true;
  if (/(?:^|[^\\$])\$[^\s$\n](?:[^$\n]*?[^\s$\\])?\$(?!\d)/.test(text))
    return true;
  if (/!\[[^\]]*\]\((?:https?:\/\/|data:image\/)[^)\s]+\)/i.test(text))
    return true;
  if (lines.some((line) => HEADING.test(line))) return true;
  if (lines.some((line) => /^\s*>\s?/.test(line))) return true;
  if (lines.some((line) => LIST_ITEM.test(line))) return true;
  if (lines.some((line) => HR.test(line))) return true;
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (isTableStart(lines, i)) return true;
  }
  return false;
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  const separator = lines[index + 1];
  if (!header.includes("|") || !separator.includes("|")) return false;
  const cells = splitRow(separator);
  return (
    cells.length > 0 &&
    cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, "")))
  );
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    const char = trimmed[i];
    if (char === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (char === "|") {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

/** 行内 Markdown → 受限 HTML。 */
export function inlineMarkdown(text: string): string {
  const segments = text.split(/(`[^`\n]*`)/g);
  return segments
    .map((segment) => {
      if (
        segment.startsWith("`") &&
        segment.endsWith("`") &&
        segment.length >= 2
      )
        return `<code>${escapeHtml(segment.slice(1, -1))}</code>`;
      const imageTags: string[] = [];
      const mathTags: string[] = [];
      let out = escapeHtml(segment);
      out = out.replace(
        /(^|[^\\$])\$([^\s$\n](?:[^$\n]*?[^\s$\\])?)\$(?!\d)/g,
        (match, lead: string, latexRaw: string) => {
          const decoded = latexRaw
            .replace(/&quot;/g, '"')
            .replace(/&gt;/g, ">")
            .replace(/&lt;/g, "<")
            .replace(/&amp;/g, "&");
          if (!decoded.trim()) return match;
          const idx = mathTags.length;
          mathTags.push(
            `<span data-type="inlineMath" data-latex="${escapeHtml(decoded)}"></span>`,
          );
          return `${lead}\uE002KDOC_MD_MATH:${idx}\uE003`;
        },
      );
      out = out.replace(
        /!\[([^\]]*)\]\(([^)\s]+)\)/g,
        (match, alt: string, url: string) => {
          const safe = /^data:image\//i.test(url)
            ? url
            : normalizeSafeHref(url);
          if (
            !safe ||
            (!safe.startsWith("http://") &&
              !safe.startsWith("https://") &&
              !safe.startsWith("data:image/"))
          ) {
            return match;
          }
          const idx = imageTags.length;
          imageTags.push(`<img src="${escapeHtml(safe)}" alt="${alt}">`);
          return `\uE002KDOC_MD_IMG:${idx}\uE003`;
        },
      );
      out = out.replace(
        /\[([^\]]+)\]\(([^)\s]+)\)/g,
        (match, label: string, href: string) => {
          const safe = normalizeSafeHref(href);
          return safe ? `<a href="${escapeHtml(safe)}">${label}</a>` : match;
        },
      );
      out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
      out = out.replace(/~~([^~]+)~~/g, "<s>$1</s>");
      out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
      out = out.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1<em>$2</em>");
      if (imageTags.length > 0) {
        out = out.replace(
          /\uE002KDOC_MD_IMG:(\d+)\uE003/g,
          (_m, idx: string) => imageTags[Number(idx)] ?? "",
        );
      }
      if (mathTags.length > 0) {
        out = out.replace(
          /\uE002KDOC_MD_MATH:(\d+)\uE003/g,
          (_m, idx: string) => mathTags[Number(idx)] ?? "",
        );
      }
      return out;
    })
    .join("");
}

function indentOf(line: string): number {
  const match = /^\s*/.exec(line);
  return match ? match[0].length : 0;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  return (
    FENCE.test(line) ||
    MATH_FENCE_OPEN.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    /^\s*>\s?/.test(line) ||
    LIST_ITEM.test(line) ||
    isTableStart(lines, index)
  );
}

interface ListMatch {
  indent: number;
  ordered: boolean;
  text: string;
}

function matchListItem(line: string): ListMatch | null {
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  return {
    indent: match[1].length,
    ordered: /^\d+\.$/.test(match[2]),
    text: match[3],
  };
}

function parseList(
  lines: string[],
  start: number,
  indent: number,
): { html: string; next: number } {
  const first = matchListItem(lines[start]);
  const ordered = first?.ordered ?? false;
  const firstBody = first?.text ?? "";
  const taskList = /^\[([ xX])\]\s+/.test(firstBody);
  const items: string[] = [];
  let index = start;
  while (index < lines.length) {
    const item = matchListItem(lines[index]);
    if (!item || item.indent !== indent || item.ordered !== ordered) break;
    let body = item.text;
    let checked: boolean | null = null;
    const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
    if (task) {
      checked = task[1].toLowerCase() === "x";
      body = task[2];
    }
    index += 1;
    let inner = inlineMarkdown(body);
    let nestedHtml = "";

    // 缩进更深的后续行：子列表递归转换，普通续行按硬换行处理。
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        let lookahead = index;
        while (lookahead < lines.length && !lines[lookahead].trim())
          lookahead += 1;
        if (lookahead < lines.length && indentOf(lines[lookahead]) > indent) {
          index = lookahead;
          continue;
        }
        break;
      }
      const lineIndent = indentOf(line);
      if (lineIndent <= indent) break;
      const nested = matchListItem(line);
      if (nested && nested.indent > indent) {
        const child = parseList(lines, index, nested.indent);
        nestedHtml += child.html;
        index = child.next;
        continue;
      }
      inner += `<br>${inlineMarkdown(line.trim())}`;
      index += 1;
    }

    if (taskList) {
      items.push(
        `<li data-type="taskItem" data-checked="${checked === true ? "true" : "false"}"><p>${inner}</p>${nestedHtml}</li>`,
      );
    } else {
      items.push(`<li><p>${inner}</p>${nestedHtml}</li>`);
    }
  }
  if (taskList)
    return {
      html: `<ul data-type="taskList">${items.join("")}</ul>`,
      next: index,
    };
  const startNumber = ordered
    ? Number.parseInt(/^\s*(\d+)\./.exec(lines[start] ?? "")?.[1] ?? "1", 10)
    : 1;
  const startAttr =
    ordered && Number.isSafeInteger(startNumber) && startNumber > 1
      ? ` start="${startNumber}"`
      : "";
  const tag = ordered ? "ol" : "ul";
  return {
    html: `<${tag}${startAttr}>${items.join("")}</${tag}>`,
    next: index,
  };
}

function parseTable(
  lines: string[],
  start: number,
): { html: string; next: number } {
  const header = splitRow(lines[start]);
  let index = start + 2;
  const rows: string[] = [];
  while (index < lines.length && lines[index].includes("|")) {
    if (!lines[index].trim()) break;
    rows.push(lines[index]);
    index += 1;
  }
  const headerHtml = `<tr>${header
    .map((cell) => `<th>${inlineMarkdown(cell)}</th>`)
    .join("")}</tr>`;
  const bodyHtml = rows
    .map((row) => {
      const cells = splitRow(row);
      return `<tr>${cells
        .map((cell) => `<td>${inlineMarkdown(cell)}</td>`)
        .join("")}</tr>`;
    })
    .join("");
  return {
    html: `<table><tbody>${headerHtml}${bodyHtml}</tbody></table>`,
    next: index,
  };
}

function parseBlocks(lines: string[]): string {
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const mathFence = MATH_FENCE_OPEN.exec(line);
    if (mathFence) {
      const tail = (mathFence[1] ?? "").trim();
      if (tail.endsWith("$$") && tail.length >= 2) {
        const latex = tail.slice(0, -2).trim();
        out.push(
          `<div data-type="mathBlock" data-latex="${escapeHtml(latex)}"></div>`,
        );
        index += 1;
        continue;
      }
      if (!tail) {
        const body: string[] = [];
        let cursor = index + 1;
        let closed = false;
        while (cursor < lines.length) {
          if (lines[cursor].trim() === "$$") {
            closed = true;
            cursor += 1;
            break;
          }
          body.push(lines[cursor]);
          cursor += 1;
        }
        if (closed) {
          const latex = body.join("\n").trim();
          out.push(
            `<div data-type="mathBlock" data-latex="${escapeHtml(latex)}"></div>`,
          );
          index = cursor;
          continue;
        }
      }
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const language = fence[2] ?? "";
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith(marker)) {
        body.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      if (language.toLowerCase() === "mermaid") {
        out.push(
          `<div data-type="mermaidBlock" data-mermaid-code="${escapeHtml(body.join("\n"))}"></div>`,
        );
        continue;
      }
      out.push(
        `<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ""}>${escapeHtml(body.join("\n"))}</code></pre>`,
      );
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (HR.test(line)) {
      out.push("<hr>");
      index += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quoted.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      out.push(`<blockquote>${parseBlocks(quoted)}</blockquote>`);
      continue;
    }

    if (isTableStart(lines, index)) {
      const table = parseTable(lines, index);
      out.push(table.html);
      index = table.next;
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const list = parseList(lines, index, indentOf(line));
      out.push(list.html);
      index = list.next;
      continue;
    }

    // 段落：连续非空行，遇到下一个块级结构或空行结束。
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      (paragraph.length === 0 || !isBlockStart(lines, index))
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    const html = paragraph
      .map((part, partIndex) => {
        const hardBreak = / {2,}$/.test(part) || /\\$/.test(part);
        const text = inlineMarkdown(part.replace(/\\$/, "").trimEnd());
        if (partIndex === paragraph.length - 1) return text;
        return hardBreak ? `${text}<br>` : `${text} `;
      })
      .join("");
    out.push(`<p>${html}</p>`);
  }
  return out.join("");
}

/**
 * Markdown 源文本 → 受限 HTML。不是 Markdown 或没有可转换内容时返回 null。
 */
export function markdownToHtml(markdown: string): string | null {
  if (!looksLikeMarkdown(markdown)) return null;
  const html = parseBlocks(markdown.replace(/\r\n?/g, "\n").split("\n"));
  return html.trim() ? html : null;
}

/**
 * 纯逻辑：在当前 `EditorState` 选区将 Markdown 文本转换并经 `nestingPolicy`
 * 净化（非法嵌套表格/标签页/超深引用自动展平），返回可直接提交的事务。
 */
export function planMarkdownPasteTransaction(
  state: EditorState,
  markdown: string,
  parseHtmlBody: (html: string) => globalThis.Node,
  allocateId: () => string = newBlockId,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
): { tr: Transaction; flattenedKinds: string[] } | null {
  const html = markdownToHtml(markdown);
  if (!html) return null;
  const dom = parseHtmlBody(html);
  const rawSlice = PMDOMParser.fromSchema(state.schema).parseSlice(dom, {
    preserveWhitespace: "full",
  });
  const planned = planPasteSliceTransaction(
    state,
    rawSlice,
    allocateId,
    restriction,
    structureConstraint,
  );
  if (planned.slice.content.size === 0) return null;
  return { tr: planned.tr, flattenedKinds: planned.flattenedKinds };
}
