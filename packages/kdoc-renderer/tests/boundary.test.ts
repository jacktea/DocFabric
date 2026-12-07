import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "../src");

test("kdoc-renderer HTML codec and resource adapter have zero React, Tiptap, or UI dependencies", () => {
  const pkg = JSON.parse(
    readFileSync(join(srcDir, "../package.json"), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
  };
  const deps = Object.keys(pkg.dependencies ?? {});
  for (const forbidden of [
    "react",
    "react-dom",
    "@tiptap/core",
    "@tiptap/pm",
    "@tiptap/react",
    "@docfabric/ui",
    "@docfabric/kdoc-editor",
  ]) {
    assert.equal(
      deps.includes(forbidden),
      false,
      `unexpected dep ${forbidden}`,
    );
  }

  for (const file of [
    "resourceAdapter.ts",
    "htmlParser.ts",
    "nestingNormalize.ts",
    "htmlCodec.ts",
    "render.ts",
    "context.ts",
    "index.ts",
  ]) {
    const content = readFileSync(join(srcDir, file), "utf8");
    assert.doesNotMatch(
      content,
      /from\s+["'](?:react|react-dom|@tiptap\/|@docfabric\/ui|@docfabric\/kdoc-editor)/,
      `${file} must remain free of React/Tiptap/UI imports`,
    );
  }
});
