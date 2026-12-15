// P0-T021: connect the delivered contracts through their actual consumers.
// The HTTP server below is the T011 fixture probe, never a business service.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createKDocValidator, runMatrix } from "./kdoc-validator.mjs";
import { createKDocMigrator, runMigrationMatrix } from "./kdoc-migration.mjs";
import { createPublicationValidator } from "./publication-contract.mjs";
import { inspectPublication } from "./publication-fixture.mjs";
import { loadOpenAPI, routes } from "./openapi-contract.mjs";
import { validateExchange } from "./api-protocol.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const schema = join(root, "packages/kdoc-schema/schema.json");
const modes = ["normal", "hide", "fallback"];
const fixture = "packages/publication-schema/fixtures/airplm/";
/** @param {string} path */
const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
const loader = await import(
  new URL("../apps/site-renderer/src/lib/loader.ts", import.meta.url).href
);
/** @param {import('node:test').TestContext} t */
function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), "docfabric-compat-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
/** @param {string} command @param {string[]} args */
function go(command, args) {
  return execFileSync("go", [command, ...args], {
    cwd: root,
    encoding: "utf8",
    // Shared CI runners compile far slower than a laptop; keep the test timeout
    // in sync so an outer raise is not cut short by this inner cap.
    timeout: 180000,
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
}

test("Publication KDoc bodies and corrupted versions agree in TS/Go validation and migration", (t) => {
  const directory = temporary(t);
  const validator = createKDocValidator();
  const migrator = createKDocMigrator();
  /** @type {any[]} */
  const entries = [];
  /** @type {any[]} */
  const migrations = [];
  for (const mode of modes) {
    const manifest = loader.loadPublicationFixture(mode);
    for (const [i, entity] of [
      ...manifest.documents,
      ...manifest.snippets,
    ].entries()) {
      const original = structuredClone(entity.body);
      for (const variant of ["valid", "future", "html"]) {
        const body = structuredClone(original);
        if (variant === "future") body.version = 2;
        if (variant === "html")
          body.content.push({ type: "html", id: "forbidden-html" });
        const name = `${mode}-${i}-${variant}`;
        const verdict = variant === "valid" ? "valid" : "invalid";
        const status =
          variant === "valid"
            ? "current"
            : variant === "future"
              ? "unsupported_version"
              : "invalid";
        const actual = validator.validate(body);
        // Validity/status are independent expectations; TS supplies only the
        // diagnostic wording subsequently compared with the independent Go end.
        assert.equal(actual.verdict, verdict, name);
        const migrated = migrator.migrate(body);
        assert.equal(migrated.status, status, name);
        assert.deepEqual(
          migrated.document,
          variant === "valid" ? original : null,
          name,
        );
        writeFileSync(join(directory, `${name}.json`), JSON.stringify(body));
        entries.push({
          file: `${name}.json`,
          expect: verdict,
          issues: actual.issues,
        });
        migrations.push({ name, input: body, status, issues: migrated.issues });
      }
      assert.deepEqual(
        entity.body,
        original,
        "consumers must preserve snapshot input",
      );
    }
  }
  writeFileSync(join(directory, "cases.json"), JSON.stringify({ entries }));
  const ts = runMatrix(directory);
  assert.equal(ts.ok, true);
  const validated = JSON.parse(
    go("run", [
      "./backend/cmd/kdocvalidate",
      join(directory, "cases.json"),
      schema,
    ]),
  );
  assert.deepEqual(validated, ts);
  // Keep this outside the validator directory, whose inventory is fail-closed.
  const migrationFile = join(temporary(t), "migration.json");
  writeFileSync(migrationFile, JSON.stringify({ entries: migrations }));
  const tsMigration = runMigrationMatrix(migrationFile);
  assert.equal(tsMigration.ok, true);
  assert.deepEqual(
    JSON.parse(go("run", ["./backend/cmd/kdocmigrate", migrationFile, schema])),
    tsMigration,
  );
  console.log(
    `Publication KDoc: ${entries.length} TS/Go validation + migration comparisons`,
  );
});

test("Renderer consumes the complete Publication oracle and selects exact dependencies despite newer decoys", () => {
  const validator = createPublicationValidator();
  for (const mode of modes) {
    const manifest = loader.loadPublicationFixture(mode);
    const before = structuredClone(manifest);
    const expected = read(`${fixture}${mode}-expected.json`);
    assert.deepEqual(validator.validate(manifest), {
      verdict: "valid",
      issues: [],
    });
    assert.deepEqual(inspectPublication(manifest), expected);
    for (const d of manifest.documents) {
      for (const b of d.bindings.assets) {
        const resolved = loader.resolveAsset(manifest, b);
        const asset = expected.assets.find(
          (/** @type {any} */ a) =>
            a.assetId === b.assetId && a.version === b.version,
        );
        assert.deepEqual(resolved.asset, asset);
        assert.equal(
          resolved.effectiveAltText,
          b.altText ?? asset.defaultAltText,
        );
        const decoy = {
          ...asset,
          version: asset.version + 1,
          defaultAltText: "NEW LIVE VALUE",
        };
        assert.deepEqual(
          loader.resolveAsset(
            { ...manifest, assets: [decoy, ...manifest.assets] },
            b,
          ),
          resolved,
        );
        assert.throws(
          () => loader.resolveAsset({ ...manifest, assets: [decoy] }, b),
          /Asset binding not found/,
        );
      }
      for (const b of d.bindings.snippets) {
        const resolved = loader.resolveSnippet(manifest, b);
        assert.equal(resolved.revision, b.revision);
        assert.equal(resolved.locale, b.locale);
        const decoys = [
          { ...resolved, revision: resolved.revision + 1 },
          { ...resolved, locale: "wrong-locale" },
        ];
        assert.deepEqual(
          loader.resolveSnippet(
            { ...manifest, snippets: [...decoys, ...manifest.snippets] },
            b,
          ),
          resolved,
        );
        assert.throws(
          () => loader.resolveSnippet({ ...manifest, snippets: decoys }, b),
          /Snippet binding not found/,
        );
      }
      for (const b of d.bindings.documents) {
        const target = expected.documents.find(
          (/** @type {any} */ e) =>
            e.documentId === b.documentId && e.locale.target === b.targetLocale,
        );
        assert.deepEqual(loader.resolveDocumentRef(manifest, b), {
          route: target.route,
          title: target.title,
        });
      }
      for (const b of d.bindings.apis) {
        const target = expected.apis.find(
          (/** @type {any} */ e) =>
            e.apiDefinitionId === b.apiDefinitionId &&
            e.definitionRevision === b.definitionRevision &&
            e.locale.target === b.targetLocale,
        );
        const resolved = { route: target.route, title: target.title };
        const decoy = {
          ...target,
          definitionRevision: target.definitionRevision + 1,
          route: "/new-api",
        };
        assert.deepEqual(
          loader.resolveApiRef(
            { ...manifest, apis: [decoy, ...manifest.apis] },
            b,
          ),
          resolved,
        );
        assert.equal(
          loader.resolveApiRef({ ...manifest, apis: [decoy] }, b),
          null,
        );
      }
    }
    // Resource bytes belong to this snapshot; no business storage lookup.
    for (const e of [...manifest.assets, ...manifest.apis]) {
      const resource = e.resource ?? e.payload;
      assert.ok(
        loader.verifyAndReadResource(resource.path, resource.sha256).length,
      );
    }
    assert.deepEqual(manifest, before);
  }
});

test(
  "Publication bodies survive generated TS client / Go strict binding; conflict recovery context survives the wire",
  { timeout: 180000 },
  async (t) => {
    const directory = temporary(t);
    const cases = read("api/fixtures/cases.json").entries;
    const request = cases.find(
      (/** @type {any} */ e) => e.id === "saveWorkingCopy-request",
    ).input;
    const response = cases.find(
      (/** @type {any} */ e) => e.id === "saveWorkingCopy-response",
    ).input;
    /** @type {any[]} */
    const exchanges = modes.flatMap((mode) =>
      loader
        .loadPublicationFixture(mode)
        .documents.map((/** @type {any} */ d, /** @type {number} */ i) => ({
          id: `${mode}-${i}`,
          operationId: "saveWorkingCopy",
          request: {
            ...structuredClone(request),
            path: { documentId: d.documentId },
            query: { locale: d.locale.actual },
            body: {
              ...structuredClone(request.body),
              title: d.title,
              audience: d.audience,
              body: d.body,
            },
          },
          response: {
            status: 200,
            input: {
              ...structuredClone(response),
              body: {
                ...structuredClone(response.body),
                documentId: d.documentId,
                locale: d.locale.actual,
                title: d.title,
                audience: d.audience,
                body: d.body,
              },
            },
          },
        })),
    );
    // Existing formal protocol fixtures are the independent conflict oracle.
    const conflicts = read("api/fixtures/protocol.json").entries.filter(
      (/** @type {any} */ e) =>
        e.expect === "valid" && e.id.startsWith("draft-"),
    );
    assert.deepEqual(conflicts.map((/** @type {any} */ e) => e.id).sort(), [
      "draft-approval-changed",
      "draft-stale-and-approval-changed",
      "draft-stale-null-approved",
      "draft-stale-same-approved",
    ]);
    exchanges.push(...structuredClone(conflicts));
    const api = await loadOpenAPI();
    for (const e of exchanges) {
      e.method = "PUT";
      e.route = routes.saveWorkingCopy[0];
      assert.deepEqual(
        validateExchange(api, e),
        { valid: true, errors: [] },
        e.id,
      );
    }
    const input = join(directory, "exchanges.json");
    writeFileSync(input, JSON.stringify(exchanges));
    const binary = join(directory, "probe");
    go("build", ["-o", binary, "./backend/cmd/codegenspike"]);
    const child = spawn(binary, [input], { stdio: ["pipe", "pipe", "pipe"] });
    t.after(() => child.kill());
    const lines = createInterface({ input: child.stdout });
    t.after(() => lines.close());
    const [baseUrl] = await Promise.race([
      once(lines, "line"),
      once(child, "exit").then(() => {
        throw new Error("fixture probe exited before ready");
      }),
    ]);
    const { createCoreClient } = await import(
      new URL("../packages/core-client/src/index.ts", import.meta.url).href
    );
    const client = createCoreClient({ baseUrl });
    for (const e of exchanges) {
      const local = structuredClone(e.request);
      const result = await client.request(e.method, e.route, {
        params: { path: local.path, query: local.query, header: local.headers },
        body: local.body,
        headers: { "X-Spike-Case": e.id },
      });
      assert.equal(result.response.status, e.response.status, e.id);
      const body = result.data ?? result.error;
      assert.deepEqual(body, e.response.input.body, e.id);
      const headers = Object.fromEntries(
        Object.keys(e.response.input.headers).map((name) => [
          name,
          result.response.headers.get(name),
        ]),
      );
      assert.deepEqual(headers, e.response.input.headers, e.id);
      assert.deepEqual(
        validateExchange(api, {
          ...e,
          response: {
            status: result.response.status,
            input: { headers, body },
          },
        }),
        { valid: true, errors: [] },
        e.id,
      );
      assert.deepEqual(
        local,
        e.request,
        "HTTP failures must leave the caller's local input intact",
      );
    }
    child.stdin.end("stop\n");
    const [exit] = await once(child, "exit");
    assert.equal(exit, 0);
    console.log(
      `Cross-contract HTTP: ${exchanges.length} complete exchanges (Publication bodies + four conflict contexts); fixture-only`,
    );
  },
);
