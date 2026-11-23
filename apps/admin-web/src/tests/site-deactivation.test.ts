import test from "node:test";
import assert from "node:assert/strict";
import { HttpSiteService } from "../services/siteService.ts";
import {
  deactivationRequestEnabled,
  servingBadge,
} from "../components/sites/siteDeactivation.ts";
import type { Site } from "../services/siteService.ts";

function site(overrides: Partial<Site>): Site {
  return {
    siteId: "site-a",
    projectId: "project-a",
    ownerUserId: "user-1",
    lifecycle: "active",
    servingState: "serving",
    currentPublicationId: null,
    draft: {
      name: "帮助中心",
      description: "",
      basePath: "/",
      canonicalUrl: "",
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN"],
      missingLocalePolicy: "hide",
      fallbackLocale: null,
      productVersionId: null,
      accessMode: "public",
      themePreset: "help-center",
    },
    authorization: {
      principalId: "user-1",
      organizationId: "org-1",
      projectId: "project-a",
      spaceId: "",
      role: "administrator",
    },
    ...overrides,
  };
}

test("serving badge reflects the only two contract states without inventing a restore", () => {
  // Labels carry no leading dot: all call sites render StatusBadge with `dot`,
  // so a literal "●" prefix produced a double dot in the UI.
  assert.deepEqual(servingBadge(site({})), {
    label: "已启用 (Serving)",
    tone: "serving",
  });
  assert.deepEqual(servingBadge(site({ servingState: "deactivated" })), {
    label: "已停用 (Deactivated)",
    tone: "paused",
  });
});

test("deactivation entry needs admission and a still-serving site", () => {
  assert.equal(deactivationRequestEnabled(site({}), true, false), true);
  // 无权（非管理员且非负责人）、忙中或已停用都不再给出停用入口。
  assert.equal(deactivationRequestEnabled(site({}), false, false), false);
  assert.equal(deactivationRequestEnabled(site({}), true, true), false);
  assert.equal(
    deactivationRequestEnabled(
      site({ servingState: "deactivated" }),
      true,
      false,
    ),
    false,
  );
  // 归档不自动停站：站点仍 serving，显式入口保持可用（授权不变）。
  assert.equal(
    deactivationRequestEnabled(site({ lifecycle: "archived" }), true, false),
    true,
  );
});

test("deactivation command uses the contract path, explicit confirmation and a key", async () => {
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
    await client.deactivate("site-a", "维护下线", "deactivate-key-123456");
    assert.equal(calls[0].url, "/api/v1/sites/site-a/deactivate");
    assert.equal(calls[0].init.method, "POST");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers["Idempotency-Key"], "deactivate-key-123456");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      confirmed: true,
      reason: "维护下线",
    });
  } finally {
    globalThis.fetch = before;
  }
});
