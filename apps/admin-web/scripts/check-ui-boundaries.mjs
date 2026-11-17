import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const adminRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(adminRoot, "src");

function collectSources(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "tests" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSources(full));
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const pkg = JSON.parse(readFileSync(join(adminRoot, "package.json"), "utf8"));
for (const section of ["dependencies", "devDependencies"]) {
  for (const dep of Object.keys(pkg[section] ?? {})) {
    if (
      dep === "radix-ui" ||
      dep.startsWith("@radix-ui/") ||
      dep.startsWith("@base-ui/")
    ) {
      throw new Error(
        `apps/admin-web package.json must not directly depend on ${dep}; import shared primitives from @docfabric/ui.`,
      );
    }
  }
}

const directRadixPattern =
  /from\s+["'](?:radix-ui(?:\/[^"']*)?|@radix-ui\/[^"']+|@base-ui\/[^"']+)["']/;

for (const filePath of collectSources(srcRoot)) {
  const text = readFileSync(filePath, "utf8");
  if (directRadixPattern.test(text)) {
    throw new Error(
      `${relative(adminRoot, filePath)} directly imports Radix/Base UI; consumers must import UI primitives from @docfabric/ui.`,
    );
  }
}

console.log("admin-web UI boundary check passed.");
