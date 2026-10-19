// Fixed actual T016 baseline. Scope/integrity audit, never a business/Gate approval.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const cwd = process.cwd();
const baselineCommit = "cea9ee3345bbfcf542cd2988079967d3d59e26c8";
const git = (...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const read = (file) => fs.readFileSync(path.resolve(cwd, file), "utf8");
const before = JSON.parse(
  git("show", `${baselineCommit}:docs/issues/registry.json`),
);
const registry = JSON.parse(read("docs/issues/registry.json"));
const target = registry.issues.find((i) => i.id === "P0-T016");
assert.equal(git("branch", "--show-current"), "codex/p0-t001-workspace");
assert(["Review", "Done"].includes(target.status));
assert.equal(target.owner, "Codex (Gemini 3.8 Flash)");
assert.deepEqual(target.depends_on, ["P0-T003"]);
for (const id of target.depends_on)
  assert.equal(registry.issues.find((i) => i.id === id).status, "Done");
assert.deepEqual(
  registry.issues.filter((i) => i.id !== target.id),
  before.issues.filter((i) => i.id !== target.id),
);
assert.deepEqual(registry.gates, before.gates);
assert.deepEqual(registry.epics, before.epics);
assert.notEqual(registry.gates.find((i) => i.id === "P0-EXIT").status, "Done");
if (target.status === "Review")
  assert.equal(target.review, "self_review_pending");
if (target.status === "Done") assert.equal(target.review, "self_review_passed");

const allowed = new Set([
  "STATUS.md",
  "pnpm-lock.yaml",
  "tools/codegen/manifest.json",
  "scripts/admin-web-screenshots.mjs",
  "apps/admin-web/package.json",
  "apps/admin-web/tsconfig.json",
  "apps/admin-web/tsconfig.node.json",
  "apps/admin-web/vite.config.ts",
  "apps/admin-web/tailwind.config.js",
  "apps/admin-web/postcss.config.js",
  "apps/admin-web/index.html",
  "apps/admin-web/README.md",
  "apps/admin-web/src/main.tsx",
  "apps/admin-web/src/App.tsx",
  "apps/admin-web/src/index.css",
  "apps/admin-web/src/types.ts",
  "apps/admin-web/src/fixtures/mockData.ts",
  "apps/admin-web/src/components/common/Icon.tsx",
  "apps/admin-web/src/components/layout/TopBar.tsx",
  "apps/admin-web/src/components/layout/ProjectSidebar.tsx",
  "apps/admin-web/src/components/layout/ProjectSwitcherPopover.tsx",
  "apps/admin-web/src/components/layout/OrgSidebar.tsx",
  "apps/admin-web/src/components/layout/OrgSwitcherPopover.tsx",
  "apps/admin-web/src/components/hub/ProjectHub.tsx",
  "apps/admin-web/src/components/hub/ProjectCard.tsx",
  "apps/admin-web/src/components/hub/ProjectFilterToolbar.tsx",
  "apps/admin-web/src/components/shell/ProjectAppShell.tsx",
  "apps/admin-web/src/components/shell/WorkspaceSlot.tsx",
  "apps/admin-web/src/tests/navigation-isolation.test.ts",
  "apps/admin-web/src/tests/state-matrix-invariants.test.ts",
  "apps/admin-web/src/tests/switcher-state.test.ts",
  "docs/issues/evidence/screenshots/report.json",
  "docs/issues/evidence/screenshots/P0-T016-project-shell-desktop.png",
  "docs/issues/evidence/screenshots/P0-T016-project-shell-switcher-open.png",
  "docs/issues/evidence/screenshots/P0-T016-project-hub-desktop.png",
  "docs/issues/evidence/screenshots/P0-T016-project-hub-org-switcher-open.png",
  "docs/issues/evidence/screenshots/P0-T016-project-hub-empty-search.png",
  "docs/issues/evidence/screenshots/P0-T016-project-shell-tablet-1024.png",
  "docs/issues/evidence/screenshots/P0-T016-project-shell-mobile-768.png",
  "docs/issues/registry.json",
  "docs/issues/phase-0/P0-T016.md",
  "docs/issues/evidence/P0-T016.md",
  "docs/issues/evidence/P0-T016-commands.json",
  "docs/issues/evidence/P0-T016-audit.mjs",
  "docs/issues/handoffs/P0-T017-next-session.md",
]);

const changed = new Set(
  [
    ...git("diff", "--name-only", baselineCommit).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean),
);
for (const file of changed) assert(allowed.has(file), "Out of scope: " + file);
for (const file of allowed)
  assert(fs.existsSync(path.resolve(cwd, file)), "Missing delivery: " + file);

const protectedFiles = git("ls-tree", "-r", "--name-only", baselineCommit)
  .split("\n")
  .filter((file) => !allowed.has(file));
for (const file of protectedFiles)
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Predecessor bytes changed: " + file,
  );

// Delivered migrations, generated Core bindings, server/worker skeletons and Go modules stay byte-identical.
for (const file of [
  "backend/migrations/0001_core.sql",
  "backend/migrations/0002_role_relations.sql",
  "backend/migrations/0003_data_constraints.sql",
  "backend/migrations/0004_outbox_worker.sql",
  "backend/internal/coreapi/api.gen.go",
  "backend/internal/codegenspike/replay.go",
  "backend/internal/codegenspike/replay.gen.go",
  "backend/internal/server/server.go",
  "backend/internal/worker/worker.go",
  "scripts/server-smoke.mjs",
  "scripts/worker-smoke.mjs",
  "backend/go.mod",
  "backend/go.sum",
])
  assert.equal(
    git("hash-object", "--no-filters", "--", file),
    git("rev-parse", `${baselineCommit}:${file}`),
    "Protected runtime/contract bytes changed: " + file,
  );

// Validate apps/admin-web package.json scripts
const adminPkg = JSON.parse(read("apps/admin-web/package.json"));
for (const script of ["lint", "format", "test", "build"]) {
  assert(
    typeof adminPkg.scripts?.[script] === "string",
    `apps/admin-web missing script: ${script}`,
  );
}

// Invariants in frontend code
const sidebarCode = read("apps/admin-web/src/components/layout/ProjectSidebar.tsx");
assert.doesNotMatch(sidebarCode, /新建/);
assert.doesNotMatch(sidebarCode, /ai/i);
assert.doesNotMatch(sidebarCode, /copilot/i);
assert.doesNotMatch(sidebarCode, /协同/);

const slotCode = read("apps/admin-web/src/components/shell/WorkspaceSlot.tsx");
assert.match(slotCode, /SHELL_LOCKED/);

// Screenshot verification
const screenshotReport = JSON.parse(
  read("docs/issues/evidence/screenshots/report.json"),
);
assert.equal(screenshotReport.length, 7);
for (const entry of screenshotReport) {
  assert(fs.existsSync(path.resolve(cwd, entry.file)), `Missing screenshot: ${entry.file}`);
  const stat = fs.statSync(path.resolve(cwd, entry.file));
  assert(stat.size > 0, `Empty screenshot: ${entry.file}`);
}

// Codegen provenance validation
const priorManifest = JSON.parse(
  git("show", baselineCommit + ":tools/codegen/manifest.json"),
);
const currentManifest = JSON.parse(read("tools/codegen/manifest.json"));
assert.equal(
  currentManifest.inputs["pnpm-lock.yaml"],
  execFileSync("shasum", ["-a", "256", "pnpm-lock.yaml"], {
    encoding: "utf8",
  }).split(" ")[0],
);
currentManifest.inputs["pnpm-lock.yaml"] = priorManifest.inputs["pnpm-lock.yaml"];
assert.deepEqual(
  currentManifest,
  priorManifest,
  "Codegen change beyond lockfile digest update",
);

// Commands log validation
const commands = JSON.parse(read("docs/issues/evidence/P0-T016-commands.json"));
assert.equal(commands.baselineCommit, baselineCommit);
if (["Review", "Done"].includes(target.status)) {
  for (const command of [
    "pnpm toolchain:check",
    "pnpm lint",
    "pnpm test",
    "pnpm build",
    "pnpm validate-contracts",
    "pnpm codegen:check",
    "node scripts/admin-web-screenshots.mjs",
  ]) {
    assert(
      commands.finalAcceptance.some(
        (run) =>
          run.command === command && run.cwd === cwd && run.rootExitCode === 0,
      ),
      "Missing current root evidence: " + command,
    );
  }
}

// Markdown links and anchors verification
let links = 0,
  fragments = 0;
const anchors = (text) =>
  new Set(
    [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) =>
      m[1]
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_\-\s]/gu, "")
        .replace(/\s/g, "-"),
    ),
  );
for (const file of [...changed].filter((f) => f.endsWith(".md")))
  for (const match of read(file).matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const href = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
    const [name, fragment] = href.split("#");
    const targetPath = name
      ? path.resolve(
          path.dirname(path.resolve(cwd, file)),
          decodeURIComponent(name),
        )
      : path.resolve(cwd, file);
    assert(fs.existsSync(targetPath), `${file}: broken link ${href}`);
    links++;
    if (fragment && targetPath.endsWith(".md")) {
      assert(
        anchors(fs.readFileSync(targetPath, "utf8")).has(
          decodeURIComponent(fragment),
        ),
        `${file}: missing fragment ${href}`,
      );
      fragments++;
    }
  }

const states = new Map(
  [...registry.issues, ...registry.gates].map((i) => [i.id, i.status]),
);
states.set("P0-T016", "Done");
const candidates = registry.issues
  .filter(
    (i) =>
      i.phase === 0 &&
      i.status === "Planned" &&
      i.depends_on.every((id) => states.get(id) === "Done"),
  )
  .map((i) => i.id);
assert.deepEqual(candidates, ["P0-T017", "P0-T018"]);
for (const id of candidates) {
  const issue = registry.issues.find((i) => i.id === id);
  assert.equal(issue.owner, null);
  assert.equal(issue.review, "not_started");
}
assert.match(
  read("docs/issues/handoffs/P0-T017-next-session.md"),
  /只准备，不执行/,
);

if (target.status === "Done") {
  assert.match(read("STATUS.md"), /P0-T016 Done/);
  assert(!/\[ \]/.test(read("docs/issues/phase-0/P0-T016.md")));
  assert.match(read("docs/issues/registry.json"), /P0-T016 is Done/);
}

console.log(
  JSON.stringify(
    {
      cwd,
      baselineCommit,
      status: target.status,
      review: target.review,
      changedFiles: changed.size,
      predecessorFilesUnchanged: protectedFiles.length,
      deliveredMigrationsUnchanged: 4,
      generatedBindingsUnchanged: 3,
      serverAndWorkerUnchanged: true,
      otherIssuesUnchanged: registry.issues.length - 1,
      gatesUnchanged: registry.gates.length,
      epicsUnchanged: registry.epics.length,
      screenshotsCaptured: screenshotReport.length,
      localLinks: links,
      markdownFragments: fragments,
      nextDependencyCandidates: candidates,
      recommendedNext: "P0-T017",
      limits:
        "Admin Web skeleton with mock fixtures only; Core 15 operations remain 501 on backend; no live database connection or persistent state; no AI/collaborative runtime features; Phase 0 scope locked.",
    },
    null,
    2,
  ),
);
