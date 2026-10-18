// TS-checked JavaScript, following the shared validator's runtime convention.
// Only decoded JSON values are accepted; this is not an editor Adapter.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import { schemaPath } from "./kdoc-contract.mjs";
import { createKDocValidator, VERDICT_VALID } from "./kdoc-validator.mjs";

export const CURRENT_VERSION = 1;
const matrixPath = new URL(
  "../packages/kdoc-schema/migration/cases.json",
  import.meta.url,
);
const repository = fileURLToPath(new URL("../", import.meta.url));

/** @typedef {import('./kdoc-validator.mjs').Issue} Issue */
/** @typedef {{status: 'current' | 'invalid' | 'unsupported_version', document: any, issues: Issue[]}} MigrationResult */

/** Bind the formal current schema once. Version drift is a configuration error.
 * Future versions require explicit source schemas and migration steps here;
 * raising CURRENT_VERSION alone must never enable a conversion.
 * @param {any} [schema]
 */
export function createKDocMigrator(
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
) {
  if (schema?.properties?.version?.const !== CURRENT_VERSION)
    throw new Error(
      "KDoc migration current version disagrees with schema.json",
    );
  const validator = createKDocValidator(schema);
  /** @param {any} input @returns {MigrationResult} */
  function migrate(input) {
    /** @param {MigrationResult['status']} status @param {string} path @param {string} code @param {string} message @returns {MigrationResult} */
    const fail = (status, path, code, message) => ({
      status,
      document: null,
      issues: [{ path, code, message }],
    });
    if (input === null || typeof input !== "object" || Array.isArray(input))
      return fail(
        "invalid",
        "",
        "invalid_kdoc",
        "expected KDoc document object",
      );
    if (input.schema !== "kdoc")
      return fail(
        "invalid",
        "/schema",
        "invalid_kdoc",
        "expected KDoc schema 'kdoc'",
      );
    if (!Number.isSafeInteger(input.version) || input.version < 1)
      return fail(
        "invalid",
        "/version",
        "invalid_version",
        "version must be a positive safe integer",
      );
    if (input.version !== CURRENT_VERSION)
      return fail(
        "unsupported_version",
        "/version",
        "unsupported_version",
        `unsupported KDoc version; current version is ${CURRENT_VERSION}`,
      );
    const { verdict, issues } = validator.validate(input);
    if (verdict !== VERDICT_VALID)
      return { status: "invalid", document: null, issues };
    // Preserve optional-field absence, IDs, marks, references and empty AltText.
    // No default filling, coercion, sanitization, node filtering or persistence.
    return { status: "current", document: structuredClone(input), issues: [] };
  }
  return { currentVersion: CURRENT_VERSION, migrate };
}

/** Execute the shared migration fixture, including exact diagnostics and
 * whole-value preservation. Fixture expectation never uses migration output.
 * @param {string | URL} [manifestPath] @param {any} [schema]
 */
export function runMigrationMatrix(
  manifestPath = matrixPath,
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0)
    throw new Error("Migration matrix must contain entries");
  const migrator = createKDocMigrator(schema);
  const names = new Set();
  const results = manifest.entries.map((/** @type {any} */ entry) => {
    if (
      typeof entry.name !== "string" ||
      !entry.name ||
      names.has(entry.name) ||
      !Object.hasOwn(entry, "input") ||
      !["current", "invalid", "unsupported_version"].includes(entry.status) ||
      !Array.isArray(entry.issues)
    )
      throw new Error("Invalid or duplicate migration matrix entry");
    names.add(entry.name);
    const before = structuredClone(entry.input);
    const result = migrator.migrate(entry.input);
    const expected = {
      status: entry.status,
      document: entry.status === "current" ? before : null,
      issues: entry.issues,
    };
    return {
      name: entry.name,
      ...result,
      matchesManifest:
        isDeepStrictEqual(result, expected) &&
        isDeepStrictEqual(entry.input, before),
    };
  });
  return {
    currentVersion: CURRENT_VERSION,
    results,
    ok: results.every(
      (/** @type {{matchesManifest: boolean}} */ r) => r.matchesManifest,
    ),
  };
}

// validate-contracts checks both implementations, not just matrix discovery.
export function checkMigrationContract() {
  const ts = runMigrationMatrix();
  if (!ts.ok)
    throw new Error(`KDoc migration fixture mismatch: ${JSON.stringify(ts)}`);
  const go = spawnSync(
    "go",
    [
      "run",
      "./backend/cmd/kdocmigrate",
      fileURLToPath(matrixPath),
      fileURLToPath(schemaPath),
    ],
    {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, GOTOOLCHAIN: "local" },
    },
  );
  if (go.error) throw go.error;
  if (go.status !== 0)
    throw new Error(
      `Go migration matrix failed (${go.status}): ${go.stderr || go.stdout}`,
    );
  if (!isDeepStrictEqual(JSON.parse(go.stdout), ts))
    throw new Error("TS/Go migration matrix results differ");
  console.log(
    `KDoc migration V${CURRENT_VERSION}: ${ts.results.length} shared cases, exact TS/Go agreement; inputs preserved.`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    checkMigrationContract();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
