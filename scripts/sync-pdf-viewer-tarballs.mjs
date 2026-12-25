#!/usr/bin/env node
/**
 * Sync and verify the vendored @jacktea/pdf-viewer-core and
 * @jacktea/pdf-viewer-component compiled offline tarballs.
 *
 * Calls <pdf-viewer-repo>/scripts/pack-offline-tarballs.mjs --out-dir <tmp>
 * without modifying any source file or git state inside the external repo.
 *
 * Usage:
 *   node scripts/sync-pdf-viewer-tarballs.mjs [pdf-viewer-repo-path] [--no-install] [--build]
 *   node scripts/sync-pdf-viewer-tarballs.mjs --check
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
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_SOURCE_REPO = "/Users/xiaogang/github/jacktea/pdf-viewer";
const CORE_PACKAGE = "@jacktea/pdf-viewer-core";
const COMPONENT_PACKAGE = "@jacktea/pdf-viewer-component";
const REQUIRED_CORE_FILES = [
  "package.json",
  "dist/index.js",
  "dist/index.d.ts",
  "dist/pdf-tools-worker.js",
  "dist/pdf_tools_bg.wasm",
];
const REQUIRED_COMPONENT_FILES = [
  "package.json",
  "dist/index.es.js",
  "dist/index.d.ts",
  "dist/pdf.worker.min.mjs",
  "dist/cmaps/Adobe-GB1-UCS2.bcmap",
  "dist/standard_fonts/LiberationSans-Regular.ttf",
];
const REQUIRED_PDFJS_RUNTIME_FILES = [
  "build/pdf.worker.min.mjs",
  "cmaps/Adobe-GB1-UCS2.bcmap",
  "standard_fonts/LiberationSans-Regular.ttf",
  "wasm/openjpeg.wasm",
  "wasm/openjpeg_nowasm_fallback.js",
  "wasm/qcms_bg.wasm",
];

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vendorPackagesDir = join(repoRoot, "vendor", "packages");
const workspaceYamlPath = join(repoRoot, "pnpm-workspace.yaml");
const adminDir = join(repoRoot, "apps", "admin-web");
const adminPackageJsonPath = join(adminDir, "package.json");
const adminViteConfigPath = join(adminDir, "vite.config.ts");
const siteRendererPackageJsonPath = join(
  repoRoot,
  "apps",
  "site-renderer",
  "package.json",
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
  console.error(`[sync-pdf-viewer-tarballs] FAIL: ${message}`);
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

/**
 * @param {string} tarballPath
 * @param {string} expectedName
 * @param {string[]} requiredFiles
 */
function inspectTarball(tarballPath, expectedName, requiredFiles) {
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
  for (const required of requiredFiles) {
    if (!fileSet.has(required)) {
      fail(
        `Tarball ${tarballPath} missing required compiled file: ${required}`,
      );
    }
  }

  const pkgText = run(
    "tar",
    ["-xOzf", tarballPath, "package/package.json"],
    repoRoot,
    { capture: true },
  );
  if (pkgText.includes("workspace:")) {
    fail(
      `Tarball ${tarballPath} package.json still contains workspace: protocol`,
    );
  }
  const pkg = JSON.parse(pkgText);
  if (pkg.name !== expectedName) {
    fail(
      `Tarball package.json name mismatch: expected ${expectedName}, got ${pkg.name}`,
    );
  }

  const sha256 = createHash("sha256")
    .update(readFileSync(tarballPath))
    .digest("hex");
  const sizeBytes = statSync(tarballPath).size;

  return {
    name: expectedName,
    version: String(pkg.version),
    fileCount: normalizedFiles.length,
    sha256,
    sizeBytes,
    dependencies: pkg.dependencies ?? {},
  };
}

/**
 * @param {string} coreVersion
 * @param {string} componentVersion
 */
function checkWorkspaceBoundaries(coreVersion, componentVersion) {
  const coreTarballName = `jacktea-pdf-viewer-core-${coreVersion}.tgz`;
  const componentTarballName = `jacktea-pdf-viewer-component-${componentVersion}.tgz`;
  const expectedOverride = `file:./vendor/packages/${coreTarballName}`;
  const expectedCoreSpec = `file:../../vendor/packages/${coreTarballName}`;
  const expectedComponentSpec = `file:../../vendor/packages/${componentTarballName}`;

  const workspaceYaml = readFileSync(workspaceYamlPath, "utf8");
  const overrideRegex = new RegExp(
    `^\\s*["']?${CORE_PACKAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*:\\s*["']?${expectedOverride.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*$`,
    "m",
  );
  if (
    !/^overrides:\s*$/m.test(workspaceYaml) ||
    !overrideRegex.test(workspaceYaml)
  ) {
    fail(
      `pnpm-workspace.yaml overrides must pin "${CORE_PACKAGE}" to "${expectedOverride}"`,
    );
  }

  for (const pkgPath of [adminPackageJsonPath, siteRendererPackageJsonPath]) {
    const relPath = relative(repoRoot, pkgPath);
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (pkg.dependencies?.[CORE_PACKAGE] !== expectedCoreSpec) {
      fail(
        `${relPath} dependency ${CORE_PACKAGE} expected "${expectedCoreSpec}", got ${JSON.stringify(pkg.dependencies?.[CORE_PACKAGE])}`,
      );
    }
    if (pkg.dependencies?.[COMPONENT_PACKAGE] !== expectedComponentSpec) {
      fail(
        `${relPath} dependency ${COMPONENT_PACKAGE} expected "${expectedComponentSpec}", got ${JSON.stringify(pkg.dependencies?.[COMPONENT_PACKAGE])}`,
      );
    }
  }

  for (const scope of ["packages", "apps"]) {
    const scopeDir = join(repoRoot, scope);
    if (!existsSync(scopeDir)) continue;
    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (
        scope === "apps" &&
        (entry.name === "admin-web" || entry.name === "site-renderer")
      ) {
        continue;
      }
      const pkgPath = join(scopeDir, entry.name, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      for (const section of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        for (const forbidden of [CORE_PACKAGE, COMPONENT_PACKAGE]) {
          if (pkg[section]?.[forbidden]) {
            fail(
              `${relative(repoRoot, pkgPath)} must not depend on ${forbidden} (${section})`,
            );
          }
        }
      }
    }
  }

  const viteConfig = readFileSync(adminViteConfigPath, "utf8");
  const excludeBlock = viteConfig.match(/exclude\s*:\s*\[([\s\S]*?)\]/);
  if (
    !excludeBlock ||
    !excludeBlock[1].includes(CORE_PACKAGE) ||
    !excludeBlock[1].includes(COMPONENT_PACKAGE)
  ) {
    fail(
      `apps/admin-web/vite.config.ts must exclude both ${CORE_PACKAGE} and ${COMPONENT_PACKAGE} in optimizeDeps.exclude`,
    );
  }
  if (!viteConfig.includes('"viewer-pdf"')) {
    fail(
      'apps/admin-web/vite.config.ts must split pdf-viewer into lazy chunk "viewer-pdf"',
    );
  }

  /** @param {string} source @param {string} needle */
  const lineIndexOf = (source, needle) =>
    source
      .split("\n")
      .findIndex(
        (line) => !line.trimStart().startsWith("#") && line.includes(needle),
      );

  for (const dockerfilePath of [
    backendDockerfilePath,
    siteRendererDockerfilePath,
  ]) {
    if (!existsSync(dockerfilePath)) continue;
    const text = readFileSync(dockerfilePath, "utf8");
    const copyVendorLine = lineIndexOf(text, "COPY vendor ./vendor");
    const installLine = lineIndexOf(text, "pnpm install --frozen-lockfile");
    if (
      copyVendorLine === -1 ||
      installLine === -1 ||
      copyVendorLine > installLine
    ) {
      fail(
        `${relative(repoRoot, dockerfilePath)} must COPY vendor ./vendor before pnpm install --frozen-lockfile`,
      );
    }
  }
}

function verifyInstalledPackages() {
  for (const pkgName of [CORE_PACKAGE, COMPONENT_PACKAGE]) {
    const installedDir = join(adminDir, "node_modules", ...pkgName.split("/"));
    if (!existsSync(installedDir)) {
      fail(
        `Installed package missing at ${relative(repoRoot, installedDir)}; run pnpm install`,
      );
    }
    if (existsSync(join(installedDir, "src"))) {
      fail(
        `Installed package unexpectedly contains src/: ${relative(repoRoot, installedDir)}`,
      );
    }
  }

  const componentPkgPath = realpathSync(
    join(
      adminDir,
      "node_modules",
      ...COMPONENT_PACKAGE.split("/"),
      "package.json",
    ),
  );
  const componentRequire = createRequire(componentPkgPath);
  const pdfjsPkgPath = componentRequire.resolve("pdfjs-dist/package.json");
  const pdfjsDistDir = dirname(pdfjsPkgPath);
  for (const rel of REQUIRED_PDFJS_RUNTIME_FILES) {
    const full = join(pdfjsDistDir, rel);
    if (!existsSync(full) || statSync(full).size <= 0) {
      fail(`Installed pdfjs-dist missing required runtime asset: ${rel}`);
    }
  }

  const publicPdfjsDir = join(adminDir, "public", "pdfjs");
  if (existsSync(publicPdfjsDir)) {
    for (const rel of REQUIRED_PDFJS_RUNTIME_FILES.map((item) =>
      item.replace(/^build\//, ""),
    )) {
      const full = join(publicPdfjsDir, rel);
      if (!existsSync(full) || statSync(full).size <= 0) {
        fail(
          `apps/admin-web/public/pdfjs missing required runtime asset: ${rel}`,
        );
      }
    }
  }
}

function runCheck() {
  if (!existsSync(vendorPackagesDir)) {
    fail(`Missing vendor directory: ${relative(repoRoot, vendorPackagesDir)}`);
  }
  const coreTarballs = readdirSync(vendorPackagesDir)
    .filter(
      (name) =>
        name.startsWith("jacktea-pdf-viewer-core-") && name.endsWith(".tgz"),
    )
    .sort();
  const componentTarballs = readdirSync(vendorPackagesDir)
    .filter(
      (name) =>
        name.startsWith("jacktea-pdf-viewer-component-") &&
        name.endsWith(".tgz"),
    )
    .sort();
  if (coreTarballs.length !== 1) {
    fail(
      `Expected exactly 1 jacktea-pdf-viewer-core-*.tgz in vendor/packages/, found ${coreTarballs.length}: ${coreTarballs.join(", ")}`,
    );
  }
  if (componentTarballs.length !== 1) {
    fail(
      `Expected exactly 1 jacktea-pdf-viewer-component-*.tgz in vendor/packages/, found ${componentTarballs.length}: ${componentTarballs.join(", ")}`,
    );
  }

  const coreInfo = inspectTarball(
    join(vendorPackagesDir, coreTarballs[0]),
    CORE_PACKAGE,
    REQUIRED_CORE_FILES,
  );
  const componentInfo = inspectTarball(
    join(vendorPackagesDir, componentTarballs[0]),
    COMPONENT_PACKAGE,
    REQUIRED_COMPONENT_FILES,
  );
  const expectedCoreFile = `jacktea-pdf-viewer-core-${coreInfo.version}.tgz`;
  const expectedComponentFile = `jacktea-pdf-viewer-component-${componentInfo.version}.tgz`;
  if (coreTarballs[0] !== expectedCoreFile) {
    fail(
      `Core tarball filename ${coreTarballs[0]} does not match version ${coreInfo.version}`,
    );
  }
  if (componentTarballs[0] !== expectedComponentFile) {
    fail(
      `Component tarball filename ${componentTarballs[0]} does not match version ${componentInfo.version}`,
    );
  }
  if (componentInfo.dependencies?.[CORE_PACKAGE] !== coreInfo.version) {
    fail(
      `Component dependency ${CORE_PACKAGE} expected ${coreInfo.version}, got ${JSON.stringify(componentInfo.dependencies?.[CORE_PACKAGE])}`,
    );
  }

  checkWorkspaceBoundaries(coreInfo.version, componentInfo.version);
  verifyInstalledPackages();

  console.log(
    `[sync-pdf-viewer-tarballs] CHECK PASS: ${expectedCoreFile} (${coreInfo.sizeBytes}B, sha256=${coreInfo.sha256.slice(0, 12)}) + ${expectedComponentFile} (${componentInfo.sizeBytes}B, sha256=${componentInfo.sha256.slice(0, 12)})`,
  );
}

/**
 * @param {string} sourceRepoPath
 * @param {{ noInstall: boolean; build: boolean }} options
 */
function runSync(sourceRepoPath, options) {
  const sourceRepo = resolve(sourceRepoPath);
  const packScript = join(sourceRepo, "scripts", "pack-offline-tarballs.mjs");
  if (!existsSync(packScript)) {
    fail(`pack-offline-tarballs.mjs not found at ${packScript}`);
  }

  const workDir = mkdtempSync(join(tmpdir(), "docfabric-sync-pdf-viewer-"));
  try {
    const packArgs = [packScript, "--out-dir", workDir];
    if (!options.build) {
      packArgs.push("--skip-build");
    }
    console.log(
      `[sync-pdf-viewer-tarballs] packing from ${sourceRepo} (skipBuild=${!options.build})...`,
    );
    run(process.execPath, packArgs, sourceRepo);

    const corePacked = readdirSync(workDir).find(
      (name) =>
        name.startsWith("jacktea-pdf-viewer-core-") && name.endsWith(".tgz"),
    );
    const componentPacked = readdirSync(workDir).find(
      (name) =>
        name.startsWith("jacktea-pdf-viewer-component-") &&
        name.endsWith(".tgz"),
    );
    if (!corePacked || !componentPacked) {
      fail(`Expected both core and component tarballs in ${workDir}`);
    }

    const coreInfo = inspectTarball(
      join(workDir, corePacked),
      CORE_PACKAGE,
      REQUIRED_CORE_FILES,
    );
    const componentInfo = inspectTarball(
      join(workDir, componentPacked),
      COMPONENT_PACKAGE,
      REQUIRED_COMPONENT_FILES,
    );

    const targetCoreName = `jacktea-pdf-viewer-core-${coreInfo.version}.tgz`;
    const targetComponentName = `jacktea-pdf-viewer-component-${componentInfo.version}.tgz`;

    mkdirSync(vendorPackagesDir, { recursive: true });
    for (const existing of readdirSync(vendorPackagesDir)) {
      if (
        (existing.startsWith("jacktea-pdf-viewer-core-") &&
          existing !== targetCoreName) ||
        (existing.startsWith("jacktea-pdf-viewer-component-") &&
          existing !== targetComponentName)
      ) {
        if (existing.endsWith(".tgz")) {
          rmSync(join(vendorPackagesDir, existing));
        }
      }
    }
    copyFileSync(
      join(workDir, corePacked),
      join(vendorPackagesDir, targetCoreName),
    );
    copyFileSync(
      join(workDir, componentPacked),
      join(vendorPackagesDir, targetComponentName),
    );

    // Pin @jacktea/pdf-viewer-core in pnpm-workspace.yaml overrides (pnpm 12)
    // so the component's exact-version dependency resolves to the vendored
    // offline tarball.
    const overrideLine = `  "${CORE_PACKAGE}": "file:./vendor/packages/${targetCoreName}"`;
    let workspaceYaml = readFileSync(workspaceYamlPath, "utf8");
    const entryRegex = new RegExp(
      `^\\s*["']?${CORE_PACKAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*:.*$`,
      "m",
    );
    if (entryRegex.test(workspaceYaml)) {
      workspaceYaml = workspaceYaml.replace(entryRegex, overrideLine);
    } else if (/^overrides:\s*$/m.test(workspaceYaml)) {
      workspaceYaml = workspaceYaml.replace(
        /^overrides:\s*$/m,
        `overrides:\n${overrideLine}`,
      );
    } else {
      workspaceYaml = `${workspaceYaml.trimEnd()}\n\noverrides:\n${overrideLine}\n`;
    }
    writeFileSync(workspaceYamlPath, workspaceYaml);

    for (const pkgPath of [adminPackageJsonPath, siteRendererPackageJsonPath]) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      const nextDeps = { ...(pkg.dependencies ?? {}) };
      nextDeps[CORE_PACKAGE] = `file:../../vendor/packages/${targetCoreName}`;
      nextDeps[COMPONENT_PACKAGE] =
        `file:../../vendor/packages/${targetComponentName}`;
      pkg.dependencies = Object.fromEntries(
        Object.entries(nextDeps).sort(([a], [b]) => a.localeCompare(b, "en")),
      );
      writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    }

    if (!options.noInstall) {
      console.log("[sync-pdf-viewer-tarballs] running pnpm install...");
      run("pnpm", ["install"], repoRoot);
      run(
        process.execPath,
        [join(repoRoot, "scripts", "sync-pdfjs-runtime-assets.mjs")],
        repoRoot,
      );
      run(
        "pnpm",
        [
          "exec",
          "prettier",
          "--write",
          "pnpm-workspace.yaml",
          "apps/admin-web/package.json",
          "pnpm-lock.yaml",
        ],
        repoRoot,
      );
      verifyInstalledPackages();
    }

    console.log(
      `[sync-pdf-viewer-tarballs] SYNC PASS: vendor/packages/${targetCoreName} (${coreInfo.sizeBytes}B, sha256=${coreInfo.sha256.slice(0, 12)}) + vendor/packages/${targetComponentName} (${componentInfo.sizeBytes}B, sha256=${componentInfo.sha256.slice(0, 12)})`,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const isCheck = args.includes("--check");
const noInstall = args.includes("--no-install");
const build = args.includes("--build");
const positional = args.filter((arg) => !arg.startsWith("--"));

if (isCheck) {
  runCheck();
} else {
  const sourceRepo =
    positional[0] ?? process.env.PDF_VIEWER_REPO ?? DEFAULT_SOURCE_REPO;
  runSync(sourceRepo, { noInstall, build });
}
