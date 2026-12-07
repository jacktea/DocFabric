import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { htmlToKdoc } from "../src/index.ts";
import {
  createKDocValidator,
  VERDICT_INVALID,
} from "../../../scripts/kdoc-validator.mjs";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../../..");
const schemaPath = join(repoRoot, "packages/kdoc-schema/schema.json");

test("DocFabric Core schema.json, scripts/kdoc-validator.mjs and Go backend/internal/kdoc continue to reject pure-src images without assetId", () => {
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const imageAttrsSchema = schema.$defs.image.properties.attrs;
  assert.deepEqual(imageAttrsSchema.required, ["assetId"]);
  assert.equal(imageAttrsSchema.additionalProperties, false);
  assert.equal("src" in imageAttrsSchema.properties, false);

  const externalResult = htmlToKdoc(
    '<img src="https://cdn.example.com/external.png" alt="External">',
    { imageSourceMode: "external-allowed" },
  );
  assert.equal(externalResult.document.content[0].type, "image");
  assert.equal(
    externalResult.document.content[0].attrs?.src,
    "https://cdn.example.com/external.png",
  );
  assert.equal(externalResult.document.content[0].attrs?.assetId, undefined);

  // 1. TS Core validator rejects external-src-only image
  const validator = createKDocValidator(schema);
  const tsOutcome = validator.validate(externalResult.document);
  assert.equal(tsOutcome.verdict, VERDICT_INVALID);
  assert.ok(
    tsOutcome.issues.some(
      (issue) =>
        issue.path === "/content/0/attrs" &&
        issue.message === "must have required property 'assetId'",
    ),
    `expected missing assetId issue, got ${JSON.stringify(tsOutcome.issues)}`,
  );
  assert.ok(
    tsOutcome.issues.some(
      (issue) =>
        issue.path === "/content/0/attrs/src" &&
        issue.message === "unexpected property",
    ),
    `expected unexpected src property issue, got ${JSON.stringify(tsOutcome.issues)}`,
  );

  // 2. Go backend/internal/kdoc validator rejects the exact same document identically
  const workDir = mkdtempSync(join(tmpdir(), "docfabric-kdoc-neg-"));
  try {
    mkdirSync(join(workDir, "cases"), { recursive: true });
    writeFileSync(
      join(workDir, "cases/external-image.json"),
      JSON.stringify(externalResult.document),
    );
    writeFileSync(
      join(workDir, "cases.json"),
      JSON.stringify({
        entries: [
          {
            file: "cases/external-image.json",
            expect: "invalid",
            issues: tsOutcome.issues,
          },
        ],
      }),
    );

    const goPath = `/Users/xiaogang/sdk/go1.25.5/bin:${process.env.PATH ?? ""}`;
    const go = spawnSync(
      "go",
      [
        "run",
        "./backend/cmd/kdocvalidate",
        join(workDir, "cases.json"),
        schemaPath,
      ],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, PATH: goPath, GOTOOLCHAIN: "local" },
      },
    );
    assert.equal(
      go.status,
      0,
      `go kdocvalidate failed: ${go.stderr || go.stdout}`,
    );
    const report = JSON.parse(go.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.results[0].verdict, "invalid");
    assert.deepEqual(report.results[0].issues, tsOutcome.issues);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
