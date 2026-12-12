// Synchronous Prism-backed lexical syntax highlighter for @docfabric/kdoc-renderer
// and @docfabric/kdoc-editor.
//
// Runs synchronously with zero external CDN or runtime downloads so SSR,
// live editing decorations, and static previews share identical `tok-*` spans.
// Unknown or plain-text languages fall back deterministically to plain text.

import { Prism } from "./prism-init.ts";

// Base grammars & CSS/JS/Markup extensions (order respects Prism dependencies)
import "prismjs/components/prism-markup.js";
import "prismjs/components/prism-css.js";
import "prismjs/components/prism-css-extras.js";
import "prismjs/components/prism-scss.js";
import "prismjs/components/prism-less.js";
import "prismjs/components/prism-clike.js";
import "prismjs/components/prism-javascript.js";
import "prismjs/components/prism-typescript.js";
import "prismjs/components/prism-jsx.js";
import "prismjs/components/prism-tsx.js";

// Systems / Backend / Mobile
import "prismjs/components/prism-c.js";
import "prismjs/components/prism-cpp.js";
import "prismjs/components/prism-csharp.js";
import "prismjs/components/prism-objectivec.js";
import "prismjs/components/prism-go.js";
import "prismjs/components/prism-java.js";
import "prismjs/components/prism-kotlin.js";
import "prismjs/components/prism-scala.js";
import "prismjs/components/prism-groovy.js";
import "prismjs/components/prism-dart.js";
import "prismjs/components/prism-solidity.js";
import "prismjs/components/prism-protobuf.js";
import "prismjs/components/prism-rust.js";
import "prismjs/components/prism-swift.js";
import "prismjs/components/prism-zig.js";

// Scripting / Web / Data / Functional
import "prismjs/components/prism-python.js";
import "prismjs/components/prism-markup-templating.js";
import "prismjs/components/prism-php.js";
import "prismjs/components/prism-ruby.js";
import "prismjs/components/prism-lua.js";
import "prismjs/components/prism-perl.js";
import "prismjs/components/prism-r.js";
import "prismjs/components/prism-elixir.js";
import "prismjs/components/prism-haskell.js";

// Shell / Query / Config / Docs
import "prismjs/components/prism-bash.js";
import "prismjs/components/prism-powershell.js";
import "prismjs/components/prism-sql.js";
import "prismjs/components/prism-json.js";
import "prismjs/components/prism-json5.js";
import "prismjs/components/prism-yaml.js";
import "prismjs/components/prism-toml.js";
import "prismjs/components/prism-ini.js";
import "prismjs/components/prism-properties.js";
import "prismjs/components/prism-markdown.js";
import "prismjs/components/prism-latex.js";
import "prismjs/components/prism-diff.js";
import "prismjs/components/prism-docker.js";
import "prismjs/components/prism-nginx.js";
import "prismjs/components/prism-graphql.js";
import "prismjs/components/prism-http.js";
import "prismjs/components/prism-makefile.js";
import "prismjs/components/prism-cmake.js";
import "prismjs/components/prism-hcl.js";
import "prismjs/components/prism-regex.js";
import "prismjs/components/prism-csv.js";

import type { PrismToken, PrismTokenStream } from "prismjs";

export type CodeTokenKind = "kw" | "str" | "num" | "com" | "fn" | "key" | "pun";

/** Hard cap: blocks above this size render escaped plain text, never Prism. */
export const MAX_HIGHLIGHT_CHARS = 200_000;
/** Hard cap: a single line above this size aborts lexical tokenization. */
export const MAX_HIGHLIGHT_LINE_CHARS = 20_000;

function hasOverlongLine(text: string): boolean {
  let lineStart = 0;
  for (;;) {
    const next = text.indexOf("\n", lineStart);
    const lineEnd = next === -1 ? text.length : next;
    if (lineEnd - lineStart > MAX_HIGHLIGHT_LINE_CHARS) return true;
    if (next === -1) return false;
    lineStart = next + 1;
  }
}

export interface CodeToken {
  from: number;
  to: number;
  kind: CodeTokenKind;
}

export interface SupportedCodeLanguage {
  id: string;
  label: string;
  aliases?: readonly string[];
}

/** Curated mainstream language suggestions for editor autocomplete/pickers. */
export const SUPPORTED_CODE_LANGUAGES: readonly SupportedCodeLanguage[] = [
  {
    id: "text",
    label: "纯文本 (Plain Text)",
    aliases: ["txt", "plain", "plaintext"],
  },
  { id: "typescript", label: "TypeScript", aliases: ["ts"] },
  { id: "javascript", label: "JavaScript", aliases: ["js"] },
  { id: "tsx", label: "TSX" },
  { id: "jsx", label: "JSX" },
  { id: "python", label: "Python", aliases: ["py"] },
  { id: "go", label: "Go", aliases: ["golang"] },
  { id: "java", label: "Java" },
  { id: "rust", label: "Rust", aliases: ["rs"] },
  { id: "c", label: "C" },
  { id: "cpp", label: "C++", aliases: ["c++"] },
  { id: "csharp", label: "C#", aliases: ["c#", "cs", "dotnet"] },
  { id: "kotlin", label: "Kotlin", aliases: ["kt"] },
  { id: "swift", label: "Swift" },
  { id: "php", label: "PHP" },
  { id: "ruby", label: "Ruby", aliases: ["rb"] },
  { id: "scala", label: "Scala" },
  { id: "dart", label: "Dart" },
  {
    id: "bash",
    label: "Bash / Shell",
    aliases: ["sh", "shell", "zsh", "curl"],
  },
  { id: "powershell", label: "PowerShell", aliases: ["ps1"] },
  { id: "sql", label: "SQL", aliases: ["postgres", "postgresql", "mysql"] },
  { id: "json", label: "JSON", aliases: ["jsonc", "json5"] },
  { id: "yaml", label: "YAML", aliases: ["yml"] },
  { id: "toml", label: "TOML" },
  { id: "ini", label: "INI" },
  { id: "html", label: "HTML", aliases: ["markup", "xml", "svg"] },
  { id: "css", label: "CSS" },
  { id: "scss", label: "SCSS" },
  { id: "less", label: "Less" },
  { id: "markdown", label: "Markdown", aliases: ["md"] },
  { id: "dockerfile", label: "Dockerfile", aliases: ["docker"] },
  { id: "nginx", label: "Nginx" },
  { id: "graphql", label: "GraphQL", aliases: ["gql"] },
  { id: "protobuf", label: "Protobuf", aliases: ["proto"] },
  { id: "http", label: "HTTP" },
  { id: "diff", label: "Diff" },
  { id: "makefile", label: "Makefile", aliases: ["make"] },
  { id: "cmake", label: "CMake" },
  { id: "hcl", label: "Terraform / HCL", aliases: ["terraform", "tf"] },
  { id: "latex", label: "LaTeX", aliases: ["tex"] },
  { id: "lua", label: "Lua" },
  { id: "perl", label: "Perl" },
  { id: "r", label: "R" },
  { id: "elixir", label: "Elixir" },
  { id: "haskell", label: "Haskell", aliases: ["hs"] },
  { id: "objectivec", label: "Objective-C", aliases: ["objc"] },
  { id: "groovy", label: "Groovy" },
  { id: "zig", label: "Zig" },
  { id: "solidity", label: "Solidity", aliases: ["sol"] },
  { id: "properties", label: "Properties" },
  { id: "csv", label: "CSV" },
  { id: "regex", label: "Regex" },
];

const PLAIN_TEXT_NAMES = new Set([
  "",
  "text",
  "txt",
  "plain",
  "plaintext",
  "none",
]);

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: "typescript",
  typescript: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  go: "go",
  golang: "go",
  py: "python",
  python: "python",
  python3: "python",
  rb: "ruby",
  ruby: "ruby",
  rs: "rust",
  rust: "rust",
  kt: "kotlin",
  kts: "kotlin",
  kotlin: "kotlin",
  cs: "csharp",
  "c#": "csharp",
  csharp: "csharp",
  dotnet: "csharp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cpp: "cpp",
  c: "c",
  h: "c",
  objc: "objectivec",
  "objective-c": "objectivec",
  objectivec: "objectivec",
  java: "java",
  scala: "scala",
  groovy: "groovy",
  swift: "swift",
  dart: "dart",
  php: "php",
  lua: "lua",
  perl: "perl",
  pl: "perl",
  r: "r",
  ex: "elixir",
  exs: "elixir",
  elixir: "elixir",
  hs: "haskell",
  haskell: "haskell",
  zig: "zig",
  sol: "solidity",
  solidity: "solidity",
  sh: "bash",
  shell: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  curl: "bash",
  ps1: "powershell",
  pwsh: "powershell",
  powershell: "powershell",
  sql: "sql",
  postgres: "sql",
  postgresql: "sql",
  mysql: "sql",
  sqlite: "sql",
  json: "json",
  jsonc: "json",
  webmanifest: "json",
  json5: "json5",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "ini",
  conf: "ini",
  properties: "properties",
  env: "properties",
  dotenv: "properties",
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  xhtml: "markup",
  markup: "markup",
  vue: "markup",
  svelte: "markup",
  astro: "markup",
  css: "css",
  scss: "scss",
  sass: "scss",
  less: "less",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  tex: "latex",
  latex: "latex",
  diff: "diff",
  patch: "diff",
  docker: "docker",
  dockerfile: "docker",
  nginx: "nginx",
  gql: "graphql",
  graphql: "graphql",
  proto: "protobuf",
  protobuf: "protobuf",
  http: "http",
  make: "makefile",
  makefile: "makefile",
  cmake: "cmake",
  tf: "hcl",
  terraform: "hcl",
  hcl: "hcl",
  regex: "regex",
  regexp: "regex",
  csv: "csv",
};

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

/** Normalize a raw KDoc codeBlock language attribute to a supported Prism grammar key, or "" for plain text fallback. */
export function normalizeCodeLanguage(language?: string | null): string {
  const cleaned = (language ?? "").trim().toLowerCase();
  if (!cleaned || PLAIN_TEXT_NAMES.has(cleaned)) {
    return "";
  }
  const mapped = LANGUAGE_ALIASES[cleaned] ?? cleaned;
  if (PLAIN_TEXT_NAMES.has(mapped)) {
    return "";
  }
  const grammar = Prism.languages[mapped];
  if (
    !grammar ||
    typeof grammar !== "object" ||
    Object.keys(grammar).length === 0
  ) {
    return "";
  }
  return mapped;
}

function mapPrismType(
  type: string,
  alias?: string | string[],
): CodeTokenKind | null {
  const check = (name: string): CodeTokenKind | null => {
    switch (name) {
      case "comment":
      case "prolog":
      case "doctype":
      case "cdata":
        return "com";
      case "string":
      case "char":
      case "template-string":
      case "attr-value":
      case "regex":
      case "url":
      case "inserted":
        return "str";
      case "number":
      case "hexcode":
      case "unit":
      case "color":
        return "num";
      case "key":
      case "property":
      case "attr-name":
      case "parameter":
      case "variable":
      case "symbol":
      case "selector":
      case "namespace":
      case "environment":
      case "assign-left":
        return "key";
      case "function":
      case "function-variable":
      case "method":
      case "class-name":
        return "fn";
      case "keyword":
      case "boolean":
      case "builtin":
      case "important":
      case "atrule":
      case "rule":
      case "constant":
      case "deleted":
      case "directive":
        return "kw";
      case "punctuation":
      case "operator":
      case "entity":
        return "pun";
      default:
        return null;
    }
  };

  const direct = check(type);
  if (direct) return direct;
  if (typeof alias === "string") {
    return check(alias);
  }
  if (Array.isArray(alias)) {
    for (const a of alias) {
      const mapped = check(a);
      if (mapped) return mapped;
    }
  }
  return null;
}

function streamLength(stream: PrismTokenStream): number {
  if (typeof stream === "string") return stream.length;
  if (Array.isArray(stream)) {
    let total = 0;
    for (const item of stream) {
      total += typeof item === "string" ? item.length : item.length;
    }
    return total;
  }
  return stream.length;
}

function pushToken(
  out: CodeToken[],
  from: number,
  to: number,
  kind: CodeTokenKind | null,
) {
  if (!kind || to <= from) return;
  const prev = out[out.length - 1];
  if (prev && prev.kind === kind && prev.to === from) {
    prev.to = to;
    return;
  }
  out.push({ from, to, kind });
}

function collectTokens(
  stream: PrismTokenStream,
  offset: number,
  inheritedKind: CodeTokenKind | null,
  out: CodeToken[],
): number {
  if (typeof stream === "string") {
    const end = offset + stream.length;
    pushToken(out, offset, end, inheritedKind);
    return end;
  }
  if (Array.isArray(stream)) {
    let cur = offset;
    for (const item of stream) {
      cur = collectTokens(item, cur, inheritedKind, out);
    }
    return cur;
  }

  const tok: PrismToken = stream;
  const tokLen = streamLength(tok.content);

  // Special container tokens in Prism that wrap heterogeneous children:
  // - `tag` in HTML/XML wraps `<` (pun), tag name (string -> kw), `attr-name` (key), `attr-value` (str)
  // - `attr-value` wraps `=` (pun) followed by `"value"` (str) or `special-attr` JS/CSS
  // - `template-string` wraps literal chunks (str) + `interpolation` (pun/inner code)
  if (tok.type === "tag") {
    return collectTokens(tok.content, offset, "kw", out);
  }
  if (tok.type === "attr-value" && Array.isArray(tok.content)) {
    let cur = offset;
    for (let i = 0; i < tok.content.length; i++) {
      const item = tok.content[i];
      if (
        i === 0 &&
        typeof item !== "string" &&
        item.type === "punctuation" &&
        item.content === "="
      ) {
        cur = collectTokens(item, cur, null, out);
      } else if (typeof item !== "string" && item.type === "value") {
        cur = collectTokens(item.content, cur, null, out);
      } else if (typeof item !== "string" && item.type === "punctuation") {
        // Keep quotes of attr-value inside `str` so `"value"` highlights as a string
        const itemLen = streamLength(item.content);
        pushToken(out, cur, cur + itemLen, "str");
        cur += itemLen;
      } else {
        cur = collectTokens(item, cur, "str", out);
      }
    }
    return cur;
  }
  if (tok.type === "interpolation") {
    return collectTokens(tok.content, offset, null, out);
  }
  if (tok.type === "template-string") {
    return collectTokens(tok.content, offset, "str", out);
  }
  if (tok.type === "script" || tok.type === "style") {
    return collectTokens(tok.content, offset, null, out);
  }

  const mapped = mapPrismType(tok.type, tok.alias) ?? inheritedKind;
  if (typeof tok.content === "string") {
    const end = offset + tokLen;
    pushToken(out, offset, end, mapped);
    return end;
  }
  return collectTokens(tok.content, offset, mapped, out);
}

/**
 * Tokenize a code string into flat, non-overlapping semantic intervals.
 * Unknown or empty languages return an empty array (plain text fallback).
 *
 * Extremely large blocks or pathological single lines fall back to plain
 * escaped text instead of letting Prism's synchronous regex engine freeze the
 * editor/SSR thread.
 */
export function tokenizeCode(
  code: string,
  language?: string | null,
): CodeToken[] {
  const text = String(code ?? "");
  if (text.length === 0) return [];
  if (text.length > MAX_HIGHLIGHT_CHARS) return [];
  const lang = normalizeCodeLanguage(language);
  if (!lang) return [];
  const grammar = Prism.languages[lang];
  if (!grammar) return [];
  if (hasOverlongLine(text)) return [];

  const tokens = Prism.tokenize(text, grammar);
  const out: CodeToken[] = [];
  collectTokens(tokens, 0, null, out);
  return out;
}

/**
 * Highlight a code block into semantic `<span class="tok-*">` HTML.
 * Unknown or empty languages fall back deterministically to escaped plain text.
 */
export function highlightCode(code: string, language?: string | null): string {
  const text = String(code ?? "");
  const tokens = tokenizeCode(text, language);
  if (tokens.length === 0) {
    return escapeHtmlText(text);
  }

  let out = "";
  let last = 0;
  for (const tok of tokens) {
    if (tok.from > last) {
      out += escapeHtmlText(text.slice(last, tok.from));
    }
    out += `<span class="tok-${tok.kind}">${escapeHtmlText(text.slice(tok.from, tok.to))}</span>`;
    last = tok.to;
  }
  if (last < text.length) {
    out += escapeHtmlText(text.slice(last));
  }
  return out;
}
