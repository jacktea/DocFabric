import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import {
  documentLinkBindingFixture,
  excerptFixtureFiles,
  v3FixtureFiles,
} from "./publication-contract.mjs";
import { publicationFixtureFiles } from "./publication-fixture.mjs";
import { loadMigrations } from "./db-migrate.mjs";
import { openapiFiles } from "./openapi-contract.mjs";
import { mcpProtocolFiles } from "./mcp-protocol-contract.mjs";
import { coreEventFiles } from "./core-events-contract.mjs";
import {
  searchProjectionFiles,
  searchProjectionFixtureFiles,
} from "./search-projection-contract.mjs";
import {
  packageSchemaFiles,
  packageFixtureFiles,
} from "./package-contract.mjs";
import {
  inputs as codegenInputs,
  outputs as codegenOutputs,
} from "./api-codegen.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// P3-T032 retires the cross-site contracts. Package ownership below is explicit:
// a resurrected V2/reader/candidate/handoff file is unowned and fails validation.
const ignored = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".astro",
  "vendor",
]);

/** @param {string} directory @returns {string[]} */
export function files(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .flatMap((entry) => {
      if (ignored.has(entry.name)) return [];
      const path = join(directory, entry.name);
      return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
    });
}

/** @param {string} path */
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

/** @param {string} root @param {string} action */
export function plan(root, action) {
  /** @type {{cmd: string, args: string[], cwd: string}[]} */
  const steps = [];
  /** @param {string} cmd @param {string[]} args @param {string} [cwd] */
  const add = (cmd, args, cwd = root) => steps.push({ cmd, args, cwd });
  if (
    existsSync(join(root, "backend/migrations")) ||
    existsSync(join(root, "scripts/db-migrate.mjs"))
  )
    loadMigrations(join(root, "backend/migrations"));
  const packages = ["apps", "packages"].flatMap((scope) => {
    const path = join(root, scope);
    return existsSync(path)
      ? readdirSync(path, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .sort((a, b) => a.name.localeCompare(b.name, "en"))
          .map((e) => join(path, e.name))
      : [];
  });
  const contractFiles = [
    "api",
    "packages/kdoc-schema",
    "packages/package-schema",
    "packages/publication-schema",
    "packages/search-projection-schema",
  ]
    .flatMap((p) => files(join(root, p)))
    .filter(
      (p) =>
        !/\.(md)$/i.test(p) &&
        !["package.json", "tsconfig.json"].includes(
          p.split(/[\\/]/).at(-1) ?? "",
        ),
    );
  if (action === "validate-contracts") {
    if (existsSync(join(root, "backend/migrations")))
      add("node", [join(root, "scripts/db-migrate.mjs"), "--check"]);
    const kdocFiles = [
      "packages/kdoc-schema/schema.json",
      "packages/kdoc-schema/examples/valid.json",
      "packages/kdoc-schema/examples/invalid.json",
      "packages/kdoc-schema/fixtures/minimal-document.json",
      "packages/kdoc-schema/fixtures/help-guide.json",
      "packages/kdoc-schema/fixtures/rich-document.json",
      "packages/kdoc-schema/fixtures/invalid-document.json",
      "packages/kdoc-schema/fixtures/cases.json",
      ...files(join(root, "packages/kdoc-schema/fixtures")).map((p) =>
        relative(root, p),
      ),
      "scripts/kdoc-contract.mjs",
      "scripts/kdoc-validator.mjs",
      "packages/kdoc-schema/migration/cases.json",
      "scripts/kdoc-migration.mjs",
      "pkg/kdoc/migration.go",
      "backend/cmd/kdocmigrate/main.go",
    ];
    const publicationFiles = [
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
      "packages/publication-schema/fixtures/excerpts-v2/valid.json",
      "packages/publication-schema/fixtures/excerpts-v2/invalid-missing-excerpt.json",
      "packages/publication-schema/fixtures/excerpts-v2/invalid-orphan-excerpt.json",
      "packages/publication-schema/fixtures/excerpts-v2/invalid-unavailable-target.json",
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
    const hasPublication = contractFiles.some((p) =>
      relative(root, p).startsWith("packages/publication-schema/"),
    );
    const hasSearchProjection = contractFiles.some((p) =>
      relative(root, p).startsWith("packages/search-projection-schema/"),
    );
    const hasPackageSchema = contractFiles.some((p) =>
      relative(root, p).startsWith("packages/package-schema/"),
    );
    const hasOpenAPI =
      contractFiles.some((p) => relative(root, p).startsWith("api/")) ||
      existsSync(join(root, "scripts/openapi-contract.mjs"));
    const hasMcpProtocol =
      contractFiles.some(
        (p) => relative(root, p) === "api/fixtures/mcp-protocol.json",
      ) || existsSync(join(root, "scripts/mcp-protocol-contract.mjs"));
    const unowned = contractFiles.filter(
      (p) =>
        ![
          ...kdocFiles,
          ...publicationFiles,
          ...searchProjectionFiles,
          ...searchProjectionFixtureFiles,
          ...packageSchemaFiles,
          ...packageFixtureFiles,
          ...openapiFiles,
          ...mcpProtocolFiles,
          ...coreEventFiles,
        ].includes(relative(root, p)),
    );
    if (unowned.length)
      throw new Error(
        `Formal contract content detected; wire its real validator before proceeding: ${unowned.map((p) => relative(root, p)).join(", ")}`,
      );
    if (contractFiles.length) {
      for (const path of kdocFiles)
        if (!existsSync(join(root, path)))
          throw new Error(`Missing KDoc validation input: ${path}`);
      add("node", [join(root, "scripts/kdoc-contract.mjs")]);
      add("node", [join(root, "scripts/kdoc-validator.mjs")]);
      add("node", [join(root, "scripts/kdoc-migration.mjs")]);
      if (existsSync(join(root, "packages/kdoc-tiptap/package.json")))
        add("node", [join(root, "scripts/kdoc-tiptap-codegen.mjs"), "check"]);
      if (
        contractFiles.some((p) => relative(root, p).startsWith("api/events/"))
      ) {
        for (const path of [
          ...coreEventFiles,
          "scripts/core-events-contract.mjs",
        ])
          if (!existsSync(join(root, path)))
            throw new Error(`Missing Core event validation input: ${path}`);
        add("node", [join(root, "scripts/core-events-contract.mjs")]);
      }
      if (hasPublication) {
        for (const path of publicationFiles)
          if (!existsSync(join(root, path)))
            throw new Error(`Missing Publication validation input: ${path}`);
        add("node", [join(root, "scripts/publication-contract.mjs")]);
        add("node", [join(root, "scripts/faq-payload-contract.mjs")]);
        add("node", [join(root, "scripts/api-payload-contract.mjs")]);
        add("node", [join(root, "scripts/publication-fixture.mjs")]);
      }

      if (hasSearchProjection) {
        for (const path of [
          ...searchProjectionFiles,
          ...searchProjectionFixtureFiles,
        ])
          if (!existsSync(join(root, path)))
            throw new Error(
              `Missing search projection validation input: ${path}`,
            );
        add("node", [join(root, "scripts/search-projection-contract.mjs")]);
      }
      if (hasPackageSchema) {
        for (const path of [...packageSchemaFiles, ...packageFixtureFiles])
          if (!existsSync(join(root, path)))
            throw new Error(`Missing package schema validation input: ${path}`);
        add("node", [join(root, "scripts/package-contract.mjs")]);
      }
      if (hasOpenAPI) {
        for (const path of openapiFiles)
          if (!existsSync(join(root, path)))
            throw new Error(`Missing OpenAPI validation input: ${path}`);
        add("node", [join(root, "scripts/openapi-contract.mjs")]);
      }
      if (hasMcpProtocol) {
        for (const path of mcpProtocolFiles)
          if (!existsSync(join(root, path)))
            throw new Error(`Missing MCP protocol validation input: ${path}`);
        add("node", [join(root, "scripts/mcp-protocol-contract.mjs")]);
      }
      if (
        files(join(root, "tools/codegen")).length ||
        existsSync(join(root, "scripts/api-codegen.mjs")) ||
        existsSync(join(root, "packages/core-client"))
      ) {
        for (const path of [
          ...codegenInputs,
          ...codegenOutputs,
          "packages/core-client/package.json",
          "packages/core-client/src/index.ts",
          "backend/internal/codegenspike/replay.go",
          "backend/cmd/codegenspike/main.go",
        ])
          if (!existsSync(join(root, path)))
            throw new Error(`Missing codegen validation input: ${path}`);
        add("node", [join(root, "scripts/api-codegen.mjs"), "check"]);
      }
      return { steps, reason: undefined };
    }
    return {
      steps,
      reason:
        "No formal Schema/OpenAPI or fixtures delivered; contract validation NOT_APPLICABLE.",
    };
  }
  if (!["lint", "format", "test", "build", "verify"].includes(action))
    throw new Error(`Unknown action: ${action}`);
  if (action === "verify") {
    const phases = planPhases(root, "verify");
    return {
      steps: phases.flatMap((phase) => phase.steps),
      reason: phases.some((phase) => phase.steps.length > 0)
        ? undefined
        : "No verifiable targets found.",
    };
  }
  if (action === "lint" || action === "format") {
    const formatting = [
      "package.json",
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      "tsconfig.json",
      ".prettierrc.json",
      ".github/workflows/ci.yml",
      "docs/development/toolchain.md",
      ...files(join(root, "backend/migrations"))
        .filter((p) => /\.(json|md)$/.test(p))
        .map((p) => relative(root, p)),
      ...files(join(root, "api")).map((p) => relative(root, p)),
      ...files(join(root, "packages/kdoc-schema")).map((p) =>
        relative(root, p),
      ),
      ...files(join(root, "packages/publication-schema"))
        .map((p) => relative(root, p))
        // Immutable resource bytes are digest-checked, not formatted.
        .filter(
          (p) =>
            !/\.(svg|txt)$/.test(p) &&
            !/fixtures\/airplm\/api\/[^/]+\.json$/.test(p),
        ),
      ...files(join(root, "packages/search-projection-schema")).map((p) =>
        relative(root, p),
      ),
      ...files(join(root, "packages/package-schema")).map((p) =>
        relative(root, p),
      ),
      ...files(join(root, "scripts")).map((p) => relative(root, p)),
    ];
    add("pnpm", [
      "exec",
      "prettier",
      action === "format" ? "--write" : "--check",
      ...formatting,
    ]);
    if (action === "lint")
      add("pnpm", ["exec", "tsc", "--project", "tsconfig.json"]);
    if (action === "lint") {
      add("go", ["work", "edit", "-json"]);
      add("go", ["list", "-m", "-json"]);
    }
  }
  const workspacePackages = packages.filter((directory) => {
    const manifest = join(directory, "package.json");
    if (!existsSync(manifest)) {
      const source = files(directory).filter((p) =>
        /\.(?:[cm]?[jt]sx?|astro|vue|svelte)$/.test(p),
      );
      if (source.length)
        throw new Error(
          `Source without workspace package.json: ${relative(root, directory)}`,
        );
      return false;
    }
    if (!json(manifest).scripts?.[action])
      throw new Error(
        `Missing ${action} script: ${relative(root, manifest)}; add real coverage in the owning issue.`,
      );
    return true;
  });
  if (workspacePackages.length && (action === "lint" || action === "test")) {
    // Workspace imports resolve to built JS and declarations. Build only the
    // prerequisites, using pnpm's dependency graph for the recursive order.
    add("pnpm", [
      "-r",
      "--filter",
      "{./apps/*}^...",
      "--filter",
      "{./packages/*}^...",
      "run",
      "build",
    ]);
  }
  if (action === "test") {
    const tests = files(join(root, "scripts")).filter((p) =>
      p.endsWith(".test.mjs"),
    );
    if (!tests.length)
      throw new Error("Toolchain regression tests are missing");
    add("node", ["--test", ...tests]);
  }
  if (action === "build" && workspacePackages.length) {
    add("pnpm", [
      "-r",
      "--filter",
      "./apps/*",
      "--filter",
      "./packages/*",
      "run",
      "build",
    ]);
  } else {
    for (const directory of workspacePackages)
      add("pnpm", ["--dir", directory, "run", action]);
  }
  /** @type {string[]} */
  const goFiles = [];
  /** @type {string[]} */
  const modules = [];
  for (const scope of ["backend", "pkg"]) {
    const scopeDir = join(root, scope);
    const scopeGoFiles = files(scopeDir).filter((p) => p.endsWith(".go"));
    if (!scopeGoFiles.length) continue;
    const scopeModules = files(scopeDir).filter((p) => p.endsWith("/go.mod"));
    if (!scopeModules.length) throw new Error("Go source without go.mod");
    goFiles.push(...scopeGoFiles);
    modules.push(...scopeModules);
  }
  if (goFiles.length) {
    if (action === "lint" || action === "format")
      add("gofmt", [action === "format" ? "-w" : "-l", ...goFiles]);
    for (const module of modules) {
      const cwd = dirname(module);
      if (action === "lint") add("go", ["vet", "./..."], cwd);
      if (action === "test") add("go", ["test", "./..."], cwd);
      if (action === "build") add("go", ["build", "./..."], cwd);
    }
  }
  return {
    steps,
    reason: steps.length
      ? undefined
      : "No buildable Go source or workspace packages; build NOT_APPLICABLE.",
  };
}

/** @typedef {{cmd: string, args: string[], cwd: string}} Step */
/** @typedef {{name: string, parallel: boolean, steps: Step[]}} Phase */

/**
 * Compute an input fingerprint for workspace package prerequisite builds
 * (`pnpm -r --filter {./apps/*}^... --filter {./packages/*}^... run build`)
 * so consecutive `pnpm lint` -> `pnpm test` runs skip redundant rebuilds when
 * package sources and built `dist/` outputs are unchanged.
 * @param {string} root
 * @returns {string}
 */
function prereqBuildFingerprint(root) {
  const hasher = createHash("sha256");
  for (const rel of ["package.json", "pnpm-lock.yaml", "tsconfig.json"]) {
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    hasher.update(rel).update("\0").update(readFileSync(abs)).update("\0");
  }
  const packagesDir = join(root, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, {
      withFileTypes: true,
    }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      if (!entry.isDirectory()) continue;
      const pkgDir = join(packagesDir, entry.name);
      for (const file of files(pkgDir)) {
        const rel = relative(root, file);
        hasher.update(rel).update("\0").update(readFileSync(file)).update("\0");
      }
    }
  }
  return hasher.digest("hex");
}

/** @param {string} root */
function allPrereqOutputsExist(root) {
  const packagesDir = join(root, "packages");
  if (!existsSync(packagesDir)) return false;
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(packagesDir, entry.name, "package.json");
    if (!existsSync(manifestPath)) continue;
    const pkg = json(manifestPath);
    if (!pkg.scripts?.build) continue;
    const distDir = join(packagesDir, entry.name, "dist");
    if (!existsSync(distDir) || files(distDir).length === 0) return false;
  }
  return true;
}

/** @param {Step} step */
function isPrereqBuildStep(step) {
  return (
    step.cmd === "pnpm" &&
    step.args[0] === "-r" &&
    step.args.includes("{./apps/*}^...") &&
    step.args.includes("build")
  );
}

/** @param {Step} step */
function prereqCachePath(step) {
  return join(step.cwd, ".cache", "toolchain-prereq-build.json");
}

/** @param {Step} step */
function canSkipPrereqBuild(step) {
  if (process.env.DOCFABRIC_NO_BUILD_CACHE === "1") return false;
  if (!isPrereqBuildStep(step)) return false;
  // Only cache for workspaces that have packages/ and a lockfile (real repo).
  if (!existsSync(join(step.cwd, "pnpm-lock.yaml"))) return false;
  const cacheFile = prereqCachePath(step);
  if (!existsSync(cacheFile) || !allPrereqOutputsExist(step.cwd)) return false;
  try {
    const cached = json(cacheFile);
    return cached.fingerprint === prereqBuildFingerprint(step.cwd);
  } catch {
    return false;
  }
}

/** @param {Step} step */
function writePrereqCache(step) {
  if (!isPrereqBuildStep(step)) return;
  if (!existsSync(join(step.cwd, "pnpm-lock.yaml"))) return;
  const cacheFile = prereqCachePath(step);
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(
    cacheFile,
    JSON.stringify({
      fingerprint: prereqBuildFingerprint(step.cwd),
      updatedAt: new Date().toISOString(),
    }) + "\n",
  );
}

/**
 * Partition an action's steps into dependency-ordered execution phases so
 * independent checks run concurrently within each phase.
 * @param {string} root
 * @param {string} action
 * @returns {Phase[]}
 */
export function planPhases(root, action) {
  if (action === "verify") {
    const contracts = plan(root, "validate-contracts");
    const lintPlan = plan(root, "lint");
    const testPlan = plan(root, "test");
    const buildPlan = plan(root, "build");

    const isRootLint = (/** @type {Step} */ s) =>
      (s.cmd === "pnpm" && s.args[0] === "exec") ||
      (s.cmd === "go" && (s.args[0] === "work" || s.args[0] === "list")) ||
      s.cmd === "gofmt";
    const isPrereq = isPrereqBuildStep;
    const isWorkspaceLint = (/** @type {Step} */ s) =>
      s.cmd === "pnpm" && s.args[0] === "--dir" && s.args.at(-1) === "lint";
    const isGoVet = (/** @type {Step} */ s) =>
      s.cmd === "go" && s.args[0] === "vet";
    const isScriptsTest = (/** @type {Step} */ s) =>
      s.cmd === "node" && s.args[0] === "--test";
    const isGoTest = (/** @type {Step} */ s) =>
      s.cmd === "go" && s.args[0] === "test";
    const isPackageTest = (/** @type {Step} */ s) =>
      s.cmd === "pnpm" &&
      s.args[0] === "--dir" &&
      s.args.at(-1) === "test" &&
      relative(root, s.args[1]).startsWith("packages");
    const isAppTest = (/** @type {Step} */ s) =>
      s.cmd === "pnpm" &&
      s.args[0] === "--dir" &&
      s.args.at(-1) === "test" &&
      relative(root, s.args[1]).startsWith("apps");

    const prereqStep = lintPlan.steps.find(isPrereq);
    /** @type {Phase[]} */
    const phases = [
      {
        name: "contracts-and-prerequisites",
        parallel: true,
        steps: [
          ...contracts.steps,
          ...lintPlan.steps.filter((s) => isRootLint(s) || isGoVet(s)),
          ...(prereqStep ? [prereqStep] : []),
        ],
      },
      {
        name: "workspace-lint-scripts-and-go-tests",
        parallel: true,
        steps: [
          ...lintPlan.steps.filter(isWorkspaceLint),
          ...testPlan.steps.filter((s) => isScriptsTest(s) || isGoTest(s)),
        ],
      },
      {
        name: "package-tests",
        parallel: true,
        steps: testPlan.steps.filter(isPackageTest),
      },
      {
        name: "app-tests-and-go-build",
        parallel: true,
        steps: [
          ...testPlan.steps.filter(isAppTest),
          ...buildPlan.steps.filter((s) => s.cmd === "go"),
        ],
      },
      {
        name: "workspace-build",
        parallel: false,
        steps: buildPlan.steps.filter((s) => s.cmd === "pnpm"),
      },
    ];
    return phases.filter((phase) => phase.steps.length > 0);
  }

  const result = plan(root, action);
  if (result.reason) return [];

  if (action === "validate-contracts") {
    return [{ name: "contracts", parallel: true, steps: result.steps }];
  }
  if (action === "format") {
    return [{ name: "format", parallel: true, steps: result.steps }];
  }
  if (action === "build") {
    return [{ name: "build", parallel: true, steps: result.steps }];
  }
  if (action === "lint") {
    const prereq = result.steps.filter(isPrereqBuildStep);
    const independent = result.steps.filter(
      (s) =>
        !isPrereqBuildStep(s) && !(s.cmd === "pnpm" && s.args[0] === "--dir"),
    );
    const workspaceLints = result.steps.filter(
      (s) => s.cmd === "pnpm" && s.args[0] === "--dir",
    );
    return [
      {
        name: "lint-prerequisites",
        parallel: true,
        steps: [...independent, ...prereq],
      },
      { name: "workspace-lints", parallel: true, steps: workspaceLints },
    ].filter((phase) => phase.steps.length > 0);
  }
  if (action === "test") {
    const prereq = result.steps.filter(isPrereqBuildStep);
    const independent = result.steps.filter(
      (s) =>
        (s.cmd === "node" && s.args[0] === "--test") ||
        (s.cmd === "go" && s.args[0] === "test"),
    );
    const packageTests = result.steps.filter(
      (s) =>
        s.cmd === "pnpm" &&
        s.args[0] === "--dir" &&
        relative(root, s.args[1]).startsWith("packages"),
    );
    const appTests = result.steps.filter(
      (s) =>
        s.cmd === "pnpm" &&
        s.args[0] === "--dir" &&
        relative(root, s.args[1]).startsWith("apps"),
    );
    const otherTests = result.steps.filter(
      (s) =>
        !prereq.includes(s) &&
        !independent.includes(s) &&
        !packageTests.includes(s) &&
        !appTests.includes(s),
    );
    return [
      {
        name: "test-prerequisites",
        parallel: true,
        steps: [...prereq, ...independent],
      },
      { name: "package-tests", parallel: true, steps: packageTests },
      {
        name: "app-tests",
        parallel: true,
        steps: [...appTests, ...otherTests],
      },
    ].filter((phase) => phase.steps.length > 0);
  }
  return [{ name: action, parallel: false, steps: result.steps }];
}

/** @param {Step} step */
function stepLabel(step) {
  return `${step.cmd} ${step.args.join(" ")} (cwd=${step.cwd})`;
}

/**
 * Run one step asynchronously, capturing stdout/stderr so parallel steps do
 * not interleave output.
 * @param {Step} step
 * @returns {Promise<{status: number, stdout: string, stderr: string, durationMs: number, skipped: boolean}>}
 */
function runStepAsync(step) {
  if (canSkipPrereqBuild(step)) {
    return Promise.resolve({
      status: 0,
      stdout: "",
      stderr: "",
      durationMs: 0,
      skipped: true,
    });
  }
  const start = Date.now();
  return new Promise((resolveStep, rejectStep) => {
    const child = spawn(step.cmd, step.args, {
      cwd: step.cwd,
      env: { ...process.env, GOTOOLCHAIN: "local" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {string[]} */
    const stdoutChunks = [];
    /** @type {string[]} */
    const stderrChunks = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (err) => rejectStep(err));
    child.on("close", (code) => {
      const stdout = stdoutChunks.join("");
      const stderr = stderrChunks.join("");
      let status = code ?? 1;
      if (
        status === 0 &&
        step.cmd === "gofmt" &&
        step.args[0] === "-l" &&
        stdout.trim()
      ) {
        status = 1;
      }
      if (status === 0) writePrereqCache(step);
      resolveStep({
        status,
        stdout,
        stderr,
        durationMs: Date.now() - start,
        skipped: false,
      });
    });
  });
}

/**
 * Execute dependency-ordered phases concurrently while capping concurrency to
 * prevent CPU/memory thrashing during heavy Astro/Vite/Go builds.
 * @param {Phase[]} phases
 * @param {{concurrency?: number}} [options]
 * @returns {Promise<number>}
 */
export async function executePhases(phases, options = {}) {
  const envConcurrency = Number(process.env.DOCFABRIC_TOOLCHAIN_CONCURRENCY);
  const defaultConcurrency = Math.max(2, Math.min(4, availableParallelism()));
  const concurrency =
    options.concurrency ??
    (Number.isInteger(envConcurrency) && envConcurrency >= 1
      ? envConcurrency
      : defaultConcurrency);

  for (const phase of phases) {
    if (!phase.steps.length) continue;
    const limit = phase.parallel ? Math.max(1, concurrency) : 1;
    let nextIndex = 0;
    let failureStatus = 0;
    /** @type {unknown} */
    let thrownError = null;

    const worker = async () => {
      while (failureStatus === 0 && thrownError === null) {
        const index = nextIndex++;
        if (index >= phase.steps.length) return;
        const step = phase.steps[index];
        console.log(`RUN ${stepLabel(step)}`);
        try {
          const result = await runStepAsync(step);
          if (result.skipped) {
            console.log(`CACHE HIT ${stepLabel(step)}`);
            continue;
          }
          if (result.stdout) process.stdout.write(result.stdout);
          if (result.stderr) process.stderr.write(result.stderr);
          if (result.status !== 0 && failureStatus === 0) {
            failureStatus = result.status;
          }
        } catch (err) {
          if (thrownError === null) thrownError = err;
        }
      }
    };

    const workerCount = Math.min(limit, phase.steps.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (thrownError !== null) throw thrownError;
    if (failureStatus !== 0) return failureStatus;
  }
  return 0;
}

/** @param {Step[]} steps */
export function execute(steps) {
  for (const step of steps) {
    console.log(`RUN ${stepLabel(step)}`);
    if (canSkipPrereqBuild(step)) {
      console.log(`CACHE HIT ${stepLabel(step)}`);
      continue;
    }
    const result = spawnSync(step.cmd, step.args, {
      cwd: step.cwd,
      encoding: "utf8",
      env: { ...process.env, GOTOOLCHAIN: "local" },
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
    if (step.cmd === "gofmt" && step.args[0] === "-l" && result.stdout.trim())
      return 1;
    writePrereqCache(step);
  }
  return 0;
}

/** @param {string} root */
export function versions(root) {
  const pkg = json(join(root, "package.json"));
  const nodeVersion = readFileSync(join(root, ".node-version"), "utf8").trim();
  const goVersion = readFileSync(join(root, ".go-version"), "utf8").trim();
  if (process.versions.node !== nodeVersion)
    throw new Error(
      `Node ${nodeVersion} required; found ${process.versions.node}`,
    );
  for (const [cmd, args, expected] of [
    ["go", ["env", "GOVERSION"], `go${goVersion}`],
    ["pnpm", ["--version"], pkg.packageManager.replace("pnpm@", "")],
  ]) {
    const result = spawnSync(cmd, args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GOTOOLCHAIN: "local" },
    });
    if (
      result.error ||
      result.status !== 0 ||
      result.stdout.trim() !== expected
    )
      throw new Error(
        `${cmd}: expected ${expected}; found ${result.stdout.trim()}; ${result.error ?? result.stderr}`,
      );
  }
  for (const [dependency, expected] of Object.entries(pkg.devDependencies)) {
    const installed = json(
      join(root, "node_modules", dependency, "package.json"),
    ).version;
    if (installed !== expected)
      throw new Error(
        `${dependency}: expected ${expected}; found ${installed}. Run pnpm install --frozen-lockfile.`,
      );
  }
  console.log(
    `Toolchain OK: Go ${goVersion}; Node ${nodeVersion}; ${pkg.packageManager}; TypeScript ${pkg.devDependencies.typescript}`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    versions(repository);
    const action = process.argv[2];
    if (action !== "versions") {
      if (action === "verify") {
        const phases = planPhases(repository, action);
        if (!phases.length) {
          console.log("No verifiable targets found.");
          process.exitCode = 2;
        } else {
          process.exitCode = await executePhases(phases);
        }
      } else {
        const result = plan(repository, action);
        if (result.reason) {
          console.log(result.reason);
          process.exitCode = 2;
        } else {
          const phases = planPhases(repository, action);
          process.exitCode = await executePhases(phases);
        }
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
