import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  inspectCrossSiteDocumentLinks,
  projectCrossSiteBody,
} from "./cross-site-kdoc.mjs";
import { createKDocValidator } from "./kdoc-validator.mjs";

/** @param {string} path */
const load = (path) =>
  JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
const kdoc1 = load("packages/kdoc-schema/schema.json");
const kdoc2 = load("packages/kdoc-schema/schema-v2.json");
const publication1 = load("packages/publication-schema/schema.json");
const faq1 = load("packages/publication-schema/faq-payload.schema.json");
const reader2 = load("packages/publication-schema/reader-v2.schema.json");
const faq2 = load("packages/publication-schema/faq-payload-v2.schema.json");
const handoff1 = load("packages/publication-schema/handoff-v1.schema.json");
const candidate2 = load("packages/publication-schema/candidate-v2.schema.json");

const ajv = new Ajv2020({ strict: true, ownProperties: true });
for (const schema of [
  kdoc1,
  kdoc2,
  publication1,
  faq1,
  reader2,
  faq2,
  candidate2,
  handoff1,
]) {
  ajv.addSchema(schema);
}
const knownKDoc = new Map([
  [1, createKDocValidator(kdoc1)],
  [2, createKDocValidator(kdoc2)],
]);
/** @param {unknown} body */
export function validateReadKDoc(body) {
  const validator = knownKDoc.get(/** @type {any} */ (body)?.version);
  return validator?.validate(body) ?? { verdict: "invalid", issues: [] };
}

/** @param {Uint8Array} bytes */
export const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");

// Native JSON parsers generally keep the last duplicate key. The raw bytes
// are distributed to readers, so a shadowed property is still a leak.
/** @param {Uint8Array} bytes @returns {any} */
function parseClosedJSON(bytes) {
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  const value = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid JSON object");
  /** @type {Set<string>[]} */
  const objects = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*(:)?|[{}]/g)) {
    if (token[0] === "{") objects.push(new Set());
    else if (token[0] === "}") objects.pop();
    else if (token[1]) {
      const key = JSON.parse(token[0].slice(0, -1));
      const current = objects.at(-1);
      if (!current || current.has(key))
        throw new Error("duplicate JSON property");
      current.add(key);
    }
  }
  return value;
}

/** @param {any} value @param {any} schema */
const valid = (value, schema) => ajv.getSchema(schema.$id)?.(value) === true;

/** @param {Uint8Array} bytes */
export function readProjectedPublication(bytes) {
  const reader = parseClosedJSON(bytes);
  if (valid(reader, publication1)) return { manifest: reader, links: [] };
  if (valid(reader, reader2))
    return { manifest: reader.manifest, links: reader.links };
  throw new Error("reader_schema");
}

/** @param {Uint8Array} bytes */
export function readProjectedFaq(bytes) {
  const reader = parseClosedJSON(bytes);
  if (valid(reader, faq1)) return { version: 1, payload: reader, links: [] };
  if (valid(reader, faq2))
    return { version: 2, payload: reader.payload, links: reader.links };
  throw new Error("faq_schema");
}

/** @param {any[]} actual @param {any[]} expected */
function sameLinks(actual, expected) {
  if (actual.length !== expected.length) return false;
  const byPointer = new Map(expected.map((link) => [link.pointer, link]));
  for (const link of actual) {
    if (!isDeepStrictEqual(link, byPointer.get(link.pointer))) return false;
    byPointer.delete(link.pointer);
  }
  return byPointer.size === 0;
}

/** Verify a frozen candidate against exact reader bytes and pinned resources.
 * No target service, Active lookup, author permission or authorization belongs here.
 * @param {Uint8Array} candidateBytes
 * @param {Uint8Array} readerBytes
 * @param {Map<string, Uint8Array>} resources
 * @returns {string | null}
 */
export function validateCrossSiteCandidate(
  candidateBytes,
  readerBytes,
  resources,
) {
  let candidate, reader;
  try {
    candidate = parseClosedJSON(candidateBytes);
    reader = parseClosedJSON(readerBytes);
  } catch {
    return "json";
  }
  if (!valid(candidate, candidate2) || !valid(reader, reader2)) return "schema";
  const { manifest } = reader;
  if (
    candidate.publicationId !== manifest.publicationId ||
    candidate.siteId !== manifest.site.siteId ||
    candidate.projectId !== manifest.site.projectId ||
    candidate.readerSha256 !== sha256(readerBytes)
  )
    return "reader_identity_or_digest";

  const paths = new Set();
  for (const resource of [
    ...manifest.assets.map(/** @param {any} asset */ (asset) => asset.resource),
    ...[...manifest.apis, ...manifest.faqs].map((entry) => entry.payload),
  ]) {
    const bytes = resources.get(resource.path);
    if (
      paths.has(resource.path) ||
      !bytes?.length ||
      sha256(bytes) !== resource.sha256
    )
      return "resource_digest";
    paths.add(resource.path);
  }
  if (paths.size !== resources.size) return "resource_digest";

  /** @type {Map<string, any>} */
  const entries = new Map();
  /** @param {string} kind @param {string} id @param {number} revision @param {string} locale */
  const key = (kind, id, revision, locale) =>
    JSON.stringify([kind, id, revision, locale]);
  for (const [i, doc] of manifest.documents.entries()) {
    const identity = key(
      "document",
      doc.documentId,
      doc.revision,
      doc.locale.target,
    );
    if (entries.has(identity)) return "source_closure";
    entries.set(identity, {
      body: doc.body,
      pointer: "/documents/" + i + "/body",
    });
  }
  for (const [i, snippet] of manifest.snippets.entries()) {
    const identity = key(
      "snippet",
      snippet.snippetId,
      snippet.revision,
      snippet.locale,
    );
    if (entries.has(identity)) return "source_closure";
    entries.set(identity, {
      body: snippet.body,
      pointer: "/snippets/" + i + "/body",
    });
  }
  for (const faq of manifest.faqs) {
    const identity = key("faq", faq.faqId, faq.revision, faq.locale.target);
    if (entries.has(identity)) return "source_closure";
    let projected;
    try {
      projected = readProjectedFaq(
        /** @type {Uint8Array} */ (resources.get(faq.payload.path)),
      );
    } catch {
      return "faq_schema";
    }
    const { payload } = projected;
    if (
      faq.projectId !== candidate.projectId ||
      payload.projectId !== candidate.projectId ||
      payload.faqId !== faq.faqId ||
      payload.revision !== faq.revision ||
      !isDeepStrictEqual(payload.locale, faq.locale) ||
      payload.question !== faq.title ||
      payload.audience !== faq.audience ||
      faq.payload.mediaType !== "application/json"
    )
      return "source_closure";
    entries.set(identity, {
      body: payload.answer,
      pointer: "/answer",
      faq: projected,
    });
  }

  const handles = new Set();
  const readerLinks = [];
  for (const source of candidate.sources) {
    const identity = key(
      source.kind,
      source.id,
      source.revision,
      source.requestLocale,
    );
    const entry = entries.get(identity);
    if (!entry) return "source_closure";
    entries.delete(identity);
    if (validateReadKDoc(source.body).verdict !== "valid") return "body";
    if (
      !isDeepStrictEqual(entry.body, projectCrossSiteBody(source.body)) ||
      (entry.faq && entry.faq.version !== source.body.version)
    )
      return "body_projection";

    const links = inspectCrossSiteDocumentLinks(source.body).links;
    const positions = new Map(links.map((link) => [link.pointer, link]));
    /** @type {any[]} */
    const expected = [];
    for (const binding of source.links) {
      const link = positions.get(binding.pointer);
      if (
        !link ||
        binding.sourceBlockId !== link.sourceBlockId ||
        binding.occurrenceId !== link.occurrenceId ||
        !isDeepStrictEqual(binding.target, link.target)
      )
        return "binding_closure";
      positions.delete(binding.pointer);
      const sameSite = link.target.siteId === candidate.siteId;
      if (binding.outcome === "text") {
        if ((binding.diagnostic === "same_site") !== sameSite)
          return "binding_policy";
      } else {
        if (
          sameSite ||
          (manifest.site.access.mode === "public" &&
            binding.targetAccess === "restricted")
        )
          return "binding_policy";
        if (handles.has(binding.handle)) return "handle_reuse";
        handles.add(binding.handle);
        expected.push({
          pointer: entry.pointer + link.readerPointer,
          ...(link.runCount ? { runCount: link.runCount } : {}),
          handle: binding.handle,
        });
      }
    }
    if (positions.size) return "binding_closure";
    if (entry.faq) {
      if (!sameLinks(entry.faq.links, expected)) return "link_projection";
    } else {
      readerLinks.push(...expected);
    }
  }
  if (entries.size) return "source_closure";
  if (!sameLinks(reader.links, readerLinks)) return "link_projection";
  return null;
}

// This only validates the internal record. The runtime still verifies the
// HMAC, live scope and single-use redemption against its own storage.
/** @param {unknown} record @param {number} now */
export function validHandoffRecord(record, now) {
  if (!valid(record, handoff1) || !Number.isSafeInteger(now)) return false;
  const value = /** @type {any} */ (record);
  return (
    value.source.siteId !== value.target.siteId &&
    value.issuedAt <= now &&
    now < value.expiresAt &&
    value.expiresAt - value.issuedAt <= 60
  );
}
