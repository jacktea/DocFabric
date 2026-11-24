// Zero-dependency lexical syntax highlighter for @docfabric/kdoc-renderer.
//
// Runs synchronously during KDoc -> HTML rendering so published sites and
// previews ship static semantic `tok-*` spans without any external CDN or
// heavy client runtime. Every emitted character passes through `escapeHtml`.

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#039;",
};

function escapeHtmlText(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: "ts",
  typescript: "ts",
  mts: "ts",
  cts: "ts",
  tsx: "tsx",
  js: "js",
  javascript: "js",
  mjs: "js",
  cjs: "js",
  jsx: "tsx",
  go: "go",
  golang: "go",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  bash: "bash",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  curl: "bash",
  sql: "sql",
  postgres: "sql",
  postgresql: "sql",
  html: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  python: "python",
  py: "python",
  http: "http",
};

const KEYWORDS: Record<string, ReadonlySet<string>> = {
  ts: new Set([
    "import",
    "from",
    "export",
    "default",
    "async",
    "await",
    "function",
    "const",
    "let",
    "var",
    "return",
    "if",
    "else",
    "for",
    "of",
    "in",
    "while",
    "switch",
    "case",
    "break",
    "continue",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "class",
    "extends",
    "implements",
    "interface",
    "type",
    "enum",
    "readonly",
    "as",
    "typeof",
    "keyof",
    "true",
    "false",
    "null",
    "undefined",
    "void",
    "boolean",
    "string",
    "number",
  ]),
  js: new Set([
    "import",
    "from",
    "export",
    "default",
    "async",
    "await",
    "function",
    "const",
    "let",
    "var",
    "return",
    "if",
    "else",
    "for",
    "of",
    "in",
    "while",
    "switch",
    "case",
    "break",
    "continue",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "class",
    "extends",
    "typeof",
    "true",
    "false",
    "null",
    "undefined",
  ]),
  go: new Set([
    "package",
    "import",
    "func",
    "return",
    "var",
    "const",
    "type",
    "struct",
    "interface",
    "map",
    "chan",
    "go",
    "defer",
    "select",
    "case",
    "default",
    "if",
    "else",
    "for",
    "range",
    "switch",
    "break",
    "continue",
    "true",
    "false",
    "nil",
    "err",
    "string",
    "int",
    "int64",
    "bool",
    "error",
    "byte",
    "any",
  ]),
  json: new Set(["true", "false", "null"]),
  yaml: new Set(["true", "false", "null", "yes", "no", "on", "off"]),
  bash: new Set([
    "if",
    "then",
    "else",
    "elif",
    "fi",
    "for",
    "in",
    "do",
    "done",
    "while",
    "case",
    "esac",
    "export",
    "local",
    "readonly",
    "return",
    "exit",
    "curl",
    "npx",
    "pnpm",
    "npm",
    "go",
    "git",
    "docker",
    "echo",
    "true",
    "false",
  ]),
  sql: new Set([
    "SELECT",
    "FROM",
    "WHERE",
    "INSERT",
    "INTO",
    "VALUES",
    "UPDATE",
    "SET",
    "DELETE",
    "CREATE",
    "ALTER",
    "DROP",
    "TABLE",
    "INDEX",
    "VIEW",
    "TRIGGER",
    "FUNCTION",
    "RETURNS",
    "BEGIN",
    "END",
    "IF",
    "NOT",
    "NULL",
    "DEFAULT",
    "PRIMARY",
    "KEY",
    "FOREIGN",
    "REFERENCES",
    "ON",
    "JOIN",
    "LEFT",
    "RIGHT",
    "INNER",
    "AND",
    "OR",
    "AS",
    "ORDER",
    "BY",
    "GROUP",
    "LIMIT",
    "OFFSET",
    "TRUE",
    "FALSE",
    "select",
    "from",
    "where",
    "insert",
    "into",
    "values",
    "update",
    "set",
    "delete",
    "create",
    "alter",
    "drop",
    "table",
    "index",
    "not",
    "null",
    "default",
    "and",
    "or",
    "as",
    "order",
    "by",
    "limit",
    "true",
    "false",
  ]),
  css: new Set([
    "@media",
    "@import",
    "@layer",
    "@supports",
    "!important",
    "var",
    "rgb",
    "rgba",
    "color-mix",
    "calc",
    "min",
    "max",
    "clamp",
    "none",
    "auto",
    "inherit",
    "solid",
    "flex",
    "grid",
  ]),
  python: new Set([
    "import",
    "from",
    "as",
    "def",
    "class",
    "return",
    "if",
    "elif",
    "else",
    "for",
    "in",
    "while",
    "try",
    "except",
    "finally",
    "raise",
    "with",
    "async",
    "await",
    "pass",
    "break",
    "continue",
    "and",
    "or",
    "not",
    "is",
    "None",
    "True",
    "False",
  ]),
  http: new Set([
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS",
    "HTTP/1.1",
    "HTTP/2",
  ]),
};

KEYWORDS.tsx = KEYWORDS.ts;

type TokenKind = "kw" | "str" | "num" | "com" | "fn" | "key" | "pun";

function wrapToken(kind: TokenKind | null, raw: string): string {
  const escaped = escapeHtmlText(raw);
  return kind ? `<span class="tok-${kind}">${escaped}</span>` : escaped;
}

/** Normalize a raw KDoc codeBlock language attribute to a supported key or "". */
export function normalizeCodeLanguage(language?: string | null): string {
  const cleaned = (language ?? "").trim().toLowerCase();
  return LANGUAGE_ALIASES[cleaned] ?? "";
}

function highlightHtmlMarkup(code: string): string {
  const pattern =
    /(<!--[\s\S]*?-->|<\/?[A-Za-z][A-Za-z0-9:_-]*|\/>|>|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_:][A-Za-z0-9_.:-]*(?=\s*=)|=)/g;
  let out = "";
  let last = 0;
  let inTag = false;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    if (match.index > last) {
      out += escapeHtmlText(code.slice(last, match.index));
    }
    const tok = match[0];
    if (tok.startsWith("<!--")) {
      out += wrapToken("com", tok);
    } else if (tok.startsWith("</") || tok.startsWith("<")) {
      inTag = true;
      const prefix = tok.startsWith("</") ? "</" : "<";
      out +=
        wrapToken("pun", prefix) + wrapToken("kw", tok.slice(prefix.length));
    } else if (tok === ">" || tok === "/>") {
      inTag = false;
      out += wrapToken("pun", tok);
    } else if (inTag && (tok[0] === '"' || tok[0] === "'")) {
      out += wrapToken("str", tok);
    } else if (inTag && tok === "=") {
      out += wrapToken("pun", tok);
    } else if (inTag && /^[A-Za-z_:]/.test(tok)) {
      out += wrapToken("key", tok);
    } else {
      out += escapeHtmlText(tok);
    }
    last = match.index + tok.length;
  }
  if (last < code.length) {
    out += escapeHtmlText(code.slice(last));
  }
  return out;
}

function buildTokenPattern(lang: string): RegExp {
  if (lang === "bash") {
    return /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|--?[A-Za-z][A-Za-z0-9_-]*|[A-Za-z_][A-Za-z0-9_.-]*|[{}()[\].,:;=?+\-*/\\|&<>~!$]+)/g;
  }
  if (lang === "yaml" || lang === "python") {
    return /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|[A-Za-z_][A-Za-z0-9_.-]*|[{}()[\].,:;=?+\-*/\\|&<>~!$]+)/g;
  }
  if (lang === "sql") {
    return /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b|[{}()[\].,:;=?+\-*/|&<>]+)/g;
  }
  if (lang === "css") {
    return /(\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s)?\b|@[A-Za-z-]+|![A-Za-z-]+|[A-Za-z_-][A-Za-z0-9_-]*|[{}()[\].,:;=?+\-*/&<>]+)/g;
  }
  if (lang === "http") {
    return /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|HTTP\/[0-9.]+|[A-Za-z_][A-Za-z0-9_/-]*|\b\d+(?:\.\d+)?\b|[{}()[\].,:;=?+\-*/\\|&<>]+)/g;
  }
  return /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b|[{}()[\].,:;=?+\-*/\\|&<>!~^%]+)/g;
}

/**
 * Highlight a code block into semantic `<span class="tok-*">` HTML.
 * Unknown or empty languages fall back deterministically to escaped plain text.
 */
export function highlightCode(code: string, language?: string | null): string {
  const text = String(code ?? "");
  const lang = normalizeCodeLanguage(language);
  if (!lang || text.length === 0) {
    return escapeHtmlText(text);
  }
  if (lang === "html") {
    return highlightHtmlMarkup(text);
  }

  const kwSet = KEYWORDS[lang] ?? KEYWORDS.ts;
  const pattern = buildTokenPattern(lang);
  let out = "";
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      out += escapeHtmlText(text.slice(last, match.index));
    }
    const tok = match[0];
    const after = text.slice(match.index + tok.length);
    const nextChar = after[0] ?? "";
    const isLineStart =
      match.index === 0 ||
      text[match.index - 1] === "\n" ||
      /^\n?[ \t]*$/.test(
        text.slice(
          Math.max(0, text.lastIndexOf("\n", match.index - 1) + 1),
          match.index,
        ),
      );

    if (
      tok.startsWith("//") ||
      tok.startsWith("/*") ||
      (tok.startsWith("#") &&
        (lang === "bash" || lang === "yaml" || lang === "python")) ||
      (tok.startsWith("--") && lang === "sql")
    ) {
      out += wrapToken("com", tok);
    } else if (tok[0] === '"' || tok[0] === "'" || tok[0] === "`") {
      if (lang === "json" && /^[ \t]*:/.test(after)) {
        out += wrapToken("key", tok);
      } else {
        out += wrapToken("str", tok);
      }
    } else if (lang === "css" && tok.startsWith("#")) {
      out += wrapToken("num", tok);
    } else if (/^\d/.test(tok)) {
      out += wrapToken("num", tok);
    } else if (
      /^[A-Za-z_@$!-]/.test(tok) &&
      !(tok.length === 1 && tok === "-")
    ) {
      if (
        (lang === "yaml" || lang === "css" || lang === "http") &&
        nextChar === ":" &&
        (lang !== "yaml" || isLineStart || /^[A-Za-z0-9_.-]+$/.test(tok))
      ) {
        out += wrapToken(lang === "http" && kwSet.has(tok) ? "kw" : "key", tok);
      } else if (kwSet.has(tok)) {
        out += wrapToken("kw", tok);
      } else if (nextChar === "(" && lang !== "yaml" && lang !== "json") {
        out += wrapToken("fn", tok);
      } else if (lang === "bash" && tok.startsWith("-")) {
        out += wrapToken("key", tok);
      } else {
        out += escapeHtmlText(tok);
      }
    } else {
      out += wrapToken("pun", tok);
    }
    last = match.index + tok.length;
  }

  if (last < text.length) {
    out += escapeHtmlText(text.slice(last));
  }
  return out;
}
