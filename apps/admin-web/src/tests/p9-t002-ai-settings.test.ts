import { FixtureAiService } from "../fixtures/services/aiServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AiServiceError, HttpAiService } from "../services/aiService.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("FixtureAiService enforces write-only apiKey, If-Match ETag, role, archive freeze, SSRF probe, and rateLimitRpm", async () => {
  const svc = new FixtureAiService();
  const initial = await svc.getOrganizationAiSettings("org-1");
  assert.equal(initial.value.enabled, true);
  assert.equal(initial.value.chat?.hasApiKey, true);
  assert.ok(!("apiKey" in (initial.value.chat ?? {})));

  // Missing ETag -> 428
  await assert.rejects(
    () => svc.replaceOrganizationAiSettings("org-1", { enabled: true }, ""),
    (err: unknown) =>
      err instanceof AiServiceError &&
      err.status === 428 &&
      err.code === "PRECONDITION_REQUIRED",
  );

  // Omitted apiKey preserves hasApiKey=true; null clears it
  const preserved = await svc.replaceOrganizationAiSettings(
    "org-1",
    {
      enabled: true,
      chat: {
        providerType: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o",
      },
    },
    initial.etag,
  );
  assert.equal(preserved.value.chat?.hasApiKey, true);

  // Stale ETag -> 412
  await assert.rejects(
    () =>
      svc.replaceOrganizationAiSettings(
        "org-1",
        { enabled: false },
        initial.etag,
      ),
    (err: unknown) =>
      err instanceof AiServiceError &&
      err.status === 412 &&
      err.code === "RESOURCE_CONFLICT",
  );

  const cleared = await svc.replaceOrganizationAiSettings(
    "org-1",
    {
      enabled: true,
      chat: {
        providerType: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o",
        apiKey: null,
      },
    },
    preserved.etag,
  );
  assert.equal(cleared.value.chat?.hasApiKey, false);

  // SSRF probe returns diagnosticCode SSRF_BLOCKED
  const ssrfProbe = await svc.testOrganizationAiConnection("org-1", {
    capability: "chat",
    chat: {
      providerType: "openai_compatible",
      baseUrl: "http://169.254.169.254/v1",
      model: "gpt-4o-mini",
    },
  });
  assert.equal(ssrfProbe.ok, false);
  assert.equal(ssrfProbe.diagnosticCode, "SSRF_BLOCKED");

  // Non-admin -> 403 on write, test-connection, and usage
  svc.setRole("viewer");
  await assert.rejects(
    () => svc.testOrganizationAiConnection("org-1", { capability: "chat" }),
    (err: unknown) =>
      err instanceof AiServiceError &&
      err.status === 403 &&
      err.code === "FORBIDDEN",
  );
  await assert.rejects(
    () => svc.getOrganizationAiUsage("org-1"),
    (err: unknown) =>
      err instanceof AiServiceError &&
      err.status === 403 &&
      err.code === "FORBIDDEN",
  );

  // Archive freeze on Project & Site AI settings -> 409 ARCHIVED
  svc.setRole("administrator");
  const projInit = await svc.getProjectAiSettings("project-airplm");
  const siteInit = await svc.getSiteAiSettings("site-1");
  svc.setArchived(true);
  await assert.rejects(
    () =>
      svc.replaceProjectAiSettings(
        "project-airplm",
        { authoringEnabled: true, knowledgeAssistantEnabled: false },
        projInit.etag,
      ),
    (err: unknown) =>
      err instanceof AiServiceError &&
      err.status === 409 &&
      err.code === "ARCHIVED",
  );
  await assert.rejects(
    () =>
      svc.replaceSiteAiSettings(
        "site-1",
        {
          hybridSearchEnabled: true,
          readerQaEnabled: true,
          rateLimitRpm: 30,
        },
        siteInit.etag,
      ),
    (err: unknown) =>
      err instanceof AiServiceError &&
      err.status === 409 &&
      err.code === "ARCHIVED",
  );

  svc.setArchived(false);
  await assert.rejects(
    () =>
      svc.replaceSiteAiSettings(
        "site-1",
        {
          hybridSearchEnabled: true,
          readerQaEnabled: true,
          rateLimitRpm: 121,
        },
        siteInit.etag,
      ),
    (err: unknown) =>
      err instanceof AiServiceError &&
      err.status === 422 &&
      err.code === "VALIDATION_FAILED",
  );
});

test("HttpAiService sends If-Match and maps problem responses accurately", async () => {
  const originalFetch = globalThis.fetch;
  const calls: {
    url: string;
    method: string;
    ifMatch?: string;
    body?: unknown;
  }[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const bodyText = req.body ? await req.text() : "";
    calls.push({
      url: req.url,
      method: req.method,
      ifMatch: req.headers.get("If-Match") ?? undefined,
      body: bodyText ? JSON.parse(bodyText) : undefined,
    });

    if (req.url.endsWith("/organizations/org-1/ai/settings")) {
      return new Response(
        JSON.stringify({
          organizationId: "org-1",
          enabled: true,
          chat: null,
          embedding: null,
          vision: null,
          envChatConfigured: true,
          envEmbeddingConfigured: false,
          updatedAt: null,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"org-ai-http-1"',
          },
        },
      );
    }
    if (req.url.endsWith("/projects/proj-1/ai/settings")) {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:resource-conflict",
          title: "Resource changed",
          status: 412,
          code: "RESOURCE_CONFLICT",
          traceId: "trace-412",
        }),
        {
          status: 412,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }
    if (req.url.includes("/projects/proj-1/ai/usage")) {
      return new Response(
        JSON.stringify({
          organizationId: "org-1",
          projectId: "proj-1",
          startDate: "2026-10-27",
          endDate: "2026-11-25",
          timeZone: "UTC",
          retentionDays: 90,
          totals: {
            requests: 5,
            succeededRequests: 5,
            failedRequests: 0,
            promptTokens: 500,
            completionTokens: 200,
            totalTokens: 700,
            avgLatencyMs: 300,
          },
          byFeature: [],
          byModel: [],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  try {
    const svc = new HttpAiService(
      "https://console.example.test/api/v1",
      () => ({
        Authorization: "Bearer token-123",
      }),
    );
    const org = await svc.replaceOrganizationAiSettings(
      "org-1",
      { enabled: true },
      '"org-ai-http-0"',
    );
    assert.equal(org.etag, '"org-ai-http-1"');
    assert.equal(calls[0]?.method, "PUT");
    assert.equal(calls[0]?.ifMatch, '"org-ai-http-0"');

    await assert.rejects(
      () =>
        svc.replaceProjectAiSettings(
          "proj-1",
          { authoringEnabled: true, knowledgeAssistantEnabled: false },
          '"stale"',
        ),
      (err: unknown) =>
        err instanceof AiServiceError &&
        err.status === 412 &&
        err.code === "RESOURCE_CONFLICT",
    );

    const usage = await svc.getProjectAiUsage("proj-1", {
      startDate: "2026-10-27",
      endDate: "2026-11-25",
    });
    assert.equal(usage.totals.totalTokens, 700);
    assert.ok(calls[2]?.url.includes("startDate=2026-10-27"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Admin Web AI settings views wire Organization/Project/Site sections cleanly with @docfabric/ui boundaries", () => {
  const orgSettings = readAdminSrc(
    "components/organizations/OrganizationSettings.tsx",
  );
  assert.match(orgSettings, /AI 与模型/);
  assert.match(orgSettings, /OrganizationAiSettingsTab/);
  assert.match(orgSettings, /TabsTrigger/);

  const orgAiTab = readAdminSrc(
    "components/organizations/OrganizationAiSettingsTab.tsx",
  );
  assert.match(orgAiTab, /testOrganizationAiConnection/);
  assert.match(orgAiTab, /ConfirmAction/);
  assert.match(orgAiTab, /AiUsageSummaryCard/);
  assert.match(orgAiTab, /autoComplete="new-password"/);
  assert.match(orgAiTab, /只写不回显/);

  const projSettings = readAdminSrc(
    "components/settings/ProjectSettingsView.tsx",
  );
  assert.match(projSettings, /ProjectAiSettingsSection/);
  const projAi = readAdminSrc(
    "components/settings/ProjectAiSettingsSection.tsx",
  );
  assert.match(projAi, /authoringEnabled/);
  assert.match(projAi, /knowledgeAssistantEnabled/);
  assert.match(projAi, /AiUsageSummaryCard/);

  const siteMgmt = readAdminSrc("components/sites/SiteManagementView.tsx");
  assert.match(siteMgmt, /SiteAiSettingsSection/);
  const siteAi = readAdminSrc("components/sites/SiteAiSettingsSection.tsx");
  assert.match(siteAi, /hybridSearchEnabled/);
  assert.match(siteAi, /readerQaEnabled/);
  assert.match(siteAi, /rateLimitRpm/);
  assert.match(siteAi, /maxRateLimitRpm/);

  const usageCard = readAdminSrc("components/ai/AiUsageSummaryCard.tsx");
  assert.match(usageCard, /保留期/);
  assert.match(usageCard, /零正文/);

  for (const rel of [
    "components/organizations/OrganizationAiSettingsTab.tsx",
    "components/settings/ProjectAiSettingsSection.tsx",
    "components/sites/SiteAiSettingsSection.tsx",
    "components/ai/AiUsageSummaryCard.tsx",
    "services/aiService.ts",
  ]) {
    const src = readAdminSrc(rel);
    assert.doesNotMatch(
      src,
      /@radix-ui/,
      `${rel} must consume @docfabric/ui instead of direct Radix imports`,
    );
    assert.doesNotMatch(
      src,
      /\bindigo-\d+/,
      `${rel} must not use hardcoded indigo-* classes`,
    );
  }
});
