import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileCoreEvents } from "./core-events-contract.mjs";

test("private event/audit contract rejects secrets, incomplete identities and unsupported versions", () => {
  const validators = compileCoreEvents();
  const fixtures = JSON.parse(
    readFileSync(
      new URL("../api/events/fixtures.json", import.meta.url),
      "utf8",
    ),
  );
  assert(validators.event?.(fixtures.event));
  assert(validators.audit(fixtures.audit));
  /** @type {((event: any) => void)[]} */
  const mutations = [
    (e) => {
      e.body = { secret: "content" };
    },
    (e) => {
      e.target.role = "administrator";
    },
    (e) => {
      e.versions.title = "private";
    },
    (e) => {
      e.versions.revision = null;
    },
    (e) => {
      e.versions.revision = 0;
    },
    (e) => {
      e.versions.revision = 9007199254740992;
    },
    (e) => {
      delete e.target.locale;
    },
    (e) => {
      delete e.versions.sourceWorkingCopyVersion;
    },
    (e) => {
      e.target.kind = "asset_version";
    },
    (e) => {
      e.schemaVersion = 2;
    },
    (e) => {
      e.operation = "publish";
    },
    (e) => {
      e.operation = "version-create";
    },
    (e) => {
      e.operation = "version-update";
    },
    (e) => {
      e.target.kind = "project_version";
    },
    (e) => {
      e.actorId = "";
    },
    (e) => {
      e.eventType = "unknown";
    },
  ];
  for (const mutate of mutations) {
    const event = structuredClone(fixtures.event);
    mutate(event);
    assert.equal(validators.event?.(event), false, JSON.stringify(event));
  }
  const audit = structuredClone(fixtures.audit);
  audit.reason = "private review text";
  assert.equal(validators.audit(audit), false);
});

test("notification event envelope carries metadata only and stays inside the closed shape", () => {
  const { notificationEvent } = compileCoreEvents();
  const fixtures = JSON.parse(
    readFileSync(
      new URL("../api/events/fixtures.json", import.meta.url),
      "utf8",
    ),
  );
  // One envelope per emitter family: trigger, Worker build failure, Worker
  // expiry scan.
  for (const name of [
    "notificationEvent",
    "notificationBuildFailedEvent",
    "notificationExpiryEvent",
  ])
    assert(notificationEvent?.(fixtures[name]), name);
  /** @type {((e: any) => void)[]} */
  const mutations = [
    (e) => {
      e.body = "document text";
    },
    (e) => {
      e.target.body = "annotation text";
    },
    (e) => {
      e.targetUrl = "https://hooks.example.test/x";
    },
    (e) => {
      e.recipients = ["ops@example.test"];
    },
    (e) => {
      e.secret = "signing-secret";
    },
    (e) => {
      e.actor.token = "session-cookie";
    },
    (e) => {
      delete e.projectId;
    },
    (e) => {
      delete e.actor;
    },
    (e) => {
      delete e.deepLink;
    },
    (e) => {
      e.kind = "subscription.test";
    },
    (e) => {
      e.kind = "core.change.v1";
    },
    (e) => {
      e.target.kind = "webhook_subscription";
    },
    (e) => {
      e.target.revision = 0;
    },
    (e) => {
      e.target.locale = "zh_CN";
    },
    (e) => {
      e.occurredAt = "2026-12-11T12:00:00Z";
    },
    (e) => {
      e.occurredAt = "2026-12-11T12:00:00.123456+00:00";
    },
    (e) => {
      e.deepLink = "https://console.example.test/projects/project";
    },
    (e) => {
      e.deepLink = "//evil.example.test/x";
    },
    (e) => {
      e.title = "x".repeat(301);
    },
    (e) => {
      e.summary = "x".repeat(501);
    },
    (e) => {
      e.organizationId = "";
    },
  ];
  for (const mutate of mutations) {
    const event = structuredClone(fixtures.notificationEvent);
    mutate(event);
    assert.equal(notificationEvent?.(event), false, JSON.stringify(event));
  }
});
