#!/usr/bin/env node
/**
 * Sync and verify the vendored @drawing-board/designer compiled tarball.
 *
 * Usage:
 *   node scripts/sync-drawing-board-tarball.mjs [drawing-board-repo-path] [--no-install]
 *   node scripts/sync-drawing-board-tarball.mjs --check
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_SOURCE_REPO = "/Users/xiaogang/github/jacktea/drawing-board";
const PACKAGE_NAME = "@drawing-board/designer";
const REQUIRED_TARBALL_FILES = [
  "package.json",
  "dist/designer.js",
  "dist/svg.js",
  "dist/v2-layout.js",
  "dist/index.d.ts",
  "dist/svg.d.ts",
  "dist/v2-layout.d.ts",
];
const REQUIRED_WORKER_PREFIXES = [
  "dist/assets/flow-product-worker-",
  "dist/assets/legacy-product-worker-",
  "dist/assets/sequence-product-worker-",
  "dist/assets/tiered-product-worker-",
  "dist/assets/worker-entry-",
];

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vendorPackagesDir = join(repoRoot, "vendor", "packages");
const adminPackageJsonPath = join(
  repoRoot,
  "apps",
  "admin-web",
  "package.json",
);
const adminViteConfigPath = join(
  repoRoot,
  "apps",
  "admin-web",
  "vite.config.ts",
);
const backendDockerfilePath = join(
  repoRoot,
  "deploy",
  "docker",
  "backend.Dockerfile",
);
const siteRendererDockerfilePath = join(
  repoRoot,
  "deploy",
  "docker",
  "site-renderer.Dockerfile",
);

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`[sync-drawing-board-tarball] FAIL: ${message}`);
  process.exit(1);
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {{ capture?: boolean }} [options]
 */
function run(command, args, cwd, options = {}) {
  const capture = options.capture ?? false;
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: capture ? "pipe" : "inherit",
  });
  if (result.error) {
    fail(`${command} ${args.join(" ")} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const details = capture
      ? `\n${result.stdout ?? ""}\n${result.stderr ?? ""}`
      : "";
    fail(
      `${command} ${args.join(" ")} exited with status ${result.status}${details}`,
    );
  }
  return result.stdout ?? "";
}

/** @param {string} tarballPath */
function inspectTarball(tarballPath) {
  if (!existsSync(tarballPath)) {
    fail(`Tarball not found: ${tarballPath}`);
  }
  const listing = run("tar", ["-tzf", tarballPath], repoRoot, {
    capture: true,
  });
  const rawEntries = listing
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (rawEntries.length === 0) {
    fail(`Tarball is empty: ${tarballPath}`);
  }

  const normalizedFiles = [];
  for (const raw of rawEntries) {
    if (raw.endsWith("/")) continue;
    const stripped = raw.replace(/^\.\//, "").replace(/^package\//, "");
    if (!stripped) continue;

    if (
      stripped === "src" ||
      stripped.startsWith("src/") ||
      stripped.includes("/src/")
    ) {
      fail(`Tarball contains forbidden source path: ${raw}`);
    }
    if (
      stripped.endsWith(".ts") &&
      !stripped.endsWith(".d.ts") &&
      !stripped.endsWith(".d.mts") &&
      !stripped.endsWith(".d.cts")
    ) {
      fail(`Tarball contains raw TypeScript source file: ${raw}`);
    }
    if (
      stripped !== "package.json" &&
      stripped !== "README.md" &&
      !stripped.startsWith("dist/")
    ) {
      fail(
        `Tarball contains unexpected file outside dist/, package.json, and README.md: ${raw}`,
      );
    }
    normalizedFiles.push(stripped);
  }

  const fileSet = new Set(normalizedFiles);
  for (const required of REQUIRED_TARBALL_FILES) {
    if (!fileSet.has(required)) {
      fail(`Tarball missing required compiled file: ${required}`);
    }
  }
  for (const workerPrefix of REQUIRED_WORKER_PREFIXES) {
    const found = normalizedFiles.some(
      (entry) => entry.startsWith(workerPrefix) && entry.endsWith(".js"),
    );
    if (!found) {
      fail(
        `Tarball missing DedicatedWorker bundle matching ${workerPrefix}*.js`,
      );
    }
  }

  const pkgText = run(
    "tar",
    ["-xOzf", tarballPath, "package/package.json"],
    repoRoot,
    { capture: true },
  );
  const pkg = JSON.parse(pkgText);
  if (pkg.name !== PACKAGE_NAME) {
    fail(
      `Tarball package.json name mismatch: expected ${PACKAGE_NAME}, got ${pkg.name}`,
    );
  }

  const sha256 = createHash("sha256")
    .update(readFileSync(tarballPath))
    .digest("hex");
  const sizeBytes = statSync(tarballPath).size;

  return {
    version: String(pkg.version),
    fileCount: normalizedFiles.length,
    workerFiles: normalizedFiles.filter(
      (entry) =>
        entry.startsWith("dist/assets/") &&
        (entry.includes("worker") || entry.includes("Worker")) &&
        entry.endsWith(".js"),
    ),
    sha256,
    sizeBytes,
  };
}

/** @param {string} expectedVersion */
function checkWorkspaceBoundaries(expectedVersion) {
  const expectedSpec = `file:../../vendor/packages/drawing-board-designer-${expectedVersion}.tgz`;
  const adminPkg = JSON.parse(readFileSync(adminPackageJsonPath, "utf8"));
  const actualSpec = adminPkg.dependencies?.[PACKAGE_NAME];
  if (actualSpec !== expectedSpec) {
    fail(
      `apps/admin-web/package.json dependency ${PACKAGE_NAME} expected "${expectedSpec}", got ${JSON.stringify(actualSpec)}`,
    );
  }

  for (const scope of ["packages", "apps"]) {
    const scopeDir = join(repoRoot, scope);
    if (!existsSync(scopeDir)) continue;
    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (scope === "apps" && entry.name === "admin-web") continue;
      const pkgPath = join(scopeDir, entry.name, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      for (const section of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        if (pkg[section]?.[PACKAGE_NAME]) {
          fail(
            `${relative(repoRoot, pkgPath)} must not depend on ${PACKAGE_NAME} (${section})`,
          );
        }
      }
    }
  }

  const viteConfig = readFileSync(adminViteConfigPath, "utf8");
  if (
    !/optimizeDeps\s*:/.test(viteConfig) ||
    !viteConfig.includes(PACKAGE_NAME)
  ) {
    fail(
      `apps/admin-web/vite.config.ts must exclude ${PACKAGE_NAME} in optimizeDeps`,
    );
  }

  // The install step may carry BuildKit cache mounts, so locate the pnpm
  // invocation itself rather than requiring a literal "RUN pnpm install" line.
  // Only non-comment lines count: the vendor comment legitimately mentions the
  // install command before the COPY it describes.
  /**
   * @param {string} source
   * @param {string} needle
   * @returns {number}
   */
  const lineIndexOf = (source, needle) =>
    source
      .split("\n")
      .findIndex(
        (line) => !line.trimStart().startsWith("#") && line.includes(needle),
      );
  const backendDockerfile = readFileSync(backendDockerfilePath, "utf8");
  const copyVendorLine = lineIndexOf(backendDockerfile, "COPY vendor ./vendor");
  const installLine = lineIndexOf(
    backendDockerfile,
    "pnpm install --frozen-lockfile",
  );
  if (
    copyVendorLine === -1 ||
    installLine === -1 ||
    copyVendorLine > installLine
  ) {
    fail(
      "deploy/docker/backend.Dockerfile must COPY vendor ./vendor before pnpm install --frozen-lockfile",
    );
  }

  // The workspace lockfile pins the vendored tarball, so every pnpm
  // workspace-consuming image needs it present before install. The renderer
  // still never imports or ships @drawing-board/designer.
  if (existsSync(siteRendererDockerfilePath)) {
    const siteDockerfile = readFileSync(siteRendererDockerfilePath, "utf8");
    const siteCopyLine = lineIndexOf(siteDockerfile, "COPY vendor ./vendor");
    const siteInstallLine = lineIndexOf(
      siteDockerfile,
      "pnpm install --frozen-lockfile",
    );
    if (
      siteCopyLine === -1 ||
      siteInstallLine === -1 ||
      siteCopyLine > siteInstallLine
    ) {
      fail(
        "deploy/docker/site-renderer.Dockerfile must COPY vendor ./vendor before pnpm install --frozen-lockfile (the workspace lockfile pins the vendored tarball)",
      );
    }
  }
}

async function verifyInstalledExports() {
  const adminDir = join(repoRoot, "apps", "admin-web");
  const installedDir = join(
    adminDir,
    "node_modules",
    "@drawing-board",
    "designer",
  );
  if (!existsSync(installedDir)) {
    fail(
      `Installed package missing at ${relative(repoRoot, installedDir)}; run pnpm install`,
    );
  }
  if (existsSync(join(installedDir, "src"))) {
    fail(
      `Installed package unexpectedly contains src/ directory: ${relative(repoRoot, installedDir)}`,
    );
  }

  const checkScript = `
    import assert from "node:assert/strict";
    const svgMod = await import("@drawing-board/designer/svg");
    assert.equal(typeof svgMod.viewSchemaToSvg, "function");
    const schema = {
      schemaVersion: 1,
      settings: { background: "#ffffff", grid: { visible: true, size: 10, color: "#e5e7eb", snap: false } },
      elements: [],
      edges: [],
    };
    const svg = svgMod.viewSchemaToSvg(schema);
    assert.ok(typeof svg === "string" && svg.includes("<svg") && svg.includes("</svg>"));
    const rootMod = await import("@drawing-board/designer");
    assert.equal(typeof rootMod.prepareViewSchema, "function");
    assert.equal(typeof rootMod.createEmptyViewSchema, "function");
    assert.equal(rootMod.prepareViewSchema(schema)?.ok, true);
    const v2LayoutPath = import.meta.resolve("@drawing-board/designer/v2-layout");
    assert.ok(v2LayoutPath.endsWith("/dist/v2-layout.js"));
  `;
  run(process.execPath, ["--input-type=module", "-e", checkScript], adminDir, {
    capture: true,
  });
}

async function runCheck() {
  if (!existsSync(vendorPackagesDir)) {
    fail(`Missing vendor directory: ${relative(repoRoot, vendorPackagesDir)}`);
  }
  const tarballs = readdirSync(vendorPackagesDir)
    .filter(
      (name) =>
        name.startsWith("drawing-board-designer-") && name.endsWith(".tgz"),
    )
    .sort();
  if (tarballs.length !== 1) {
    fail(
      `Expected exactly 1 drawing-board-designer-*.tgz in vendor/packages/, found ${tarballs.length}: ${tarballs.join(", ")}`,
    );
  }
  const tarballPath = join(vendorPackagesDir, tarballs[0]);
  const info = inspectTarball(tarballPath);
  const expectedFilename = `drawing-board-designer-${info.version}.tgz`;
  if (tarballs[0] !== expectedFilename) {
    fail(
      `Tarball filename ${tarballs[0]} does not match package version ${info.version}`,
    );
  }
  checkWorkspaceBoundaries(info.version);
  await verifyInstalledExports();
  console.log(
    `[sync-drawing-board-tarball] CHECK PASS: ${expectedFilename} (${info.sizeBytes} bytes, ${info.fileCount} files, ${info.workerFiles.length} workers, sha256=${info.sha256.slice(0, 12)})`,
  );
}

/** @param {string} sourceRepoPath @param {{ noInstall: boolean }} options */
async function runSync(sourceRepoPath, options) {
  const sourceRepo = resolve(sourceRepoPath);
  const sourcePkgPath = join(
    sourceRepo,
    "packages",
    "designer",
    "package.json",
  );
  if (!existsSync(sourcePkgPath)) {
    fail(
      `Source @drawing-board/designer package.json not found at ${sourcePkgPath}`,
    );
  }

  console.log(
    `[sync-drawing-board-tarball] building ${PACKAGE_NAME} in ${sourceRepo}...`,
  );
  run("pnpm", ["--filter", PACKAGE_NAME, "build"], sourceRepo);

  const workDir = mkdtempSync(join(tmpdir(), "docfabric-sync-drawing-board-"));
  try {
    console.log(`[sync-drawing-board-tarball] packing ${PACKAGE_NAME}...`);
    run(
      "pnpm",
      ["--filter", PACKAGE_NAME, "pack", "--pack-destination", workDir],
      sourceRepo,
    );
    const packedName = readdirSync(workDir).find((name) =>
      name.endsWith(".tgz"),
    );
    if (!packedName) {
      fail("pnpm pack did not produce a .tgz archive");
    }
    const packedPath = join(workDir, packedName);
    const info = inspectTarball(packedPath);
    const targetName = `drawing-board-designer-${info.version}.tgz`;
    const targetPath = join(vendorPackagesDir, targetName);

    mkdirSync(vendorPackagesDir, { recursive: true });
    for (const existing of readdirSync(vendorPackagesDir)) {
      if (
        existing.startsWith("drawing-board-designer-") &&
        existing.endsWith(".tgz") &&
        existing !== targetName
      ) {
        rmSync(join(vendorPackagesDir, existing));
      }
    }
    copyFileSync(packedPath, targetPath);

    const adminPkg = JSON.parse(readFileSync(adminPackageJsonPath, "utf8"));
    const nextDeps = { ...(adminPkg.dependencies ?? {}) };
    nextDeps[PACKAGE_NAME] = `file:../../vendor/packages/${targetName}`;
    adminPkg.dependencies = Object.fromEntries(
      Object.entries(nextDeps).sort(([a], [b]) => a.localeCompare(b, "en")),
    );
    writeFileSync(
      adminPackageJsonPath,
      `${JSON.stringify(adminPkg, null, 2)}\n`,
    );

    if (!options.noInstall) {
      console.log("[sync-drawing-board-tarball] running pnpm install...");
      run("pnpm", ["install"], repoRoot);
      run(
        "pnpm",
        [
          "exec",
          "prettier",
          "--write",
          "apps/admin-web/package.json",
          "pnpm-lock.yaml",
        ],
        repoRoot,
      );
      await verifyInstalledExports();
    }

    console.log(
      `[sync-drawing-board-tarball] SYNC PASS: vendor/packages/${targetName} (${info.sizeBytes} bytes, ${info.fileCount} files, ${info.workerFiles.length} workers, sha256=${info.sha256})`,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const isCheck = args.includes("--check");
const noInstall = args.includes("--no-install");
const positional = args.filter((arg) => !arg.startsWith("--"));

if (isCheck) {
  await runCheck();
} else {
  const sourceRepo =
    positional[0] ?? process.env.DRAWING_BOARD_REPO ?? DEFAULT_SOURCE_REPO;
  await runSync(sourceRepo, { noInstall });
}
