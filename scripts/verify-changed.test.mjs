import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { planChangedVerification } from "./verify-changed.mjs";

const repoRoot = resolve(import.meta.dirname, "..");

test("verify-changed routes package edits to affected downstream consumers without full repo build", () => {
  const plan = planChangedVerification(repoRoot, [
    "packages/api-contract-model/src/index.ts",
  ]);
  const allCmds = plan.phases.flatMap((p) =>
    p.steps.map((s) => `${s.cmd} ${s.args.join(" ")}`),
  );
  assert.ok(
    allCmds.some(
      (c) => c.includes("packages/api-contract-model") && c.includes("test"),
    ),
    "must test changed package",
  );
  assert.ok(
    allCmds.some((c) => c.includes("apps/site-renderer") && c.includes("test")),
    "must test downstream consumer site-renderer",
  );
  assert.ok(
    allCmds.some((c) => c.includes("apps/admin-web") && c.includes("test")),
    "must test downstream consumer admin-web",
  );
  assert.ok(
    !allCmds.some((c) => c.includes("validate-contracts")),
    "must not run validate-contracts for pure package edit",
  );
  assert.ok(
    !allCmds.some((c) => c.includes("go test")),
    "must not run Go tests for pure frontend package edit",
  );
});

test("verify-changed routes single-app edits strictly to that app", () => {
  const plan = planChangedVerification(repoRoot, [
    "apps/admin-web/src/App.tsx",
  ]);
  const allCmds = plan.phases.flatMap((p) =>
    p.steps.map((s) => `${s.cmd} ${s.args.join(" ")}`),
  );
  assert.ok(
    allCmds.some((c) => c.includes("apps/admin-web") && c.includes("lint")),
  );
  assert.ok(
    allCmds.some((c) => c.includes("apps/admin-web") && c.includes("test")),
  );
  assert.ok(!allCmds.some((c) => c.includes("apps/site-renderer")));
  assert.ok(!allCmds.some((c) => c.includes("packages/ui")));
});

test("verify-changed routes contract and migration edits to validate-contracts and db:smoke", () => {
  const plan = planChangedVerification(repoRoot, [
    "api/openapi.yaml",
    "backend/migrations/0002_drawings.sql",
  ]);
  const allCmds = plan.phases.flatMap((p) =>
    p.steps.map((s) => `${s.cmd} ${s.args.join(" ")}`),
  );
  assert.ok(allCmds.some((c) => c.includes("validate-contracts")));
  assert.ok(allCmds.some((c) => c.includes("db:smoke")));
  assert.ok(allCmds.some((c) => c.includes("go test")));
  assert.ok(plan.advisory.length > 0);
});

test("verify-changed skips builds and tests for docs-only changes", () => {
  const plan = planChangedVerification(repoRoot, ["docs/README.md"]);
  assert.equal(plan.phases.length, 0);
});
