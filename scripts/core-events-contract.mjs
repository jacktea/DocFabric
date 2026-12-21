import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";

export const coreEventFiles = [
  "api/events/change.schema.json",
  "api/events/audit.schema.json",
  "api/events/organization-profile-change.schema.json",
  "api/events/organization-profile-audit.schema.json",
  "api/events/notification-event.schema.json",
  "api/events/fixtures.json",
];
const load = (/** @type {string} */ name) =>
  JSON.parse(
    readFileSync(new URL(`../api/events/${name}`, import.meta.url), "utf8"),
  );

export function compileCoreEvents() {
  // Conditional schemas constrain fields defined in the root object.
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictRequired: false,
    strictTypes: false,
  });
  const eventSchema = load("change.schema.json");
  const organizationProfile = load("organization-profile-change.schema.json");
  const notification = load("notification-event.schema.json");
  ajv.addSchema(eventSchema);
  ajv.addSchema(organizationProfile);
  ajv.addSchema(notification);
  return {
    event: ajv.getSchema(eventSchema.$id),
    audit: ajv.compile(load("audit.schema.json")),
    organizationProfileEvent: ajv.getSchema(organizationProfile.$id),
    organizationProfileAudit: ajv.compile(
      load("organization-profile-audit.schema.json"),
    ),
    // P3-T065 (ADR-071): the business notification envelope of
    // event_type notification.event.v1.
    notificationEvent: ajv.getSchema(notification.$id),
    kinds: eventSchema.properties.target.properties.kind.enum,
    operations: eventSchema.properties.operation.enum,
    notificationKinds: notification.properties.kind.enum,
  };
}

export function validateCoreEventFixtures() {
  const validate = compileCoreEvents();
  const fixture = load("fixtures.json");
  assert(
    validate.event?.(fixture.event),
    JSON.stringify(validate.event?.errors),
  );
  assert(validate.audit(fixture.audit), JSON.stringify(validate.audit.errors));
  assert(
    validate.organizationProfileEvent?.(fixture.organizationProfileEvent),
    JSON.stringify(validate.organizationProfileEvent?.errors),
  );
  assert(
    validate.organizationProfileAudit(fixture.organizationProfileAudit),
    JSON.stringify(validate.organizationProfileAudit.errors),
  );
  assert(
    validate.event?.(fixture.siteEntrypointEvent),
    JSON.stringify(validate.event?.errors),
  );
  assert(
    validate.audit(fixture.siteEntrypointAudit),
    JSON.stringify(validate.audit.errors),
  );
  assert(
    validate.organizationProfileEvent?.(fixture.siteRuntimeEvent),
    JSON.stringify(validate.organizationProfileEvent?.errors),
  );
  assert(
    validate.organizationProfileAudit(fixture.siteRuntimeAudit),
    JSON.stringify(validate.organizationProfileAudit.errors),
  );
  assert(
    validate.event?.(fixture.spaceNodeEvent),
    JSON.stringify(validate.event?.errors),
  );
  assert(
    validate.audit(fixture.spaceNodeAudit),
    JSON.stringify(validate.audit.errors),
  );
  assert(
    validate.event?.(fixture.documentTemplateEvent),
    JSON.stringify(validate.event?.errors),
  );
  assert(
    validate.audit(fixture.documentTemplateAudit),
    JSON.stringify(validate.audit.errors),
  );
  assert(
    validate.event?.(fixture.documentTemplateCategoryEvent),
    JSON.stringify(validate.event?.errors),
  );
  assert(
    validate.audit(fixture.documentTemplateCategoryAudit),
    JSON.stringify(validate.audit.errors),
  );
  assert(
    validate.event?.(fixture.projectEditorialSettingsEvent),
    JSON.stringify(validate.event?.errors),
  );
  assert(
    validate.audit(fixture.projectEditorialSettingsAudit),
    JSON.stringify(validate.audit.errors),
  );
  // P3-T064 (ADR-071): notification subscription and SMTP settings changes.
  assert(
    validate.event?.(fixture.webhookSubscriptionEvent),
    JSON.stringify(validate.event?.errors),
  );
  assert(
    validate.audit(fixture.webhookSubscriptionAudit),
    JSON.stringify(validate.audit.errors),
  );
  assert(
    validate.organizationProfileEvent?.(fixture.notificationSettingsEvent),
    JSON.stringify(validate.organizationProfileEvent?.errors),
  );
  assert(
    validate.organizationProfileAudit(fixture.notificationSettingsAudit),
    JSON.stringify(validate.organizationProfileAudit.errors),
  );
  // P8-T035 (ADR-080): five organization-level operations audit operations.
  assert(
    validate.organizationProfileEvent?.(fixture.operationsAuditExportEvent),
    JSON.stringify(validate.organizationProfileEvent?.errors),
  );
  assert(
    validate.organizationProfileAudit(fixture.operationsAuditExportAudit),
    JSON.stringify(validate.organizationProfileAudit.errors),
  );
  for (const operation of [
    "audit-log-export",
    "outbox-dlq-replay",
    "outbox-dlq-discard",
    "webhook-delivery-replay",
    "webhook-delivery-bulk-replay",
  ]) {
    const event = structuredClone(fixture.operationsAuditExportEvent);
    event.operation = operation;
    assert(
      validate.organizationProfileEvent?.(event),
      `${operation}: ${JSON.stringify(validate.organizationProfileEvent?.errors)}`,
    );
  }
  // Project-level operations audit envelopes (core.change.v1, pre-processed).
  for (const [eventKey, auditKey] of [
    ["projectAuditLogExportEvent", "projectAuditLogExportAudit"],
    ["projectWebhookReplayEvent", "projectWebhookReplayAudit"],
    ["projectWebhookBulkReplayEvent", "projectWebhookBulkReplayAudit"],
  ]) {
    assert(
      validate.event?.(fixture[eventKey]),
      `${eventKey}: ${JSON.stringify(validate.event?.errors)}`,
    );
    assert(
      validate.audit(fixture[auditKey]),
      `${auditKey}: ${JSON.stringify(validate.audit.errors)}`,
    );
  }
  // P3-T065 (ADR-071): business notification envelopes. One written by the
  // emission triggers, one by the Worker build-failure emitter, one by the
  // Worker expiry scan (no display name, no locale or revision).
  for (const name of [
    "notificationEvent",
    "notificationBuildFailedEvent",
    "notificationExpiryEvent",
  ])
    assert(
      validate.notificationEvent?.(fixture[name]),
      `${name}: ${JSON.stringify(validate.notificationEvent?.errors)}`,
    );
  console.log(
    "Core Events V1 and Organization profile / SiteRuntime / SpaceNode / notification settings / notification event: event/audit schemas and fixtures valid.",
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  validateCoreEventFixtures();
