import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { documentLinkBindingFixture } from "./publication-contract.mjs";
import { publicationFixtureFiles } from "./publication-fixture.mjs";
import { loadMigrations } from "./db-migrate.mjs";
import { openapiFiles } from "./openapi-contract.mjs";
import { coreEventFiles } from "./core-events-contract.mjs";
import {
  searchProjectionFiles,
  searchProjectionFixtureFiles,
} from "./search-projection-contract.mjs";
import {
  inputs as codegenInputs,
  outputs as codegenOutputs,
} from "./api-codegen.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// P3-T017 cross-site contracts are versioned separately from the V1 inputs.
// Ownership is explicit: every file must exist and the strict validator runs.
export const crossSiteContractFiles = [
  "packages/kdoc-schema/schema-v2.json",
  "packages/publication-schema/candidate-v2.schema.json",
  "packages/publication-schema/reader-v2.schema.json",
  "packages/publication-schema/faq-payload-v2.schema.json",
  "packages/publication-schema/handoff-v1.schema.json",
  "packages/publication-schema/fixtures/cross-site-v2/candidate.json",
  "packages/publication-schema/fixtures/cross-site-v2/reader.json",
  "packages/publication-schema/fixtures/cross-site-v2/faq.json",
  "packages/publication-schema/fixtures/cross-site-v2/resource-text.json",
  "scripts/cross-site-kdoc.mjs",
  "scripts/cross-site-publication.mjs",
  "scripts/cross-site-publication.test.mjs",
];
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
      "backend/internal/kdoc/migration.go",
      "backend/cmd/kdocmigrate/main.go",
    ];
    const publicationFiles = [
      "packages/publication-schema/schema.json",
      "packages/publication-schema/examples/valid.json",
      "packages/publication-schema/examples/fallback.json",
      "packages/publication-schema/examples/invalid.json",
      "packages/publication-schema/examples/invalid-reference.json",
      "packages/publication-schema/faq-payload.schema.json",
      "packages/publication-schema/examples/faq-payload.json",
      "packages/publication-schema/api-payload.schema.json",
      "packages/publication-schema/examples/api-payload.json",
      "scripts/publication-contract.mjs",
      "scripts/faq-payload-contract.mjs",
      "scripts/api-payload-contract.mjs",
      "scripts/publication-fixture.mjs",
      documentLinkBindingFixture,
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
    const hasOpenAPI =
      contractFiles.some((p) => relative(root, p).startsWith("api/")) ||
      existsSync(join(root, "scripts/openapi-contract.mjs"));
    const unowned = contractFiles.filter(
      (p) =>
        ![
          ...kdocFiles,
          ...publicationFiles,
          ...crossSiteContractFiles,
          ...searchProjectionFiles,
          ...searchProjectionFixtureFiles,
          ...openapiFiles,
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
      const hasCrossSite = crossSiteContractFiles.some((path) =>
        existsSync(join(root, path)),
      );
      if (hasCrossSite) {
        for (const path of crossSiteContractFiles)
          if (!existsSync(join(root, path)))
            throw new Error(`Missing cross-site validation input: ${path}`);
        add("node", [join(root, "scripts/cross-site-publication.test.mjs")]);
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
      if (hasOpenAPI) {
        for (const path of openapiFiles)
          if (!existsSync(join(root, path)))
            throw new Error(`Missing OpenAPI validation input: ${path}`);
        add("node", [join(root, "scripts/openapi-contract.mjs")]);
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
  if (!["lint", "format", "test", "build"].includes(action))
    throw new Error(`Unknown action: ${action}`);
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
  const goFiles = files(join(root, "backend")).filter((p) => p.endsWith(".go"));
  if (goFiles.length) {
    const modules = files(join(root, "backend")).filter((p) =>
      p.endsWith("/go.mod"),
    );
    if (!modules.length) throw new Error("Go source without go.mod");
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

/** @param {{cmd: string, args: string[], cwd: string}[]} steps */
export function execute(steps) {
  for (const step of steps) {
    console.log(`RUN ${step.cmd} ${step.args.join(" ")} (cwd=${step.cwd})`);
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
      const result = plan(repository, action);
      if (result.reason) {
        console.log(result.reason);
        process.exitCode = 2;
      } else process.exitCode = execute(result.steps);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
