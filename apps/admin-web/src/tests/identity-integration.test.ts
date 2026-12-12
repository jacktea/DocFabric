import { FixtureIdentityService } from "../fixtures/services/identityServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { type IdentityServiceError } from "../services/identityService.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");

const read = (relative: string) =>
  fs.readFileSync(path.join(repoRoot, relative), "utf8");

test("P7-T003 identity integration keeps secrets write-only", () => {
  const service = read("services/identityService.ts");
  const page = read("components/identity/IdentityIntegration.tsx");
  const login = read("components/auth/LoginPage.tsx");
  const userMenu = read("components/layout/UserMenu.tsx");

  // Reads expose only hasClientSecret; the write body may carry clientSecret.
  assert.ok(service.includes("hasClientSecret"));
  assert.ok(service.includes("CoreIdentityProviderWrite"));
  assert.ok(service.includes("authorizeUrl"));
  assert.ok(service.includes('"/auth/logout"'));
  assert.ok(login.includes("企业 SSO 登录"));
  assert.ok(login.includes("邮箱"));
  assert.ok(userMenu.includes("退出登录"));
  assert.ok(!/provider\.value\.clientSecret/.test(page));
  assert.ok(page.includes('type="password"'));
  assert.ok(page.includes("已加密存储；留空表示保持不变"));

  // Conditional create/update/delete, no unguarded PUT.
  assert.ok(service.includes('"If-None-Match": "*"'));
  assert.ok(service.includes('"If-Match": etag'));

  // No JIT account creation, SCIM or project grants are reachable from the page.
  assert.ok(!/createUser|provisionUser|scim/i.test(service));
  assert.ok(!/createUser|provisionUser|scim/i.test(page));
});

test("P7-T003 org sidebar wiring exposes the identity page", () => {
  const app = read("AppRoot.tsx");
  assert.ok(
    app.includes('import("./components/identity/IdentityIntegration.tsx")'),
  );
  assert.ok(app.includes('activeOrgNav === "integrations"'));
  assert.ok(app.includes('activeOrgNav === "tokens"'));
  assert.ok(
    app.includes("<IdentityIntegration currentOrg={shellOrg} demo={demo} />"),
  );
});

test("P7-T003 fixture guards account removal, duplicates and ETags", async () => {
  const service = new FixtureIdentityService();
  const created = await service.getProvider("org-1");
  assert.ok(created);

  const rejectedDelete = await service
    .deleteProvider("org-1", created!.etag)
    .catch((err: IdentityServiceError) => err);
  assert.equal((rejectedDelete as IdentityServiceError).status, 409);
  assert.equal(
    (rejectedDelete as IdentityServiceError).code,
    "IDENTITY_PROVIDER_HAS_ACCOUNTS",
  );

  const conflict = await service
    .saveProvider(
      "org-1",
      {
        issuer: "https://idp.example.com",
        clientId: "docfabric-admin",
        callbackUrl: "https://docs.example.com/auth/oidc/callback",
        allowedReturnUrls: ["https://docs.example.com/admin"],
        enabled: true,
      },
      null,
    )
    .catch((err: IdentityServiceError) => err);
  assert.equal((conflict as IdentityServiceError).status, 409);

  const stale = await service
    .saveProvider(
      "org-1",
      {
        issuer: "https://idp.example.com",
        clientId: "docfabric-admin",
        callbackUrl: "https://docs.example.com/auth/oidc/callback",
        allowedReturnUrls: ["https://docs.example.com/admin"],
        enabled: true,
      },
      '"stale"',
    )
    .catch((err: IdentityServiceError) => err);
  assert.equal((stale as IdentityServiceError).status, 412);

  const duplicateSubject = await service
    .bindAccount("org-1", "user-editor-1", "00u-fixture-admin")
    .catch((err: IdentityServiceError) => err);
  assert.equal((duplicateSubject as IdentityServiceError).status, 409);
  assert.equal(
    (duplicateSubject as IdentityServiceError).code,
    "SUBJECT_ALREADY_LINKED",
  );

  const foreignMember = await service
    .bindAccount("org-1", "user-foreign", "00u-foreign")
    .catch((err: IdentityServiceError) => err);
  assert.equal((foreignMember as IdentityServiceError).status, 422);

  await service.unbindAccount("org-1", "user-admin");
  const afterUnbind = await service.listAccounts("org-1");
  assert.equal(afterUnbind.items.length, 0);

  const fresh = await service.getProvider("org-1");
  await service.deleteProvider("org-1", fresh!.etag);
  assert.equal(await service.getProvider("org-1"), null);
});
