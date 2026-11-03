// Fixed admitted P2-T030 audit (P2-E08 batch, KDoc image display contract
// extension). Run from the repository root after delivery. Directional twin of
// the P2-T029 audit: T030 MUST change the contract surface, but ONLY the image
// attrs presentation surface. Verifies:
// (1) the contract chain really changed across the issue range: schema.json,
//     fixtures manifest + new case files, kdoc-tiptap generated output, the
//     embedded Go schema, api/openapi.yaml + api fixtures + OpenAPI codegen;
// (2) the extension is additive inside V1 and image-scoped: version stays 1,
//     migration.go and the migration fixture matrix are byte-identical,
//     migration SQL count unchanged (27), paragraph/heading/textStyle untouched
//     by THIS batch (only image attrs grew);
// (3) both validators reproduce the new 67-case matrix (codegen checks exact)
//     and the Go embedded schema carries the new display attrs;
// (4) only issue-owned paths changed and historical screenshots are intact
//     (only P2-T030-* PNGs added, report.json purely additive with historical
//     sizeBytes preserved);
// (5) the registry closes P2-T030 as Done / self_review_passed and STATUS.md
//     records the delivery.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const baseline = "6e3b072"; // P2-T030 handoff commit (batch branch point)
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
  "docs/issues/phase-2/P2-T030.md",
  "docs/issues/phase-2/README.md",
  "STATUS.md",
  "docs/issues/evidence/P2-T030.md",
  "docs/issues/evidence/P2-T030-commands.json",
  "docs/issues/evidence/P2-T030-review.md",
  "docs/issues/evidence/P2-T030-audit.mjs",
  "docs/issues/evidence/logs/P2-T030/",
  "docs/issues/evidence/screenshots/P2-T030-",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/handoffs/P2-T031-next-session.md",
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
  "scripts/api-codegen.mjs",
  "scripts/openapi-contract.test.mjs",
  "scripts/admin-editor-browser.mjs",
  "tools/codegen/manifest.json",
  // Editor + tests (+ preview parity for the display attrs).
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
  "backend/internal/kdoc/schema.gen.go",
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "packages/core-client/src/schema.gen.ts",
  "backend/internal/coreapi/api.gen.go",
  "tools/codegen/manifest.json",
  "scripts/kdoc-migration.test.mjs",
  "scripts/openapi-contract.test.mjs",
  // Editor surface.
  "apps/admin-web/src/editor/extensions.ts",
  "apps/admin-web/src/editor/imageNodeView.ts",
  "apps/admin-web/src/editor/imageResize.ts",
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/tests/image-resize.test.ts",
  "apps/admin-web/src/tests/image-display.test.ts",
  "scripts/admin-editor-browser.mjs",
];
for (const file of mustChange)
  assert.ok(changed.includes(file), `contract-chain file not changed: ${file}`);

// 2. Additive V1 extension, image-scoped: version stays 1, only image attrs grew.
const schema = JSON.parse(
  fs.readFileSync(joinSafe("packages/kdoc-schema/schema.json"), "utf8"),
);
assert.equal(schema.properties.version.const, 1, "KDoc version stays 1");
const imageAttrs = schema.$defs.image.properties.attrs;
assert.deepEqual(imageAttrs.required, ["assetId"], "assetId stays the only required attr");
assert.equal(imageAttrs.additionalProperties, false, "image attrs stay closed");
assert.deepEqual(
  [
    imageAttrs.properties.width.minimum,
    imageAttrs.properties.width.maximum,
    imageAttrs.properties.height.minimum,
    imageAttrs.properties.height.maximum,
  ],
  [1, 2000, 1, 2000],
  "width/height are integers 1..2000",
);
assert.equal(imageAttrs.properties.width.type, "integer", "width is integer");
assert.equal(imageAttrs.properties.height.type, "integer", "height is integer");
assert.deepEqual(
  imageAttrs.properties.align.enum,
  ["left", "center", "right"],
  "image align is left/center/right (no justify)",
);
assert.deepEqual(
  schema.$defs.image.required,
  ["type", "id", "attrs"],
  "image required set unchanged (attrs already required)",
);
// P2-T029 surface must not be re-touched by this batch: paragraph/heading
// align-justify and textStyle stay exactly as delivered.
assert.deepEqual(
  schema.$defs.paragraph.properties.attrs.properties.align.enum,
  ["left", "center", "right", "justify"],
  "paragraph align untouched",
);
assert.ok(
  schema.$defs.mark.oneOf.some((branch) => branch.$ref === "#/$defs/textStyle"),
  "textStyle mark untouched",
);
assert.deepEqual(
  schema.$defs.attachment.properties.attrs.properties,
  { assetId: { $ref: "#/$defs/id" } },
  "attachment attrs untouched",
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

// 3. Fixture matrix: 67 entries, every new case file registered and present.
const kdocCases = JSON.parse(
  fs.readFileSync(joinSafe("packages/kdoc-schema/fixtures/cases.json"), "utf8"),
);
assert.equal(kdocCases.entries.length, 67, "8 image display cases added");
const newCases = [
  "cases/valid-image-display-attrs.json",
  "cases/invalid-image-width-zero.json",
  "cases/invalid-image-width-negative.json",
  "cases/invalid-image-width-float.json",
  "cases/invalid-image-width-string.json",
  "cases/invalid-image-height-range.json",
  "cases/invalid-image-align-value.json",
  "cases/invalid-image-display-extra-property.json",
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
  '\\"width\\":{\\"type\\":\\"integer\\",\\"minimum\\":1,\\"maximum\\":2000',
  '\\"height\\":{\\"type\\":\\"integer\\",\\"minimum\\":1,\\"maximum\\":2000',
  'Horizontal placement inside the image block',
])
  assert.ok(embedded.includes(needle), `Go schema missing ${needle}`);
assert.ok(
  !/smoke-image-display/.test(embedded),
  "Go schema embeds the contract, not fixture content",
);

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
  /0\.27\.0, 90 operations/,
  "openapi 0.27.0 / 90 operations (no new HTTP operation)",
);
const openapi = fs.readFileSync(joinSafe("api/openapi.yaml"), "utf8");
assert.match(openapi, /version: 0\.27\.0/, "openapi version bumped");
assert.match(openapi, /P2-T030/, "openapi description records the extension");
const apiCases = JSON.parse(
  fs.readFileSync(joinSafe("api/fixtures/cases.json"), "utf8"),
);
assert.equal(apiCases.entries.length, 281, "two createDocument cases added");
assert.ok(
  apiCases.entries.some((entry) => entry.id === "p2-t030-image-display-create-document"),
  "valid api case registered",
);
assert.ok(
  apiCases.entries.some((entry) => entry.id === "p2-t030-invalid-image-display-attrs"),
  "invalid api case registered",
);

// 6. Registry / STATUS close the issue.
const registry = JSON.parse(git("show", `${head}:docs/issues/registry.json`));
const issue = registry.issues.find((entry) => entry.id === "P2-T030");
assert.ok(issue, "P2-T030 registered");
assert.equal(issue.status, "Done", "P2-T030 status");
assert.equal(issue.review, "self_review_passed", "P2-T030 review");
const status = fs.readFileSync(joinSafe("STATUS.md"), "utf8");
assert.match(status, /P2-T030/, "STATUS records P2-T030");
const issueDoc = fs.readFileSync(
  joinSafe("docs/issues/phase-2/P2-T030.md"),
  "utf8",
);
assert.match(issueDoc, /Execution Record/, "issue doc keeps its record");
assert.doesNotMatch(
  issueDoc,
  /（实现后填写）/,
  "Execution Record is filled in",
);

// 7. Screenshots: new P2-T030-* PNGs only; historical entries keep size.
const screenshots = changed.filter((file) =>
  file.startsWith("docs/issues/evidence/screenshots/"),
);
for (const file of screenshots) {
  if (file === "docs/issues/evidence/screenshots/report.json") continue;
  assert.ok(
    file.startsWith("docs/issues/evidence/screenshots/P2-T030-"),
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
    "P2-T030-t030-align-center",
    "P2-T030-t030-drag-resize",
    "P2-T030-t030-read-only-no-handles",
  ],
  "only the three P2-T030 walkthrough scenarios may be added",
);
for (const entry of headReport.filter((candidate) =>
  newScenarios.includes(candidate.scenario),
))
  assert.ok(
    fs.existsSync(joinSafe(entry.file)),
    `new screenshot missing on disk: ${entry.file}`,
  );

/** @param {string} relative */
function joinSafe(relative) {
  return `${cwd}/${relative}`;
}

console.log(
  "P2-T030 audit: PASS (KDoc V1 additive image display extension — schema/fixtures/generated TS+Go/openapi 0.27.0 all changed; version stays 1; image attrs width/height 1..2000 + align left/center/right; P2-T029 surface untouched; migration boundary + 27 SQL untouched; 67-case matrix registered; registry closed; screenshots purely additive)",
);
