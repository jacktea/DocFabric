// Runtime dependency tooling for the docfabric-site-renderer image.
//
// `prune` walks the static ESM import graph of the built server entry with
// es-module-lexer and keeps only the packages under node_modules/.pnpm that it
// can reach. Everything else (the browser-only mermaid tree, build-time
// tooling pulled in by astro's dependency list, source maps and type
// declarations) is removed from the deployed node_modules. Astro 7/Vite 8 uses
// Rolldown instead of esbuild, so the deployed tree no longer ships esbuild.
//
// `smoke` starts the pruned tree the same way the container does and asserts
// the health endpoint answers before the image build succeeds.
//
// Known blind spot: modules loaded through runtime-computed paths are invisible
// to the static graph. `--keep <package>` forces an extra package to stay.
import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPORT_FILE = ".docfabric-runtime-deps.json";
const NON_RUNTIME_FILE = /(?:\.map|\.d\.ts|\.d\.mts|\.d\.cts)$/;

/**
 * Extract the pnpm store directory name (e.g. `astro@5.4.2_patch`) from an
 * absolute path inside `node_modules/.pnpm/`. Returns null for paths outside
 * the pnpm store.
 * @param {string} path
 * @returns {string | null}
 */
export function pnpmDirNameFromPath(path) {
  const marker = `${sep}.pnpm${sep}`;
  const index = path.indexOf(marker);
  if (index < 0) return null;
  const rest = path.slice(index + marker.length);
  const end = rest.indexOf(sep);
  return end > 0 ? rest.slice(0, end) : null;
}

/**
 * Turn a pnpm store directory name into the package name it contains.
 * `@astrojs+node@9.0.0_astro@5.4.2` -> `@astrojs/node`, `kleur@4.1.5` -> `kleur`.
 * @param {string} dirName
 * @returns {string | null}
 */
export function packageNameFromPnpmDir(dirName) {
  const match = /^(@[^@/]+\+[^@/]+|[^@/]+)@/.exec(dirName);
  if (!match) return null;
  return match[1].includes("+") ? match[1].replace("+", "/") : match[1];
}

/**
 * Collect the pnpm store directories reachable from the static graph inputs, plus
 * the absolute paths of those inputs so real (non-symlinked) workspace copies
 * can be matched as well.
 * @param {Iterable<string>} inputs
 * @param {{ appDir: string }} options
 * @returns {{ keepDirs: Set<string>, reachable: string[] }}
 */
export function selectReachablePackages(inputs, { appDir }) {
  const keepDirs = new Set();
  const reachable = [];
  for (const input of inputs) {
    const absolute = resolve(appDir, input);
    reachable.push(absolute);
    const dirName = pnpmDirNameFromPath(absolute);
    if (dirName) keepDirs.add(dirName);
  }
  return { keepDirs, reachable };
}

/**
 * @param {string} path
 * @returns {number}
 */
function bytesOfFile(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * Sum the sizes of the regular files below `dir`, skipping symbolic links so
 * nothing is counted twice through pnpm's link farm.
 * @param {string} dir
 * @returns {number}
 */
export function directoryBytes(dir) {
  let total = 0;
  /** @type {string[]} */
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    if (!current) continue;
    /** @type {import("node:fs").Dirent[]} */
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(child);
      else total += bytesOfFile(child);
    }
  }
  return total;
}

/**
 * @param {string} pnpmDir
 * @param {Set<string>} keepDirs
 * @returns {{ kept: Set<string>, dropped: string[] }}
 */
function resolveKeptDirs(pnpmDir, keepDirs) {
  const kept = new Set();
  const dropped = [];
  for (const entry of readdirSync(pnpmDir, { withFileTypes: true })) {
    // `.pnpm/node_modules` is the hidden hoist directory, not a store package.
    if (
      !entry.isDirectory() ||
      entry.name === "node_modules" ||
      entry.name.startsWith(".")
    ) {
      continue;
    }
    if (keepDirs.has(entry.name)) kept.add(entry.name);
    else dropped.push(entry.name);
  }
  return { kept, dropped };
}

/**
 * Remove every `*.map` and declaration file below `dir`. Symbolic links are
 * not followed, and LICENSE / README files are kept.
 * @param {string} dir
 * @param {{ dryRun?: boolean }} [options]
 * @returns {{ files: number, bytes: number }}
 */
export function stripNonRuntimeFiles(dir, { dryRun = false } = {}) {
  let files = 0;
  let bytes = 0;
  /** @type {string[]} */
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    if (!current) continue;
    /** @type {import("node:fs").Dirent[]} */
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(child);
        continue;
      }
      if (!NON_RUNTIME_FILE.test(entry.name)) continue;
      files += 1;
      bytes += bytesOfFile(child);
      if (!dryRun) unlinkSync(child);
    }
  }
  return { files, bytes };
}

/**
 * Drop every pnpm store package that is not reachable, along with top-level
 * links and injected workspace copies whose targets are gone, and with stale
 * links inside the hidden `.pnpm/node_modules` hoist directory.
 * @param {string} nodeModulesDir
 * @param {{
 *   keepDirs: Set<string>,
 *   reachable: string[],
 *   extraKeep?: string[],
 *   dryRun?: boolean,
 * }} options
 * @returns {{
 *   keptDirs: string[],
 *   removedDirs: string[],
 *   removedBytes: number,
 *   removedTopLevel: string[],
 *   removedHoistedLinks: string[],
 *   strippedFiles: number,
 *   strippedBytes: number,
 *   keptBytes: number,
 * }}
 */
export function pruneNodeModules(
  nodeModulesDir,
  { keepDirs, reachable, extraKeep = [], dryRun = false },
) {
  const pnpmDir = join(nodeModulesDir, ".pnpm");
  const extra = new Set(extraKeep);
  const { kept, dropped } = resolveKeptDirs(pnpmDir, keepDirs);

  let removedBytes = 0;
  for (const dir of dropped) {
    const full = join(pnpmDir, dir);
    const name = packageNameFromPnpmDir(dir);
    if (name && extra.has(name)) {
      kept.add(dir);
      continue;
    }
    removedBytes += directoryBytes(full);
    if (!dryRun) rmSync(full, { recursive: true, force: true });
  }

  let strippedFiles = 0;
  let strippedBytes = 0;
  for (const dir of kept) {
    const stripped = stripNonRuntimeFiles(join(pnpmDir, dir), { dryRun });
    strippedFiles += stripped.files;
    strippedBytes += stripped.bytes;
  }

  /** @type {string[]} */
  const removedTopLevel = [];
  for (const entry of readdirSync(nodeModulesDir)) {
    if (entry === ".pnpm" || entry.startsWith(".")) continue;
    const full = join(nodeModulesDir, entry);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      let target = null;
      try {
        target = realpathSync(full);
      } catch {
        target = null;
      }
      const dirName = target ? pnpmDirNameFromPath(target) : null;
      if (!dirName || !kept.has(dirName)) {
        removedTopLevel.push(entry);
        if (!dryRun) unlinkSync(full);
      }
      continue;
    }
    if (!stat.isDirectory()) continue;
    if (entry.startsWith("@")) {
      for (const child of readdirSync(full)) {
        const childPath = join(full, child);
        const childStat = lstatSync(childPath);
        if (childStat.isSymbolicLink()) {
          let target = null;
          try {
            target = realpathSync(childPath);
          } catch {
            target = null;
          }
          const dirName = target ? pnpmDirNameFromPath(target) : null;
          if (!dirName || !kept.has(dirName)) {
            removedTopLevel.push(`${entry}/${child}`);
            if (!dryRun) unlinkSync(childPath);
          }
          continue;
        }
        if (!childStat.isDirectory()) continue;
        const belongs = reachable.some(
          (candidate) =>
            candidate === childPath ||
            candidate.startsWith(`${childPath}${sep}`),
        );
        if (!belongs) {
          removedTopLevel.push(`${entry}/${child}`);
          if (!dryRun) rmSync(childPath, { recursive: true, force: true });
        }
      }
      if (!dryRun && readdirSync(full).length === 0) rmdirSync(full);
      continue;
    }
    const belongs = reachable.some(
      (candidate) =>
        candidate === full || candidate.startsWith(`${full}${sep}`),
    );
    if (!belongs) {
      removedTopLevel.push(entry);
      if (!dryRun) rmSync(full, { recursive: true, force: true });
    }
  }

  /** @type {string[]} */
  const removedHoistedLinks = [];
  const hoisted = join(pnpmDir, "node_modules");
  if (existsSync(hoisted)) {
    /** @param {string} parent @param {string} prefix */
    const cleanHoisted = (parent, prefix) => {
      for (const child of readdirSync(parent)) {
        const childPath = join(parent, child);
        const childStat = lstatSync(childPath);
        const label = prefix ? `${prefix}/${child}` : child;
        if (childStat.isSymbolicLink()) {
          let target = null;
          try {
            target = realpathSync(childPath);
          } catch {
            target = null;
          }
          const dirName = target ? pnpmDirNameFromPath(target) : null;
          if (!dirName || !kept.has(dirName)) {
            removedHoistedLinks.push(label);
            if (!dryRun) unlinkSync(childPath);
          }
          continue;
        }
        if (childStat.isDirectory() && child.startsWith("@")) {
          cleanHoisted(childPath, label);
          if (!dryRun && readdirSync(childPath).length === 0)
            rmdirSync(childPath);
        }
      }
    };
    cleanHoisted(hoisted, "");
  }

  let keptBytes = 0;
  for (const dir of kept) keptBytes += directoryBytes(join(pnpmDir, dir));

  return {
    keptDirs: [...kept].sort(),
    removedDirs: dropped.filter((dir) => !kept.has(dir)).sort(),
    removedBytes,
    removedTopLevel: removedTopLevel.sort(),
    removedHoistedLinks: removedHoistedLinks.sort(),
    strippedFiles,
    strippedBytes,
    keptBytes,
  };
}

/**
 * Load es-module-lexer from the deployed pnpm store without relying on a
 * top-level hoist. It is a production dependency of Astro 7 and therefore
 * present in the deploy tree; unlike esbuild it does not need a bundler.
 * @param {string} nodeModulesDir
 */
function loadEsModuleLexer(nodeModulesDir) {
  const pnpmDir = join(nodeModulesDir, ".pnpm");
  const candidates = readdirSync(pnpmDir).filter((name) =>
    name.startsWith("es-module-lexer@"),
  );
  for (const candidate of candidates) {
    const manifest = join(
      pnpmDir,
      candidate,
      "node_modules",
      "es-module-lexer",
      "package.json",
    );
    if (!existsSync(manifest)) continue;
    const require = createRequire(manifest);
    return /** @type {{ init: Promise<void>, parse: (source: string) => [Array<{ specifier?: string, n?: string }>] }} */ (
      require("es-module-lexer")
    );
  }
  throw new Error(`es-module-lexer was not found under ${pnpmDir}`);
}

/** @param {string} name @returns {boolean} */
function isPackageSpecifier(name) {
  return (
    name.length > 0 &&
    !name.startsWith(".") &&
    !name.startsWith("/") &&
    !name.startsWith("#") &&
    !name.startsWith("node:") &&
    !name.startsWith("astro:") &&
    !name.startsWith("virtual:") &&
    !isBuiltin(name)
  );
}

/** @param {string} name @returns {string} */
function packageNameOfSpecifier(name) {
  const parts = name.split("/");
  return name.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * Find every pnpm store directory that contains one package name.
 * @param {string} nodeModulesDir
 * @param {string} packageName
 * @returns {string[]}
 */
function storeDirsForPackage(nodeModulesDir, packageName) {
  const pnpmDir = join(nodeModulesDir, ".pnpm");
  const matches = [];
  for (const entry of readdirSync(pnpmDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules") continue;
    const name = packageNameFromPnpmDir(entry.name);
    if (name === packageName) matches.push(join(pnpmDir, entry.name));
  }
  return matches;
}

/**
 * Build the static ESM module graph of the server bundle. Every resolved file
 * is added to the input list; a bare package that cannot be resolved through
 * Node's exports map is kept conservatively with its package dependency
 * closure so a conditional export can never silently drop a runtime package.
 * @param {string} appDir
 * @param {{ externals?: string[] }} [options]
 * @returns {Promise<string[]>}
 */
export async function analyzeServerBundle(appDir, { externals = [] } = {}) {
  const nodeModulesDir = join(appDir, "node_modules");
  const serverDir = join(appDir, "dist", "server");
  const entry = join(serverDir, "entry.mjs");
  if (!existsSync(entry)) {
    throw new Error(`server entry not found: ${entry}`);
  }
  const lexer = loadEsModuleLexer(nodeModulesDir);
  await lexer.init;

  const visited = new Set();
  const inputs = [];
  const unresolved = new Set();
  const conservativelyKept = new Set();
  /** @param {string} specifier @returns {boolean} */
  const isExternal = (specifier) =>
    externals.some(
      (name) => specifier === name || specifier.startsWith(`${name}/`),
    );

  /** @param {string} file */
  const walk = async (file) => {
    const real = realpathSync(file);
    if (visited.has(real)) return;
    visited.add(real);
    inputs.push(real);
    if (!/\.(?:mjs|cjs|js)$/.test(real)) return;
    const source = readFileSync(real, "utf8");
    for (const item of lexer.parse(source)[0]) {
      // es-module-lexer 3.x renamed `n` to `specifier`; keep both for the
      // Astro 5-era version that may still appear in an older deploy tree.
      const specifier = item.specifier ?? item.n;
      if (!specifier || isExternal(specifier)) continue;
      if (!isPackageSpecifier(specifier)) {
        if (!specifier.startsWith(".")) continue;
        const candidate = resolve(dirname(real), specifier);
        if (existsSync(candidate)) await walk(candidate);
        continue;
      }
      let resolved = null;
      try {
        resolved = createRequire(real).resolve(specifier);
      } catch {
        // Conditional exports may expose only an `import` condition. Keep the
        // package and its dependency closure rather than dropping it.
      }
      if (resolved) {
        await walk(resolved);
        continue;
      }
      const packageName = packageNameOfSpecifier(specifier);
      unresolved.add(specifier);
      conservativelyKept.add(packageName);
      for (const dir of storeDirsForPackage(nodeModulesDir, packageName)) {
        const manifestPath = join(
          dir,
          "node_modules",
          packageName,
          "package.json",
        );
        const realManifest = existsSync(manifestPath)
          ? realpathSync(manifestPath)
          : null;
        if (realManifest && !visited.has(realManifest)) {
          visited.add(realManifest);
          inputs.push(realManifest);
        }
      }
    }
  };

  // Seed every emitted server file: dynamic chunks and virtual modules are
  // already linked by relative imports, so this also covers conditional/dynamic
  // branches that an entry-only walk could miss.
  /** @param {string} dir */
  const seed = async (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await seed(full);
      else if (/\.(?:mjs|cjs|js)$/.test(entry.name)) await walk(full);
    }
  };
  await seed(serverDir);

  // Follow package.json dependencies for the conservative package set. This
  // only runs for specifiers Node could not resolve, so the normal path stays
  // an exact file graph.
  const queue = [...conservativelyKept];
  while (queue.length) {
    const packageName = queue.shift();
    for (const dir of storeDirsForPackage(nodeModulesDir, packageName)) {
      const manifestPath = join(
        dir,
        "node_modules",
        packageName,
        "package.json",
      );
      if (!existsSync(manifestPath)) continue;
      if (visited.has(manifestPath)) continue;
      visited.add(manifestPath);
      inputs.push(manifestPath);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      for (const dependency of [
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.optionalDependencies ?? {}),
      ]) {
        if (!conservativelyKept.has(dependency)) {
          conservativelyKept.add(dependency);
          queue.push(dependency);
        }
      }
    }
  }

  if (unresolved.size) {
    console.log(
      `renderer-runtime-deps: kept unresolved package closures: ${[...unresolved].sort().join(", ")}`,
    );
  }
  return inputs;
}

/**
 * @param {string} nodeModulesDir
 * @param {Record<string, unknown>} report
 */
function writeReport(nodeModulesDir, report) {
  writeFileSync(
    join(nodeModulesDir, REPORT_FILE),
    `${JSON.stringify(report, null, 2)}\n`,
  );
}

/**
 * @param {string} appDir
 * @param {{ externals: string[], keep: string[], dryRun: boolean }} options
 */
async function runPrune(appDir, { externals, keep, dryRun }) {
  const nodeModulesDir = join(appDir, "node_modules");
  const inputs = await analyzeServerBundle(appDir, { externals });
  const { keepDirs, reachable } = selectReachablePackages(inputs, { appDir });
  const summary = pruneNodeModules(nodeModulesDir, {
    keepDirs,
    reachable,
    extraKeep: keep,
    dryRun,
  });
  const mb = (/** @type {number} */ value) =>
    `${(value / 1048576).toFixed(1)} MB`;
  console.log(
    `renderer-runtime-deps: ${inputs.length} module inputs -> keep ${
      summary.keptDirs.length
    } store packages (${mb(summary.keptBytes)}), remove ${
      summary.removedDirs.length
    } (${mb(summary.removedBytes)}), stripped ${summary.strippedFiles} source maps / declarations (${mb(summary.strippedBytes)})`,
  );
  console.log(
    `renderer-runtime-deps: kept packages: ${summary.keptDirs
      .map((dir) => packageNameFromPnpmDir(dir) ?? dir)
      .filter((name, index, list) => list.indexOf(name) === index)
      .join(", ")}`,
  );
  if (summary.removedTopLevel.length)
    console.log(
      `renderer-runtime-deps: removed top-level entries: ${summary.removedTopLevel.join(", ")}`,
    );
  const report = {
    generator: "scripts/renderer-runtime-deps.mjs",
    entry: "dist/server/entry.mjs",
    dryRun,
    externals,
    extraKeep: keep,
    moduleInputCount: inputs.length,
    keptPnpmDirs: summary.keptDirs,
    keptPackageNames: summary.keptDirs
      .map((dir) => packageNameFromPnpmDir(dir) ?? dir)
      .filter((name, index, list) => list.indexOf(name) === index),
    removedPnpmDirs: summary.removedDirs,
    removedBytes: summary.removedBytes,
    removedTopLevel: summary.removedTopLevel,
    removedHoistedLinks: summary.removedHoistedLinks,
    strippedFiles: summary.strippedFiles,
    strippedBytes: summary.strippedBytes,
    keptBytes: summary.keptBytes,
  };
  if (!dryRun) writeReport(nodeModulesDir, report);
  return report;
}

/**
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
const sleep = (ms) =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/**
 * Start the pruned tree like the container does and assert the health
 * endpoint answers in multi-site mode.
 * @param {string} appDir
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ status: string, mode: string, version: unknown }>}
 */
export async function smokeRenderer(appDir, { timeoutMs = 30000 } = {}) {
  const port = await freePort();
  const cacheDir = mkdtempSync(join(tmpdir(), "docfabric-renderer-smoke-"));
  const child = spawn(
    process.execPath,
    [join(appDir, "dist", "server", "entry.mjs")],
    {
      cwd: appDir,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        DOCFABRIC_RENDERER_MODE: "multi-site",
        DOCFABRIC_CORE_URL: "http://127.0.0.1:9/api/v1",
        DOCFABRIC_RENDERER_SECRET: "docfabric-renderer-build-smoke",
        DOCFABRIC_RENDERER_CACHE_DIR: cacheDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr = `${stderr}${String(chunk)}`.slice(-8192);
  });
  child.stdout?.resume();
  try {
    const deadline = Date.now() + timeoutMs;
    /** @type {{ status: string, mode: string, version: unknown } | null} */
    let health = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `renderer exited early with code ${child.exitCode}\n${stderr}`,
        );
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/_healthz`);
        if (response.ok) {
          const body = await response.json();
          health = {
            status: String(body?.status ?? ""),
            mode: String(body?.mode ?? ""),
            version: body?.version,
          };
          break;
        }
      } catch {
        // Not listening yet.
      }
      await sleep(250);
    }
    if (!health) {
      throw new Error(
        `health endpoint did not answer within ${timeoutMs}ms\n${stderr}`,
      );
    }
    if (health.status !== "ok" || health.mode !== "multi-site") {
      throw new Error(
        `unexpected health payload: ${JSON.stringify(health)}\n${stderr}`,
      );
    }
    const probe = await fetch(
      `http://127.0.0.1:${port}/s/__build_smoke_missing__`,
      { redirect: "manual" },
    );
    if (probe.status !== 404) {
      throw new Error(
        `expected fail-closed 404 for an unknown site, got ${probe.status}`,
      );
    }
    console.log(
      `renderer-runtime-deps: smoke ok (health status=${health.status} mode=${health.mode}, version=${String(health.version)})`,
    );
    return health;
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      const exited = new Promise((resolveExit) =>
        child.once("exit", () => resolveExit(true)),
      );
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 3000);
      await exited;
      clearTimeout(timer);
    }
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const [command, ...rest] = argv;
  /** @type {{ appDir?: string, externals: string[], keep: string[], dryRun: boolean, timeoutMs?: number }} */
  const options = { externals: [], keep: [], dryRun: false };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    const value = () => {
      const next = rest[index + 1];
      if (!next) throw new Error(`missing value for ${arg}`);
      index += 1;
      return next;
    };
    if (arg === "--app") options.appDir = value();
    else if (arg === "--external") options.externals.push(value());
    else if (arg === "--keep") options.keep.push(value());
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--timeout-ms") options.timeoutMs = Number(value());
    else throw new Error(`unknown argument: ${arg}`);
  }
  return { command, options };
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const { command, options } = parseArgs(process.argv.slice(2));
    if (!options.appDir) {
      throw new Error(
        "usage: renderer-runtime-deps.mjs <prune|smoke> --app <deployed-app-dir> [--external <pkg>] [--keep <pkg>] [--dry-run] [--timeout-ms <ms>]",
      );
    }
    const appDir = resolve(options.appDir);
    if (command === "prune") {
      await runPrune(appDir, {
        externals: options.externals,
        keep: options.keep,
        dryRun: options.dryRun,
      });
    } else if (command === "smoke") {
      await smokeRenderer(appDir, { timeoutMs: options.timeoutMs });
    } else {
      throw new Error(`unknown command: ${String(command)}`);
    }
  } catch (error) {
    console.error(
      `renderer-runtime-deps: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
