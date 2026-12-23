// P2-T152: TS/Go parity and forward-compatibility tests for @docfabric/package-schema.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPackageValidator,
  packageFixtureRoot,
  runPackageMatrix,
} from "./package-contract.mjs";

const root = resolve(fileURLToPath(import.meta.url), "..", "..");
const casesPath = join(packageFixtureRoot, "cases.json");

test("TS and Go package-schema validators produce identical verdicts and issues across the full matrix", () => {
  const tsReport = runPackageMatrix(casesPath);
  assert.equal(tsReport.ok, true, "TS package-schema matrix failed");
  assert(tsReport.results.length >= 20, "expected >= 20 fixture entries");

  const goStdout = execFileSync("go", ["run", "./cmd/pkgvalidate", casesPath], {
    cwd: join(root, "backend"),
    encoding: "utf8",
    env: { ...process.env, GOTOOLCHAIN: "local" },
    timeout: 180000,
  });
  const goReport = JSON.parse(goStdout);
  assert.equal(goReport.ok, true, "Go package-schema matrix failed");
  assert.deepEqual(
    goReport,
    tsReport,
    "Go pkgschema output must match TS package-contract 1:1",
  );
});

test("V1 package schemas tolerate forward-compatible unknown optional properties while rejecting higher major versions", () => {
  const validator = createPackageValidator();
  const matrix = JSON.parse(readFileSync(casesPath, "utf8"));

  const validSpace = structuredClone(
    matrix.entries.find(
      (/** @type {any} */ e) => e.id === "space-valid-nested-labels",
    ).input,
  );
  validSpace.xUnknownRootField = { future: true };
  validSpace.space.xFutureSpaceFlag = 42;
  validSpace.nodes[0].xFutureNodeAttr = "keep-forward-compatible";
  assert.deepEqual(validator.validate("space", validSpace), {
    verdict: "valid",
    issues: [],
  });

  const validDoc = structuredClone(
    matrix.entries.find(
      (/** @type {any} */ e) => e.id === "document-valid-full",
    ).input,
  );
  validDoc.xCustomMetadata = ["ignored-in-v1"];
  assert.deepEqual(validator.validate("document", validDoc), {
    verdict: "valid",
    issues: [],
  });

  const v2Manifest = structuredClone(
    matrix.entries.find(
      (/** @type {any} */ e) => e.id === "manifest-space-full-valid",
    ).input,
  );
  v2Manifest.formatVersion = 2;
  assert.deepEqual(validator.validate("manifest", v2Manifest), {
    verdict: "valid",
    issues: [],
  });

  const futureManifest = structuredClone(v2Manifest);
  futureManifest.formatVersion = 3;
  const rejected = validator.validate("manifest", futureManifest);
  assert.equal(rejected.verdict, "invalid");
  assert(rejected.issues.some((i) => i.code === "schema"));
});
