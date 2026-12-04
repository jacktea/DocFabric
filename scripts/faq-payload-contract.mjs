// P5-T004: real validator for the closed Publication FAQ payload V1 envelope.
// The Publication manifest schema is frozen; each manifest faqs[] payload
// points at immutable bytes shaped by this schema. Ajv compiles the formal
// schema with the existing KDoc V1 schema, so an answer can never smuggle a
// private document dialect or unknown fields.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

export const schemaPath = new URL(
  "../packages/publication-schema/faq-payload.schema.json",
  import.meta.url,
);
export const schemaPathV3 = new URL(
  "../packages/publication-schema/faq-payload-v3.schema.json",
  import.meta.url,
);
export const examplePath = new URL(
  "../packages/publication-schema/examples/faq-payload.json",
  import.meta.url,
);
export const examplePathV3 = new URL(
  "../packages/publication-schema/examples/faq-payload-v3.json",
  import.meta.url,
);
const kdocPath = new URL(
  "../packages/kdoc-schema/schema.json",
  import.meta.url,
);

/** @param {any} [schema] @param {any} [kdoc] */
export function compileFaqPayload(
  schema = JSON.parse(readFileSync(schemaPath, "utf8")),
  kdoc = JSON.parse(readFileSync(kdocPath, "utf8")),
) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  ajv.addSchema(kdoc, /** @type {string} */ (kdoc.$id));
  return ajv.compile(schema);
}

/** @param {any} [schema] @param {any} [kdoc] */
export function compileFaqPayloadV3(
  schema = JSON.parse(readFileSync(schemaPathV3, "utf8")),
  kdoc = JSON.parse(readFileSync(kdocPath, "utf8")),
) {
  return compileFaqPayload(schema, kdoc);
}

export function loadFaqPayloadExample() {
  return JSON.parse(readFileSync(examplePath, "utf8"));
}

export function loadFaqPayloadV3Example() {
  return JSON.parse(readFileSync(examplePathV3, "utf8"));
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const validate = compileFaqPayload();
  const example = loadFaqPayloadExample();
  if (!validate(example)) {
    console.error(JSON.stringify(validate.errors, null, 2));
    process.exit(1);
  }
  const validateV3 = compileFaqPayloadV3();
  const exampleV3 = /** @type {Record<string, unknown>} */ (
    loadFaqPayloadV3Example()
  );
  if (!validateV3(exampleV3)) {
    console.error(JSON.stringify(validateV3.errors, null, 2));
    process.exit(1);
  }
  if (
    validateV3({ ...exampleV3, applicableProductVersionIds: ["product-1"] })
  ) {
    console.error(
      "FAIL: FAQ payload V3 must reject retired applicableProductVersionIds.",
    );
    process.exit(1);
  }
  if (validateV3({ ...exampleV3, version: 2 })) {
    console.error("FAIL: FAQ payload V3 must reject retired version 2.");
    process.exit(1);
  }
  const withDrawings = structuredClone(exampleV3);
  /** @type {any} */ (withDrawings).bindings.drawings = [
    { blockId: "drw-b1", drawingId: "drw_1", version: 1, title: "Diagram" },
  ];
  if (!validateV3(withDrawings)) {
    console.error(JSON.stringify(validateV3.errors, null, 2));
    process.exit(1);
  }
  const withInvalidDrawings = structuredClone(exampleV3);
  /** @type {any} */ (withInvalidDrawings).bindings.drawings = [
    { blockId: "drw-b1", drawingId: "drw_1", version: 0 },
  ];
  if (validateV3(withInvalidDrawings)) {
    console.error("FAIL: FAQ payload V3 must reject drawing version < 1.");
    process.exit(1);
  }
  console.log(
    "PASS: FAQ payload V1 & V3 examples validate against closed envelopes and KDoc V1 (V3 rejects applicableProductVersionIds and version 2, accepts optional bindings.drawings[]).",
  );
}
