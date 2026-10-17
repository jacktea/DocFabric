import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  createKDocValidator,
  runMatrix,
  comparePaths,
  VERDICT_VALID,
  VERDICT_INVALID,
} from "./kdoc-validator.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const doc = (/** @type {any[]} */ content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
const paragraph = (/** @type {string} */ id) => ({
  type: "paragraph",
  id,
  content: [],
});

test("shared fixture matrix matches cases.json on the TS side", () => {
  const report = runMatrix();
  assert.ok(report.results.length >= 40, "matrix must stay populated");
  for (const result of report.results)
    assert.equal(
      result.matchesManifest,
      true,
      `${result.file}: ${JSON.stringify(result.issues)}`,
    );
  assert.equal(report.ok, true);
});

test("baseline fixtures keep their planned verdicts", () => {
  const validator = createKDocValidator();
  const read = (/** @type {string} */ name) =>
    JSON.parse(
      readFileSync(
        join(repoRoot, "packages/kdoc-schema/fixtures", name),
        "utf8",
      ),
    );
  for (const name of [
    "minimal-document.json",
    "help-guide.json",
    "rich-document.json",
  ])
    assert.equal(validator.validate(read(name)).verdict, VERDICT_VALID, name);
  const invalid = validator.validate(read("invalid-document.json"));
  assert.equal(invalid.verdict, VERDICT_INVALID);
  assert.ok(invalid.issues.length >= 4, "baseline must expose its violations");
  // Validation must not rewrite the document under test.
  const original = read("help-guide.json");
  const before = structuredClone(original);
  validator.validate(original);
  assert.deepEqual(original, before);
});

test("duplicate block IDs locate every repeat occurrence", () => {
  const validator = createKDocValidator();
  const { verdict, issues } = validator.validate(
    doc([
      paragraph("dup"),
      paragraph("dup"),
      {
        type: "blockquote",
        id: "quote",
        content: [paragraph("dup")],
      },
    ]),
  );
  assert.equal(verdict, VERDICT_INVALID);
  assert.deepEqual(issues, [
    {
      path: "/content/1",
      code: "duplicate_block_id",
      message: "duplicate block id 'dup'",
    },
    {
      path: "/content/2/content/0",
      code: "duplicate_block_id",
      message: "duplicate block id 'dup'",
    },
  ]);
});

test("structure failures suppress the semantic layer and locate problems", () => {
  const validator = createKDocValidator();
  const { verdict, issues } = validator.validate(
    doc([{ type: "html", id: "same" }, paragraph("same")]),
  );
  assert.equal(verdict, VERDICT_INVALID);
  assert.deepEqual(issues, [
    {
      path: "/content/0",
      code: "schema",
      message: "no allowed node schema matches type 'html'",
    },
  ]);
});

test("oneOf noise reduction keeps the discriminated branch's errors", () => {
  const validator = createKDocValidator();
  const { issues } = validator.validate(
    doc([
      {
        type: "image",
        id: "img",
        attrs: { assetId: "asset-1", altText: null },
      },
    ]),
  );
  assert.deepEqual(issues, [
    {
      path: "/content/0/attrs/altText",
      code: "schema",
      message: "must be string",
    },
  ]);
});

test("unknown fixture files cannot silently join the matrix", () => {
  const root = mkdtempSync(join(tmpdir(), "docfabric-kdoc-matrix-"));
  try {
    mkdirSync(join(root, "cases"), { recursive: true });
    writeFileSync(
      join(root, "cases.json"),
      JSON.stringify({
        entries: [{ file: "cases/known.json", expect: "valid", issues: [] }],
      }),
    );
    writeFileSync(join(root, "cases/known.json"), JSON.stringify(doc([])));
    writeFileSync(join(root, "cases/orphan.json"), "{}");
    assert.throws(() => runMatrix(root), /not registered in cases\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("paths sort by numeric segments then content order", () => {
  const ordered = [
    "/content/2",
    "/content/10",
    "/content/10/attrs",
    "/content/10/attrs/src",
    "/title",
  ];
  for (let i = 1; i < ordered.length; i += 1) {
    assert.ok(comparePaths(ordered[i - 1], ordered[i]) < 0);
    assert.ok(comparePaths(ordered[i], ordered[i - 1]) > 0);
  }
});

test("Go validator reproduces every TS verdict and issue exactly", () => {
  const manifest = join(repoRoot, "packages/kdoc-schema/fixtures/cases.json");
  const go = spawnSync(
    "go",
    [
      "run",
      "./backend/cmd/kdocvalidate",
      manifest,
      join(repoRoot, "packages/kdoc-schema/schema.json"),
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, GOTOOLCHAIN: "local" },
    },
  );
  assert.equal(go.status, 0, `go run failed: ${go.stderr || go.stdout}`);
  const report = JSON.parse(go.stdout);
  assert.equal(report.ok, true);
  const ts = runMatrix();
  assert.equal(report.results.length, ts.results.length);
  const byFile = new Map(ts.results.map((result) => [result.file, result]));
  for (const goResult of report.results) {
    const tsResult = byFile.get(goResult.file);
    assert.ok(tsResult, `TS matrix missing ${goResult.file}`);
    assert.equal(goResult.matchesManifest, true);
    assert.equal(goResult.verdict, tsResult.verdict, goResult.file);
    assert.deepEqual(goResult.issues, tsResult.issues, goResult.file);
  }
});
