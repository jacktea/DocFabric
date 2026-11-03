// Fixed admitted P2-T029 audit (P2-E08 batch, KDoc contract extension).
// Run from the repository root after delivery. This is the directional OPPOSITE
// of P2-T032's audit: T029 MUST change the contract surface. Verifies:
// (1) the contract chain really changed across the issue range: schema.json,
//     fixtures manifest + new case files, kdoc-tiptap generated output, the
//     embedded Go schema, api/openapi.yaml + api fixtures + OpenAPI codegen;
// (2) the extension is additive inside V1: version stays 1, migration.go and
//     the migration fixture matrix are byte-identical, migration SQL count
//     unchanged (27), no source-version dispatch added;
// (3) both validators reproduce the new matrix (codegen checks are exact) and
//     the Go embedded schema contains the new mark/attrs;
// (4) only issue-owned paths changed and historical screenshots are intact
//     (only P2-T029-* PNGs added, report.json purely additive);
// (5) the registry closes P2-T029 as Done / self_review_passed and STATUS.md
//     records the delivery.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const baseline = "d61bb9d"; // P2-T029 handoff commit (batch branch point)
const cwd = process.cwd();

const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 128 << 20 }).trim();

const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
const changed = git("diff", "--name-only", `${baseline}..${head}`)
  .split("\n")
  .filter(Boolean);

// Issue-owned paths: contract chain + editor + tests + walkthrough + evidence.
const owned = [
  "docs/issues/registry.json",
  "docs/issues/phase-2/P2-T029.md",
  "docs/issues/phase-2/README.md",
  "STATUS.md",
  "docs/issues/evidence/P2-T029.md",
  "docs/issues/evidence/P2-T029-commands.json",
  "docs/issues/evidence/P2-T029-review.md",
  "docs/issues/evidence/P2-T029-audit.mjs",
  "docs/issues/evidence/logs/P2-T029/",
  "docs/issues/evidence/screenshots/P2-T029-",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/handoffs/P2-T030-next-session.md",
  // Contract chain (this batch item must touch it).
  "packages/kdoc-schema/schema.json",
  "packages/kdoc-schema/README.md",
  "packages/kdoc-schema/MIGRATION.md",
  "packages/kdoc-schema/fixtures/",
  "packages/kdoc-tiptap/src/",
  "packages/kdoc-tiptap/dist/",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/kdoc/schema.gen.go",
  "backend/internal/kdoc/migration_test.go",
  "backend/internal/coreapi/api.gen.go",
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "scripts/kdoc-migration.test.mjs",
  "scripts/kdoc-tiptap-codegen.mjs",
  "scripts/api-codegen.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/admin-editor-browser.mjs",
  "tools/codegen/manifest.json",
  // Editor + tests.
  "apps/admin-web/src/editor/",
  "apps/admin-web/src/components/editor/",
  "apps/admin-web/src/components/sites/PreviewReader.tsx",
  "apps/admin-web/src/tests/",
];
const isOwned = (file) => owned.some((p) => file === p || file.startsWith(p));
const stray = changed.filter((file) => !isOwned(file));
assert.deepEqual(stray, [], `changes outside issue-owned paths: ${stray.join(", ")}`);

// 1. The contract chain changed in the required direction.
const mustChange = [
  "packages/kdoc-schema/schema.json",
  "packages/kdoc-schema/fixtures/cases.json",
  "packages/kdoc-schema/README.md",
  "packages/kdoc-schema/MIGRATION.md",
  "packages/kdoc-tiptap/src/generated/validator.js",
  "packages/kdoc-tiptap/src/generated/nodes.ts",
  "packages/kdoc-tiptap/src/index.ts",
  "backend/internal/kdoc/schema.gen.go",
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "tools/codegen/manifest.json",
  "scripts/kdoc-tiptap-codegen.mjs",
  "scripts/kdoc-migration.test.mjs",
];
for (const file of mustChange)
  assert.ok(changed.includes(file), `contract-chain file not changed: ${file}`);

// 2. Additive V1 extension: version stays 1, no migration code or SQL added.
const schema = JSON.parse(
  fs.readFileSync(joinSafe("packages/kdoc-schema/schema.json"), "utf8"),
);
assert.equal(schema.properties.version.const, 1, "KDoc version stays 1");
const marks = schema.$defs.mark.oneOf.map((branch) => branch.$ref);
assert.ok(marks.includes("#/$defs/textStyle"), "textStyle mark added");
const textStyle = schema.$defs.textStyle;
assert.deepEqual(textStyle.required, ["type", "attrs"]);
assert.equal(
  textStyle.properties.attrs.additionalProperties,
  false,
  "textStyle attrs are closed",
);
assert.equal(
  textStyle.properties.attrs.properties.color.pattern,
  "^#[0-9a-fA-F]{6}$",
  "closed hex color",
);
assert.deepEqual(
  [
    textStyle.properties.attrs.properties.fontSize.minimum,
    textStyle.properties.attrs.properties.fontSize.maximum,
  ],
  [10, 72],
  "fontSize range 10..72",
);
for (const block of ["paragraph", "heading"]) {
  const attrs = schema.$defs[block].properties.attrs;
  assert.ok(attrs, `${block} carries attrs`);
  assert.deepEqual(
    attrs.properties.align.enum,
    ["left", "center", "right", "justify"],
    `${block} align enum`,
  );
  assert.deepEqual(
    [attrs.properties.indent.minimum, attrs.properties.indent.maximum],
    [1, 6],
    `${block} indent tiers`,
  );
}
assert.deepEqual(
  schema.$defs.paragraph.required,
  ["type", "id", "content"],
  "paragraph attrs stay optional (old documents unchanged)",
);
assert.ok(
  schema.$defs.heading.required.includes("attrs"),
  "heading attrs stay required (level)",
);

// Migration boundary untouched: version stays current, no new step or SQL.
for (const protectedPath of [
  "backend/internal/kdoc/migration.go",
  "packages/kdoc-schema/migration/cases.json",
])
  assert.equal(
    changed.includes(protectedPath),
    false,
    `migration boundary changed: ${protectedPath}`,
  );
const migrationSql = fs
  .readdirSync(joinSafe("backend/migrations"))
  .filter((file) => file.endsWith(".sql"));
assert.equal(migrationSql.length, 27, "27 migrations unchanged");
assert.equal(
  changed.filter((file) => file.startsWith("backend/migrations/")).length,
  0,
  "no migration file added or edited",
);

// 3. Fixture matrix: 59 entries, every new case file registered and present.
const kdocCases = JSON.parse(
  fs.readFileSync(joinSafe("packages/kdoc-schema/fixtures/cases.json"), "utf8"),
);
assert.equal(kdocCases.entries.length, 59, "10 formatting cases added");
const newCases = [
  "cases/valid-textstyle-and-block-formatting.json",
  "cases/invalid-textstyle-color-shorthand.json",
  "cases/invalid-textstyle-fontsize-range.json",
  "cases/invalid-textstyle-fontsize-float.json",
  "cases/invalid-textstyle-extra-property.json",
  "cases/invalid-textstyle-missing-attrs.json",
  "cases/invalid-paragraph-align-value.json",
  "cases/invalid-paragraph-indent-zero.json",
  "cases/invalid-heading-indent-range.json",
  "cases/invalid-paragraph-extra-attr.json",
];
const registered = kdocCases.entries.map((entry) => entry.file);
for (const file of newCases) {
  assert.ok(registered.includes(file), `fixture not registered: ${file}`);
  assert.ok(
    fs.existsSync(joinSafe("packages/kdoc-schema/fixtures", file)),
    `fixture missing on disk: ${file}`,
  );
}

// 4. Generated Go embeds the extended contract verbatim.
const embedded = fs.readFileSync(
  joinSafe("backend/internal/kdoc/schema.gen.go"),
  "utf8",
);
for (const needle of [
  '\\"textStyle\\"',
  '\\"color\\"',
  '\\"fontSize\\"',
  '\\"align\\"',
  '\\"indent\\"',
])
  assert.ok(embedded.includes(needle), `Go schema missing ${needle}`);

// 5. Codegen reproducibility: both checks are exact on the final tree.
const tiptapCheck = execFileSync(
  "node",
  ["scripts/kdoc-tiptap-codegen.mjs", "check"],
  { cwd, encoding: "utf8", maxBuffer: 128 << 20 },
);
assert.match(tiptapCheck, /exact match/, "kdoc-tiptap output reproducible");
const codegen = execFileSync("node", ["scripts/api-codegen.mjs", "check"], {
  cwd,
  encoding: "utf8",
  maxBuffer: 128 << 20,
});
assert.match(
  codegen,
  /0\.26\.0, 90 operations/,
  "openapi 0.26.0 / 90 operations (no new HTTP operation)",
);
const openapi = fs.readFileSync(joinSafe("api/openapi.yaml"), "utf8");
assert.match(openapi, /version: 0\.26\.0/, "openapi version bumped");
assert.match(openapi, /P2-T029/, "openapi description records the extension");

// 6. Registry / STATUS close the issue.
const registry = JSON.parse(git("show", `${head}:docs/issues/registry.json`));
const issue = registry.issues.find((entry) => entry.id === "P2-T029");
assert.ok(issue, "P2-T029 registered");
assert.equal(issue.status, "Done", "P2-T029 status");
assert.equal(issue.review, "self_review_passed", "P2-T029 review");
const status = fs.readFileSync(joinSafe("STATUS.md"), "utf8");
assert.match(status, /P2-T029/, "STATUS records P2-T029");
const issueDoc = fs.readFileSync(
  joinSafe("docs/issues/phase-2/P2-T029.md"),
  "utf8",
);
assert.match(issueDoc, /Execution Record/, "issue doc keeps its record");
assert.doesNotMatch(
  issueDoc,
  /（实现后填写）/,
  "Execution Record is filled in",
);

// 7. Screenshots: new P2-T029-* PNGs only; historical entries keep size.
const screenshots = changed.filter((file) =>
  file.startsWith("docs/issues/evidence/screenshots/"),
);
for (const file of screenshots) {
  if (file === "docs/issues/evidence/screenshots/report.json") continue;
  assert.ok(
    file.startsWith("docs/issues/evidence/screenshots/P2-T029-"),
    `historical screenshot rewritten: ${file}`,
  );
  const existsAtBaseline = (() => {
    try {
      execFileSync("git", ["cat-file", "-e", `${baseline}:${file}`], {
        cwd,
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  })();
  assert.equal(existsAtBaseline, false, `new screenshot must be new: ${file}`);
}
const reportAt = (rev) =>
  JSON.parse(
    execFileSync(
      "git",
      ["show", `${rev}:docs/issues/evidence/screenshots/report.json`],
      { cwd, encoding: "utf8", maxBuffer: 128 << 20 },
    ),
  );
const baseReport = reportAt(baseline);
const headReport = JSON.parse(
  fs.readFileSync(joinSafe("docs/issues/evidence/screenshots/report.json"), "utf8"),
);
for (const entry of baseReport) {
  const match = headReport.find(
    (candidate) =>
      candidate.scenario === entry.scenario && candidate.file === entry.file,
  );
  assert.ok(match, `historical report entry dropped: ${entry.scenario}`);
  assert.equal(
    match.sizeBytes,
    entry.sizeBytes,
    `historical report size drifted: ${entry.scenario}`,
  );
}
const newScenarios = headReport
  .filter(
    (entry) => !baseReport.some((base) => base.scenario === entry.scenario),
  )
  .map((entry) => entry.scenario);
assert.deepEqual(
  newScenarios,
  [
    "P2-T029-t029-text-style",
    "P2-T029-t029-align-indent",
    "P2-T029-t029-read-only-preview",
  ],
  "only the three P2-T029 walkthrough scenarios may be added",
);
for (const entry of headReport.filter((candidate) =>
  newScenarios.includes(candidate.scenario),
))
  assert.ok(
    fs.existsSync(entry.file),
    `new screenshot missing on disk: ${entry.file}`,
  );

/** @param {string} relative */
function joinSafe(relative) {
  return `${cwd}/${relative}`;
}

console.log(
  "P2-T029 audit: PASS (KDoc V1 additive formatting extension — schema/fixtures/generated TS+Go/openapi 0.26.0 all changed; version stays 1; migration boundary + 27 SQL untouched; 59-case matrix registered; registry closed; screenshots purely additive)",
);
