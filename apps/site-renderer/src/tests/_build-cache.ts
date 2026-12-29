import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getPublicDir, getRepositoryRoot } from "../lib/loader.ts";

export type SiteRendererTestBuildOptions =
  { mode: "multi-site" } | { mode: "fixture"; fixture?: string };

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".astro",
  ".cache",
  "dist",
  "public",
]);

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function collectFiles(directory: string, excludePrefix?: string): string[] {
  if (!fs.existsSync(directory)) return [];
  const entries = fs
    .readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  const result: string[] = [];
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (excludePrefix && full.startsWith(excludePrefix)) continue;
    if (entry.isDirectory()) {
      result.push(...collectFiles(full, excludePrefix));
    } else if (entry.isFile()) {
      result.push(full);
    }
  }
  return result;
}

function computeBuildFingerprint(
  repoRoot: string,
  options: SiteRendererTestBuildOptions,
): { key: string; hash: string } {
  const siteRendererDir = path.join(repoRoot, "apps/site-renderer");
  const testsDir = path.join(siteRendererDir, "src/tests");
  const kdocRendererDir = path.join(
    siteRendererDir,
    "node_modules/@jacktea/kdoc-renderer",
  );

  const inputs = [
    path.join(siteRendererDir, "astro.config.mjs"),
    path.join(siteRendererDir, "package.json"),
    path.join(siteRendererDir, "tsconfig.json"),
    ...collectFiles(path.join(siteRendererDir, "src"), testsDir),
    path.join(kdocRendererDir, "package.json"),
    ...collectFiles(path.join(kdocRendererDir, "dist")),
  ];

  const fixtureName =
    options.mode === "fixture" ? (options.fixture ?? "normal") : "";
  if (options.mode === "fixture") {
    inputs.push(
      ...collectFiles(
        path.join(repoRoot, "packages/publication-schema/fixtures/airplm"),
      ),
    );
  }

  const key =
    options.mode === "multi-site" ? "multi-site" : `fixture-${fixtureName}`;
  const hasher = crypto.createHash("sha256");
  hasher.update(`mode=${options.mode}\nfixture=${fixtureName}\n`);
  for (const file of inputs.sort()) {
    if (!fs.existsSync(file)) continue;
    hasher.update(path.relative(repoRoot, file));
    hasher.update("\0");
    hasher.update(fs.readFileSync(file));
    hasher.update("\0");
  }
  return { key, hash: hasher.digest("hex").slice(0, 16) };
}

function isReadyBuild(
  outDir: string,
  options: SiteRendererTestBuildOptions,
): boolean {
  if (!fs.existsSync(path.join(outDir, ".ready"))) return false;
  const entry =
    options.mode === "multi-site"
      ? path.join(outDir, "server/entry.mjs")
      : path.join(outDir, "index.html");
  return fs.existsSync(entry);
}

function withBuildLock<T>(lockDir: string, fn: () => T): T {
  const deadline = Date.now() + 180_000;
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      try {
        const stat = fs.statSync(lockDir);
        if (Date.now() - stat.mtimeMs > 180_000) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `Timed out waiting for site-renderer build lock: ${lockDir}`,
        );
      }
      sleepSync(100);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
}

/**
 * Build (or reuse an input-fingerprinted cached build of) apps/site-renderer
 * into an isolated output directory so tests never overwrite `dist/` or repeat
 * identical Astro builds across files.
 */
export function clearGeneratedPublicDir(publicDir: string): void {
  if (!fs.existsSync(publicDir)) return;
  for (const entry of fs.readdirSync(publicDir)) {
    if (entry === "pdfjs") continue;
    fs.rmSync(path.join(publicDir, entry), { recursive: true, force: true });
  }
}

export function ensureSiteRendererBuild(
  options: SiteRendererTestBuildOptions,
): string {
  const repoRoot = getRepositoryRoot();
  const siteRendererDir = path.join(repoRoot, "apps/site-renderer");
  const cacheRoot = path.join(siteRendererDir, ".cache/test-builds");
  fs.mkdirSync(cacheRoot, { recursive: true });

  const { key, hash } = computeBuildFingerprint(repoRoot, options);
  const outDir = path.join(cacheRoot, `${key}-${hash}`);
  const forceRebuild = process.env.DOCFABRIC_SITE_RENDERER_TEST_REBUILD === "1";

  if (!forceRebuild && isReadyBuild(outDir, options)) {
    return outDir;
  }

  return withBuildLock(path.join(cacheRoot, ".build.lock"), () => {
    if (!forceRebuild && isReadyBuild(outDir, options)) {
      return outDir;
    }

    const publicDir = getPublicDir();
    clearGeneratedPublicDir(publicDir);

    const tmpOutDir = `${outDir}.tmp-${process.pid}`;
    fs.rmSync(tmpOutDir, { recursive: true, force: true });

    const buildEnv: NodeJS.ProcessEnv = { ...process.env };
    delete buildEnv.DOCFABRIC_RENDERER_MODE;
    delete buildEnv.DOCFABRIC_FIXTURE;
    delete buildEnv.DOCFABRIC_SITE_ID;
    delete buildEnv.DOCFABRIC_SITE_MODE;
    delete buildEnv.DOCFABRIC_CORE_URL;
    delete buildEnv.DOCFABRIC_RENDERER_SECRET;
    delete buildEnv.DOCFABRIC_RENDERER_CACHE_DIR;

    if (options.mode === "multi-site") {
      buildEnv.DOCFABRIC_RENDERER_MODE = "multi-site";
    } else {
      buildEnv.DOCFABRIC_RENDERER_MODE = "fixture";
      buildEnv.DOCFABRIC_FIXTURE = options.fixture ?? "normal";
    }

    try {
      execFileSync("pnpm", ["exec", "astro", "build", "--outDir", tmpOutDir], {
        cwd: siteRendererDir,
        env: buildEnv,
        stdio: ["ignore", "ignore", "inherit"],
      });

      const expectedEntry =
        options.mode === "multi-site"
          ? path.join(tmpOutDir, "server/entry.mjs")
          : path.join(tmpOutDir, "index.html");
      if (!fs.existsSync(expectedEntry)) {
        throw new Error(
          `site-renderer cached build missing expected entry: ${expectedEntry}`,
        );
      }
      fs.writeFileSync(
        path.join(tmpOutDir, ".ready"),
        JSON.stringify({ key, hash, mode: options.mode }),
      );
      fs.rmSync(outDir, { recursive: true, force: true });
      fs.renameSync(tmpOutDir, outDir);

      // Prune stale hashes for the same configuration key.
      for (const entry of fs.readdirSync(cacheRoot)) {
        if (
          entry.startsWith(`${key}-`) &&
          entry !== `${key}-${hash}` &&
          !entry.includes(".tmp-")
        ) {
          fs.rmSync(path.join(cacheRoot, entry), {
            recursive: true,
            force: true,
          });
        }
      }
    } finally {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
      clearGeneratedPublicDir(publicDir);
    }

    return outDir;
  });
}
