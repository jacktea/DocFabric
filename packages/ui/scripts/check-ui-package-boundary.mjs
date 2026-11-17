import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(packageRoot, "src");

function collectSources(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSources(full));
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
const deps = Object.keys(pkg.dependencies ?? {});
const peerDeps = pkg.peerDependencies ?? {};

if (!peerDeps.react || !peerDeps["react-dom"]) {
  throw new Error(
    "@docfabric/ui must declare react and react-dom as peerDependencies.",
  );
}
if (deps.includes("react") || deps.includes("react-dom")) {
  throw new Error(
    "@docfabric/ui must not list react or react-dom in runtime dependencies.",
  );
}

for (const dep of [...deps, ...Object.keys(pkg.devDependencies ?? {})]) {
  if (
    dep.startsWith("@docfabric/") ||
    dep.startsWith("@radix-ui/") ||
    dep.startsWith("@base-ui/")
  ) {
    throw new Error(
      `Forbidden dependency in @docfabric/ui package.json: ${dep}`,
    );
  }
}

const forbiddenImports = [
  {
    pattern: /from\s+["']@docfabric\//,
    reason: "@docfabric/ui must not depend on workspace business/KDoc packages",
  },
  {
    pattern: /from\s+["'][^"']*(?:admin-web|kdoc-|core-client|site-renderer)/,
    reason:
      "@docfabric/ui must not import admin-web, Core, KDoc, or renderer code",
  },
  {
    pattern: /from\s+["']@radix-ui\//,
    reason:
      "@docfabric/ui must use unified radix-ui package instead of @radix-ui/*",
  },
  {
    pattern: /from\s+["']@base-ui\//,
    reason: "@docfabric/ui uses Radix base only, never Base UI",
  },
  {
    pattern: /from\s+["']next-themes["']/,
    reason: "@docfabric/ui must use its single console ThemeProvider",
  },
];

for (const filePath of collectSources(srcRoot)) {
  const text = readFileSync(filePath, "utf8");
  const rel = relative(packageRoot, filePath);
  for (const rule of forbiddenImports) {
    if (rule.pattern.test(text)) {
      throw new Error(`${rel}: ${rule.reason}`);
    }
  }
}

console.log("@docfabric/ui boundary check passed.");
