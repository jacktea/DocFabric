import { FixtureOrganizationMemberService } from "../fixtures/services/organizationMemberServiceFixture.ts";
import { FixtureApiTokenService } from "../fixtures/services/apiTokenServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { authService } from "../services/authService.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");
const read = (relative: string) =>
  fs.readFileSync(path.join(repoRoot, relative), "utf8");

const originalFetch = globalThis.fetch;

function stubFetch(handler: (url: string, init: RequestInit) => Response): {
  calls: { url: string; init: RequestInit }[];
} {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const request = init ?? {};
    calls.push({ url, init: request });
    return handler(url, request);
  }) as typeof fetch;
  return { calls };
}

test("P7-T008: password login uses the same-origin session API and keeps cookies", async () => {
  const { calls } = stubFetch(
    () =>
      new Response(
        JSON.stringify({
          status: "authenticated",
          session: {
            principalId: "user-1",
            displayName: "Admin",
            organizationId: "org-1",
            organizationName: "Acme",
            authMethod: "password",
            mustChangePassword: false,
            expiresAt: "2026-11-09T20:00:00Z",
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
  );
  try {
    const result = await authService.login(
      "admin@example.com",
      "password 12345",
    );
    assert.equal(result.status, "authenticated");
    assert.equal(calls[0].url, "/api/v1/auth/login");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.credentials, "include");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      email: "admin@example.com",
      password: "password 12345",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("2026-11-19: a username identifier is sent as username, not email", async () => {
  const { calls } = stubFetch(
    () =>
      new Response(
        JSON.stringify({
          status: "authenticated",
          session: {
            principalId: "user-1",
            displayName: "Admin",
            username: "admin",
            organizationId: "org-1",
            organizationName: "Acme",
            authMethod: "password",
            mustChangePassword: false,
            expiresAt: "2026-11-09T20:00:00Z",
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
  );
  try {
    const result = await authService.login("Admin", "password 1");
    assert.equal(result.status, "authenticated");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      username: "admin",
      password: "password 1",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P7-T008: session bootstrap maps 401 to anonymous and keeps no bearer token", async () => {
  const { calls } = stubFetch(
    () =>
      new Response(JSON.stringify({ code: "UNAUTHENTICATED" }), {
        status: 401,
        headers: { "content-type": "application/problem+json" },
      }),
  );
  try {
    assert.equal(await authService.getSession(), null);
    assert.equal(calls[0].url, "/api/v1/auth/session");
    assert.equal(calls[0].init.credentials, "include");
    assert.equal(
      (calls[0].init.headers as Record<string, string>).Authorization,
      undefined,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P7-T008/P7-T009: console has no manual Core connection or bearer input", () => {
  const app = read("App.tsx");
  assert.ok(app.includes("AuthProvider"));
  assert.ok(app.includes("LoginPage"));
  assert.ok(app.includes("ForcePasswordChange"));
  assert.ok(!app.includes("CoreConnectDialog"));
  assert.ok(!app.includes("coreHeaders"));
  assert.ok(
    !fs.existsSync(path.join(repoRoot, "components/common/CoreConnection.tsx")),
  );
  assert.ok(
    !fs.existsSync(
      path.join(repoRoot, "components/common/CoreConnectDialog.tsx"),
    ),
  );

  const components = fs
    .readdirSync(path.join(repoRoot, "components"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      fs
        .readdirSync(path.join(repoRoot, "components", entry.name))
        .filter((file) => file.endsWith(".tsx"))
        .map((file) => `components/${entry.name}/${file}`),
    )
    .map(read)
    .join("\n");
  assert.ok(!components.includes("Bearer 凭证"));
  assert.ok(!components.includes("API 地址"));
  assert.ok(!components.includes("连接 Core API"));
  assert.ok(components.includes("修改密码"));
  assert.ok(components.includes("退出登录"));
});

test("P7-T009: fixture member service creates an email account and resets its password", async () => {
  const service = new FixtureOrganizationMemberService({
    organizationId: "org-1",
  });
  const created = await service.createMember("org-1", {
    email: "new@example.com",
    displayName: "New User",
    initialPassword: "initial password 1",
    role: "editor",
  });
  assert.equal(created.value.email, "new@example.com");
  assert.equal(created.value.status, "active");
  assert.equal(created.value.hasPassword, true);
  assert.equal(created.value.mustChangePassword, true);

  const reset = await service.resetPassword("org-1", created.value.userId);
  assert.equal(reset.mustChangePassword, true);
  assert.ok(reset.temporaryPassword);
});

test("P7-T009: fixture API tokens are listed, created once and revoked", async () => {
  const service = new FixtureApiTokenService();
  const created = await service.create("org-1", {
    name: "Integration",
    userId: "user-viewer",
    expiresInDays: 30,
  });
  assert.ok(created.token.startsWith("fixture-token-"));
  assert.equal(created.apiToken.organizationId, "org-1");
  const page = await service.list("org-1");
  assert.equal(page.items.length, 1);
  await service.revoke("org-1", created.apiToken.tokenId);
  const after = await service.list("org-1");
  assert.ok(after.items[0].revokedAt);
});
