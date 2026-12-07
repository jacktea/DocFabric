import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(pkgRoot, "src");
const distDir = join(pkgRoot, "dist");

function collectFiles(dir: string, extRe: RegExp): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, extRe));
    } else if (extRe.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const FORBIDDEN_PATTERNS = [
  { pattern: /@tiptap\/react/, why: "must not depend on @tiptap/react" },
  { pattern: /@tiptap\/pm/, why: "must not depend on @tiptap/pm" },
  { pattern: /@tiptap\/core/, why: "must not depend on @tiptap/core" },
  { pattern: /@docfabric\/ui/, why: "must not depend on @docfabric/ui" },
  {
    pattern: /@docfabric\/kdoc-editor/,
    why: "must not reverse-depend on @docfabric/kdoc-editor",
  },
  { pattern: /apps\/admin-web/, why: "must not reference apps/admin-web" },
  { pattern: /window\.location/, why: "must not access window.location" },
];

test("package.json declares zero forbidden runtime dependencies and optional React peerDependencies", () => {
  const pkg = JSON.parse(
    readFileSync(join(pkgRoot, "package.json"), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    exports?: Record<string, unknown>;
  };

  const deps = Object.keys(pkg.dependencies ?? {});
  for (const forbidden of [
    "@tiptap/react",
    "@tiptap/pm",
    "@tiptap/core",
    "@docfabric/ui",
    "@docfabric/kdoc-editor",
    "react",
    "react-dom",
    "tailwindcss",
  ]) {
    assert.equal(
      deps.includes(forbidden),
      false,
      `unexpected dependency: ${forbidden}`,
    );
  }

  assert.equal(pkg.peerDependencies?.react, ">=18.2.0 <20");
  assert.equal(pkg.peerDependencies?.["react-dom"], ">=18.2.0 <20");
  assert.equal(pkg.peerDependenciesMeta?.react?.optional, true);
  assert.equal(pkg.peerDependenciesMeta?.["react-dom"]?.optional, true);

  for (const subpath of [
    ".",
    "./core",
    "./vanilla",
    "./web-component",
    "./styles.css",
  ]) {
    assert.ok(pkg.exports?.[subpath], `missing export subpath ${subpath}`);
  }
});

test("all source files and built artifacts obey dependency redlines", () => {
  const sourceFiles = collectFiles(srcDir, /\.(ts|tsx)$/);
  const distFiles = collectFiles(distDir, /\.(js|d\.ts)$/);
  assert.ok(sourceFiles.length > 0, "expected source files");
  assert.ok(distFiles.length > 0, "expected built dist artifacts");

  for (const file of [...sourceFiles, ...distFiles]) {
    const text = readFileSync(file, "utf8");
    for (const rule of FORBIDDEN_PATTERNS) {
      assert.doesNotMatch(
        text,
        rule.pattern,
        `${file.replace(pkgRoot + "/", "")}: ${rule.why}`,
      );
    }
  }
});

test("core, vanilla, and web-component modules contain zero React imports", () => {
  const nonReactFiles = [
    ...collectFiles(join(srcDir, "core"), /\.(ts|tsx)$/),
    ...collectFiles(join(srcDir, "vanilla"), /\.(ts|tsx)$/),
    ...collectFiles(join(srcDir, "web-component"), /\.(ts|tsx)$/),
    ...collectFiles(join(distDir, "core"), /\.(js|d\.ts)$/),
    ...collectFiles(join(distDir, "vanilla"), /\.(js|d\.ts)$/),
    ...collectFiles(join(distDir, "web-component"), /\.(js|d\.ts)$/),
  ];
  assert.ok(nonReactFiles.length > 0, "expected non-React module files");
  for (const file of nonReactFiles) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(
      text,
      /from\s+["']react(?:-dom)?(?:\/[^"']*)?["']/,
      `${file.replace(pkgRoot + "/", "")} must stay React-free`,
    );
  }
});

test("@docfabric/kdoc-diff/core runs cleanly in pure Node without DOM or React globals", async () => {
  assert.equal(typeof (globalThis as { window?: unknown }).window, "undefined");
  assert.equal(
    typeof (globalThis as { document?: unknown }).document,
    "undefined",
  );

  const core = await import("../dist/core/index.js");
  const warnings: unknown[] = [];
  const left = core.normalizeDiffInput(
    {
      label: "Before HTML",
      format: "html",
      content:
        '<h1>Title</h1><p>Hello world</p><script>alert(1)</script><img src="https://cdn.example.com/a.png" alt="Diagram">',
    },
    {
      side: "left",
      onImportWarnings: (_side, items) => warnings.push(...items),
    },
  );
  const right = core.normalizeDiffInput({
    label: "After KDoc",
    format: "kdoc",
    content: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "heading",
          id: left.blocks[0]?.attrs?.id ?? "h1",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Title Updated" }],
        },
        {
          type: "paragraph",
          id: left.blocks[1]?.attrs?.id ?? "p1",
          content: [{ type: "text", text: "Hello KDoc world" }],
        },
      ],
    },
  });

  assert.ok(warnings.length > 0, "expected HTML sanitization warning");
  const diff = core.buildKdocDocumentDiff(left.blocks, right.blocks, {
    collapseUnchanged: false,
  });
  assert.ok(diff.stats.modified >= 1);
  const html = diff.blocks
    .map((b) => core.renderBlockDiffHtml(b, "unified"))
    .join("\n");
  assert.match(html, /https:\/\/cdn\.example\.com\/a\.png/);
  assert.doesNotMatch(html, /<script>/i);

  const sourceDiff = core.buildKdocSourceDiff(left.blocks, right.blocks);
  const sourceHtml = core.renderSourceDiffHtml(sourceDiff);
  assert.match(sourceHtml.replace(/<[^>]+>/g, ""), /Title Updated/);
});
