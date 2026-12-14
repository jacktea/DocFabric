import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import {
  MAX_OPENAPI_IMPORT_BYTES,
  assertSelfContainedRefs,
  bundleOpenApi,
  parseArgs,
  toYaml,
} from "./openapi-bundle.mjs";
import { generatorView, root } from "./api-codegen.mjs";

test("parseArgs resolves defaults, extensions and validates flags", () => {
  assert.deepEqual(parseArgs([]), {
    out: "tmp/openapi.bundled.yaml",
    format: "yaml",
    input: "api/openapi.yaml",
    kdoc: "packages/kdoc-schema/schema.json",
    help: false,
  });
  assert.deepEqual(parseArgs(["--out", "tmp/spec.json"]), {
    out: "tmp/spec.json",
    format: "json",
    input: "api/openapi.yaml",
    kdoc: "packages/kdoc-schema/schema.json",
    help: false,
  });
  assert.deepEqual(parseArgs(["-o", "-", "-f", "json"]), {
    out: "-",
    format: "json",
    input: "api/openapi.yaml",
    kdoc: "packages/kdoc-schema/schema.json",
    help: false,
  });
  assert.throws(() => parseArgs(["--format", "toml"]), /yaml or json/);
  assert.throws(() => parseArgs(["--bogus"]), /Unknown argument/);
});

test("toYaml round-trips tricky OpenAPI keys and scalars losslessly", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "docfabric-yaml-rt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sample = {
    openapi: "3.1.0",
    info: {
      title: "Sample: API #1",
      version: "1.0",
      description: "Line 1\nLine 2: \"quoted\" & 'single'",
    },
    paths: {
      "/items/{id}": {
        get: {
          responses: {
            200: { description: "true" },
            404: { description: "null" },
            default: { description: "yes" },
          },
        },
      },
    },
    "x-empty": {},
    "x-list": [[1, 2], { "a/b": "no", "": "empty-key" }],
  };
  const file = join(dir, "sample.yaml");
  writeFileSync(file, `${toYaml(sample)}\n`, "utf8");
  const parsed = await SwaggerParser.parse(file);
  assert.deepEqual(parsed, sample);
});

test("bundleOpenApi produces self-contained YAML & JSON matching generatorView", async (t) => {
  const raw = /** @type {any} */ (
    await SwaggerParser.parse(join(root, "api/openapi.yaml"))
  );
  const kdoc = JSON.parse(
    readFileSync(join(root, "packages/kdoc-schema/schema.json"), "utf8"),
  );
  const expected = generatorView(raw, kdoc);

  const [yamlBundle, jsonBundle] = await Promise.all([
    bundleOpenApi({ format: "yaml" }),
    bundleOpenApi({ format: "json" }),
  ]);

  assert.equal(yamlBundle.format, "yaml");
  assert.equal(jsonBundle.format, "json");
  assert(
    yamlBundle.byteSize > 0 && yamlBundle.byteSize <= MAX_OPENAPI_IMPORT_BYTES,
  );
  assert(
    jsonBundle.byteSize > 0 && jsonBundle.byteSize <= MAX_OPENAPI_IMPORT_BYTES,
  );
  assert.equal(yamlBundle.openapiVersion, "3.1.0");
  assert.equal(yamlBundle.apiVersion, raw.info.version);
  assert.deepEqual(yamlBundle.stats, jsonBundle.stats);

  const parsedJson = JSON.parse(jsonBundle.content);
  assert.deepEqual(parsedJson, expected);
  assertSelfContainedRefs(parsedJson);

  const dir = mkdtempSync(join(tmpdir(), "docfabric-bundle-rt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const yamlFile = join(dir, "bundled.yaml");
  writeFileSync(yamlFile, yamlBundle.content, "utf8");
  const parsedYaml = await SwaggerParser.parse(yamlFile);
  assert.deepEqual(parsedYaml, expected);
  assertSelfContainedRefs(parsedYaml);
});
