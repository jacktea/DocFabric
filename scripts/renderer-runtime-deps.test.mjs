import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  analyzeServerBundle,
  packageNameFromPnpmDir,
  pnpmDirNameFromPath,
  pruneNodeModules,
  selectReachablePackages,
} from "./renderer-runtime-deps.mjs";

/** @param {string} path @param {string} content */
function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/**
 * Build a miniature pnpm deploy layout under a fresh temp directory.
 * @param {object} fixtures
 * @param {boolean} [fixtures.extraKeepProbe] add `unused` as an extra package
 */
function makeApp(fixtures = {}) {
  const appDir = mkdtempSync(join(tmpdir(), "docfabric-runtime-deps-test-"));
  const nm = join(appDir, "node_modules");
  const pnpm = join(nm, ".pnpm");
  put(join(pnpm, "astro@5.4.2_test/node_modules/astro/package.json"), "{}");
  put(
    join(pnpm, "astro@5.4.2_test/node_modules/astro/dist/core/app/node.js"),
    "export const x = 1;\n",
  );
  put(
    join(pnpm, "astro@5.4.2_test/node_modules/astro/dist/core/app/node.d.ts"),
    "export declare const x: number;\n",
  );
  put(
    join(pnpm, "astro@5.4.2_test/node_modules/astro/dist/core/app/node.js.map"),
    "{}",
  );
  put(
    join(pnpm, "astro@5.4.2_test/node_modules/astro/dist/core/app/README.md"),
    "# readme\n",
  );
  put(join(pnpm, "astro@5.4.2_test/node_modules/astro/LICENSE"), "MIT\n");
  put(join(pnpm, "kleur@4.1.5/node_modules/kleur/package.json"), "{}");
  put(join(pnpm, "kleur@4.1.5/node_modules/kleur/index.js"), "export {};\n");
  put(join(pnpm, "kleur@4.1.5/node_modules/kleur/index.d.ts"), "export {};\n");
  put(join(pnpm, "kleur@4.1.5/node_modules/kleur/index.js.map"), "{}");
  put(join(pnpm, "kleur@4.1.5/node_modules/kleur/README.md"), "# kleur\n");
  put(join(pnpm, "mermaid@12.4.0/node_modules/mermaid/package.json"), "{}");
  put(
    join(pnpm, "mermaid@12.4.0/node_modules/mermaid/dist/mermaid.js"),
    "export default {};\n",
  );
  put(
    join(pnpm, "mermaid@12.4.0/node_modules/mermaid/dist/mermaid.js.map"),
    "{}",
  );
  put(join(pnpm, "unused@1.0.0/node_modules/unused/package.json"), "{}");
  put(join(pnpm, "unused@1.0.0/node_modules/unused/index.js"), "export {};\n");
  put(
    join(
      pnpm,
      "astrojs+node@9.0.0_astro@5.4.2/node_modules/@astrojs/node/package.json",
    ),
    "{}",
  );
  put(
    join(
      pnpm,
      "astrojs+node@9.0.0_astro@5.4.2/node_modules/@astrojs/node/index.js",
    ),
    "export {};\n",
  );
  mkdirSync(join(pnpm, "node_modules"), { recursive: true });
  symlinkSync(
    "../astro@5.4.2_test/node_modules/astro",
    join(pnpm, "node_modules/astro"),
  );
  symlinkSync(
    "../unused@1.0.0/node_modules/unused",
    join(pnpm, "node_modules/unused"),
  );
  symlinkSync(".pnpm/astro@5.4.2_test/node_modules/astro", join(nm, "astro"));
  put(join(nm, "@jacktea/kdoc-renderer/package.json"), "{}");
  put(join(nm, "@jacktea/kdoc-renderer/dist/index.js"), "export {};\n");
  mkdirSync(join(nm, "@astrojs"), { recursive: true });
  symlinkSync(
    "../.pnpm/astrojs+node@9.0.0_astro@5.4.2/node_modules/@astrojs/node",
    join(nm, "@astrojs/node"),
  );
  return { appDir, nodeModulesDir: nm, pnpmDir: pnpm, ...fixtures };
}

const reachableInputs = [
  "dist/server/entry.mjs",
  "node_modules/.pnpm/astro@5.4.2_test/node_modules/astro/dist/core/app/node.js",
  "node_modules/.pnpm/kleur@4.1.5/node_modules/kleur/index.js",
];

test("packageNameFromPnpmDir maps plain and scoped store names", () => {
  assert.equal(packageNameFromPnpmDir("astro@5.4.2_test"), "astro");
  assert.equal(packageNameFromPnpmDir("mermaid@12.4.0"), "mermaid");
  assert.equal(
    packageNameFromPnpmDir(
      "@astrojs+node@9.0.0_astro@5.4.2_@types+node@24.19.2",
    ),
    "@astrojs/node",
  );
  assert.equal(packageNameFromPnpmDir("not-a-package"), null);
});

test("pnpmDirNameFromPath extracts the store directory and ignores other paths", () => {
  assert.equal(
    pnpmDirNameFromPath(
      "/deploy/node_modules/.pnpm/astro@5.4.2_test/node_modules/astro/index.js",
    ),
    "astro@5.4.2_test",
  );
  assert.equal(
    pnpmDirNameFromPath(
      "/deploy/node_modules/@jacktea/kdoc-renderer/dist/index.js",
    ),
    null,
  );
});

test("selectReachablePackages keeps only packages backing static graph inputs", () => {
  const appDir = "/deploy";
  const { keepDirs, reachable } = selectReachablePackages(reachableInputs, {
    appDir,
  });
  assert.deepEqual([...keepDirs].sort(), ["astro@5.4.2_test", "kleur@4.1.5"]);
  assert.ok(reachable.includes("/deploy/dist/server/entry.mjs"));
});

test("prune keeps reachable packages, drops the rest and strips non-runtime files", () => {
  const { appDir, nodeModulesDir } = makeApp();
  try {
    const { keepDirs, reachable } = selectReachablePackages(reachableInputs, {
      appDir,
    });
    const summary = pruneNodeModules(nodeModulesDir, { keepDirs, reachable });
    assert.deepEqual(summary.keptDirs, ["astro@5.4.2_test", "kleur@4.1.5"]);
    assert.deepEqual(summary.removedDirs, [
      "astrojs+node@9.0.0_astro@5.4.2",
      "mermaid@12.4.0",
      "unused@1.0.0",
    ]);
    assert.equal(summary.strippedFiles, 4);
    assert.ok(summary.removedBytes > 0);
    assert.ok(summary.keptBytes > 0);

    // Reachable store packages survive, the rest are gone.
    assert.ok(existsSync(join(nodeModulesDir, ".pnpm/astro@5.4.2_test")));
    assert.ok(existsSync(join(nodeModulesDir, ".pnpm/kleur@4.1.5")));
    assert.ok(!existsSync(join(nodeModulesDir, ".pnpm/mermaid@12.4.0")));
    assert.ok(!existsSync(join(nodeModulesDir, ".pnpm/unused@1.0.0")));
    assert.ok(
      !existsSync(join(nodeModulesDir, ".pnpm/astrojs+node@9.0.0_astro@5.4.2")),
    );

    // Top-level links follow the store; unreachable workspace copies are gone.
    assert.ok(lstatSync(join(nodeModulesDir, "astro")).isSymbolicLink());
    assert.ok(!existsSync(join(nodeModulesDir, "@astrojs")));
    assert.ok(!existsSync(join(nodeModulesDir, "@jacktea")));

    // Hidden hoist links stay only for kept packages.
    assert.ok(
      lstatSync(
        join(nodeModulesDir, ".pnpm/node_modules/astro"),
      ).isSymbolicLink(),
    );
    assert.ok(!existsSync(join(nodeModulesDir, ".pnpm/node_modules/unused")));

    // Source maps and declarations are stripped; runtime files and licences stay.
    const astroDir = join(
      nodeModulesDir,
      ".pnpm/astro@5.4.2_test/node_modules/astro",
    );
    assert.ok(existsSync(join(astroDir, "dist/core/app/node.js")));
    assert.ok(existsSync(join(astroDir, "LICENSE")));
    assert.ok(existsSync(join(astroDir, "dist/core/app/README.md")));
    assert.ok(!existsSync(join(astroDir, "dist/core/app/node.d.ts")));
    assert.ok(!existsSync(join(astroDir, "dist/core/app/node.js.map")));
    const kleurDir = join(
      nodeModulesDir,
      ".pnpm/kleur@4.1.5/node_modules/kleur",
    );
    assert.ok(existsSync(join(kleurDir, "index.js")));
    assert.ok(existsSync(join(kleurDir, "README.md")));
    assert.ok(!existsSync(join(kleurDir, "index.d.ts")));
    assert.ok(!existsSync(join(kleurDir, "index.js.map")));
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
});

test("--keep retains a package that the static graph cannot see", () => {
  const { appDir, nodeModulesDir } = makeApp();
  try {
    const { keepDirs, reachable } = selectReachablePackages(reachableInputs, {
      appDir,
    });
    const summary = pruneNodeModules(nodeModulesDir, {
      keepDirs,
      reachable,
      extraKeep: ["unused"],
    });
    assert.ok(summary.keptDirs.includes("unused@1.0.0"));
    assert.ok(existsSync(join(nodeModulesDir, ".pnpm/unused@1.0.0")));
    assert.ok(
      lstatSync(
        join(nodeModulesDir, ".pnpm/node_modules/unused"),
      ).isSymbolicLink(),
    );
    // The extra-kept package still gets its non-runtime files stripped.
    assert.ok(!existsSync(join(nodeModulesDir, ".pnpm/mermaid@12.4.0")));
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
});

test("analyzeServerBundle follows ESM imports and keeps a real external package", async () => {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const repoPnpm = join(repoRoot, "node_modules/.pnpm");
  const lexerStore = readdirSync(repoPnpm).find((name) =>
    name.startsWith("es-module-lexer@"),
  );
  assert.ok(lexerStore, "the test needs the installed es-module-lexer store");
  const appDir = mkdtempSync(join(tmpdir(), "docfabric-runtime-graph-test-"));
  try {
    const nm = join(appDir, "node_modules");
    const pnpm = join(nm, ".pnpm");
    const lexerManifest = join(
      pnpm,
      lexerStore,
      "node_modules/es-module-lexer/package.json",
    );
    mkdirSync(dirname(lexerManifest), { recursive: true });
    cpSync(
      join(repoPnpm, lexerStore, "node_modules/es-module-lexer"),
      join(pnpm, lexerStore, "node_modules/es-module-lexer"),
      { recursive: true },
    );
    const fakeDir = "fake-pkg@1.0.0_graph";
    put(
      join(pnpm, fakeDir, "node_modules/fake-pkg/package.json"),
      JSON.stringify({
        name: "fake-pkg",
        version: "1.0.0",
        main: "index.js",
      }),
    );
    put(
      join(pnpm, fakeDir, "node_modules/fake-pkg/index.js"),
      "export const value = 1;\n",
    );
    mkdirSync(join(pnpm, "node_modules"), { recursive: true });
    symlinkSync(
      `../${fakeDir}/node_modules/fake-pkg`,
      join(pnpm, "node_modules/fake-pkg"),
    );
    symlinkSync(`.pnpm/${fakeDir}/node_modules/fake-pkg`, join(nm, "fake-pkg"));
    put(join(appDir, "dist/server/entry.mjs"), 'import "./chunk.mjs";\n');
    put(
      join(appDir, "dist/server/chunk.mjs"),
      'import { value } from "fake-pkg"; export const chunk = value;\n',
    );

    const inputs = await analyzeServerBundle(appDir, { externals: ["sharp"] });
    assert.ok(
      inputs.some((file) => file.endsWith("/fake-pkg/index.js")),
      "the external package file is reachable",
    );
    assert.ok(
      inputs.some((file) => file.endsWith("/dist/server/chunk.mjs")),
      "relative chunks are reachable",
    );
    const { keepDirs } = selectReachablePackages(inputs, { appDir });
    assert.deepEqual([...keepDirs].sort(), [fakeDir]);
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
});

test("dry run reports the same plan without touching the filesystem", () => {
  const { appDir, nodeModulesDir } = makeApp();
  try {
    const { keepDirs, reachable } = selectReachablePackages(reachableInputs, {
      appDir,
    });
    const summary = pruneNodeModules(nodeModulesDir, {
      keepDirs,
      reachable,
      dryRun: true,
    });
    assert.equal(summary.removedDirs.length, 3);
    assert.equal(summary.strippedFiles, 4);
    assert.ok(existsSync(join(nodeModulesDir, ".pnpm/mermaid@12.4.0")));
    assert.ok(existsSync(join(nodeModulesDir, "@jacktea/kdoc-renderer")));
    assert.ok(
      existsSync(
        join(nodeModulesDir, ".pnpm/kleur@4.1.5/node_modules/kleur/index.d.ts"),
      ),
    );
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
});

test("analyzeServerBundle expands transitive dependencies of ESM-only conservative packages", async () => {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const repoPnpm = join(repoRoot, "node_modules/.pnpm");
  const lexerStore = readdirSync(repoPnpm).find((name) =>
    name.startsWith("es-module-lexer@"),
  );
  assert.ok(lexerStore, "the test needs the installed es-module-lexer store");
  const appDir = mkdtempSync(
    join(tmpdir(), "docfabric-runtime-esm-closure-test-"),
  );
  try {
    const nm = join(appDir, "node_modules");
    const pnpm = join(nm, ".pnpm");
    const lexerManifest = join(
      pnpm,
      lexerStore,
      "node_modules/es-module-lexer/package.json",
    );
    mkdirSync(dirname(lexerManifest), { recursive: true });
    cpSync(
      join(repoPnpm, lexerStore, "node_modules/es-module-lexer"),
      join(pnpm, lexerStore, "node_modules/es-module-lexer"),
      { recursive: true },
    );

    const esmDir = "esm-only-pkg@1.0.0";
    const depDir = "transitive-dep@1.0.0";
    put(
      join(pnpm, esmDir, "node_modules/esm-only-pkg/package.json"),
      JSON.stringify({
        name: "esm-only-pkg",
        version: "1.0.0",
        type: "module",
        exports: {
          ".": {
            import: "./index.js",
          },
        },
        dependencies: {
          "transitive-dep": "1.0.0",
        },
      }),
    );
    put(
      join(pnpm, esmDir, "node_modules/esm-only-pkg/index.js"),
      'export { dep } from "transitive-dep";\n',
    );
    put(
      join(pnpm, depDir, "node_modules/transitive-dep/package.json"),
      JSON.stringify({
        name: "transitive-dep",
        version: "1.0.0",
        type: "module",
        exports: {
          ".": {
            import: "./index.js",
          },
        },
      }),
    );
    put(
      join(pnpm, depDir, "node_modules/transitive-dep/index.js"),
      "export const dep = 42;\n",
    );
    mkdirSync(join(pnpm, "node_modules"), { recursive: true });
    symlinkSync(
      `../${esmDir}/node_modules/esm-only-pkg`,
      join(pnpm, "node_modules/esm-only-pkg"),
    );
    symlinkSync(
      `../${depDir}/node_modules/transitive-dep`,
      join(pnpm, "node_modules/transitive-dep"),
    );
    symlinkSync(
      `.pnpm/${esmDir}/node_modules/esm-only-pkg`,
      join(nm, "esm-only-pkg"),
    );
    put(
      join(appDir, "dist/server/entry.mjs"),
      'import { dep } from "esm-only-pkg"; export const value = dep;\n',
    );

    const inputs = await analyzeServerBundle(appDir);
    const { keepDirs } = selectReachablePackages(inputs, { appDir });
    assert.deepEqual([...keepDirs].sort(), [esmDir, depDir]);
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
});
