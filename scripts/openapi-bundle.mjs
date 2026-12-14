import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import SwaggerParser from "@apidevtools/swagger-parser";
import { generatorView, root } from "./api-codegen.mjs";

export const MAX_OPENAPI_IMPORT_BYTES = 8_388_608;
export const DEFAULT_INPUT_PATH = "api/openapi.yaml";
export const DEFAULT_KDOC_PATH = "packages/kdoc-schema/schema.json";
export const DEFAULT_OUTPUT_PATH = "tmp/openapi.bundled.yaml";

const YAML_KEYWORD_RE = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;
const SAFE_PLAIN_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const SAFE_PLAIN_SCALAR_RE = /^[A-Za-z_][A-Za-z0-9_./:-]*$/;

/**
 * Format a YAML mapping key safely for both YAML 1.1/1.2 parsers (js-yaml & yaml.v3).
 * @param {string} key
 * @returns {string}
 */
function formatYamlKey(key) {
  if (SAFE_PLAIN_KEY_RE.test(key) && !YAML_KEYWORD_RE.test(key)) {
    return key;
  }
  return JSON.stringify(key);
}

/**
 * Format a YAML scalar value safely without ambiguous implicit typing.
 * @param {string | number | boolean | null} value
 * @returns {string}
 */
function formatYamlScalar(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    assert(Number.isFinite(value), `Non-finite number in OpenAPI: ${value}`);
    return String(value);
  }
  if (
    SAFE_PLAIN_SCALAR_RE.test(value) &&
    !value.includes(": ") &&
    !value.endsWith(":") &&
    !YAML_KEYWORD_RE.test(value)
  ) {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Deterministic YAML serializer preserving exact JS values when parsed by js-yaml or gopkg.in/yaml.v3.
 * @param {unknown} value
 * @param {number} [indent]
 * @returns {string}
 */
export function toYaml(value, indent = 0) {
  const pad = "  ".repeat(indent);
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return formatYamlScalar(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        if (
          item === null ||
          typeof item !== "object" ||
          (Array.isArray(item) && item.length === 0) ||
          (!Array.isArray(item) && Object.keys(item).length === 0)
        ) {
          return `${pad}- ${toYaml(item, 0)}`;
        }
        if (Array.isArray(item)) {
          return `${pad}-\n${toYaml(item, indent + 1)}`;
        }
        const entries = Object.entries(item);
        const [firstKey, firstVal] = entries[0];
        const firstLine = `${pad}- ${formatYamlKey(firstKey)}:${renderFieldValue(firstVal, indent + 1)}`;
        const restLines = entries
          .slice(1)
          .map(
            ([k, v]) =>
              `${pad}  ${formatYamlKey(k)}:${renderFieldValue(v, indent + 1)}`,
          );
        return [firstLine, ...restLines].join("\n");
      })
      .join("\n");
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return "{}";
    return entries
      .map(
        ([k, v]) => `${pad}${formatYamlKey(k)}:${renderFieldValue(v, indent)}`,
      )
      .join("\n");
  }
  throw new Error(
    `Unsupported value type in OpenAPI document: ${typeof value}`,
  );
}

/**
 * @param {unknown} value
 * @param {number} indent
 * @returns {string}
 */
function renderFieldValue(value, indent) {
  if (
    value === null ||
    typeof value !== "object" ||
    (Array.isArray(value) && value.length === 0) ||
    (!Array.isArray(value) && Object.keys(value).length === 0)
  ) {
    return ` ${toYaml(value, 0)}`;
  }
  return `\n${toYaml(value, indent + 1)}`;
}

/**
 * Resolve a JSON Pointer (#/...) inside a root object.
 * @param {any} docRoot
 * @param {string} ref
 * @returns {boolean}
 */
function canResolveLocalPointer(docRoot, ref) {
  if (ref === "#") return true;
  if (!ref.startsWith("#/")) return false;
  let current = docRoot;
  for (const token of ref.slice(2).split("/")) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current)) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return false;
      }
      current = current[idx];
    } else if (
      current &&
      typeof current === "object" &&
      Object.prototype.hasOwnProperty.call(current, key)
    ) {
      current = current[key];
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Verify every $ref in the bundled OpenAPI document is local (#/...) and resolvable.
 * @param {any} docRoot
 */
export function assertSelfContainedRefs(docRoot) {
  /** @param {unknown} node @param {string} pointer */
  const walk = (node, pointer) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${pointer}/${index}`));
      return;
    }
    const record = /** @type {Record<string, unknown>} */ (node);
    if (Object.prototype.hasOwnProperty.call(record, "$ref")) {
      const ref = record.$ref;
      assert.equal(typeof ref, "string", `${pointer}/$ref must be a string`);
      const refStr = /** @type {string} */ (ref);
      assert(
        refStr === "#" || refStr.startsWith("#/"),
        `Non-local $ref remains at ${pointer}/$ref: ${refStr}`,
      );
      assert(
        canResolveLocalPointer(docRoot, refStr),
        `Unresolved local $ref at ${pointer}/$ref: ${refStr}`,
      );
    }
    for (const [key, value] of Object.entries(record)) {
      const escaped = key.replaceAll("~", "~0").replaceAll("/", "~1");
      walk(value, `${pointer}/${escaped}`);
    }
  };
  walk(docRoot, "");
}

/**
 * Bundle an OpenAPI document into a single self-contained document suitable for
 * DocFabric API definition preflight & import.
 *
 * @param {{
 *   repository?: string,
 *   inputPath?: string,
 *   kdocPath?: string,
 *   format?: "yaml" | "json",
 * }} [options]
 * @returns {Promise<{
 *   content: string,
 *   format: "yaml" | "json",
 *   byteSize: number,
 *   stats: { operations: number, tags: number, schemas: number },
 *   openapiVersion: string,
 *   apiVersion: string,
 * }>}
 */
export async function bundleOpenApi(options = {}) {
  const repository = options.repository ?? root;
  const inputPath = resolve(
    repository,
    options.inputPath ?? DEFAULT_INPUT_PATH,
  );
  const kdocPath = resolve(repository, options.kdocPath ?? DEFAULT_KDOC_PATH);
  const format = options.format ?? "yaml";
  assert(
    format === "yaml" || format === "json",
    `Unsupported format ${format}; expected yaml or json`,
  );

  const raw = /** @type {any} */ (await SwaggerParser.parse(inputPath));
  let bundled;
  if (
    raw?.components?.schemas?.KDoc?.$ref ===
    "../packages/kdoc-schema/schema.json"
  ) {
    const kdoc = JSON.parse(readFileSync(kdocPath, "utf8"));
    bundled = generatorView(raw, kdoc);
  } else {
    bundled = /** @type {any} */ (await SwaggerParser.bundle(inputPath));
  }

  assertSelfContainedRefs(bundled);

  const content =
    format === "json"
      ? `${JSON.stringify(bundled, null, 2)}\n`
      : `${toYaml(bundled)}\n`;

  const byteSize = Buffer.byteLength(content, "utf8");
  assert(
    byteSize > 0 && byteSize <= MAX_OPENAPI_IMPORT_BYTES,
    `Bundled OpenAPI document size ${byteSize} bytes exceeds ${MAX_OPENAPI_IMPORT_BYTES} byte limit`,
  );

  const httpMethods = new Set([
    "get",
    "put",
    "post",
    "delete",
    "options",
    "head",
    "patch",
    "trace",
  ]);
  let operations = 0;
  const tagSet = new Set(
    Array.isArray(bundled.tags)
      ? bundled.tags.map((/** @type {any} */ t) => t?.name).filter(Boolean)
      : [],
  );
  for (const source of [bundled.paths ?? {}, bundled.webhooks ?? {}]) {
    for (const item of Object.values(source)) {
      if (!item || typeof item !== "object") continue;
      for (const [method, op] of Object.entries(item)) {
        if (!httpMethods.has(method) || !op || typeof op !== "object") continue;
        operations++;
        if (Array.isArray(op.tags)) {
          for (const tag of op.tags) {
            if (typeof tag === "string" && tag) tagSet.add(tag);
          }
        }
      }
    }
  }
  const schemas = Object.keys(bundled.components?.schemas ?? {}).length;

  return {
    content,
    format,
    byteSize,
    stats: { operations, tags: tagSet.size, schemas },
    openapiVersion: String(bundled.openapi ?? ""),
    apiVersion: String(bundled.info?.version ?? ""),
  };
}

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  let out = DEFAULT_OUTPUT_PATH;
  /** @type {"yaml" | "json" | undefined} */
  let format;
  let input = DEFAULT_INPUT_PATH;
  let kdoc = DEFAULT_KDOC_PATH;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--out" || arg === "-o") {
      out = argv[++i] ?? "";
      if (!out) throw new Error("--out requires a path (or '-' for stdout)");
    } else if (arg === "--format" || arg === "-f") {
      const value = argv[++i];
      if (value !== "yaml" && value !== "json") {
        throw new Error(`--format must be yaml or json, got ${value ?? ""}`);
      }
      format = value;
    } else if (arg === "--input" || arg === "-i") {
      input = argv[++i] ?? "";
      if (!input) throw new Error("--input requires a path");
    } else if (arg === "--kdoc") {
      kdoc = argv[++i] ?? "";
      if (!kdoc) throw new Error("--kdoc requires a path");
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!format) {
    format = extname(out).toLowerCase() === ".json" ? "json" : "yaml";
  }

  return { out, format, input, kdoc, help };
}

const USAGE = `Usage: pnpm openapi:bundle [options]

Generates a single self-contained OpenAPI 3.1 document with external $refs
(such as KDoc -> ../packages/kdoc-schema/schema.json) inlined so it passes
DocFabric API Definition preflight/import validation.

Options:
  -o, --out <path>       Output path (default: ${DEFAULT_OUTPUT_PATH}; '-' for stdout)
  -f, --format <fmt>     Output format: yaml | json (default: inferred from --out, or yaml)
  -i, --input <path>     Source OpenAPI file (default: ${DEFAULT_INPUT_PATH})
      --kdoc <path>      KDoc JSON Schema file (default: ${DEFAULT_KDOC_PATH})
  -h, --help             Show this help message
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  const result = await bundleOpenApi({
    repository: root,
    inputPath: args.input,
    kdocPath: args.kdoc,
    format: args.format,
  });
  if (args.out === "-") {
    process.stdout.write(result.content);
    return;
  }
  const target = resolve(root, args.out);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, result.content, "utf8");
  const kib = (result.byteSize / 1024).toFixed(1);
  process.stdout.write(
    `Bundled OpenAPI ${result.openapiVersion} (v${result.apiVersion}) -> ${args.out}\n` +
      `Format: ${result.format} | Size: ${result.byteSize} bytes (${kib} KiB / 8192 KiB max)\n` +
      `Stats: ${result.stats.operations} operations, ${result.stats.tags} tags, ${result.stats.schemas} schemas\n` +
      `Next: upload ${args.out} in Admin Web API Definitions, or run:\n` +
      `  docfabric api push --file ${args.out} --project <projectId> --slug docfabric-core --create\n`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((err) => {
    process.stderr.write(
      `${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
}
