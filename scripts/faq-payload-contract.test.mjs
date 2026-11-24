// P5-T004: closed Publication FAQ payload envelope. The manifest schema stays
// frozen; this payload carries the pinned answer KDoc, exact bindings and the
// Publication-selected categories. The real validator is shared with root
// validate-contracts; these tests also exercise fail-closed behavior.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  compileFaqPayload,
  compileFaqPayloadV3,
  loadFaqPayloadExample,
  loadFaqPayloadV3Example,
} from "./faq-payload-contract.mjs";

const validate = compileFaqPayload();
const validateV3 = compileFaqPayloadV3();
const example = loadFaqPayloadExample();
const exampleV3 = loadFaqPayloadV3Example();

test("FAQ payload example is valid under the closed V1 envelope", () => {
  assert.equal(validate(example), true, JSON.stringify(validate.errors));
});

test("FAQ payload rejects unknown fields and a non-KDoc answer", () => {
  const unknown = { ...example, indexStatus: "indexed" };
  assert.equal(validate(unknown), false, "unknown field must fail closed");
  const badAnswer = { ...example, answer: { schema: "kdoc", version: 2 } };
  assert.equal(validate(badAnswer), false, "answer must be KDoc V1");
});

test("FAQ payload requires exact identity and category metadata", () => {
  const missingFAQ = { ...example, faqId: undefined };
  assert.equal(validate(missingFAQ), false);
  const emptyCategory = {
    ...example,
    categories: [{ categoryId: "fct-1", name: "", sortOrder: 1 }],
  };
  assert.equal(validate(emptyCategory), false);
});

test("fixed FAQ payload accepts the same inline binding shape", () => {
  /** @param {string} path */
  const read = (path) =>
    JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const answer = read(
    "../packages/kdoc-schema/fixtures/cases/valid-document-links.json",
  );
  const matrix = read(
    "../packages/publication-schema/examples/document-link-bindings.json",
  );
  const payload = {
    ...example,
    answer,
    bindings: { ...example.bindings, documents: matrix.cases[0].bindings },
  };
  assert.equal(validate(payload), true, JSON.stringify(validate.errors));
  payload.bindings.documents[0].occurrenceId = null;
  assert.equal(validate(payload), false);
});

test("FAQ payload V3 example is valid and rejects applicableProductVersionIds, version 2, unknown fields, and bad KDoc", () => {
  assert.equal(validateV3(exampleV3), true, JSON.stringify(validateV3.errors));
  assert.equal(
    "applicableProductVersionIds" in exampleV3,
    false,
    "V3 example must omit applicableProductVersionIds",
  );
  assert.equal(
    validateV3({ ...exampleV3, applicableProductVersionIds: ["product-1"] }),
    false,
    "V3 must reject applicableProductVersionIds",
  );
  assert.equal(
    validateV3({ ...exampleV3, applicableProductVersionIds: [] }),
    false,
    "V3 must reject even empty applicableProductVersionIds",
  );
  assert.equal(
    validateV3({ ...exampleV3, version: 2 }),
    false,
    "V3 must reject retired version 2",
  );
  assert.equal(
    validateV3({ ...exampleV3, version: 1 }),
    false,
    "V3 must reject version 1",
  );
  assert.equal(
    validateV3({ ...exampleV3, indexStatus: "indexed" }),
    false,
    "V3 must remain closed against unknown fields",
  );
  assert.equal(
    validateV3({ ...exampleV3, answer: { schema: "kdoc", version: 2 } }),
    false,
    "V3 answer must remain KDoc V1",
  );
});
