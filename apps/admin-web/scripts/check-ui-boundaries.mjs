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
const tanstackImportPattern =
  /from\s+["']@tanstack\/react-table(?:\/[^"']*)?["']/;
const clientRowModelPattern =
  /\b(?:createSortedRowModel|createPaginatedRowModel|createFilteredRowModel|getSortedRowModel|getPaginationRowModel|getFilteredRowModel)\b/;
const legacyShimImportPattern =
  /from\s+["'][^"']*(?:common\/(?:Select|OverlayDialog|DatePicker|Icon|ConsoleLayout|ListStates|dialogA11y)|@docfabric\/kdoc-editor)/;

const migratedPatternFiles = new Set([
  "src/components/organizations/OrganizationSettings.tsx",
  "src/components/versions/VersionManagementView.tsx",
  "src/components/dev/ShowcasePatternsSection.tsx",
]);

for (const filePath of collectSources(srcRoot)) {
  const rel = relative(adminRoot, filePath).replace(/\\/g, "/");
  const text = readFileSync(filePath, "utf8");
  if (directRadixPattern.test(text)) {
    throw new Error(
      `${rel} directly imports Radix/Base UI; consumers must import UI primitives from @docfabric/ui.`,
    );
  }
  if (
    tanstackImportPattern.test(text) &&
    rel !== "src/components/patterns/TanStackDataTable.tsx"
  ) {
    throw new Error(
      `${rel} directly imports @tanstack/react-table; use components/patterns/TanStackDataTable.tsx.`,
    );
  }
  if (clientRowModelPattern.test(text)) {
    throw new Error(
      `${rel} references client-side TanStack row models; server cursor pagination & sorting must stay server-side.`,
    );
  }
  if (
    (rel.startsWith("src/components/patterns/") ||
      migratedPatternFiles.has(rel)) &&
    legacyShimImportPattern.test(text)
  ) {
    throw new Error(
      `${rel} imports a legacy UI compatibility shim or EditorDialog; consume @docfabric/ui or components/patterns directly.`,
    );
  }
}

console.log("admin-web UI boundary check passed.");
