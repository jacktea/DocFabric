import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  readProjectedFaq,
  readProjectedPublication,
  sha256,
  validateCrossSiteCandidate,
  validateReadKDoc,
  validHandoffRecord,
} from "./cross-site-publication.mjs";
import { compileFaqPayload } from "./faq-payload-contract.mjs";
import { createKDocValidator } from "./kdoc-validator.mjs";
import { compileAPI, loadOpenAPI, routes } from "./openapi-contract.mjs";
import {
  compilePublication,
  createPublicationValidator,
} from "./publication-contract.mjs";

const fixtureRoot = new URL(
  "../packages/publication-schema/fixtures/cross-site-v2/",
  import.meta.url,
);
/** @param {string} file */
const load = (file) => readFileSync(new URL(file, fixtureRoot));
/** @param {any} value */
const encode = (value) => Buffer.from(JSON.stringify(value));
const readerBytes = load("reader.json");
const candidateBytes = load("candidate.json");
const faqBytes = load("faq.json");
const originalReader = JSON.parse(readerBytes.toString());
const originalCandidate = JSON.parse(candidateBytes.toString());
const originalFaq = JSON.parse(faqBytes.toString());
const faqPath = originalReader.manifest.faqs[0].payload.path;
const fixedResources = new Map(
  Object.entries(JSON.parse(load("resource-text.json").toString())).map(
    ([path, data]) => [path, Buffer.from(/** @type {string} */ (data))],
  ),
);
fixedResources.set(faqPath, faqBytes);

/** @typedef {{name:string, candidate:Buffer, reader:Buffer, resources:Map<string,Buffer>, expected:string|null}} Case */
/** @type {Case[]} */
const cases = [
  {
    name: "fixed Document, FAQ and Snippet",
    candidate: candidateBytes,
    reader: readerBytes,
    resources: fixedResources,
    expected: null,
  },
];
/** @param {string} name @param {string|null} expected @param {(value: any) => void} mutate */
function fixture(name, expected, mutate) {
  const data = {
    candidate: structuredClone(originalCandidate),
    reader: structuredClone(originalReader),
    faq: structuredClone(originalFaq),
    resources: new Map(fixedResources),
  };
  mutate(data);
  if (data.faq) {
    const revisedFaq = encode(data.faq);
    data.resources.set(faqPath, revisedFaq);
    data.reader.manifest.faqs[0].payload.sha256 = sha256(revisedFaq);
  }
  const reader = encode(data.reader);
  data.candidate.readerSha256 = sha256(reader);
  cases.push({
    name,
    candidate: encode(data.candidate),
    reader,
    resources: data.resources,
    expected,
  });
}

fixture("missing source", "source_closure", ({ candidate }) =>
  candidate.sources.pop(),
);
fixture(
  "wrong source revision",
  "source_closure",
  ({ candidate }) => candidate.sources[2].revision++,
);
fixture("wrong source requested locale", "source_closure", ({ candidate }) => {
  candidate.sources[0].requestLocale = "zh-CN";
});
fixture("visible reader label tampering", "body_projection", ({ reader }) => {
  reader.manifest.documents[0].body.content.at(-1).content[0].content[0].text =
    "Changed";
});
fixture("missing frozen decision", "binding_closure", ({ candidate }) =>
  candidate.sources[0].links.pop(),
);
fixture("duplicate frozen occurrence", "binding_closure", ({ candidate }) =>
  candidate.sources[0].links.push(candidate.sources[0].links[0]),
);
fixture("wrong first mark pointer", "binding_closure", ({ candidate }) => {
  candidate.sources[0].links[1].pointer =
    "/content/5/content/1/content/1/marks/1";
});
fixture("wrong source block", "binding_closure", ({ candidate }) => {
  candidate.sources[0].links[1].sourceBlockId = "xref";
});
fixture("wrong target revision anchor", "binding_closure", ({ candidate }) => {
  candidate.sources[0].links[0].target.blockId = "elsewhere";
});
fixture(
  "public source exposing restricted target",
  "binding_policy",
  ({ candidate }) => {
    candidate.sources[0].links[0].targetAccess = "restricted";
  },
);
fixture(
  "restricted source to restricted target",
  null,
  ({ candidate, reader }) => {
    reader.manifest.site.access.mode = "restricted";
    candidate.sources[0].links[0].targetAccess = "restricted";
  },
);
fixture("restricted source to public target", null, ({ reader }) => {
  reader.manifest.site.access.mode = "restricted";
});
fixture(
  "same-site occurrence can only be text",
  "binding_policy",
  ({ candidate }) => {
    const link = candidate.sources[0].links[2];
    delete link.diagnostic;
    Object.assign(link, {
      outcome: "navigate",
      targetAccess: "public",
      handle: "e".repeat(64),
    });
  },
);
fixture(
  "duplicate handle across payloads",
  "handle_reuse",
  ({ candidate, faq }) => {
    candidate.sources[1].links[1].handle = candidate.sources[0].links[0].handle;
    faq.links[0].handle = candidate.sources[0].links[0].handle;
  },
);
fixture("wrong handle", "link_projection", ({ reader }) => {
  reader.links[0].handle = "b".repeat(64);
});
fixture("missing FAQ handle", "link_projection", ({ faq }) => faq.links.pop());
fixture("broken formatted range", "link_projection", ({ reader }) => {
  reader.links[1].runCount = 1;
});
fixture("reader handle includes target", "schema", ({ reader }) => {
  reader.links[0].siteId = "target-secret-site";
});
fixture("raw editorial body in FAQ", "faq_schema", ({ candidate, faq }) => {
  faq.payload.answer = candidate.sources[1].body;
});
fixture("FAQ projects a different revision", "source_closure", ({ faq }) => {
  faq.payload.revision++;
});
fixture(
  "resource digest mismatch",
  "resource_digest",
  ({ reader, resources }) => {
    resources.set(
      reader.manifest.assets[0].resource.path,
      Buffer.from("altered"),
    );
  },
);
fixture("unlisted payload", "resource_digest", ({ resources }) => {
  resources.set("internal.json", candidateBytes);
});
fixture("hidden duplicate JSON field", "faq_schema", (data) => {
  const raw = encode(data.faq)
    .toString()
    .replace('"payload":', '"pa\\u0079load":{"siteId":"secret"},"payload":');
  data.faq = null;
  data.resources.set(faqPath, Buffer.from(raw));
  data.reader.manifest.faqs[0].payload.sha256 = sha256(Buffer.from(raw));
});
cases.push({
  ...cases[0],
  name: "reader bytes altered without updating digest",
  reader: Buffer.concat([readerBytes, Buffer.from("\n")]),
  expected: "reader_identity_or_digest",
});

/** @type {{name:string, body:any, code:string, path:string}[]} */
const bodies = [];
/** @param {string} name @param {string} code @param {string} path @param {(body:any) => void} mutate */
function editorial(name, code, path, mutate) {
  const body = structuredClone(originalCandidate.sources[0].body);
  mutate(body);
  bodies.push({ name, body, code, path });
}
const textPrefix = "/content/5/content/1/content/";
editorial(
  "target changes within formatted range",
  "cross_site_link_occurrence",
  textPrefix + "1/marks/1/attrs/occurrenceId",
  (body) => {
    body.content.at(-1).content[1].content[1].marks[1].attrs.siteId =
      "other-site";
  },
);
editorial(
  "external link overlaps cross-site mark",
  "cross_site_link_overlap",
  textPrefix + "0/marks/0",
  (body) => {
    body.content.at(-1).content[1].content[0].marks.push({
      type: "link",
      attrs: { href: "https://example.com" },
    });
  },
);
editorial(
  "cross-site mark is split",
  "cross_site_link_occurrence",
  textPrefix + "3/marks/0/attrs/occurrenceId",
  (body) => {
    body.content.at(-1).content[1].content[3].marks[0].attrs.occurrenceId =
      "active-link";
  },
);
editorial(
  "copied occurrence reuses ID across blocks",
  "cross_site_link_occurrence",
  "/content/6/content/0/marks/0/attrs/occurrenceId",
  (body) => {
    body.content.push({
      type: "paragraph",
      id: "copied",
      content: [body.content.at(-1).content[1].content[0]],
    });
  },
);
editorial(
  "clipboard cannot persist Project metadata",
  "schema",
  "/content/5/content/0/attrs/projectId",
  (body) => {
    body.content.at(-1).content[0].attrs.projectId = "foreign-project";
  },
);

const handoff = {
  schema: "cross-site-handoff",
  version: 1,
  ticketDigest: "a".repeat(64),
  issuedAt: 100,
  expiresAt: 160,
  projectId: "project-1",
  source: { mode: "public", siteId: "site-1", handle: "b".repeat(64) },
  target: { siteId: "other-site", entrypointId: "managed-2" },
};
const restrictedSource = { ...handoff.source, mode: "restricted" };
const handoffs = [
  { name: "public", record: handoff, now: 100, expected: true },
  {
    name: "restricted server reference",
    record: {
      ...handoff,
      source: { ...restrictedSource, authorizationRef: "server-ref" },
    },
    now: 159,
    expected: true,
  },
  {
    name: "missing restricted context",
    record: { ...handoff, source: restrictedSource },
    now: 101,
    expected: false,
  },
  {
    name: "source cookie",
    record: { ...handoff, source: { ...handoff.source, cookie: "secret" } },
    now: 101,
    expected: false,
  },
  {
    name: "public may not carry a reference",
    record: {
      ...handoff,
      source: { ...handoff.source, authorizationRef: "server-ref" },
    },
    now: 101,
    expected: false,
  },
  {
    name: "arbitrary return URL",
    record: { ...handoff, returnTo: "https://outside.invalid" },
    now: 101,
    expected: false,
  },
  { name: "expired", record: handoff, now: 160, expected: false },
  {
    name: "too long",
    record: { ...handoff, expiresAt: 161 },
    now: 101,
    expected: false,
  },
  { name: "future issue time", record: handoff, now: 99, expected: false },
];

test("X09/X11 shared fixtures, fixed projections and strict Go/TS parity", (t) => {
  for (const { name, candidate, reader, resources, expected } of cases)
    assert.equal(
      validateCrossSiteCandidate(candidate, reader, resources),
      expected,
      name,
    );
  const editorialResults = bodies.map(({ name, body, code, path }) => {
    const result = validateReadKDoc(body);
    assert.equal(result.verdict, "invalid", name);
    assert.ok(
      result.issues.some((issue) => issue.code === code && issue.path === path),
      name,
    );
    return { name, body, expected: result.issues };
  });
  for (const { name, record, now, expected } of handoffs)
    assert.equal(validHandoffRecord(record, now), expected, name);
  const path = mkdtempSync(join(tmpdir(), "docfabric-p3-t017-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const matrix = join(path, "matrix.json");
  writeFileSync(
    matrix,
    JSON.stringify({
      cases: cases.map(({ candidate, reader, resources, ...entry }) => ({
        ...entry,
        candidate: candidate.toString("base64"),
        reader: reader.toString("base64"),
        resources: Object.fromEntries(
          [...resources].map(([file, bytes]) => [
            file,
            bytes.toString("base64"),
          ]),
        ),
      })),
      bodies: editorialResults,
      handoffs,
    }),
  );
  const output = execFileSync(
    "go",
    ["test", "-count=1", "-v", "./internal/publicationcontract"],
    {
      cwd: new URL("../backend/", import.meta.url),
      encoding: "utf8",
      timeout: 90000,
      env: { ...process.env, DOCFABRIC_CROSS_SITE_CONTRACT_MATRIX: matrix },
    },
  );
  assert.match(output, /PASS: TestCrossSiteContractMatrix/);
  console.log(
    `Shared TS/Go cases: ${cases.length} candidate, ${bodies.length} editorial, ${handoffs.length} handoff`,
  );
});

test("X11 old contracts reject V2 and upgraded read helpers preserve fixed V1 bytes", () => {
  const v1 = createKDocValidator();
  const authored = originalCandidate.sources[0].body;
  assert.equal(v1.validate(authored).verdict, "invalid");
  assert.equal(validateReadKDoc(authored).verdict, "valid");
  assert.equal(compilePublication()(originalReader), false);
  assert.equal(compileFaqPayload()(originalFaq), false);
  assert.equal(
    createPublicationValidator().validate(originalReader.manifest).verdict,
    "valid",
  );
  for (const [file, read] of [
    /** @type {const} */ (["valid.json", readProjectedPublication]),
    /** @type {const} */ (["faq-payload.json", readProjectedFaq]),
  ]) {
    const bytes = readFileSync(
      new URL(
        "../packages/publication-schema/examples/" + file,
        import.meta.url,
      ),
    );
    const copy = Buffer.from(bytes);
    assert.deepEqual(read(bytes).links, []);
    assert.deepEqual(bytes, copy);
  }
  assert.equal(readProjectedPublication(readerBytes).links.length, 2);
  assert.equal(readProjectedFaq(faqBytes).links.length, 1);
  for (const bytes of [readerBytes, faqBytes]) {
    assert.doesNotMatch(
      bytes.toString(),
      /target-secret|same-site-document|active-link|diagnostic|authorizationRef/,
    );
  }
});

test("OpenAPI planned path shapes mask diagnostics and keep credentials off the wire", async () => {
  const api = await loadOpenAPI();
  const { validate } = compileAPI(api);
  const ref = (/** @type {string} */ name) => ({
    $ref: "#/components/schemas/" + name,
  });
  const source = {
    kind: "faq",
    id: "faq-1",
    revision: 2,
    requestLocale: "en",
    sourceBlockId: "q",
    pointer: "/content/0",
  };
  assert.equal(
    validate(ref("CrossSiteDiagnostic"), { source, code: "unavailable" }).valid,
    true,
  );
  assert.equal(
    validate(ref("CrossSiteDiagnostic"), {
      source,
      code: "unavailable",
      siteId: "hidden",
    }).valid,
    false,
  );
  assert.equal(
    validate(ref("CrossSiteDiagnostic"), { source, code: "target_unpublished" })
      .valid,
    true,
  );
  assert.equal(
    validate(ref("CrossSiteDocumentTargetPage"), {
      items: [],
      nextCursor: null,
    }).valid,
    true,
  );
  assert.equal(
    validate(ref("CrossSiteDocumentTargetPage"), {
      items: [],
      nextCursor: null,
      hiddenCount: 8,
    }).valid,
    false,
  );
  assert.equal(
    validate(ref("KDoc"), originalCandidate.sources[0].body).valid,
    false,
  );
  const follow = api.components.pathItems.CrossSiteNavigation.get;
  const arrival = api.components.pathItems.CrossSiteNavigationArrival.get;
  const location = follow.responses["303"].headers.Location.schema;
  const safeLocation =
    "https://reader.example/managed/_docfabric/arrive/" + "b".repeat(64);
  assert.equal(validate(location, safeLocation).valid, true);
  assert.equal(
    validate(location, safeLocation + "?sourceCredential=secret").valid,
    false,
  );
  assert.equal(
    validate(
      arrival.responses["303"].headers.Location.schema,
      "//foreign.invalid/login",
    ).valid,
    false,
  );
  assert.equal(
    validate(ref("CrossSiteNavigationProblem"), {
      code: "NOT_FOUND",
      traceId: "a".repeat(32),
      targetTitle: "secret",
    }).valid,
    false,
  );
  for (const item of Object.values(api.components.pathItems)) {
    assert.equal(
      Object.hasOwn(routes, /** @type {any} */ (item).get.operationId),
      false,
    );
  }
});
