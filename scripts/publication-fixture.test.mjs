import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  fixtureRoot,
  checkPublicationFixtures,
  inspectPublication,
} from "./publication-fixture.mjs";
import { createPublicationValidator } from "./publication-contract.mjs";
import { runMatrix } from "./kdoc-validator.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** @param {string} name */
const manifest = (name) =>
  JSON.parse(readFileSync(join(fixtureRoot, "airplm", name + ".json"), "utf8"));
/** @param {import('node:test').TestContext} t */
function copy(t) {
  const root = mkdtempSync(join(tmpdir(), "docfabric-publication-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fixtureRoot, root, { recursive: true });
  return root;
}
/** @param {string} root @param {string} file @param {(value:any)=>void} change */
function mutate(root, file, change) {
  const path = join(root, file),
    value = JSON.parse(readFileSync(path, "utf8"));
  change(value);
  writeFileSync(path, JSON.stringify(value));
}

test("AirPLM five complete offline packages reproduce exact expected inputs and warnings", () => {
  assert.deepEqual(checkPublicationFixtures(), [
    { name: "normal", documents: 6, warnings: 0 },
    { name: "hide", documents: 5, warnings: 1 },
    { name: "fallback", documents: 6, warnings: 1 },
    { name: "reader-v2", documents: 2, warnings: 0 },
    { name: "reader-v3", documents: 2, warnings: 0 },
  ]);
  const normal = manifest("normal"),
    hide = manifest("hide"),
    fallback = manifest("fallback");
  const get = (
    /** @type {any} */ m,
    /** @type {string} */ id,
    /** @type {string} */ target,
  ) =>
    m.documents.find(
      (/** @type {any} */ d) =>
        d.documentId === id && d.locale.target === target,
    );
  assert.equal(get(normal, "create-user", "zh-CN").title, "创建用户");
  assert.equal(get(normal, "create-user", "zh-CN").revision, 2);
  assert.equal(get(hide, "create-user", "zh-CN"), undefined);
  assert(!JSON.stringify(hide.navigation[1]).includes('"create-user"'));
  assert.deepEqual(hide.resolution.hidden, [
    {
      kind: "document",
      documentId: "create-user",
      spaceId: "airplm-help",
      targetLocale: "zh-CN",
      reason: "missing_approved_translation",
    },
  ]);
  const english = get(fallback, "create-user", "en"),
    translated = get(fallback, "create-user", "zh-CN");
  assert.deepEqual(translated.body, english.body);
  assert.equal(translated.revision, 3);
  assert.deepEqual(translated.locale, {
    target: "zh-CN",
    actual: "en",
    fallback: true,
  });
  assert.deepEqual(inspectPublication(fallback).warnings, [
    {
      code: "locale_fallback",
      kind: "documents",
      id: "create-user",
      target: "zh-CN",
      actual: "en",
      fallback: true,
    },
  ]);
  assert.equal(normal.assets[0].version, 2);
  assert.equal(normal.snippets[0].revision, 2);
  assert.equal(normal.apis[0].definitionRevision, 9);
  assert.equal(normal.apis[0].scope, "project");
  const guide = get(normal, "user-guide", "en"),
    article = get(normal, "create-user", "en");
  assert.equal(
    guide.bindings.assets[0].altText,
    normal.assets[0].defaultAltText,
  );
  assert.notEqual(
    article.bindings.assets[0].altText,
    normal.assets[0].defaultAltText,
  );
  const before = structuredClone(normal);
  const freeze = (/** @type {any} */ value) => {
    if (value && typeof value === "object") {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  freeze(normal);
  assert.deepEqual(createPublicationValidator().validate(normal), {
    verdict: "valid",
    issues: [],
  });
  inspectPublication(normal);
  assert.deepEqual(normal, before);
});

test("all AirPLM embedded KDoc bodies retain exact TS/Go validator agreement", (t) => {
  const root = mkdtempSync(join(tmpdir(), "docfabric-airplm-kdoc-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entries = [];
  for (const name of ["normal", "hide", "fallback"]) {
    const m = manifest(name);
    for (const [i, entry] of [...m.documents, ...m.snippets].entries()) {
      const file = name + "-" + i + ".json";
      writeFileSync(join(root, file), JSON.stringify(entry.body));
      entries.push({ file, expect: "valid", issues: [] });
    }
  }
  writeFileSync(join(root, "cases.json"), JSON.stringify({ entries }));
  const ts = runMatrix(root);
  assert.equal(ts.ok, true);
  assert.equal(ts.results.length, 23);
  const go = spawnSync(
    "go",
    [
      "run",
      "./cmd/kdocvalidate",
      join(root, "cases.json"),
      join(repository, "packages/kdoc-schema/schema.json"),
    ],
    {
      cwd: join(repository, "backend"),
      encoding: "utf8",
      env: { ...process.env, GOTOOLCHAIN: "local" },
    },
  );
  assert.equal(go.status, 0, go.stderr);
  assert.deepEqual(JSON.parse(go.stdout), ts);
});

test("fixture validation fails for missing inputs, altered bytes, wrong expectations and orphan content", (t) => {
  for (const file of [
    "airplm/hide.json",
    "airplm/fallback-expected.json",
    "airplm/assets/airplm-users-v2.svg",
    "airplm/api/airplm-users-r9-en.json",
  ]) {
    const root = copy(t);
    rmSync(join(root, file));
    assert.throws(() => checkPublicationFixtures(root), /ENOENT/);
  }
  for (const file of [
    "airplm/assets/airplm-users-v2.svg",
    "airplm/api/airplm-users-r9-en.json",
  ]) {
    const root = copy(t);
    writeFileSync(join(root, file), "different immutable resource bytes");
    assert.throws(
      () => checkPublicationFixtures(root),
      /resource digest mismatch/,
    );
  }
  const wrong = copy(t);
  mutate(wrong, "airplm/hide-expected.json", (v) => (v.warnings = []));
  assert.throws(
    () => checkPublicationFixtures(wrong),
    /wrong expected Publication output/,
  );
  const orphan = copy(t);
  writeFileSync(join(orphan, "airplm/unowned.json"), "{}");
  assert.throws(() => checkPublicationFixtures(orphan), /unowned or missing/);
  const invalid = copy(t);
  mutate(
    invalid,
    "airplm/normal.json",
    (v) => (v.documents[0].revision = "latest"),
  );
  assert.throws(() => checkPublicationFixtures(invalid), /normal:/);
});

test("empty/duplicate indexes, traversal and symlinks cannot bypass fixture ownership", (t) => {
  for (const change of [
    (/** @type {any} */ v) => (v.entries = []),
    (/** @type {any} */ v) => v.entries.push(v.entries[0]),
    (/** @type {any} */ v) => (v.entries[0].input = "../outside.json"),
    (/** @type {any} */ v) => (v.entries[0].expected = v.entries[0].input),
  ]) {
    const root = copy(t);
    mutate(root, "cases.json", change);
    assert.throws(() => checkPublicationFixtures(root));
  }
  const root = copy(t),
    file = join(root, "airplm/assets/airplm-users-v2.svg");
  rmSync(file);
  symlinkSync(join(fixtureRoot, "airplm/assets/airplm-users-v2.svg"), file);
  assert.throws(() => checkPublicationFixtures(root), /regular file/);

  // V3 manifest must reject a V1 FAQ payload carrying applicableProductVersionIds.
  const badFaqV3 = copy(t);
  const v1FaqPath = "airplm/faq/airplm-faq-r1-en.json";
  mutate(badFaqV3, v1FaqPath, (v) => {
    v.version = 1;
    v.applicableProductVersionIds = ["airplm-v1"];
  });
  const badDigest = createHash("sha256")
    .update(readFileSync(join(badFaqV3, v1FaqPath)))
    .digest("hex");
  mutate(badFaqV3, "airplm/reader-v3.json", (m) => {
    m.faqs[0].payload.sha256 = badDigest;
  });
  assert.throws(
    () => checkPublicationFixtures(badFaqV3),
    /FAQ payload invalid/,
  );
});
