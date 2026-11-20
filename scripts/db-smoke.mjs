// Real PostgreSQL only. Disposable container, no host port or persistent volume.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  loadMigrations,
  migrationSQL,
  migrationDirectory,
  psql,
} from "./db-migrate.mjs";
const manifest = JSON.parse(
  readFileSync(`${migrationDirectory}/manifest.json`, "utf8"),
);
const container = `docfabric-p0-t012-${process.pid}`;
/** @param {string[]} args */
function docker(args) {
  const r = spawnSync("docker", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
/** @param {string} sql @param {boolean} [success] */
function query(sql, success = true) {
  const r = psql(sql, container);
  assert.equal(r.status === 0, success, r.stderr || r.stdout);
  return (success ? r.stdout : r.stderr).trim();
}
try {
  console.log(
    `Database preparation: container=${container}; database=docfabric_migration_smoke; network=none; no host ports/mounts; cwd=${process.cwd()}`,
  );
  docker([
    "run",
    "--detach",
    "--name",
    container,
    "--network",
    "none",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "--env",
    "POSTGRES_DB=docfabric_migration_smoke",
    manifest.image,
  ]);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    const r = spawnSync(
      "docker",
      ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
      { encoding: "utf8" },
    );
    if (r.status === 0) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(ready, "PostgreSQL readiness timeout");
  console.log(
    "PostgreSQL",
    docker(["exec", container, "psql", "--version"]),
    "image",
    manifest.image,
  );
  assert.match(
    query("SHOW server_version;"),
    new RegExp(manifest.postgresVersion.replaceAll(".", "\\.")),
  );
  assert.match(
    query("SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
    /\b0\b/,
  );
  const migrations = loadMigrations();
  console.log("Initial migration history:\n" + query(migrationSQL(migrations)));
  const tableCount = query(
    "SELECT count(*) FROM pg_tables WHERE schemaname='public';",
  );
  assert.equal(tableCount, "130");
  const expectedTables = [
    "site_runtimes",
    "site_runtime_create_requests",
    "site_entrypoint_create_requests",
    "site_deactivations",
    "site_deactivate_requests",
    "site_entrypoints",
    "publication_cross_site_candidates",
    "cross_site_handoffs",
    "publication_rollbacks",
    "publication_rollback_requests",
    "publication_history_list_snapshots",
    "site_activation_heads",
    "publication_activations",
    "publication_activation_requests",
    "publication_build_intents",
    "site_sources",
    "site_navigation",
    "site_theme",
    "site_previews",
    "site_preview_requests",
    "site_audience_confirmations",
    "site_audience_confirmation_requests",
    "publication_builds",
    "publication_build_artifacts",
    "publication_build_inbox",
    "search_projection_inbox",
    "search_query_metrics",
    "analytics_page_views",
    "analytics_feedback_votes",
    "analytics_daily_page_views",
    "analytics_daily_visitors",
    "analytics_daily_feedback",
    "analytics_daily_searches",
    "publication_build_requests",
    "publication_build_list_snapshots",
    "publications",
    "publication_faq_payloads",
    "publication_api_payloads",
    "publication_create_requests",
    "publication_list_snapshots",
    "sites",
    "project_site_pins",
    "site_create_requests",
    "site_list_snapshots",
    "organizations",
    "users",
    "projects",
    "project_versions",
    "spaces",
    "collections",
    "collection_documents",
    "documents",
    "document_variants",
    "document_working_copies",
    "document_revisions",
    "assets",
    "asset_versions",
    "asset_folders",
    "asset_folder_create_requests",
    "asset_move_requests",
    "snippets",
    "snippet_revisions",
    "outbox_events",
    "core_change_audit",
    "project_memberships",
    "project_team_role_grants",
    "space_role_grants",
    "space_team_role_grants",
    "document_role_grants",
    "schema_migrations",
    "organization_memberships",
    "organization_change_outbox",
    "organization_change_audit",
    "identity_credentials",
    "team_memberships",
    "teams",
    "organization_identity_providers",
    "identity_provider_accounts",
    "oidc_login_states",
    "auth_sessions",
    "auth_login_selections",
    "auth_login_throttles",
    "project_create_requests",
    "project_list_snapshots",
    "space_create_requests",
    "space_list_snapshots",
    "space_owner_candidate_snapshots",
    "collection_create_requests",
    "collection_list_snapshots",
    "project_version_create_requests",
    "project_version_list_snapshots",
    "document_create_requests",
    "document_list_snapshots",
    "project_governance_snapshots",
    "document_editorial_decisions",
    "revision_action_requests",
    "revision_list_snapshots",
    "asset_create_requests",
    "asset_version_create_requests",
    "asset_cleanup_jobs",
    "asset_cleanup_requests",
    "asset_cleanup_candidates",
    "asset_cleanup_objects",
    "asset_content_references",
    "asset_query_cursors",
    "asset_preview_jobs",
    "asset_preview_attempts",
    "asset_preview_backfill",
    "asset_list_snapshots",
    "asset_version_list_snapshots",
    "snippet_working_copies",
    "snippet_requests",
    "snippet_list_snapshots",
    "faqs",
    "faq_variants",
    "faq_working_copies",
    "faq_revisions",
    "faq_editorial_decisions",
    "faq_revision_action_requests",
    "faq_revision_list_snapshots",
    "faq_requests",
    "faq_list_snapshots",
    "faq_categories",
    "faq_category_assignments",
    "api_definitions",
    "api_definition_revisions",
    "api_definition_requests",
    "api_definition_list_snapshots",
    "api_definition_revision_list_snapshots",
    "cross_site_target_snapshots",
  ];
  assert.deepEqual(
    query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;",
    ).split("\n"),
    expectedTables.sort(),
  );
  query(migrationSQL(migrations));
  assert.equal(
    query("SELECT count(*) FROM schema_migrations;"),
    String(migrations.length),
  );
  const drift = migrations.map((m) => ({ ...m }));
  drift[0].checksum = "0".repeat(64);
  assert.match(query(migrationSQL(drift), false), /Migration history mismatch/);
  // A genuinely failing DDL transaction must leave neither a table nor a history row.
  const failure = [
    ...migrations,
    {
      version: migrations.length + 1,
      name: `${String(migrations.length + 1).padStart(4, "0")}_probe.sql`,
      checksum: "f".repeat(64),
      sql: "CREATE TABLE rollback_probe(id int); SELECT 1/0;",
    },
  ];
  assert.match(query(migrationSQL(failure), false), /division by zero/);
  assert.equal(
    query(
      "SELECT to_regclass('public.rollback_probe') IS NULL AS rolled_back;",
    ),
    "t",
  );
  assert.match(
    query("SELECT count(*) FROM schema_migrations;"),
    new RegExp(`\\b${migrations.length}\\b`),
  );
  // Storage round trip of a real formal fixture, plus distinct historical versions.
  const body = JSON.parse(
    readFileSync(
      new URL("../packages/kdoc-schema/examples/valid.json", import.meta.url),
      "utf8",
    ),
  );
  const literal = JSON.stringify(body).replaceAll("'", "''");
  query(`INSERT INTO organizations(id,name) VALUES ('org','Org');
INSERT INTO users(id,display_name) VALUES ('user','User');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('project','org','Project','en-US','meta_1');
INSERT INTO project_versions(id,project_id,key,name) VALUES ('v1','project','v1','V1'),('v2','project','v2','V2');
UPDATE projects SET default_product_version_id='v1';
INSERT INTO spaces(id,project_id,name) VALUES ('space','project','Space');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('doc','project','space','doc_1');
INSERT INTO document_variants(document_id,locale) VALUES ('doc','en-US');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES ('doc','en-US','draft_1','Title','Public','["v1"]','${literal}');
UPDATE document_working_copies SET version='draft_2';`);
  assert.match(query("SELECT count(*) FROM document_revisions;"), /\b0\b/);
  assert.equal(
    query(`SELECT body = '${literal}'::jsonb FROM document_working_copies;`),
    "t",
  );
  query(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) SELECT document_id,locale,1,version,title,audience,applicable_product_version_ids,body FROM document_working_copies;
UPDATE document_variants SET review_revision=1;
UPDATE projects SET default_product_version_id='v2';
INSERT INTO assets(id,project_id,name) VALUES ('asset','project','Image');
INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('asset',1,'asset/1','image/png',1,repeat('a',64)),('asset',2,'asset/2','image/png',2,repeat('b',64));
INSERT INTO snippets(id,project_id,name) VALUES ('snippet','project','Snippet');
INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES ('snippet',1,'en-US','${literal}',now(),'user'),('snippet',2,'en-US','${literal}',now(),'user'),('snippet',2,'zh-CN','${literal}',now(),'user');`);
  assert.match(
    query(
      `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES ('snippet',2,'en-US','${literal}');`,
      false,
    ),
    /duplicate key/,
  );
  assert.equal(
    query(
      "SELECT applicable_product_version_ids = '[\"v1\"]'::jsonb AS preserved FROM document_revisions;",
    ),
    "t",
  );
  assert.match(query("SELECT count(*) FROM asset_versions;"), /\b2\b/);
  // P1-T007: appending a version rotates the identity's concurrency basis.
  assert.equal(
    query(
      "SELECT metadata_version <> 'migrated' FROM assets WHERE id='asset';",
    ),
    "t",
  );
  assert.match(query("SELECT count(*) FROM snippet_revisions;"), /\b3\b/);
  const slugUpgradeDB = "docfabric_slug_upgrade";
  docker(["exec", container, "createdb", "-U", "postgres", slugUpgradeDB]);
  const upgradeQuery = (/** @type {string} */ sql) =>
    docker([
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      slugUpgradeDB,
      "-c",
      sql,
    ]);
  const previous = migrations.filter((migration) => migration.version <= 50);
  assert.equal(previous.at(-1)?.version, 50);
  // migrationSQL uses psql meta-commands and requires stdin.
  const applyUpgrade = (/** @type {typeof migrations} */ set) => {
    const result = spawnSync(
      "docker",
      [
        "exec",
        "-i",
        container,
        "psql",
        "-U",
        "postgres",
        "-XAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-d",
        slugUpgradeDB,
      ],
      { input: migrationSQL(set), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  applyUpgrade(previous);
  upgradeQuery(`
    INSERT INTO organizations(id,name) VALUES ('old-org','Org');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('old-project','old-org','Project','en','basis');
    INSERT INTO spaces(id,project_id,name) VALUES ('old-space','old-project','Space');
    INSERT INTO documents(id,project_id,space_id,metadata_version)
      VALUES ('d_LegacyIdentifier000000000000000000000000001','old-project','old-space','document-basis');
    INSERT INTO collections(id,space_id,name,metadata_version)
      VALUES ('c_LegacyIdentifier000000000000000000000000001','old-space','Collection','collection-basis');
    INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary)
      VALUES ('old-space','c_LegacyIdentifier000000000000000000000000001','d_LegacyIdentifier000000000000000000000000001',true);
    INSERT INTO users(id,display_name,email) VALUES
      ('legacy-user-1','One','jane.doe@example.test'),
      ('legacy-user-2','Two','jane.doe@other.test'),
      ('legacy-user-3','Three','+tag@example.test'),
      ('legacy-user-4','Four',NULL);
  `);
  const membershipQuery = `SELECT d.id||':'||d.metadata_version||':'||c.id||':'||c.metadata_version||':'||m.is_primary
    FROM collection_documents m JOIN documents d ON m.document_id=d.id
    JOIN collections c ON m.collection_id=c.id`;
  const legacyMembership = upgradeQuery(membershipQuery);
  const events = upgradeQuery("SELECT count(*) FROM outbox_events");
  const upTo51 = migrations.filter((migration) => migration.version <= 51);
  assert.equal(upTo51.at(-1)?.version, 51);
  applyUpgrade(upTo51);
  applyUpgrade(upTo51);
  assert.equal(
    upgradeQuery("SELECT max(version) FROM schema_migrations"),
    "51",
  );
  assert.equal(
    upgradeQuery(
      "SELECT string_agg(id||':'||coalesce(username,'NULL'), ',' ORDER BY id COLLATE \"C\") FROM users WHERE id LIKE 'legacy-user-%'",
    ),
    "legacy-user-1:jane.doe,legacy-user-2:jane.doe-2,legacy-user-3:tag,legacy-user-4:NULL",
  );
  // Seed pre-0052 sites, site_entrypoints and site_list_snapshots to verify 0051 -> 0052 backfill.
  upgradeQuery(`
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('old-project-2','old-org','Project Two','en','basis2');
    INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version,created_at) VALUES
      ('old-site-1','old-project','legacy-user-1','{"name":"Help Center"}'::jsonb,'smeta1','2026-10-01T00:00:00Z'),
      ('old-site-2','old-project-2','legacy-user-1','{"name":"Help Center"}'::jsonb,'smeta2','2026-10-02T00:00:00Z'),
      ('old-site-3','old-project','legacy-user-1','{"name":"帮助中心"}'::jsonb,'smeta3','2026-10-03T00:00:00Z');
    INSERT INTO site_entrypoints(id,site_id,host,base_path,renderer_url,priority,verified,verified_at,metadata_version) VALUES
      ('old-ept-1','old-site-1','localhost:4321','/docs','http://127.0.0.1:4321',5,true,clock_timestamp(),'em1'),
      ('old-ept-2','old-site-1','docs.example.test','','https://renderer.internal',10,true,clock_timestamp(),'em2'),
      ('old-ept-3','old-site-2','sub.example.test','','https://renderer.internal',1,false,NULL,'em3');
    INSERT INTO site_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at)
      VALUES ('old-site-list','legacy-user-1','old-project',50,0,'[{"siteId":"old-site-1","projectId":"old-project"}]'::jsonb,0,clock_timestamp()+interval '10 minutes');
  `);
  applyUpgrade(migrations);
  applyUpgrade(migrations);
  assert.equal(
    upgradeQuery("SELECT max(version) FROM schema_migrations"),
    "54",
  );
  assert.equal(
    upgradeQuery(
      "SELECT string_agg(id||':'||organization_id||':'||slug||':'||metadata_version, ',' ORDER BY id COLLATE \"C\") FROM sites",
    ),
    `old-site-1:old-org:help-center:smeta1,old-site-2:old-org:help-center-2:smeta2,old-site-3:old-org:${upgradeQuery("SELECT 'site-'||left(encode(sha256(convert_to('old-site-3','UTF8')),'hex'),12)")}:smeta3`,
  );
  assert.equal(
    upgradeQuery(
      "SELECT string_agg(id||':'||scheme||':'||kind||':'||is_primary, ',' ORDER BY id COLLATE \"C\") FROM site_entrypoints",
    ),
    "old-ept-1:http:custom_domain:false,old-ept-2:https:custom_domain:true,old-ept-3:https:custom_domain:false",
  );
  assert.equal(
    upgradeQuery(
      "SELECT items->0->>'slug' FROM site_list_snapshots WHERE handle='old-site-list'",
    ),
    "help-center",
  );
  assert.equal(upgradeQuery(membershipQuery), legacyMembership);
  assert.equal(upgradeQuery("SELECT count(*) FROM outbox_events"), events);
  assert.equal(
    upgradeQuery(
      "SELECT (SELECT slug IS NULL FROM documents) AND (SELECT slug IS NULL FROM collections)",
    ),
    "t",
  );
  console.log(
    "PASS: 0050 to 0054 upgrade and replay preserve old IDs, membership, metadata bases, outbox, derived usernames, Site org/slug, SiteEntrypoint scheme/primary backfill, the 0053 restore guard and the 0054 release schema.",
  );
  console.log(
    `PASS: empty database, ${migrations.length} ordered versions, ${tableCount} tables, replay, drift rejection, transactional DDL rollback, KDoc round trip, independent draft/revision, exact review target, future-only version default, retained Asset/Snippet history with rotated Asset basis.`,
  );
  console.log(
    "LIMIT: effective ACL, archive enforcement, runtime concurrency/idempotency and publication remain unverified; systematic constraint acceptance lives in pnpm db:constraints.",
  );
} finally {
  docker(["rm", "--force", "--volumes", container]);
  console.log("Disposable PostgreSQL container/anonymous volume removed.");
}
