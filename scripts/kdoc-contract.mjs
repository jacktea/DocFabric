import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

export const schemaPath = new URL(
  "../packages/kdoc-schema/schema.json",
  import.meta.url,
);
const examples = new URL("../packages/kdoc-schema/examples/", import.meta.url);

/** P0-T004's minimal check; reusable TS/Go validators belong to P0-T005.
 * @param {object} [schema]
 */
export function compileKDoc(
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  // compile also validates the schema against the official 2020-12 meta-schema.
  return ajv.compile(schema);
}

/** Document-local ID uniqueness supplements (and does not change) JSON Schema.
 * Call only after successful structural validation.
 * @param {any} document
 */
export function duplicateBlockIds(document) {
  const ids = new Set();
  /** @type {string[]} */
  const duplicates = [];
  /** @param {any} node */
  const visit = (node) => {
    if (node.id !== undefined) {
      if (ids.has(node.id)) duplicates.push(node.id);
      ids.add(node.id);
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(document);
  return duplicates;
}

export function checkExamples() {
  const validate = compileKDoc();
  /** @type {[string, boolean][]} */
  const cases = [
    ["valid.json", true],
    ["invalid.json", false],
  ];
  for (const [name, expected] of cases) {
    const value = JSON.parse(readFileSync(new URL(name, examples), "utf8"));
    const actual = validate(value);
    if (actual !== expected)
      throw new Error(
        `${name}: expected valid=${expected}; ${JSON.stringify(validate.errors)}`,
      );
    if (actual && duplicateBlockIds(value).length)
      throw new Error(`${name}: duplicate block IDs`);
    console.log(
      `KDoc ${name}: expected ${expected ? "valid" : "invalid"}, confirmed`,
    );
  }
  console.log(
    "KDoc V1: strict 2020-12 schema compiled; minimal examples checked.",
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    checkExamples();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
