// P3-T036 data-cleanup drill (docs/plans/document-links-excerpts-plan.md §4).
//
// One disposable PostgreSQL is migrated to the pre-retirement head (0055), then
// seeded with the cross-site authoring syntax and Publication V2 bodies in all
// six content tables. The drill runs the exact §4.1 precheck and §4.2 rewrite:
// the transaction strips crossSiteDocumentLink marks, replaces
// crossSiteDocumentRef blocks with their author label, normalises version:2 to
// version:1, verifies zero residue and preserved author text, then commits.
// Migration 0056 (drop the three cross-site tables) and 0057 are applied
// afterwards on the same existing database and the physical result is checked.
//
// The script never touches the developer database: every object lives in a
// disposable container removed in `finally`.
// @ts-nocheck -- full-stack harness with ad-hoc docker shapes; the same
// convention as the other end-to-end evidence scripts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";

const root = process.cwd();
const report = {
  startedAt: new Date().toISOString(),
  passes: [],
  unverified: [],
};
const pg = `docfabric-p3t036-cleanup-${process.pid}`;
const db = "p3t036_cleanup";
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${bin} failed: ${result.stderr}`);
  return result.stdout.trim();
};
const docker = (args) => command("docker", args);
const query = (sql) =>
  command(
    "docker",
    [
      "exec",
      "-i",
      pg,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      db,
    ],
    { input: sql },
  );
const markPass = (label) => {
  report.passes.push(label);
  console.log(`PASS: ${label}`);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(label, condition, timeoutMs = 30000, intervalMs = 100) {
  const endedAt = Date.now() + timeoutMs;
  let last;
  while (Date.now() < endedAt) {
    try {
      last = await condition();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await wait(intervalMs);
  }
  throw new Error(
    `${label} did not become true within ${timeoutMs}ms: ${last}`,
  );
}

const kdocCrossSite = (label) => ({
  schema: "kdoc",
  version: 2,
  type: "document",
  content: [
    {
      type: "paragraph",
      id: "b_keep",
      content: [
        {
          type: "text",
          text: "keep-this-author-text",
          marks: [
            {
              type: "crossSiteDocumentLink",
              attrs: {
                occurrenceId: "occ_1",
                siteId: "site_x",
                documentId: "doc_x",
              },
            },
          ],
        },
      ],
    },
    {
      type: "crossSiteDocumentRef",
      id: "b_ref",
      attrs: { label, siteId: "site_x", documentId: "doc_x" },
    },
  ],
});

const jsonb = (value) => {
  const raw = JSON.stringify(value);
  let tag = "dfjson";
  while (raw.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${raw}$${tag}$::jsonb`;
};

try {
  docker([
    "run",
    "-d",
    "--name",
    pg,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${db}`,
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  ]);
  await waitFor(
    "postgres ready",
    () =>
      spawnSync(
        "docker",
        ["exec", pg, "psql", "-U", "postgres", "-d", db, "-c", "SELECT 1"],
        { stdio: "ignore" },
      ).status === 0,
    30000,
  );

  // Pre-retirement head: 0055 keeps the three cross-site tables and accepts
  // the retired syntax that migrations 0056/0057 later remove.
  const migrations = loadMigrations();
  assert.ok(migrations.length >= 57, "migration manifest is shorter than 0057");
  query(migrationSQL(migrations.slice(0, 55)));
  assert.equal(
    query("SELECT count(*) FROM schema_migrations"),
    "55",
    "the pre-retirement database must stop at 0055",
  );
  const tableCountBefore = query(
    "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
  );
  console.log(
    `  pre-retirement schema: 55 migrations / ${tableCountBefore} tables`,
  );

  // ---- seed the dev-baseline shape: 2 working copies + 4 revisions, plus one
  // FAQ and one snippet row so every §4.2 UPDATE statement is exercised.
  query(`
 INSERT INTO organizations(id,name) VALUES('t36org','T36 Cleanup');
 INSERT INTO users(id,display_name) VALUES('t36user','T36 User');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
   VALUES('t36proj','t36org','T36 Cleanup','en','t36c');
 INSERT INTO spaces(id,project_id,name) VALUES('t36space','t36proj','Cleanup Space');
 INSERT INTO documents(id,project_id,space_id,metadata_version)
   VALUES('t36doc_a','t36proj','t36space','t36c'),('t36doc_b','t36proj','t36space','t36c');
 INSERT INTO document_variants(document_id,locale,editorial_state)
   VALUES('t36doc_a','en','draft'),('t36doc_a','fr','draft'),('t36doc_b','en','draft'),('t36doc_b','fr','draft');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
   ('t36doc_a','en','w1','Doc A EN','Public','[]',${jsonb(kdocCrossSite("label-a-en"))}),
   ('t36doc_a','fr','w1','Doc A FR','Public','[]',${jsonb(kdocCrossSite("label-a-fr"))});
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
   ('t36doc_a','en',1,'w1','Doc A EN','Public','[]',${jsonb(kdocCrossSite("label-a-en"))}),
   ('t36doc_a','en',2,'w2','Doc A EN','Public','[]',${jsonb(kdocCrossSite("label-a-en-2"))}),
   ('t36doc_b','en',1,'w1','Doc B EN','Public','[]',${jsonb(kdocCrossSite("label-b-en"))}),
   ('t36doc_b','en',2,'w2','Doc B EN','Public','[]',${jsonb(kdocCrossSite("label-b-en-2"))});
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('t36faq','t36proj','t36c');
 INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES('t36faq','en','draft');
 INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,applicable_product_version_ids,answer)
   VALUES('t36faq','en',1,'w1','How?','Public','[]',${jsonb(kdocCrossSite("label-faq"))});
 INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,applicable_product_version_ids,answer)
   VALUES('t36faq','en','w1','How?','Public','[]',${jsonb(kdocCrossSite("label-faq"))});
 INSERT INTO snippets(id,project_id,name) VALUES('t36snippet','t36proj','Cleanup snippet');
 INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body)
   VALUES('t36snippet',1,'en',${jsonb(kdocCrossSite("label-snippet"))});
 INSERT INTO snippet_working_copies(snippet_id,locale,version,body)
   VALUES('t36snippet','en','w1',${jsonb(kdocCrossSite("label-snippet"))});
`);

  assert.equal(
    query(
      "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('cross_site_handoffs','cross_site_target_snapshots','publication_cross_site_candidates')",
    ),
    "3",
    "the three cross-site tables must exist before migration 0056",
  );

  // ------------------------------------------------ §4.1 precheck
  const precheck = query(`
 SELECT 'document_working_copies' t, count(*) FILTER (WHERE body::text LIKE '%crossSite%') cross_site,
        count(*) FILTER (WHERE body->>'version' = '2') v2 FROM document_working_copies
 UNION ALL SELECT 'document_revisions', count(*) FILTER (WHERE body::text LIKE '%crossSite%'),
        count(*) FILTER (WHERE body->>'version' = '2') FROM document_revisions
 UNION ALL SELECT 'faq_working_copies', count(*) FILTER (WHERE answer::text LIKE '%crossSite%'),
        count(*) FILTER (WHERE answer->>'version' = '2') FROM faq_working_copies
 UNION ALL SELECT 'faq_revisions', count(*) FILTER (WHERE answer::text LIKE '%crossSite%'),
        count(*) FILTER (WHERE answer->>'version' = '2') FROM faq_revisions
 UNION ALL SELECT 'snippet_working_copies', count(*) FILTER (WHERE body::text LIKE '%crossSite%'),
        count(*) FILTER (WHERE body->>'version' = '2') FROM snippet_working_copies
 UNION ALL SELECT 'snippet_revisions', count(*) FILTER (WHERE body::text LIKE '%crossSite%'),
        count(*) FILTER (WHERE body->>'version' = '2') FROM snippet_revisions;`);
  const precheckRows = precheck.split("\n").map((line) => line.split("|"));
  assert.equal(
    precheckRows.length,
    6,
    `precheck must cover six tables: ${precheck}`,
  );
  for (const [table, crossSite, v2] of precheckRows) {
    assert.ok(
      Number(crossSite) > 0,
      `${table} must hold retired syntax before cleanup`,
    );
    assert.ok(Number(v2) > 0, `${table} must hold version:2 before cleanup`);
  }
  console.log(
    `  §4.1 precheck:\n${precheckRows.map((row) => `    ${row.join(" ")}`).join("\n")}`,
  );
  markPass(
    "§4.1 precheck found retired syntax and version:2 in all six content tables",
  );

  // ------------------------------- §4.2 transactional rewrite and verification
  query(`
BEGIN;
ALTER TABLE document_revisions DISABLE TRIGGER USER;
ALTER TABLE faq_revisions DISABLE TRIGGER USER;
ALTER TABLE snippet_revisions DISABLE TRIGGER USER;

CREATE OR REPLACE FUNCTION pg_temp.strip_cross_site(node jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  result jsonb := '{}'::jsonb;
  arr jsonb := '[]'::jsonb;
  k text;
  v jsonb;
  newmarks jsonb;
BEGIN
  CASE jsonb_typeof(node)
    WHEN 'object' THEN
      IF node->>'type' = 'crossSiteDocumentRef' THEN
        RETURN jsonb_build_object(
          'type','paragraph',
          'attrs','{}'::jsonb,
          'content', jsonb_build_array(jsonb_build_object(
            'type','text',
            'text', COALESCE(node->'attrs'->>'label','')
          ))
        );
      END IF;
      FOR k, v IN SELECT * FROM jsonb_each(node) LOOP
        IF k = 'marks' AND jsonb_typeof(v) = 'array' THEN
          SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO newmarks
          FROM jsonb_array_elements(v) AS m(x)
          WHERE x->>'type' <> 'crossSiteDocumentLink';
          IF jsonb_array_length(newmarks) > 0 THEN
            result := result || jsonb_build_object(k, newmarks);
          END IF;
        ELSIF k = 'content' AND jsonb_typeof(v) = 'array' THEN
          SELECT COALESCE(jsonb_agg(pg_temp.strip_cross_site(x)), '[]'::jsonb) INTO arr
          FROM jsonb_array_elements(v) AS c(x);
          result := result || jsonb_build_object(k, arr);
        ELSE
          result := result || jsonb_build_object(k, v);
        END IF;
      END LOOP;
      RETURN result;
    WHEN 'array' THEN
      SELECT COALESCE(jsonb_agg(pg_temp.strip_cross_site(x)), '[]'::jsonb) INTO arr
      FROM jsonb_array_elements(node) AS a(x);
      RETURN arr;
    ELSE
      RETURN node;
  END CASE;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.normalize_kdoc(node jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN node->>'schema' = 'kdoc' AND node->>'version' = '2'
    THEN pg_temp.strip_cross_site(node) || '{"version":1}'::jsonb
    ELSE pg_temp.strip_cross_site(node) END
$$;

UPDATE document_working_copies SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE document_revisions SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE faq_working_copies SET answer = pg_temp.normalize_kdoc(answer)
WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2';
UPDATE faq_revisions SET answer = pg_temp.normalize_kdoc(answer)
WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2';
UPDATE snippet_working_copies SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE snippet_revisions SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';

DO $$
DECLARE
  left_cross integer;
  left_v2 integer;
  kept integer;
  labels integer;
BEGIN
  SELECT (SELECT count(*) FROM document_working_copies WHERE body::text LIKE '%crossSite%')
       + (SELECT count(*) FROM document_revisions WHERE body::text LIKE '%crossSite%')
       + (SELECT count(*) FROM faq_working_copies WHERE answer::text LIKE '%crossSite%')
       + (SELECT count(*) FROM faq_revisions WHERE answer::text LIKE '%crossSite%')
       + (SELECT count(*) FROM snippet_working_copies WHERE body::text LIKE '%crossSite%')
       + (SELECT count(*) FROM snippet_revisions WHERE body::text LIKE '%crossSite%')
    INTO left_cross;
  SELECT (SELECT count(*) FROM document_working_copies WHERE body->>'version' = '2')
       + (SELECT count(*) FROM document_revisions WHERE body->>'version' = '2')
       + (SELECT count(*) FROM faq_working_copies WHERE answer->>'version' = '2')
       + (SELECT count(*) FROM faq_revisions WHERE answer->>'version' = '2')
       + (SELECT count(*) FROM snippet_working_copies WHERE body->>'version' = '2')
       + (SELECT count(*) FROM snippet_revisions WHERE body->>'version' = '2')
    INTO left_v2;
  SELECT (SELECT count(*) FROM document_working_copies WHERE body::text LIKE '%keep-this-author-text%')
       + (SELECT count(*) FROM document_revisions WHERE body::text LIKE '%keep-this-author-text%')
       + (SELECT count(*) FROM faq_working_copies WHERE answer::text LIKE '%keep-this-author-text%')
       + (SELECT count(*) FROM faq_revisions WHERE answer::text LIKE '%keep-this-author-text%')
       + (SELECT count(*) FROM snippet_working_copies WHERE body::text LIKE '%keep-this-author-text%')
       + (SELECT count(*) FROM snippet_revisions WHERE body::text LIKE '%keep-this-author-text%')
    INTO kept;
  SELECT (SELECT count(*) FROM document_working_copies WHERE body::text LIKE '%label-a-en%')
       + (SELECT count(*) FROM document_revisions WHERE body::text LIKE '%label-b-en-2%')
       + (SELECT count(*) FROM faq_working_copies WHERE answer::text LIKE '%label-faq%')
       + (SELECT count(*) FROM snippet_revisions WHERE body::text LIKE '%label-snippet%')
    INTO labels;
  IF left_cross <> 0 OR left_v2 <> 0 OR kept <> 10 OR labels <> 4 THEN
    RAISE EXCEPTION 'cleanup verification failed: cross=% v2=% kept=% labels=%',
      left_cross, left_v2, kept, labels;
  END IF;
END $$;

ALTER TABLE document_revisions ENABLE TRIGGER USER;
ALTER TABLE faq_revisions ENABLE TRIGGER USER;
ALTER TABLE snippet_revisions ENABLE TRIGGER USER;
COMMIT;`);

  // ------------------------------------------- post-commit physical checks
  const residue = query(`
 SELECT
  (SELECT count(*) FROM document_working_copies WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2')
 + (SELECT count(*) FROM document_revisions WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2')
 + (SELECT count(*) FROM faq_working_copies WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2')
 + (SELECT count(*) FROM faq_revisions WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2')
 + (SELECT count(*) FROM snippet_working_copies WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2')
 + (SELECT count(*) FROM snippet_revisions WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2');`);
  assert.equal(residue, "0");
  const versions = query(
    `SELECT DISTINCT body->>'version' FROM document_revisions UNION ALL SELECT DISTINCT answer->>'version' FROM faq_revisions UNION ALL SELECT DISTINCT body->>'version' FROM snippet_revisions;`,
  );
  assert.equal(
    versions.split("\n").every((value) => value === "1"),
    true,
    versions,
  );
  const preserved = query(
    `SELECT body FROM document_working_copies WHERE document_id='t36doc_a' AND locale='en'`,
  );
  assert.match(preserved, /keep-this-author-text/);
  assert.match(preserved, /label-a-en/);
  assert.equal(preserved.includes("crossSite"), false);
  assert.equal(/^\s*2\s*$/m.test(preserved), false);
  // The replacement is a paragraph carrying the author label, never the old block.
  assert.equal(/"type"\s*:\s*"crossSiteDocumentRef"/.test(preserved), false);
  assert.equal(
    (preserved.match(/"type"\s*:\s*"paragraph"/g) ?? []).length >= 2,
    true,
  );
  markPass(
    "§4.2 rewrite committed: crossSiteDocumentLink marks removed, crossSiteDocumentRef blocks became label paragraphs, version:2 normalised to 1, author text preserved",
  );

  // --------------------------- migration 0056/0057 on the same existing database
  query(migrationSQL(migrations));
  assert.equal(
    query("SELECT count(*) FROM schema_migrations"),
    String(migrations.length),
  );
  const crossSiteTables = query(
    "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('cross_site_handoffs','cross_site_target_snapshots','publication_cross_site_candidates')",
  );
  assert.equal(
    crossSiteTables,
    "0",
    "migration 0056 must drop all three cross-site tables",
  );
  const tableCountAfter = query(
    "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
  );
  const diagnostics = query(
    "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='publication_reference_diagnostics'",
  );
  assert.equal(
    diagnostics,
    "1",
    "migration 0057 must add the diagnostics table",
  );
  assert.equal(
    query("SELECT max(version) FROM schema_migrations"),
    String(migrations.length),
  );
  console.log(
    `  post-migration schema: ${migrations.length} migrations / ${tableCountAfter} tables (0057 diagnostics present)`,
  );
  markPass(
    `migrations 0056/0057 applied to the already-populated database: three cross-site tables dropped, ${tableCountAfter} tables, 0057 diagnostics present`,
  );

  console.log(
    "PASS: P3-T036 data-cleanup drill complete (disposable PostgreSQL removed in finally)",
  );
} finally {
  try {
    docker(["rm", "--force", "--volumes", pg]);
  } catch {
    /* already gone */
  }
  fs.writeFileSync(
    path.join(os.tmpdir(), `p3-t036-cleanup-${process.pid}.json`),
    JSON.stringify(report, null, 2),
  );
  console.log("Disposable cleanup database removed");
}
