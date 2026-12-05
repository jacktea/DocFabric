// Fast Loop verification based on changed Git paths.
// Explicitly scoped for day-to-day incremental edits; release / Epic closeout
// still requires the full root gate suite (`pnpm verify` + DB stack).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { executePhases } from "./toolchain.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** @typedef {{name: string, parallel: boolean, steps: {cmd: string, args: string[], cwd: string}[]}} Phase */

/**
 * Build reverse dependency closure across workspace `apps/*` and `packages/*`.
 * @param {string} root
 * @returns {Map<string, Set<string>>} map of workspace relative path -> dependent workspace relative paths
 */
function buildReverseWorkspaceDeps(root) {
  /** @type {Map<string, string>} */
  const nameToRel = new Map();
  /** @type {Map<string, string[]>} */
  const rawDeps = new Map();
  for (const scope of ["packages", "apps"]) {
    const scopeDir = join(root, scope);
    if (!existsSync(scopeDir)) continue;
    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(scopeDir, entry.name, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      const rel = `${scope}/${entry.name}`;
      if (pkg.name) nameToRel.set(pkg.name, rel);
      rawDeps.set(rel, [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]);
    }
  }
  /** @type {Map<string, Set<string>>} */
  const reverse = new Map();
  for (const [rel, deps] of rawDeps) {
    for (const depName of deps) {
      const depRel = nameToRel.get(depName);
      if (!depRel) continue;
      if (!reverse.has(depRel)) reverse.set(depRel, new Set());
      reverse.get(depRel)?.add(rel);
    }
  }
  return reverse;
}

/**
 * Given changed relative paths from repository root, compute scoped fast-loop
 * verification phases without running unrelated full-repo heavy targets.
 * @param {string} root
 * @param {string[]} changedFiles
 * @returns {{phases: Phase[], summary: string[], advisory: string[]}}
 */
export function planChangedVerification(root, changedFiles) {
  const normalized = changedFiles
    .map((f) => f.trim().replaceAll("\\", "/"))
    .filter(Boolean);
  /** @type {string[]} */
  const summary = [];
  /** @type {string[]} */
  const advisory = [];

  if (!normalized.length) {
    return {
      phases: [],
      summary: ["No changed files detected."],
      advisory: [],
    };
  }

  const isContractFile = (/** @type {string} */ f) =>
    f.startsWith("api/") ||
    f.startsWith("tools/codegen/") ||
    /^packages\/[^/]+-schema\//.test(f) ||
    /^scripts\/(api-|kdoc-|publication-|search-projection-|core-events-|openapi-contract|contract-compatibility)/.test(
      f,
    );
  const isDbFile = (/** @type {string} */ f) =>
    f.startsWith("backend/migrations/") || /^scripts\/db-/.test(f);
  const isGoFile = (/** @type {string} */ f) => f.startsWith("backend/");
  const isScriptFile = (/** @type {string} */ f) =>
    f.startsWith("scripts/") ||
    [
      "package.json",
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      "tsconfig.json",
      ".prettierrc.json",
      ".github/workflows/ci.yml",
      "docs/development/toolchain.md",
    ].includes(f);

  const touchesContracts = normalized.some(isContractFile);
  const touchesDb = normalized.some(isDbFile);
  const touchesGo = normalized.some(isGoFile);
  const touchesScripts = normalized.some(isScriptFile);

  const reverseDeps = buildReverseWorkspaceDeps(root);
  /** @type {Set<string>} */
  const affectedWorkspaces = new Set();
  for (const file of normalized) {
    const match = /^((?:apps|packages)\/[^/]+)\//.exec(file);
    if (!match) continue;
    const rel = match[1];
    if (existsSync(join(root, rel, "package.json"))) {
      affectedWorkspaces.add(rel);
    }
  }
  // Propagate package changes to workspace consumers.
  const queue = [...affectedWorkspaces];
  while (queue.length) {
    const current = queue.shift();
    if (!current) continue;
    for (const consumer of reverseDeps.get(current) ?? []) {
      if (!affectedWorkspaces.has(consumer)) {
        affectedWorkspaces.add(consumer);
        queue.push(consumer);
      }
    }
  }

  /** @type {Phase[]} */
  const phases = [];

  /** @type {{cmd: string, args: string[], cwd: string}[]} */
  const phase1Steps = [];

  if (touchesContracts) {
    summary.push("contracts (validate-contracts)");
    phase1Steps.push({
      cmd: "node",
      args: [join(root, "scripts/toolchain.mjs"), "validate-contracts"],
      cwd: root,
    });
  }

  if (touchesScripts) {
    summary.push("scripts (tsc + tests)");
    phase1Steps.push({
      cmd: "pnpm",
      args: ["exec", "tsc", "--project", "tsconfig.json"],
      cwd: root,
    });
    const scriptTests = readdirSync(join(root, "scripts"))
      .filter((name) => name.endsWith(".test.mjs"))
      .sort()
      .map((name) => join(root, "scripts", name));
    if (scriptTests.length) {
      phase1Steps.push({
        cmd: "node",
        args: ["--test", ...scriptTests],
        cwd: root,
      });
    }
  }

  if (touchesGo && existsSync(join(root, "backend/go.mod"))) {
    summary.push("backend Go (gofmt + vet + test)");
    const goDir = join(root, "backend");
    const changedGoFiles = normalized
      .filter((f) => f.startsWith("backend/") && f.endsWith(".go"))
      .map((f) => join(root, f))
      .filter((f) => existsSync(f));
    if (changedGoFiles.length) {
      phase1Steps.push({
        cmd: "gofmt",
        args: ["-l", ...changedGoFiles],
        cwd: root,
      });
    }
    phase1Steps.push({ cmd: "go", args: ["vet", "./..."], cwd: goDir });
    phase1Steps.push({ cmd: "go", args: ["test", "./..."], cwd: goDir });
    if (
      normalized.some(
        (f) =>
          f.startsWith("backend/internal/core/") ||
          f.startsWith("backend/internal/server/"),
      )
    ) {
      advisory.push(
        "backend/internal/core|server changed: run `pnpm core:integration` or `pnpm verify:stack` before closeout.",
      );
    }
    if (normalized.some((f) => f.startsWith("backend/internal/worker/"))) {
      advisory.push(
        "backend/internal/worker changed: run `pnpm worker:smoke` or `pnpm verify:stack` before closeout.",
      );
    }
  }

  const affectedPackages = [...affectedWorkspaces]
    .filter((w) => w.startsWith("packages/"))
    .sort();
  const affectedApps = [...affectedWorkspaces]
    .filter((w) => w.startsWith("apps/"))
    .sort();

  const needsPrereqBuild =
    affectedPackages.some((w) => {
      const pkg = JSON.parse(
        readFileSync(join(root, w, "package.json"), "utf8"),
      );
      return Boolean(pkg.scripts?.build);
    }) || affectedApps.length > 0;

  if (needsPrereqBuild) {
    phase1Steps.push({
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

  if (phase1Steps.length) {
    phases.push({
      name: "fast-prerequisites-and-independent",
      parallel: true,
      steps: phase1Steps,
    });
  }

  if (affectedPackages.length) {
    summary.push(`packages (${affectedPackages.join(", ")})`);
    phases.push({
      name: "affected-packages",
      parallel: true,
      steps: affectedPackages.flatMap((rel) => {
        const pkg = JSON.parse(
          readFileSync(join(root, rel, "package.json"), "utf8"),
        );
        const dir = join(root, rel);
        return [
          ...(pkg.scripts?.lint
            ? [{ cmd: "pnpm", args: ["--dir", dir, "run", "lint"], cwd: root }]
            : []),
          ...(pkg.scripts?.test
            ? [{ cmd: "pnpm", args: ["--dir", dir, "run", "test"], cwd: root }]
            : []),
        ];
      }),
    });
  }

  if (affectedApps.length) {
    summary.push(`apps (${affectedApps.join(", ")})`);
    phases.push({
      name: "affected-apps",
      parallel: true,
      steps: affectedApps.flatMap((rel) => {
        const pkg = JSON.parse(
          readFileSync(join(root, rel, "package.json"), "utf8"),
        );
        const dir = join(root, rel);
        return [
          ...(pkg.scripts?.lint
            ? [{ cmd: "pnpm", args: ["--dir", dir, "run", "lint"], cwd: root }]
            : []),
          ...(pkg.scripts?.test
            ? [{ cmd: "pnpm", args: ["--dir", dir, "run", "test"], cwd: root }]
            : []),
        ];
      }),
    });
  }

  if (touchesDb) {
    summary.push("db-smoke");
    phases.push({
      name: "db-smoke",
      parallel: false,
      steps: [{ cmd: "pnpm", args: ["db:smoke"], cwd: root }],
    });
    advisory.push(
      "Database migrations or db-* scripts changed: run `pnpm verify:stack` before closeout.",
    );
  }

  return { phases, summary, advisory };
}

/** @param {string} root @param {string | null} baseRef */
function detectChangedFiles(root, baseRef) {
  if (baseRef) {
    const out = execFileSync(
      "git",
      ["diff", "--name-only", `${baseRef}...HEAD`],
      { cwd: root, encoding: "utf8" },
    );
    const untracked = execFileSync(
      "git",
      ["ls-files", "--others", "--exclude-standard"],
      { cwd: root, encoding: "utf8" },
    );
    const working = execFileSync("git", ["diff", "--name-only"], {
      cwd: root,
      encoding: "utf8",
    });
    return [
      ...new Set([
        ...out.split("\n"),
        ...working.split("\n"),
        ...untracked.split("\n"),
      ]),
    ].filter(Boolean);
  }
  const staged = execFileSync("git", ["diff", "--name-only", "--cached"], {
    cwd: root,
    encoding: "utf8",
  });
  const unstaged = execFileSync("git", ["diff", "--name-only"], {
    cwd: root,
    encoding: "utf8",
  });
  const untracked = execFileSync(
    "git",
    ["ls-files", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8" },
  );
  const local = [
    ...new Set([
      ...staged.split("\n"),
      ...unstaged.split("\n"),
      ...untracked.split("\n"),
    ]),
  ].filter(Boolean);
  if (local.length > 0) return local;
  const lastCommit = spawnSync("git", ["diff", "--name-only", "HEAD~1..HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  if (lastCommit.status === 0) {
    return lastCommit.stdout.split("\n").filter(Boolean);
  }
  return [];
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const baseIdx = args.indexOf("--base");
  const baseRef = baseIdx >= 0 ? (args[baseIdx + 1] ?? null) : null;

  const changed = detectChangedFiles(repository, baseRef);
  const { phases, summary, advisory } = planChangedVerification(
    repository,
    changed,
  );
  console.log(
    `[Fast Loop] Changed files (${changed.length}): ${changed.slice(0, 10).join(", ")}${changed.length > 10 ? ` ... (+${changed.length - 10} more)` : ""}`,
  );
  console.log(
    `[Fast Loop] Selected targets: ${summary.length ? summary.join(" + ") : "none (docs/metadata only)"}`,
  );
  console.log(
    "[Fast Loop] Note: Fast Loop is for incremental iteration; run full gates (`pnpm verify` + `pnpm verify:stack`) before release/closeout.",
  );
  for (const note of advisory) console.log(`[Fast Loop] Advisory: ${note}`);

  if (dryRun) {
    for (const phase of phases) {
      console.log(`PHASE ${phase.name} (parallel=${phase.parallel}):`);
      for (const s of phase.steps) {
        console.log(`  - ${s.cmd} ${s.args.join(" ")}`);
      }
    }
  } else if (phases.length > 0) {
    const start = Date.now();
    const status = await executePhases(phases);
    console.log(
      `[Fast Loop] Finished in ${((Date.now() - start) / 1000).toFixed(2)}s (exit ${status})`,
    );
    process.exitCode = status;
  }
}
