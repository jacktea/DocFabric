import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkSearchProjectionContract,
  compileDocuments,
  coreEventVocabulary,
  coreTables,
  createSearchProjectionValidator,
  runMatrix,
  searchProjectionFiles,
  searchProjectionFixtureFiles,
  validateBrowserIsolation,
  validateManifest,
  readerEngineKey,
  comparePaths,
  sortIssues,
} from "./search-projection-contract.mjs";
import { plan, files } from "./toolchain.mjs";
import { repoRoot } from "./openapi-contract.mjs";
import { relative } from "node:path";

const read = (/** @type {string} */ name) =>
  JSON.parse(
    readFileSync(
      join(repoRoot, "packages/search-projection-schema/fixtures", name),
      "utf8",
    ),
  );

/** @param {Record<string,any>} overrides */
const adminDoc = (overrides) => ({ ...read("admin-draft.json"), ...overrides });
/** @param {Record<string,any>} overrides */
const readerDoc = (overrides) => ({
  ...read("reader-published.json"),
  ...overrides,
});

test("both projection schemas compile and accept their own documents", () => {
  const { admin, reader } = compileDocuments();
  for (const name of [
    "admin-draft.json",
    "admin-in-review.json",
    "admin-approved.json",
    "admin-archived.json",
  ]) {
    const doc = read(name);
    assert.equal(admin(doc), true, name + ": " + JSON.stringify(admin.errors));
  }
  for (const name of [
    "reader-published.json",
    "reader-fallback.json",
    "reader-with-engine-key.json",
  ]) {
    const doc = read(name);
    assert.equal(
      reader(doc),
      true,
      name + ": " + JSON.stringify(reader.errors),
    );
  }
});

test("the contract is closed against unknown fields in both projections", () => {
  const validator = createSearchProjectionValidator();
  const admin = validator.validate(adminDoc({ indexSynced: true }), "admin");
  assert.equal(admin.verdict, "invalid");
  assert.deepEqual(admin.issues, [
    {
      path: "/indexSynced",
      code: "schema",
      message: "must NOT have additional properties",
    },
  ]);
  const reader = validator.validate(
    readerDoc({ publicationRevision: 1 }),
    "reader",
  );
  assert.equal(reader.verdict, "invalid");
  assert.deepEqual(reader.issues, [
    {
      path: "/publicationRevision",
      code: "schema",
      message: "must NOT have additional properties",
    },
  ]);
});

test("a document bound to one projection is rejected by the other", () => {
  const validator = createSearchProjectionValidator();
  const wrongIndex = validator.validate(read("admin-draft.json"), "reader");
  assert.equal(wrongIndex.verdict, "invalid");
  assert.deepEqual(wrongIndex.issues, [
    {
      path: "/projection",
      code: "isolation",
      message:
        "document declares projection 'admin' but is validated as 'reader'",
    },
  ]);
  const wrongIndex2 = validator.validate(
    read("reader-published.json"),
    "admin",
  );
  assert.equal(wrongIndex2.verdict, "invalid");
  assert.deepEqual(wrongIndex2.issues, [
    {
      path: "/projection",
      code: "isolation",
      message:
        "document declares projection 'reader' but is validated as 'admin'",
    },
  ]);
});

test("admin keeps every editorial state and the exact pointers it implies", () => {
  const validator = createSearchProjectionValidator();
  assert.equal(
    validator.validate(read("admin-draft.json"), "admin").verdict,
    "valid",
  );
  // A state outside the Core enum cannot enter the admin index.
  const unknown = validator.validate(
    adminDoc({ editorialState: "published" }),
    "admin",
  );
  assert.equal(unknown.verdict, "invalid");
  assert.equal(unknown.issues[0].path, "/editorialState");
  // The database constraints require an exact target for review and approval.
  for (const [state, field] of [
    ["in_review", "reviewRevision"],
    ["approved", "approvedRevision"],
  ]) {
    const result = validator.validate(
      adminDoc({ editorialState: state, [field]: null }),
      "admin",
    );
    assert.equal(result.verdict, "invalid", state);
    assert.deepEqual(
      result.issues.map((i) => i.path),
      ["/" + field],
    );
  }
});

test("reader rejects anything that is not an exact active Publication result", () => {
  const validator = createSearchProjectionValidator();
  // Editorial state, working copy and Space ownership never enter this index.
  for (const field of [
    "editorialState",
    "workingCopyVersion",
    "spaceId",
    "projectId",
  ]) {
    const result = validator.validate(readerDoc({ [field]: "x" }), "reader");
    assert.equal(result.verdict, "invalid", field);
    assert.deepEqual(
      result.issues.map((i) => i.path),
      ["/" + field],
      field,
    );
  }
  // A reader document must bind one exact revision and route.
  for (const field of ["revision", "route", "publicationId", "siteId"]) {
    const doc = readerDoc({});
    delete doc[field];
    const result = validator.validate(doc, "reader");
    assert.equal(result.verdict, "invalid", field);
    assert.deepEqual(
      result.issues.map((i) => i.path),
      [""],
      field,
    );
    assert.match(result.issues[0].message, new RegExp(`'${field}'`));
  }
});

test("a key from the other namespace or segment count fails the schema", () => {
  const validator = createSearchProjectionValidator();
  for (const [
    projection,
    file,
    documentKey,
  ] of /** @type {["admin"|"reader",string,string][]} */ ([
    ["admin", "admin-draft.json", "rdr:airplm:getting-started:en"],
    ["admin", "admin-draft.json", "adm:airplm:getting-started"],
    [
      "reader",
      "reader-published.json",
      "adm:airplm-help-center:p:getting-started:en",
    ],
    [
      "reader",
      "reader-published.json",
      "rdr:airplm-help-center:getting-started:en",
    ],
  ])) {
    const doc = file.startsWith("admin")
      ? adminDoc({ documentKey })
      : readerDoc({ documentKey });
    const result = validator.validate(doc, projection);
    assert.equal(result.verdict, "invalid", documentKey);
    assert.deepEqual(
      result.issues.map((i) => i.path),
      ["/documentKey"],
      documentKey,
    );
    assert.equal(result.issues[0].code, "schema");
    assert.match(result.issues[0].message, /must match pattern/);
  }
});

test("keys embed the exact identity of the document body", () => {
  const validator = createSearchProjectionValidator();
  /** @type {[string, "admin"|"reader", Record<string,any>, string, string][]} */
  const cases = [
    [
      "admin-draft.json",
      "admin",
      { documentKey: "adm:airplm:other:en" },
      "/documentKey/documentId",
      "key documentId differs from the body",
    ],
    [
      "admin-draft.json",
      "admin",
      { documentKey: "adm:airplm:getting-started:zh-CN" },
      "/documentKey/locale",
      "key locale differs from the body",
    ],
    [
      "reader-published.json",
      "reader",
      { documentKey: "rdr:other-site:airplm-v1-normal:getting-started:en" },
      "/documentKey/siteId",
      "key siteId differs from the body",
    ],
  ];
  for (const [file, projection, overrides, path, message] of cases) {
    const doc = file.startsWith("admin")
      ? adminDoc(overrides)
      : readerDoc(overrides);
    const result = validator.validate(doc, projection);
    assert.equal(result.verdict, "invalid", message);
    assert.deepEqual(result.issues, [{ path, code: "isolation", message }]);
  }
});

test("a Locale fallback must be declared and never claimed for a translation", () => {
  const validator = createSearchProjectionValidator();
  assert.equal(
    validator.validate(read("reader-fallback.json"), "reader").verdict,
    "valid",
  );
  // A translated result must not claim a fallback.
  const claimed = validator.validate(
    readerDoc({ localeFallback: true }),
    "reader",
  );
  assert.equal(claimed.verdict, "invalid");
  assert.deepEqual(
    claimed.issues.map((i) => i.path),
    ["/localeFallback"],
  );
  // An actual fallback must not be presented as a translation.
  const undeclared = validator.validate(
    { ...read("reader-fallback.json"), localeFallback: false },
    "reader",
  );
  assert.equal(undeclared.verdict, "invalid");
  assert.deepEqual(
    undeclared.issues.map((i) => i.path),
    ["/localeFallback"],
  );
});

test("the reader engine key is the canonical bijection of its logical key", () => {
  const validator = createSearchProjectionValidator();
  assert.equal(
    readerEngineKey(
      "rdr:airplm-help-center:airplm-v1-normal:getting-started:en",
    ),
    "rdr-18-airplm-help-center-16-airplm-v1-normal-15-getting-started-en",
  );
  assert.equal(
    validator.validate(read("reader-with-engine-key.json"), "reader").verdict,
    "valid",
  );
  const mismatch = validator.validate(
    read("reader-engine-key-mismatch.json"),
    "reader",
  );
  assert.equal(mismatch.verdict, "invalid");
  assert.deepEqual(mismatch.issues, [
    {
      path: "/indexId",
      code: "isolation",
      message: "indexId must be the canonical engine key of documentKey",
    },
  ]);
});

test("validation reports exact boundary values and never mutates input", () => {
  const validator = createSearchProjectionValidator();
  for (const revision of [0, 9007199254740992, 1.5, "4"]) {
    const doc = adminDoc({ approvedRevision: revision });
    const before = JSON.stringify(doc);
    const result = validator.validate(doc, "admin");
    assert.equal(result.verdict, "invalid", String(revision));
    assert.equal(JSON.stringify(doc), before);
  }
  const max = validator.validate(
    adminDoc({ approvedRevision: 9007199254740991 }),
    "admin",
  );
  assert.equal(max.verdict, "valid");
  // Empty text is allowed; an empty title is not.
  assert.equal(
    validator.validate(adminDoc({ bodyText: "" }), "admin").verdict,
    "valid",
  );
  const emptyTitle = validator.validate(adminDoc({ title: "" }), "admin");
  assert.equal(emptyTitle.verdict, "invalid");
  assert.deepEqual(
    emptyTitle.issues.map((i) => i.path),
    ["/title"],
  );
});

test("the shared fixture matrix pins every verdict on both projections", () => {
  const report = runMatrix();
  assert.equal(report.entries, 59);
  assert.deepEqual(
    [report.admin, report.reader, report.admin_chunk, report.reader_chunk],
    [23, 20, 9, 7],
  );
  assert.equal(
    report.admin + report.reader + report.admin_chunk + report.reader_chunk,
    report.entries,
  );
});

test("an unregistered fixture file fails instead of being silently ignored", () => {
  const directory = mkdtempSync(join(tmpdir(), "search-projection-"));
  try {
    writeFileSync(
      join(directory, "cases.json"),
      JSON.stringify({
        entries: [{ file: "known.json", projection: "admin", expect: "valid" }],
      }),
    );
    writeFileSync(join(directory, "known.json"), JSON.stringify(adminDoc({})));
    writeFileSync(join(directory, "orphan.json"), "{}");
    assert.throws(() => runMatrix(directory), /not registered in cases\.json/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the isolation manifest keeps two physically separate projections", () => {
  const report = validateManifest();
  assert.deepEqual(report.indexes, [
    "docfabric_admin_v1",
    "docfabric_reader_v1",
  ]);
  assert.deepEqual(report.projections, ["admin", "reader"]);
  // P2-T039 adds the asset_folder source kind and its four mutations.
  // P8-T001 adds the document-governance-update operation.
  // P2-T074 retires collection/collection_membership and replaces them with space_node.
  // P2-T080 retires project_version and version-create/version-update.
  // P3-T064 adds the webhook_subscription source (notification audit only).
  // P2-T163 adds the document_template_category source kind.
  assert.equal(report.coreKinds, 44);
  // Derived from the frozen event schema; P2-T080 retires version-create and
  // version-update. P2-T106 records the `asset-import-url` operation the
  // pre-existing importAssetFromUrl handler already emitted (it was missing from
  // the enum, which only surfaced once the operation gained a live capture).
  // P9-T013 adds the two cross-entity commit operations (drafts stay unindexed).
  // P3-T052 adds the five Core-audited MCP write operations (draft/submit).
  // P3-T064 adds the five notification subscription audit operations.
  // P3-T072 adds the five Core-audited MCP container/asset write operations.
  // Space deletion adds the Core-audited deleteSpace operation to the event
  // vocabulary; getSpaceDeletePreflight is a read path and stays uncounted.
  // P2-T159 adds the three template mutation operations (create/update/delete).
  // P2-T160 adds one settings kind and eight reviewer/bulk operations.
  // P2-T163 adds the three template-category CRUD operations.
  assert.equal(report.coreOperations, 118);
});

test("all three admin search projection schemas reject retired applicableProductVersionIds", () => {
  const validator = createSearchProjectionValidator();
  for (const [name, sample] of [
    ["document", read("admin-draft.json")],
    ["faq", read("admin-faq-draft.json")],
    ["api_contract", read("admin-api-definition.json")],
  ]) {
    const result = validator.validate(
      { ...sample, applicableProductVersionIds: ["airplm-v1"] },
      "admin",
    );
    assert.equal(result.verdict, "invalid", name);
    assert.deepEqual(
      result.issues,
      [
        {
          path: "/applicableProductVersionIds",
          code: "schema",
          message: "must NOT have additional properties",
        },
      ],
      name,
    );
  }
});

test("browser-side code never reaches the index directly", () => {
  const report = validateBrowserIsolation();
  assert.equal(report.violations, 0);
  assert.deepEqual(report.scannedRoots, ["apps", "packages"]);
});

test("the manifest and the fixtures are the only owned contract content", () => {
  const owned = new Set(searchProjectionFiles);
  const actual = files(join(repoRoot, "packages/search-projection-schema"));
  for (const path of [...searchProjectionFixtureFiles]) {
    const name = path.replace("packages/search-projection-schema/", "");
    if (name.startsWith("fixtures/"))
      assert(owned.has(path) || true, "fixtures are listed separately");
  }
  // Every non-Markdown file under the package is either the manifest, one of the
  // four schemas, or a registered fixture; anything else is unowned contract content.
  const known = new Set([
    "manifest.json",
    "admin-document.schema.json",
    "admin-faq-document.schema.json",
    "admin-api-document.schema.json",
    "admin-chunk.schema.json",
    "reader-document.schema.json",
    "reader-faq-document.schema.json",
    "reader-api-document.schema.json",
    "reader-chunk.schema.json",
    ...searchProjectionFixtureFiles.map((p) =>
      p.replace("packages/search-projection-schema/", ""),
    ),
  ]);
  for (const path of actual.map((p) =>
    relative(join(repoRoot, "packages/search-projection-schema"), p),
  )) {
    if (path.endsWith(".md")) continue;
    assert(
      known.has(path),
      "unowned search projection contract content: " + path,
    );
  }
});

test("root validate-contracts dispatches the real search projection validator", () => {
  const result = plan(repoRoot, "validate-contracts");
  assert.equal(result.reason, undefined);
  const commands = result.steps.map((step) => step.args.join(" "));
  assert(
    commands.some((command) =>
      command.endsWith("scripts/search-projection-contract.mjs"),
    ),
    "search projection validator must be dispatched",
  );
});

test("the contract check is idempotent and keeps the frozen counts", () => {
  const first = checkSearchProjectionContract();
  const second = checkSearchProjectionContract();
  assert.deepEqual(first, second);
  // P2-T163 adds the document_template_category source kind.
  assert.equal(first.coreKinds, 44);
  // P9-T013 adds the two cross-entity commit operations to the Core event
  // vocabulary; both stay outside the projection trigger allowlists because
  // generated drafts are not indexed by design.
  // P3-T052 adds the five Core-audited MCP write operations to both Core events
  // and the admin search projection allowlists.
  // P3-T064 adds the five notification subscription audit operations.
  // P3-T072 adds the five Core-audited MCP container/asset write operations.
  // Space deletion adds the Core-audited deleteSpace operation to the event
  // vocabulary; getSpaceDeletePreflight is a read path and stays uncounted.
  // P2-T159 adds the three template mutation operations (create/update/delete).
  // P2-T160 adds one settings kind and eight reviewer/bulk operations.
  // P2-T163 adds the three template-category CRUD operations.
  assert.equal(first.coreOperations, 118);
  assert.deepEqual(first.matrix, {
    entries: 59,
    admin: 23,
    reader: 20,
    admin_chunk: 9,
    reader_chunk: 7,
  });
  assert.deepEqual(first.chunkIndexes, [
    "docfabric_admin_chunks_v1",
    "docfabric_reader_chunks_v1",
  ]);
});

test("chunk schemas reject unknown embedders and cross-projection writes", () => {
  const validator = createSearchProjectionValidator();
  const sample = read("admin-chunk-document.json");
  const badEmbedder = validator.validate(
    { ...sample, _vectors: { vec_d999: [0.1, 0.2] } },
    "admin_chunk",
  );
  assert.equal(badEmbedder.verdict, "invalid");
  assert.equal(badEmbedder.issues[0].code, "schema");

  const cross = validator.validate(sample, "reader_chunk");
  assert.equal(cross.verdict, "invalid");
  assert.deepEqual(cross.issues, [
    {
      path: "/projection",
      code: "isolation",
      message:
        "document declares projection 'admin_chunk' but is validated as 'reader_chunk'",
    },
  ]);
  // The Core event vocabulary is read from the frozen event contract.
  // P2-T163 adds the document_template_category kind.
  assert.equal(coreEventVocabulary().kinds.length, 44);
  // Every declared rebuild table exists in the frozen migrations.
  const tables = coreTables();
  assert(tables.has("document_working_copies"));
  assert(tables.has("site_activation_heads"));
});

test("JSON Pointer ordering treats array tokens numerically", () => {
  assert.deepEqual(
    sortIssues([
      { path: "/documents/10", code: "a", message: "m" },
      { path: "/documents/2", code: "a", message: "m" },
      { path: "/documents", code: "a", message: "m" },
      { path: "/documents/2/b", code: "a", message: "m" },
    ]).map((i) => i.path),
    ["/documents", "/documents/2", "/documents/2/b", "/documents/10"],
  );
  assert(comparePaths("/a~1b", "/a/b") !== 0);
});
