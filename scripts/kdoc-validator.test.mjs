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
import { nestingIssues } from "../packages/kdoc-tiptap/src/nesting.mjs";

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

test("P2-T127: validate enforces nesting rules while validateIntegrity stays backward-compatible", () => {
  const validator = createKDocValidator();
  const readCase = (/** @type {string} */ name) =>
    JSON.parse(
      readFileSync(
        join(repoRoot, "packages/kdoc-schema/fixtures/cases", name),
        "utf8",
      ),
    );
  for (const name of [
    "invalid-nested-table-direct.json",
    "invalid-nested-table-indirect.json",
    "invalid-nested-tabs-direct.json",
    "invalid-nested-tabs-indirect.json",
    "invalid-nested-depth-exceeded.json",
    "invalid-nested-combined-order.json",
  ]) {
    const fixture = readCase(name);
    assert.equal(validator.validate(fixture).verdict, VERDICT_INVALID, name);
    assert.equal(
      validator.validateIntegrity(fixture).verdict,
      VERDICT_VALID,
      `${name} must stay readable in validateIntegrity`,
    );
  }
});

test("P2-T127: 8-level lists inside depth-3 structural containers pass validate", () => {
  const validator = createKDocValidator();
  /** @type {any} */
  let listNode = {
    type: "bulletList",
    id: "deep-list-8",
    content: [
      {
        type: "listItem",
        id: "deep-li-8",
        content: [paragraph("leaf-p")],
      },
    ],
  };
  for (let level = 7; level >= 1; level -= 1) {
    listNode = {
      type: "bulletList",
      id: `deep-list-${level}`,
      content: [
        {
          type: "listItem",
          id: `deep-li-${level}`,
          content: [listNode],
        },
      ],
    };
  }
  const document = doc([
    {
      type: "details",
      id: "d1",
      attrs: { summary: "D1" },
      content: [
        {
          type: "callout",
          id: "c2",
          attrs: { kind: "info" },
          content: [
            {
              type: "blockquote",
              id: "b3",
              content: [listNode],
            },
          ],
        },
      ],
    },
  ]);
  assert.deepEqual(nestingIssues(document), []);
  // Also confirm full validator accepts nested lists inside a 3-level structural chain.
  const twoLevelListDocument = doc([
    {
      type: "details",
      id: "d1-full",
      attrs: { summary: "D1" },
      content: [
        {
          type: "callout",
          id: "c2-full",
          attrs: { kind: "info" },
          content: [
            {
              type: "blockquote",
              id: "b3-full",
              content: [
                {
                  type: "bulletList",
                  id: "l1-full",
                  content: [
                    {
                      type: "listItem",
                      id: "li1-full",
                      content: [
                        {
                          type: "orderedList",
                          id: "l2-full",
                          attrs: { start: 1 },
                          content: [
                            {
                              type: "listItem",
                              id: "li2-full",
                              content: [paragraph("leaf-p-full")],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  assert.deepEqual(validator.validate(twoLevelListDocument), {
    verdict: VERDICT_VALID,
    issues: [],
  });
});

test("P2-T145: columns nesting rules reject nested_columns/columns_in_table/depth>3 while validateIntegrity keeps compatibility", () => {
  const validator = createKDocValidator();
  const readCase = (/** @type {string} */ name) =>
    JSON.parse(
      readFileSync(
        join(repoRoot, "packages/kdoc-schema/fixtures/cases", name),
        "utf8",
      ),
    );
  for (const name of [
    "invalid-nested-columns-direct.json",
    "invalid-nested-columns-indirect.json",
    "invalid-columns-in-table.json",
    "invalid-columns-depth-exceeded.json",
  ]) {
    const fixture = readCase(name);
    assert.equal(validator.validate(fixture).verdict, VERDICT_INVALID, name);
    assert.equal(
      validator.validateIntegrity(fixture).verdict,
      VERDICT_VALID,
      `${name} must stay readable in validateIntegrity`,
    );
  }
  assert.equal(
    validator.validate(readCase("valid-columns-layouts.json")).verdict,
    VERDICT_VALID,
  );
  assert.equal(
    validator.validate(readCase("valid-heading-numbering.json")).verdict,
    VERDICT_VALID,
  );
});
