import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(adminRoot, "../..");

function collectFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "tests" || entry.name === "node_modules") continue;
      out.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

test("Tailwind CSS 4 build setup replaces Tailwind 3 / PostCSS config cleanly", () => {
  assert.equal(
    fs.existsSync(path.join(adminRoot, "tailwind.config.js")),
    false,
    "tailwind.config.js must be removed after Tailwind CSS 4 migration",
  );
  assert.equal(
    fs.existsSync(path.join(adminRoot, "postcss.config.js")),
    false,
    "postcss.config.js must be removed after Tailwind CSS 4 migration",
  );

  const pkg = JSON.parse(
    fs.readFileSync(path.join(adminRoot, "package.json"), "utf8"),
  );
  assert.ok(pkg.devDependencies["@tailwindcss/vite"]);
  assert.ok(pkg.devDependencies.tailwindcss);
  assert.equal(pkg.devDependencies.postcss, undefined);
  assert.equal(pkg.devDependencies.autoprefixer, undefined);

  const viteConfig = fs.readFileSync(
    path.join(adminRoot, "vite.config.ts"),
    "utf8",
  );
  assert.match(viteConfig, /from\s+["']@tailwindcss\/vite["']/);
  assert.match(viteConfig, /tailwindcss\(\)/);
});

test("index.css uses CSS-first @theme inline tokens, explicit @source coverage, and v4 Preflight guards", () => {
  const css = fs.readFileSync(path.join(adminRoot, "src/index.css"), "utf8");
  assert.doesNotMatch(css, /@tailwind\s+(base|components|utilities)\b/);
  assert.match(css, /@import\s+"tailwindcss"\s+source\(none\);/);
  assert.match(css, /@source\s+"\.\.\/index\.html";/);
  assert.match(css, /@source\s+"\.\/\*\*\/\*\.\{ts,tsx\}";/);
  assert.doesNotMatch(
    css,
    /@source\s+"[^"]*packages\/kdoc-editor/,
    "admin-web must not scan kdoc-editor sources for Tailwind utilities",
  );
  assert.match(
    css,
    /@source\s+"\.\.\/\.\.\/\.\.\/packages\/ui\/src\/\*\*\/\*\.\{ts,tsx\}";/,
  );
  assert.match(css, /@theme\s+inline\s*\{/);
  assert.match(css, /--color-surface:/);
  assert.doesNotMatch(css, /--color-brand-600:/);
  assert.doesNotMatch(css, /--color-indigo-600:/);
  assert.doesNotMatch(css, /--color-slate-50:/);
  assert.doesNotMatch(css, /\.material-symbols-outlined/);
  assert.doesNotMatch(css, /:root\[data-console-appearance="dark"\]/);
  assert.match(css, /border-color:\s*var\(--console-line/);
  assert.match(css, /button:not\(:disabled\)/);
});

test("admin-web and kdoc-editor sources avoid removed Tailwind v3 important-prefix and *-opacity-* syntax", () => {
  const sourceFiles = [
    ...collectFiles(path.join(adminRoot, "src"), [".ts", ".tsx"]),
    ...collectFiles(path.join(repoRoot, "packages/kdoc-editor/src"), [
      ".ts",
      ".tsx",
    ]),
  ];

  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, "utf8");
    const rel = path.relative(repoRoot, filePath);
    assert.doesNotMatch(
      content,
      /\b(?:bg|text|border|ring|divide|placeholder)-opacity-\d+\b/,
      `${rel} must not use removed Tailwind v3 *-opacity-* utilities`,
    );
    assert.doesNotMatch(
      content,
      /(?:className\s*=\s*["'`][^"'`]*|\s)!(?:justify|items|flex|grid|block|inline|hidden|w|h|min-w|max-w|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|text|bg|border|rounded|shadow|z)-/,
      `${rel} must use Tailwind v4 suffix important syntax (e.g. justify-start!) instead of v3 prefix !`,
    );
  }
});
