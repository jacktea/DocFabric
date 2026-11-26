// P4-T001: contract-only isolation of the admin and reader search projections.
// P4-T002 adds the admin index write; P4-T003 the admin query handler; P4-T004
// the reader index write, consumer and rebuild. The reader query stays P4-T005.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const schemaRoot = join(repoRoot, "packages/search-projection-schema");
export const fixtureRoot = join(schemaRoot, "fixtures");
// Explicit ownership: adding data requires real validation, not a directory exemption.
export const searchProjectionFiles = [
  "packages/search-projection-schema/manifest.json",
  "packages/search-projection-schema/admin-document.schema.json",
  "packages/search-projection-schema/admin-faq-document.schema.json",
  "packages/search-projection-schema/admin-api-document.schema.json",
  "packages/search-projection-schema/admin-chunk.schema.json",
  "packages/search-projection-schema/reader-document.schema.json",
  "packages/search-projection-schema/reader-faq-document.schema.json",
  "packages/search-projection-schema/reader-api-document.schema.json",
  "packages/search-projection-schema/reader-chunk.schema.json",
  "scripts/search-projection-contract.mjs",
];

/** @param {string} directory @param {string} [prefix] @returns {string[]} */
function inventory(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      const name = prefix ? prefix + "/" + entry.name : entry.name;
      return entry.isDirectory() ? inventory(path, name) : [name];
    });
}

/** Every fixture file must be registered; the matrix is not a directory exemption. */
export const searchProjectionFixtureFiles = [
  "cases.json",
  ...readdirSync(fixtureRoot)
    .filter((name) => name !== "cases.json" && name.endsWith(".json"))
    .sort(),
].map((name) => "packages/search-projection-schema/fixtures/" + name);

const load = (/** @type {string} */ name) =>
  JSON.parse(readFileSync(join(schemaRoot, name), "utf8"));

/**
 * @typedef {object} EventClassification
 * @property {string} kind
 * @property {"trigger"|"permission"|"irrelevant"|"candidate"} role
 * @property {string[]} [operations]
 * @property {string} reason
 */
/**
 * @typedef {object} ProjectionContract
 * @property {"admin"|"reader"} projection
 * @property {{uid:string, primaryKey:string, documentSchema:string, faqSchema:string, apiSchema:string, logicalKey?:string, engineKeyDerivation?:string}} index
 * @property {{entryPoint:string, browserDirect:boolean, httpContract:string, deferredTo:string[]}} queryEntry
 * @property {string[]} [editorialStates]
 * @property {{kind:string, unit:string, scopeFields:string[], tables:string[], activationGate?:string, neverReads:string[]}} sourceOfTruth
 * @property {boolean} permissionReindex
 * @property {EventClassification[]} eventClassification
 * @property {{kind:string, resolvedAt:string, tables?:string[], filterFields?:string[], covers?:string[], denialLeaksCounts:boolean, staleIndexNeverAuthorizes:boolean, audienceAuthorizes:boolean, activationGate?:string, servingStateGate?:string, restrictedSites?:string}} accessContext
 * @property {{unit:string, locator:string, tables:string[], requiresQueryTimePermission:boolean, neverReads:string[]}} rebuild
 */
/**
 * @typedef {object} IsolationManifest
 * @property {string} schema
 * @property {number} version
 * @property {string} description
 * @property {{indexWrite:{admin:boolean, reader:boolean}, queryHandler:{admin:boolean, reader:boolean}|boolean, consumers:string[], adminIndexWriteDeliveredIn:string, adminQueryHandlerDeliveredIn?:string, readerIndexWriteDeliveredIn?:string, readerQueryHandlerDeliveredIn?:string, faqIndexWriteDeliveredIn?:string, apiIndexWriteDeliveredIn?:string, chunkIndexWrite?:{admin:boolean, reader:boolean}, chunkConsumers?:string[], chunkIndexWriteDeliveredIn?:string, deferredTo:Record<string,string[]>}} delivery
 * @property {{sharedIndex:boolean, sharedDocumentSchema:boolean, sharedQueryEntry:boolean, crossIndexWrites:string, keyNamespaces:{admin:string[], reader:string[]}, chunkSharedIndex?:boolean, chunkSharedDocumentSchema?:boolean, chunkKeyNamespaces?:{admin:string[], reader:string[]}}} isolation
 * @property {{direct:boolean, gateway:string, credentials:string, scannedRoots:string[], scannedExtensions:string[], forbiddenPatterns:string[], exemptPrefixes:string[]}} browserAccess
 * @property {ProjectionContract[]} projections
 */
/** @typedef {{path:string, code:string, message:string}} Issue */
/** @typedef {{file:string, projection:"admin"|"reader"|"admin_chunk"|"reader_chunk", expect:"valid"|"invalid", issues?:Issue[]}} MatrixEntry */
/** @returns {IsolationManifest} */
const loadManifest = () =>
  /** @type {IsolationManifest} */ (load("manifest.json"));

export function compileDocuments() {
  // `strict: true` fails closed on unknown keywords in the contract itself.
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  const admin = load("admin-document.schema.json");
  const reader = load("reader-document.schema.json");
  // P5-T005 adds one closed FAQ document type per existing projection: the
  // index, namespace and entry point stay the same, only the document shape
  // is discriminated by kind.
  const adminFaq = load("admin-faq-document.schema.json");
  const readerFaq = load("reader-faq-document.schema.json");
  // P6-T007 adds the third closed type to both existing projections: API
  // definitions are locale-neutral on the admin side and pinned to one exact
  // Publication on the reader side.
  const adminApi = load("admin-api-document.schema.json");
  const readerApi = load("reader-api-document.schema.json");
  // P9-T007 adds physically isolated semantic chunk schemas for both ends.
  const adminChunk = load("admin-chunk.schema.json");
  const readerChunk = load("reader-chunk.schema.json");
  return {
    admin: ajv.compile(admin),
    reader: ajv.compile(reader),
    adminFaq: ajv.compile(adminFaq),
    readerFaq: ajv.compile(readerFaq),
    adminApi: ajv.compile(adminApi),
    readerApi: ajv.compile(readerApi),
    adminChunk: ajv.compile(adminChunk),
    readerChunk: ajv.compile(readerChunk),
    schemas: {
      admin,
      reader,
      adminFaq,
      readerFaq,
      adminApi,
      readerApi,
      adminChunk,
      readerChunk,
    },
  };
}

/** Core event contract enums this projection contract must stay consistent with. */
export function coreEventVocabulary() {
  const schema = JSON.parse(
    readFileSync(join(repoRoot, "api/events/change.schema.json"), "utf8"),
  );
  return {
    kinds: /** @type {string[]} */ (
      schema.properties.target.properties.kind.enum
    ),
    operations: /** @type {string[]} */ (schema.properties.operation.enum),
  };
}

/** @returns {Set<string>} tables created by the frozen migrations */
export function coreTables() {
  const directory = join(repoRoot, "backend/migrations");
  const tables = new Set();
  for (const name of readdirSync(directory).filter((n) => n.endsWith(".sql")))
    for (const match of readFileSync(join(directory, name), "utf8").matchAll(
      /CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?([a-z_]+)/g,
    ))
      tables.add(/** @type {string} */ (match[1]));
  return tables;
}

/** JSON Pointer token escaping follows the existing KDoc diagnostic convention. */
const escapeToken = (/** @type {string} */ token) =>
  token.replace(/~/g, "~0").replace(/\//g, "~1");

/**
 * The admin engine key: a bijective length-prefixed encoding of the logical
 * colon-namespace documentKey. A Meilisearch primary-key value may not
 * contain ':', so indexId is what the engine deduplicates on while
 * documentKey stays the contract identity. Shared by validator and tests.
 * @param {string} documentKey
 */
export function adminEngineKey(documentKey) {
  const parts = String(documentKey).split(":");
  if (parts[0] === "adma") {
    return `${parts[0]}-${parts[1].length}-${parts[1]}-${parts[2].length}-${parts[2]}`;
  }
  return `${parts[0]}-${parts[1].length}-${parts[1]}-${parts[2].length}-${parts[2]}-${parts[3]}`;
}

/**
 * The reader engine key: the same bijective length-prefixed encoding over the
 * five-segment reader identity (rdr:site:publication:document:locale). Shared
 * by validator and tests; the logical documentKey stays byte-identical.
 * @param {string} documentKey
 */
export function readerEngineKey(documentKey) {
  const parts = String(documentKey).split(":");
  return `${parts[0]}-${parts[1].length}-${parts[1]}-${parts[2].length}-${parts[2]}-${parts[3].length}-${parts[3]}-${parts[4]}`;
}

/**
 * The admin chunk engine key: bijective length-prefixed encoding of
 * admc:<projectId>:<kind>:<entityId>:<locale>:<chunkIndex>.
 * @param {string} chunkKey
 */
export function adminChunkEngineKey(chunkKey) {
  const parts = String(chunkKey).split(":");
  return `${parts[0]}-${parts[1].length}-${parts[1]}-${parts[2]}-${parts[3].length}-${parts[3]}-${parts[4]}-${parts[5]}`;
}

/**
 * The reader chunk engine key: bijective length-prefixed encoding of
 * rdrc:<siteId>:<publicationId>:<kind>:<entityId>:<locale>:<chunkIndex>.
 * @param {string} chunkKey
 */
export function readerChunkEngineKey(chunkKey) {
  const parts = String(chunkKey).split(":");
  return `${parts[0]}-${parts[1].length}-${parts[1]}-${parts[2].length}-${parts[2]}-${parts[3]}-${parts[4].length}-${parts[4]}-${parts[5]}-${parts[6]}`;
}

export function createSearchProjectionValidator() {
  const {
    admin,
    reader,
    adminFaq,
    readerFaq,
    adminApi,
    readerApi,
    adminChunk,
    readerChunk,
  } = compileDocuments();
  const manifest = loadManifest();
  // Admin covers every declared editorial state; the set is read from the
  // manifest so a state that leaves the contract fails this check.
  const adminStates = manifest.projections[0]?.editorialStates ?? [];
  let count = { admin: 0, reader: 0, admin_chunk: 0, reader_chunk: 0 };

  /** @param {unknown} input @param {"admin"|"reader"|"admin_chunk"|"reader_chunk"} projection */
  function validate(input, projection) {
    /** @type {{path:string, code:string, message:string}[]} */
    const issues = [];
    /** @param {string} path @param {string} message @param {string} [code] */
    const issue = (path, message, code = "isolation") =>
      issues.push({ path, code, message });
    const faqDocument =
      typeof input === "object" &&
      input !== null &&
      !Array.isArray(input) &&
      /** @type {any} */ (input).kind === "faq";
    const apiDocument =
      typeof input === "object" &&
      input !== null &&
      !Array.isArray(input) &&
      /** @type {any} */ (input).kind === "api_contract";
    const schema =
      projection === "admin_chunk"
        ? adminChunk
        : projection === "reader_chunk"
          ? readerChunk
          : projection === "admin"
            ? apiDocument
              ? adminApi
              : faqDocument
                ? adminFaq
                : admin
            : apiDocument
              ? readerApi
              : faqDocument
                ? readerFaq
                : reader;
    count[projection]++;
    // The declared projection is an exact discriminator. A document bound to one
    // index is a contract violation at the other index; one deterministic
    // diagnostic beats a union of unrelated structural errors.
    const declared =
      typeof input === "object" && input !== null && !Array.isArray(input)
        ? /** @type {any} */ (input).projection
        : undefined;
    if (typeof declared === "string" && declared !== projection) {
      issue(
        "/projection",
        `document declares projection '${declared}' but is validated as '${projection}'`,
      );
      return { verdict: "invalid", issues: sortIssues(issues) };
    }
    if (!schema(input)) {
      for (const error of schema.errors ?? []) {
        const suffix =
          error.keyword === "additionalProperties"
            ? "/" + escapeToken(String(error.params.additionalProperty))
            : "";
        issue(
          error.instancePath + suffix,
          error.message ?? error.keyword,
          "schema",
        );
      }
      return { verdict: "invalid", issues: sortIssues(issues) };
    }
    // The closed schema has established structure before cross-field access.
    const doc = /** @type {any} */ (input);
    if (projection === "admin_chunk") {
      const parts = String(doc.chunkKey).split(":");
      if (parts[1] !== doc.projectId)
        issue("/chunkKey/projectId", "key projectId differs from the body");
      if (parts[2] !== doc.kind)
        issue("/chunkKey/kind", "key kind differs from the body");
      if (parts[3] !== doc.entityId)
        issue("/chunkKey/entityId", "key entityId differs from the body");
      if (parts[4] !== doc.locale)
        issue("/chunkKey/locale", "key locale differs from the body");
      if (parts[5] !== String(doc.chunkIndex))
        issue("/chunkKey/chunkIndex", "key chunkIndex differs from the body");
      if (doc.kind === "document") {
        if (!doc.spaceId) issue("/spaceId", "document chunk requires spaceId");
        if (doc.documentId !== doc.entityId)
          issue(
            "/documentId",
            "document chunk requires documentId matching entityId",
          );
        if (!doc.editorialState)
          issue("/editorialState", "document chunk requires editorialState");
        if (!doc.audience)
          issue("/audience", "document chunk requires audience");
      } else if (doc.kind === "faq") {
        if (doc.faqId !== doc.entityId)
          issue("/faqId", "faq chunk requires faqId matching entityId");
        if (!doc.editorialState)
          issue("/editorialState", "faq chunk requires editorialState");
        if (!doc.audience) issue("/audience", "faq chunk requires audience");
        if (doc.spaceId !== undefined && doc.spaceId !== null)
          issue("/spaceId", "faq chunk must not carry spaceId");
      } else if (doc.kind === "api_contract") {
        if (doc.apiDefinitionId !== doc.entityId)
          issue(
            "/apiDefinitionId",
            "api_contract chunk requires apiDefinitionId matching entityId",
          );
        if (doc.locale !== "und")
          issue("/locale", "api_contract admin chunk must use locale 'und'");
        if (!doc.lifecycle)
          issue("/lifecycle", "api_contract chunk requires lifecycle");
        if (doc.spaceId !== undefined && doc.spaceId !== null)
          issue("/spaceId", "api_contract chunk must not carry spaceId");
        if (doc.editorialState !== undefined && doc.editorialState !== null)
          issue(
            "/editorialState",
            "api_contract chunk must not carry editorialState",
          );
      }
      if (doc.blockIds.length === 0 && doc.startBlockId !== null)
        issue(
          "/startBlockId",
          "startBlockId must be null when blockIds is empty",
        );
      if (doc.blockIds.length > 0 && doc.startBlockId !== doc.blockIds[0])
        issue("/startBlockId", "startBlockId must equal blockIds[0]");
      if (
        doc.indexId !== undefined &&
        doc.indexId !== adminChunkEngineKey(doc.chunkKey)
      )
        issue(
          "/indexId",
          "indexId must be the canonical engine key of chunkKey",
        );
      if (doc._vectors) {
        for (const [embedder, vector] of Object.entries(doc._vectors)) {
          const expectedDim = Number(embedder.slice(5));
          if (Array.isArray(vector) && vector.length !== expectedDim) {
            issue(
              "/_vectors/" + embedder,
              `vector length must match embedder dimension ${expectedDim}`,
            );
          }
        }
      }
      return {
        verdict: issues.length ? "invalid" : "valid",
        issues: sortIssues(issues),
      };
    }
    if (projection === "reader_chunk") {
      const parts = String(doc.chunkKey).split(":");
      if (parts[1] !== doc.siteId)
        issue("/chunkKey/siteId", "key siteId differs from the body");
      if (parts[2] !== doc.publicationId)
        issue(
          "/chunkKey/publicationId",
          "key publicationId differs from the body",
        );
      if (parts[3] !== doc.kind)
        issue("/chunkKey/kind", "key kind differs from the body");
      if (parts[4] !== doc.entityId)
        issue("/chunkKey/entityId", "key entityId differs from the body");
      if (parts[5] !== doc.locale)
        issue("/chunkKey/locale", "key locale differs from the body");
      if (parts[6] !== String(doc.chunkIndex))
        issue("/chunkKey/chunkIndex", "key chunkIndex differs from the body");
      if (doc.localeFallback !== (doc.actualLocale !== doc.locale))
        issue(
          "/localeFallback",
          "localeFallback must match whether the actual locale differs",
        );
      if (doc.kind === "document" && doc.documentId !== doc.entityId)
        issue(
          "/documentId",
          "document chunk requires documentId matching entityId",
        );
      if (doc.kind === "faq" && doc.faqId !== doc.entityId)
        issue("/faqId", "faq chunk requires faqId matching entityId");
      if (doc.kind === "api_contract" && doc.apiDefinitionId !== doc.entityId)
        issue(
          "/apiDefinitionId",
          "api_contract chunk requires apiDefinitionId matching entityId",
        );
      if (doc.blockIds.length === 0 && doc.startBlockId !== null)
        issue(
          "/startBlockId",
          "startBlockId must be null when blockIds is empty",
        );
      if (doc.blockIds.length > 0 && doc.startBlockId !== doc.blockIds[0])
        issue("/startBlockId", "startBlockId must equal blockIds[0]");
      if (
        doc.indexId !== undefined &&
        doc.indexId !== readerChunkEngineKey(doc.chunkKey)
      )
        issue(
          "/indexId",
          "indexId must be the canonical engine key of chunkKey",
        );
      if (doc._vectors) {
        for (const [embedder, vector] of Object.entries(doc._vectors)) {
          const expectedDim = Number(embedder.slice(5));
          if (Array.isArray(vector) && vector.length !== expectedDim) {
            issue(
              "/_vectors/" + embedder,
              `vector length must match embedder dimension ${expectedDim}`,
            );
          }
        }
      }
      return {
        verdict: issues.length ? "invalid" : "valid",
        issues: sortIssues(issues),
      };
    }
    // The schema pattern has already fixed the namespace and segment count
    // (adm:<projectId>:<documentId>:<locale>, rdr:<siteId>:<publicationId>:<documentId>:<locale>),
    // so one projection's key can never be parsed as the other's. The remaining
    // check is that the embedded identity equals the body identity.
    const parts = String(doc.documentKey).split(":");
    if (projection === "admin") {
      if (parts[1] !== doc.projectId)
        issue("/documentKey/projectId", "key projectId differs from the body");
      if (doc.kind === "faq") {
        if (parts[2] !== doc.faqId)
          issue("/documentKey/faqId", "key faqId differs from the body");
      } else if (doc.kind === "api_contract") {
        if (parts[2] !== doc.apiDefinitionId)
          issue(
            "/documentKey/apiDefinitionId",
            "key apiDefinitionId differs from the body",
          );
      } else if (parts[2] !== doc.documentId)
        issue(
          "/documentKey/documentId",
          "key documentId differs from the body",
        );
      if (doc.kind === "api_contract") {
        // API definitions are locale-neutral: the key has no locale segment,
        // and revision-scoped fields must be all-or-nothing. The derived
        // contract itself must never appear in the document.
        if (doc.definitionRevision === null) {
          for (const field of [
            "apiVersion",
            "openapiVersion",
            "validationState",
          ])
            if (doc[field] !== null)
              issue(
                "/" + field,
                "a definition without a revision cannot carry revision-scoped fields",
              );
        } else {
          for (const field of [
            "apiVersion",
            "openapiVersion",
            "validationState",
          ])
            if (doc[field] === null)
              issue(
                "/" + field,
                "a definition with a revision requires " + field,
              );
        }
      } else {
        if (parts[3] !== doc.locale)
          issue("/documentKey/locale", "key locale differs from the body");
        if (!adminStates.includes(doc.editorialState))
          issue(
            "/editorialState",
            "admin projection must cover every declared editorial state",
          );
        // Exactly the pointers the database constraints require at this state.
        if (doc.editorialState === "in_review" && doc.reviewRevision === null)
          issue(
            "/reviewRevision",
            "in_review requires an exact review target revision",
          );
        if (doc.editorialState === "approved" && doc.approvedRevision === null)
          issue(
            "/approvedRevision",
            "approved requires an exact approved revision",
          );
      }
      // The engine key is optional (V1 documents predate it), but whenever it
      // is present it must be the canonical bijective encoding of the
      // documentKey — the engine deduplicates on it.
      if (
        doc.indexId !== undefined &&
        doc.indexId !== adminEngineKey(doc.documentKey)
      )
        issue(
          "/indexId",
          "indexId must be the canonical engine key of documentKey",
        );
    } else {
      if (parts[1] !== doc.siteId)
        issue("/documentKey/siteId", "key siteId differs from the body");
      if (parts[2] !== doc.publicationId)
        issue(
          "/documentKey/publicationId",
          "key publicationId differs from the body",
        );
      if (doc.kind === "faq") {
        if (parts[3] !== doc.faqId)
          issue("/documentKey/faqId", "key faqId differs from the body");
      } else if (doc.kind === "api_contract") {
        if (parts[3] !== doc.apiDefinitionId)
          issue(
            "/documentKey/apiDefinitionId",
            "key apiDefinitionId differs from the body",
          );
      } else if (parts[3] !== doc.documentId)
        issue(
          "/documentKey/documentId",
          "key documentId differs from the body",
        );
      if (parts[4] !== doc.locale)
        issue("/documentKey/locale", "key locale differs from the body");
      // Reader content is served from one exact Publication; a fallback result
      // must say so and a translated result must not claim a fallback.
      if (doc.localeFallback !== (doc.actualLocale !== doc.locale))
        issue(
          "/localeFallback",
          "localeFallback must match whether the actual locale differs",
        );
      // Same additive engine-key rule as the admin side: optional for the
      // frozen V1 cases, canonical whenever present.
      if (
        doc.indexId !== undefined &&
        doc.indexId !== readerEngineKey(doc.documentKey)
      )
        issue(
          "/indexId",
          "indexId must be the canonical engine key of documentKey",
        );
    }
    return {
      verdict: issues.length ? "invalid" : "valid",
      issues: sortIssues(issues),
    };
  }

  return {
    validate,
    counts: () => ({ ...count }),
    resetCounts: () => {
      count = { admin: 0, reader: 0, admin_chunk: 0, reader_chunk: 0 };
    },
  };
}

/** @param {{path:string,code:string,message:string}[]} issues */
export function sortIssues(issues) {
  return issues.sort(
    (a, b) =>
      comparePaths(a.path, b.path) ||
      compareUtf8(a.code, b.code) ||
      compareUtf8(a.message, b.message),
  );
}

/** @param {string} a @param {string} b */
export function compareUtf8(a, b) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return Buffer.compare(left, right);
}

/** JSON Pointer ordering: numeric array tokens compare numerically. @param {string} a @param {string} b */
export function comparePaths(a, b) {
  const left = tokens(a);
  const right = tokens(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const [x, y] = [left[i], right[i]];
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d) return d;
    } else {
      const d = compareUtf8(x, y);
      if (d) return d;
    }
  }
  return left.length - right.length;
}

/** @param {string} path */
const tokens = (path) =>
  path
    .split("/")
    .slice(1)
    .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));

/** Semantic checks of the isolation manifest itself. */
export function validateManifest() {
  const manifest = loadManifest();
  const vocabulary = coreEventVocabulary();
  const tables = coreTables();
  const projections = manifest.projections;
  assert.equal(projections.length, 2, "exactly two projections are contracted");
  const [admin, reader] = projections;
  assert.equal(admin.projection, "admin");
  assert.equal(reader.projection, "reader");
  assert.equal(manifest.isolation.sharedIndex, false);
  assert.equal(manifest.isolation.sharedDocumentSchema, false);
  assert.equal(manifest.isolation.sharedQueryEntry, false);
  assert.equal(manifest.isolation.crossIndexWrites, "forbidden");
  // Delivery facts are pinned, not free text: both index writes and consumers
  // exist since P4-T002/P4-T004, the admin query handler since P4-T003, and
  // the reader query handler (searchSite) since P4-T005. Rolling any of this
  // back must fail validation.
  assert.deepEqual(manifest.delivery.indexWrite, {
    admin: true,
    reader: true,
  });
  assert.deepEqual(manifest.delivery.queryHandler, {
    admin: true,
    reader: true,
  });
  assert.deepEqual(manifest.delivery.consumers, [
    "admin-search-projection-v1",
    "reader-search-projection-v1",
  ]);
  assert.equal(manifest.delivery.adminIndexWriteDeliveredIn, "P4-T002");
  assert.equal(manifest.delivery.adminQueryHandlerDeliveredIn, "P4-T003");
  assert.equal(manifest.delivery.readerIndexWriteDeliveredIn, "P4-T004");
  assert.equal(manifest.delivery.readerQueryHandlerDeliveredIn, "P4-T005");
  // P5-T005 adds the FAQ document type to both existing indexes; it never
  // adds a third index, a second query entry or a shared schema.
  assert.equal(manifest.delivery.faqIndexWriteDeliveredIn, "P5-T005");
  assert.equal(manifest.delivery.apiIndexWriteDeliveredIn, "P6-T007");
  assert.deepEqual(manifest.delivery.deferredTo, {
    admin: [],
    reader: [],
  });
  for (const projection of [admin, reader]) {
    assert.equal(
      typeof projection.index.faqSchema,
      "string",
      "every projection must declare its FAQ document schema",
    );
    assert.equal(
      typeof projection.index.apiSchema,
      "string",
      "every projection must declare its API document schema (P6-T007)",
    );
    assert.notEqual(
      projection.index.faqSchema,
      projection.index.documentSchema,
      "FAQ and Document shapes stay separate closed schemas",
    );
    assert.notEqual(
      projection.index.apiSchema,
      projection.index.documentSchema,
      "API and Document shapes stay separate closed schemas",
    );
    assert.notEqual(
      projection.index.apiSchema,
      projection.index.faqSchema,
      "API and FAQ shapes stay separate closed schemas",
    );
    assert(
      existsSync(join(schemaRoot, projection.index.faqSchema)),
      "missing FAQ schema " + projection.index.faqSchema,
    );
    assert(
      existsSync(join(schemaRoot, projection.index.apiSchema)),
      "missing API schema " + projection.index.apiSchema,
    );
  }
  assert.notEqual(admin.index.faqSchema, reader.index.faqSchema);
  assert.notEqual(admin.index.apiSchema, reader.index.apiSchema);
  assert.notEqual(
    admin.index.uid,
    reader.index.uid,
    "indexes must be separate",
  );
  assert.notEqual(
    admin.index.documentSchema,
    reader.index.documentSchema,
    "document schemas must be separate",
  );
  // The engine primary key is the bijective encoding of the logical key; the
  // colon namespace itself cannot be a Meilisearch primary-key value.
  assert.equal(admin.index.primaryKey, "indexId");
  assert.equal(admin.index.logicalKey, "documentKey");
  assert.equal(
    typeof admin.index.engineKeyDerivation,
    "string",
    "the engine key derivation must stay documented",
  );
  assert.match(
    String(admin.index.engineKeyDerivation),
    /len\(projectId\)/,
    "the engine key derivation must stay documented",
  );
  assert.equal(
    adminEngineKey("adm:airplm:getting-started:en"),
    "adm-6-airplm-15-getting-started-en",
    "engine key derivation drifted",
  );
  // P5-T005: the FAQ key family is a separate namespace inside the same admin
  // index, so a coincident Document/FAQ identifier can never collide.
  assert.equal(
    adminEngineKey("admf:airplm:faq-sso:en"),
    "admf-6-airplm-7-faq-sso-en",
    "FAQ engine key derivation drifted",
  );
  assert.equal(
    adminEngineKey("adma:airplm:airplm-users"),
    "adma-6-airplm-12-airplm-users",
    "API engine key derivation drifted",
  );
  // The reader primary key is the bijective encoding of the five-segment key.
  assert.equal(reader.index.primaryKey, "indexId");
  assert.equal(reader.index.logicalKey, "documentKey");
  assert.equal(
    typeof reader.index.engineKeyDerivation,
    "string",
    "the reader engine key derivation must stay documented",
  );
  assert.match(
    String(reader.index.engineKeyDerivation),
    /len\(siteId\)/,
    "the reader engine key derivation must stay documented",
  );
  assert.equal(
    readerEngineKey(
      "rdr:airplm-help-center:airplm-v1-normal:getting-started:en",
    ),
    "rdr-18-airplm-help-center-16-airplm-v1-normal-15-getting-started-en",
    "reader engine key derivation drifted",
  );
  assert.equal(
    readerEngineKey("rdrf:airplm-help-center:airplm-v1-normal:faq-sso:en"),
    "rdrf-18-airplm-help-center-16-airplm-v1-normal-7-faq-sso-en",
    "FAQ reader engine key derivation drifted",
  );
  assert.equal(
    readerEngineKey("rdra:airplm-help-center:airplm-v1-normal:airplm-users:en"),
    "rdra-18-airplm-help-center-16-airplm-v1-normal-12-airplm-users-en",
    "API reader engine key derivation drifted",
  );
  // The contract text once said 'active'; the actual sites.serving_state
  // vocabulary is 'serving'/'deactivated', and the gate must use the real one.
  for (const gate of [
    reader.sourceOfTruth.activationGate,
    reader.accessContext.activationGate,
    reader.accessContext.servingStateGate,
  ]) {
    assert.match(String(gate), /serving_state='serving'/);
    assert.doesNotMatch(String(gate), /serving_state='active'/);
  }
  assert.notDeepEqual(
    manifest.isolation.keyNamespaces.admin,
    manifest.isolation.keyNamespaces.reader,
    "key namespaces must be separate",
  );
  assert.deepEqual(manifest.isolation.keyNamespaces.admin, [
    "adm",
    "admf",
    "adma",
  ]);
  assert.deepEqual(manifest.isolation.keyNamespaces.reader, [
    "rdr",
    "rdrf",
    "rdra",
  ]);
  for (const projection of projections) {
    assert.equal(projection.queryEntry.browserDirect, false);
    assert.equal(projection.queryEntry.entryPoint, "core-server");
    assert.equal(projection.accessContext.resolvedAt, "query-time");
    assert.equal(projection.accessContext.staleIndexNeverAuthorizes, true);
    assert.equal(projection.accessContext.denialLeaksCounts, false);
    assert.equal(projection.accessContext.audienceAuthorizes, false);
    assert.equal(projection.permissionReindex, false);
    assert.equal(manifest.browserAccess.direct, false);
    assert(projection.rebuild.locator.length > 0, "rebuild needs a locator");
    assert(projection.rebuild.tables.length > 0, "rebuild needs a source");
  }
  assert.equal(admin.queryEntry.httpContract, "searchProject");
  assert.deepEqual(admin.queryEntry.deferredTo, []);
  assert.equal(reader.queryEntry.httpContract, "searchSite");
  assert.deepEqual(reader.queryEntry.deferredTo, []);
  // Admin covers every editorial state and never becomes a publication reader.
  assert.deepEqual(admin.editorialStates, [
    "draft",
    "in_review",
    "approved",
    "archived",
  ]);
  for (const table of admin.rebuild.tables)
    assert(tables.has(table), "unknown admin rebuild table: " + table);
  for (const table of reader.rebuild.tables)
    assert(tables.has(table), "unknown reader rebuild table: " + table);
  for (const table of [
    ...admin.rebuild.neverReads,
    ...reader.rebuild.neverReads,
  ])
    assert(tables.has(table), "unknown never-reads table: " + table);
  assert(
    admin.rebuild.neverReads.includes("publications"),
    "admin rebuild must not read publication snapshots",
  );
  for (const table of ["document_working_copies", "document_variants"])
    assert(
      reader.rebuild.neverReads.includes(table),
      "reader rebuild must not read " + table,
    );
  // Rebuild sources are disjoint: each projection reads only its own truth.
  const adminSources = new Set(admin.rebuild.tables);
  for (const table of reader.rebuild.tables)
    assert(
      !adminSources.has(table),
      "rebuild sources must stay disjoint: " + table,
    );
  // Event classification is total and mutually exclusive.
  const roles = new Set(["trigger", "permission", "irrelevant", "candidate"]);
  const adminKinds = new Map();
  const readerKinds = new Map();
  for (const entry of admin.eventClassification) {
    assert(roles.has(entry.role), "unknown admin event role: " + entry.role);
    assert(entry.reason.length > 0, "every classification needs a reason");
    adminKinds.set(entry.kind, entry);
  }
  for (const entry of reader.eventClassification) {
    assert(roles.has(entry.role), "unknown reader event role: " + entry.role);
    assert(entry.reason.length > 0, "every classification needs a reason");
    readerKinds.set(entry.kind, entry);
  }
  assert.deepEqual(
    [...adminKinds.keys()].sort(),
    [...vocabulary.kinds].sort(),
    "admin classification must cover every Core event kind exactly once",
  );
  assert.deepEqual(
    [...readerKinds.keys()].sort(),
    [...vocabulary.kinds].sort(),
    "reader classification must cover every Core event kind exactly once",
  );
  for (const entry of admin.eventClassification)
    for (const operation of entry.operations ?? [])
      assert(
        vocabulary.operations.includes(operation),
        "unknown admin operation: " + operation,
      );
  for (const entry of reader.eventClassification)
    for (const operation of entry.operations ?? [])
      assert(
        vocabulary.operations.includes(operation),
        "unknown reader operation: " + operation,
      );
  // Physical isolation of inputs: no kind may trigger both projections.
  for (const [kind, entry] of adminKinds)
    if (entry.role === "trigger")
      assert.notEqual(
        readerKinds.get(kind)?.role,
        "trigger",
        "one event kind cannot trigger both projections: " + kind,
      );
  // P5-T005 FAQ truth: admin reads editable FAQ rows, the reader reads only
  // the frozen Publication payload resources.
  for (const table of [
    "faqs",
    "faq_variants",
    "faq_working_copies",
    "faq_category_assignments",
  ]) {
    assert(
      admin.rebuild.tables.includes(table),
      "admin FAQ rebuild must read " + table,
    );
  }
  assert(
    reader.rebuild.tables.includes("publication_faq_payloads"),
    "reader FAQ rebuild must read the frozen payload table",
  );
  for (const table of [
    "faqs",
    "faq_variants",
    "faq_working_copies",
    "faq_revisions",
    "faq_category_assignments",
  ])
    assert(
      reader.rebuild.neverReads.includes(table),
      "reader FAQ rebuild must never read " + table,
    );
  for (const kind of [
    "faq",
    "faq_variant",
    "faq_working_copy",
    "faq_revision",
    "faq_editorial_decision",
    "faq_category_assignment",
  ])
    assert.equal(
      adminKinds.get(kind)?.role,
      "trigger",
      "admin FAQ trigger expected: " + kind,
    );
  assert.equal(
    adminKinds.get("faq_category")?.role,
    "irrelevant",
    "category names are not indexed",
  );
  // P6-T007 API truth: admin reads editable definitions and immutable
  // revisions; the reader reads only frozen Publication API payloads.
  for (const table of ["api_definitions", "api_definition_revisions"])
    assert(
      admin.rebuild.tables.includes(table),
      "admin API rebuild must read " + table,
    );
  assert(
    reader.rebuild.tables.includes("publication_api_payloads"),
    "reader API rebuild must read the frozen payload table",
  );
  for (const table of ["api_definitions", "api_definition_revisions"])
    assert(
      reader.rebuild.neverReads.includes(table),
      "reader API rebuild must never read " + table,
    );
  for (const kind of ["api_definition", "api_definition_revision"])
    assert.equal(
      adminKinds.get(kind)?.role,
      "trigger",
      "admin API trigger expected: " + kind,
    );
  for (const kind of ["api_definition", "api_definition_revision"])
    assert.equal(
      readerKinds.get(kind)?.role,
      "irrelevant",
      "reader API content must only arrive through activation: " + kind,
    );
  for (const kind of [
    "faq",
    "faq_variant",
    "faq_working_copy",
    "faq_revision",
    "faq_editorial_decision",
    "faq_category",
    "faq_category_assignment",
  ])
    assert.equal(
      readerKinds.get(kind)?.role,
      "irrelevant",
      "reader FAQ content must only arrive through activation: " + kind,
    );
  // Readers are served only by an exact active Publication.
  assert(adminKinds.get("publication_activation")?.role, "classified");
  for (const kind of [
    "publication_activation",
    "publication_rollback",
    "site_deactivation",
  ])
    assert.equal(
      readerKinds.get(kind)?.role,
      "trigger",
      "reader trigger expected: " + kind,
    );
  for (const kind of [
    "publication_snapshot",
    "publication_build",
    "publication_build_intent",
    "site_preview",
    "site_audience_confirmation",
  ])
    assert.equal(
      readerKinds.get(kind)?.role,
      "candidate",
      "candidate must never be searchable: " + kind,
    );
  // Candidate and permission kinds are never triggers.
  // The reader projection must never be driven by editable Core content.
  for (const kind of [
    "document",
    "document_variant",
    "document_working_copy",
    "document_revision",
    "editorial_decision",
    "site_sources",
    "site_navigation",
  ])
    assert.notEqual(
      readerKinds.get(kind)?.role,
      "trigger",
      "reader must not be driven by " + kind,
    );
  // Triggers and permission events carry an explicit operation allowlist;
  // every other kind is classified by kind alone, so no consumer can infer an
  // unstated trigger from an operation that the contract never admitted.
  for (const entries of [admin.eventClassification, reader.eventClassification])
    for (const entry of entries ?? []) {
      if (entry.role === "trigger") continue;
      if (entry.role === "permission") {
        assert.deepEqual(
          entry.operations,
          ["permissions-update"],
          "permission events use only permissions-update: " + entry.kind,
        );
        continue;
      }
      assert.equal(
        entry.operations,
        undefined,
        "non-trigger kinds cannot declare operations: " + entry.kind,
      );
    }
  // Permission events never re-index; access is resolved per query.
  for (const kind of ["project_membership", "space_grant", "document_grant"])
    assert.equal(
      adminKinds.get(kind)?.role,
      "permission",
      "permission event must stay outside the index: " + kind,
    );
  // P9-T007 chunk projections isolation invariants.
  assert.deepEqual(manifest.delivery.chunkIndexWrite, {
    admin: true,
    reader: true,
  });
  assert.deepEqual(manifest.delivery.chunkConsumers, [
    "admin-chunk-projection-v1",
    "reader-chunk-projection-v1",
  ]);
  assert.equal(manifest.delivery.chunkIndexWriteDeliveredIn, "P9-T007");
  assert.equal(manifest.isolation.chunkSharedIndex, false);
  assert.equal(manifest.isolation.chunkSharedDocumentSchema, false);
  assert.deepEqual(manifest.isolation.chunkKeyNamespaces, {
    admin: ["admc"],
    reader: ["rdrc"],
  });
  const chunkProjections = /** @type {any[]} */ (
    /** @type {any} */ (manifest).chunkProjections
  );
  assert(
    Array.isArray(chunkProjections) && chunkProjections.length === 2,
    "exactly two chunk projections are contracted",
  );
  const [adminChunk, readerChunk] = chunkProjections;
  assert.equal(adminChunk.projection, "admin_chunk");
  assert.equal(readerChunk.projection, "reader_chunk");
  assert.equal(adminChunk.index.uid, "docfabric_admin_chunks_v1");
  assert.equal(readerChunk.index.uid, "docfabric_reader_chunks_v1");
  assert.notEqual(adminChunk.index.uid, admin.index.uid);
  assert.notEqual(readerChunk.index.uid, reader.index.uid);
  assert.notEqual(adminChunk.index.uid, readerChunk.index.uid);
  assert.equal(adminChunk.index.primaryKey, "indexId");
  assert.equal(adminChunk.index.logicalKey, "chunkKey");
  assert.equal(readerChunk.index.primaryKey, "indexId");
  assert.equal(readerChunk.index.logicalKey, "chunkKey");
  const expectedEmbedders = [
    "vec_d384",
    "vec_d512",
    "vec_d768",
    "vec_d1024",
    "vec_d1536",
    "vec_d3072",
  ];
  assert.deepEqual(adminChunk.index.embedders, expectedEmbedders);
  assert.deepEqual(readerChunk.index.embedders, expectedEmbedders);
  assert(existsSync(join(schemaRoot, adminChunk.index.chunkSchema)));
  assert(existsSync(join(schemaRoot, readerChunk.index.chunkSchema)));
  assert.equal(
    adminChunkEngineKey("admc:airplm:document:getting-started:en:0"),
    "admc-6-airplm-document-15-getting-started-en-0",
  );
  assert.equal(
    readerChunkEngineKey(
      "rdrc:airplm-help-center:airplm-v1-normal:document:getting-started:en:0",
    ),
    "rdrc-18-airplm-help-center-16-airplm-v1-normal-document-15-getting-started-en-0",
  );
  for (const table of adminChunk.rebuild.tables)
    assert(tables.has(table), "unknown admin_chunk rebuild table: " + table);
  for (const table of readerChunk.rebuild.tables)
    assert(tables.has(table), "unknown reader_chunk rebuild table: " + table);
  for (const table of [
    ...adminChunk.rebuild.neverReads,
    ...readerChunk.rebuild.neverReads,
  ])
    assert(tables.has(table), "unknown chunk never-reads table: " + table);
  const adminChunkSources = new Set(adminChunk.rebuild.tables);
  for (const table of readerChunk.rebuild.tables)
    assert(
      !adminChunkSources.has(table),
      "chunk rebuild sources must stay disjoint: " + table,
    );
  assert(
    adminChunk.rebuild.neverReads.includes("publications"),
    "admin_chunk rebuild must not read publication snapshots",
  );
  for (const table of ["document_working_copies", "document_variants"])
    assert(
      readerChunk.rebuild.neverReads.includes(table),
      "reader_chunk rebuild must not read " + table,
    );
  for (const gate of [
    readerChunk.sourceOfTruth.activationGate,
    readerChunk.accessContext.activationGate,
    readerChunk.accessContext.servingStateGate,
  ]) {
    assert.match(String(gate), /serving_state='serving'/);
    assert.doesNotMatch(String(gate), /serving_state='active'/);
  }
  return {
    projections: projections.map((projection) => projection.projection),
    indexes: projections.map((projection) => projection.index.uid),
    chunkProjections: chunkProjections.map((p) => p.projection),
    chunkIndexes: chunkProjections.map((p) => p.index.uid),
    coreKinds: vocabulary.kinds.length,
    coreOperations: vocabulary.operations.length,
    adminTables: admin.rebuild.tables.length,
    readerTables: reader.rebuild.tables.length,
  };
}

/** Scan the browser-side roots for forbidden direct index access. */
export function validateBrowserIsolation() {
  const manifest = loadManifest();
  const { scannedRoots, scannedExtensions, forbiddenPatterns, exemptPrefixes } =
    manifest.browserAccess;
  /** @type {string[]} */
  const violations = [];
  /** @param {string} directory */
  const visit = (directory) => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (
        ["node_modules", "dist", ".astro", "coverage", "vendor"].includes(
          entry.name,
        )
      )
        continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
        continue;
      }
      const name = relative(repoRoot, path);
      if (exemptPrefixes.some((prefix) => name.startsWith(prefix))) continue;
      if (!scannedExtensions.some((extension) => name.endsWith(extension)))
        continue;
      const text = readFileSync(path, "utf8").toLowerCase();
      for (const pattern of forbiddenPatterns)
        if (text.includes(pattern)) violations.push(name + " :: " + pattern);
    }
  };
  for (const root of scannedRoots) visit(join(repoRoot, root));
  assert.deepEqual(
    violations,
    [],
    "browser code must not reach the index directly",
  );
  return { scannedRoots, violations: violations.length };
}

/** Run the shared fixture matrix: every case pins an exact verdict. */
export function runMatrix(directory = fixtureRoot) {
  /** @type {{entries: MatrixEntry[]}} */
  const matrix = JSON.parse(
    readFileSync(join(directory, "cases.json"), "utf8"),
  );
  const validator = createSearchProjectionValidator();
  const registered = new Set(matrix.entries.map((entry) => entry.file));
  for (const name of inventory(directory))
    if (name !== "cases.json" && !registered.has(name))
      assert.fail("fixture " + name + " is not registered in cases.json");
  /** @type {{file:string, projection:string, verdict:string}[]} */
  const results = [];
  for (const entry of matrix.entries) {
    const doc = JSON.parse(readFileSync(join(directory, entry.file), "utf8"));
    const before = JSON.stringify(doc);
    const result = validator.validate(doc, entry.projection);
    assert.equal(
      JSON.stringify(doc),
      before,
      "validation must not mutate input",
    );
    assert.equal(
      result.verdict,
      entry.expect,
      `${entry.file}: ${JSON.stringify(result.issues)}`,
    );
    assert.deepEqual(
      result.issues,
      entry.issues ?? [],
      "wrong expected issues: " + entry.file,
    );
    results.push({
      file: entry.file,
      projection: entry.projection,
      verdict: result.verdict,
    });
  }
  const kinds = new Set(results.map((result) => result.projection));
  assert.deepEqual([...kinds].sort(), [
    "admin",
    "admin_chunk",
    "reader",
    "reader_chunk",
  ]);
  assert.deepEqual(validator.counts(), {
    admin: matrix.entries.filter((entry) => entry.projection === "admin")
      .length,
    reader: matrix.entries.filter((entry) => entry.projection === "reader")
      .length,
    admin_chunk: matrix.entries.filter(
      (entry) => entry.projection === "admin_chunk",
    ).length,
    reader_chunk: matrix.entries.filter(
      (entry) => entry.projection === "reader_chunk",
    ).length,
  });
  return {
    entries: results.length,
    admin: results.filter((result) => result.projection === "admin").length,
    reader: results.filter((result) => result.projection === "reader").length,
    admin_chunk: results.filter((result) => result.projection === "admin_chunk")
      .length,
    reader_chunk: results.filter(
      (result) => result.projection === "reader_chunk",
    ).length,
  };
}

/** Root `validate-contracts` entry point: compile, then check every invariant. */
export function checkSearchProjectionContract() {
  const { admin, reader } = compileDocuments();
  const sample = JSON.parse(
    readFileSync(join(fixtureRoot, "admin-draft.json"), "utf8"),
  );
  assert(admin(sample), JSON.stringify(admin.errors));
  assert(
    reader(
      JSON.parse(
        readFileSync(join(fixtureRoot, "reader-published.json"), "utf8"),
      ),
    ),
  );
  const manifest = validateManifest();
  const browser = validateBrowserIsolation();
  const matrix = runMatrix();
  console.log(
    "Search projection isolation: " +
      JSON.stringify({ ...manifest, browser, matrix }),
  );
  return { ...manifest, browser, matrix };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    checkSearchProjectionContract();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
