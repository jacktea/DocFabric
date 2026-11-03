// Fixed admitted P2-T031 audit (P2-E08 batch, KDoc table display contract
// extension). Run from the repository root after delivery. Directional twin of
// the P2-T029/T030 audits: T031 MUST change the contract surface, but ONLY the
// tableCell/tableHeader display attrs surface. Verifies:
// (1) the contract chain really changed across the issue range: schema.json,
//     fixtures manifest + 13 new case files, kdoc-tiptap generated output, the
//     embedded Go schema, api/openapi.yaml + api fixtures + OpenAPI codegen;
// (2) the extension is additive inside V1 and table-scoped: version stays 1,
//     migration.go and the migration fixture matrix are byte-identical,
//     migration SQL count unchanged (27), the P2-T029 (paragraph/heading/
//     textStyle) and P2-T030 (image) contract surfaces are untouched by THIS
//     batch (only tableCell/tableHeader attrs grew), attrs stays optional at
//     node level so pre-extension tables (no attrs key) stay valid;
// (3) both validators reproduce the new 80-case matrix (codegen checks exact)
//     and the Go embedded schema carries the new cell display attrs;
// (4) only issue-owned paths changed and historical screenshots are intact
//     (only P2-T031-* PNGs added, report.json purely additive with historical
//     sizeBytes preserved);
// (5) the registry closes P2-T031 as Done / self_review_passed and STATUS.md
//     records the delivery.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const baseline = "8c96aff"; // P2-T031 handoff commit (batch branch point)
const cwd = process.cwd();

const git = (...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 128 << 20,
  }).trim();

const head = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd,
  encoding: "utf8",
}).trim();
const changed = git("diff", "--name-only", `${baseline}..${head}`)
  .split("\n")
  .filter(Boolean);

// Issue-owned paths: contract chain + editor + tests + walkthrough + evidence.
const owned = [
  "docs/issues/registry.json",
  "docs/issues/phase-2/P2-T031.md",
  "docs/issues/phase-2/README.md",
  "STATUS.md",
  "docs/issues/evidence/P2-T031.md",
  "docs/issues/evidence/P2-T031-commands.json",
  "docs/issues/evidence/P2-T031-review.md",
  "docs/issues/evidence/P2-T031-audit.mjs",
  "docs/issues/evidence/logs/P2-T031/",
  "docs/issues/evidence/screenshots/P2-T031-",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/handoffs/P2-E08-next-session.md",
  "docs/issues/handoffs/P2-E08-close-next-session.md",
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
  "scripts/openapi-contract.test.mjs",
  "scripts/admin-editor-browser.mjs",
  "tools/codegen/manifest.json",
  // Editor surface (+ preview parity for the cell display attrs).
  "apps/admin-web/src/editor/",
  "apps/admin-web/src/components/editor/",
  "apps/admin-web/src/components/sites/PreviewReader.tsx",
  "apps/admin-web/src/tests/",
];
const isOwned = (file) => owned.some((p) => file === p || file.startsWith(p));
const stray = changed.filter((file) => !isOwned(file));
assert.deepEqual(
  stray,
  [],
  `changes outside issue-owned paths: ${stray.join(", ")}`,
);

// 1. The contract chain changed in the required direction.
const mustChange = [
  "packages/kdoc-schema/schema.json",
  "packages/kdoc-schema/fixtures/cases.json",
  "packages/kdoc-schema/README.md",
  "packages/kdoc-schema/MIGRATION.md",
  "packages/kdoc-tiptap/src/generated/validator.js",
  "packages/kdoc-tiptap/src/generated/nodes.ts",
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
  "apps/admin-web/src/editor/tableCommands.ts",
  "apps/admin-web/src/editor/tableDisplay.ts",
  "apps/admin-web/src/editor/tableColumnResize.ts",
  "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  "apps/admin-web/src/components/editor/editor.css",
  "apps/admin-web/src/components/sites/PreviewReader.tsx",
  "apps/admin-web/src/tests/table-display.test.ts",
  "scripts/admin-editor-browser.mjs",
];
for (const file of mustChange)
  assert.ok(changed.includes(file), `contract-chain file not changed: ${file}`);

// 2. Additive V1 extension, table-scoped: version stays 1, only cell attrs grew.
const schema = JSON.parse(
  fs.readFileSync(joinSafe("packages/kdoc-schema/schema.json"), "utf8"),
);
assert.equal(schema.properties.version.const, 1, "KDoc version stays 1");
for (const nodeName of ["tableCell", "tableHeader"]) {
  const def = schema.$defs[nodeName];
  const attrs = def.properties.attrs;
  assert.equal(
    attrs.additionalProperties,
    false,
    `${nodeName} attrs stay closed`,
  );
  assert.deepEqual(attrs.required, [], "every cell attr is optional");
  assert.deepEqual(
    def.required,
    ["type", "id", "content"],
    // attrs 键本身可选：旧表格完全没有 attrs 键，必须保持逐字节合法。
    `${nodeName} node required unchanged (attrs NOT required)`,
  );
  assert.deepEqual(
    [
      attrs.properties.colspan.type,
      attrs.properties.colspan.minimum,
      attrs.properties.colspan.maximum,
    ],
    ["integer", 1, 1000],
    `${nodeName} colspan is integer 1..1000`,
  );
  assert.deepEqual(
    [
      attrs.properties.rowspan.type,
      attrs.properties.rowspan.minimum,
      attrs.properties.rowspan.maximum,
    ],
    ["integer", 1, 1000],
    `${nodeName} rowspan is integer 1..1000`,
  );
  assert.equal(attrs.properties.colwidth.type, "array", "colwidth is array");
  assert.equal(attrs.properties.colwidth.minItems, 1, "colwidth is non-empty");
  assert.deepEqual(
    [
      attrs.properties.colwidth.items.type,
      attrs.properties.colwidth.items.minimum,
      attrs.properties.colwidth.items.maximum,
    ],
    ["integer", 1, 2000],
    "colwidth entries are resolved integers 1..2000 (no null entries)",
  );
  assert.equal(
    attrs.properties.backgroundColor.pattern,
    "^#[0-9a-fA-F]{6}$",
    "backgroundColor is 6-digit hex (textStyle.color pattern)",
  );
}
// 前两批契约面（T029/T030）未被本批触碰：paragraph/heading/textStyle/image
// 逐字段与交付时一致。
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
  [
    schema.$defs.image.properties.attrs.properties.width.minimum,
    schema.$defs.image.properties.attrs.properties.width.maximum,
    schema.$defs.image.properties.attrs.properties.align.enum,
  ],
  [1, 2000, ["left", "center", "right"]],
  "image display attrs untouched",
);
assert.deepEqual(
  schema.$defs.image.required,
  ["type", "id", "attrs"],
  "image required set unchanged",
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

// 3. Fixture matrix: 80 entries, every new case file registered and present.
const kdocCases = JSON.parse(
  fs.readFileSync(joinSafe("packages/kdoc-schema/fixtures/cases.json"), "utf8"),
);
assert.equal(kdocCases.entries.length, 80, "13 table display cases added");
const newCases = [
  "cases/valid-table-display-attrs.json",
  "cases/invalid-table-colspan-zero.json",
  "cases/invalid-table-colspan-negative.json",
  "cases/invalid-table-colspan-float.json",
  "cases/invalid-table-colspan-range.json",
  "cases/invalid-table-rowspan-zero.json",
  "cases/invalid-table-colwidth-empty.json",
  "cases/invalid-table-colwidth-entry-zero.json",
  "cases/invalid-table-colwidth-entry-float.json",
  "cases/invalid-table-colwidth-null-entry.json",
  "cases/invalid-table-colwidth-type.json",
  "cases/invalid-table-background-shorthand.json",
  "cases/invalid-table-display-extra-property.json",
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
  '\\"colspan\\":{\\"type\\":\\"integer\\",\\"minimum\\":1,\\"maximum\\":1000',
  '\\"rowspan\\":{\\"type\\":\\"integer\\",\\"minimum\\":1,\\"maximum\\":1000',
  '\\"colwidth\\":{\\"type\\":\\"array\\",\\"minItems\\":1',
  "Cell background color as 6-digit hex",
])
  assert.ok(embedded.includes(needle), `Go schema missing ${needle}`);
assert.ok(
  !/smoke-table-display/.test(embedded),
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
  /0\.28\.0, 90 operations/,
  "openapi 0.28.0 / 90 operations (no new HTTP operation)",
);
const openapi = fs.readFileSync(joinSafe("api/openapi.yaml"), "utf8");
assert.match(openapi, /version: 0\.28\.0/, "openapi version bumped");
assert.match(openapi, /P2-T031/, "openapi description records the extension");
const apiCases = JSON.parse(
  fs.readFileSync(joinSafe("api/fixtures/cases.json"), "utf8"),
);
assert.equal(apiCases.entries.length, 283, "two createDocument cases added");
assert.ok(
  apiCases.entries.some(
    (entry) => entry.id === "p2-t031-table-display-create-document",
  ),
  "valid api case registered",
);
assert.ok(
  apiCases.entries.some(
    (entry) => entry.id === "p2-t031-invalid-table-display-attrs",
  ),
  "invalid api case registered",
);

// 6. Registry / STATUS close the issue.
const registry = JSON.parse(git("show", `${head}:docs/issues/registry.json`));
const issue = registry.issues.find((entry) => entry.id === "P2-T031");
assert.ok(issue, "P2-T031 registered");
assert.equal(issue.status, "Done", "P2-T031 status");
assert.equal(issue.review, "self_review_passed", "P2-T031 review");
const status = fs.readFileSync(joinSafe("STATUS.md"), "utf8");
assert.match(status, /P2-T031/, "STATUS records P2-T031");
const issueDoc = fs.readFileSync(
  joinSafe("docs/issues/phase-2/P2-T031.md"),
  "utf8",
);
assert.match(issueDoc, /Execution Record/, "issue doc keeps its record");
assert.doesNotMatch(
  issueDoc,
  /（实现后填写）/,
  "Execution Record is filled in",
);

// 7. Screenshots: new P2-T031-* PNGs only; historical entries keep size.
const screenshots = changed.filter((file) =>
  file.startsWith("docs/issues/evidence/screenshots/"),
);
for (const file of screenshots) {
  if (file === "docs/issues/evidence/screenshots/report.json") continue;
  assert.ok(
    file.startsWith("docs/issues/evidence/screenshots/P2-T031-"),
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
  fs.readFileSync(
    joinSafe("docs/issues/evidence/screenshots/report.json"),
    "utf8",
  ),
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
    "P2-T031-t031-colwidth-drag",
    "P2-T031-t031-merge-background",
    "P2-T031-t031-read-only-no-handles",
  ],
  "only the three P2-T031 walkthrough scenarios may be added",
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
  "P2-T031 audit: PASS (KDoc V1 additive table display extension — schema/fixtures/generated TS+Go/openapi 0.28.0 all changed; version stays 1; cell attrs colspan/rowspan 1..1000 + colwidth resolved 1..2000 arrays + backgroundColor 6-digit hex; node attrs stays optional for legacy tables; P2-T029/T030 surfaces untouched; migration boundary + 27 SQL untouched; 80-case matrix registered; registry closed; screenshots purely additive)",
);
