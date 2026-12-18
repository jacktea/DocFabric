// P2-T152: @docfabric/package-schema (.dfpkg V1) contract validator (TS side).
// Uses strict Draft 2020-12 JSON Schemas shared verbatim with Go
// (backend/internal/transfer/pkgschema) plus identical domain semantic rules.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { schemaPath as kdocSchemaPath } from "./kdoc-contract.mjs";
import { createKDocValidator, sortIssues } from "./kdoc-validator.mjs";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const packageSchemaRoot = join(repoRoot, "packages/package-schema");
export const packageFixtureRoot = join(packageSchemaRoot, "fixtures");

export const packageSchemaIds = {
  manifest: "https://docfabric.dev/schemas/package/v1/manifest.schema.json",
  space: "https://docfabric.dev/schemas/package/v1/space.schema.json",
  document: "https://docfabric.dev/schemas/package/v1/document.schema.json",
  variant: "https://docfabric.dev/schemas/package/v1/variant.schema.json",
  resources: "https://docfabric.dev/schemas/package/v1/resources.schema.json",
};

export const packageSchemaFiles = [
  "packages/package-schema/manifest.schema.json",
  "packages/package-schema/space.schema.json",
  "packages/package-schema/document.schema.json",
  "packages/package-schema/variant.schema.json",
  "packages/package-schema/resources.schema.json",
  "scripts/package-contract.mjs",
  "backend/internal/transfer/pkgschema/validator.go",
  "backend/cmd/pkgvalidate/main.go",
];

export const packageFixtureFiles = [
  "packages/package-schema/fixtures/cases.json",
];

const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** @param {string} token */
const escapeToken = (token) => token.replace(/~/g, "~0").replace(/\//g, "~1");

/**
 * @param {any} error
 * @returns {{ path: string, code: string, message: string }}
 */
function toIssue(error) {
  const params = error.params ?? {};
  const issue = (
    /** @type {string} */ path,
    /** @type {string} */ message,
  ) => ({
    path,
    code: "schema",
    message,
  });
  switch (error.keyword) {
    case "required":
      return issue(
        error.instancePath,
        `must have required property '${params.missingProperty}'`,
      );
    case "additionalProperties":
      return issue(
        `${error.instancePath}/${escapeToken(params.additionalProperty)}`,
        "unexpected property",
      );
    case "type":
      return issue(error.instancePath, `must be ${params.type}`);
    case "const":
      return issue(error.instancePath, "must be equal to constant");
    case "enum":
      return issue(error.instancePath, "must be one of the allowed values");
    case "pattern":
      return issue(
        error.instancePath,
        `must match pattern '${params.pattern}'`,
      );
    case "minimum":
      return issue(error.instancePath, `must be >= ${params.limit}`);
    case "maximum":
      return issue(error.instancePath, `must be <= ${params.limit}`);
    case "minItems":
      return issue(
        error.instancePath,
        `must have at least ${params.limit} items`,
      );
    case "maxItems":
      return issue(
        error.instancePath,
        `must have at most ${params.limit} items`,
      );
    case "minLength":
      return issue(
        error.instancePath,
        `must have at least ${params.limit} characters`,
      );
    case "maxLength":
      return issue(
        error.instancePath,
        `must have at most ${params.limit} characters`,
      );
    case "uniqueItems":
      return issue(error.instancePath, "must have unique items");
    case "oneOf":
      return issue(
        error.instancePath,
        (params.passingSchemas?.length ?? 0) > 1
          ? "must match exactly one allowed schema"
          : "must match one allowed node schema",
      );
    default:
      throw new Error(
        `Unhandled Ajv keyword '${error.keyword}' at '${error.instancePath}'`,
      );
  }
}

/**
 * Normalize Ajv errors to match Go `kdoc.Validator`: collapse branch-internal
 * noise underneath any `oneOf` error at the same instance path.
 * @param {any[]} rawErrors
 * @returns {{ path: string, code: string, message: string }[]}
 */
function normalizeStructureErrors(rawErrors) {
  const oneOfPaths = new Set(
    rawErrors.filter((e) => e.keyword === "oneOf").map((e) => e.instancePath),
  );
  /** @type {{ path: string, code: string, message: string }[]} */
  const issues = [];
  const seen = new Set();
  for (const error of rawErrors) {
    if (error.keyword !== "oneOf") {
      let maskedByOneOf = false;
      for (const p of oneOfPaths) {
        if (
          error.instancePath === p ||
          error.instancePath.startsWith(p === "" ? "/" : `${p}/`)
        ) {
          maskedByOneOf = true;
          break;
        }
      }
      if (maskedByOneOf) continue;
    }
    const converted = toIssue(error);
    const sig = `${converted.path}\0${converted.code}\0${converted.message}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      issues.push(converted);
    }
  }
  return sortIssues(issues);
}

/** @param {string} p */
function validatePackageRelPath(p) {
  if (typeof p !== "string" || p.length === 0) return "unsafe_path";
  if (p.startsWith("/") || p.includes("\\") || p.endsWith("/")) {
    return "unsafe_path";
  }
  const segments = p.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !SAFE_PATH_SEGMENT.test(seg)) {
      return "unsafe_path";
    }
  }
  if (p === "manifest.json") return "reserved_path";
  return null;
}

export function createPackageValidator(rootDir = packageSchemaRoot) {
  const kdocSchema = JSON.parse(readFileSync(kdocSchemaPath, "utf8"));
  const manifestSchema = JSON.parse(
    readFileSync(join(rootDir, "manifest.schema.json"), "utf8"),
  );
  const spaceSchema = JSON.parse(
    readFileSync(join(rootDir, "space.schema.json"), "utf8"),
  );
  const documentSchema = JSON.parse(
    readFileSync(join(rootDir, "document.schema.json"), "utf8"),
  );
  const variantSchema = JSON.parse(
    readFileSync(join(rootDir, "variant.schema.json"), "utf8"),
  );
  const resourcesSchema = JSON.parse(
    readFileSync(join(rootDir, "resources.schema.json"), "utf8"),
  );

  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  ajv.addSchema(kdocSchema);
  ajv.addSchema(manifestSchema);
  ajv.addSchema(spaceSchema);
  ajv.addSchema(documentSchema);
  ajv.addSchema(variantSchema);
  ajv.addSchema(resourcesSchema);

  const validators = {
    manifest: ajv.getSchema(packageSchemaIds.manifest),
    space: ajv.getSchema(packageSchemaIds.space),
    document: ajv.getSchema(packageSchemaIds.document),
    variant: ajv.getSchema(packageSchemaIds.variant),
    assets: ajv.getSchema(`${packageSchemaIds.resources}#/$defs/assets`),
    drawings: ajv.getSchema(`${packageSchemaIds.resources}#/$defs/drawings`),
    snippets: ajv.getSchema(`${packageSchemaIds.resources}#/$defs/snippets`),
  };

  const kdocValidator = createKDocValidator(kdocSchema);

  /**
   * @param {"manifest"|"space"|"document"|"variant"|"assets"|"drawings"|"snippets"} target
   * @param {unknown} input
   */
  function validate(target, input) {
    const structural = validators[target];
    if (!structural) {
      throw new Error(`Unknown package schema target: ${target}`);
    }
    const ok = structural(input);
    if (!ok) {
      const rawErrors = [...(structural.errors ?? [])];
      // For KDoc body errors inside variant/snippets, delegate to kdocValidator so
      // path/code/message match Go kdoc.Validator 1:1.
      if (
        target === "variant" &&
        input &&
        typeof input === "object" &&
        !Array.isArray(input) &&
        "body" in input
      ) {
        const bodyErrors = rawErrors.filter(
          (e) =>
            e.instancePath === "/body" || e.instancePath.startsWith("/body/"),
        );
        const nonBodyErrors = rawErrors.filter(
          (e) =>
            e.instancePath !== "/body" && !e.instancePath.startsWith("/body/"),
        );
        const normalized = normalizeStructureErrors(nonBodyErrors);
        if (bodyErrors.length > 0) {
          const kdocResult = kdocValidator.validate(
            /** @type {any} */ (input).body,
          );
          for (const iss of kdocResult.issues) {
            normalized.push({ ...iss, path: `/body${iss.path}` });
          }
        }
        return { verdict: "invalid", issues: sortIssues(normalized) };
      }
      if (target === "snippets" && Array.isArray(input)) {
        const nonBodyErrors = rawErrors.filter(
          (e) => !/^\/\d+\/variants\/\d+\/body(?:\/|$)/.test(e.instancePath),
        );
        const normalized = normalizeStructureErrors(nonBodyErrors);
        input.forEach((item, sIdx) => {
          if (
            !item ||
            typeof item !== "object" ||
            !Array.isArray(item.variants)
          ) {
            return;
          }
          item.variants.forEach(
            (/** @type {any} */ v, /** @type {number} */ vIdx) => {
              if (!v || typeof v !== "object" || !("body" in v)) return;
              const prefix = `/${sIdx}/variants/${vIdx}/body`;
              if (
                rawErrors.some(
                  (e) =>
                    e.instancePath === prefix ||
                    e.instancePath.startsWith(`${prefix}/`),
                )
              ) {
                const kdocResult = kdocValidator.validate(v.body);
                for (const iss of kdocResult.issues) {
                  normalized.push({ ...iss, path: `${prefix}${iss.path}` });
                }
              }
            },
          );
        });
        return { verdict: "invalid", issues: sortIssues(normalized) };
      }
      return {
        verdict: "invalid",
        issues: normalizeStructureErrors(rawErrors),
      };
    }

    /** @type {{ path: string, code: string, message: string }[]} */
    const semantic = [];
    const addSemantic = (
      /** @type {string} */ path,
      /** @type {string} */ code,
      /** @type {string} */ message,
    ) => semantic.push({ path, code, message });

    if (target === "manifest") {
      const m = /** @type {any} */ (input);
      if (m.kind === "document" && m.scope !== "document") {
        addSemantic(
          "/scope",
          "invalid_scope",
          "document package must declare scope 'document'",
        );
      }
      if (m.kind === "space" && m.scope === "document") {
        addSemantic(
          "/scope",
          "invalid_scope",
          "space package cannot declare scope 'document'",
        );
      }
      const seenPaths = new Set();
      m.files.forEach((/** @type {any} */ f, /** @type {number} */ idx) => {
        const pathErr = validatePackageRelPath(f.path);
        if (pathErr === "unsafe_path") {
          addSemantic(
            `/files/${idx}/path`,
            "unsafe_path",
            `unsafe package file path '${f.path}'`,
          );
        } else if (pathErr === "reserved_path") {
          addSemantic(
            `/files/${idx}/path`,
            "reserved_path",
            "manifest.json cannot list itself in files[]",
          );
        } else if (seenPaths.has(f.path)) {
          addSemantic(
            `/files/${idx}/path`,
            "duplicate_path",
            `duplicate package file path '${f.path}'`,
          );
        }
        seenPaths.add(f.path);
      });
    } else if (target === "space") {
      const sp = /** @type {any} */ (input);
      const seenNodes = new Set();
      sp.nodes.forEach((/** @type {any} */ n, /** @type {number} */ idx) => {
        if (seenNodes.has(n.originalId)) {
          addSemantic(
            `/nodes/${idx}/originalId`,
            "duplicate_node_id",
            `duplicate space node originalId '${n.originalId}'`,
          );
        }
        if (
          n.parentOriginalId !== null &&
          n.parentOriginalId !== undefined &&
          !seenNodes.has(n.parentOriginalId)
        ) {
          addSemantic(
            `/nodes/${idx}/parentOriginalId`,
            "non_preorder_node",
            `parent node '${n.parentOriginalId}' must appear before child '${n.originalId}'`,
          );
        }
        seenNodes.add(n.originalId);
        if (n.kind === "folder") {
          if (typeof n.name !== "string" || n.name.length === 0) {
            addSemantic(
              `/nodes/${idx}/name`,
              "missing_folder_name",
              "folder node requires non-empty name",
            );
          }
          if (n.labels && typeof n.labels === "object") {
            for (const [loc, label] of Object.entries(n.labels)) {
              if (
                !/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(loc) ||
                typeof label !== "string" ||
                label.trim().length === 0
              ) {
                addSemantic(
                  `/nodes/${idx}/labels/${escapeToken(loc)}`,
                  "invalid_folder_label",
                  `invalid folder label entry for locale '${loc}'`,
                );
              }
            }
          }
        } else if (n.kind === "document") {
          if (n.documentId !== n.originalId) {
            addSemantic(
              `/nodes/${idx}/documentId`,
              "document_node_id_mismatch",
              "document node requires documentId equal to originalId",
            );
          }
        }
      });
    } else if (target === "variant") {
      const v = /** @type {any} */ (input);
      if (
        v.sourceState === "approved" &&
        (v.sourceRevisionNo === null || v.sourceRevisionNo === undefined)
      ) {
        addSemantic(
          "/sourceRevisionNo",
          "missing_source_revision",
          "approved variant requires sourceRevisionNo",
        );
      }
      if (
        v.sourceState === "working_copy" &&
        v.sourceRevisionNo !== null &&
        v.sourceRevisionNo !== undefined
      ) {
        addSemantic(
          "/sourceRevisionNo",
          "unexpected_source_revision",
          "working_copy variant must omit or null sourceRevisionNo",
        );
      }
      const kdocResult = kdocValidator.validate(v.body);
      for (const iss of kdocResult.issues) {
        semantic.push({ ...iss, path: `/body${iss.path}` });
      }
    } else if (target === "assets") {
      const arr = /** @type {any[]} */ (input);
      const seen = new Set();
      arr.forEach((a, idx) => {
        if (seen.has(a.originalId)) {
          addSemantic(
            `/${idx}/originalId`,
            "duplicate_asset_id",
            `duplicate asset originalId '${a.originalId}'`,
          );
        }
        seen.add(a.originalId);
        if (a.blobPath !== `blobs/${a.sha256}`) {
          addSemantic(
            `/${idx}/blobPath`,
            "blob_path_mismatch",
            "blobPath must equal blobs/<sha256>",
          );
        }
      });
    } else if (target === "drawings") {
      const arr = /** @type {any[]} */ (input);
      const seen = new Set();
      arr.forEach((d, idx) => {
        const key = `${d.originalId}:${d.version}`;
        if (seen.has(key)) {
          addSemantic(
            `/${idx}/version`,
            "duplicate_drawing_version",
            `duplicate drawing '${key}'`,
          );
        }
        seen.add(key);
        if (d.schemaBlobPath !== `blobs/${d.schemaSha256}`) {
          addSemantic(
            `/${idx}/schemaBlobPath`,
            "blob_path_mismatch",
            "schemaBlobPath must equal blobs/<schemaSha256>",
          );
        }
        if (d.svgBlobPath !== `blobs/${d.svgSha256}`) {
          addSemantic(
            `/${idx}/svgBlobPath`,
            "blob_path_mismatch",
            "svgBlobPath must equal blobs/<svgSha256>",
          );
        }
        const hasPngSha = d.pngSha256 !== null && d.pngSha256 !== undefined;
        const hasPngBytes = d.pngBytes !== null && d.pngBytes !== undefined;
        const hasPngPath =
          d.pngBlobPath !== null && d.pngBlobPath !== undefined;
        if (hasPngSha || hasPngBytes || hasPngPath) {
          if (!(hasPngSha && hasPngBytes && hasPngPath)) {
            addSemantic(
              `/${idx}`,
              "incomplete_png_triple",
              "pngSha256, pngBytes and pngBlobPath must all be present or all omitted/null",
            );
          } else if (d.pngBlobPath !== `blobs/${d.pngSha256}`) {
            addSemantic(
              `/${idx}/pngBlobPath`,
              "blob_path_mismatch",
              "pngBlobPath must equal blobs/<pngSha256>",
            );
          }
        }
      });
    } else if (target === "snippets") {
      const arr = /** @type {any[]} */ (input);
      const seen = new Set();
      arr.forEach((s, sIdx) => {
        const key = `${s.originalId}:${s.revision}`;
        if (seen.has(key)) {
          addSemantic(
            `/${sIdx}/revision`,
            "duplicate_snippet_revision",
            `duplicate snippet '${key}'`,
          );
        }
        seen.add(key);
        const seenLocales = new Set();
        s.variants.forEach(
          (/** @type {any} */ v, /** @type {number} */ vIdx) => {
            if (seenLocales.has(v.locale)) {
              addSemantic(
                `/${sIdx}/variants/${vIdx}/locale`,
                "duplicate_snippet_locale",
                `duplicate snippet locale '${v.locale}'`,
              );
            }
            seenLocales.add(v.locale);
            const kdocResult = kdocValidator.validate(v.body);
            for (const iss of kdocResult.issues) {
              semantic.push({
                ...iss,
                path: `/${sIdx}/variants/${vIdx}/body${iss.path}`,
              });
            }
          },
        );
      });
    }

    if (semantic.length > 0) {
      return { verdict: "invalid", issues: sortIssues(semantic) };
    }
    return { verdict: "valid", issues: [] };
  }

  return { validate };
}

export function runPackageMatrix(
  casesPath = join(packageFixtureRoot, "cases.json"),
) {
  const dir = dirname(casesPath);
  const filesInFixtures = readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort();
  assert.deepEqual(
    filesInFixtures,
    ["cases.json"],
    "fixtures/ must only contain cases.json; no orphan fixture files allowed",
  );
  const matrix = JSON.parse(readFileSync(casesPath, "utf8"));
  const validator = createPackageValidator();
  const seenIds = new Set();
  const results = matrix.entries.map((/** @type {any} */ entry) => {
    assert.equal(typeof entry.id, "string");
    assert(!seenIds.has(entry.id), `duplicate case id: ${entry.id}`);
    seenIds.add(entry.id);
    const actual = validator.validate(entry.target, entry.input);
    const matchesVerdict = actual.verdict === entry.expect;
    let matchesCodes = true;
    if (entry.expect === "invalid" && Array.isArray(entry.expectedIssueCodes)) {
      const gotCodes = new Set(actual.issues.map((i) => i.code));
      for (const expectedCode of entry.expectedIssueCodes) {
        if (!gotCodes.has(expectedCode)) matchesCodes = false;
      }
    }
    return {
      id: entry.id,
      target: entry.target,
      verdict: actual.verdict,
      issues: actual.issues,
      matches: matchesVerdict && matchesCodes,
    };
  });
  return {
    ok: results.every((/** @type {any} */ r) => r.matches),
    results,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const report = runPackageMatrix();
  if (!report.ok) {
    console.error(JSON.stringify(report, null, 2));
    process.exitCode = 1;
  } else {
    console.log(
      `Package schema contract valid (${report.results.length} TS matrix cases passed).`,
    );
  }
}
