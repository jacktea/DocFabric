import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const schemaPath = new URL(
  "../api/schemas/kdoc.schema.json",
  import.meta.url,
);

export const kdocMirrorFiles = [
  "api/schemas/kdoc.schema.json",
  "api/schemas/fixtures/kdoc-valid.json",
  "api/schemas/fixtures/kdoc-valid-document-links.json",
  "api/schemas/fixtures/kdoc-rich-document.json",
  "scripts/kdoc-contract.mjs",
];

/**
 * Compile the mirrored KDoc V1 JSON Schema with Ajv (draft 2020-12, strict).
 * @param {object} [schema]
 */
export function compileKDoc(
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  // compile also validates the schema against the official 2020-12 meta-schema.
  return ajv.compile(schema);
}

/**
 * Document-local ID uniqueness supplements (and does not change) JSON Schema.
 * Call only after successful structural validation.
 * @param {any} document
 */
export function duplicateBlockIds(document) {
  const ids = new Set();
  /** @type {string[]} */
  const duplicates = [];
  /** @param {any} node */
  const visit = (node) => {
    if (node.id !== undefined) {
      if (ids.has(node.id)) duplicates.push(node.id);
      ids.add(node.id);
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(document);
  return duplicates;
}

/** @param {Buffer} bytes */
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Verify the read-only local KDoc schema mirror matches the installed
 * `@jacktea/kdoc-tiptap/schema.json` byte-for-byte, compiles strictly, and
 * validates the mirrored fixtures.
 * @param {string} [repository]
 */
export function checkKdocSchemaMirror(repository = repoRoot) {
  const mirrorSchemaFile = join(repository, "api/schemas/kdoc.schema.json");
  const mirrorBytes = readFileSync(mirrorSchemaFile);
  const mirrorHash = sha256(mirrorBytes);
  const validate = compileKDoc(JSON.parse(mirrorBytes.toString("utf8")));

  const adminPkgPath = join(repository, "apps/admin-web/package.json");
  /** @type {string | null} */
  let externalHash = null;
  if (existsSync(adminPkgPath)) {
    const req = createRequire(adminPkgPath);
    const externalSchemaFile = req.resolve("@jacktea/kdoc-tiptap/schema.json");
    const externalBytes = readFileSync(externalSchemaFile);
    externalHash = sha256(externalBytes);
    if (externalHash !== mirrorHash) {
      throw new Error(
        `KDoc schema mirror drift: api/schemas/kdoc.schema.json (${mirrorHash}) != @jacktea/kdoc-tiptap/schema.json (${externalHash})`,
      );
    }
  }

  const fixtures = [
    "api/schemas/fixtures/kdoc-valid.json",
    "api/schemas/fixtures/kdoc-valid-document-links.json",
    "api/schemas/fixtures/kdoc-rich-document.json",
  ];
  for (const rel of fixtures) {
    const value = JSON.parse(readFileSync(join(repository, rel), "utf8"));
    if (!validate(value)) {
      throw new Error(
        `Mirrored KDoc fixture ${rel} failed schema validation: ${JSON.stringify(validate.errors)}`,
      );
    }
    const dups = duplicateBlockIds(value);
    if (dups.length) {
      throw new Error(
        `Mirrored KDoc fixture ${rel} contains duplicate block IDs: ${dups.join(", ")}`,
      );
    }
  }

  return {
    mirrorHash,
    externalHash,
    fixturesChecked: fixtures.length,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const report = checkKdocSchemaMirror();
    console.log(
      `KDoc schema mirror verified (sha256=${report.mirrorHash}, external=${report.externalHash ? "matched" : "skipped"}, fixtures=${report.fixturesChecked}).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
