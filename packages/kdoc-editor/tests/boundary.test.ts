import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../src/", import.meta.url);
const distRoot = new URL("../dist/", import.meta.url);

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path);
  }
  return out;
}

const files = sources(root.pathname);
const forbidden = [
  {
    pattern: /from\s+"[^"]*admin-web/,
    why: "engine must not import host application code",
  },
  {
    pattern: /from\s+"[^"]*services\//,
    why: "engine must use its own service interfaces",
  },
  {
    pattern: /window\.location\.hash/,
    why: "preview mode must be passed as a prop",
  },
  {
    pattern:
      /import\s+type\s*[^;]*\b(EditorService|AssetService|SnippetService)\b/,
    why: "engine must not depend on concrete host services",
  },
  {
    pattern:
      /from\s+["'](?:radix-ui(?:\/[^"']*)?|@radix-ui\/[^"']+|@base-ui\/[^"']+)["']/,
    why: "editor chrome must consume Radix primitives through @docfabric/ui",
  },
];

test("engine sources stay inside the package boundary", () => {
  assert.ok(files.length > 0, "expected engine sources");
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const rule of forbidden) {
      assert.ok(
        !rule.pattern.test(text),
        `${file.replace(root.pathname, "")}: ${rule.why}`,
      );
    }
  }
});

test("public entry only exposes KdocEditor and embed types/helpers", () => {
  const entry = readFileSync(
    new URL("../src/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(entry, /KdocEditor/);
  assert.doesNotMatch(entry, /export .*chrome/);
});

test("package has zero @docfabric/ui or Radix dependencies across src, dist, and package.json, and declares React 18/19 peerDependencies", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    exports?: Record<string, unknown>;
  };

  assert.equal(pkg.dependencies?.["@docfabric/ui"], undefined);
  assert.equal(pkg.dependencies?.react, undefined);
  assert.equal(pkg.dependencies?.["react-dom"], undefined);
  assert.equal(pkg.peerDependencies?.react, ">=18.2.0 <20");
  assert.equal(pkg.peerDependencies?.["react-dom"], ">=18.2.0 <20");
  for (const subpath of [
    ".",
    "./core",
    "./react",
    "./vanilla",
    "./web-component",
    "./styles.css",
    "./theme.css",
  ]) {
    assert.ok(pkg.exports?.[subpath], `missing export ${subpath}`);
  }

  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(
      text,
      /from\s+["']@docfabric\/ui/,
      `${file.replace(root.pathname, "")} must not import @docfabric/ui`,
    );
  }

  const distFiles = readdirSync(distRoot.pathname, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((d) => d.isFile() && /\.js$/.test(d.name))
    .map((d) => join(d.parentPath, d.name));
  assert.ok(distFiles.length > 0, "expected built dist/*.js files");
  for (const file of distFiles) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /@docfabric\/ui/);
    assert.doesNotMatch(text, /@radix-ui\//);
  }
});

const SEMANTIC_CLASS_PREFIXES = [
  "kdoc-",
  "editor-",
  "block-",
  "image-",
  "table-",
  "attachment-",
  "context-",
  "tiptap",
  "is-",
  "tone-",
  "column-resize-handle",
  "comparison-",
  "document-editor",
  "snippet-",
  "ProseMirror",
  "katex",
  "color-range",
  "color-checker",
  "active",
];

const FORBIDDEN_TAILWIND_EXACT = new Set([
  "console-palette",
  "flex",
  "inline-flex",
  "grid",
  "block",
  "inline-block",
  "hidden",
  "relative",
  "absolute",
  "fixed",
  "sticky",
  "border",
  "rounded",
  "shadow",
  "ring",
  "truncate",
  "uppercase",
  "animate-in",
  "animate-out",
  "fade-in",
  "fade-out",
  "zoom-in",
  "zoom-out",
  "flex-1",
  "shrink-0",
  "grow",
  "grow-0",
  "bg-white",
  "bg-black",
  "bg-card",
  "bg-surface",
  "bg-popover",
  "bg-muted",
  "bg-accent",
  "bg-primary",
  "text-foreground",
  "text-muted-foreground",
  "text-card-foreground",
  "text-popover-foreground",
  "text-accent-foreground",
  "text-primary",
  "text-primary-foreground",
  "text-destructive",
  "text-destructive-surface-foreground",
  "text-xs",
  "text-sm",
  "text-base",
  "text-lg",
  "font-normal",
  "font-medium",
  "font-semibold",
  "font-bold",
  "font-mono",
  "leading-none",
  "leading-snug",
  "cursor-pointer",
  "cursor-grabbing",
  "cursor-not-allowed",
  "select-none",
  "pointer-events-none",
  "pointer-events-auto",
  "whitespace-nowrap",
  "break-words",
  "overflow-hidden",
  "overflow-y-auto",
  "transition-colors",
  "transition-transform",
]);

const FORBIDDEN_TAILWIND_PREFIXES = [
  "inset-",
  "top-",
  "-top-",
  "left-",
  "-left-",
  "right-",
  "-right-",
  "bottom-",
  "-bottom-",
  "z-",
  "w-",
  "h-",
  "size-",
  "min-w-",
  "max-w-",
  "min-h-",
  "max-h-",
  "p-",
  "px-",
  "py-",
  "pt-",
  "pb-",
  "pl-",
  "pr-",
  "m-",
  "mx-",
  "my-",
  "mt-",
  "mb-",
  "ml-",
  "mr-",
  "gap-",
  "space-x-",
  "space-y-",
  "items-",
  "justify-",
  "shrink-",
  "grow-",
  "bg-",
  "text-",
  "border-",
  "rounded-",
  "shadow-",
  "ring-",
  "opacity-",
  "leading-",
  "tracking-",
  "line-clamp-",
  "scale-",
  "translate-",
  "-translate-",
  "animate-",
  "fade-in-",
  "fade-out-",
  "zoom-in-",
  "zoom-out-",
  "slide-in-",
  "slide-out-",
  "duration-",
  "hover:",
  "focus:",
  "active:",
  "disabled:",
  "dark:",
];

function isSemanticClassToken(token: string): boolean {
  return SEMANTIC_CLASS_PREFIXES.some((prefix) => token.startsWith(prefix));
}

function isForbiddenUtilityToken(token: string): boolean {
  if (!token || isSemanticClassToken(token)) return false;
  if (FORBIDDEN_TAILWIND_EXACT.has(token)) return true;
  return FORBIDDEN_TAILWIND_PREFIXES.some((prefix) => token.startsWith(prefix));
}

function extractStaticClassSnippets(source: string): string[] {
  const snippets: string[] = [];
  const staticAttrPattern = /\bclass(?:Name)?\s*=\s*["']([^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = staticAttrPattern.exec(source)) !== null) {
    snippets.push(match[1]);
  }
  const exprAttrPattern = /\bclassName\s*=\s*\{([^}]+)\}/g;
  while ((match = exprAttrPattern.exec(source)) !== null) {
    const expr = match[1];
    const stringLiterals = expr.matchAll(/["'`]([^"'`${}]+)["'`]/g);
    for (const lit of stringLiterals) {
      snippets.push(lit[1]);
    }
  }
  const domAssignPattern = /\.className\s*=\s*["'`]([^"'`${}]+)["'`]/g;
  while ((match = domAssignPattern.exec(source)) !== null) {
    snippets.push(match[1]);
  }
  return snippets;
}

test("kdoc-editor sources contain zero Tailwind utilities, tw-animate-css classes, or console-palette", () => {
  const violations: string[] = [];
  for (const file of files) {
    const rel = file.replace(root.pathname, "");
    if (rel === "web-component/shadowCss.ts") continue;
    const text = readFileSync(file, "utf8");
    const snippets = extractStaticClassSnippets(text);
    for (const snippet of snippets) {
      for (const token of snippet.split(/\s+/)) {
        if (isForbiddenUtilityToken(token)) {
          violations.push(`${rel}: ${token}`);
        }
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found forbidden Tailwind / tw-animate-css / console-palette tokens:\n${violations.join("\n")}`,
  );
});
