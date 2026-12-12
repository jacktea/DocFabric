// 共享 KDoc → Markdown 语法基元（唯一实现）。
//
// 本模块不解析 KDoc、不读取宿主上下文、不依赖 DOM；只负责 Markdown 语法
// 需要保持逐字节一致的转义、围栏、缩进与标记顺序。读者端
// `@docfabric/kdoc-renderer` 与编辑器源码 Diff `@docfabric/kdoc-diff`
// 必须复用这里的函数，禁止各自复制一套。

/**
 * 规范 inline mark 的包裹顺序。读者端与源码 Diff 共用一张表，避免
 * 同一 KDoc 在两个包中产出不同的嵌套顺序（例如 bold/italic/link）。
 */
export const MARK_ORDER: Record<string, number> = {
  code: 1,
  bold: 2,
  strong: 2,
  italic: 3,
  em: 3,
  strike: 4,
  highlight: 5,
  underline: 6,
  textStyle: 7,
  link: 8,
};

/** Unknown marks sort last; `strong`/`em` are aliases of `bold`/`italic`. */
export function markOrder(type: string): number {
  return MARK_ORDER[type] ?? 99;
}

/**
 * Marks that have no native Markdown syntax and degrade to the author text.
 * Both serializers drop `underline` instead of injecting raw HTML so the
 * reader-facing Markdown stays portable.
 */
export const NATURAL_DEGRADATION_MARKS = new Set(["underline"]);

export function applyNaturalDegradationMark(text: string): string {
  return text;
}

export function escapeBracketText(text: string): string {
  return text.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

export function escapeTableCellPipes(text: string): string {
  if (!text.includes("|")) return text;
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "|" && (i === 0 || text[i - 1] !== "\\")) {
      out += "\\|";
    } else {
      out += text[i];
    }
  }
  return out;
}

export function wrapInlineCode(text: string): string {
  let maxRun = 0;
  let current = 0;
  for (const ch of text) {
    if (ch === "`") {
      current += 1;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  const fence = "`".repeat(maxRun + 1);
  const needsPadding = maxRun > 0 || text.startsWith("`") || text.endsWith("`");
  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

export function codeFenceFor(code: string): string {
  let maxRun = 2;
  const matches = code.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) maxRun = run.length;
    }
  }
  return "`".repeat(maxRun + 1);
}

export function prefixLines(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? prefix.trimEnd() : `${prefix}${line}`))
    .join("\n");
}

export function indentContinuationLines(
  text: string,
  firstPrefix: string,
  contIndent: string,
): string {
  const lines = text.split("\n");
  return lines
    .map((line, index) => {
      if (index === 0) return `${firstPrefix}${line}`;
      return line === "" ? "" : `${contIndent}${line}`;
    })
    .join("\n");
}

/**
 * Contract callout kinds map onto the four GFM alert tags. `info` must map to
 * NOTE (GFM has no INFO tag); unknown kinds fall back to NOTE as well.
 */
export const CALLOUT_ALERT_TAGS: Record<string, string> = {
  info: "NOTE",
  tip: "TIP",
  warning: "WARNING",
  danger: "CAUTION",
};

export function calloutAlertTag(kind: unknown): string {
  return typeof kind === "string"
    ? (CALLOUT_ALERT_TAGS[kind] ?? "NOTE")
    : "NOTE";
}
