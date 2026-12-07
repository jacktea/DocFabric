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
