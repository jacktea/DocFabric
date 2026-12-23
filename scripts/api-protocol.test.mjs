import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadOpenAPI, compileAPI, repoRoot } from "./openapi-contract.mjs";
import {
  checkProtocolCases,
  checkResponseSemantics,
  validateExchange,
  validateSequence,
} from "./api-protocol.mjs";

const matrix = () =>
  JSON.parse(
    readFileSync(resolve(repoRoot, "api/fixtures/protocol.json"), "utf8"),
  );

test("Document filters cannot certify a success outside the selected Space or subtree", async () => {
  const api = await loadOpenAPI();
  const validator = compileAPI(api);
  const fixture = matrix().sequences.find(
    (/** @type {any} */ s) => s.id === "createDocument-same-key-replay",
  ).exchanges[0];
  const document = structuredClone(fixture.response.input.body);
  const exchange = {
    operationId: "listProjectDocuments",
    request: {
      path: { projectId: document.projectId },
      query: { spaceId: document.spaceId, subtreeRootNodeId: "other" },
    },
    response: {
      status: 200,
      input: {
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
        body: { items: [document], nextCursor: null },
      },
    },
  };
  assert.equal(validateExchange(api, exchange, validator).valid, false);
  exchange.request.query.subtreeRootNodeId = document.documentId;
  assert.equal(validateExchange(api, exchange, validator).valid, true);
  document.parentNodeId = "f_parent1";
  document.ancestorPath = [
    { nodeId: "f_parent1", kind: "folder", title: "Guides", slug: "guides" },
  ];
  exchange.request.query.subtreeRootNodeId = "f_parent1";
  assert.equal(validateExchange(api, exchange, validator).valid, true);
  exchange.request.query.spaceId = "another-space";
  assert.equal(validateExchange(api, exchange, validator).valid, false);
});

test("complete protocol exchanges and sequences preserve inputs and reject unsafe output", async () => {
  const api = await loadOpenAPI(),
    validator = compileAPI(api),
    m = matrix(),
    before = structuredClone(m);
  const report = checkProtocolCases(api, m, validator);
  // P4-T005 adds the three searchSite denial exchanges.
  // P6-T002 adds twelve import/preflight error exchanges.
  // P6-T004 adds five contract error exchanges.
  // P7-T001 adds Team/Project-member success and error exchanges.
  // P7-T003 adds identity provider, login, session and logout exchanges.
  // P7-T004 adds the four private-reader 401/403 exchanges.
  // P7-T005 adds the two restricted reader search 401/403 exchanges.
  // P7-T002 adds thirty-four member/permission explanation exchanges.
  // P7-T007 adds one restricted rollback comparison success exchange.
  // P7-T008/P7-T009 add fifty-three local-account/session/member/token exchanges.
  // P2-T039 adds 34 folder/move protocol exchanges.
  // P2-T040 adds four strict adminMedia upload exchanges.
  // P8-T001 adds fifteen Document governance protocol exchanges.
  // P8-T003 adds six project governance protocol exchanges (success plus 400/401/403/404/422).
  // P8-T004 adds ten reader analytics exchanges (PV 204, tally 200/null, and 400/401/403/404/503).
  // P8-T005 adds an authenticated Analytics read with a nullable report and rates.
  // P2-T050 adds ten Space settings/candidate exchanges and a candidate pagination sequence.
  // P7-T010 adds fourteen Organization profile exchanges.
  // P3-T020 adds the 0.72.0 SiteRuntime/entrypoint/slug/resolve exchanges.
  // P3-T026 adds seven restoreSiteEntrypoint exchanges.
  // P3-T027 adds seven releaseSiteEntrypoint exchanges.
  // P2-T074 updates collection/updateDocument protocol fixtures to space-nodes/duplicate/variants.
  // P2-T080 retires 28 ProjectVersion exchanges and 2 sequences.
  // P3-T038 adds 6 SiteAppearance / ThemePreset 0.81.0 protocol exchanges.
  // P9-T001 adds 73 Phase 9 AI foundation exchanges and 1 cursor sequence (0.82.0).
  // P9-T003 adds 31 Phase 9 AI authoring/translate/apply exchanges and 1 idempotency sequence (0.83.0).
  // P2-T086 adds content two-stage deletion, trash, preflight, and FAQ variant exchanges (0.84.0).
  // P9-T008 adds hybrid searchMode + Grounded RAG Q&A SSE exchanges (0.85.0).
  // P2-T103 (0.88.0) adds 51 export / transfer job exchanges; P2-T109 (0.89.0)
  // adds 48 stage-2 import exchanges (4 operations x success/denial matrix).
  // 0.90.0 adds 8 deleteTransferJob exchanges (204 + every declared 4xx/5xx).
  // 0.91.0 adds 14 Mermaid render cache exchanges (2 operations x full status matrix).
  // 0.92.0 (P2-T115) adds 69 Document annotation exchanges and 1 idempotency sequence.
  // 0.93.0 (P9-T011) adds 28 cross-entity generation exchanges (4 operations x
  // success + 400/401/403/404/409/422).
  // 0.94.0 adds export_space_epub and EpubOptions cover mode exchanges.
  // 0.95.0 (P2-T122) adds 37 Drawings exchanges and 1 idempotency sequence.
  // 0.96.0 (P3-T044) adds 49 Site distribution/redirect exchanges, 1 idempotency sequence, and 1 cursor sequence.
  // 0.97.0 (P3-T050) adds 5 ApiTokenAccessScope / mcpEnabled exchanges.
  // 0.98.0 (P3-T064) adds 96 webhook subscription/delivery/SMTP exchanges
  // (18 operations x every declared >=400 status, including the 400 of the
  // four body-less rotation/test POSTs).
  // 0.99.0 (P8-T013) adds 11 protocol exchanges (getProjectCounts/getOrganizationCounts 4xx + getPublicSitePublicationResource 304).
  // 0.100.0 (P8-T015) adds 41 conditional GET exchanges (one 304 per declared operation).
  // 0.103.0 (ADR-075) adds 6 executeApiDefinitionTryIt exchanges (200 + 400/401/403/404/422).
  // 0.104.0 (P3-T077/ADR-076) adds 8 listCliDownloads/downloadCliBuild exchanges.
  // 0.105.0 (P2-T152/ADR-078) adds 22 native-package / Project space import exchanges and 1 sequence.
  // 0.105.0 additive space deletion adds 16 delete-preflight / delete exchanges.
  // 0.106.0 (P2-T158) adds 87 editorial productivity error exchanges across 14 operations,
  // plus getDocumentTemplate-304 for conditional GET.
  // 0.106.0 follow-up adds 33 template category protocol exchanges across 5 operations.
  // 0.107.0 (P8-T035) adds 104 audit/DLQ/webhook-replay protocol exchanges across 12 operations.
  // 0.108.0 adds 7 purgeOrganizationApiToken exchanges (204 + 400/401/403/404/409/422).
  // 0.109.0 (P2-T170) adds 24 file document exchanges (uploadSpaceFile, updateFileDocument, getDocumentFileContent incl. 304/413/416).
  // 0.110.0: P2-T172 adds 46 file version/editorial exchanges,
  // P2-T173 adds 68 standalone board exchanges.
  assert.equal(report.cases, 2582);
  assert.equal(report.sequences, 55);
  assert(report.results.some((r) => r.verdict === "invalid"));
  assert.deepEqual(m, before);
  // An apparently successful review response cannot redirect the selected
  // target or silently lose the action/actor/reason audit record.
  const submitted = structuredClone(
    m.entries.find(
      (/** @type {any} */ e) => e.id === "applyEditorialAction-200",
    ),
  );
  submitted.response.input.body.reviewRevision = 2;
  assert.equal(validateExchange(api, submitted, validator).valid, false);
  submitted.response.input.body.reviewRevision = 1;
  submitted.response.input.body.decisions[0].createdAt = "not-a-timestamp";
  assert.equal(validateExchange(api, submitted, validator).valid, false);
  const reversed = structuredClone(m.sequences[0]);
  reversed.exchanges[0].response.input.body.items[0].projectId = "project-2";
  reversed.exchanges[1].response.input.body.items[0].projectId = "project-1";
  assert.equal(
    validateSequence(api, reversed, validator).valid,
    false,
    "cursor ordering cannot reverse across pages",
  );
  const legacy = JSON.parse(
    readFileSync(resolve(repoRoot, "api/fixtures/cases.json"), "utf8"),
  );
  for (const operationId of ["saveWorkingCopy", "createRevision"]) {
    const request = legacy.entries.find(
      (/** @type {any} */ e) => e.id === operationId + "-request",
    ).input;
    const response = legacy.entries.find(
      (/** @type {any} */ e) => e.id === operationId + "-response",
    );
    const exchange = {
      operationId,
      request,
      response: {
        status: response.status,
        input: structuredClone(response.input),
      },
    };
    if (operationId === "createRevision")
      exchange.response.input.body.sourceWorkingCopyVersion = "wrong-version";
    else exchange.response.input.body.title = "different saved input";
    assert.equal(validateExchange(api, exchange, validator).valid, false);
  }
});

test("protocol unknown expectations, missing failures, duplicate IDs and extra input cannot bypass validation", async () => {
  const api = await loadOpenAPI(),
    validator = compileAPI(api);
  const unknown = matrix();
  unknown.entries[0].expect = "skip";
  assert.throws(
    () => checkProtocolCases(api, unknown, validator),
    /unknown protocol expectation/,
  );
  const missing = matrix();
  missing.entries = missing.entries.filter(
    (/** @type {any} */ e) => e.id !== "updateSpaceNode-412",
  );
  assert.throws(
    () => checkProtocolCases(api, missing, validator),
    /Missing protocol error fixture updateSpaceNode:412/,
  );
  const duplicate = matrix();
  duplicate.entries.push(duplicate.entries[0]);
  assert.throws(
    () => checkProtocolCases(api, duplicate, validator),
    /duplicate\/invalid protocol id/,
  );
  const wrong = matrix();
  wrong.entries.find(
    (/** @type {any} */ e) => e.id === "listProjects-400",
  ).expect = "invalid";
  assert.throws(
    () => checkProtocolCases(api, wrong, validator),
    /listProjects-400/,
  );
  const extra = matrix().entries[0];
  extra.response.secret = "unowned";
  assert.throws(
    () => validateExchange(api, extra, validator),
    /Unknown response envelope/,
  );
  const sequence = matrix().sequences[0];
  sequence.kind = "skip";
  assert.throws(
    () => validateSequence(api, sequence, validator),
    /Unknown sequence kind/,
  );
});

test("one write version, case-insensitive header fields, strict conditions and cursor limits", async () => {
  const api = await loadOpenAPI(),
    v = compileAPI(api);
  const entry = matrix().entries.find(
    (/** @type {any} */ e) => e.id === "draft-stale-same-approved",
  );
  const request = structuredClone(entry.request),
    before = structuredClone(entry.request);
  request.headers = { "If-Match": request.headers["if-match"] };
  assert(v.validateOperation("saveWorkingCopy", "request", request).valid);
  assert(validateExchange(api, { ...entry, request }, v).valid);
  assert.deepEqual(entry.request, before);
  request.headers["if-match"] = '"another"';
  assert.equal(
    v.validateOperation("saveWorkingCopy", "request", request).valid,
    false,
  );
  request.headers = { "if-match": '"wc-old"' };
  request.body.expectedWorkingCopyVersion = "wc-old";
  assert.equal(
    v.validateOperation("saveWorkingCopy", "request", request).valid,
    false,
    "no independent body lock",
  );
  delete request.body.expectedWorkingCopyVersion;
  for (const tag of ['W/"old"', "*", '"a", "b"', "unquoted"]) {
    request.headers["if-match"] = tag;
    assert.equal(
      v.validateOperation("saveWorkingCopy", "request", request).valid,
      false,
    );
  }
  for (const limit of [0, 101, "50", null])
    assert.equal(
      v.validateOperation("listProjects", "request", {
        query: { organizationId: "org-1", limit },
      }).valid,
      false,
    );
  assert.equal(
    v.validateOperation("listProjects", "request", {
      query: { organizationId: "org-1", cursor: "" },
    }).valid,
    false,
  );
  for (const key of ["short", "contains spaces 0000", "x".repeat(129)])
    assert.equal(
      v.validateOperation("createRevision", "request", {
        ...entry.request,
        headers: { "idempotency-key": key },
        body: {
          expectedWorkingCopyVersion: "wc-old",
          expectedApprovedRevision: 17,
        },
      }).valid,
      false,
    );
  const masked404 = structuredClone(
    matrix().entries.find(
      (/** @type {any} */ e) => e.id === "saveWorkingCopy-masked-404",
    ),
  );
  delete masked404.request.headers;
  assert.equal(validateExchange(api, masked404, v).valid, true);
});

test("activation comparisons reject mixed or unsuccessful candidates and missing active theme", async () => {
  const api = await loadOpenAPI(),
    validator = compileAPI(api);
  const entry = structuredClone(
    matrix().entries.find(
      (/** @type {any} */ e) => e.id === "getSiteActivationComparison-success",
    ),
  );
  assert.equal(validateExchange(api, entry, validator).valid, true);
  entry.response.input.body.targetBuild.publicationId = "foreign";
  assert.equal(validateExchange(api, entry, validator).valid, false);
  entry.response.input.body.targetBuild.publicationId =
    entry.response.input.body.target.publicationId;
  entry.response.input.body.targetBuild.state = "queued";
  assert.equal(validateExchange(api, entry, validator).valid, false);
  const theme = structuredClone(
    matrix().entries.find(
      (/** @type {any} */ e) => e.id === "resolveSiteThemeV2-success",
    ),
  );
  theme.response.input.body.activePublicationId = "published";
  assert.equal(validateExchange(api, theme, validator).valid, false);
});

test("rollback protocol rejects a rebound target, hidden policy delta and unavailable history eligibility", async () => {
  const api = await loadOpenAPI(),
    validator = compileAPI(api),
    m = matrix();
  const target = structuredClone(
    m.entries.find(
      (/** @type {any} */ e) => e.id === "getSiteRollbackComparison-success",
    ),
  );
  target.response.input.body.targetBuild.buildId = "different-build";
  assert.equal(validateExchange(api, target, validator).valid, false);
  const policy = structuredClone(
    m.entries.find(
      (/** @type {any} */ e) => e.id === "getSiteRollbackComparison-success",
    ),
  );
  policy.response.input.body.targetPolicy.audiences = ["Customer"];
  assert.equal(validateExchange(api, policy, validator).valid, false);
  const history = structuredClone(
    m.entries.find(
      (/** @type {any} */ e) => e.id === "listSitePublicationHistory-success",
    ),
  );
  history.response.input.body.items[0].artifactStatus = "unavailable";
  assert.equal(validateExchange(api, history, validator).valid, false);
});

test("webhook lists are identified by subscription and delivery ids and delivery records are newest first", () => {
  const entries = JSON.parse(
    readFileSync(resolve(repoRoot, "api/fixtures/cases.json"), "utf8"),
  ).entries;
  const template = (/** @type {string} */ id) =>
    structuredClone(entries.find((/** @type {any} */ entry) => entry.id === id))
      .input.body;
  const headers = {
    "content-type": "application/json",
    "cache-control": "no-store",
  };

  // Two Project-scoped subscriptions share one projectId and are still two
  // identities, ordered by subscription id.
  const subscriptions = template("listProjectWebhookSubscriptions-response");
  const another = structuredClone(subscriptions.items[0]);
  another.subscriptionId = "whs_proj_2";
  subscriptions.items.push(another);
  assert.deepEqual(
    checkResponseSemantics("listProjectWebhookSubscriptions", 200, {
      headers,
      body: subscriptions,
    }),
    [],
  );
  const descending = structuredClone(subscriptions);
  descending.items.reverse();
  assert.deepEqual(
    checkResponseSemantics("listProjectWebhookSubscriptions", 200, {
      headers,
      body: descending,
    }),
    ["list order is not strictly ascending"],
  );
  const cloned = structuredClone(subscriptions);
  cloned.items[1].subscriptionId = cloned.items[0].subscriptionId;
  assert.deepEqual(
    checkResponseSemantics("listProjectWebhookSubscriptions", 200, {
      headers,
      body: cloned,
    }),
    ["duplicate list identity", "list order is not strictly ascending"],
  );

  // Delivery records are newest first by (createdAt, deliveryId); the stored
  // microseconds decide before the id, whatever the textual offset.
  const record = (
    /** @type {string} */ deliveryId,
    /** @type {string} */ createdAt,
  ) => ({
    ...structuredClone(
      template("listOrganizationWebhookDeliveries-response").items[0],
    ),
    deliveryId,
    createdAt,
  });
  const newestFirst = {
    items: [
      record("whd_3", "2026-12-11T22:57:40.977523+08:00"),
      record("whd_2", "2026-12-11T22:57:40.977023+08:00"),
      record("whd_1", "2026-12-11T14:57:40.977023Z"),
    ],
    nextCursor: null,
  };
  assert.deepEqual(
    checkResponseSemantics("listOrganizationWebhookDeliveries", 200, {
      headers,
      body: newestFirst,
    }),
    [],
  );
  const oldestFirst = {
    items: [...newestFirst.items].reverse(),
    nextCursor: null,
  };
  assert.deepEqual(
    checkResponseSemantics("listOrganizationWebhookDeliveries", 200, {
      headers,
      body: oldestFirst,
    }),
    ["webhook delivery records are not newest first"],
  );
  const sameInstantIdsAscending = {
    items: [
      record("whd_1", "2026-12-11T22:57:40.977023+08:00"),
      record("whd_2", "2026-12-11T22:57:40.977023+08:00"),
    ],
    nextCursor: null,
  };
  assert.deepEqual(
    checkResponseSemantics("listOrganizationWebhookDeliveries", 200, {
      headers,
      body: sameInstantIdsAscending,
    }),
    ["webhook delivery records are not newest first"],
  );
});
