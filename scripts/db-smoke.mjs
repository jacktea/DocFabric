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
  assert.equal(tableCount, "137");
  const expectedTables = [
    "document_annotation_threads",
    "document_annotation_comments",
    "document_annotation_mentions",
    "mermaid_render_cache",
    "document_transfer_jobs",
    "ai_chunk_embedding_cache",
    "ai_chunk_projection_inbox",
    "organization_ai_settings",
    "project_ai_settings",
    "site_ai_settings",
    "ai_jobs",
    "ai_usage_events",
    "site_runtimes",
    "site_runtime_create_requests",
    "site_entrypoint_create_requests",
    "site_deactivations",
    "site_deactivate_requests",
    "site_entrypoints",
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
    "publication_reference_diagnostics",
    "publication_create_requests",
    "publication_list_snapshots",
    "sites",
    "project_site_pins",
    "site_create_requests",
    "site_list_snapshots",
    "organizations",
    "users",
    "projects",
    "spaces",
    "space_nodes",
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
    "space_folder_create_requests",
    "document_duplicate_requests",
    "document_variant_create_requests",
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
INSERT INTO spaces(id,project_id,name) VALUES ('space','project','Space');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('doc','project','space','doc_1');
INSERT INTO document_variants(document_id,locale) VALUES ('doc','en-US');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES ('doc','en-US','draft_1','Title','Public','${literal}');
UPDATE document_working_copies SET version='draft_2';`);
  assert.match(query("SELECT count(*) FROM document_revisions;"), /\b0\b/);
  assert.equal(
    query(`SELECT body = '${literal}'::jsonb FROM document_working_copies;`),
    "t",
  );
  query(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) SELECT document_id,locale,1,version,title,audience,body FROM document_working_copies;
UPDATE document_variants SET review_revision=1;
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
    query(`SELECT body = '${literal}'::jsonb FROM document_revisions;`),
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
    String(migrations.length),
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
  assert.equal(
    upgradeQuery(
      `SELECT d.id||':'||d.metadata_version||':'||fn.id||':'||fn.metadata_version||':'||(dn.parent_node_id=fn.id)
       FROM space_nodes dn JOIN documents d ON dn.document_id=d.id
       JOIN space_nodes fn ON dn.parent_node_id=fn.id
       WHERE d.id='d_LegacyIdentifier000000000000000000000000001'`,
    ),
    legacyMembership,
  );
  assert.equal(upgradeQuery("SELECT count(*) FROM outbox_events"), events);
  assert.equal(
    upgradeQuery(
      `SELECT (SELECT slug IS NULL FROM documents)
          AND (SELECT slug IS NULL FROM space_nodes WHERE kind='folder')
          AND to_regclass('public.collections') IS NULL
          AND to_regclass('public.collection_documents') IS NULL
          AND to_regclass('public.collection_create_requests') IS NULL
          AND to_regclass('public.collection_list_snapshots') IS NULL`,
    ),
    "t",
  );
  console.log(
    "PASS: 0050 to 0059 upgrade and replay preserve old IDs, tree nodes, metadata bases, outbox, derived usernames, Site org/slug, SiteEntrypoint scheme/primary backfill, the 0053/0054 guards, and retired collection drops.",
  );

  // Explicit 0058 -> 0059 lossless upgrade verification (nested collections,
  // multi-membership deterministic resolution, site_sources & nested site_navigation).
  const upgrade59DB = "docfabric_0058_to_0059_upgrade";
  docker(["exec", container, "createdb", "-U", "postgres", upgrade59DB]);
  const u59Query = (/** @type {string} */ sql) =>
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
      upgrade59DB,
      "-c",
      sql,
    ]);
  const apply59Upgrade = (/** @type {typeof migrations} */ set) => {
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
        upgrade59DB,
      ],
      { input: migrationSQL(set), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  const upTo58 = migrations.filter((m) => m.version <= 58);
  assert.equal(upTo58.at(-1)?.version, 58);
  apply59Upgrade(upTo58);
  u59Query(`
    INSERT INTO organizations(id,name) VALUES ('org59','Org 59');
    INSERT INTO users(id,display_name) VALUES ('u59','Owner 59');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('proj59','org59','Project 59','en','pver');
    INSERT INTO spaces(id,project_id,name) VALUES ('sp59','proj59','Space 59');
    INSERT INTO collections(id,space_id,parent_id,name,slug,position,metadata_version) VALUES
      ('col_root','sp59',NULL,'Root Folder','root-folder',1,'cv1'),
      ('col_child','sp59','col_root','Child Folder','child-folder',1,'cv2'),
      ('col_b_root','sp59',NULL,'Second Root','second-root',2,'cv3');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
      ('doc_primary','proj59','sp59','dv1','doc-primary'),
      ('doc_tie','proj59','sp59','dv2','doc-tie'),
      ('doc_root','proj59','sp59','dv3','doc-root');
    INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES
      ('sp59','col_root','doc_primary',false),
      ('sp59','col_child','doc_primary',true),
      ('sp59','col_root','doc_tie',false),
      ('sp59','col_b_root','doc_tie',false);
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('site59','proj59','org59','site-59','u59','{"name":"Help"}'::jsonb,'sv1');
    INSERT INTO site_sources(site_id,sources,metadata_version) VALUES (
      'site59',
      '[{"kind":"space","label":"All","spaceId":"sp59","collectionId":null},{"kind":"collection","label":"Child","spaceId":"sp59","collectionId":"col_child"}]'::jsonb,
      'ssv1'
    );
    INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES (
      'site59',
      '[
        {"kind":"group","nodeId":"g1","label":"Group","route":"/g","documentId":null,"spaceId":null,"collectionId":null,"children":[
          {"kind":"collection","nodeId":"nc1","label":"Root Ref","route":"/g/root","children":null,"documentId":null,"spaceId":"sp59","collectionId":"col_root"}
        ]},
        {"kind":"page","nodeId":"p1","label":"Parent Page","route":"/p","documentId":"doc_root","spaceId":null,"collectionId":null,"children":[
          {"kind":"collection","nodeId":"nc2","label":"Nested Ref","route":"/p/nested","children":null,"documentId":null,"spaceId":"sp59","collectionId":"col_child"}
        ]}
      ]'::jsonb,
      'snv1'
    );
  `);
  const outboxBefore59 = u59Query("SELECT count(*) FROM outbox_events");
  const auditBefore59 = u59Query("SELECT count(*) FROM core_change_audit");
  apply59Upgrade(migrations);
  apply59Upgrade(migrations);
  assert.equal(
    u59Query("SELECT max(version) FROM schema_migrations"),
    String(migrations.length),
  );
  assert.equal(u59Query("SELECT count(*) FROM outbox_events"), outboxBefore59);
  assert.equal(
    u59Query("SELECT count(*) FROM core_change_audit"),
    auditBefore59,
  );
  assert.equal(
    u59Query(
      `SELECT to_regclass('public.collections') IS NULL
          AND to_regclass('public.collection_documents') IS NULL
          AND to_regclass('public.collection_create_requests') IS NULL
          AND to_regclass('public.collection_list_snapshots') IS NULL`,
    ),
    "t",
  );
  assert.equal(
    u59Query(
      `SELECT string_agg(id||':'||kind||':'||coalesce(parent_node_id,'ROOT')||':'||position||':'||coalesce(name,'')||':'||coalesce(slug,''), ',' ORDER BY id COLLATE "C")
       FROM space_nodes WHERE space_id='sp59'`,
    ),
    "col_b_root:folder:ROOT:2:Second Root:second-root,col_child:folder:col_root:1:Child Folder:child-folder,col_root:folder:ROOT:1:Root Folder:root-folder,doc_primary:document:col_child:1::,doc_root:document:ROOT:3::,doc_tie:document:col_b_root:1::",
  );
  assert.equal(
    u59Query(
      `SELECT sources->0->>'kind' || ':' || (sources->0 ? 'collectionId') || ':' || coalesce(sources->0->>'rootNodeId','NULL')
       || '|' || (sources->1->>'kind') || ':' || (sources->1 ? 'collectionId') || ':' || (sources->1->>'rootNodeId')
       FROM site_sources WHERE site_id='site59'`,
    ),
    "space:false:NULL|subtree:false:col_child",
  );
  assert.equal(
    u59Query(
      `SELECT (nodes->0->'children'->0->>'kind') || ':' || (nodes->0->'children'->0->>'rootNodeId') || ':' || (nodes->0->'children'->0 ? 'collectionId')
       || '|' || (nodes->1->>'kind') || ':' || (nodes->1->'children'->0->>'kind') || ':' || (nodes->1->'children'->0->>'rootNodeId') || ':' || (nodes->1->'children'->0 ? 'collectionId')
       FROM site_navigation WHERE site_id='site59'`,
    ),
    "subtree:col_root:false|page:subtree:col_child:false",
  );
  console.log(
    "PASS: 0058 -> 0059 upgrade preserves nested folders, deterministic document placement, dense positions, subtree source/navigation rewrites, zero extra events, and idempotent replay.",
  );

  // Explicit 0059 -> 0060 lossless product-version retirement verification.
  const upgrade60DB = "docfabric_0059_to_0060_upgrade";
  docker(["exec", container, "createdb", "-U", "postgres", upgrade60DB]);
  const u60Query = (/** @type {string} */ sql, success = true) => {
    const r = spawnSync(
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
        upgrade60DB,
      ],
      { input: sql, encoding: "utf8" },
    );
    assert.equal(r.status === 0, success, r.stderr || r.stdout);
    return (success ? r.stdout : r.stderr).trim();
  };
  const apply60Upgrade = (/** @type {typeof migrations} */ set) => {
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
        upgrade60DB,
      ],
      { input: migrationSQL(set), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  const upTo59 = migrations.filter((m) => m.version <= 59);
  assert.equal(upTo59.at(-1)?.version, 59);
  apply60Upgrade(upTo59);
  u60Query(`
    INSERT INTO organizations(id,name) VALUES ('org60','Org 60');
    INSERT INTO users(id,display_name) VALUES ('u60','Owner 60');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('proj60','org60','Project 60','en','pm60');
    BEGIN;
    SELECT set_config('docfabric.actor_id','u60',true),
           set_config('docfabric.operation','version-create',true),
           set_config('docfabric.mutation_id','mut60_0123456789012345678901234567890123456',true);
    INSERT INTO project_versions(id,project_id,key,name,status,metadata_version)
      VALUES ('pv60_1','proj60','v1','V1','active','pvm1'),
             ('pv60_2','proj60','v2','V2','maintenance','pvm2');
    COMMIT;
    UPDATE projects SET default_product_version_id='pv60_1' WHERE id='proj60';
    INSERT INTO project_version_create_requests(principal_id,project_id,request_key,fingerprint,version_id,response_body,response_etag)
      VALUES ('u60','proj60','rk60','fp60','pv60_1','{}','"pvm1"');
    INSERT INTO project_version_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at)
      VALUES ('pvl60','u60','proj60',50,0,'[]'::jsonb,0,clock_timestamp()+interval '10 minutes');
    INSERT INTO spaces(id,project_id,name) VALUES ('sp60','proj60','Space 60');
    INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('doc60','proj60','sp60','dm60');
    INSERT INTO document_variants(document_id,locale) VALUES ('doc60','en');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body)
      VALUES ('doc60','en','wc60','Guide 60','Public','["pv60_1"]','${literal}');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
      VALUES ('doc60','en',1,'wc60','Guide 60','Public','["pv60_1"]','${literal}');
    INSERT INTO faqs(id,project_id,metadata_version) VALUES ('faq60','proj60','fm60');
    INSERT INTO faq_variants(faq_id,locale) VALUES ('faq60','en');
    INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,applicable_product_version_ids,answer)
      VALUES ('faq60','en','fwc60','Q60','Public','["pv60_1"]','${literal}');
    INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,applicable_product_version_ids,answer)
      VALUES ('faq60','en',1,'fwc60','Q60','Public','["pv60_1"]','${literal}');
    INSERT INTO api_definitions(id,project_id,slug,name,description,applicable_product_version_ids,metadata_version)
      VALUES ('api60','proj60','api-60','API 60','Desc','["pv60_2"]','am60');
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('site60','proj60','org60','site-60','u60','{"name":"Help 60","productVersionId":"pv60_1","accessMode":"public"}'::jsonb,'sm60');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
      VALUES ('pub60_v2','site60','proj60','{"schema":"publication","version":2,"productVersion":{"productVersionId":"pv60_1","label":"V1"}}'::jsonb,'{}'::jsonb,'{}'::jsonb,'u60','pubm60');
    INSERT INTO search_query_metrics(surface,project_id,query_text,space_filter,product_version_filter,result_total)
      VALUES ('admin','proj60','auth','sp60','pv60_1',3);
    INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,locale_filter,result_total)
      VALUES ('reader','site60','pub60_v2','auth','en',1);
  `);
  const outboxBefore60 = u60Query("SELECT count(*) FROM outbox_events;");
  const auditBefore60 = u60Query("SELECT count(*) FROM core_change_audit;");
  assert.equal(outboxBefore60, "2");
  assert.equal(auditBefore60, "2");
  const upTo60 = migrations.filter((m) => m.version <= 60);
  assert.equal(upTo60.at(-1)?.version, 60);
  apply60Upgrade(upTo60);
  apply60Upgrade(upTo60);
  assert.equal(u60Query("SELECT max(version) FROM schema_migrations;"), "60");
  assert.equal(u60Query("SELECT count(*) FROM outbox_events;"), outboxBefore60);
  assert.equal(
    u60Query("SELECT count(*) FROM core_change_audit;"),
    auditBefore60,
  );
  assert.equal(
    u60Query(
      `SELECT to_regclass('public.project_versions') IS NULL
          AND to_regclass('public.project_version_create_requests') IS NULL
          AND to_regclass('public.project_version_list_snapshots') IS NULL
          AND NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'core_version_status')`,
    ),
    "t",
  );
  assert.equal(
    u60Query(
      `SELECT count(*) FROM information_schema.columns
       WHERE table_schema='public' AND (
         (table_name='projects' AND column_name='default_product_version_id')
         OR (table_name='search_query_metrics' AND column_name='product_version_filter')
         OR (table_name IN ('document_working_copies','document_revisions','faq_working_copies','faq_revisions','api_definitions')
             AND column_name='applicable_product_version_ids')
       );`,
    ),
    "0",
  );
  assert.equal(
    u60Query(
      `SELECT (NOT (draft ? 'productVersionId'))
          AND draft->>'name' = 'Help 60'
          AND draft->>'accessMode' = 'public'
       FROM sites WHERE id='site60';`,
    ),
    "t",
  );
  assert.equal(
    u60Query(
      `SELECT (SELECT count(*) FROM document_revisions WHERE document_id='doc60') = 1
          AND (SELECT count(*) FROM faq_revisions WHERE faq_id='faq60') = 1
          AND (SELECT count(*) FROM api_definitions WHERE id='api60') = 1
          AND (SELECT manifest->'productVersion'->>'productVersionId' FROM publications WHERE id='pub60_v2') = 'pv60_1'
          AND (SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind' = 'project_version') = 2`,
    ),
    "t",
  );
  // Rebuilt search_query_metrics_reader_filters constraint works after column drop.
  u60Query(
    `INSERT INTO search_query_metrics(surface,project_id,query_text,space_filter,result_total) VALUES ('admin','proj60','after','sp60',2);
     INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,locale_filter,result_total) VALUES ('reader','site60','pub60_v2','after','en',1);`,
  );
  assert.match(
    u60Query(
      `INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,space_filter,result_total) VALUES ('reader','site60','pub60_v2','bad','sp60',0);`,
      false,
    ),
    /search_query_metrics_reader_filters/,
  );
  console.log(
    "PASS: 0059 -> 0060 upgrade cleans sites.draft, drops 3 version tables, 1 enum and 7 columns, rebuilds search_query_metrics_reader_filters, preserves historical revisions/V2 manifests/audit rows, emits zero synthetic events, and supports idempotent replay.",
  );

  // Explicit 0060 -> 0061 lossless site appearance upgrade verification.
  const upgrade61DB = "docfabric_0060_to_0061_upgrade";
  docker(["exec", container, "createdb", "-U", "postgres", upgrade61DB]);
  const u61Query = (/** @type {string} */ sql, success = true) => {
    const r = spawnSync(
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
        upgrade61DB,
      ],
      { input: sql, encoding: "utf8" },
    );
    assert.equal(r.status === 0, success, r.stderr || r.stdout);
    return (success ? r.stdout : r.stderr).trim();
  };
  const apply61Upgrade = (/** @type {typeof migrations} */ set) => {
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
        upgrade61DB,
      ],
      { input: migrationSQL(set), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  apply61Upgrade(upTo60);
  u61Query(`
    INSERT INTO organizations(id,name) VALUES ('org61','Org 61');
    INSERT INTO users(id,display_name) VALUES ('u61','Owner 61');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('proj61','org61','Project 61','en','pm61');
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('site61','proj61','org61','site-61','u61','{"name":"Help 61","themePreset":"help-center"}'::jsonb,'sm61');
    BEGIN;
    SELECT set_config('docfabric.actor_id','u61',true),
           set_config('docfabric.operation','site-theme-replace',true),
           set_config('docfabric.mutation_id','mut61_0123456789012345678901234567890123456',true);
    INSERT INTO site_theme(site_id,overrides,metadata_version) VALUES (
      'site61',
      '{"brandPrimary":"#2563EB","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,
      'thm61_1'
    );
    COMMIT;
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
      VALUES ('pub61_v3','site61','proj61','{"schema":"publication","version":3}'::jsonb,'{"brandPrimary":"#2563EB"}'::jsonb,'{}'::jsonb,'u61','pubm61');
  `);
  const outboxBefore61 = u61Query("SELECT count(*) FROM outbox_events;");
  const auditBefore61 = u61Query("SELECT count(*) FROM core_change_audit;");
  assert.equal(outboxBefore61, "1");
  assert.equal(auditBefore61, "1");
  apply61Upgrade(migrations.slice(0, 61));
  apply61Upgrade(migrations.slice(0, 61));
  assert.equal(u61Query("SELECT max(version) FROM schema_migrations;"), "61");
  assert.equal(u61Query("SELECT count(*) FROM outbox_events;"), outboxBefore61);
  assert.equal(
    u61Query("SELECT count(*) FROM core_change_audit;"),
    auditBefore61,
  );
  assert.equal(
    u61Query(
      `SELECT (appearance = '{}'::jsonb)
          AND (overrides->>'brandPrimary' = '#2563EB')
          AND (metadata_version = 'thm61_1')
       FROM site_theme WHERE site_id='site61';`,
    ),
    "t",
  );
  assert.equal(
    u61Query(
      `SELECT manifest = '{"schema":"publication","version":3}'::jsonb FROM publications WHERE id='pub61_v3';`,
    ),
    "t",
  );
  u61Query(`
    UPDATE site_theme SET appearance = '{
      "colorMode":"system",
      "homeMode":"portal",
      "contentWidth":"wide",
      "brandSubtitle":"帮助中心",
      "logoAssetId":"ast_logo_1",
      "announcement":{"enabled":true,"text":"上线通知","linkLabel":"详情","linkUrl":"/en/changelog"},
      "hero":{"title":"Welcome","quickTopics":[{"label":"Guide","url":"https://docs.example.test/guide"}]},
      "headerLinks":[{"label":"Docs","url":"/en/docs"}],
      "footer":{"copyright":"© 2026","columns":[{"title":"Resources","links":[{"label":"FAQ","url":"/en/faq"}]}]}
    }'::jsonb WHERE site_id='site61';
  `);
  for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
    [
      `UPDATE site_theme SET appearance = '{"customCss":"body{}"}'::jsonb WHERE site_id='site61';`,
      /closed set/,
    ],
    [
      `UPDATE site_theme SET appearance = '{"colorMode":"neon"}'::jsonb WHERE site_id='site61';`,
      /Invalid Site appearance colorMode/,
    ],
    [
      `UPDATE site_theme SET appearance = '{"headerLinks":[{"label":"XSS","url":"javascript:alert(1)"}]}'::jsonb WHERE site_id='site61';`,
      /safe relative or http\(s\) URL/,
    ],
    [
      `UPDATE site_theme SET overrides = '{"brandPrimary":"bad"}'::jsonb WHERE site_id='site61';`,
      /null or a hex color/,
    ],
    [
      `UPDATE site_theme SET overrides = '{"brandPrimary":null}'::jsonb WHERE site_id='site61';`,
      /is required/,
    ],
  ])) {
    assert.match(u61Query(sql, false), err);
  }
  console.log(
    "PASS: 0060 -> 0061 upgrade adds site_theme.appearance='{}'::jsonb, preserves existing rows/overrides/publications with zero synthetic events, enforces closed appearance/8-token triggers, and supports idempotent replay.",
  );

  // P9-T001: 0061 -> 0062 upgrade preserves all existing rows/events and adds
  // AI foundation tables (all switches default false) with closed config triggers.
  const upgrade62DB = "docfabric_upgrade_0062_probe";
  docker([
    "exec",
    container,
    "psql",
    "-U",
    "postgres",
    "-XAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `CREATE DATABASE ${upgrade62DB};`,
  ]);
  const upTo61 = migrations.slice(0, 61);
  assert.equal(upTo61.at(-1)?.name, "0061_site_appearance.sql");
  /** @param {string} sql @param {boolean} [success] */
  const u62Query = (sql, success = true) => {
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
        upgrade62DB,
      ],
      { input: sql, encoding: "utf8" },
    );
    assert.equal(result.status === 0, success, result.stderr || result.stdout);
    return (success ? result.stdout : result.stderr).trim();
  };
  /** @param {ReturnType<typeof loadMigrations>} set */
  const apply62Upgrade = (set) => {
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
        upgrade62DB,
      ],
      { input: migrationSQL(set), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  apply62Upgrade(upTo61);
  u62Query(`
    INSERT INTO organizations(id,name) VALUES ('org62','Org 62');
    INSERT INTO users(id,display_name) VALUES ('u62','Owner 62');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('proj62','org62','Project 62','en','pm62');
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('site62','proj62','org62','site-62','u62','{"name":"Help 62"}'::jsonb,'sm62');
  `);
  const outboxBefore62 = u62Query("SELECT count(*) FROM outbox_events;");
  const auditBefore62 = u62Query("SELECT count(*) FROM core_change_audit;");
  apply62Upgrade(migrations.slice(0, 62));
  apply62Upgrade(migrations.slice(0, 62));
  assert.equal(u62Query("SELECT max(version) FROM schema_migrations;"), "62");
  assert.equal(
    u62Query("SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
    "130",
  );
  assert.equal(u62Query("SELECT count(*) FROM outbox_events;"), outboxBefore62);
  assert.equal(
    u62Query("SELECT count(*) FROM core_change_audit;"),
    auditBefore62,
  );
  u62Query(`
    INSERT INTO organization_ai_settings(organization_id,metadata_version) VALUES ('org62','org_ai_1');
    INSERT INTO project_ai_settings(project_id,metadata_version) VALUES ('proj62','proj_ai_1');
    INSERT INTO site_ai_settings(site_id,metadata_version) VALUES ('site62','site_ai_1');
    INSERT INTO ai_jobs(id,organization_id,project_id,created_by_user_id,job_type,target_kind,target_id)
      VALUES ('aij62_1','org62','proj62','u62','translate_variant','document_variant','doc_62');
    INSERT INTO ai_usage_events(organization_id,project_id,site_id,actor_user_id,feature,model,prompt_tokens,completion_tokens,latency_ms,status)
      VALUES ('org62','proj62','site62','u62','authoring_rewrite','gpt-4o-mini',120,40,320,'succeeded');
  `);
  assert.equal(
    u62Query(
      `SELECT (NOT enabled) AND (chat_config = '{}'::jsonb) AND (embedding_config = '{}'::jsonb) AND (vision_config = '{}'::jsonb) FROM organization_ai_settings WHERE organization_id='org62';`,
    ),
    "t",
  );
  assert.equal(
    u62Query(
      `SELECT (NOT authoring_enabled) AND (NOT knowledge_assistant_enabled) FROM project_ai_settings WHERE project_id='proj62';`,
    ),
    "t",
  );
  assert.equal(
    u62Query(
      `SELECT (NOT hybrid_search_enabled) AND (NOT reader_qa_enabled) AND (rate_limit_rpm = 20) FROM site_ai_settings WHERE site_id='site62';`,
    ),
    "t",
  );
  for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
    [
      `UPDATE organization_ai_settings SET chat_config='{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","extra":1}'::jsonb WHERE organization_id='org62';`,
      /closed set/,
    ],
    [
      `UPDATE site_ai_settings SET rate_limit_rpm=121 WHERE site_id='site62';`,
      /site_ai_settings_rate_limit_rpm_check/,
    ],
    [
      `INSERT INTO ai_jobs(id,organization_id,project_id,job_type,target_kind,target_id) VALUES ('aij62_bad','org62','proj62','bad_job','document','doc_62');`,
      /ai_jobs_job_type_check/,
    ],
  ])) {
    assert.match(u62Query(sql, false), err);
  }
  console.log(
    "PASS: 0061 -> 0062 upgrade adds 5 AI foundation tables (130 total), defaults all AI switches to false, preserves existing rows/events, enforces triggers/checks, and supports idempotent replay.",
  );

  // P2-T086: 0062 -> 0063 lossless content deletion & trash upgrade verification.
  const upgrade63DB = "docfabric_upgrade_0063_probe";
  docker([
    "exec",
    container,
    "psql",
    "-U",
    "postgres",
    "-XAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `CREATE DATABASE ${upgrade63DB};`,
  ]);
  const upTo62 = migrations.slice(0, 62);
  assert.equal(upTo62.at(-1)?.name, "0062_ai_foundation.sql");
  /** @param {string} sql @param {boolean} [success] */
  const u63Query = (sql, success = true) => {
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
        upgrade63DB,
      ],
      { input: sql, encoding: "utf8" },
    );
    assert.equal(result.status === 0, success, result.stderr || result.stdout);
    return (success ? result.stdout : result.stderr).trim();
  };
  /** @param {ReturnType<typeof loadMigrations>} set */
  const apply63Upgrade = (set) => {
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
        upgrade63DB,
      ],
      { input: migrationSQL(set), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  apply63Upgrade(upTo62);
  u63Query(`
    INSERT INTO organizations(id,name) VALUES ('org63','Org 63');
    INSERT INTO users(id,display_name) VALUES ('u63','Owner 63');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('proj63','org63','Project 63','en-US','pm63');
    INSERT INTO spaces(id,project_id,name) VALUES ('sp63','proj63','Space 63');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
      VALUES ('doc63','proj63','sp63','dm63','getting-started');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
      VALUES ('doc63','sp63','document',NULL,1,'doc63','sn63');
    INSERT INTO document_variants(document_id,locale) VALUES ('doc63','en-US');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
      VALUES ('doc63','en-US','dwc63','Guide 63','Public','${literal}');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
      VALUES ('doc63','en-US',1,'dwc63','Guide 63','Public','${literal}');
    INSERT INTO faqs(id,project_id,metadata_version) VALUES ('faq63','proj63','fm63');
    INSERT INTO faq_variants(faq_id,locale) VALUES ('faq63','en-US');
    INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
      VALUES ('faq63','en-US','fwc63','Q63','Public','${literal}');
    INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
      VALUES ('faq63','en-US',1,'fwc63','Q63','Public','${literal}');
    INSERT INTO api_definitions(id,project_id,slug,name,metadata_version)
      VALUES ('api63','proj63','orders-api','Orders API','am63');
    INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by)
      VALUES ('api63',1,'1.0.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('a',64),'{"operations":0,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','u63');
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('site63','proj63','org63','site-63','u63','{"name":"Help 63"}'::jsonb,'sm63');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
      VALUES ('pub63','site63','proj63','{"schema":"publication","version":3}'::jsonb,'{}'::jsonb,'{}'::jsonb,'u63','pubm63');
    INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content)
      VALUES ('pub63','api63',1,'en-US','apis/api63/r1-en-us.json',repeat('b',64),'application/json',2,'{}'::bytea);
  `);
  const outboxBefore63 = u63Query("SELECT count(*) FROM outbox_events;");
  const auditBefore63 = u63Query("SELECT count(*) FROM core_change_audit;");
  apply63Upgrade(migrations.slice(0, 63));
  apply63Upgrade(migrations.slice(0, 63));
  assert.equal(u63Query("SELECT max(version) FROM schema_migrations;"), "63");
  assert.equal(
    u63Query("SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
    "130",
  );
  assert.equal(u63Query("SELECT count(*) FROM outbox_events;"), outboxBefore63);
  assert.equal(
    u63Query("SELECT count(*) FROM core_change_audit;"),
    auditBefore63,
  );
  assert.equal(
    u63Query(`
      SELECT (SELECT deleted_at IS NULL AND deleted_by IS NULL AND deleted_from_parent_node_id IS NULL FROM documents WHERE id='doc63')
         AND (SELECT deleted_at IS NULL AND deleted_by IS NULL FROM document_variants WHERE document_id='doc63' AND locale='en-US')
         AND (SELECT deleted_at IS NULL AND deleted_by IS NULL FROM faqs WHERE id='faq63')
         AND (SELECT deleted_at IS NULL AND deleted_by IS NULL FROM faq_variants WHERE faq_id='faq63' AND locale='en-US')
         AND (SELECT deleted_at IS NULL AND deleted_by IS NULL FROM api_definitions WHERE id='api63');
    `),
    "t",
  );
  assert.equal(
    u63Query(`
      SELECT count(*) FROM pg_indexes
       WHERE schemaname='public'
         AND indexname IN (
           'documents_space_slug_active_key',
           'api_definitions_project_slug_active_key',
           'documents_space_deleted_idx',
           'document_variants_deleted_idx',
           'faqs_project_deleted_idx',
           'faq_variants_deleted_idx',
           'api_definitions_project_deleted_idx'
         );
    `),
    "7",
  );
  // Soft-deleting doc63 & api63 releases their slugs and allows purging api63 while retaining publication_api_payloads.
  u63Query(`
    DELETE FROM space_nodes WHERE id='doc63';
    UPDATE documents SET deleted_at=now(), deleted_by='u63' WHERE id='doc63';
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
      VALUES ('doc63_new','proj63','sp63','dm63n','getting-started');
    UPDATE api_definitions SET deleted_at=now(), deleted_by='u63' WHERE id='api63';
    INSERT INTO api_definitions(id,project_id,slug,name,metadata_version)
      VALUES ('api63_new','proj63','orders-api','Orders API Reborn','am63n');
    BEGIN;
    SELECT set_config('docfabric.purge_confirmed','true',true);
    DELETE FROM api_definition_revisions WHERE api_definition_id='api63';
    DELETE FROM api_definitions WHERE id='api63';
    COMMIT;
  `);
  assert.equal(
    u63Query(
      "SELECT count(*)||':'||min(octet_length(content)) FROM publication_api_payloads WHERE publication_id='pub63' AND api_definition_id='api63';",
    ),
    "1:2",
  );
  console.log(
    "PASS: 0062 -> 0063 upgrade adds soft-delete columns/indexes, partial unique slugs, controlled purge triggers, preserves historical rows/events/API payloads, and supports idempotent replay.",
  );

  // P9-T007: 0062 -> 0064 and 0063 -> 0064 lossless upgrade verification.
  const runUpgrade64Probe = (
    /** @type {string} */ probeDB,
    /** @type {number} */ startVersion,
  ) => {
    docker([
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `CREATE DATABASE ${probeDB};`,
    ]);
    const prefix = migrations.slice(0, startVersion);
    assert.equal(prefix.at(-1)?.version, startVersion);
    /** @param {string} sql @param {boolean} [success] */
    const q = (sql, success = true) => {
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
          probeDB,
        ],
        { input: sql, encoding: "utf8" },
      );
      assert.equal(
        result.status === 0,
        success,
        result.stderr || result.stdout,
      );
      return (success ? result.stdout : result.stderr).trim();
    };
    /** @param {ReturnType<typeof loadMigrations>} set */
    const applySet = (set) => {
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
          probeDB,
        ],
        { input: migrationSQL(set), encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
    };
    applySet(prefix);
    q(`
      INSERT INTO organizations(id,name) VALUES ('org64','Org 64');
      INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
        VALUES ('proj64','org64','Project 64','en-US','pm64');
      INSERT INTO organization_ai_settings(organization_id,enabled,metadata_version)
        VALUES ('org64',true,'oai64');
    `);
    const outboxBefore = q("SELECT count(*) FROM outbox_events;");
    const auditBefore = q("SELECT count(*) FROM core_change_audit;");
    applySet(migrations.slice(0, 64));
    applySet(migrations.slice(0, 64));
    assert.equal(q("SELECT max(version) FROM schema_migrations;"), "64");
    assert.equal(
      q("SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
      "132",
    );
    assert.equal(q("SELECT count(*) FROM outbox_events;"), outboxBefore);
    assert.equal(q("SELECT count(*) FROM core_change_audit;"), auditBefore);
    q(`
      INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector)
        VALUES ('org64','embed:d3:abc',repeat('a',64),3,ARRAY[0.1,0.2,0.3]::real[]);
      INSERT INTO ai_chunk_projection_inbox(consumer,event_id,project_id,processed_at)
        VALUES ('admin-chunk-projection-v1','evt64_1','proj64',clock_timestamp());
    `);
    assert.equal(q("SELECT count(*) FROM ai_chunk_embedding_cache;"), "1");
    assert.equal(q("SELECT count(*) FROM ai_chunk_projection_inbox;"), "1");
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('org64','embed:d3:abc',repeat('b',64),4,ARRAY[0.1,0.2,0.3]::real[]);`,
        /ai_chunk_embedding_cache_check/,
      ],
      [
        `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('org64','embed:d3:abc','bad-hash',3,ARRAY[0.1,0.2,0.3]::real[]);`,
        /ai_chunk_embedding_cache_content_hash_check/,
      ],
    ])) {
      assert.match(q(sql, false), err);
    }
    console.log(
      `PASS: ${String(startVersion).padStart(4, "0")} -> 0064 upgrade adds ai_chunk_embedding_cache + ai_chunk_projection_inbox (132 total), preserves existing rows/events, enforces checks, and supports idempotent replay.`,
    );
  };
  runUpgrade64Probe("docfabric_upgrade_0062_0064_probe", 62);
  runUpgrade64Probe("docfabric_upgrade_0063_0064_probe", 63);

  console.log(
    `PASS: empty database, ${migrations.length} ordered versions, ${tableCount} tables, replay, drift rejection, transactional DDL rollback, KDoc round trip, independent draft/revision, exact review target, retired product version schema, retained Asset/Snippet history with rotated Asset basis.`,
  );
  console.log(
    "LIMIT: effective ACL, archive enforcement, runtime concurrency/idempotency and publication remain unverified; systematic constraint acceptance lives in pnpm db:constraints.",
  );
} finally {
  docker(["rm", "--force", "--volumes", container]);
  console.log("Disposable PostgreSQL container/anonymous volume removed.");
}
