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
  ajv.addSchema(eventSchema);
  ajv.addSchema(organizationProfile);
  return {
    event: ajv.getSchema(eventSchema.$id),
    audit: ajv.compile(load("audit.schema.json")),
    organizationProfileEvent: ajv.getSchema(organizationProfile.$id),
    organizationProfileAudit: ajv.compile(
      load("organization-profile-audit.schema.json"),
    ),
    kinds: eventSchema.properties.target.properties.kind.enum,
    operations: eventSchema.properties.operation.enum,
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
  console.log(
    "Core Events V1 and Organization profile / SiteRuntime / SpaceNode: event/audit schemas and fixtures valid.",
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  validateCoreEventFixtures();
