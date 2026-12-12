import { FixtureGovernanceService } from "../fixtures/services/governanceServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixtureGovernance,
  fixtureGovernanceHealth,
} from "../fixtures/governanceFixture.ts";
import { HttpGovernanceService } from "../services/governanceService.ts";
import {
  governanceMarkers,
  governanceMatches,
  sortGovernanceDocuments,
} from "../services/governanceModel.ts";

const SUMMARY_FIXTURE = {
  documents: 6,
  affectedDocuments: 5,
  issues: 8,
  needsReview: 2,
  expired: 1,
  broken: 2,
  unassignedOwner: 3,
  brokenReferences: 5,
  unverifiedReferences: 2,
};

test("Governance fixture: complete summary is filter-independent and uses the visible denominator", () => {
  const all = fixtureGovernance("project-airplm");
  assert.deepEqual(all.summary, SUMMARY_FIXTURE);
  assert.equal(all.total, 5);
  assert.deepEqual(
    all.items.map((item) => item.documentId),
    ["doc-2", "doc-1", "doc-3", "doc-4", "doc-6"],
  );
  // doc-5 is healthy and only contributes to the documents denominator.
  assert.equal(
    all.items.some((item) => item.documentId === "doc-5"),
    false,
  );
  const expired = fixtureGovernance("project-airplm", {
    issueType: ["expired"],
  });
  assert.equal(expired.total, 1);
  assert.deepEqual(expired.summary, SUMMARY_FIXTURE);
  assert.deepEqual(
    expired.items.map((item) => item.documentId),
    ["doc-2"],
  );
});

test("Governance filters combine issue type, Space, owner and editorial state", () => {
  assert.deepEqual(
    fixtureGovernance("project-airplm", {
      ownerUserId: "unassigned",
    }).items.map((item) => item.documentId),
    ["doc-2", "doc-4", "doc-6"],
  );
  assert.deepEqual(
    fixtureGovernance("project-airplm", {
      ownerUserId: "user-admin",
    }).items.map((item) => item.documentId),
    ["doc-1"],
  );
  assert.deepEqual(
    fixtureGovernance("project-airplm", {
      issueType: ["broken"],
      spaceId: "space-dev-knowledge",
    }).items.map((item) => item.documentId),
    ["doc-3"],
  );
  assert.deepEqual(
    fixtureGovernance("project-airplm", {
      editorialState: "archived",
    }).items.map((item) => item.documentId),
    ["doc-6"],
  );
  assert.deepEqual(
    fixtureGovernance("project-airplm", {
      issueType: ["needs_review", "expired"],
    }).items.map((item) => item.documentId),
    ["doc-2", "doc-1", "doc-4"],
  );
  assert.deepEqual(
    fixtureGovernance("project-airplm", { spaceId: "space-missing" }).items,
    [],
  );
});

test("Governance sorting is deterministic and mirrors the server tie-breaks", () => {
  const urgency = fixtureGovernance("project-airplm");
  assert.deepEqual(
    urgency.items.map((item) => item.documentId),
    ["doc-2", "doc-1", "doc-3", "doc-4", "doc-6"],
  );
  const review = fixtureGovernance("project-airplm", { sort: "review_date" });
  assert.deepEqual(
    review.items.map((item) => item.documentId),
    ["doc-1", "doc-4", "doc-3", "doc-2", "doc-6"],
  );
  const expiration = fixtureGovernance("project-airplm", {
    sort: "expiration_date",
  });
  assert.deepEqual(
    expiration.items.map((item) => item.documentId),
    ["doc-2", "doc-1", "doc-3", "doc-4", "doc-6"],
  );
  const shuffled = [...urgency.items].reverse();
  assert.deepEqual(
    sortGovernanceDocuments(shuffled, "urgency").map((item) => item.documentId),
    urgency.items.map((item) => item.documentId),
  );
});

test("Governance cursor pages keep the summary and total and reject an unknown cursor", () => {
  const first = fixtureGovernance("project-airplm", { limit: 2 });
  assert.equal(first.items.length, 2);
  assert.equal(first.total, 5);
  assert.deepEqual(first.summary, SUMMARY_FIXTURE);
  assert.ok(first.nextCursor);
  const second = fixtureGovernance("project-airplm", {
    limit: 2,
    cursor: first.nextCursor ?? undefined,
  });
  assert.equal(second.items.length, 2);
  assert.equal(second.total, 5);
  assert.deepEqual(second.summary, SUMMARY_FIXTURE);
  const third = fixtureGovernance("project-airplm", {
    limit: 2,
    cursor: second.nextCursor ?? undefined,
  });
  assert.equal(third.items.length, 1);
  assert.equal(third.nextCursor, null);
  assert.throws(
    () => fixtureGovernance("project-airplm", { cursor: "not-a-cursor" }),
    (error: unknown) =>
      (error as { status?: number }).status === 400 &&
      (error as { code?: string }).code === "INVALID_CURSOR",
  );
});

test("Governance markers and matching never invent a marker on a healthy Document", () => {
  const healthy = fixtureGovernance("project-airplm").items.find(
    (item) => item.documentId === "doc-3",
  );
  assert.deepEqual(governanceMarkers(healthy!), ["broken"]);
  assert.equal(governanceMatches(healthy!, {}), true);
  assert.equal(governanceMatches(healthy!, { issueType: ["expired"] }), false);
  const empty = fixtureGovernance("project-airplm", {}, "empty");
  assert.equal(empty.summary.affectedDocuments, 0);
  assert.equal(empty.summary.documents, 6);
  assert.equal(empty.total, 0);
});

test("Governance fixture service exposes loading, empty, error and detail states", async () => {
  const empty = await new FixtureGovernanceService("empty").list(
    "project-airplm",
  );
  assert.equal(empty.items.length, 0);
  await assert.rejects(
    () => new FixtureGovernanceService("error").list("project-airplm"),
    (error: unknown) => (error as { status?: number }).status === 503,
  );
  const health = await new FixtureGovernanceService().getHealth("doc-1");
  // P8-T008: the fixture grew a broken block_link entry (editor-anchor-note)
  // so the governance demo can exercise the inline locate highlight.
  assert.equal(health.summary.broken, 3);
  assert.equal(health.summary.unverified, 1);
  assert.equal(health.contexts[0].issues[0].status, "broken");
  assert.equal(
    health.contexts[0].issues.find(
      (issue) => issue.reason === "external_not_checked",
    )?.status,
    "unverified",
  );
  await assert.rejects(
    () => new FixtureGovernanceService("health-error").getHealth("doc-1"),
    (error: unknown) => (error as { status?: number }).status === 503,
  );
  await assert.rejects(
    () => new FixtureGovernanceService().getHealth("doc-missing"),
    (error: unknown) => (error as { status?: number }).status === 404,
  );
});

test("HttpGovernanceService: query encoding, formal operation path and health read", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    requests.push(url);
    if (url.includes("/governance")) {
      return new Response(
        JSON.stringify({
          projectId: "project-airplm",
          evaluatedOn: "2026-11-15",
          summary: SUMMARY_FIXTURE,
          total: 0,
          items: [],
          nextCursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/health")) {
      return new Response(JSON.stringify(fixtureGovernanceHealth("doc-1")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        type: "about:blank",
        title: "no",
        status: 404,
        code: "NOT_FOUND",
        traceId: "t",
      }),
      { status: 404, headers: { "Content-Type": "application/problem+json" } },
    );
  }) as typeof fetch;
  try {
    const http = new HttpGovernanceService("/api/v1");
    const result = await http.list("project-airplm", {
      issueType: ["broken", "expired", "broken"],
      spaceId: "space-user-guide",
      ownerUserId: "unassigned",
      editorialState: "approved",
      sort: "review_date",
      limit: 25,
    });
    assert.equal(result.summary.issues, 8);
    const path = new URL(requests[0], "http://x");
    assert.equal(path.pathname, "/api/v1/projects/project-airplm/governance");
    assert.equal(path.searchParams.get("issueType"), "broken,expired");
    assert.equal(path.searchParams.get("spaceId"), "space-user-guide");
    assert.equal(path.searchParams.get("ownerUserId"), "unassigned");
    assert.equal(path.searchParams.get("editorialState"), "approved");
    assert.equal(path.searchParams.get("sort"), "review_date");
    assert.equal(path.searchParams.get("limit"), "25");
    const health = await http.getHealth("doc-1");
    assert.equal(health.documentId, "doc-1");
    assert.equal(
      new URL(requests[1], "http://x").pathname,
      "/api/v1/documents/doc-1/health",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HttpGovernanceService: 404 is a masked read failure with the formal problem code", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        type: "urn:docfabric:problem:not-found",
        title: "Resource unavailable",
        status: 404,
        code: "NOT_FOUND",
        traceId: "trace-1",
      }),
      { status: 404, headers: { "Content-Type": "application/problem+json" } },
    )) as typeof fetch;
  try {
    const http = new HttpGovernanceService("/api/v1");
    await assert.rejects(
      () => http.list("project-missing"),
      (error: unknown) =>
        (error as { status?: number }).status === 404 &&
        (error as { code?: string }).code === "NOT_FOUND",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
