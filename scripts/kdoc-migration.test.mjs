import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaPath } from "./kdoc-contract.mjs";
import {
  createKDocMigrator,
  CURRENT_VERSION,
  runMigrationMatrix,
  checkMigrationContract,
} from "./kdoc-migration.mjs";

const fixtures = new URL("../packages/kdoc-schema/fixtures/", import.meta.url);
/** @param {any} value */
function freezeJSON(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeJSON);
    Object.freeze(value);
  }
  return value;
}

test("migration constant matches formal schema and configuration drift fails closed", () => {
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  assert.equal(CURRENT_VERSION, schema.properties.version.const);
  assert.equal(createKDocMigrator().currentVersion, CURRENT_VERSION);
  schema.properties.version.const = 2;
  assert.throws(() => createKDocMigrator(schema), /disagrees with schema/);
});

test("shared migration fixture pins exact status, output, issues and input purity on both ends", () => {
  const report = runMigrationMatrix();
  assert.equal(report.results.length, 23);
  assert.equal(report.ok, true, JSON.stringify(report));
  checkMigrationContract();
});

test("all 59 validator fixtures keep diagnostics or preserve every current JSON value", () => {
  const { migrate } = createKDocMigrator();
  const manifest = JSON.parse(
    readFileSync(new URL("cases.json", fixtures), "utf8"),
  );
  assert.equal(manifest.entries.length, 59);
  for (const entry of manifest.entries) {
    const input = JSON.parse(
      readFileSync(new URL(entry.file, fixtures), "utf8"),
    );
    const before = structuredClone(input);
    const result = migrate(freezeJSON(input));
    assert.deepEqual(input, before, entry.file);
    if (entry.expect === "valid") {
      assert.deepEqual(
        result,
        { status: "current", document: before, issues: [] },
        entry.file,
      );
      assert.notEqual(result.document, input);
      // Re-entry is semantically idempotent and produces another independent tree.
      assert.deepEqual(migrate(result.document), result, entry.file);
    } else if (entry.file === "cases/invalid-root-version.json") {
      assert.equal(result.status, "unsupported_version");
      assert.equal(result.document, null);
      assert.deepEqual(result.issues, [
        {
          path: "/version",
          code: "unsupported_version",
          message: "unsupported KDoc version; current version is 1",
        },
      ]);
    } else {
      assert.deepEqual(
        result,
        { status: "invalid", document: null, issues: entry.issues },
        entry.file,
      );
    }
  }
});

test("current output has no mutable aliases to source even deep inside marks/attrs", () => {
  const input = JSON.parse(
    readFileSync(new URL("rich-document.json", fixtures), "utf8"),
  );
  const before = structuredClone(input);
  const result = createKDocMigrator().migrate(input);
  assert.equal(result.status, "current");
  /** @param {any} source @param {any} output */
  function checkAndMutate(source, output) {
    if (source === null || typeof source !== "object") return;
    assert.notEqual(source, output);
    for (const key of Object.keys(source))
      checkAndMutate(source[key], output[key]);
    if (Array.isArray(output)) output.push("changed");
    else output.added = true;
  }
  checkAndMutate(input, result.document);
  assert.deepEqual(input, before);
});

test("missing, empty or duplicate migration fixtures cannot become green evidence", (t) => {
  const root = mkdtempSync(join(tmpdir(), "docfabric-migration-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "cases.json");
  assert.throws(() => runMigrationMatrix(path), /ENOENT/);
  writeFileSync(path, JSON.stringify({ entries: [] }));
  assert.throws(() => runMigrationMatrix(path), /must contain entries/);
  const entry = {
    name: "duplicate",
    input: null,
    status: "invalid",
    issues: [],
  };
  writeFileSync(path, JSON.stringify({ entries: [entry, entry] }));
  assert.throws(() => runMigrationMatrix(path), /duplicate/);
  writeFileSync(path, JSON.stringify({ entries: [entry] }));
  assert.equal(
    runMigrationMatrix(path).ok,
    false,
    "wrong expectation must fail",
  );
});
