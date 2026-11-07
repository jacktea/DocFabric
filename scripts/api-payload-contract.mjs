// P6-T005: real validator for the closed Publication API payload V1 envelope.
// The Publication manifest schema is frozen; each manifest apis[] payload
// points at immutable bytes shaped by this schema. The example also proves the
// payload keeps the revision bytes verbatim: documentSha256/documentByteSize
// must describe the exact document string carried in the JSON envelope.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

export const schemaPath = new URL(
  "../packages/publication-schema/api-payload.schema.json",
  import.meta.url,
);
export const examplePath = new URL(
  "../packages/publication-schema/examples/api-payload.json",
  import.meta.url,
);

/** @param {any} [schema] */
export function compileApiPayload(
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  return ajv.compile(schema);
}

export function loadApiPayloadExample() {
  return JSON.parse(readFileSync(examplePath, "utf8"));
}

/** @param {any} payload */
export function verifyFrozenDocument(payload) {
  const document = Buffer.from(payload.document, "utf8");
  const sha = createHash("sha256").update(document).digest("hex");
  if (sha !== payload.documentSha256) {
    return `documentSha256 mismatch: ${sha}`;
  }
  if (document.length !== payload.documentByteSize) {
    return `documentByteSize mismatch: ${document.length}`;
  }
  return "";
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const validate = compileApiPayload();
  const example = loadApiPayloadExample();
  if (!validate(example)) {
    console.error(JSON.stringify(validate.errors, null, 2));
    process.exit(1);
  }
  const mismatch = verifyFrozenDocument(example);
  if (mismatch !== "") {
    console.error(mismatch);
    process.exit(1);
  }
  console.log(
    "PASS: API payload example validates against the closed V1 envelope and keeps its revision bytes verbatim.",
  );
}
