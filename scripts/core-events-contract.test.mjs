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
