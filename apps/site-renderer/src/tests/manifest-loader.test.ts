import test from "node:test";
import assert from "node:assert/strict";
import {
  loadPublicationFixture,
  verifyAndReadResource,
  resolveAsset,
  resolveSnippet,
  resolveDocumentRef,
  resolveApiRef,
} from "../lib/loader.ts";

test("Publication Fixture Loading & Invariants", () => {
  // 1. Normal fixture: 6 documents (3 en + 3 zh-CN), 0 hidden warnings
  const normal = loadPublicationFixture("normal");
  assert.equal(normal.schema, "publication");
  assert.equal(normal.version, 1);
  assert.equal(normal.publicationId, "airplm-v1-normal");
  assert.equal(normal.site.siteId, "airplm-help-center");
  assert.equal(normal.site.access.mode, "public");
  assert.equal(normal.productVersion?.label, "AirPLM 1.0");
  assert.equal(normal.documents.length, 6);
  assert.equal(normal.resolution.hidden.length, 0);

  // 2. Hide fixture: 5 visible documents (zh-CN create-user hidden), 1 hidden record
  const hide = loadPublicationFixture("hide");
  assert.equal(hide.documents.length, 5);
  assert.equal(hide.resolution.hidden.length, 1);
  assert.equal(hide.resolution.hidden[0].documentId, "create-user");
  assert.equal(hide.resolution.hidden[0].targetLocale, "zh-CN");
  assert.equal(
    hide.resolution.hidden[0].reason,
    "missing_approved_translation",
  );

  // 3. Fallback fixture: 6 documents, zh-CN create-user is fallback
  const fallback = loadPublicationFixture("fallback");
  assert.equal(fallback.documents.length, 6);
  const fbDoc = fallback.documents.find(
    (d) => d.documentId === "create-user" && d.locale.target === "zh-CN",
  );
  assert.ok(fbDoc, "Fallback document must exist");
  assert.equal(fbDoc?.locale.target, "zh-CN");
  assert.equal(fbDoc?.locale.actual, "en");
  assert.equal(fbDoc?.locale.fallback, true);
  assert.equal(fbDoc?.revision, 3); // Must preserve English r3 revision, not pretend to be zh r2
});

test("Asset Verification & AltText Resolution", () => {
  const normal = loadPublicationFixture("normal");

  // Verify resource SHA-256 check works
  const asset = normal.assets[0];
  assert.equal(asset.assetId, "airplm-users");
  assert.equal(asset.version, 2);
  const buffer = verifyAndReadResource(
    asset.resource.path,
    asset.resource.sha256,
  );
  assert.ok(buffer.length > 0);

  // Mismatch error check
  assert.throws(
    () => verifyAndReadResource(asset.resource.path, "wrong_sha256_hash"),
    /Resource SHA-256 mismatch/,
  );

  // Case A: user-guide matches defaultAltText
  const userGuideDoc = normal.documents.find(
    (d) => d.documentId === "user-guide" && d.locale.target === "en",
  )!;
  const ugBinding = userGuideDoc.bindings.assets[0];
  const ugResolved = resolveAsset(normal, ugBinding);
  assert.equal(
    ugResolved.effectiveAltText,
    "AirPLM sample user management screen",
  );

  // Case B: create-user en overrides altText in binding
  const cuEnDoc = normal.documents.find(
    (d) => d.documentId === "create-user" && d.locale.target === "en",
  )!;
  const cuEnBinding = cuEnDoc.bindings.assets[0];
  assert.equal(
    cuEnBinding.altText,
    "Create user button at the top right of the AirPLM user list",
  );
  const cuEnResolved = resolveAsset(normal, cuEnBinding);
  assert.equal(
    cuEnResolved.effectiveAltText,
    "Create user button at the top right of the AirPLM user list",
  );

  // Case C: create-user zh-CN overrides altText in binding
  const cuZhDoc = normal.documents.find(
    (d) => d.documentId === "create-user" && d.locale.target === "zh-CN",
  )!;
  const cuZhBinding = cuZhDoc.bindings.assets[0];
  assert.equal(cuZhBinding.altText, "AirPLM 用户列表右上角的创建用户按钮");
  const cuZhResolved = resolveAsset(normal, cuZhBinding);
  assert.equal(
    cuZhResolved.effectiveAltText,
    "AirPLM 用户列表右上角的创建用户按钮",
  );

  // Case D: synthetic binding without altText falls back to asset.defaultAltText
  const fallbackResolved = resolveAsset(normal, {
    blockId: "synthetic-test",
    assetId: "airplm-users",
    version: 2,
  });
  assert.equal(
    fallbackResolved.effectiveAltText,
    "AirPLM sample user management screen",
  );
});

test("Snippet, DocumentRef and ApiRef Resolution", () => {
  const normal = loadPublicationFixture("normal");

  // Snippet resolution
  const enDoc = normal.documents.find(
    (d) => d.documentId === "getting-started" && d.locale.target === "en",
  )!;
  const snippetBinding = enDoc.bindings.snippets[0];
  const snippet = resolveSnippet(normal, snippetBinding);
  assert.equal(snippet.snippetId, "airplm-sample-data");
  assert.equal(snippet.revision, 2);
  assert.equal(snippet.locale, "en");

  // DocumentRef resolution
  const docBinding = enDoc.bindings.documents[0];
  const resolvedDoc = resolveDocumentRef(normal, docBinding, "overview");
  assert.equal(resolvedDoc?.route, "/en/v1/user-guide#overview");
  assert.equal(resolvedDoc?.title, "User Guide");

  // ApiRef resolution
  const ugDoc = normal.documents.find(
    (d) => d.documentId === "user-guide" && d.locale.target === "en",
  )!;
  const apiBinding = ugDoc.bindings.apis[0];
  const resolvedApi = resolveApiRef(normal, apiBinding);
  assert.equal(resolvedApi?.route, "/en/v1/api-users");
  assert.equal(resolvedApi?.title, "Users API placeholder");
});
