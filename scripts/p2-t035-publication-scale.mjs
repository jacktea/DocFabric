// @ts-nocheck
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

export async function preparePublication({
  request,
  upload,
  project,
  key,
  query,
  poll,
  png,
}) {
  const { body: asset } = await upload("published-image.png");
  const { body: version } = await request(
    "POST",
    project + "/versions",
    201,
    { key: "release-v1", name: "Release v1" },
    key(),
  );
  query(`INSERT INTO spaces(id,project_id,name) VALUES('release-space','cleanup-browser','Release');
    INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('release-doc','cleanup-browser','release-space','d1');
    INSERT INTO document_variants(document_id,locale) VALUES('release-doc','en');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
    VALUES('release-doc','en',1,'w1','Published handbook','Public','["${version.versionId}"]',
      '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"published-image","attrs":{"assetId":"${asset.assetId}"}}]}');
    UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='release-doc';`);
  const created = await request(
    "POST",
    project + "/sites",
    201,
    { name: "Cleanup Release", ownerUserId: "admin", template: "help-center" },
    key(),
  );
  const site = "/sites/" + created.body.siteId;
  await request(
    "PUT",
    site + "/draft",
    200,
    {
      name: "Cleanup Release",
      description: "",
      basePath: "/",
      canonicalUrl: "",
      defaultLocale: "en",
      enabledLocales: ["en"],
      missingLocalePolicy: "hide",
      fallbackLocale: null,
      productVersionId: version.versionId,
      accessMode: "public",
      themePreset: "help-center",
    },
    { "If-Match": created.etag },
  );
  const sources = await request("GET", site + "/sources", 200);
  await request(
    "PUT",
    site + "/sources",
    200,
    {
      sources: [
        {
          kind: "space",
          label: "Release",
          spaceId: "release-space",
          collectionId: null,
        },
      ],
    },
    { "If-Match": sources.etag },
  );
  const nav = await request("GET", site + "/navigation", 200);
  await request(
    "PUT",
    site + "/navigation",
    200,
    {
      nodes: [
        {
          kind: "page",
          nodeId: "release",
          label: "Release",
          route: "/release",
          documentId: "release-doc",
          children: null,
          spaceId: null,
          collectionId: null,
        },
      ],
    },
    { "If-Match": nav.etag },
  );

  const snapshot = async () =>
    (await request("POST", site + "/publications", 201, {}, key())).body;
  async function build(publication) {
    const { body } = await request(
      "POST",
      `${site}/publications/${publication.publicationId}/builds`,
      201,
      { retryOf: null },
      key(),
    );
    const route = `${site}/builds/${body.buildId}`;
    await poll(async () => {
      const state = (await request("GET", route, 200)).body;
      return state.state === "succeeded";
    }, "real Worker Publication build");
    return body;
  }
  async function activate(buildId) {
    const route = `${site}/builds/${buildId}/activation`;
    const { body } = await request("GET", route, 200);
    await request(
      "POST",
      route,
      201,
      { confirmed: true, comparisonToken: body.comparisonToken },
      key(),
    );
  }
  const preview = (await request("POST", site + "/previews", 201, {}, key()))
    .body;
  const first = await snapshot();
  const firstBuild = await build(first);
  await activate(firstBuild.buildId);
  const artifact = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${firstBuild.buildId}'`,
  );
  const published = (await request("GET", `/public${site}/publication`, 200))
    .body;
  const oldPin = published.manifest.assets.find(
    (pin) => pin.assetId === asset.assetId,
  );
  assert.equal(oldPin.version, 1);
  const newContent = Buffer.concat([
    Buffer.from(png, "base64"),
    Buffer.from("v2"),
  ]).toString("base64");
  await request(
    "POST",
    `/assets/${asset.assetId}/versions`,
    201,
    { mediaType: "image/png", content: newContent },
    key(),
  );
  query(`ALTER TABLE asset_versions DISABLE TRIGGER asset_versions_immutable;
    UPDATE asset_versions SET created_at=clock_timestamp()-interval '1 day' WHERE asset_id='${asset.assetId}';
    ALTER TABLE asset_versions ENABLE TRIGGER asset_versions_immutable;`);

  return {
    asset,
    snapshot,
    async publishSecond() {
      const second = await snapshot();
      const built = await build(second);
      await activate(built.buildId);
      const current = (await request("GET", `/public${site}/publication`, 200))
        .body;
      assert.equal(
        current.manifest.assets.find((pin) => pin.assetId === asset.assetId)
          .version,
        2,
      );
    },
    async verifyRollback() {
      const resource = (
        await request(
          "GET",
          `${site}/previews/${preview.previewId}/assets/${asset.assetId}/content`,
          200,
        )
      ).body;
      assert.equal(resource.version, 1);
      assert.equal(resource.content, png);
      const route = `${site}/builds/${firstBuild.buildId}/rollback`;
      const { body: comparison } = await request("GET", route, 200);
      const { body } = await request(
        "POST",
        route,
        201,
        {
          comparisonToken: comparison.comparisonToken,
          confirmed: true,
          policyConfirmed: true,
          reason: "cleanup history verification",
        },
        key(),
      );
      assert.equal(body.buildId, firstBuild.buildId);
      assert.equal(
        query(
          `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${firstBuild.buildId}'`,
        ),
        artifact,
      );
      const restored = (
        await request(
          "GET",
          `/public${site}/publication/resources?path=${encodeURIComponent(oldPin.resource.path)}`,
          200,
        )
      ).body;
      assert.equal(restored.sha256, oldPin.resource.sha256);
      assert.equal(restored.content, png);
      await request("GET", `/assets/${asset.assetId}/versions/2/content`, 200);
    },
  };
}

export async function measureScale({
  request,
  key,
  query,
  poll,
  cleanup,
  doc,
  emptyBody,
  snapshot,
}) {
  // Half of the assets are referenced, with ten exact historical revisions
  // per retained identity and a mix of referenced/unreferenced batches.
  query(`INSERT INTO assets(id,project_id,name)
    SELECT 'scale-'||lpad(n::text,4,'0'),'cleanup-browser','Scale '||n FROM generate_series(1,2400) n;
    INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
    SELECT id,1,'scale-fixture/'||id,'image/png',1,repeat('d',64),clock_timestamp()-interval '1 day'
      FROM assets WHERE id LIKE 'scale-%';
    INSERT INTO documents(id,project_id,space_id,metadata_version)
    VALUES('scale-doc','cleanup-browser','cleanup-space','scale1');
    INSERT INTO document_variants(document_id,locale) VALUES('scale-doc','en');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
    SELECT 'scale-doc','en',n,'scale1','Scale history','Internal','[]',
      jsonb_build_object('schema','kdoc','version',1,'type','document','content',jsonb_build_array(
        jsonb_build_object('id','file','type','attachment','attrs',jsonb_build_object('assetId','scale-'||lpad((2*(1+(n-1)%1200))::text,4,'0'))),
        jsonb_build_object('id','text','type','paragraph','content',jsonb_build_array(jsonb_build_object('type','text','text',repeat('Scale history body. ',12))))))
    FROM generate_series(1,12000) n ORDER BY n;
    ANALYZE assets; ANALYZE asset_content_references; ANALYZE asset_versions;`);

  const plan = JSON.parse(
    query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
    WITH batch AS MATERIALIZED (
      SELECT id,name,metadata_version FROM assets
      WHERE project_id='cleanup-browser' AND id COLLATE "C">'scale-0999' ORDER BY id COLLATE "C" LIMIT 200
    )
    SELECT b.id,b.name,b.metadata_version FROM batch b
    WHERE NOT EXISTS (SELECT 1 FROM asset_content_references r WHERE r.project_id='cleanup-browser' AND r.asset_id=b.id)
      AND NOT EXISTS (SELECT 1 FROM asset_versions v WHERE v.asset_id=b.id
        AND v.created_at>=clock_timestamp()-interval '15 minutes')`),
  )[0];

  const draftPath = `/documents/${doc.documentId}/draft?locale=en`;
  let current = await request("GET", draftPath, 200);
  const sample = async (tag) => {
    const saved = [],
      published = [];
    await Promise.all([
      (async () => {
        for (let i = 0; i < 8; i++) {
          const start = performance.now();
          current = await request(
            "PUT",
            draftPath,
            200,
            {
              title: `${tag} save ${i}`,
              audience: "Public",
              applicableProductVersionIds: [],
              expectedApprovedRevision: null,
              body: emptyBody,
            },
            { "If-Match": current.etag },
          );
          saved.push(performance.now() - start);
        }
      })(),
      (async () => {
        for (let i = 0; i < 8; i++) {
          const start = performance.now();
          await snapshot();
          published.push(performance.now() - start);
        }
      })(),
    ]);
    return { saved, published };
  };
  const baseline = await sample("Baseline");
  const start = performance.now();
  const { body: job } = await request("POST", cleanup, 202, undefined, key());
  const route = cleanup + "/" + job.jobId;
  await poll(async () => {
    const { body } = await request("GET", route, 200);
    return body.state === "scanning" && body.scannedCount > 0;
  }, "multi-batch scan in progress");
  const overlap = await sample("During scan");
  const elapsed = await poll(async () => {
    const { body } = await request("GET", route, 200);
    if (body.state !== "awaiting_confirmation") return null;
    assert.equal(body.candidateCount, 1200);
    assert.equal(body.candidates.length, 50);
    const next = (await request("GET", route + "?after=" + body.nextAfter, 200))
      .body;
    assert.equal(next.candidates.length, 50);
    assert.notEqual(next.candidates[0].assetId, body.candidates[0].assetId);
    return {
      scanned: body.scannedCount,
      candidates: body.candidateCount,
      scanMS: performance.now() - start,
    };
  }, "scaled candidate set");
  await request("POST", route, 200, { action: "cancel" });
  const round = (value) => Math.round(value * 100) / 100;
  const distribution = (samples) => {
    const sorted = [...samples].sort((a, b) => a - b);
    return {
      n: sorted.length,
      medianMS: round((sorted[3] + sorted[4]) / 2),
      maxMS: round(sorted.at(-1)),
    };
  };
  const references = Number(
    query(
      "SELECT count(*) FROM asset_content_references WHERE source_kind='document_revisions' AND asset_id LIKE 'scale-%'",
    ),
  );
  assert.equal(references, 12000);
  const stats = {
    references,
    ...elapsed,
    scanMS: round(elapsed.scanMS),
    batchRows: 200,
    batchPlan: {
      executionMS: plan["Execution Time"],
      sharedHits: plan.Plan["Shared Hit Blocks"],
      sharedReads: plan.Plan["Shared Read Blocks"],
      rows: plan.Plan["Actual Rows"],
    },
    baseline: {
      save: distribution(baseline.saved),
      snapshot: distribution(baseline.published),
    },
    overlapping: {
      save: distribution(overlap.saved),
      snapshot: distribution(overlap.published),
    },
  };
  console.log("PASS: isolated cleanup scale " + JSON.stringify(stats));
}
