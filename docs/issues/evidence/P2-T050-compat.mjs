import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import { compileAPI, loadOpenAPI } from "../../../scripts/openapi-contract.mjs";

const baseline = "07ee3c57a02735745bb4fa71771e7484aadc8f72";
const root = new URL("../../../", import.meta.url);
const scratch = await mkdtemp(join(tmpdir(), "docfabric-space-compat-"));
try {
  const baselineFile = join(scratch, "openapi.yaml");
  await writeFile(
    baselineFile,
    execFileSync("git", ["show", baseline + ":api/openapi.yaml"], {
      cwd: root,
    }),
  );
  // Resolve schema references with the repo's normal operation validator.
  // The old inventory predates listSpaceOwnerCandidates.
  const previous = await SwaggerParser.parse(baselineFile);
  const current = await loadOpenAPI();
  const oldValidator = compileAPI(previous);
  const newValidator = compileAPI(current);
  const { entries } = JSON.parse(
    await readFile(new URL("api/fixtures/cases.json", root), "utf8"),
  );
  const fixture = (id) => entries.find((entry) => entry.id === id);
  for (const operation of ["createSpace", "updateSpace"]) {
    const request = fixture(operation + "-request").input;
    for (const validator of [oldValidator, newValidator]) {
      const result = validator.validateOperation(operation, "request", request);
      assert(result.valid, JSON.stringify(result));
    }
  }
  console.log("Name-only create and PATCH validate under both contracts.");

  const previousResponses = JSON.parse(
    execFileSync("git", ["show", baseline + ":api/fixtures/cases.json"], {
      cwd: root,
      encoding: "utf8",
    }),
  ).entries;
  for (const operation of [
    "getSpace",
    "createSpace",
    "listSpaces",
    "updateSpace",
    "archiveSpace",
  ]) {
    const id = operation + "-response";
    const before = previousResponses.find((entry) => entry.id === id);
    const after = fixture(id);
    assert(
      oldValidator.validateOperation(
        operation,
        "response",
        before.input,
        before.status,
      ).valid,
    );
    assert(
      !oldValidator.validateOperation(
        operation,
        "response",
        after.input,
        after.status,
      ).valid,
    );
    assert(
      newValidator.validateOperation(
        operation,
        "response",
        after.input,
        after.status,
      ).valid,
    );
    console.log(
      operation +
        " · the closed 0.64.0 schema rejects the extended response and 0.65.0 accepts it.",
    );
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
