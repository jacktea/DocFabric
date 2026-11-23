import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compilePublication,
  createPublicationValidator,
  checkExamples,
  checkDocumentLinkBindings,
  checkV3Fixtures,
  v3FixtureFiles,
} from "./publication-contract.mjs";

const validator = createPublicationValidator();
const example = JSON.parse(
  readFileSync(
    new URL(
      "../packages/publication-schema/examples/valid.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
/** @param {(manifest:any)=>void} mutate @param {string} [path] */
function rejected(mutate, path) {
  const value = structuredClone(example);
  mutate(value);
  const before = structuredClone(value);
  const result = validator.validate(value);
  assert.equal(result.verdict, "invalid", JSON.stringify(value));
  if (path)
    assert.ok(
      result.issues.some((e) => e.path === path),
      JSON.stringify(result.issues),
    );
  assert.deepEqual(value, before);
}
test("Publication strict 2020-12 plus fixed examples and KDoc external ref compile offline", () => {
  checkExamples();
  assert.throws(() => compilePublication({ type: "not-a-type" }));
  const minimal = structuredClone(example);
  for (const c of ["documents", "snippets", "faqs", "apis", "assets"])
    minimal[c] = [];
  minimal.resolution.hidden = [];
  minimal.navigation.forEach((/** @type {any} */ n) => (n.items = []));
  minimal.productVersion = null;
  minimal.site.access = {
    mode: "restricted",
    policy: { policyId: "policy-1", revision: 2 },
  };
  assert.equal(validator.validate(minimal).verdict, "valid");
});
test("Manifest rejects mutable lifecycle state, unsafe theme/resource and floating dependencies", () => {
  for (const field of [
    "workingCopy",
    "activePublicationId",
    "buildStatus",
    "autoActivate",
    "riskConfirmed",
    "organizationSwitcher",
  ])
    rejected((m) => (m[field] = true), "/" + field);
  for (const [collection, field] of [
    ["documents", "revision"],
    ["snippets", "revision"],
    ["assets", "version"],
    ["faqs", "revision"],
    ["apis", "definitionRevision"],
  ])
    for (const value of ["latest", 0, -1, 1.5, 9007199254740992])
      rejected((m) => (m[collection][0][field] = value));
  rejected((m) => (m.schema = "tiptap"));
  rejected((m) => (m.version = 2));
  rejected((m) => (m.version = 3));
  rejected((m) => (m.version = 4));
  rejected((m) => (m.theme.tokens.primaryColor = "url(javascript:bad)"));
  rejected((m) => (m.theme.html = "<script/>"));
  for (const path of [
    "../secret",
    "https://db.example/latest",
    "assets/../x.png",
    "assets/x.png?latest",
    "/absolute.png",
  ])
    rejected((m) => (m.assets[0].resource.path = path));
  rejected((m) => (m.assets[0].resource.sha256 = "latest"));
});
test("Locale outputs and hidden warnings cannot silently represent a translation", () => {
  rejected(
    (m) => (m.documents[0].locale.actual = "zh-CN"),
    "/documents/0/locale",
  );
  rejected(
    (m) => (m.documents[0].locale.fallback = true),
    "/documents/0/locale",
  );
  rejected((m) => {
    m.documents[0].locale = { target: "en", actual: "en", fallback: true };
    m.locales.missingTranslation = "fallback-to-default";
  });
  rejected((m) => (m.locales.default = "fr"), "/locales/default");
  rejected((m) => (m.resolution.hidden = []), "/resolution/hidden");
  rejected(
    (m) => (m.resolution.hidden[0].targetLocale = "en"),
    "/resolution/hidden/0",
  );
  rejected(
    (m) => (m.locales.missingTranslation = "fallback-to-default"),
    "/resolution/hidden",
  );
  rejected((m) => (m.resolution.hidden[0].targetLocale = "fr"));
  rejected((m) =>
    m.resolution.hidden.push(structuredClone(m.resolution.hidden[0])),
  );
});
test("Project FAQ/API independence, single-Space identities, archive exclusion and Audience/access boundary", () => {
  for (const collection of ["faqs", "apis"]) {
    rejected(
      (m) => (m[collection][0].projectId = "other-project"),
      "/" + collection + "/0/projectId",
    );
    rejected((m) => (m[collection][0].spaceId = "space-1"));
    rejected((m) => (m[collection][0].scope = "space"));
    rejected((m) => (m[collection][0].approved = true));
  }
  rejected((m) => (m.resolution.hidden[0].spaceId = "other-space"));
  rejected((m) => (m.resolution.archivedSpaces = ["space-1"]));
  rejected((m) => (m.documents[0].audience = "LoggedIn"));
  rejected((m) => (m.site.access = { mode: "Customer" }));
  // P7-T007 scheme A: a restricted access object is valid without a policy;
  // policy is optional metadata only, never an authorization input.
  const restrictedNoPolicy = structuredClone(example);
  restrictedNoPolicy.site.access = { mode: "restricted" };
  assert.deepEqual(validator.validate(restrictedNoPolicy), {
    verdict: "valid",
    issues: [],
  });
  const restrictedWithPolicy = structuredClone(example);
  restrictedWithPolicy.site.access = {
    mode: "restricted",
    policy: { policyId: "p", revision: 1 },
  };
  assert.deepEqual(validator.validate(restrictedWithPolicy), {
    verdict: "valid",
    issues: [],
  });
  rejected(
    (m) => (m.site.access = { mode: "restricted", policy: { policyId: "p" } }),
  );
  rejected(
    (m) =>
      (m.site.access = {
        mode: "restricted",
        policy: { policyId: "p", revision: 0 },
      }),
  );
  rejected(
    (m) =>
      (m.site.access = {
        mode: "restricted",
        policy: { policyId: "p", revision: 1, access: "public" },
      }),
  );
  rejected(
    (m) =>
      (m.site.access = {
        mode: "public",
        policy: { policyId: "p", revision: 1 },
      }),
  );
  const publicNonPublic = structuredClone(example);
  publicNonPublic.documents[0].audience = "Internal";
  // This is expressible; only Phase 3 can prove administrator risk confirmation.
  assert.equal(validator.validate(publicNonPublic).verdict, "valid");
});
test("Snapshot identities, routes, navigation, resource metadata and nested KDoc are checked", () => {
  for (const c of ["documents", "snippets", "assets", "faqs", "apis"])
    rejected((m) => m[c].push(structuredClone(m[c][0])));
  rejected((m) => (m.faqs[0].route = m.documents[0].route), "/faqs/0/route");
  rejected(
    (m) => (m.navigation[0].items[0].children[0].target.documentId = "missing"),
  );
  rejected(
    (m) =>
      (m.navigation[1].items = [
        {
          kind: "page",
          id: "hidden",
          label: "Hidden",
          target: { kind: "document", documentId: "doc-1" },
        },
      ]),
  );
  rejected((m) => m.navigation.pop(), "/navigation");
  rejected((m) => (m.navigation[1].targetLocale = "en"));
  rejected((m) =>
    m.navigation[0].items.push(structuredClone(m.navigation[0].items[0])),
  );
  rejected((m) => {
    m.faqs[0].payload.path = m.assets[0].resource.path;
  });
  rejected((m) =>
    m.documents[0].body.content.push({
      type: "html",
      id: "unsafe",
      html: "bad",
    }),
  );
  rejected(
    (m) =>
      m.documents[0].body.content.push(
        structuredClone(m.documents[0].body.content[0]),
      ),
    "/documents/0/body/content/5",
  );
});
test("Every body reference has one matching exact binding and preserves effective AltText", () => {
  for (const category of ["assets", "snippets", "documents", "apis"]) {
    rejected(
      (m) => (m.documents[0].bindings[category] = []),
      "/documents/0/bindings",
    );
    rejected((m) => (m.documents[0].bindings[category][0].blockId = "p-1"));
    rejected((m) =>
      m.documents[0].bindings[category].push(
        structuredClone(m.documents[0].bindings[category][0]),
      ),
    );
  }
  rejected(
    (m) => (m.documents[0].bindings.assets[0].version = 99),
    "/documents/0/bindings/assets/0",
  );
  rejected((m) => (m.documents[0].bindings.snippets[0].revision = 99));
  rejected((m) => {
    const zhSnippet = structuredClone(m.snippets[0]);
    zhSnippet.locale = "zh-CN";
    m.snippets.push(zhSnippet);
    m.documents[0].bindings.snippets[0].locale = "zh-CN";
  }, "/documents/0/bindings/snippets/0");
  rejected((m) => (m.documents[0].bindings.apis[0].definitionRevision = 99));
  rejected((m) => (m.documents[0].body.content[3].attrs.blockId = "absent"));
  rejected(
    (m) => (m.documents[0].bindings.documents[0].documentId = "missing"),
  );
  rejected((m) => {
    const zhDoc = structuredClone(m.documents[0]);
    zhDoc.locale = { target: "zh-CN", actual: "en", fallback: true };
    zhDoc.route = "/zh-CN/guide";
    zhDoc.bindings.documents[0].targetLocale = "en";
    m.locales.missingTranslation = "fallback-to-default";
    m.resolution.hidden = [];
    m.navigation[1].items = structuredClone(m.navigation[0].items);
    m.documents.push(zhDoc);
  }, "/documents/1/bindings/documents/0");
  rejected((m) => (m.documents[0].bindings.assets[0].altText = "Default text"));
  for (const altText of [undefined, "", "Context override"]) {
    const m = structuredClone(example),
      image = m.documents[0].body.content[1];
    if (altText === undefined) delete image.attrs.altText;
    else image.attrs.altText = altText;
    m.documents[0].bindings.assets[0].altText =
      altText ?? m.assets[0].defaultAltText;
    const before = structuredClone(m);
    assert.deepEqual(validator.validate(m), { verdict: "valid", issues: [] });
    assert.deepEqual(m, before);
  }
  rejected((m) => {
    const s = m.snippets[0];
    s.body.content = [
      {
        type: "snippetRef",
        id: "cycle",
        attrs: { snippetId: s.snippetId, revision: s.revision },
      },
    ];
    s.bindings.snippets = [
      {
        blockId: "cycle",
        snippetId: s.snippetId,
        revision: s.revision,
        locale: s.locale,
      },
    ];
  }, "/snippets");
});
test("Publication diagnostic pointers retain KDoc escaping and numeric/UTF-8 ordering", () => {
  const value = structuredClone(example);
  for (const field of [
    "a/b~c",
    "😀",
    "",
    "01",
    "1",
    "9007199254740993",
    "9007199254740992",
  ])
    value[field] = true;
  const issues = validator.validate(value).issues;
  assert.deepEqual(
    issues.map((e) => e.path),
    [
      "/01",
      "/1",
      "/9007199254740992",
      "/9007199254740993",
      "/a~1b~0c",
      "/",
      "/😀",
    ],
  );
  assert.deepEqual(validator.validate(value).issues, issues);
});

test(
  "frozen V1 document and snippet bindings distinguish occurrences in a shared block",
  checkDocumentLinkBindings,
);

test("Publication V3 retires productVersion, keeps excerpts closure, and coexists with V1/V2", () => {
  checkV3Fixtures();
  const v3 = JSON.parse(
    readFileSync(new URL("../" + v3FixtureFiles[0], import.meta.url), "utf8"),
  );
  const withoutExcerpts = structuredClone(v3);
  delete withoutExcerpts.excerpts;
  const resMissingExcerpts = validator.validate(withoutExcerpts);
  assert.equal(resMissingExcerpts.verdict, "invalid");
  assert.ok(
    resMissingExcerpts.issues.some((e) => e.message.includes("excerpts")),
    JSON.stringify(resMissingExcerpts.issues),
  );
  const badVersion = structuredClone(v3);
  badVersion.version = 4;
  assert.equal(validator.validate(badVersion).verdict, "invalid");
});
