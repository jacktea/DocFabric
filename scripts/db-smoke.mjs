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
const externalContainer = process.env.DOCFABRIC_PG_CONTAINER?.trim() || "";
const ownsContainer = !externalContainer;
const container = externalContainer || `docfabric-p0-t012-${process.pid}`;
const database =
  process.env.DOCFABRIC_PG_DATABASE?.trim() || "docfabric_migration_smoke";
const forwardDB = ownsContainer
  ? "docfabric_forward_upgrade_probe"
  : `${database}_fwd`;
/** @param {string[]} args */
function docker(args) {
  const r = spawnSync("docker", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
/** @param {string} sql @param {boolean} [success] */
function query(sql, success = true) {
  const r = psql(sql, container, database);
  assert.equal(r.status === 0, success, r.stderr || r.stdout);
  return (success ? r.stdout : r.stderr).trim();
}
try {
  console.log(
    `Database preparation: container=${container} (${ownsContainer ? "owned" : "shared"}); database=${database}; cwd=${process.cwd()}`,
  );
  if (ownsContainer) {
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
      `POSTGRES_DB=${database}`,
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
  } else {
    docker([
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-c",
      `DROP DATABASE IF EXISTS "${database}" WITH (FORCE);`,
    ]);
    docker(["exec", container, "createdb", "-U", "postgres", database]);
  }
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
  assert.equal(tableCount, "142");
  assert.equal(
    query(
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal;",
    ),
    "45",
  );
  const expectedTables = [
    "admin_chunk_projection_queue",
    "analytics_event_days",
    "object_cleanup_tombstones",
    "drawings",
    "drawing_revisions",
    "drawing_content_references",
    "site_distribution_settings",
    "site_redirects",
    "notification_smtp_settings",
    "webhook_subscriptions",
    "webhook_deliveries",
    "webhook_subscription_create_requests",
    "ops_replay_requests",
    "document_annotation_threads",
    "document_annotation_comments",
    "document_annotation_mentions",
    "document_board_versions",
    "document_board_states",
    "document_board_editorial_decisions",
    "document_file_versions",
    "document_file_states",
    "document_file_editorial_decisions",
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
    "publications",
    "publication_faq_payloads",
    "publication_api_payloads",
    "publication_reference_diagnostics",
    "publication_create_requests",
    "sites",
    "project_site_pins",
    "site_create_requests",
    "organizations",
    "users",
    "projects",
    "spaces",
    "space_nodes",
    "documents",
    "document_variants",
    "document_working_copies",
    "document_template_categories",
    "document_templates",
    "project_editorial_settings",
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
    "space_create_requests",
    "space_folder_create_requests",
    "document_duplicate_requests",
    "document_variant_create_requests",
    "document_create_requests",
    "document_editorial_decisions",
    "revision_action_requests",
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
    "snippet_working_copies",
    "snippet_requests",
    "faqs",
    "faq_variants",
    "faq_working_copies",
    "faq_revisions",
    "faq_editorial_decisions",
    "faq_revision_action_requests",
    "faq_requests",
    "faq_categories",
    "faq_category_assignments",
    "api_definitions",
    "api_definition_revisions",
    "api_definition_requests",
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
  assert.equal(
    query("SELECT has_unapproved_changes FROM document_working_copies;"),
    "t",
  );
  query(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) SELECT document_id,locale,1,version,title,audience,body FROM document_working_copies;
UPDATE document_variants SET review_revision=1;`);
  assert.equal(
    query("SELECT has_unapproved_changes FROM document_working_copies;"),
    "t",
  );
  query(
    "UPDATE document_variants SET editorial_state='approved', approved_revision=1;",
  );
  assert.equal(
    query("SELECT has_unapproved_changes FROM document_working_copies;"),
    "f",
  );
  query(
    `UPDATE document_working_copies SET title='Changed Title' WHERE document_id='doc';
     UPDATE documents SET metadata_version='doc_2' WHERE id='doc';`,
  );
  assert.equal(
    query("SELECT has_unapproved_changes FROM document_working_copies;"),
    "t",
  );
  assert.equal(
    query(
      "SELECT body_sha256 ~ '^[0-9a-f]{64}$' AND body_sha256 = public.core_jsonb_sha256(body) FROM document_working_copies WHERE document_id='doc';",
    ),
    "t",
  );
  assert.equal(
    query(
      "SELECT body_sha256 ~ '^[0-9a-f]{64}$' AND body_sha256 = public.core_jsonb_sha256(body) FROM document_revisions WHERE document_id='doc' AND revision_no=1;",
    ),
    "t",
  );
  assert.equal(
    query(
      "SELECT COALESCE(reloptions::text, '') LIKE '%fillfactor=75%' FROM pg_class WHERE oid='public.document_working_copies'::regclass;",
    ),
    "t",
  );
  // Revert title and mutate body, then revert body back to approved revision content to verify O(1) has_unapproved_changes flips t -> f.
  const modifiedBodyLiteral = JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "smoke-p1",
        content: [{ type: "text", text: "modified" }],
      },
    ],
  }).replaceAll("'", "''");
  query(
    `UPDATE document_working_copies SET title='Title', body='${modifiedBodyLiteral}'::jsonb WHERE document_id='doc';`,
  );
  assert.equal(
    query(
      "SELECT has_unapproved_changes FROM document_working_copies WHERE document_id='doc';",
    ),
    "t",
  );
  query(
    `UPDATE document_working_copies SET body='${literal}'::jsonb WHERE document_id='doc';`,
  );
  assert.equal(
    query(
      "SELECT has_unapproved_changes FROM document_working_copies WHERE document_id='doc';",
    ),
    "f",
  );
  assert.equal(
    query("SELECT updated_at > created_at FROM documents WHERE id='doc';"),
    "t",
  );
  query(`INSERT INTO assets(id,project_id,name) VALUES ('asset','project','Image');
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

  // Verify singleton asset_preview_backfill row initialized by v1.0 baseline.
  assert.equal(
    query(
      "SELECT count(*)||':'||min(after_asset_id)||':'||min(after_version)||':'||bool_and(NOT completed) FROM asset_preview_backfill;",
    ),
    "1::0:true",
  );

  // Verify closed site_theme.appearance + 8-token triggers, AI foundation defaults/checks,
  // soft-delete slug release & purge guards, search_query_metrics_reader_filters, and chunk checks
  // on the squashed v1.0 baseline.
  query(`
    INSERT INTO organizations(id,name) VALUES ('smoke_org','Smoke Org');
    INSERT INTO users(id,display_name) VALUES ('smoke_u','Smoke User');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('smoke_proj','smoke_org','Smoke Project','en-US','pm_smoke');
    INSERT INTO spaces(id,project_id,name) VALUES ('smoke_sp','smoke_proj','Smoke Space');
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('smoke_site','smoke_proj','smoke_org','smoke-site','smoke_u','{"name":"Smoke Help"}'::jsonb,'sm_smoke');
    INSERT INTO site_theme(site_id,overrides,metadata_version) VALUES (
      'smoke_site',
      '{"brandPrimary":"#2563EB","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,
      'thm_smoke_1'
    );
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
    }'::jsonb WHERE site_id='smoke_site';
  `);
  for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
    [
      `UPDATE site_theme SET appearance = '{"customCss":"body{}"}'::jsonb WHERE site_id='smoke_site';`,
      /closed set/,
    ],
    [
      `UPDATE site_theme SET appearance = '{"colorMode":"neon"}'::jsonb WHERE site_id='smoke_site';`,
      /Invalid Site appearance colorMode/,
    ],
    [
      `UPDATE site_theme SET appearance = '{"headerLinks":[{"label":"XSS","url":"javascript:alert(1)"}]}'::jsonb WHERE site_id='smoke_site';`,
      /safe relative or http\(s\) URL/,
    ],
    [
      `UPDATE site_theme SET overrides = '{"brandPrimary":"bad"}'::jsonb WHERE site_id='smoke_site';`,
      /null or a hex color/,
    ],
    [
      `UPDATE site_theme SET overrides = '{"brandPrimary":null}'::jsonb WHERE site_id='smoke_site';`,
      /is required/,
    ],
  ])) {
    assert.match(query(sql, false), err);
  }

  query(`
    INSERT INTO organization_ai_settings(organization_id,metadata_version) VALUES ('smoke_org','org_ai_1');
    INSERT INTO project_ai_settings(project_id,metadata_version) VALUES ('smoke_proj','proj_ai_1');
    INSERT INTO site_ai_settings(site_id,metadata_version) VALUES ('smoke_site','site_ai_1');
    INSERT INTO ai_jobs(id,organization_id,project_id,created_by_user_id,job_type,target_kind,target_id)
      VALUES ('aij_smoke_1','smoke_org','smoke_proj','smoke_u','translate_variant','document_variant','doc_smoke');
    INSERT INTO ai_usage_events(organization_id,project_id,site_id,actor_user_id,feature,model,prompt_tokens,completion_tokens,latency_ms,status)
      VALUES ('smoke_org','smoke_proj','smoke_site','smoke_u','authoring_rewrite','gpt-4o-mini',120,40,320,'succeeded');
    INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector)
      VALUES ('smoke_org','embed:d3:abc',repeat('a',64),3,ARRAY[0.1,0.2,0.3]::real[]);
    INSERT INTO ai_chunk_projection_inbox(consumer,event_id,project_id,processed_at)
      VALUES ('admin-chunk-projection-v1','evt_smoke_1','smoke_proj',clock_timestamp());
    INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale,last_event_id)
      VALUES ('smoke_proj','document','smoke_doc_q','en-US','evt_smoke_1');
  `);
  assert.equal(
    query(
      `SELECT (NOT enabled) AND (chat_config = '{}'::jsonb) AND (embedding_config = '{}'::jsonb) AND (vision_config = '{}'::jsonb) FROM organization_ai_settings WHERE organization_id='smoke_org';`,
    ),
    "t",
  );
  assert.equal(
    query(
      `SELECT (NOT authoring_enabled) AND (NOT knowledge_assistant_enabled) FROM project_ai_settings WHERE project_id='smoke_proj';`,
    ),
    "t",
  );
  assert.equal(
    query(
      `SELECT (NOT hybrid_search_enabled) AND (NOT reader_qa_enabled) AND (rate_limit_rpm = 20) FROM site_ai_settings WHERE site_id='smoke_site';`,
    ),
    "t",
  );
  for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
    [
      `UPDATE organization_ai_settings SET chat_config='{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","extra":1}'::jsonb WHERE organization_id='smoke_org';`,
      /closed set/,
    ],
    [
      `UPDATE site_ai_settings SET rate_limit_rpm=121 WHERE site_id='smoke_site';`,
      /site_ai_settings_rate_limit_rpm_check/,
    ],
    [
      `INSERT INTO ai_jobs(id,organization_id,project_id,job_type,target_kind,target_id) VALUES ('aij_bad','smoke_org','smoke_proj','bad_job','document','doc_smoke');`,
      /ai_jobs_job_type_check/,
    ],
    [
      `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('smoke_org','embed:d3:abc',repeat('b',64),4,ARRAY[0.1,0.2,0.3]::real[]);`,
      /ai_chunk_embedding_cache_check/,
    ],
    [
      `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('smoke_org','embed:d3:abc','bad-hash',3,ARRAY[0.1,0.2,0.3]::real[]);`,
      /ai_chunk_embedding_cache_content_hash_check/,
    ],
    [
      `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale) VALUES ('smoke_proj','invalid_kind','smoke_doc_q','en');`,
      /admin_chunk_projection_queue_entity_kind_check/,
    ],
    [
      `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale,attempts) VALUES ('smoke_proj','document','smoke_doc_q2','en',-1);`,
      /admin_chunk_projection_queue_attempts_check/,
    ],
    [
      `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale,dirty_version) VALUES ('smoke_proj','document','smoke_doc_q3','en',0);`,
      /admin_chunk_projection_queue_dirty_version_check/,
    ],
  ])) {
    assert.match(query(sql, false), err);
  }

  // Two-stage deletion, slug release, controlled purge, and search metrics checks.
  query(`
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
      VALUES ('smoke_doc','smoke_proj','smoke_sp','dm_s','getting-started');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
      VALUES ('smoke_doc','smoke_sp','document',NULL,1,'smoke_doc','sn_s');
    INSERT INTO api_definitions(id,project_id,slug,name,metadata_version)
      VALUES ('smoke_api','smoke_proj','orders-api','Orders API','am_s');
    INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by)
      VALUES ('smoke_api',1,'1.0.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('a',64),'{"operations":0,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','smoke_u');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
      VALUES ('smoke_pub','smoke_site','smoke_proj','{"schema":"publication","version":3}'::jsonb,'{}'::jsonb,'{}'::jsonb,'smoke_u','pubm_s');
    INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content)
      VALUES ('smoke_pub','smoke_api',1,'en-US','apis/smoke_api/r1-en-us.json',repeat('b',64),'application/json',2,'{}'::bytea);
    DELETE FROM space_nodes WHERE id='smoke_doc';
    UPDATE documents SET deleted_at=now(), deleted_by='smoke_u' WHERE id='smoke_doc';
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
      VALUES ('smoke_doc_new','smoke_proj','smoke_sp','dm_sn','getting-started');
    UPDATE api_definitions SET deleted_at=now(), deleted_by='smoke_u' WHERE id='smoke_api';
    INSERT INTO api_definitions(id,project_id,slug,name,metadata_version)
      VALUES ('smoke_api_new','smoke_proj','orders-api','Orders API Reborn','am_sn');
    BEGIN;
    SELECT set_config('docfabric.purge_confirmed','true',true);
    DELETE FROM api_definition_revisions WHERE api_definition_id='smoke_api';
    DELETE FROM api_definitions WHERE id='smoke_api';
    COMMIT;
    INSERT INTO search_query_metrics(surface,project_id,query_text,space_filter,result_total)
      VALUES ('admin','smoke_proj','auth','smoke_sp',2);
    INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,locale_filter,result_total)
      VALUES ('reader','smoke_site','smoke_pub','auth','en',1);
  `);
  assert.equal(
    query(
      "SELECT count(*)||':'||min(octet_length(content)) FROM publication_api_payloads WHERE publication_id='smoke_pub' AND api_definition_id='smoke_api';",
    ),
    "1:2",
  );
  assert.match(
    query(
      `INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,space_filter,result_total) VALUES ('reader','smoke_site','smoke_pub','bad','smoke_sp',0);`,
      false,
    ),
    /search_query_metrics_reader_filters/,
  );

  // Forward incremental upgrade probe: 0001..0003 baseline (142 tables) -> 0004..0018 -> 0019 observability audit/DLQ (136 tables / 45 z_core_change) -> synthetic next version.
  if (!ownsContainer) {
    docker([
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-c",
      `DROP DATABASE IF EXISTS "${forwardDB}" WITH (FORCE);`,
    ]);
  }
  docker(["exec", container, "createdb", "-U", "postgres", forwardDB]);
  const forwardQuery = (/** @type {string} */ sql) =>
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
      forwardDB,
      "-c",
      sql,
    ]);
  const applyForward = (/** @type {typeof migrations} */ set) => {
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
        forwardDB,
      ],
      { input: migrationSQL(set), encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  };
  applyForward(migrations.slice(0, 3));
  assert.equal(
    forwardQuery("SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
    "142",
  );
  forwardQuery(`
    INSERT INTO organizations(id,name) VALUES ('fwd_org','Forward Org');
    INSERT INTO users(id,display_name) VALUES ('fwd_u','Forward User');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('fwd_proj','fwd_org','Forward Project','en-US','fpm1');
    INSERT INTO spaces(id,project_id,name) VALUES ('fwd_sp','fwd_proj','Forward Space');
    INSERT INTO assets(id,project_id,name) VALUES ('fwd_ast_1','fwd_proj','Forward Asset');
    INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
      VALUES ('fwd_ast_1',1,'fwd/ast/1','image/png',1,repeat('a',64));
    INSERT INTO drawings(id,project_id,title,current_version,created_by_user_id)
      VALUES ('fwd_drw_1','fwd_proj','Forward Drawing',1,'fwd_u');
    INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px,created_by_user_id)
      VALUES ('fwd_drw_1',1,'fwd_proj','fwd/drw/1.json',repeat('b',64),10,'fwd/drw/1.svg',repeat('c',64),10,100,100,'fwd_u');
    INSERT INTO documents(id,project_id,space_id,metadata_version)
      VALUES ('fwd_doc','fwd_proj','fwd_sp','fdm1');
    INSERT INTO document_variants(document_id,locale) VALUES ('fwd_doc','en-US');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
      VALUES ('fwd_doc','en-US','fwd_wc_1','Forward Doc','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"fwd-img-1","attrs":{"assetId":"fwd_ast_1","alt":"x"}},{"type":"drawingBlock","id":"fwd-drw-1","attrs":{"drawingId":"fwd_drw_1","version":1}}]}'::jsonb);
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
      VALUES ('fwd_doc','en-US',1,'fwd_wc_1','Forward Doc','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"fwd-img-1","attrs":{"assetId":"fwd_ast_1","alt":"x"}},{"type":"drawingBlock","id":"fwd-drw-1","attrs":{"drawingId":"fwd_drw_1","version":1}}]}'::jsonb);
    UPDATE document_variants SET approved_revision=1, editorial_state='approved' WHERE document_id='fwd_doc' AND locale='en-US';
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('fwd_site','fwd_proj','fwd_org','fwd-site','fwd_u','{"name":"Forward Site"}'::jsonb,'fsm1');
    INSERT INTO site_distribution_settings(site_id,metadata_version)
      VALUES ('fwd_site','fdm1');
    INSERT INTO identity_credentials(token_hash,id,user_id,organization_id,name,token_prefix,created_by,expires_at)
      VALUES (repeat('f',64),'fwd_tok','fwd_u','fwd_org','Existing Token','FwdTok12','fwd_u',clock_timestamp()+interval '1 day');
  `);
  const outboxBeforeFwd = forwardQuery("SELECT count(*) FROM outbox_events;");
  applyForward(migrations);
  applyForward(migrations);
  assert.equal(
    forwardQuery("SELECT max(version) FROM schema_migrations;"),
    String(migrations.length),
  );
  assert.equal(
    forwardQuery("SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
    "142",
  );
  assert.equal(
    forwardQuery(
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal;",
    ),
    "45",
  );
  assert.equal(
    forwardQuery("SELECT count(*) FROM outbox_events;"),
    outboxBeforeFwd,
  );
  assert.equal(
    forwardQuery(
      "SELECT bool_and(body_sha256 ~ '^[0-9a-f]{64}$' AND body_sha256 = public.core_jsonb_sha256(body)) FROM document_working_copies;",
    ),
    "t",
  );
  assert.equal(
    forwardQuery(
      "SELECT bool_and(body_sha256 ~ '^[0-9a-f]{64}$' AND body_sha256 = public.core_jsonb_sha256(body)) FROM document_revisions;",
    ),
    "t",
  );
  assert.equal(
    forwardQuery(
      "SELECT array_to_string(asset_ref_ids, ',') || '|' || array_to_string(drawing_refs, ',') || '|' || has_unapproved_changes::text FROM document_working_copies WHERE document_id='fwd_doc' AND locale='en-US';",
    ),
    "fwd_ast_1|fwd_drw_1:1|false",
  );
  assert.equal(
    forwardQuery(
      "SELECT (SELECT count(*) FROM asset_content_references WHERE project_id='fwd_proj' AND source_kind='document_working_copies' AND asset_id='fwd_ast_1') || '|' || (SELECT count(*) FROM drawing_content_references WHERE project_id='fwd_proj' AND source_kind='document_working_copies' AND drawing_id='fwd_drw_1' AND version=1);",
    ),
    "1|1",
  );
  assert.equal(
    forwardQuery(
      "SELECT mcp_enabled FROM site_distribution_settings WHERE site_id='fwd_site';",
    ),
    "t",
  );
  assert.equal(
    forwardQuery(
      "SELECT access_scope FROM identity_credentials WHERE id='fwd_tok';",
    ),
    "read_write",
  );
  forwardQuery(
    `INSERT INTO project_editorial_settings(project_id,metadata_version)
       VALUES ('fwd_proj','fwd_pes_1');`,
  );
  assert.equal(
    forwardQuery(
      "SELECT (unresolved_annotation_policy='warn') AND (rejection_templates='[]'::jsonb) FROM project_editorial_settings WHERE project_id='fwd_proj';",
    ),
    "t",
  );
  forwardQuery(
    `INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload)
       VALUES (gen_random_uuid()::text,'fwd_proj','outbox.probe','fwd_probe','{}'::jsonb);`,
  );
  assert.equal(
    forwardQuery(
      "SELECT replay_count || '|' || (last_replayed_at IS NULL) || '|' || (discarded_at IS NULL) || '|' || (discard_reason IS NULL) FROM outbox_events WHERE project_id='fwd_proj' AND event_type='outbox.probe';",
    ),
    "0|true|true|true",
  );
  forwardQuery(
    `INSERT INTO ops_replay_requests(principal_id,scope_key,operation,request_key,fingerprint,response_status,response_body)
       VALUES ('fwd_u','organization:fwd_org','outbox-dlq-replay','fwd_req_1','fp','200','{}'::jsonb);`,
  );
  assert.equal(
    forwardQuery(
      "SELECT count(*) FROM ops_replay_requests WHERE request_key='fwd_req_1' AND completed_at IS NOT NULL;",
    ),
    "1",
  );
  const outboxBeforeNextProbe = forwardQuery(
    "SELECT count(*) FROM outbox_events;",
  );
  const nextMigration = [
    ...migrations,
    {
      version: migrations.length + 1,
      name: `${String(migrations.length + 1).padStart(4, "0")}_forward_probe.sql`,
      checksum: "a".repeat(64),
      sql: "ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS forward_probe_note text;",
    },
  ];
  applyForward(nextMigration);
  applyForward(nextMigration);
  assert.equal(
    forwardQuery("SELECT max(version) FROM schema_migrations;"),
    String(nextMigration.length),
  );
  assert.equal(
    forwardQuery("SELECT count(*) FROM outbox_events;"),
    outboxBeforeNextProbe,
  );
  assert.equal(
    forwardQuery(
      "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='projects' AND column_name='forward_probe_note';",
    ),
    "1",
  );
  console.log(
    "PASS: v1.0 baseline constraints, soft-delete/purge, AI/appearance checks, and forward incremental upgrade probe pass.",
  );

  console.log(
    `PASS: empty database, ${migrations.length} ordered baseline version, ${tableCount} tables, replay, drift rejection, transactional DDL rollback, KDoc round trip, independent draft/revision, exact review target, retained Asset/Snippet history with rotated Asset basis.`,
  );
  console.log(
    "LIMIT: effective ACL, archive enforcement, runtime concurrency/idempotency and publication remain unverified; systematic constraint acceptance lives in pnpm db:constraints.",
  );
} finally {
  if (ownsContainer) {
    docker(["rm", "--force", "--volumes", container]);
    console.log("Disposable PostgreSQL container/anonymous volume removed.");
  } else {
    for (const db of [database, forwardDB]) {
      spawnSync(
        "docker",
        [
          "exec",
          container,
          "psql",
          "-U",
          "postgres",
          "-XAt",
          "-c",
          `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);`,
        ],
        { stdio: "ignore" },
      );
    }
    console.log(
      `Isolated databases (${database}, ${forwardDB}) removed from shared container ${container}.`,
    );
  }
}
