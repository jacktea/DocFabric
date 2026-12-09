import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "../src");

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(?:ts|tsx|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

test("P2-T138: @docfabric/ui contains zero transition-all utilities and defines explicit property transitions", () => {
  const files = collectSourceFiles(srcRoot);
  const hits: string[] = [];

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    if (/\btransition-all\b/.test(content)) {
      hits.push(path.relative(srcRoot, file));
    }
  }

  assert.deepEqual(
    hits,
    [],
    `Found forbidden transition-all in @docfabric/ui: ${hits.join(", ")}`,
  );

  for (const componentFile of [
    "components/button.tsx",
    "components/tabs.tsx",
    "components/switch.tsx",
    "components/progress.tsx",
  ]) {
    const src = fs.readFileSync(path.join(srcRoot, componentFile), "utf8");
    assert.match(
      src,
      /transition-\[color,background-color,border-color,opacity,transform\]/,
      `${componentFile} must declare explicit transition properties`,
    );
  }
});

test("P2-T138: @docfabric/ui tokens.css enforces @media (prefers-reduced-motion: reduce)", () => {
  const tokensCss = fs.readFileSync(
    path.join(srcRoot, "styles/tokens.css"),
    "utf8",
  );
  assert.match(
    tokensCss,
    /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/,
  );
  assert.match(tokensCss, /transition-duration:\s*0\.01ms\s*!important/);
  assert.match(tokensCss, /\.animate-pulse\s*\{[\s\S]*?animation:\s*none/);
});
