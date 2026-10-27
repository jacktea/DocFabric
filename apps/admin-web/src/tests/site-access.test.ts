import test from "node:test";
import assert from "node:assert/strict";
import {
  HttpSiteService,
  type SiteAudienceRisk,
} from "../services/siteService.ts";
import {
  ACCESS_POLICY_MODES,
  coverageFromFlagged,
  riskState,
} from "../components/sites/siteAccess.ts";

function risk(overrides: Partial<SiteAudienceRisk>): SiteAudienceRisk {
  return {
    siteId: "site-a",
    projectId: "project-a",
    accessMode: "public",
    flagged: [],
    stale: false,
    confirmation: null,
    ...overrides,
  };
}

test("risk states are mutually exclusive and derive the uncovered scope", () => {
  assert.equal(riskState(risk({})).kind, "no-exposure");
  assert.equal(
    riskState(risk({ accessMode: "restricted", stale: true })).kind,
    "restricted",
  );
  const flagged = [
    { documentId: "doc-1", title: "Customer guide", audience: "Customer" },
    { documentId: "doc-2", title: "Private guide", audience: "Private" },
  ] as SiteAudienceRisk["flagged"];
  const unconfirmed = riskState(risk({ flagged }));
  assert.equal(unconfirmed.kind, "unconfirmed");
  assert.deepEqual(unconfirmed.uncovered, flagged);
  const covered = riskState(
    risk({
      flagged,
      stale: false,
      confirmation: {
        confirmedByUserId: "admin-1",
        confirmedAt: "2026-10-27T00:00:00Z",
        covered: coverageFromFlagged(flagged),
      },
    }),
  );
  assert.equal(covered.kind, "confirmed");
  // A scope growth the stored confirmation does not cover is stale and the
  // UI shows exactly the new pairs, never the whole list.
  const grown = [
    ...flagged,
    {
      documentId: "doc-3",
      title: "Partner guide",
      audience: "Partner",
    },
  ] as SiteAudienceRisk["flagged"];
  const stale = riskState(
    risk({
      flagged: grown,
      stale: true,
      confirmation: {
        confirmedByUserId: "admin-1",
        confirmedAt: "2026-10-27T00:00:00Z",
        covered: coverageFromFlagged(flagged),
      },
    }),
  );
  assert.equal(stale.kind, "stale");
  assert.deepEqual(
    stale.uncovered.map((entry) => entry.documentId),
    ["doc-3"],
  );
});

test("the confirmation payload attests exactly the flagged classification pairs", () => {
  const flagged = [
    { documentId: "doc-1", title: "Customer guide", audience: "Customer" },
  ] as SiteAudienceRisk["flagged"];
  assert.deepEqual(coverageFromFlagged(flagged), [
    { documentId: "doc-1", audience: "Customer" },
  ]);
  // Titles never enter the stored confirmation.
  assert.ok(
    !JSON.stringify(coverageFromFlagged(flagged)).includes("Customer guide"),
  );
});

test("only the public mode is deliverable; other prototype modes stay Phase 7", () => {
  const open = ACCESS_POLICY_MODES.filter(
    (m) => !m.requirement.includes("Phase 7"),
  );
  assert.deepEqual(
    open.map((m) => m.key),
    ["public"],
  );
  assert.equal(
    ACCESS_POLICY_MODES.filter((m) => m.requirement.includes("Phase 7")).length,
    3,
  );
});

test("audience risk commands use the contract path with exact bodies", async () => {
  const before = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return new Response("{}", { status: 200 });
  };
  try {
    const client = new HttpSiteService("/api/v1", () => ({
      Authorization: "Bearer test-token",
    }));
    await client.audienceRisk("site-a");
    await client.confirmAudienceRisk(
      "site-a",
      [{ documentId: "doc-1", audience: "Customer" }],
      "access-key-123456",
    );
    assert.equal(calls[0].url, "/api/v1/sites/site-a/audience-risk");
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[1].url, "/api/v1/sites/site-a/audience-risk");
    assert.equal(calls[1].init.method, "POST");
    const headers = calls[1].init.headers as Record<string, string>;
    assert.equal(headers["Idempotency-Key"], "access-key-123456");
    assert.deepEqual(JSON.parse(String(calls[1].init.body)), {
      covered: [{ documentId: "doc-1", audience: "Customer" }],
    });
  } finally {
    globalThis.fetch = before;
  }
});
