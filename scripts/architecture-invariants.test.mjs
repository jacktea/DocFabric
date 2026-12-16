import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_DB_PACKAGES = new Set([
  "pg",
  "pg-pool",
  "postgres",
  "mysql",
  "mysql2",
  "better-sqlite3",
  "sqlite3",
  "prisma",
  "@prisma/client",
  "drizzle-orm",
  "knex",
  "typeorm",
  "sequelize",
]);

/**
 * @param {string} dir
 * @param {{ skipDirs?: Set<string>, extPattern?: RegExp | null }} [options]
 * @returns {string[]}
 */
function walkFiles(dir, { skipDirs = new Set(), extPattern = null } = {}) {
  if (!existsSync(dir)) return [];
  /** @type {string[]} */
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, { skipDirs, extPattern }));
    } else if (entry.isFile() && (!extPattern || extPattern.test(entry.name))) {
      results.push(full);
    }
  }
  return results.sort();
}

/**
 * @param {string} root
 * @param {string} target
 * @returns {string}
 */
function rel(root, target) {
  return relative(root, target).replace(/\\/g, "/");
}

/**
 * @param {string} root
 * @param {Record<string, unknown>} filesMap
 */
function writeFiles(root, filesMap) {
  for (const [relPath, content] of Object.entries(filesMap)) {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(
      abs,
      typeof content === "string"
        ? content
        : `${JSON.stringify(content, null, 2)}\n`,
    );
  }
}

/**
 * @template T
 * @param {Record<string, unknown>} filesMap
 * @param {(root: string) => T} fn
 * @returns {T}
 */
function withTempRepo(filesMap, fn) {
  const root = mkdtempSync(join(tmpdir(), "docfabric-arch-inv-"));
  try {
    writeFiles(root, filesMap);
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** @param {string} root */
export function checkRendererDbAndAdminSearchIsolation(root) {
  const guidance =
    "apps/site-renderer must consume immutable Publication snapshots and reader APIs instead of direct DB or admin-search access.";
  const pkgPath = join(root, "apps/site-renderer/package.json");
  if (!existsSync(pkgPath)) {
    throw new Error(`Missing apps/site-renderer/package.json. ${guidance}`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
  ]) {
    for (const dep of Object.keys(pkg[section] ?? {})) {
      if (FORBIDDEN_DB_PACKAGES.has(dep)) {
        throw new Error(
          `apps/site-renderer/package.json (${section}) depends on forbidden DB package "${dep}". ${guidance}`,
        );
      }
    }
  }

  const srcDir = join(root, "apps/site-renderer/src");
  const sourceFiles = walkFiles(srcDir, {
    skipDirs: new Set(["tests", "node_modules"]),
    extPattern: /\.(?:[cm]?[jt]sx?|astro)$/,
  });
  for (const filePath of sourceFiles) {
    const text = readFileSync(filePath, "utf8");
    const fileRel = rel(root, filePath);
    for (const m of text.matchAll(
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g,
    )) {
      const spec = m[1];
      const pkgName = spec.startsWith("@")
        ? spec.split("/").slice(0, 2).join("/")
        : spec.split("/")[0];
      if (FORBIDDEN_DB_PACKAGES.has(pkgName)) {
        throw new Error(
          `${fileRel} imports forbidden DB package "${spec}". ${guidance}`,
        );
      }
      if (/(?:^|\/)backend(?:\/|$)/.test(spec)) {
        throw new Error(
          `${fileRel} imports backend path "${spec}". ${guidance}`,
        );
      }
    }
    if (/\bDATABASE_URL\b/.test(text)) {
      throw new Error(`${fileRel} references DATABASE_URL. ${guidance}`);
    }
    if (/\/admin\/search\b|\bsearch_admin\b/.test(text)) {
      throw new Error(
        `${fileRel} references admin search endpoint/tool. ${guidance}`,
      );
    }
  }
}

/** @param {string} root */
export function checkKdocPersistenceAndNoRawHtml(root) {
  const guidance =
    "Persist KDoc V1 via @docfabric/kdoc-tiptap adapter instead of storing Tiptap JSON or arbitrary HTML.";
  const schemaPath = join(root, "packages/kdoc-schema/schema.json");
  if (!existsSync(schemaPath)) {
    throw new Error(`Missing packages/kdoc-schema/schema.json. ${guidance}`);
  }
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const forbiddenNodePattern = /^(?:raw)?html$|^tiptap$/i;
  for (const [defName, defVal] of Object.entries(schema.$defs ?? {})) {
    if (forbiddenNodePattern.test(defName)) {
      throw new Error(
        `packages/kdoc-schema/schema.json defines forbidden $defs.${defName}. ${guidance}`,
      );
    }
    const typeConst =
      defVal &&
      typeof defVal === "object" &&
      "properties" in defVal &&
      defVal.properties &&
      typeof defVal.properties === "object" &&
      "type" in defVal.properties &&
      defVal.properties.type &&
      typeof defVal.properties.type === "object" &&
      "const" in defVal.properties.type
        ? defVal.properties.type.const
        : undefined;
    if (typeof typeConst === "string" && forbiddenNodePattern.test(typeConst)) {
      throw new Error(
        `packages/kdoc-schema/schema.json $defs.${defName} exposes forbidden node type.const="${typeConst}". ${guidance}`,
      );
    }
  }

  const servicesDir = join(root, "apps/admin-web/src/services");
  const serviceFiles = walkFiles(servicesDir, {
    skipDirs: new Set(["tests", "node_modules"]),
    extPattern: /\.tsx?$/,
  });
  for (const filePath of serviceFiles) {
    const text = readFileSync(filePath, "utf8");
    const fileRel = rel(root, filePath);
    if (/(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']@tiptap\//.test(text)) {
      throw new Error(
        `${fileRel} imports @tiptap/* directly in service layer. ${guidance}`,
      );
    }
  }
}

/**
 * @param {unknown} node
 * @param {string[]} [found]
 * @returns {string[]}
 */
function collectPropertyKeys(node, found = []) {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const item of node) collectPropertyKeys(item, found);
    return found;
  }
  const record = /** @type {Record<string, unknown>} */ (node);
  if (record.properties && typeof record.properties === "object") {
    for (const key of Object.keys(record.properties)) {
      found.push(key);
    }
  }
  for (const value of Object.values(record)) {
    if (value && typeof value === "object") collectPropertyKeys(value, found);
  }
  return found;
}

/** @param {string} root */
export function checkRetiredCollectionsAndProductVersions(root) {
  const guidance =
    "Collections (ADR-056) and ProjectVersion (ADR-057) are retired; use space_nodes unified tree and Publication/FAQ V3 without productVersion.";
  const migrationsDir = join(root, "backend/migrations");
  for (const sqlPath of walkFiles(migrationsDir, { extPattern: /\.sql$/ })) {
    const sql = readFileSync(sqlPath, "utf8");
    const match = sql.match(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?(collections|project_versions)\b/i,
    );
    if (match) {
      throw new Error(
        `${rel(root, sqlPath)} declares retired table "${match[1]}". ${guidance}`,
      );
    }
  }

  const openapiPath = join(root, "api/openapi.yaml");
  if (!existsSync(openapiPath)) {
    throw new Error(`Missing api/openapi.yaml. ${guidance}`);
  }
  const lines = readFileSync(openapiPath, "utf8").split(/\r?\n/);
  let topSection = "";
  let inComponentsSchemas = false;
  for (const line of lines) {
    if (/^[a-zA-Z0-9_-]+:/.test(line)) {
      topSection = line.split(":")[0];
      inComponentsSchemas = false;
      continue;
    }
    if (topSection === "paths") {
      const pathMatch = line.match(/^  (\/[^:\s]+):/);
      if (
        pathMatch &&
        /\/collections\b|\/project-versions\b|\/product-versions\b/i.test(
          pathMatch[1],
        )
      ) {
        throw new Error(
          `api/openapi.yaml defines retired path "${pathMatch[1]}". ${guidance}`,
        );
      }
    } else if (topSection === "components") {
      if (/^  [a-zA-Z0-9_-]+:/.test(line)) {
        inComponentsSchemas = line.trim() === "schemas:";
        continue;
      }
      if (inComponentsSchemas) {
        const schemaMatch = line.match(/^    ([A-Za-z0-9_]+):/);
        if (
          schemaMatch &&
          /^(?:ProjectVersion|ProductVersion|Collection)(?:[A-Z]|$)/.test(
            schemaMatch[1],
          )
        ) {
          throw new Error(
            `api/openapi.yaml defines retired schema "${schemaMatch[1]}". ${guidance}`,
          );
        }
      }
    }
  }

  for (const v3Rel of [
    "packages/publication-schema/schema-v3.json",
    "packages/publication-schema/faq-payload-v3.schema.json",
  ]) {
    const abs = join(root, v3Rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing ${v3Rel}. ${guidance}`);
    }
    const schema = JSON.parse(readFileSync(abs, "utf8"));
    for (const propKey of collectPropertyKeys(schema)) {
      if (propKey === "productVersion" || propKey === "defaultProductVersion") {
        throw new Error(
          `${v3Rel} exposes retired property "${propKey}". ${guidance}`,
        );
      }
    }
  }
}

/**
 * @param {unknown} node
 * @param {string[]} [violations]
 * @returns {string[]}
 */
function collectEditorialViolations(node, violations = []) {
  if (!node || typeof node !== "object") return violations;
  if (Array.isArray(node)) {
    for (const item of node) collectEditorialViolations(item, violations);
    return violations;
  }
  const record = /** @type {Record<string, unknown>} */ (node);
  const forbiddenProps = new Set(["editorialStatus", "workingCopy"]);
  const forbiddenEnums = new Set(["draft", "in_review", "working_copy"]);
  if (record.properties && typeof record.properties === "object") {
    for (const key of Object.keys(record.properties)) {
      if (forbiddenProps.has(key)) violations.push(`property "${key}"`);
    }
  }
  if (Array.isArray(record.enum)) {
    for (const val of record.enum) {
      if (typeof val === "string" && forbiddenEnums.has(val)) {
        violations.push(`enum "${val}"`);
      }
    }
  }
  if (typeof record.const === "string" && forbiddenEnums.has(record.const)) {
    violations.push(`const "${record.const}"`);
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === "description") continue;
    if (value && typeof value === "object") {
      collectEditorialViolations(value, violations);
    }
  }
  return violations;
}

/** @param {string} root */
export function checkReaderSearchSchemaExcludesEditorialStates(root) {
  const guidance =
    "Reader search projection schemas must only index Active Publication snapshots; editorial states belong exclusively to admin-*.schema.json.";
  const schemaDir = join(root, "packages/search-projection-schema");
  const readerSchemas = walkFiles(schemaDir, {
    extPattern: /^reader-.*\.schema\.json$/,
  });
  if (readerSchemas.length < 3) {
    throw new Error(
      `Expected at least 3 reader-*.schema.json files in packages/search-projection-schema. ${guidance}`,
    );
  }
  for (const schemaPath of readerSchemas) {
    const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
    const violations = collectEditorialViolations(schema);
    if (violations.length) {
      throw new Error(
        `${rel(root, schemaPath)} contains editorial state ${violations.join(", ")}. ${guidance}`,
      );
    }
  }
}

/** @param {string} root */
export function checkRootAgentDocLinksAndRegistry(root) {
  for (const docRel of ["AGENTS.md", "docs/README.md", "STATUS.md"]) {
    const docAbs = join(root, docRel);
    if (!existsSync(docAbs)) {
      throw new Error(`Missing required root agent doc: ${docRel}`);
    }
    const text = readFileSync(docAbs, "utf8");
    const baseDir = dirname(docAbs);
    for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const rawTarget = match[1].trim();
      if (/^(?:https?:|mailto:|#)/.test(rawTarget)) continue;
      const filePart = rawTarget.split("#")[0];
      if (!filePart) continue;
      const resolved = resolve(baseDir, filePart);
      if (!existsSync(resolved)) {
        throw new Error(
          `${docRel} contains broken link target "${rawTarget}" (resolved: ${rel(root, resolved)}).`,
        );
      }
    }
  }

  const registryPath = join(root, "docs/issues/registry.json");
  if (!existsSync(registryPath)) {
    throw new Error("Missing docs/issues/registry.json.");
  }
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  if (!Array.isArray(registry.issues)) {
    throw new Error("docs/issues/registry.json must contain an issues array.");
  }
  for (const issue of registry.issues) {
    if (!issue.path) continue;
    const issueAbs = join(root, "docs/issues", issue.path);
    if (!existsSync(issueAbs)) {
      throw new Error(
        `docs/issues/registry.json issue ${issue.id ?? "<unknown>"} points to missing file: docs/issues/${issue.path}`,
      );
    }
  }
}

test("repo passes all architecture and agent-doc invariant checks", () => {
  checkRendererDbAndAdminSearchIsolation(repoRoot);
  checkKdocPersistenceAndNoRawHtml(repoRoot);
  checkRetiredCollectionsAndProductVersions(repoRoot);
  checkReaderSearchSchemaExcludesEditorialStates(repoRoot);
  checkRootAgentDocLinksAndRegistry(repoRoot);
});

test("checkRendererDbAndAdminSearchIsolation catches DB deps, DB imports, and admin search access", () => {
  withTempRepo(
    {
      "apps/site-renderer/package.json": {
        name: "@docfabric/site-renderer",
        dependencies: { pg: "^8.0.0" },
      },
    },
    (root) => {
      assert.throws(
        () => checkRendererDbAndAdminSearchIsolation(root),
        /Publication snapshots and reader APIs/,
      );
    },
  );

  withTempRepo(
    {
      "apps/site-renderer/package.json": {
        name: "@docfabric/site-renderer",
        dependencies: {},
      },
      "apps/site-renderer/src/lib/leak.ts":
        'export async function load() { return fetch("/api/v1/projects/p1/admin/search"); }\n',
    },
    (root) => {
      assert.throws(
        () => checkRendererDbAndAdminSearchIsolation(root),
        /Publication snapshots and reader APIs/,
      );
    },
  );
});

test("checkKdocPersistenceAndNoRawHtml catches raw HTML schema nodes and direct @tiptap service imports", () => {
  withTempRepo(
    {
      "packages/kdoc-schema/schema.json": {
        $defs: {
          rawHtml: {
            properties: { type: { const: "rawHtml" } },
          },
        },
      },
    },
    (root) => {
      assert.throws(
        () => checkKdocPersistenceAndNoRawHtml(root),
        /@docfabric\/kdoc-tiptap adapter/,
      );
    },
  );

  withTempRepo(
    {
      "packages/kdoc-schema/schema.json": {
        $defs: {
          paragraph: { properties: { type: { const: "paragraph" } } },
        },
      },
      "apps/admin-web/src/services/badService.ts":
        'import { Editor } from "@tiptap/core";\nexport const e = Editor;\n',
    },
    (root) => {
      assert.throws(
        () => checkKdocPersistenceAndNoRawHtml(root),
        /@docfabric\/kdoc-tiptap adapter/,
      );
    },
  );
});

test("checkRetiredCollectionsAndProductVersions catches resurrected SQL tables, OpenAPI schemas/paths, and V3 properties", () => {
  const baseFiles = {
    "backend/migrations/0001_core.sql": "CREATE TABLE public.spaces (id text);",
    "api/openapi.yaml":
      "openapi: 3.1.0\npaths:\n  /health:\n    get:\n      responses:\n        '200':\n          description: ok\ncomponents:\n  schemas:\n    Health:\n      type: object\n",
    "packages/publication-schema/schema-v3.json": {
      type: "object",
      properties: { version: { const: 3 } },
    },
    "packages/publication-schema/faq-payload-v3.schema.json": {
      type: "object",
      properties: { version: { const: 3 } },
    },
  };

  withTempRepo(
    {
      ...baseFiles,
      "backend/migrations/0099_bad.sql":
        "CREATE TABLE public.project_versions (id text);",
    },
    (root) => {
      assert.throws(
        () => checkRetiredCollectionsAndProductVersions(root),
        /ADR-056.*ADR-057/,
      );
    },
  );

  withTempRepo(
    {
      ...baseFiles,
      "api/openapi.yaml":
        "openapi: 3.1.0\npaths:\n  /projects/{projectId}/collections:\n    get:\n      responses:\n        '200':\n          description: ok\ncomponents:\n  schemas:\n    Health:\n      type: object\n",
    },
    (root) => {
      assert.throws(
        () => checkRetiredCollectionsAndProductVersions(root),
        /ADR-056.*ADR-057/,
      );
    },
  );

  withTempRepo(
    {
      ...baseFiles,
      "packages/publication-schema/schema-v3.json": {
        type: "object",
        properties: {
          version: { const: 3 },
          productVersion: { type: "string" },
        },
      },
    },
    (root) => {
      assert.throws(
        () => checkRetiredCollectionsAndProductVersions(root),
        /ADR-056.*ADR-057/,
      );
    },
  );
});

test("checkReaderSearchSchemaExcludesEditorialStates catches draft or workingCopy fields in reader schemas", () => {
  const cleanSchema = {
    type: "object",
    properties: { title: { type: "string" } },
  };
  withTempRepo(
    {
      "packages/search-projection-schema/reader-document.schema.json": {
        type: "object",
        properties: {
          editorialStatus: { type: "string", enum: ["draft", "approved"] },
        },
      },
      "packages/search-projection-schema/reader-faq-document.schema.json":
        cleanSchema,
      "packages/search-projection-schema/reader-api-document.schema.json":
        cleanSchema,
    },
    (root) => {
      assert.throws(
        () => checkReaderSearchSchemaExcludesEditorialStates(root),
        /Active Publication snapshots/,
      );
    },
  );
});

test("checkRootAgentDocLinksAndRegistry catches broken markdown links and missing registry paths", () => {
  withTempRepo(
    {
      "AGENTS.md": "See [missing](docs/does-not-exist.md).\n",
      "docs/README.md": "OK\n",
      "STATUS.md": "OK\n",
      "docs/issues/registry.json": { issues: [] },
    },
    (root) => {
      assert.throws(
        () => checkRootAgentDocLinksAndRegistry(root),
        /broken link target/,
      );
    },
  );

  withTempRepo(
    {
      "AGENTS.md": "OK\n",
      "docs/README.md": "OK\n",
      "STATUS.md": "OK\n",
      "docs/issues/registry.json": {
        issues: [{ id: "P0-T999", path: "phase-0/P0-T999.md" }],
      },
    },
    (root) => {
      assert.throws(
        () => checkRootAgentDocLinksAndRegistry(root),
        /missing file: docs\/issues\/phase-0\/P0-T999\.md/,
      );
    },
  );
});
