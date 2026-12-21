import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  plan,
  planPhases,
  execute,
  executePhases,
  versions,
} from "./toolchain.mjs";
import {
  documentLinkBindingFixture,
  excerptFixtureFiles,
  v3FixtureFiles,
} from "./publication-contract.mjs";
import { publicationFixtureFiles } from "./publication-fixture.mjs";
import {
  searchProjectionFiles,
  searchProjectionFixtureFiles,
} from "./search-projection-contract.mjs";
import {
  packageSchemaFiles,
  packageFixtureFiles,
} from "./package-contract.mjs";
import { openapiFiles } from "./openapi-contract.mjs";
import {
  inputs as codegenInputs,
  outputs as codegenOutputs,
} from "./api-codegen.mjs";

/** @param {import('node:test').TestContext} t */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "docfabric-toolchain-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /** @param {string} path @param {string} content */
  const put = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  return { root, put };
}

test("metadata-only workspace reports build and contracts as not applicable", (t) => {
  const { root, put } = fixture(t);
  put("backend/go.mod", "module example.test/backend\n\ngo 1.27.0\n");
  put("apps/admin-web/README.md", "planned");
  put("packages/kdoc-schema/README.md", "planned");
  assert.match(plan(root, "build").reason ?? "", /NOT_APPLICABLE/);
  assert.match(plan(root, "validate-contracts").reason ?? "", /NOT_APPLICABLE/);
});

test("new contract content cannot silently retain the bootstrap skip", (t) => {
  for (const path of [
    "api/unowned.yaml",
    "packages/kdoc-schema/unowned-schema.json",
    "packages/kdoc-schema/migration/unowned.json",
    "packages/publication-schema/fixtures/example.json",
    "packages/search-projection-schema/unowned-schema.json",
    "packages/search-projection-schema/fixtures/unowned.json",
    "packages/package-schema/unowned-schema.json",
    "packages/package-schema/fixtures/unowned.json",
  ]) {
    const { root, put } = fixture(t);
    put(path, "intentionally invalid contract");
    assert.throws(
      () => plan(root, "validate-contracts"),
      /wire its real validator/,
    );
  }
});

test("KDoc checks dispatch only with every real input; new contracts cannot piggyback", (t) => {
  const { root, put } = fixture(t);
  put("backend/go.mod", "module example.test/backend\n\ngo 1.27.0\n");
  put("pkg/go.mod", "module example.test/pkg\n\ngo 1.27.0\n");
  const inputs = [
    "packages/kdoc-schema/schema.json",
    "packages/kdoc-schema/examples/valid.json",
    "packages/kdoc-schema/examples/invalid.json",
    "packages/kdoc-schema/fixtures/minimal-document.json",
    "packages/kdoc-schema/fixtures/help-guide.json",
    "packages/kdoc-schema/fixtures/rich-document.json",
    "packages/kdoc-schema/fixtures/invalid-document.json",
    "packages/kdoc-schema/fixtures/cases.json",
    "packages/kdoc-schema/fixtures/cases/one-invalid-case.json",
    "scripts/kdoc-contract.mjs",
    "scripts/kdoc-validator.mjs",
    "packages/kdoc-schema/migration/cases.json",
    "scripts/kdoc-migration.mjs",
    "pkg/kdoc/migration.go",
    "backend/cmd/kdocmigrate/main.go",
  ];
  for (const path of inputs) {
    put(path, "dispatch fixture only");
    if (path !== inputs.at(-1))
      assert.throws(
        () => plan(root, "validate-contracts"),
        /Missing KDoc validation input/,
      );
  }
  const result = plan(root, "validate-contracts");
  assert.equal(result.reason, undefined);
  assert.deepEqual(result.steps, [
    { cmd: "node", args: [join(root, "scripts/kdoc-contract.mjs")], cwd: root },
    {
      cmd: "node",
      args: [join(root, "scripts/kdoc-validator.mjs")],
      cwd: root,
    },
    {
      cmd: "node",
      args: [join(root, "scripts/kdoc-migration.mjs")],
      cwd: root,
    },
  ]);
  assert.deepEqual(plan(root, "build").steps, [
    {
      cmd: "go",
      args: ["build", "./..."],
      cwd: join(root, "backend"),
    },
    {
      cmd: "go",
      args: ["build", "./..."],
      cwd: join(root, "pkg"),
    },
  ]);
  // Fixture content lives under the owned fixtures/ directory; dropping an
  // extra case file still dispatches (the validator itself rejects orphans).
  put("packages/kdoc-schema/fixtures/cases/not-yet-registered.json", "{}");
  assert.equal(plan(root, "validate-contracts").reason, undefined);
  const publicationInputs = [
    "packages/publication-schema/schema.json",
    "packages/publication-schema/schema-v2.json",
    "packages/publication-schema/schema-v3.json",
    "packages/publication-schema/examples/valid.json",
    "packages/publication-schema/examples/fallback.json",
    "packages/publication-schema/examples/invalid.json",
    "packages/publication-schema/examples/invalid-reference.json",
    "packages/publication-schema/faq-payload.schema.json",
    "packages/publication-schema/faq-payload-v3.schema.json",
    "packages/publication-schema/examples/faq-payload.json",
    "packages/publication-schema/examples/faq-payload-v3.json",
    "packages/publication-schema/api-payload.schema.json",
    "packages/publication-schema/examples/api-payload.json",
    "scripts/publication-contract.mjs",
    "scripts/faq-payload-contract.mjs",
    "scripts/api-payload-contract.mjs",
    "scripts/publication-fixture.mjs",
    documentLinkBindingFixture,
    ...excerptFixtureFiles,
    ...v3FixtureFiles,
    ...publicationFixtureFiles.map(
      (p) => "packages/publication-schema/fixtures/" + p,
    ),
  ];
  for (const path of publicationInputs) {
    put(path, "dispatch fixture only");
    if (path !== publicationInputs.at(-1))
      assert.throws(
        () => plan(root, "validate-contracts"),
        /Missing Publication validation input/,
      );
  }
  assert.deepEqual(plan(root, "validate-contracts").steps.at(-1), {
    cmd: "node",
    args: [join(root, "scripts/publication-fixture.mjs")],
    cwd: root,
  });
  for (const path of openapiFiles) {
    put(path, "dispatch fixture only");
    if (path !== openapiFiles.at(-1))
      assert.throws(
        () => plan(root, "validate-contracts"),
        /Missing OpenAPI validation input/,
      );
  }
  assert.deepEqual(plan(root, "validate-contracts").steps.at(-1), {
    cmd: "node",
    args: [join(root, "scripts/openapi-contract.mjs")],
    cwd: root,
  });
  for (const path of openapiFiles) {
    rmSync(join(root, path));
    assert.throws(
      () => plan(root, "validate-contracts"),
      /Missing OpenAPI validation input/,
    );
    put(path, "dispatch fixture only");
  }
  for (const path of [
    ...searchProjectionFiles,
    ...searchProjectionFixtureFiles,
  ]) {
    put(path, "dispatch fixture only");
    if (
      path !==
      [...searchProjectionFiles, ...searchProjectionFixtureFiles].at(-1)
    )
      assert.throws(
        () => plan(root, "validate-contracts"),
        /Missing search projection validation input/,
      );
  }
  assert(
    plan(root, "validate-contracts").steps.some(
      (step) =>
        step.cmd === "node" &&
        step.args[0] === join(root, "scripts/search-projection-contract.mjs") &&
        step.cwd === root,
    ),
    "search projection validator must be dispatched",
  );
  for (const path of [...packageSchemaFiles, ...packageFixtureFiles]) {
    put(path, "dispatch fixture only");
    if (path !== [...packageSchemaFiles, ...packageFixtureFiles].at(-1))
      assert.throws(
        () => plan(root, "validate-contracts"),
        /Missing package schema validation input/,
      );
  }
  assert(
    plan(root, "validate-contracts").steps.some(
      (step) =>
        step.cmd === "node" &&
        step.args[0] === join(root, "scripts/package-contract.mjs") &&
        step.cwd === root,
    ),
    "package schema validator must be dispatched",
  );
  assert(
    plan(root, "validate-contracts").steps.some(
      (step) =>
        step.cmd === "node" &&
        step.args[0] === join(root, "scripts/publication-contract.mjs") &&
        step.cwd === root,
    ),
    "publication V1/V2 validator must be dispatched",
  );
  put("api/fixtures/unowned.json", "{}");
  assert.throws(
    () => plan(root, "validate-contracts"),
    /wire its real validator/,
  );
  rmSync(join(root, "api/fixtures/unowned.json"));
  const codegenFiles = [
    ...codegenInputs,
    ...codegenOutputs,
    "packages/core-client/package.json",
    "packages/core-client/src/index.ts",
    "backend/internal/codegenspike/replay.go",
    "backend/cmd/codegenspike/main.go",
  ];
  for (const path of codegenFiles) put(path, "dispatch fixture only");
  assert.deepEqual(plan(root, "validate-contracts").steps.at(-1), {
    cmd: "node",
    args: [join(root, "scripts/api-codegen.mjs"), "check"],
    cwd: root,
  });
  for (const path of codegenFiles) {
    rmSync(join(root, path));
    assert.throws(
      () => plan(root, "validate-contracts"),
      /Missing (codegen|OpenAPI|KDoc|Publication|package schema) validation input/,
    );
    put(path, "dispatch fixture only");
  }
  put("packages/publication-schema/examples/unowned.json", "{}");
  assert.throws(
    () => plan(root, "validate-contracts"),
    /wire its real validator/,
  );
  rmSync(join(root, "packages/publication-schema/examples/unowned.json"));
  put("packages/kdoc-schema/examples/not-yet-wired.json", "{}");
  assert.throws(
    () => plan(root, "validate-contracts"),
    /wire its real validator/,
  );
});

test("workspace source without manifest and packages missing checks fail closed", (t) => {
  const { root, put } = fixture(t);
  put("apps/admin-web/src/index.ts", "export const value = 1;");
  assert.throws(() => plan(root, "build"), /without workspace package.json/);
  put(
    "apps/admin-web/package.json",
    JSON.stringify({ name: "test", scripts: { build: "real build" } }),
  );
  assert.throws(() => plan(root, "lint"), /Missing lint script/);
  assert.deepEqual(plan(root, "build").steps[0], {
    cmd: "pnpm",
    args: [
      "-r",
      "--filter",
      "./apps/*",
      "--filter",
      "./packages/*",
      "run",
      "build",
    ],
    cwd: root,
  });
});

test("root lint and test schedule recursive dependency builds before consumers", (t) => {
  const { root, put } = fixture(t);
  put("scripts/check.test.mjs", "// fixture discovery only");
  put(
    "apps/admin-web/package.json",
    JSON.stringify({ name: "test", scripts: { lint: "lint", test: "test" } }),
  );
  for (const action of ["lint", "test"]) {
    const { steps } = plan(root, action);
    const consumer = steps.findIndex((step) => step.args[0] === "--dir");
    const prerequisite = steps.findIndex((step) => step.args[0] === "-r");
    assert.ok(prerequisite >= 0 && prerequisite < consumer);
    assert.deepEqual(steps[prerequisite], {
      cmd: "pnpm",
      args: [
        "-r",
        "--filter",
        "{./apps/*}^...",
        "--filter",
        "{./packages/*}^...",
        "run",
        "build",
      ],
      cwd: root,
    });
  }
});

test("CI workflow stays inside the root lint/format scope", (t) => {
  const { root } = fixture(t);
  /** @param {{cmd: string, args: string[]}} step */
  const prettierSteps = plan(root, "lint").steps.filter(
    (s) => s.cmd === "pnpm" && s.args[0] === "exec" && s.args[1] === "prettier",
  );
  assert.equal(prettierSteps.length, 1);
  assert.ok(
    prettierSteps[0].args.includes(".github/workflows/ci.yml"),
    "CI workflow bytes must be format-checked by root lint",
  );
  assert.ok(
    plan(root, "format").steps.some(
      (s) =>
        s.cmd === "pnpm" &&
        s.args[1] === "prettier" &&
        s.args.includes(".github/workflows/ci.yml"),
    ),
  );
});

test("Go source activates actual formatter, vet, test and build commands", (t) => {
  const { root, put } = fixture(t);
  put("backend/go.mod", "module example.test/backend\n\ngo 1.27.0\n");
  put("backend/main.go", "package main\nfunc main() {}\n");
  put("scripts/check.test.mjs", "// fixture discovery only");
  assert.ok(
    plan(root, "lint").steps.some(
      (s) => s.cmd === "gofmt" && s.args[0] === "-l",
    ),
  );
  assert.ok(
    plan(root, "lint").steps.some((s) => s.cmd === "go" && s.args[0] === "vet"),
  );
  assert.ok(
    plan(root, "format").steps.some(
      (s) => s.cmd === "gofmt" && s.args[0] === "-w",
    ),
  );
  assert.ok(
    plan(root, "test").steps.some(
      (s) => s.cmd === "go" && s.args[0] === "test",
    ),
  );
  assert.deepEqual(plan(root, "build").steps[0], {
    cmd: "go",
    args: ["build", "./..."],
    cwd: join(root, "backend"),
  });
});

test("pkg module activates formatter, vet, test and build and rejects Go source without pkg/go.mod", (t) => {
  const { root, put } = fixture(t);
  put("pkg/kdoc/x.go", "package kdoc\n");
  put("scripts/check.test.mjs", "// fixture discovery only");
  assert.throws(() => plan(root, "build"), /Go source without go\.mod/);
  put("pkg/go.mod", "module example.test/pkg\n\ngo 1.27.0\n");
  assert.ok(
    plan(root, "lint").steps.some(
      (s) =>
        s.cmd === "gofmt" &&
        s.args[0] === "-l" &&
        s.args.includes(join(root, "pkg/kdoc/x.go")),
    ),
  );
  assert.ok(
    plan(root, "lint").steps.some(
      (s) =>
        s.cmd === "go" && s.args[0] === "vet" && s.cwd === join(root, "pkg"),
    ),
  );
  assert.ok(
    plan(root, "test").steps.some(
      (s) =>
        s.cmd === "go" && s.args[0] === "test" && s.cwd === join(root, "pkg"),
    ),
  );
  assert.deepEqual(plan(root, "build").steps, [
    {
      cmd: "go",
      args: ["build", "./..."],
      cwd: join(root, "pkg"),
    },
  ]);
});

test("command failures propagate and prevent subsequent commands", (t) => {
  const { root } = fixture(t);
  assert.equal(
    execute([
      { cmd: process.execPath, args: ["-e", "process.exit(7)"], cwd: root },
      { cmd: "must-never-run", args: [], cwd: root },
    ]),
    7,
  );
  assert.throws(
    () =>
      execute([{ cmd: join(root, "missing-executable"), args: [], cwd: root }]),
    /ENOENT/,
  );
});

test("runtime version drift is rejected", (t) => {
  const { root, put } = fixture(t);
  put("package.json", "{}");
  put(".node-version", "0.0.0");
  put(".go-version", "1.27.5");
  assert.throws(() => versions(root), /Node 0.0.0 required/);
});

test("missing toolchain tests and unknown actions cannot succeed", (t) => {
  const { root } = fixture(t);
  assert.throws(() => plan(root, "test"), /regression tests are missing/);
  assert.throws(() => plan(root, "typo"), /Unknown action/);
});

test("planPhases orders dependency phases before consumers and executePhases short-circuits on failure", async (t) => {
  const { root, put } = fixture(t);
  put("scripts/check.test.mjs", "// fixture discovery only");
  put(
    "packages/shared/package.json",
    JSON.stringify({
      name: "@docfabric/shared",
      scripts: { lint: "lint", test: "test", build: "build" },
    }),
  );
  put(
    "apps/web/package.json",
    JSON.stringify({
      name: "@docfabric/web",
      scripts: { lint: "lint", test: "test", build: "build" },
    }),
  );
  const testPhases = planPhases(root, "test");
  assert.equal(testPhases[0].name, "test-prerequisites");
  assert.equal(testPhases[1].name, "package-tests");
  assert.equal(testPhases[2].name, "app-tests");
  assert.ok(testPhases[0].steps.some((s) => s.args.includes("{./apps/*}^...")));
  assert.ok(
    testPhases[1].steps.some((s) => s.args[1].endsWith("packages/shared")),
  );
  assert.ok(testPhases[2].steps.some((s) => s.args[1].endsWith("apps/web")));

  const verifyPhases = planPhases(root, "verify");
  assert.ok(verifyPhases.length >= 4);
  assert.equal(
    verifyPhases
      .flatMap((p) => p.steps)
      .filter((s) => s.args.includes("{./apps/*}^...")).length,
    1,
    "verify must run prerequisite package build at most once",
  );

  const marker = join(root, "phase2-ran");
  const status = await executePhases(
    [
      {
        name: "phase-1",
        parallel: true,
        steps: [
          { cmd: process.execPath, args: ["-e", "process.exit(0)"], cwd: root },
          { cmd: process.execPath, args: ["-e", "process.exit(9)"], cwd: root },
        ],
      },
      {
        name: "phase-2",
        parallel: true,
        steps: [
          {
            cmd: process.execPath,
            args: [
              "-e",
              `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "bad")`,
            ],
            cwd: root,
          },
        ],
      },
    ],
    { concurrency: 2 },
  );
  assert.equal(status, 9);
  await assert.rejects(
    () =>
      executePhases([
        {
          name: "missing",
          parallel: false,
          steps: [
            { cmd: join(root, "missing-executable"), args: [], cwd: root },
          ],
        },
      ]),
    /ENOENT/,
  );
  assert.equal(
    await executePhases([{ name: "empty", parallel: true, steps: [] }]),
    0,
  );
  const fs = await import("node:fs");
  assert.equal(
    fs.existsSync(marker),
    false,
    "failed phase must block later phases",
  );
});
