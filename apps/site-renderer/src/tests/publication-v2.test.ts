// P3-T035 unit coverage: Publication V1/V2 read paths stay closed, the V2
// excerpt closure is validated before rendering, and reader-side helper
// selection never re-resolves a target.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import type {
  PublicationFaq,
  PublicationManifestV2,
  PublicationManifestV3,
} from "../types";
import {
  loadFaqPayload,
  loadPublicationFixture,
  publicationExcerptKey,
  publicationManifestProblem,
} from "../lib/loader.ts";
import { findExcerpt, reachableBlockIds } from "../lib/kdoc.ts";

const v2 = () => loadPublicationFixture("reader-v2") as PublicationManifestV2;
const v3 = () => loadPublicationFixture("reader-v3") as PublicationManifestV3;

test("the owned V2 reader fixture loads and its excerpt set closes", () => {
  const manifest = v2();
  assert.equal(manifest.schema, "publication");
  assert.equal(manifest.version, 2);
  assert.equal(manifest.publicationId, "airplm-v2-reader");
  assert.equal(manifest.excerpts.length, 2);
  assert.equal(publicationManifestProblem(manifest), null);

  const available = findExcerpt(manifest, "en", "ref-available");
  assert.equal(available?.available, true);
  assert.equal(available?.target?.title, "Target guide");
  assert.equal(available?.target?.blockId, "target-block");
  assert.equal(available?.sourceLocale, "en");
  assert.equal(
    findExcerpt(manifest, "en", "ref-unavailable")?.available,
    false,
  );
  assert.equal(findExcerpt(manifest, "zh-CN", "ref-available"), undefined);
  assert.equal(findExcerpt(manifest, "en", "not-a-ref"), undefined);

  // V1 has no excerpts at all: the historical card path stays the only one.
  const v1 = loadPublicationFixture("normal");
  assert.equal(v1.version, 1);
  assert.equal(publicationManifestProblem(v1), null);
  assert.equal(findExcerpt(v1, "en", "related-user-guide"), undefined);
});

test("reachable block ids keep same-document anchors and exclude foreign blocks", () => {
  const manifest = v2();
  const guide = manifest.documents.find((d) => d.documentId === "guide")!;
  const ids = reachableBlockIds(guide.body.content, guide.bindings, manifest);
  for (const id of [
    "guide-intro",
    "guide-link",
    "guide-anchors",
    "ref-available",
    "ref-unavailable",
  ]) {
    assert.equal(ids.has(id), true, id);
  }
  assert.equal(ids.has("target-block"), false);
});

test("V2 closure rejects missing, orphan, duplicated and leaking entries", () => {
  const cases: Array<[string, (manifest: PublicationManifestV2) => void]> = [
    [
      "missing excerpts array",
      (m) => {
        delete (m as { excerpts?: unknown }).excerpts;
      },
    ],
    [
      "available excerpt without target",
      (m) => {
        delete m.excerpts[0].target;
      },
    ],
    [
      "unavailable excerpt carries a target",
      (m) => {
        m.excerpts[1].target = structuredClone(m.excerpts[0].target);
      },
    ],
    [
      "duplicate excerpt source",
      (m) => {
        m.excerpts.push(structuredClone(m.excerpts[1]));
      },
    ],
    [
      "documentRef must have exactly one excerpt: ref-unavailable@en",
      (m) => {
        m.excerpts = m.excerpts.filter(
          (entry) => entry.sourceBlockId !== "ref-unavailable",
        );
      },
    ],
    [
      "excerpt names no documentRef",
      (m) => {
        m.excerpts.push({
          sourceBlockId: "orphan-block",
          sourceLocale: "en",
          available: false,
        });
      },
    ],
    [
      "excerpt source locale mismatch",
      (m) => {
        m.excerpts[0].sourceLocale = "zh-CN";
      },
    ],
    [
      "malformed excerpt target content",
      (m) => {
        m.excerpts[0].target!.content = [];
      },
    ],
    [
      "malformed document locale",
      (m) => {
        (m.documents[0].locale as { target: string }).target = "";
      },
    ],
  ];
  for (const [expected, mutate] of cases) {
    const manifest = v2();
    mutate(manifest);
    assert.equal(publicationManifestProblem(manifest), expected);
  }
});

test("a manifest without the closed arrays is rejected for both versions", () => {
  const manifest = v2();
  (manifest as { snippets?: unknown }).snippets = undefined;
  assert.equal(
    publicationManifestProblem(manifest),
    "missing documents/assets/faqs/apis/snippets arrays",
  );
  assert.equal(publicationManifestProblem(null), "missing manifest");
  const v1 = loadPublicationFixture("normal");
  (v1 as { version: number }).version = 4;
  assert.equal(publicationManifestProblem(v1), "schema/version");
});

test("excerpt keys are unique per source block and source locale", () => {
  assert.equal(publicationExcerptKey("ref-1", "en"), "ref-1\u0000en");
  assert.equal(publicationExcerptKey("ref-1"), "ref-1");
});

test("a single-locale manifest may omit sourceLocale", () => {
  const manifest = v2();
  for (const entry of manifest.excerpts) delete entry.sourceLocale;
  assert.equal(publicationManifestProblem(manifest), null);
  assert.equal(findExcerpt(manifest, "en", "ref-available")?.available, true);
});

test("P2-T084: Publication V3 fixture loads without productVersion and closes excerpts", () => {
  const manifest = v3();
  assert.equal(manifest.schema, "publication");
  assert.equal(manifest.version, 3);
  assert.equal(manifest.publicationId, "airplm-v3-reader");
  assert.equal(
    Object.prototype.hasOwnProperty.call(manifest, "productVersion"),
    false,
  );
  assert.equal(publicationManifestProblem(manifest), null);
  assert.equal(
    findExcerpt(manifest, "en", "ref-available")?.target?.title,
    "Target guide",
  );
  assert.equal(
    findExcerpt(manifest, "en", "ref-unavailable")?.available,
    false,
  );
});

test("P2-T084: Publication V3 rejects productVersion and enforces excerpt closure", () => {
  for (const extra of [null, { productVersionId: "pv-1", label: "1.0" }]) {
    const invalid = { ...v3(), productVersion: extra };
    assert.equal(
      publicationManifestProblem(invalid as unknown as PublicationManifestV3),
      "unexpected productVersion",
    );
  }
  const missingExcerpt = v3();
  missingExcerpt.excerpts = missingExcerpt.excerpts.filter(
    (entry) => entry.sourceBlockId !== "ref-unavailable",
  );
  assert.equal(
    publicationManifestProblem(missingExcerpt),
    "documentRef must have exactly one excerpt: ref-unavailable@en",
  );
});

test("P2-T084: loadFaqPayload supports FAQ V3 on V3 manifests and retains V1 compat on V1/V2", () => {
  const manifestV3 = v3();
  const faqEntry = manifestV3.faqs[0] as PublicationFaq;
  assert.ok(faqEntry, "reader-v3 must include at least one FAQ entry");
  const makeSource = (
    manifest: PublicationManifestV3 | ReturnType<typeof loadPublicationFixture>,
    payloads?: Map<string, Buffer>,
  ) => ({
    mode: payloads ? ("remote" as const) : ("fixture" as const),
    manifest,
    effectiveTheme: null,
    publicationId: manifest.publicationId,
    buildId: null,
    assetPrefix: "/",
    ...(payloads ? { payloads } : {}),
  });

  const payload = loadFaqPayload(makeSource(manifestV3), faqEntry);
  assert.equal(payload.version, 3);
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      payload,
      "applicableProductVersionIds",
    ),
    false,
  );

  const registerMem = (obj: unknown): { bytes: Buffer; sha256: string } => {
    const bytes = Buffer.from(JSON.stringify(obj), "utf8");
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    return { bytes, sha256 };
  };

  // V3 manifest rejects a V3 FAQ payload that still carries retired applicableProductVersionIds
  const withRetiredField = registerMem({
    ...payload,
    applicableProductVersionIds: ["pv-1"],
  });
  assert.throws(
    () =>
      loadFaqPayload(
        makeSource(
          manifestV3,
          new Map([[faqEntry.payload.path, withRetiredField.bytes]]),
        ),
        {
          ...faqEntry,
          payload: { ...faqEntry.payload, sha256: withRetiredField.sha256 },
        },
      ),
    /FAQ payload identity mismatch/,
  );

  // V3 manifest rejects legacy V1 FAQ payload, whereas V1 manifest still accepts V1 FAQ payload
  const v1CompatBytes = registerMem({
    ...payload,
    version: 1,
    applicableProductVersionIds: ["pv-1"],
  });
  assert.throws(
    () =>
      loadFaqPayload(
        makeSource(
          manifestV3,
          new Map([[faqEntry.payload.path, v1CompatBytes.bytes]]),
        ),
        {
          ...faqEntry,
          payload: { ...faqEntry.payload, sha256: v1CompatBytes.sha256 },
        },
      ),
    /FAQ payload identity mismatch/,
  );

  const v1Manifest = loadPublicationFixture("normal");
  const compatLoaded = loadFaqPayload(
    makeSource(
      v1Manifest,
      new Map([[faqEntry.payload.path, v1CompatBytes.bytes]]),
    ),
    {
      ...faqEntry,
      payload: { ...faqEntry.payload, sha256: v1CompatBytes.sha256 },
    },
  );
  assert.equal(compatLoaded.version, 1);
});
