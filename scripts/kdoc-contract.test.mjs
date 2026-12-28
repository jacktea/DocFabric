import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkKdocSchemaMirror,
  compileKDoc,
  duplicateBlockIds,
  schemaPath,
} from "./kdoc-contract.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("mirrored KDoc schema matches @jacktea/kdoc-tiptap/schema.json and validates fixtures", () => {
  const report = checkKdocSchemaMirror(repoRoot);
  assert.equal(report.mirrorHash, report.externalHash);
  assert.equal(report.fixturesChecked, 3);
});

test("compileKDoc rejects invalid schema and duplicateBlockIds catches duplicates", () => {
  assert.throws(() => compileKDoc({ type: "not-a-json-schema-type" }));
  const validate = compileKDoc();
  const valid = JSON.parse(
    readFileSync(
      new URL("../api/schemas/fixtures/kdoc-valid.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(validate(valid), true, JSON.stringify(validate.errors));
  assert.deepEqual(duplicateBlockIds(valid), []);
  assert.deepEqual(
    duplicateBlockIds({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        { type: "paragraph", id: "dup-1", content: [] },
        { type: "paragraph", id: "dup-1", content: [] },
      ],
    }),
    ["dup-1"],
  );
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  assert.equal(schema.properties.version.const, 1);
});

test("checkKdocSchemaMirror fails closed when mirror drifts from external package", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "docfabric-kdoc-mirror-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  cpSync(join(repoRoot, "api/schemas"), join(tmp, "api/schemas"), {
    recursive: true,
  });
  cpSync(
    join(repoRoot, "apps/admin-web/package.json"),
    join(tmp, "apps/admin-web/package.json"),
  );
  symlinkSync(
    join(repoRoot, "apps/admin-web/node_modules"),
    join(tmp, "apps/admin-web/node_modules"),
    "dir",
  );
  const schemaFile = join(tmp, "api/schemas/kdoc.schema.json");
  const mutated = JSON.parse(readFileSync(schemaFile, "utf8"));
  mutated.description = `${mutated.description ?? ""} (drifted)`;
  writeFileSync(schemaFile, JSON.stringify(mutated, null, 2) + "\n");
  assert.throws(() => checkKdocSchemaMirror(tmp), /KDoc schema mirror drift/);
});
