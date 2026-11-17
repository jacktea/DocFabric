import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../src/", import.meta.url);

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

test("public entry only exposes the KdocEditor component", () => {
  const entry = readFileSync(
    new URL("../src/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(entry, /KdocEditor/);
  assert.doesNotMatch(entry, /export .*chrome/);
});
