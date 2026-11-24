// P0-T008: inspect already-resolved offline inputs; never select live revisions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicationValidator } from "./publication-contract.mjs";
import {
  compileFaqPayload,
  compileFaqPayloadV3,
} from "./faq-payload-contract.mjs";

export const fixtureRoot = fileURLToPath(
  new URL("../packages/publication-schema/fixtures/", import.meta.url),
);
// Explicit ownership: adding data requires real validation, not a directory exemption.
export const publicationFixtureFiles = [
  "cases.json",
  "airplm/normal.json",
  "airplm/hide.json",
  "airplm/fallback.json",
  "airplm/reader-v2.json",
  "airplm/reader-v2-expected.json",
  "airplm/reader-v3.json",
  "airplm/reader-v3-expected.json",
  "airplm/normal-expected.json",
  "airplm/hide-expected.json",
  "airplm/fallback-expected.json",
  "airplm/assets/airplm-users-v2.svg",
  "airplm/api/airplm-users-r9-en.json",
  "airplm/faq/airplm-faq-r1-en.json",
];

/** @param {any} node @returns {any[]} */
const nodes = (node) => [node, ...(node.content ?? []).flatMap(nodes)];
/** @param {any} body */
const text = (body) =>
  nodes(body)
    .filter((n) => n.type === "text")
    .map((n) => n.text);
/** @param {any} manifest */
export function inspectPublication(manifest) {
  return {
    publicationId: manifest.publicationId,
    site: manifest.site,
    theme: manifest.theme,
    ...(manifest.version < 3
      ? { productVersion: manifest.productVersion }
      : {}),
    locales: manifest.locales,
    navigation: manifest.navigation,
    documents: manifest.documents.map((/** @type {any} */ d) => ({
      documentId: d.documentId,
      spaceId: d.spaceId,
      revision: d.revision,
      locale: d.locale,
      audience: d.audience,
      title: d.title,
      route: d.route,
      blocks: nodes(d.body)
        .filter((n) => n.id)
        .map((n) => ({ id: n.id, type: n.type })),
      text: text(d.body),
      bindings: d.bindings,
      related: d.bindings.documents.map((/** @type {any} */ b) => {
        const target = manifest.documents.find(
          (/** @type {any} */ t) =>
            t.documentId === b.documentId && t.locale.target === b.targetLocale,
        );
        return {
          blockId: b.blockId,
          documentId: target.documentId,
          revision: target.revision,
          locale: target.locale,
          route: target.route,
        };
      }),
    })),
    snippets: manifest.snippets.map((/** @type {any} */ s) => ({
      snippetId: s.snippetId,
      revision: s.revision,
      locale: s.locale,
      text: text(s.body),
      bindings: s.bindings,
    })),
    faqs: manifest.faqs,
    apis: manifest.apis,
    assets: manifest.assets,
    warnings: [
      ...manifest.resolution.hidden.map((/** @type {any} */ h) => ({
        code: h.reason,
        ...h,
      })),
      ...["documents", "faqs", "apis"].flatMap((collection) =>
        manifest[collection]
          .filter((/** @type {any} */ d) => d.locale.fallback)
          .map((/** @type {any} */ d) => ({
            code: "locale_fallback",
            kind: collection,
            id: d.documentId ?? d.faqId ?? d.apiDefinitionId,
            ...d.locale,
          })),
      ),
      ...manifest.resolution.archivedSpaces.map(
        (/** @type {string} */ spaceId) => ({
          code: "archived_space_excluded",
          spaceId,
        }),
      ),
    ],
  };
}

/** @param {string} root @param {string} file */
function safeFile(root, file) {
  assert.match(
    file,
    /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.[A-Za-z0-9]+$/,
    "fixture input must be a package-relative file",
  );
  const path = join(root, file);
  assert.equal(
    lstatSync(path).isFile(),
    true,
    "fixture must be a regular file: " + file,
  );
  const rel = relative(realpathSync(root), realpathSync(path));
  assert(
    !rel.startsWith("..") && !rel.startsWith("/"),
    "fixture escapes package: " + file,
  );
  return path;
}

/** @param {string} directory @returns {string[]} */
function inventory(directory) {
  return readdirSync(directory)
    .sort()
    .flatMap((name) => {
      const path = join(directory, name),
        stat = lstatSync(path);
      assert(!stat.isSymbolicLink(), "fixture symlink is not owned: " + path);
      return stat.isDirectory() ? inventory(path) : [path];
    });
}

/** Verifies bytes as well as the unchanged T007 contract. @param {string} [root] */
export function checkPublicationFixtures(root = fixtureRoot) {
  const read = (/** @type {string} */ file) =>
    JSON.parse(readFileSync(safeFile(root, file), "utf8"));
  const cases = read("cases.json");
  assert.deepEqual(
    Object.keys(cases),
    ["entries"],
    "unexpected fixture index fields",
  );
  assert(
    Array.isArray(cases.entries) && cases.entries.length > 0,
    "fixture index must contain entries",
  );
  const validator = createPublicationValidator(),
    validateFaqV1 = compileFaqPayload(),
    validateFaqV3 = compileFaqPayloadV3(),
    names = new Set(),
    used = new Set(["cases.json"]);
  const reports = [];
  for (const entry of cases.entries) {
    assert.deepEqual(
      Object.keys(entry).sort(),
      ["expected", "input", "name"],
      "unexpected fixture entry fields",
    );
    assert(
      typeof entry.name === "string" &&
        entry.name.length > 0 &&
        !names.has(entry.name),
      "missing or duplicate fixture name",
    );
    names.add(entry.name);
    for (const file of [entry.input, entry.expected]) {
      assert(!used.has(file), "duplicate fixture input/expectation");
      used.add(file);
    }
    const manifest = read(entry.input),
      before = structuredClone(manifest);
    const result = validator.validate(manifest);
    assert.deepEqual(
      result,
      { verdict: "valid", issues: [] },
      entry.name + ": " + JSON.stringify(result),
    );
    for (const e of [...manifest.assets, ...manifest.faqs, ...manifest.apis]) {
      const resource = e.resource ?? e.payload;
      const file = relative(
        root,
        join(dirname(safeFile(root, entry.input)), resource.path),
      );
      /** @type {Buffer} */
      const bytes = readFileSync(safeFile(root, file));
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        resource.sha256,
        "resource digest mismatch: " + file,
      );
      used.add(file);
    }
    for (const faqEntry of manifest.faqs) {
      const file = relative(
        root,
        join(dirname(safeFile(root, entry.input)), faqEntry.payload.path),
      );
      const payload = JSON.parse(readFileSync(safeFile(root, file), "utf8"));
      const checkFaq = manifest.version >= 3 ? validateFaqV3 : validateFaqV1;
      assert.equal(
        checkFaq(payload),
        true,
        `${entry.name} FAQ payload invalid (${file}): ${JSON.stringify(checkFaq.errors)}`,
      );
    }
    const report = inspectPublication(manifest);
    assert.deepEqual(
      report,
      read(entry.expected),
      "wrong expected Publication output: " + entry.name,
    );
    assert.deepEqual(manifest, before, "fixture inspection changed its input");
    reports.push({
      name: entry.name,
      documents: report.documents.length,
      warnings: report.warnings.length,
    });
  }
  const actual = inventory(root)
    .filter((p) => !p.endsWith(".md"))
    // P3-T032 V2 excerpt & P2-T080 V3 fixtures are owned by publication-contract.mjs.
    .filter(
      (p) =>
        !relative(root, p).startsWith("excerpts-v2/") &&
        !relative(root, p).startsWith("v3/"),
    )
    .map((p) => relative(root, p))
    .sort();
  assert.deepEqual(
    actual,
    [...used].sort(),
    "unowned or missing Publication fixture content",
  );
  assert.deepEqual(
    actual,
    [...publicationFixtureFiles].sort(),
    "fixture ownership differs from root toolchain",
  );
  return reports;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.log(
      "AirPLM Publication fixtures: " +
        JSON.stringify(checkPublicationFixtures()),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
