// Replay P4's document-only journey with OpenAPI 0.35.0's additive FAQ facets.
// Keep the historical script, production code, and all other assertions intact.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

assert(!existsSync(".git"), "Run in the isolated source copy");
let journey = readFileSync("scripts/reader-search-query-core.mjs", "utf8");
assert.equal(
  createHash("sha256").update(journey).digest("hex"),
  "5619a9c3be895dff4c2157c29b56282d5e3cbddb3f768d9de072ddc6cd5ef256",
);
for (const [before, after] of [
  [
    "document: enDocs.length + zhDocs.length,",
    "document: enDocs.length + zhDocs.length, faq: 0,",
  ],
  [
    "facets: { kinds: { document: 0 }, locales: {} },",
    "facets: { kinds: { document: 0, faq: 0 }, locales: {}, faqCategories: {} },",
  ],
]) {
  assert.equal(journey.split(before).length, 2);
  journey = journey.replace(before, after);
}
const temporary = resolve("scripts/.p5-exit-reader-journey.mjs");
writeFileSync(temporary, journey, { flag: "wx" });
try {
  const result = spawnSync(process.execPath, [temporary], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  unlinkSync(temporary);
}
