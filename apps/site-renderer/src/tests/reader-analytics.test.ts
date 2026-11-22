// P8-T004 reader analytics helper tests (ADR-047): URL construction, the
// anonymous visitor key inputs, local vote state and the fire-and-forget fetch
// contracts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyticsApiUrl,
  cookieVisitorValue,
  ensureVisitorSession,
  fetchFeedbackTally,
  normalizeVisitorSession,
  randomVisitorId,
  readStoredVote,
  reportPageView,
  submitFeedback,
  utcDayKey,
  visitorCookie,
  voteStorageKey,
  writeStoredVote,
  type ReaderAnalyticsConfig,
} from "../lib/readerAnalytics.ts";

const remote: ReaderAnalyticsConfig = {
  siteId: "site-1",
  coreBaseUrl: "https://core.example",
};
const privateSameOrigin: ReaderAnalyticsConfig = {
  siteId: "site-1",
  coreBaseUrl: "",
};
const managedGateway: ReaderAnalyticsConfig = {
  analyticsEndpoint: "/s/help/_gateway/analytics",
};
const session = "0123456789abcdef0123456789abcdef";

test("analytics URLs keep the reader gateway convention", () => {
  assert.equal(
    analyticsApiUrl(remote, "page-views"),
    "https://core.example/api/v1/public/sites/site-1/analytics/page-views",
  );
  assert.equal(
    analyticsApiUrl(remote, "feedback"),
    "https://core.example/api/v1/public/sites/site-1/analytics/feedback",
  );
  assert.equal(
    analyticsApiUrl(privateSameOrigin, "feedback"),
    "/api/v1/public/sites/site-1/analytics/feedback",
  );
  // P3-T022 managed runtime: only the mount-prefixed same-origin endpoint is
  // serialized into the reader page; no Site id or Core origin is involved.
  assert.equal(
    analyticsApiUrl(managedGateway, "feedback"),
    "/s/help/_gateway/analytics/feedback",
  );
});

test("visitor sessions are random, bounded and reused", () => {
  const fakeCrypto = {
    getRandomValues: (bytes: Uint8Array) => {
      bytes.fill(0xab);
      return bytes;
    },
  } as unknown as Crypto;
  assert.equal(randomVisitorId(fakeCrypto), "ab".repeat(16));
  assert.equal(normalizeVisitorSession("short"), null);
  assert.equal(normalizeVisitorSession("bad value with spaces"), null);
  assert.equal(normalizeVisitorSession(session), session);

  const store = new Map<string, string>();
  const sessionStore = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
  let cookieSet = "";
  const generated = ensureVisitorSession({
    cookieValue: null,
    setCookie: (value) => (cookieSet = value),
    sessionStore,
    cryptoObject: fakeCrypto,
  });
  assert.equal(generated, "ab".repeat(16));
  assert.equal(cookieSet, generated);
  assert.equal(store.get("docfabric_reader_visitor"), generated);
  assert.equal(
    ensureVisitorSession({
      cookieValue: generated,
      setCookie: () => assert.fail("existing cookie must not be rewritten"),
      sessionStore: null,
      cryptoObject: fakeCrypto,
    }),
    generated,
  );
  // A blocked cookie falls back to the per-tab session value.
  assert.equal(
    ensureVisitorSession({
      cookieValue: null,
      sessionStore,
      cryptoObject: fakeCrypto,
    }),
    generated,
  );
});

test("visitor cookie parsing and the 30-day first-party cookie", () => {
  assert.equal(
    cookieVisitorValue("a=1; docfabric_reader_visitor=" + session + "; b=2"),
    session,
  );
  assert.equal(cookieVisitorValue("a=1"), null);
  assert.equal(
    visitorCookie(session, false),
    `docfabric_reader_visitor=${session}; Path=/; Max-Age=2592000; SameSite=Lax`,
  );
  assert.match(visitorCookie(session, true), /; Secure$/);
});

test("UTC day and per-day local vote state", () => {
  assert.equal(utcDayKey(new Date("2026-11-15T23:59:59Z")), "2026-11-15");
  assert.equal(utcDayKey(new Date("2026-11-16T00:00:01Z")), "2026-11-16");
  const key = voteStorageKey("/docs/a", "2026-11-15");
  assert.equal(key, "docfabric.feedback.v1:2026-11-15:/docs/a");
  const store = new Map<string, string>();
  const storage = {
    getItem: (name: string) => store.get(name) ?? null,
    setItem: (name: string, value: string) => void store.set(name, value),
  };
  assert.equal(readStoredVote(storage, key), null);
  writeStoredVote(storage, key, "helpful");
  assert.equal(readStoredVote(storage, key), "helpful");
  writeStoredVote(storage, key, "not_helpful");
  assert.equal(readStoredVote(storage, key), "not_helpful");
  store.set(key, "bogus");
  assert.equal(readStoredVote(storage, key), null);
});

test("page views are fire-and-forget POSTs with the right credential mode", async () => {
  const captured: Array<{ url: string; init: RequestInit }> = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({ url: String(input), init: init ?? {} });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  assert.equal(await reportPageView(remote, "/docs/a", session, fake), true);
  assert.equal(captured.length, 1);
  const seen = captured[0]!;
  assert.equal(
    seen.url,
    "https://core.example/api/v1/public/sites/site-1/analytics/page-views",
  );
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.keepalive, true);
  assert.equal(seen.init.credentials, "omit");
  assert.deepEqual(JSON.parse(String(seen.init.body)), {
    route: "/docs/a",
    anonymousSessionId: session,
  });

  const privateCapture = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    captured.length = 0;
    captured.push({ url: "", init: init ?? {} });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  assert.equal(
    await reportPageView(privateSameOrigin, "/docs/a", session, privateCapture),
    true,
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.init.credentials, "same-origin");

  const failing = (async () => {
    throw new Error("network down");
  }) as typeof fetch;
  assert.equal(
    await reportPageView(remote, "/docs/a", session, failing),
    false,
  );
});

test("feedback tally parses explicit null rates and rejects malformed bodies", async () => {
  const tally = (body: unknown) =>
    (async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
  assert.deepEqual(
    await fetchFeedbackTally(
      remote,
      "/docs/a",
      tally({
        route: "/docs/a",
        helpfulVotes: 3,
        totalVotes: 4,
        helpfulRate: 0.75,
      }),
    ),
    { helpfulVotes: 3, totalVotes: 4, helpfulRate: 0.75 },
  );
  assert.deepEqual(
    await fetchFeedbackTally(
      remote,
      "/docs/a",
      tally({
        route: "/docs/a",
        helpfulVotes: 0,
        totalVotes: 0,
        helpfulRate: null,
      }),
    ),
    { helpfulVotes: 0, totalVotes: 0, helpfulRate: null },
  );
  assert.equal(
    await fetchFeedbackTally(
      remote,
      "/docs/a",
      tally({
        route: "/docs/a",
        helpfulVotes: 2,
        totalVotes: 1,
        helpfulRate: 2,
      }),
    ),
    null,
  );
  assert.equal(
    await fetchFeedbackTally(
      remote,
      "/docs/a",
      (async () => new Response("", { status: 503 })) as typeof fetch,
    ),
    null,
  );
});

test("feedback submission posts the vote and updates from the returned tally", async () => {
  const captured: Array<{ url: string; init: RequestInit }> = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({ url: String(input), init: init ?? {} });
    return new Response(
      JSON.stringify({
        route: "/docs/a",
        helpfulVotes: 1,
        totalVotes: 1,
        helpfulRate: 1,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  assert.deepEqual(
    await submitFeedback(remote, "/docs/a", true, session, fake),
    {
      helpfulVotes: 1,
      totalVotes: 1,
      helpfulRate: 1,
    },
  );
  assert.equal(captured.length, 1);
  const seen = captured[0]!;
  assert.equal(
    seen.url,
    "https://core.example/api/v1/public/sites/site-1/analytics/feedback",
  );
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.credentials, "omit");
  assert.deepEqual(JSON.parse(String(seen.init.body)), {
    route: "/docs/a",
    vote: "helpful",
    anonymousSessionId: session,
  });
  const failing = (async () =>
    new Response("", { status: 503 })) as typeof fetch;
  assert.equal(
    await submitFeedback(remote, "/docs/a", false, session, failing),
    null,
  );
});
