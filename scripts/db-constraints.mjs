// Real PostgreSQL only. P0-T013 constraint acceptance: fresh install and idempotent
// replay paths in one disposable container, then positive and negative cases.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  loadMigrations,
  migrationSQL,
  migrationDirectory,
} from "./db-migrate.mjs";
const manifest = JSON.parse(
  readFileSync(`${migrationDirectory}/manifest.json`, "utf8"),
);
const externalContainer = process.env.DOCFABRIC_PG_CONTAINER?.trim() || "";
const ownsContainer = !externalContainer;
const container = externalContainer || `docfabric-p0-t013-${process.pid}`;
const FRESH =
  process.env.DOCFABRIC_PG_DATABASE?.trim() || "docfabric_migration_smoke";
const UPGRADE =
  process.env.DOCFABRIC_PG_UPGRADE_DATABASE?.trim() ||
  (ownsContainer ? "docfabric_upgrade_probe" : `${FRESH}_upgrade`);
const guards = [
  "publication_rollbacks_immutable",
  "publication_rollback_scope",
  "site_rollback_pointer_guard",
  "document_revisions_immutable",
  "document_revisions_monotonic_insert",
  "asset_versions_immutable",
  "snippet_revisions_guard",
  "snippet_revisions_monotonic_insert",
  "document_editorial_decisions_immutable",
  "document_editorial_context_changed",
  "assets_project_immutable",
  "asset_versions_monotonic_insert",
  "asset_versions_rotate_asset",
  "snippets_identity_guard",
  "snippet_draft_changed",
  "snippet_revision_changed",
  "snippet_draft_basis",
  "a_snippet_revision_lock",
  "core_change_audit_immutable",
  "core_change_envelope_immutable",
  "sites_identity_guard",
  "site_pin_scope",
  "site_source_scope",
  "site_navigation_shape",
  "site_theme_shape",
  "site_appearance_shape",
  "publications_immutable",
  "publications_snapshot_no_monotonic_insert",
  "site_preview_scope",
  "site_previews_immutable",
  "publication_build_guard",
  "publication_build_artifacts_immutable",
  "site_audience_confirmation_scope",
  "site_audience_confirmation_shape",
  "publication_activations_immutable",
  "publication_build_intent_scope",
  "site_activation_head_scope",
  "publication_activation_scope",
  "site_activation_pointer_guard",
  // Only single-trigger guard names: faq_archive_guard is installed on three
  // tables and is asserted behaviorally in the FAQ block instead.
  "faq_editorial_decisions_immutable",
  "faq_editorial_context_changed",
  "faq_approval_context_changed",
  "faq_revisions_immutable",
  "faq_revisions_monotonic_insert",
  "faq_identity_guard",
  "faq_category_identity_guard",
  "faq_category_write_guard",
  "faq_category_assignment_guard",
  "site_runtimes_identity_guard",
  "sites_org_slug_guard",
  "site_entrypoints_scope_guard",
  "space_node_hierarchy",
  "organization_ai_settings_shape",
  "publication_api_payloads_target_guard",
  "drawings_project_immutable",
  "drawing_revisions_monotonic_insert",
  "drawing_revisions_immutable",
  "document_template_categories_identity_guard",
  "document_template_categories_reset_templates",
  "document_templates_identity_guard",
  "document_variants_clear_assigned_at",
  "documents_kind_immutable",
  "document_variants_kdoc_only",
  "document_working_copies_kdoc_only",
  "document_revisions_kdoc_only",
  "document_file_states_kind_guard",
  "document_file_versions_monotonic_insert",
  "document_file_versions_immutable",
  "document_file_editorial_decisions_immutable",
  "document_board_states_kind_guard",
  "document_board_versions_monotonic_insert",
  "document_board_versions_immutable",
  "document_board_editorial_decisions_immutable",
];
/** @param {string[]} args */
function docker(args) {
  const r = spawnSync("docker", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
/** @param {string} database @param {string} sql @param {boolean} [success] */
function query(database, sql, success = true) {
  const r = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-A",
      "-t",
      "--set",
      "ON_ERROR_STOP=on",
      "--dbname",
      database,
    ],
    { input: sql, encoding: "utf8" },
  );
  assert.equal(r.status === 0, success, r.stderr || r.stdout);
  return (success ? r.stdout : r.stderr).trim();
}
const body = JSON.parse(
  readFileSync(
    new URL("../packages/kdoc-schema/examples/valid.json", import.meta.url),
    "utf8",
  ),
);
const literal = JSON.stringify(body).replaceAll("'", "''");
/** Shared acceptance suite; runs identically on both database paths. @param {string} db */
function suite(db) {
  query(
    db,
    `INSERT INTO organizations(id,name) VALUES ('org','Org');
INSERT INTO users(id,display_name) VALUES ('user','User'),('user2','User 2');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('project','org','Project','en-US','meta_1'),('project2','org','Project 2','en-US','meta_2');
INSERT INTO spaces(id,project_id,name) VALUES ('space','project','Space'),('space2','project','Space 2'),('space3','project2','P2 Space');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('doc','project','space','doc_1');
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,document_id,metadata_version) VALUES ('col_a','space','folder',NULL,1,'A',NULL,'sn_a'),('col_b','space','folder',NULL,2,'B',NULL,'sn_b'),('col_c','space2','folder',NULL,1,'C',NULL,'sn_c'),('doc','space','document',NULL,3,NULL,'doc','sn_doc');
INSERT INTO document_variants(document_id,locale) VALUES ('doc','en-US'),('doc','zh-CN');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES ('doc','en-US','draft_1','Title','Public','${literal}'),('doc','zh-CN','draft_1','标题','Public','${literal}');
INSERT INTO assets(id,project_id,name,default_alt_text) VALUES ('asset','project','Image','alt');
INSERT INTO snippets(id,project_id,name) VALUES ('snippet','project','Snippet');`,
  );
  // P2-T050: generated slugs lengthen on a real prefix collision. SQL
  // independently enforces scope, immutability and valid owner assignment.
  query(
    db,
    `INSERT INTO spaces(id,project_id,name,slug) VALUES
      ('slug-reservation','project','Slug reservation',
       'space-' || left(encode(sha256(convert_to('slug-generated','UTF8')),'hex'),12));
     INSERT INTO spaces(id,project_id,name) VALUES ('slug-generated','project','Automatic');`,
  );
  assert.equal(
    query(
      db,
      `SELECT length(slug)||'|'||default_audience||'|'||description
       FROM spaces WHERE id='slug-generated' AND default_locale IS NULL
       AND owner_user_id IS NULL AND owner_team_id IS NULL;`,
    ),
    "19|Customer|",
  );
  for (const [sql, error] of [
    [
      `INSERT INTO spaces(id,project_id,name,slug) VALUES ('slug-duplicate','project','Duplicate',
       (SELECT slug FROM spaces WHERE id='slug-generated'))`,
      /spaces_project_slug_key/,
    ],
    [
      `INSERT INTO spaces(id,project_id,name,slug) VALUES ('slug-invalid','project','Invalid','a--b')`,
      /spaces_slug_shape/,
    ],
    [
      `UPDATE spaces SET slug='slug-renamed' WHERE id='space'`,
      /Space slug is immutable/,
    ],
    [
      `UPDATE spaces SET owner_user_id='user2' WHERE id='space'`,
      /Invalid Space owner user/,
    ],
    [
      `UPDATE spaces SET owner_team_id='missing-team' WHERE id='space'`,
      /Invalid Space owner Team/,
    ],
  ]) {
    assert.match(query(db, String(sql), false), /** @type {RegExp} */ (error));
  }
  // P3-T001 storage guards complement HTTP admission and conditional writes.
  query(
    db,
    `INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version) VALUES
    ('site_a','project','user','{}','site0'),('site_b','project2','user','{}','site0');
    INSERT INTO project_site_pins(project_id,site_ids,metadata_version) VALUES('project',ARRAY['site_a']::core_id[],'pins0');`,
  );
  assert.match(
    query(
      db,
      "UPDATE sites SET project_id='project2' WHERE id='site_a'",
      false,
    ),
    /Site identity and Project are immutable/,
  );
  assert.match(
    query(
      db,
      "UPDATE project_site_pins SET site_ids=ARRAY['site_b']::core_id[] WHERE project_id='project'",
      false,
    ),
    /unique same-Project/,
  );
  assert.match(
    query(
      db,
      "UPDATE project_site_pins SET site_ids=ARRAY['site_a','site_a']::core_id[] WHERE project_id='project'",
      false,
    ),
    /unique same-Project/,
  );
  assert.match(
    query(
      db,
      "UPDATE project_site_pins SET site_ids=ARRAY['site_a','site_a','site_a','site_a']::core_id[] WHERE project_id='project'",
      false,
    ),
    /unique same-Project|check constraint/,
  );
  // P3-T002 / P2-T074 source scope guards: same-Space/Project references, no duplicates, no retired Collection fields.
  query(
    db,
    `INSERT INTO site_sources(site_id,sources,metadata_version) VALUES ('site_a',
      '[{"kind":"space","label":"Space","spaceId":"space","rootNodeId":null},
        {"kind":"subtree","label":"Col","spaceId":"space","rootNodeId":"col_a"}]'::jsonb,
      'src0');`,
  );
  // Document node is also a valid subtree root inside the same Space.
  query(
    db,
    `UPDATE site_sources SET sources='[{"kind":"subtree","label":"DocRoot","spaceId":"space","rootNodeId":"doc"}]'::jsonb WHERE site_id='site_a'`,
  );
  assert.match(
    query(
      db,
      `UPDATE site_sources SET sources='[{"kind":"collection","label":"Legacy","spaceId":"space","collectionId":"col_a"}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Legacy collectionId is retired|Unknown site source kind/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_sources SET sources='[{"kind":"space","label":"Space","spaceId":"space","collectionId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Legacy collectionId is retired/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_sources SET sources='[{"kind":"space","label":"A","spaceId":"space","rootNodeId":null},{"kind":"space","label":"B","spaceId":"space","rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Duplicate site source scope/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_sources SET sources='[{"kind":"subtree","label":"X","spaceId":"space","rootNodeId":"col_c"}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Subtree source must reference a Space node in the named Space/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_sources SET sources='[{"kind":"space","label":"X","spaceId":"space3","rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Space source must belong to the Site Project/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_sources SET sources='[{"kind":"space","label":"X","spaceId":"space","rootNodeId":"col_a"}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Space sources carry no rootNodeId/,
  );
  query(
    db,
    `UPDATE site_sources SET sources='[{"kind":"space","label":"Space","spaceId":"space","rootNodeId":null},{"kind":"subtree","label":"Col","spaceId":"space","rootNodeId":"col_a"}]'::jsonb WHERE site_id='site_a'`,
  );
  // P3-T003 / P2-T074 navigation shape guards: bounded tree, unique ids/routes,
  // kind shape (subtree) and same-Project references — trusted direct SQL included.
  query(
    db,
    `INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES ('site_a',
      '[{"kind":"group","nodeId":"n_root","label":"快速开始","route":"/getting-started",
         "children":[{"kind":"page","nodeId":"n_overview","label":"产品介绍","route":"/getting-started/overview","children":null,"documentId":"doc","spaceId":null,"rootNodeId":null}],
         "documentId":null,"spaceId":null,"rootNodeId":null},
        {"kind":"subtree","nodeId":"n_admin","label":"管理员指南","route":"/admin","children":null,"documentId":null,"spaceId":"space","rootNodeId":"col_a"}]'::jsonb,
      'nav0');`,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"collection","nodeId":"n_col","label":"C","route":"/col","children":null,"documentId":null,"spaceId":"space","collectionId":"col_a"}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Legacy collectionId is retired|Unknown navigation node kind/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"subtree","nodeId":"n_col","label":"C","route":"/col","children":null,"documentId":null,"spaceId":"space","rootNodeId":"col_a","collectionId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Legacy collectionId is retired/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"page","nodeId":"n1","label":"A","route":"/same","children":null,"documentId":"doc","spaceId":null,"rootNodeId":null},{"kind":"page","nodeId":"n2","label":"B","route":"/same","children":null,"documentId":"doc","spaceId":null,"rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /routes are tree-unique/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"page","nodeId":"n1","label":"A","route":"/one","children":null,"documentId":"doc","spaceId":null,"rootNodeId":null},{"kind":"page","nodeId":"n1","label":"B","route":"/two","children":null,"documentId":"doc","spaceId":null,"rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /node ids are tree-unique/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"page","nodeId":"n1","label":"Home","route":"/","children":null,"documentId":"doc","spaceId":null,"rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /non-home route/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"folder","nodeId":"n1","label":"A","route":"/a","children":null,"documentId":null,"spaceId":null,"rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Unknown navigation node kind/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"page","nodeId":"n1","label":"X","route":"/x","children":null,"documentId":"doc2","spaceId":null,"rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Page nodes link a Document of the Site Project/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"subtree","nodeId":"n1","label":"C","route":"/c","children":null,"documentId":null,"spaceId":"space2","rootNodeId":"col_a"}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Subtree references name a Space node in the named Space/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"subtree","nodeId":"n1","label":"C","route":"/c","children":null,"documentId":null,"spaceId":"space3","rootNodeId":"col_c"}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /Subtree references name a Space node in the named Space/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_navigation SET nodes='[{"kind":"group","nodeId":"g1","label":"G","route":"/g","children":[{"kind":"group","nodeId":"g2","label":"G","route":"/g/h","children":[{"kind":"group","nodeId":"g3","label":"G","route":"/g/h/i","children":[{"kind":"group","nodeId":"g4","label":"G","route":"/g/h/i/j","children":[{"kind":"page","nodeId":"p5","label":"Deep","route":"/g/h/i/j/k","children":null,"documentId":"doc","spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /depth is bounded at 4/,
  );
  {
    const many = Array.from({ length: 100001 }, (_, i) =>
      JSON.stringify({
        kind: "page",
        nodeId: `n${i}`,
        label: `L${i}`,
        route: `/p${i}`,
        children: null,
        documentId: "doc",
        spaceId: null,
        rootNodeId: null,
      }),
    ).join(",");
    assert.match(
      query(
        db,
        `UPDATE site_navigation SET nodes='[${many}]'::jsonb WHERE site_id='site_a'`,
        false,
      ),
      /bounded at 100000 nodes/,
    );
  }
  // P3-T004 theme shape guards: closed eight-token object, each value null or
  // a six-digit hex color — trusted direct SQL included.
  query(
    db,
    `INSERT INTO site_theme(site_id,overrides,metadata_version) VALUES ('site_a',
      '{"brandPrimary":"#4338CA","pageBackground":null,"bodyText":null,"bodyLink":null,
        "sidebarBackground":"#F8FAFC","mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,
      'theme0');`,
  );
  assert.match(
    query(
      db,
      `UPDATE site_theme SET overrides='{"brandPrimary":"purple","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /null or a hex color/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_theme SET overrides='{"brandPrimary":"#438","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /null or a hex color/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_theme SET overrides='{"brandPrimary":"#4338CA;background:url(x)","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /null or a hex color/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_theme SET overrides='{"brandPrimary":null,"pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null,"customCss":"body{}"}'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /closed set/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_theme SET overrides='{"brandPrimary":null,"pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null}'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /is required/,
  );
  assert.match(
    query(
      db,
      `UPDATE site_theme SET overrides='[]'::jsonb WHERE site_id='site_a'`,
      false,
    ),
    /overrides are an object/,
  );
  // P3-T038: 0061 controlled site_theme.appearance shape guards while keeping
  // core_site_theme_shape() 8-token checks intact.
  assert.equal(
    query(
      db,
      `SELECT appearance = '{}'::jsonb FROM site_theme WHERE site_id='site_a';`,
    ),
    "t",
  );
  query(
    db,
    `UPDATE site_theme SET appearance='{
      "colorMode":"system",
      "homeMode":"portal",
      "contentWidth":"wide",
      "brandSubtitle":"帮助中心",
      "logoAssetId":"asset",
      "darkLogoAssetId":null,
      "faviconAssetId":"asset",
      "announcement":{"enabled":true,"text":"Welcome","linkLabel":"Read","linkUrl":"/en/docs"},
      "hero":{"title":"Docs","subtitle":"Guides","cliCommand":"npx docfabric","quickTopics":[{"label":"Start","url":"https://docs.example.test/start"}]},
      "headerLinks":[{"label":"Home","url":"/"},{"label":"API","url":"/en/api"}],
      "footer":{"copyright":"© 2026","columns":[{"title":"Docs","links":[{"label":"Guide","url":"/en/guide"}]}]}
    }'::jsonb WHERE site_id='site_a';`,
  );
  for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
    [
      `UPDATE site_theme SET appearance='[]'::jsonb WHERE site_id='site_a'`,
      /appearance is an object/,
    ],
    [
      `UPDATE site_theme SET appearance='{"customCss":"body{}"}'::jsonb WHERE site_id='site_a'`,
      /closed set/,
    ],
    [
      `UPDATE site_theme SET appearance='{"colorMode":"neon"}'::jsonb WHERE site_id='site_a'`,
      /Invalid Site appearance colorMode/,
    ],
    [
      `UPDATE site_theme SET appearance='{"homeMode":"grid"}'::jsonb WHERE site_id='site_a'`,
      /Invalid Site appearance homeMode/,
    ],
    [
      `UPDATE site_theme SET appearance='{"contentWidth":"full"}'::jsonb WHERE site_id='site_a'`,
      /Invalid Site appearance contentWidth/,
    ],
    [
      `UPDATE site_theme SET appearance='{"headerLinks":[{"label":"A","url":"javascript:alert(1)"}]}'::jsonb WHERE site_id='site_a'`,
      /safe relative or http\(s\) URL/,
    ],
    [
      `UPDATE site_theme SET appearance='{"announcement":{"enabled":true,"text":"Hi","linkUrl":"//evil.example/x"}}'::jsonb WHERE site_id='site_a'`,
      /safe URL/,
    ],
    [
      `UPDATE site_theme SET appearance='{"headerLinks":[{"label":"1","url":"/1"},{"label":"2","url":"/2"},{"label":"3","url":"/3"},{"label":"4","url":"/4"},{"label":"5","url":"/5"},{"label":"6","url":"/6"}]}'::jsonb WHERE site_id='site_a'`,
      /exceeds maximum length of 5/,
    ],
    [
      `UPDATE site_theme SET appearance='{"hero":{"quickTopics":[{"label":"1","url":"/1"},{"label":"2","url":"/2"},{"label":"3","url":"/3"},{"label":"4","url":"/4"},{"label":"5","url":"/5"},{"label":"6","url":"/6"},{"label":"7","url":"/7"}]}}'::jsonb WHERE site_id='site_a'`,
      /exceeds maximum length of 6/,
    ],
    [
      `UPDATE site_theme SET appearance='{"footer":{"columns":[{"title":"C1","links":[]},{"title":"C2","links":[]},{"title":"C3","links":[]}]}}'::jsonb WHERE site_id='site_a'`,
      /exceeds maximum length of 2/,
    ],
    [
      `UPDATE site_theme SET appearance='{"headerLinks":null}'::jsonb WHERE site_id='site_a'`,
      /must be an array/,
    ],
  ])) {
    assert.match(query(db, sql, false), err);
  }
  query(
    db,
    `UPDATE site_theme SET appearance='{}'::jsonb WHERE site_id='site_a';`,
  );
  // P3-T005 publication snapshot guards: write-once rows — trusted direct SQL
  // included — with object-typed manifest/theme/summary payloads.
  query(
    db,
    `INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
     VALUES ('pub_a','site_a','project','{"schema":"publication"}'::jsonb,'{"brandPrimary":"#4338CA"}'::jsonb,'{"visible":0}'::jsonb,'user','pub0');`,
  );
  assert.equal(
    query(db, `SELECT snapshot_no FROM publications WHERE id='pub_a';`),
    "1",
  );
  assert.match(
    query(
      db,
      `UPDATE publications SET summary='{"visible":1}'::jsonb WHERE id='pub_a';`,
      false,
    ),
    /Publication snapshots are immutable/,
  );
  assert.match(
    query(
      db,
      `UPDATE publications SET snapshot_no=99 WHERE id='pub_a';`,
      false,
    ),
    /Publication snapshots are immutable/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
       VALUES ('pub_gap','site_a','project',5,'{"schema":"publication"}'::jsonb,'{}'::jsonb,'{}'::jsonb,'user','pubg');`,
      false,
    ),
    /Publication snapshot_no must be exactly the current maximum plus one/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
       VALUES ('pub_dup_no','site_a','project',1,'{"schema":"publication"}'::jsonb,'{}'::jsonb,'{}'::jsonb,'user','pubd');`,
      false,
    ),
    /Publication snapshot_no must be exactly the current maximum plus one/,
  );
  assert.match(
    query(db, `DELETE FROM publications WHERE id='pub_a';`, false),
    /Publication snapshots are immutable/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
       VALUES ('pub_b','site_a','project','[]'::jsonb,'{}'::jsonb,'{}'::jsonb,'user','pub1');`,
      false,
    ),
    /violates check constraint/,
  );
  // P3-T006: runtime identity/terminal guards and write-once artifact metadata.
  query(
    db,
    `INSERT INTO site_previews(id,site_id,project_id,publication_id,created_by,metadata_version,configuration_digest,content_generation,permission_generation,lifecycle_context) VALUES('preview_a','site_a','project','pub_a','user','preview0',repeat('a',64),0,0,'active:active')`,
  );
  for (const sql of [
    `UPDATE site_previews SET configuration_digest=repeat('b',64) WHERE id='preview_a'`,
    `DELETE FROM site_previews WHERE id='preview_a'`,
    `INSERT INTO site_previews(id,site_id,project_id,publication_id,created_by,metadata_version,configuration_digest,content_generation,permission_generation,lifecycle_context) VALUES('preview_bad','site_b','project','pub_a','user','preview0',repeat('a',64),0,0,'active:active')`,
  ])
    assert.match(query(db, sql, false), /immutable|same-Site same-Project/);
  query(
    db,
    `INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version) VALUES('build_a','pub_a','site_a','project','user','build0')`,
  );
  assert.equal(
    query(db, `SELECT build_no FROM publication_builds WHERE id='build_a';`),
    "1",
  );
  assert.match(
    query(
      db,
      `UPDATE publication_builds SET publication_id='other' WHERE id='build_a'`,
      false,
    ),
    /Build identity is immutable/,
  );
  assert.match(
    query(
      db,
      `UPDATE publication_builds SET build_no=99 WHERE id='build_a'`,
      false,
    ),
    /Build identity is immutable/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO publication_builds(id,publication_id,site_id,project_id,build_no,created_by,metadata_version) VALUES('build_gap','pub_a','site_a','project',5,'user','buildg')`,
      false,
    ),
    /Publication build_no must be exactly the current maximum plus one/,
  );
  assert.match(
    query(
      db,
      `UPDATE publication_builds SET state='succeeded' WHERE id='build_a'`,
      false,
    ),
    /Invalid build state transition/,
  );
  query(
    db,
    `UPDATE publication_builds SET state='resolving' WHERE id='build_a';UPDATE publication_builds SET state='validating' WHERE id='build_a';UPDATE publication_builds SET state='building' WHERE id='build_a'`,
  );
  assert.match(
    query(
      db,
      `UPDATE publication_builds SET state='succeeded' WHERE id='build_a'`,
      false,
    ),
    /Successful build requires artifact/,
  );
  query(
    db,
    `INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) VALUES('build_a','candidate',repeat('a',64),1,'application/zip');UPDATE publication_builds SET state='succeeded' WHERE id='build_a'`,
  );
  assert.match(
    query(
      db,
      `UPDATE publication_builds SET state='queued' WHERE id='build_a'`,
      false,
    ),
    /Terminal build is immutable/,
  );
  assert.match(
    query(
      db,
      `DELETE FROM publication_build_artifacts WHERE build_id='build_a'`,
      false,
    ),
    /Publication snapshots are immutable/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,retry_of) VALUES('build_retry','pub_a','site_a','project','user','build1','build_a')`,
      false,
    ),
    /Retry must reference failed build/,
  );

  // P3-T008 exact head, immutable record, deferred pointer and queue-time choice.
  assert.match(
    query(
      db,
      `INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES('site_a','build_a','h0')`,
      false,
    ),
    /exact same-Site successful artifact/,
  );
  query(
    db,
    `UPDATE sites SET current_publication_id='pub_a' WHERE id='site_a';INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES('site_a','build_a','h0');
    INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,mode,activated_by,metadata_version) VALUES('act_a','site_a','project','pub_a','build_a','explicit','user','a0')`,
  );
  for (const sql of [
    `UPDATE publication_activations SET mode='automatic' WHERE id='act_a'`,
    `DELETE FROM publication_activations WHERE id='act_a'`,
  ])
    assert.match(query(db, sql, false), /immutable/);
  assert.match(
    query(
      db,
      `INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,mode,activated_by,metadata_version) VALUES('act_bad','site_a','project','pub_a','build_a','automatic','user','a1')`,
      false,
    ),
    /queue-time intent and zero warnings/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES('site_b','build_a','h1')`,
      false,
    ),
    /exact same-Site successful artifact/,
  );
  assert.match(
    query(
      db,
      `BEGIN;SELECT set_config('docfabric.actor_id','user',true),set_config('docfabric.operation','publication-activate',true),set_config('docfabric.mutation_id','late-check',true);UPDATE sites SET current_publication_id='unknown' WHERE id='site_a';COMMIT`,
      false,
    ),
    /Publication pointer needs exact build head/,
  );
  assert.equal(
    query(db, `SELECT current_publication_id FROM sites WHERE id='site_a'`),
    "pub_a",
  );
  query(
    db,
    `INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version) VALUES('intent_build','pub_a','site_a','project','user','b1');
    INSERT INTO publication_build_intents(id,project_id,site_id,publication_id,principal_id,request_key,fingerprint,auto_activate,comparison_basis,status,response_body,metadata_version) VALUES('intent_build','project','site_a','pub_a','user','intent-key','fp',true,'basis','pending','{}','i0')`,
  );
  for (const sql of [
    `UPDATE publication_build_intents SET auto_activate=false WHERE id='intent_build'`,
    `DELETE FROM publication_build_intents WHERE id='intent_build'`,
    `DELETE FROM site_activation_heads WHERE site_id='site_a'`,
  ])
    assert.match(query(db, sql, false), /immutable|retained/);
  query(
    db,
    `UPDATE publication_build_intents SET status='warnings' WHERE id='intent_build'`,
  );
  assert.match(
    query(
      db,
      `UPDATE publication_build_intents SET status='activated' WHERE id='intent_build'`,
      false,
    ),
    /one terminal outcome/,
  );
  // P3-T011 audience confirmation guards: same-Project binding and a closed
  // {documentId, audience} coverage shape — trusted direct SQL included.
  query(
    db,
    `INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,confirmed_at,metadata_version)
     VALUES('confirm_a','site_a','project','[{"documentId":"document_a","audience":"Customer"}]'::jsonb,'user',clock_timestamp(),'confirm0')`,
  );
  assert.match(
    query(
      db,
      `INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,confirmed_at,metadata_version)
       VALUES('confirm_bad','site_b','project','[{"documentId":"document_a","audience":"Customer"}]'::jsonb,'user',clock_timestamp(),'confirm0')`,
      false,
    ),
    /same-Project Site/,
  );
  for (const [covered, failure] of /** @type {[string, RegExp][]} */ ([
    [`'[]'`, /non-empty/],
    [`'{"documentId":"document_a","audience":"Customer"}'`, /are an array/],
    [`'[{"documentId":"document_a"}]'`, /one identity and audience/],
    [
      `'[{"documentId":"document_a","audience":"Customer","title":"T"}]'`,
      /one identity and audience/,
    ],
    [
      `'[{"documentId":"document_a","audience":"External"}]'`,
      /contract classification/,
    ],
    [
      `'[{"documentId":"document_a","audience":"Customer"},{"documentId":"document_a","audience":"Customer"}]'`,
      /pairs are unique/,
    ],
  ])) {
    assert.match(
      query(
        db,
        `INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,confirmed_at,metadata_version)
         VALUES('confirm_shape','site_a','project',${covered}::jsonb,'user',clock_timestamp(),'confirm0')`,
        false,
      ),
      failure,
    );
  }
  // P5-T004: FAQ identities share the same closed coverage set; exactly one
  // identity key per entry, never both and never neither.
  query(
    db,
    `INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,confirmed_at,metadata_version)
     VALUES('confirm_faq','site_a','project','[{"faqId":"faq_a","audience":"Customer"}]'::jsonb,'user',clock_timestamp(),'confirm0')
     ON CONFLICT(site_id) DO UPDATE SET covered=excluded.covered`,
  );
  for (const covered of [
    `'[{"documentId":"document_a","faqId":"faq_a","audience":"Customer"}]'`,
    `'[{"faqId":"faq_a","audience":"Customer"},{"faqId":"faq_a","audience":"Customer"}]'`,
  ])
    assert.match(
      query(
        db,
        `INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,confirmed_at,metadata_version)
         VALUES('confirm_faq_bad','site_a','project',${covered}::jsonb,'user',clock_timestamp(),'confirm0')`,
        false,
      ),
      /exactly one of documentId or faqId|pairs are unique/,
    );
  // P5-T004: FAQ payload resources are write-once with the Publication.
  query(
    db,
    `INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
     VALUES('pub_a','faq_a','en','faqs/faq_a/r1-en.json',repeat('a',64),'application/json',2,decode('7b7d','hex'))`,
  );
  for (const sql of [
    `UPDATE publication_faq_payloads SET sha256=repeat('b',64) WHERE publication_id='pub_a'`,
    `DELETE FROM publication_faq_payloads WHERE publication_id='pub_a'`,
  ])
    assert.match(query(db, sql, false), /immutable/);
  // A re-confirmation replaces the single row; no second row per Site.
  query(
    db,
    `INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,confirmed_at,metadata_version)
     VALUES('confirm_b','site_a','project','[{"documentId":"document_a","audience":"Customer"},{"documentId":"document_b","audience":"Partner"}]'::jsonb,'user',clock_timestamp(),'confirm1')
     ON CONFLICT(site_id) DO UPDATE SET id=excluded.id,covered=excluded.covered,metadata_version=excluded.metadata_version`,
  );
  assert.equal(
    query(
      db,
      "SELECT count(*) FROM site_audience_confirmations WHERE site_id='site_a';",
    ),
    "1",
  );
  // Ownership and scoping.
  assert.match(
    query(
      db,
      "INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('bad','nope','Bad','en-US','m');",
      false,
    ),
    /violates foreign key/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('doc2','project2','space','doc_2');",
      false,
    ),
    /violates foreign key/,
  );
  // Unified Space tree (space_nodes) & replay tables (ADR-056 / P2-T074):
  // single-parent tree, folder-never-under-document, dense positive positions,
  // kind-specific shape, immutable identity, RESTRICT non-empty delete & replay tables.
  query(
    db,
    `INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
       ('doc_child','project','space','dc1'),
       ('doc_nested','project','space','dn1');
     INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,document_id,metadata_version) VALUES
       ('f_sub','space','folder','col_a',1,'Sub Folder','sub-folder',NULL,'sn_fsub'),
       ('f_empty','space','folder','f_sub',1,'Empty Leaf','empty-leaf',NULL,'sn_femp'),
       ('doc_child','space','document','f_sub',2,NULL,NULL,'doc_child','sn_dc'),
       ('doc_nested','space','document','doc',1,NULL,NULL,'doc_nested','sn_dn');`,
  );
  for (const [sql, error] of [
    // Duplicate document_id binding
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('doc_dup','space','document',NULL,9,'doc','sn_bad')",
      /space_nodes_document_id_key|space_nodes_kind_fields/,
    ],
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('doc','space','document',NULL,9,'doc','sn_bad')",
      /space_nodes_pkey|space_nodes_document_id_key|duplicate key/,
    ],
    // Cross-Space parent_node_id rejected by composite FK
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES ('f_cross','space','folder','col_c',9,'Cross','sn_bad')",
      /violates foreign key/,
    ],
    // Self-parent rejected
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES ('f_self','space','folder','f_self',1,'Self','sn_bad')",
      /space_nodes_no_self_parent/,
    ],
    // Cycle on UPDATE (ancestor placed under descendant) rejected
    [
      "UPDATE space_nodes SET parent_node_id='f_sub' WHERE id='col_a'",
      /cannot contain a cycle/,
    ],
    // Folder placed under document rejected on BOTH INSERT and UPDATE
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES ('f_under_doc','space','folder','doc',2,'Illegal','sn_bad')",
      /Folder nodes may only be placed at the Space root or under another folder/,
    ],
    [
      "UPDATE space_nodes SET parent_node_id='doc' WHERE id='f_empty'",
      /Folder nodes may only be placed at the Space root or under another folder/,
    ],
    [
      "UPDATE space_nodes SET parent_node_id='doc_nested' WHERE id='col_b'",
      /Folder nodes may only be placed at the Space root or under another folder/,
    ],
    // Document kind vs Folder kind mutual exclusion
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,document_id,metadata_version) VALUES ('doc_extra_name','space','document',NULL,9,'Illegal Name','doc','sn_bad')",
      /space_nodes_kind_fields/,
    ],
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,slug,document_id,metadata_version) VALUES ('doc_extra_slug','space','document',NULL,9,'illegal-slug','doc','sn_bad')",
      /space_nodes_kind_fields/,
    ],
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('doc_mismatch_id','space','document',NULL,9,'doc','sn_bad')",
      /space_nodes_kind_fields/,
    ],
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,document_id,metadata_version) VALUES ('f_with_doc','space','folder',NULL,9,'With Doc','doc','sn_bad')",
      /space_nodes_kind_fields/,
    ],
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES ('f_blank','space','folder',NULL,9,'   ','sn_bad')",
      /space_nodes_kind_fields/,
    ],
    // Folder slug format & uniqueness within Space
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES ('f_bad_slug','space','folder',NULL,9,'Bad Slug','Bad_Slug','sn_bad')",
      /space_nodes_slug_shape/,
    ],
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES ('f_dup_slug','space','folder',NULL,9,'Dup Slug','sub-folder','sn_bad')",
      /space_nodes_space_slug_key/,
    ],
    // Positive position
    [
      "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES ('f_zero_pos','space','folder',NULL,0,'Zero','sn_bad')",
      /space_nodes_position_check/,
    ],
    // Immutable columns
    [
      "UPDATE space_nodes SET id='f_renamed_id' WHERE id='f_empty'",
      /Space node identity, space and kind are immutable/,
    ],
    [
      "UPDATE space_nodes SET space_id='space2' WHERE id='f_empty'",
      /Space node identity, space and kind are immutable/,
    ],
    [
      "UPDATE space_nodes SET kind='document',name=NULL,slug=NULL,document_id='doc_child' WHERE id='f_empty'",
      /Space node identity, space and kind are immutable/,
    ],
    // Deleting non-empty folder (holding child folder or child document) blocked by FK RESTRICT
    ["DELETE FROM space_nodes WHERE id='col_a'", /violates foreign key/],
    ["DELETE FROM space_nodes WHERE id='f_sub'", /violates foreign key/],
  ]) {
    assert.match(query(db, String(sql), false), /** @type {RegExp} */ (error));
  }
  // Empty folder delete succeeds even when referenced by space_folder_create_requests.
  query(
    db,
    `INSERT INTO space_folder_create_requests(principal_id,space_id,request_key,fingerprint,node_id,response_body,response_etag)
       VALUES ('user','space','k_empty','fp_empty','f_empty','{"nodeId":"f_empty"}'::jsonb,'"e1"');
     DELETE FROM space_nodes WHERE id='f_empty';
     INSERT INTO document_duplicate_requests(principal_id,document_id,request_key,fingerprint,created_document_id,response_body,response_etag)
       VALUES ('user','doc','k_dup','fp_dup','doc_child','{"documentId":"doc_child"}'::jsonb,'"e2"');
     INSERT INTO document_variant_create_requests(principal_id,document_id,request_key,fingerprint,locale,response_body,response_etag)
       VALUES ('user','doc','k_var','fp_var','zh-CN','{"locale":"zh-CN"}'::jsonb,'"e3"');`,
  );
  assert.equal(
    query(db, "SELECT count(*) FROM space_nodes WHERE id='f_empty'"),
    "0",
  );
  // Variant uniqueness per Document + Locale.
  assert.match(
    query(
      db,
      "INSERT INTO document_variants(document_id,locale) VALUES ('doc','en-US');",
      false,
    ),
    /duplicate key/,
  );
  // Monotonic document revision allocation, then immutable history.
  assert.match(
    query(
      db,
      `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES ('doc','en-US',5,'draft_1','Title','Public','${literal}');`,
      false,
    ),
    /must be exactly the current maximum plus one/,
  );
  query(
    db,
    "INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) SELECT document_id,locale,1,version,title,audience,body FROM document_working_copies WHERE document_id='doc' AND locale='en-US';",
  );
  assert.match(
    query(
      db,
      `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES ('doc','en-US',1,'draft_1','Title','Public','${literal}');`,
      false,
    ),
    /must be exactly the current maximum plus one/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES ('doc','en-US',3,'draft_1','Title','Public','${literal}');`,
      false,
    ),
    /must be exactly the current maximum plus one/,
  );
  query(
    db,
    "INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) SELECT document_id,locale,2,version,title,audience,body FROM document_working_copies WHERE document_id='doc' AND locale='en-US';",
  );
  query(
    db,
    `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) SELECT 'doc','en-US',n,'draft_1','Title','Public','${literal}' FROM generate_series(3,4) AS n;`,
  );
  assert.match(
    query(
      db,
      "UPDATE document_revisions SET title='Rewritten' WHERE revision_no=1;",
      false,
    ),
    /document_revisions rows are immutable/,
  );
  assert.match(
    query(
      db,
      `UPDATE document_revisions SET body='${literal}' WHERE revision_no=1;`,
      false,
    ),
    /document_revisions rows are immutable/,
  );
  assert.match(
    query(db, "DELETE FROM document_revisions WHERE revision_no=1;", false),
    /document_revisions rows are immutable/,
  );
  // Variant state must name its exact target.
  assert.match(
    query(
      db,
      "UPDATE document_variants SET editorial_state='in_review' WHERE document_id='doc' AND locale='en-US';",
      false,
    ),
    /document_variants_review_state_target/,
  );
  query(
    db,
    "UPDATE document_variants SET review_revision=2 WHERE document_id='doc' AND locale='en-US';",
  );
  query(
    db,
    "UPDATE document_variants SET editorial_state='in_review' WHERE document_id='doc' AND locale='en-US';",
  );
  assert.match(
    query(
      db,
      "UPDATE document_variants SET editorial_state='approved' WHERE document_id='doc' AND locale='en-US';",
      false,
    ),
    /document_variants_approved_state_target/,
  );
  query(
    db,
    "UPDATE document_variants SET approved_revision=4, editorial_state='approved' WHERE document_id='doc' AND locale='en-US';",
  );
  // WorkingCopy optimistic concurrency on the opaque version token; a save never
  // creates or rewrites a Revision.
  query(
    db,
    `DO $occ$
DECLARE
  affected integer;
  current_token text;
BEGIN
  SELECT version INTO current_token FROM document_working_copies
    WHERE document_id='doc' AND locale='en-US';
  IF current_token = 'draft_1' THEN RAISE EXCEPTION 'approval must rotate the old draft token'; END IF;
  UPDATE document_working_copies SET title='Stale approval basis'
    WHERE document_id='doc' AND locale='en-US' AND version='draft_1';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'pre-approval save must affect zero rows, got %', affected; END IF;
  UPDATE document_working_copies SET version='draft_3', title='Title 2'
    WHERE document_id='doc' AND locale='en-US' AND version=current_token;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'current-token save must affect one row, got %', affected; END IF;
  UPDATE document_working_copies SET title='Stale'
    WHERE document_id='doc' AND locale='en-US' AND version=current_token;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'stale-token save must affect zero rows, got %', affected; END IF;
END;
$occ$;`,
  );
  assert.equal(
    query(
      db,
      "SELECT version, title FROM document_working_copies WHERE document_id='doc' AND locale='en-US';",
    ),
    "draft_3|Title 2",
  );
  assert.match(query(db, "SELECT count(*) FROM document_revisions;"), /\b4\b/);
  query(
    db,
    "INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id) VALUES('decision-1','doc','en-US',1,'submit',1,'user')",
  );
  for (const sql of [
    "UPDATE document_editorial_decisions SET reason='rewrite' WHERE id='decision-1'",
    "DELETE FROM document_editorial_decisions WHERE id='decision-1'",
  ])
    assert.match(query(db, sql, false), /editorial decisions are immutable/);
  assert.match(
    query(
      db,
      "INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id) VALUES('bad-return','doc','en-US',2,'return',1,'user')",
      false,
    ),
    /violates check constraint/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id) VALUES('bad-target','doc','en-US',2,'approve',999,'user')",
      false,
    ),
    /violates foreign key/,
  );
  // Asset versions (P0-T013 + P1-T007): same-statement multi-row allocation,
  // exact max+1 (duplicate, skip and backfill all rejected before the primary
  // key), immutable history, appended replacements rotate the identity basis
  // and the owning Project never changes.
  const assetBasis = query(
    db,
    "SELECT metadata_version FROM assets WHERE id='asset';",
  );
  query(
    db,
    "INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('asset',1,'asset/1','image/png',1,repeat('a',64)),('asset',2,'asset/2','image/png',2,repeat('b',64));",
  );
  assert.notEqual(
    query(db, "SELECT metadata_version FROM assets WHERE id='asset';"),
    assetBasis,
  );
  assert.match(
    query(
      db,
      "INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('asset',2,'asset/2b','image/png',22,repeat('c',64));",
      false,
    ),
    /asset version must be exactly the current maximum plus one: expected 3, got 2/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('asset',4,'asset/4','image/png',4,repeat('e',64));",
      false,
    ),
    /expected 3, got 4/,
  );
  query(
    db,
    "INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('asset',3,'asset/3','image/png',3,repeat('d',64));",
  );
  assert.match(
    query(db, "UPDATE asset_versions SET byte_size=99 WHERE version=1;", false),
    /asset_versions rows are immutable/,
  );
  assert.match(
    query(db, "DELETE FROM asset_versions WHERE version=1;", false),
    /asset_versions rows are immutable/,
  );
  assert.match(
    query(
      db,
      "UPDATE assets SET project_id='project2' WHERE id='asset';",
      false,
    ),
    /Asset identity and Project are immutable/,
  );
  query(
    db,
    "UPDATE assets SET default_alt_text='library default' WHERE id='asset';",
  );
  assert.match(query(db, "SELECT count(*) FROM asset_versions;"), /\b3\b/);
  // Asset folders (P2-T039): per-Project case-insensitive names, a
  // same-Project composite foreign key, and no implicit delete of a folder
  // that still holds an Asset.
  query(
    db,
    "INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES ('folder1','project','Brand','f1'),('folder2','project2','Brand','f2');",
  );
  assert.match(
    query(
      db,
      "INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES ('folder3','project','brand','f3');",
      false,
    ),
    /asset_folders_name_unique/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES ('folder4','project',' padded ','f4');",
      false,
    ),
    /asset_folders_name_check/,
  );
  assert.match(
    query(db, "UPDATE assets SET folder_id='folder2' WHERE id='asset';", false),
    /violates foreign key/,
  );
  query(db, "UPDATE assets SET folder_id='folder1' WHERE id='asset';");
  assert.match(
    query(db, "DELETE FROM asset_folders WHERE id='folder1';", false),
    /violates foreign key/,
  );
  query(db, "UPDATE assets SET folder_id=NULL WHERE id='asset';");
  query(db, "DELETE FROM asset_folders WHERE id='folder1';");
  assert.match(
    query(db, "SELECT count(*) FROM asset_folders WHERE id='folder1';"),
    /\b0\b/,
  );
  // Snippet revisions: same-statement multi-locale allocation, duplicate and
  // backfill rejection, immutable body, one-way paired approval, no deletes.
  assert.match(
    query(
      db,
      `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES ('snippet',5,'en-US','${literal}');`,
      false,
    ),
    /must extend the current revision or open the next one/,
  );
  query(
    db,
    `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES ('snippet',1,'en-US','${literal}',now(),'user'),('snippet',2,'en-US','${literal}',now(),'user'),('snippet',2,'zh-CN','${literal}',now(),'user');`,
  );
  assert.match(
    query(
      db,
      `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES ('snippet',2,'en-US','${literal}');`,
      false,
    ),
    /duplicate key/,
  );
  assert.match(
    query(
      db,
      `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES ('snippet',1,'zh-CN','${literal}');`,
      false,
    ),
    /must extend the current revision or open the next one/,
  );
  query(
    db,
    `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES ('snippet',3,'en-US','${literal}');`,
  );
  assert.match(
    query(
      db,
      `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at) VALUES ('snippet',4,'en-US','${literal}',now());`,
      false,
    ),
    /approved_at.*approved_by|check constraint/,
  );
  query(
    db,
    `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES ('snippet',4,'en-US','${literal}');`,
  );
  query(
    db,
    "UPDATE snippet_revisions SET approved_at=now(), approved_by='user2' WHERE snippet_id='snippet' AND revision_no=3 AND locale='en-US';",
  );
  assert.match(
    query(
      db,
      "UPDATE snippet_revisions SET approved_at='2026-01-01T00:00:00Z'::timestamptz WHERE snippet_id='snippet' AND revision_no=3 AND locale='en-US';",
      false,
    ),
    /snippet revision approval is terminal/,
  );
  assert.match(
    query(
      db,
      "UPDATE snippet_revisions SET approved_at=NULL, approved_by=NULL WHERE snippet_id='snippet' AND revision_no=3 AND locale='en-US';",
      false,
    ),
    /snippet revision approval is terminal/,
  );
  assert.match(
    query(
      db,
      `UPDATE snippet_revisions SET body = body || '{"tamper":true}'::jsonb WHERE snippet_id='snippet' AND revision_no=1 AND locale='en-US';`,
      false,
    ),
    /identity, body and created_at are immutable/,
  );
  assert.match(
    query(
      db,
      "UPDATE snippet_revisions SET locale='ja-JP' WHERE snippet_id='snippet' AND revision_no=1;",
      false,
    ),
    /identity, body and created_at are immutable/,
  );
  assert.match(
    query(
      db,
      "UPDATE snippet_revisions SET created_at=created_at + interval '1 hour' WHERE snippet_id='snippet' AND revision_no=1;",
      false,
    ),
    /identity, body and created_at are immutable/,
  );
  assert.match(
    query(db, "DELETE FROM snippet_revisions WHERE revision_no=1;", false),
    /snippet_revisions rows cannot be deleted/,
  );
  assert.match(query(db, "SELECT count(*) FROM snippet_revisions;"), /\b5\b/);
  query(
    db,
    `INSERT INTO snippet_working_copies(snippet_id,locale,version,body,approved_revision) VALUES('snippet','en-US','basis','${literal}',1);`,
  );
  const basis = query(
    db,
    "SELECT version FROM snippet_working_copies WHERE snippet_id='snippet'",
  );
  query(
    db,
    "UPDATE snippet_working_copies SET approved_revision=2 WHERE snippet_id='snippet'",
  );
  assert.notEqual(
    query(
      db,
      "SELECT version FROM snippet_working_copies WHERE snippet_id='snippet'",
    ),
    basis,
  );
  query(
    db,
    "UPDATE snippet_working_copies SET approved_revision=1 WHERE snippet_id='snippet'",
  );
  assert.notEqual(
    query(
      db,
      "SELECT version FROM snippet_working_copies WHERE snippet_id='snippet'",
    ),
    basis,
  );
  assert.match(
    query(
      db,
      "UPDATE snippet_working_copies SET approved_revision=4 WHERE snippet_id='snippet'",
      false,
    ),
    /approved basis must be an approved exact Locale revision/,
  );
  assert.match(
    query(
      db,
      "UPDATE snippets SET project_id='project2' WHERE id='snippet'",
      false,
    ),
    /Snippet identity and Project are immutable/,
  );
  query(db, "UPDATE snippets SET lifecycle='archived' WHERE id='snippet'");
  assert.match(
    query(
      db,
      "UPDATE snippets SET lifecycle='active' WHERE id='snippet'",
      false,
    ),
    /Snippet archive is terminal/,
  );
  // P7-T003 identity: one provider per Organization, valid absolute URLs,
  // explicit binding restricted to existing members, member removal cascades
  // bindings and sessions, and single-use state/session shapes.
  query(
    db,
    `INSERT INTO organizations(id,name) VALUES ('org_idp','IdP Org');
INSERT INTO users(id,display_name) VALUES ('idp_user','IdP User'),('idp_user2','IdP User 2'),('idp_outsider','Outsider');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ('org_idp','idp_user','administrator'),('org_idp','idp_user2','viewer');
INSERT INTO organization_identity_providers(id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version)
VALUES ('provider','org_idp','https://idp.example.com','client','v1.abc.def','https://core.example.com/api/v1/auth/oidc/callback',ARRAY['https://admin.example.com/'],true,'idp_1');`,
  );
  assert.match(
    query(
      db,
      "INSERT INTO organization_identity_providers(id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version) VALUES ('provider2','org_idp','https://idp.example.com','client','v1.abc.def','https://core.example.com/callback',ARRAY['https://admin.example.com/'],true,'idp_2')",
      false,
    ),
    /duplicate key|unique/,
  );
  assert.match(
    query(
      db,
      "UPDATE organization_identity_providers SET issuer='http://evil.example' WHERE id='provider'",
      false,
    ),
    /check constraint/,
  );
  assert.match(
    query(
      db,
      "UPDATE organization_identity_providers SET allowed_return_urls=ARRAY[]::text[] WHERE id='provider'",
      false,
    ),
    /check constraint/,
  );
  assert.match(
    query(
      db,
      "UPDATE organization_identity_providers SET allowed_return_urls=ARRAY['/relative'] WHERE id='provider'",
      false,
    ),
    /check constraint/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO identity_provider_accounts(provider_id,organization_id,user_id,subject) VALUES ('provider','org_idp','idp_missing','sub_outsider')",
      false,
    ),
    /foreign key/,
  );
  query(
    db,
    "INSERT INTO identity_provider_accounts(provider_id,organization_id,user_id,subject) VALUES ('provider','org_idp','idp_user','sub_1')",
  );
  assert.match(
    query(
      db,
      "INSERT INTO identity_provider_accounts(provider_id,organization_id,user_id,subject) VALUES ('provider','org_idp','idp_user2','sub_1')",
      false,
    ),
    /duplicate key|unique/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO oidc_login_states(state_hash,organization_id,provider_id,nonce_hash,pkce_verifier_encrypted,return_to,expires_at) VALUES (repeat('a',64),'org_idp','provider',repeat('b',64),'v1.abc.def','https://admin.example.com/',now())",
      false,
    ),
    /check constraint/,
  );
  query(
    db,
    `INSERT INTO oidc_login_states(state_hash,organization_id,provider_id,nonce_hash,pkce_verifier_encrypted,return_to,expires_at)
     VALUES (repeat('a',64),'org_idp','provider',repeat('b',64),'v1.abc.def','https://admin.example.com/',now()+interval '5 minutes');
     INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,token_hash,expires_at)
     VALUES ('session','org_idp','idp_user','provider',repeat('c',64),now()+interval '1 hour');`,
  );
  query(
    db,
    "DELETE FROM organization_memberships WHERE organization_id='org_idp' AND user_id='idp_user'",
  );
  assert.equal(
    query(
      db,
      "SELECT (SELECT count(*) FROM identity_provider_accounts WHERE user_id='idp_user') || '/' || (SELECT count(*) FROM auth_sessions WHERE user_id='idp_user');",
    ),
    "1/0",
  );

  // P7-T008/P7-T009: global email/password accounts, session auth method,
  // single-use Organization selection, login throttle and Organization-scoped
  // API token metadata. Password hashes are Argon2id PHC strings; plaintext or
  // malformed values are rejected by the database.
  query(
    db,
    `INSERT INTO organizations(id,name) VALUES ('org_local','Local Org');
INSERT INTO users(id,display_name,email,password_hash,must_change_password,status) VALUES
  ('local_user','Local User','local@example.com','$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA',true,'active');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ('org_local','local_user','administrator');`,
  );
  assert.match(
    query(
      db,
      "INSERT INTO users(id,display_name,email) VALUES ('local_dup','Dup','LOCAL@example.com')",
      false,
    ),
    /check constraint/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO users(id,display_name,email) VALUES ('local_dup','Dup','local@example.com')",
      false,
    ),
    /duplicate key|unique/,
  );
  assert.match(
    query(
      db,
      "UPDATE users SET password_hash='plaintext' WHERE id='local_user'",
      false,
    ),
    /check constraint/,
  );
  assert.match(
    query(db, "UPDATE users SET status='unknown' WHERE id='local_user'", false),
    /check constraint/,
  );
  query(
    db,
    "INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at) VALUES ('session_oidc2','org_idp','idp_user2','provider','oidc',repeat('9',64),now()+interval '1 hour')",
  );
  assert.match(
    query(
      db,
      "UPDATE auth_sessions SET auth_method='password' WHERE id='session_oidc2'",
      false,
    ),
    /check constraint/,
  );
  query(
    db,
    "INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at) VALUES ('session_pw','org_local','local_user',NULL,'password',repeat('d',64),now()+interval '1 hour')",
  );
  assert.match(
    query(
      db,
      "INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at) VALUES ('session_pw2','org_local','local_user',NULL,'oidc',repeat('e',64),now()+interval '1 hour')",
      false,
    ),
    /check constraint/,
  );
  assert.match(
    query(
      db,
      "INSERT INTO auth_login_selections(token_hash,user_id,expires_at) VALUES (repeat('f',64),'local_user',now())",
      false,
    ),
    /check constraint/,
  );
  query(
    db,
    "INSERT INTO auth_login_selections(token_hash,user_id,expires_at) VALUES (repeat('f',64),'local_user',now()+interval '5 minutes')",
  );
  assert.match(
    query(
      db,
      "INSERT INTO auth_login_throttles(identifier_hash,failed_count,window_started_at) VALUES (repeat('a',64),-1,now())",
      false,
    ),
    /check constraint/,
  );
  query(
    db,
    "INSERT INTO auth_login_throttles(identifier_hash,failed_count,window_started_at) VALUES (repeat('a',64),0,now())",
  );
  assert.match(
    query(db, "UPDATE users SET username='Bad' WHERE id='local_user'", false),
    /check constraint/,
  );
  query(db, "UPDATE users SET username='local_user' WHERE id='local_user'");
  assert.match(
    query(
      db,
      "INSERT INTO users(id,display_name,username) VALUES ('username_dup','Dup','local_user')",
      false,
    ),
    /duplicate key|unique/,
  );
  query(
    db,
    "INSERT INTO users(id,display_name) VALUES ('username_null','Null')",
  );
  assert.match(
    query(
      db,
      "INSERT INTO identity_credentials(token_hash,id,user_id,organization_id,name,token_prefix,created_by,expires_at) VALUES (repeat('1',64),'tok_bad','local_user','org_local','Bad',NULL,'local_user',now()+interval '1 day')",
      false,
    ),
    /check constraint/,
  );
  query(
    db,
    "INSERT INTO identity_credentials(token_hash,id,user_id,organization_id,name,token_prefix,created_by,expires_at) VALUES (repeat('1',64),'tok_good','local_user','org_local','Good','abcd1234','local_user',now()+interval '1 day')",
  );
  assert.match(
    query(
      db,
      "INSERT INTO identity_credentials(token_hash,id,user_id,expires_at) VALUES (repeat('2',64),'tok_good','local_user',now()+interval '1 day')",
      false,
    ),
    /duplicate key|unique/,
  );
}
try {
  console.log(
    `Database preparation: container=${container} (${ownsContainer ? "owned" : "shared"}); databases=${FRESH}(fresh full set) + ${UPGRADE}(T012 delivered prefix first); cwd=${process.cwd()}`,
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
      `POSTGRES_DB=${FRESH}`,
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
    query("postgres", `DROP DATABASE IF EXISTS "${FRESH}" WITH (FORCE);`);
    query("postgres", `DROP DATABASE IF EXISTS "${UPGRADE}" WITH (FORCE);`);
    query("postgres", `CREATE DATABASE "${FRESH}";`);
  }
  const serverVersion = docker(["exec", container, "psql", "--version"]);
  assert.match(
    query(FRESH, "SHOW server_version;"),
    new RegExp(manifest.postgresVersion.replaceAll(".", "\\.")),
  );
  docker([
    "exec",
    container,
    "psql",
    "-U",
    "postgres",
    "-X",
    "-A",
    "-t",
    "--set",
    "ON_ERROR_STOP=on",
    "--dbname",
    "postgres",
    "-c",
    `CREATE DATABASE "${UPGRADE}";`,
  ]);
  const migrations = loadMigrations();
  console.log("PostgreSQL", serverVersion, "image", manifest.image);
  // Fresh path: the whole ordered set applies to an empty database.
  console.log(`Fresh path history:\n${query(FRESH, migrationSQL(migrations))}`);
  assert.equal(
    query(FRESH, "SELECT count(*) FROM schema_migrations;"),
    String(migrations.length),
  );
  // Upgrade path: apply 0001..0019 first (136 tables), seed a document/variant,
  // then upgrade 0019->0020 (142 tables) and replay idempotently.
  console.log(
    `Upgrade 0001..0019 prefix history:\n${query(UPGRADE, migrationSQL(migrations.slice(0, 19)))}`,
  );
  assert.equal(
    query(UPGRADE, "SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
    "136",
  );
  query(
    UPGRADE,
    `INSERT INTO organizations(id,name) VALUES ('upg18_org','Upgrade Org');
     INSERT INTO users(id,display_name) VALUES ('upg18_u','Upgrade User');
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
       VALUES ('upg18_proj','upg18_org','Upgrade Project','en-US','upg18_m1');
     INSERT INTO spaces(id,project_id,name) VALUES ('upg18_sp','upg18_proj','Upgrade Space');
     INSERT INTO documents(id,project_id,space_id,metadata_version)
       VALUES ('upg18_doc','upg18_proj','upg18_sp','upg18_d1');
     INSERT INTO document_variants(document_id,locale) VALUES ('upg18_doc','en-US');`,
  );
  console.log(
    `Upgrade 0019->0020 history:\n${query(UPGRADE, migrationSQL(migrations))}`,
  );
  console.log(
    `Upgrade replay history:\n${query(UPGRADE, migrationSQL(migrations))}`,
  );
  assert.equal(
    query(
      UPGRADE,
      `SELECT (SELECT count(*) FROM pg_tables WHERE schemaname='public')
           || '|' || (SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal)
           || '|' || (SELECT count(*) FROM documents WHERE id='upg18_doc' AND document_kind='kdoc' AND description='')
           || '|' || (SELECT count(*) FROM document_variants WHERE document_id='upg18_doc' AND assigned_reviewer_user_id IS NULL AND assigned_at IS NULL)
           || '|' || (SELECT count(*) FROM document_templates WHERE false)
           || '|' || (SELECT count(*) FROM document_template_categories WHERE false)
           || '|' || (SELECT count(*) FROM project_editorial_settings WHERE false)
           || '|' || (SELECT count(*) FROM ops_replay_requests WHERE false)
           || '|' || (SELECT count(*) FROM document_file_states WHERE false)
           || '|' || (SELECT count(*) FROM document_file_versions WHERE false)
           || '|' || (SELECT count(*) FROM document_file_editorial_decisions WHERE false)
           || '|' || (SELECT count(*) FROM document_board_states WHERE false)
           || '|' || (SELECT count(*) FROM document_board_versions WHERE false)
           || '|' || (SELECT count(*) FROM document_board_editorial_decisions WHERE false);`,
    ),
    "142|45|1|1|0|0|0|0|0|0|0|0|0|0",
  );
  assert.equal(
    query(UPGRADE, "SELECT count(*) FROM schema_migrations;"),
    String(migrations.length),
  );
  assert.equal(
    query(
      UPGRADE,
      `SELECT count(*) FROM pg_trigger WHERE tgname = ANY(ARRAY[${guards.map((g) => `'${g}'`).join(",")}]);`,
    ),
    String(guards.length),
  );
  for (const db of [FRESH, UPGRADE]) {
    query(
      db,
      `
      INSERT INTO organizations(id,name) VALUES ('slug-org','Slug Organization');
      INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
        VALUES ('slug-project','slug-org','Slug Project','en','basis');
      INSERT INTO spaces(id,project_id,name)
        VALUES ('slug-space','slug-project','Slug Space'),('slug-other','slug-project','Other Space');
      INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
        VALUES ('slug-doc','slug-project','slug-space','quick-start','basis'),
          ('slug-doc-other','slug-project','slug-other','quick-start','basis');
      INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version)
        VALUES ('slug-col','slug-space','folder',NULL,1,'Start','quick-start','basis'),
          ('slug-col-other','slug-other','folder',NULL,1,'Start','quick-start','basis');
    `,
    );
    for (const [sql, constraint] of [
      [
        "UPDATE documents SET slug='../escape' WHERE id='slug-doc'",
        "documents_slug_shape",
      ],
      [
        "UPDATE space_nodes SET slug='UPPERCASE' WHERE id='slug-col'",
        "space_nodes_slug_shape",
      ],
      [
        "INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES ('slug-dupe-doc','slug-project','slug-space','quick-start','basis')",
        "documents_space_slug_active_key",
      ],
      [
        "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES ('slug-dupe-col','slug-space','folder',NULL,2,'Duplicate','quick-start','basis')",
        "space_nodes_space_slug_key",
      ],
    ]) {
      assert.match(query(db, sql, false), new RegExp(constraint));
    }
  }
  console.log(
    "PASS: 0050 enforces path-safe Slug syntax and kind-specific same-Space uniqueness on fresh and upgraded databases.",
  );
  for (const db of [FRESH, UPGRADE]) {
    assert.match(
      query(db, "SELECT count(*) FROM pg_tables WHERE schemaname='public';"),
      /\b142\b/, // 0019 baseline 136; 0020 adds 6 file/board tables to 142.
    );
    assert.equal(
      query(
        db,
        `SELECT to_regclass('public.api_definition_list_snapshots') IS NULL
            AND to_regclass('public.api_definition_revision_list_snapshots') IS NULL
            AND to_regclass('public.asset_list_snapshots') IS NULL
            AND to_regclass('public.asset_version_list_snapshots') IS NULL
            AND to_regclass('public.document_list_snapshots') IS NULL
            AND to_regclass('public.faq_list_snapshots') IS NULL
            AND to_regclass('public.faq_revision_list_snapshots') IS NULL
            AND to_regclass('public.project_governance_snapshots') IS NULL
            AND to_regclass('public.project_list_snapshots') IS NULL
            AND to_regclass('public.publication_build_list_snapshots') IS NULL
            AND to_regclass('public.publication_history_list_snapshots') IS NULL
            AND to_regclass('public.publication_list_snapshots') IS NULL
            AND to_regclass('public.revision_list_snapshots') IS NULL
            AND to_regclass('public.site_list_snapshots') IS NULL
            AND to_regclass('public.snippet_list_snapshots') IS NULL
            AND to_regclass('public.space_list_snapshots') IS NULL
            AND to_regclass('public.space_owner_candidate_snapshots') IS NULL;`,
      ),
      "t",
    );
    assert.equal(
      query(
        db,
        `SELECT to_regclass('public.project_versions') IS NULL
            AND to_regclass('public.project_version_create_requests') IS NULL
            AND to_regclass('public.project_version_list_snapshots') IS NULL
            AND NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'core_version_status');`,
      ),
      "t",
    );
    // 0033 adds the api_definition_revision Core Event trigger; 0035 adds the
    // Project and Space Team grant triggers (both reuse the existing source
    // kinds and never re-index content); 0052 adds site_entrypoint on
    // site_entrypoints; 0060 drops project_versions (removing 1 z_core_change);
    // 0018 adds document_template, document_template_category and project_editorial_settings (+3).
    assert.equal(
      query(
        db,
        "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal;",
      ),
      "45",
    );
    suite(db);
    // P3-T009: run after every predecessor assertion; no old fixture is weakened.
    query(
      db,
      `INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version) VALUES('rollback_constraint_build','pub_a','site_a','project','user','rb0');
      UPDATE publication_builds SET state='resolving' WHERE id='rollback_constraint_build';
      UPDATE publication_builds SET state='validating' WHERE id='rollback_constraint_build';
      UPDATE publication_builds SET state='building' WHERE id='rollback_constraint_build';
      INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) VALUES('rollback_constraint_build','rollback-artifact',repeat('a',64),1,'application/zip');
      UPDATE publication_builds SET state='succeeded' WHERE id='rollback_constraint_build';
      UPDATE sites SET current_publication_id='pub_a' WHERE id='site_a';
      UPDATE site_activation_heads SET build_id='rollback_constraint_build',metadata_version='rbh0' WHERE site_id='site_a';
      INSERT INTO publication_rollbacks(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,rolled_back_by,policy_changed,policy_confirmed,reason,metadata_version) VALUES('rb_guard','site_a','project','pub_a','rollback_constraint_build','pub_a','build_a','user',false,false,'maintenance','rb1')`,
    );
    for (const sql of [
      "UPDATE publication_rollbacks SET reason='changed' WHERE id='rb_guard'",
      "DELETE FROM publication_rollbacks WHERE id='rb_guard'",
    ])
      assert.match(query(db, sql, false), /immutable/);
    assert.match(
      query(
        db,
        `INSERT INTO publication_rollbacks(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,rolled_back_by,policy_changed,policy_confirmed,reason,metadata_version) VALUES('rb_bad_scope','site_b','project','pub_a','rollback_constraint_build','pub_a','build_a','user',false,false,'','rb2')`,
        false,
      ),
      /Rollback needs exact same-Site/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO publication_rollbacks(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,rolled_back_by,policy_changed,policy_confirmed,reason,metadata_version) VALUES('rb_bad_policy','site_a','project','pub_a','rollback_constraint_build','pub_a','build_a','user',true,false,'','rb2')`,
        false,
      ),
      /check constraint/,
    );
    assert.match(
      query(
        db,
        `BEGIN;SELECT set_config('docfabric.actor_id','user',true),set_config('docfabric.operation','publication-rollback',true),set_config('docfabric.mutation_id','rb-late',true);UPDATE sites SET current_publication_id='unknown' WHERE id='site_a';COMMIT`,
        false,
      ),
      /Rollback pointer needs exact build head/,
    );

    // P4-T006: search metric detail keeps the two query surfaces apart at the
    // storage layer and derives the frozen rule-10 numerator from the total.
    query(
      db,
      `INSERT INTO search_query_metrics(surface,project_id,query_text,result_total) VALUES ('admin','project','metric-zero',0),('admin','project','metric-hit',5);
INSERT INTO search_query_metrics(surface,project_id,query_text,space_filter,result_total) VALUES ('admin','project','metric-space','space',2);
INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,locale_filter,result_total) VALUES ('reader','site','pub','reader-locale','en',1);`,
    );
    assert.equal(
      query(
        db,
        `SELECT zero_result FROM search_query_metrics WHERE project_id='project' AND query_text='metric-zero';
SELECT zero_result FROM search_query_metrics WHERE project_id='project' AND query_text='metric-hit';`,
      ),
      "t\nf",
    );
    for (const invalid of [
      `INSERT INTO search_query_metrics(surface,project_id,query_text,result_total) VALUES ('both','project','bad-surface',0)`,
      `INSERT INTO search_query_metrics(surface,project_id,site_id,query_text,result_total) VALUES ('admin','project','site','admin-with-site',0)`,
      `INSERT INTO search_query_metrics(surface,project_id,publication_id,query_text,result_total) VALUES ('admin','project','pub','admin-with-publication',0)`,
      `INSERT INTO search_query_metrics(surface,query_text,result_total) VALUES ('admin','admin-without-project',0)`,
      `INSERT INTO search_query_metrics(surface,project_id,site_id,publication_id,query_text,result_total) VALUES ('reader','project','site','pub','reader-with-project',0)`,
      `INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,kind_filter,result_total) VALUES ('reader','site','pub','reader-with-filter','document',0)`,
      `INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,editorial_state_filter,result_total) VALUES ('reader','site','pub','reader-with-state','draft',0)`,
      `INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,space_filter,result_total) VALUES ('reader','site','pub','reader-with-space','space',0)`,
      `INSERT INTO search_query_metrics(surface,site_id,query_text,result_total) VALUES ('reader','site','reader-without-publication',0)`,
      `INSERT INTO search_query_metrics(surface,project_id,query_text,result_total) VALUES ('admin','project','   ',0)`,
      `INSERT INTO search_query_metrics(surface,project_id,query_text,result_total) VALUES ('admin','project','negative',-1)`,
    ])
      assert.match(query(db, invalid, false), /check constraint/);

    // P8-T004: reader analytics raw detail and the long-term daily aggregates.
    query(
      db,
      `INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key) VALUES ('site','pub','/docs/a','0123456789abcdef0123456789abcdef');
INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful) VALUES ('site','pub','/docs/a','0123456789abcdef0123456789abcdef',true);
INSERT INTO analytics_daily_page_views(day,site_id,route,page_views) VALUES ('2026-11-15','site','/docs/a',1);
INSERT INTO analytics_daily_visitors(day,site_id,unique_visitors) VALUES ('2026-11-15','site',1);
INSERT INTO analytics_daily_feedback(day,site_id,route,helpful_votes,total_votes) VALUES ('2026-11-15','site','/docs/a',1,1);
INSERT INTO analytics_daily_searches(day,surface,project_id,searches,zero_results) VALUES ('2026-11-15','admin','project',2,1);
INSERT INTO analytics_daily_searches(day,surface,site_id,publication_id,searches,zero_results) VALUES ('2026-11-15','reader','site','pub',1,0);`,
    );
    for (const invalid of [
      `INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key) VALUES ('site','pub','docs/a','0123456789abcdef0123456789abcdef')`,
      `INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key) VALUES ('site','pub','/docs/a','not-a-key')`,
      `INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful) VALUES ('site','pub','/docs/a','0123456789abcdef0123456789abcdef',true)`,
      `INSERT INTO analytics_daily_page_views(day,site_id,route,page_views) VALUES ('2026-11-15','site','/docs/a',0)`,
      `INSERT INTO analytics_daily_feedback(day,site_id,route,helpful_votes,total_votes) VALUES ('2026-11-16','site','/docs/a',2,1)`,
      `INSERT INTO analytics_daily_visitors(day,site_id,unique_visitors) VALUES ('2026-11-16','site',-1)`,
      `INSERT INTO analytics_daily_searches(day,surface,project_id,site_id,searches,zero_results) VALUES ('2026-11-16','admin','project','site',1,0)`,
      `INSERT INTO analytics_daily_searches(day,surface,searches,zero_results) VALUES ('2026-11-16','admin',1,0)`,
      `INSERT INTO analytics_daily_searches(day,surface,site_id,publication_id,searches,zero_results) VALUES ('2026-11-16','reader','site','pub',1,2)`,
      `INSERT INTO analytics_daily_searches(day,surface,site_id,publication_id,searches,zero_results) VALUES ('2026-11-15','reader','site','pub',1,0)`,
    ])
      assert.match(query(db, invalid, false), /constraint|duplicate key/);
    query(
      db,
      `INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful) VALUES ('site','pub','/docs/a','0123456789abcdef0123456789abcdef',false) ON CONFLICT (site_id,route,visitor_day_key) DO UPDATE SET helpful=EXCLUDED.helpful;`,
    );
    assert.equal(
      query(
        db,
        "SELECT count(*)||'|'||bool_and(NOT helpful) FROM analytics_feedback_votes WHERE site_id='site' AND route='/docs/a';",
      ),
      "1|true",
    );

    // P5-T001: Project-owned FAQ identity, exact Revision allocation/immutability,
    // append-only editorial decisions and the two archive freezes.
    query(
      db,
      `INSERT INTO faqs(id,project_id,metadata_version) VALUES ('faq','project','fq_1'),('faq_arch','project2','fq_2');
INSERT INTO faq_variants(faq_id,locale,editorial_version) VALUES ('faq','en-US','fv_1'),('faq_arch','en-US','fv_2');
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES ('faq','en-US','fq_1','Question','Public','${literal}'),('faq_arch','en-US','fq_2','Question','Public','${literal}');`,
    );
    assert.match(
      query(db, `UPDATE faqs SET project_id='project2' WHERE id='faq'`, false),
      /FAQ identity is immutable/,
    );
    assert.match(
      query(
        db,
        `UPDATE faq_variants SET editorial_state='in_review' WHERE faq_id='faq' AND locale='en-US'`,
        false,
      ),
      /faq_variants_review_state_target/,
    );
    assert.match(
      query(
        db,
        `UPDATE faq_variants SET approved_revision=9 WHERE faq_id='faq' AND locale='en-US'`,
        false,
      ),
      /foreign key/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer) VALUES ('faq','en-US',2,'fq_1','Question','Public','${literal}')`,
        false,
      ),
      /current maximum plus one/,
    );
    query(
      db,
      `INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer) VALUES ('faq','en-US',1,'fq_1','Question','Public','${literal}')`,
    );
    for (const sql of [
      `UPDATE faq_revisions SET question='Changed' WHERE faq_id='faq' AND locale='en-US' AND revision_no=1`,
      `DELETE FROM faq_revisions WHERE faq_id='faq' AND locale='en-US' AND revision_no=1`,
    ])
      assert.match(query(db, sql, false), /immutable/);
    for (const invalid of [
      `INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id) VALUES ('fdec1','faq','en-US',1,'archive',1,'user')`,
      `INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id) VALUES ('fdec2','faq','en-US',1,'return',1,'user')`,
    ])
      assert.match(query(db, invalid, false), /check constraint/);
    query(
      db,
      `INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id,reason) VALUES ('fdec3','faq','en-US',1,'submit',1,'user','')`,
    );
    for (const sql of [
      `UPDATE faq_editorial_decisions SET action='approve' WHERE id='fdec3'`,
      `DELETE FROM faq_editorial_decisions WHERE id='fdec3'`,
    ])
      assert.match(query(db, sql, false), /editorial decisions are immutable/);
    // Approving rotates both the exact editorial context and every draft token.
    const rotated = query(
      db,
      `UPDATE faq_variants SET editorial_state='approved', approved_revision=1 WHERE faq_id='faq' AND locale='en-US';
SELECT editorial_version FROM faq_variants WHERE faq_id='faq' AND locale='en-US';
SELECT version FROM faq_working_copies WHERE faq_id='faq' AND locale='en-US';`,
    ).split("\n");
    assert.notEqual(rotated[0], "fv_1");
    assert.notEqual(rotated[1], "fq_1");
    query(
      db,
      `UPDATE faq_variants SET editorial_state='archived' WHERE faq_id='faq' AND locale='en-US'`,
    );
    assert.match(
      query(
        db,
        `UPDATE faq_working_copies SET version='fq_3' WHERE faq_id='faq' AND locale='en-US'`,
        false,
      ),
      /Archived FAQ Locale is frozen/,
    );
    query(db, `UPDATE projects SET lifecycle='archived' WHERE id='project2'`);
    assert.match(
      query(
        db,
        `UPDATE faq_working_copies SET version='fq_4' WHERE faq_id='faq_arch' AND locale='en-US'`,
        false,
      ),
      /Archived Project freezes FAQ/,
    );

    // P5-T002: Project-owned FAQ categories and ordinary 0..N memberships.
    // No Primary column, no ACL column and no per-category FAQ copy exists.
    query(
      db,
      `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
 ('project3','org','Project 3','en-US','meta_3'),('project4','org','Project 4','en-US','meta_4');
INSERT INTO faq_categories(id,project_id,name,sort_order,metadata_version) VALUES
 ('fcat1','project','Security',1,'fc1'),('fcat2','project','Access',2,'fc2'),
 ('fcat_p3','project3','Only',4,'fc4'),
 ('fcat_p4a','project4','First',5,'fc5'),('fcat_p4b','project4','Second',6,'fc6');
INSERT INTO faqs(id,project_id,metadata_version) VALUES
 ('faq_new','project','fq_n'),('faq_p3','project3','fq_p3'),('faq_p4','project4','fq_p4');
INSERT INTO faq_variants(faq_id,locale) VALUES
 ('faq_new','en-US'),('faq_p3','en-US'),('faq_p4','en-US');
INSERT INTO faq_category_assignments(faq_id,category_id) VALUES
 ('faq_new','fcat2'),('faq_p3','fcat_p3'),('faq_p4','fcat_p4a');`,
    );
    assert.match(
      query(
        db,
        `INSERT INTO faq_categories(id,project_id,name,metadata_version) VALUES ('fcat_dup','project','security','fc5')`,
        false,
      ),
      /duplicate key value violates unique constraint/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO faq_categories(id,project_id,name,metadata_version) VALUES ('fcat_space','project',' padded ','fc6')`,
        false,
      ),
      /check constraint/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO faq_categories(id,project_id,name,sort_order,metadata_version) VALUES ('fcat_neg','project','Negative',-1,'fc7')`,
        false,
      ),
      /check constraint/,
    );
    assert.match(
      query(
        db,
        `UPDATE faq_categories SET project_id='project3' WHERE id='fcat1'`,
        false,
      ),
      /FAQ category identity is immutable/,
    );
    query(
      db,
      `UPDATE faq_categories SET lifecycle='archived',archived_at=clock_timestamp() WHERE id='fcat1'`,
    );
    assert.match(
      query(
        db,
        `UPDATE faq_categories SET name='Reopened' WHERE id='fcat1'`,
        false,
      ),
      /Archived FAQ category is frozen/,
    );
    assert.match(
      query(
        db,
        `UPDATE faq_categories SET lifecycle='active',archived_at=NULL WHERE id='fcat1'`,
        false,
      ),
      /FAQ category archive is terminal/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO faq_category_assignments(faq_id,category_id) VALUES ('faq_new','fcat_p3')`,
        false,
      ),
      /FAQ category must belong to the same Project/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO faq_category_assignments(faq_id,category_id) VALUES ('faq_new','fcat1')`,
        false,
      ),
      /Archived FAQ category cannot be assigned/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO faq_category_assignments(faq_id,category_id) VALUES ('faq','fcat2')`,
        false,
      ),
      /Archived FAQ cannot be assigned categories/,
    );
    query(db, `UPDATE projects SET lifecycle='archived' WHERE id='project3'`);
    assert.match(
      query(
        db,
        `UPDATE faq_categories SET name='Renamed' WHERE id='fcat_p3'`,
        false,
      ),
      /Archived Project freezes FAQ categories/,
    );
    assert.match(
      query(
        db,
        `DELETE FROM faq_category_assignments WHERE faq_id='faq_p3'`,
        false,
      ),
      /Archived Project freezes FAQ categories/,
    );
    query(db, `UPDATE projects SET lifecycle='archived' WHERE id='project4'`);
    assert.match(
      query(
        db,
        `INSERT INTO faq_category_assignments(faq_id,category_id) VALUES ('faq_p4','fcat_p4b')`,
        false,
      ),
      /Archived Project freezes FAQ categories/,
    );
    assert.match(
      query(
        db,
        `DELETE FROM faq_category_assignments WHERE faq_id='faq_p4'`,
        false,
      ),
      /Archived Project freezes FAQ categories/,
    );

    // P6-T001: Project-level API definitions and append-only immutable revisions.
    query(
      db,
      `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
 ('project5','org','Project 5','en-US','meta_5'),('project6','org','Project 6','en-US','meta_6');
INSERT INTO api_definitions(id,project_id,slug,name,description,metadata_version) VALUES
 ('api5','project5','airplm-public-api','AirPLM Public API','Public API','av_1'),
 ('api6','project6','retired-api','Retired API','','av_6');
INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES
 ('api5',1,'3.1.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('a',64),'{"operations":0,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','user'),
 ('api5',2,'3.2.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('b',64),'{"operations":0,"tags":0,"schemas":0}','{"state":"warning","errorCount":0,"warningCount":1,"suggestionCount":0,"diagnostics":[{"severity":"warning","path":"#/paths","message":"empty"}]}','user');`,
    );
    assert.match(
      query(
        db,
        `UPDATE api_definition_revisions SET api_version='9.9.9' WHERE api_definition_id='api5' AND revision_no=1`,
        false,
      ),
      /API definition revision is immutable/,
    );
    assert.match(
      query(
        db,
        `DELETE FROM api_definition_revisions WHERE api_definition_id='api5' AND revision_no=1`,
        false,
      ),
      /API definition revision is immutable/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES ('api5',4,'4.0.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('c',64),'{}','{}','user')`,
        false,
      ),
      /must be exactly the current maximum plus one/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES ('api_dup','project5','airplm-public-api','Duplicate','av_dup')`,
        false,
      ),
      /duplicate key value violates unique constraint/,
    );
    assert.match(
      query(
        db,
        `UPDATE api_definitions SET slug='renamed-api' WHERE id='api5'`,
        false,
      ),
      /API definition identity, Project and slug are immutable/,
    );
    query(
      db,
      `UPDATE api_definitions SET lifecycle='archived',metadata_version='av_arch' WHERE id='api5'`,
    );
    assert.match(
      query(
        db,
        `UPDATE api_definitions SET name='Renamed' WHERE id='api5'`,
        false,
      ),
      /archived API definition is immutable/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES ('api5',3,'3.3.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('d',64),'{}','{}','user')`,
        false,
      ),
      /revision target is archived/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES ('api_reuse','project5','airplm-public-api','Reuse','av_reuse')`,
        false,
      ),
      /duplicate key value violates unique constraint/,
    );
    query(db, `UPDATE projects SET lifecycle='archived' WHERE id='project6'`);
    assert.match(
      query(
        db,
        `UPDATE api_definitions SET name='Renamed' WHERE id='api6'`,
        false,
      ),
      /Project is archived/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES ('api6',1,'1.0.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('e',64),'{}','{}','user')`,
        false,
      ),
      /revision target is archived/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES ('api_frozen','project6','frozen-api','Frozen','av_frozen')`,
        false,
      ),
      /Project is archived/,
    );

    // P3-T020: 0052 SiteRuntimes, Site org/slug uniqueness and SiteEntrypoint guards.
    query(
      db,
      `INSERT INTO organizations(id,name) VALUES ('org2','Org 2');
       INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('proj_org2','org2','Proj Org2','en-US','mo2');
       INSERT INTO site_runtimes(id,organization_id,name,kind,public_base_url,routing_mode,internal_url,is_default,state,metadata_version) VALUES
         ('rt_org1_def','org','Default Org1','managed_multi_site','https://docs.org1.test','path','http://127.0.0.1:4321',true,'active','rtm1'),
         ('rt_org2_def','org2','Default Org2','managed_multi_site','https://docs.org2.test','subdomain',NULL,true,'active','rtm2');
       INSERT INTO sites(id,project_id,owner_user_id,slug,draft,metadata_version) VALUES
         ('site_org2','proj_org2','user','shared-slug','{}','sorg2'),
         ('site_org1_slug','project','user','shared-slug','{}','sorg1');`,
    );
    assert.equal(
      query(db, `SELECT organization_id FROM sites WHERE id='site_org1_slug';`),
      "org",
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO site_runtimes(id,organization_id,name,kind,public_base_url,routing_mode,is_default,state,metadata_version) VALUES ('rt_dup_def','org','Dup Default','managed_multi_site','https://other.org1.test','path',true,'active','rtm3')`,
        /site_runtimes_one_active_default/,
      ],
      [
        `INSERT INTO site_runtimes(id,organization_id,name,kind,public_base_url,routing_mode,is_default,state,metadata_version) VALUES ('rt_dis_def','org','Disabled Default','managed_multi_site','https://other.org1.test','path',true,'disabled','rtm4')`,
        /check constraint/,
      ],
      [
        `DELETE FROM site_runtimes WHERE id='rt_org1_def'`,
        /Site runtimes are retained/,
      ],
      [
        `UPDATE site_runtimes SET organization_id='org2' WHERE id='rt_org1_def'`,
        /Site runtime identity is immutable/,
      ],
      [
        `UPDATE site_runtimes SET kind='external_static' WHERE id='rt_org1_def'`,
        /Site runtime kind is immutable/,
      ],
      [
        `UPDATE sites SET organization_id='org2' WHERE id='site_org1_slug'`,
        /Site organization is immutable/,
      ],
      [
        `INSERT INTO sites(id,project_id,owner_user_id,slug,draft,metadata_version) VALUES ('site_dup_slug','project2','user','shared-slug','{}','sd1')`,
        /sites_org_slug_key/,
      ],
      [
        `INSERT INTO sites(id,project_id,owner_user_id,slug,draft,metadata_version) VALUES ('site_bad_slug','project','user','Bad--Slug','{}','sb1')`,
        /sites_slug_shape/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    query(
      db,
      `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,verified_at,metadata_version) VALUES
         ('ept_a1','site_org1_slug','rt_org1_def','managed_default','https','docs.org1.test','/s/shared-slug',NULL,0,true,true,clock_timestamp(),'em1'),
         ('ept_a2','site_org1_slug','rt_org1_def','custom_domain','https','custom.org1.test','',NULL,5,false,false,NULL,'em2');`,
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,verified,is_primary,metadata_version) VALUES ('ept_bad_rt','site_org1_slug','rt_org2_def','custom_domain','https','cross.org1.test','',false,false,'em3')`,
        /Site entrypoint runtime must belong to the Site Organization/,
      ],
      [
        `UPDATE site_entrypoints SET is_primary=true WHERE id='ept_a2'`,
        /site_entrypoints_primary_active_verified/,
      ],
      [
        `UPDATE site_entrypoints SET verified=true,verified_at=clock_timestamp(),is_primary=true WHERE id='ept_a2'`,
        /site_entrypoints_one_primary/,
      ],
      [
        `DELETE FROM site_entrypoints WHERE id='ept_a1'`,
        /Site entrypoints are retained/,
      ],
      [
        `UPDATE site_entrypoints SET host='hijack.org1.test' WHERE id='ept_a2'`,
        /Site entrypoint identity is immutable/,
      ],
      [
        `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,verified,is_primary,verified_at,metadata_version) VALUES ('ept_hijack','site_org2','rt_org2_def','custom_domain','https','docs.org1.test','/s/shared-slug',true,false,clock_timestamp(),'em4')`,
        /duplicate key value violates unique constraint/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    // P3-T030: managed_default is a derived projection of the Site slug — at
    // most one non-released row per Site (0055 partial unique index), always
    // created active+verified and never allowed to leave active or drop
    // verification; (host, base_path) move in place while tenant rows stay
    // address-immutable.
    assert.match(
      query(
        db,
        `SELECT indexdef FROM pg_indexes WHERE indexname='site_entrypoints_one_managed_default'`,
      ),
      /WHERE \(\(kind = 'managed_default'::text\) AND \(state <> 'released'::text\)\)/,
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,verified,is_primary,verified_at,metadata_version) VALUES ('ept_dup_managed','site_org1_slug','rt_org1_def','managed_default','https','moved.org1.test','/s/other-slug',true,false,clock_timestamp(),'em_dupm')`,
        /site_entrypoints_one_managed_default/,
      ],
      [
        `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,verified,is_primary,verified_at,metadata_version) VALUES ('ept_managed_unverified','site_org2','rt_org2_def','managed_default','https','unverified.org2.test','',false,false,NULL,'em_mu')`,
        /Managed default entrypoint must be created active and verified/,
      ],
      [
        `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,state,revoked_at,verified,is_primary,verified_at,metadata_version) VALUES ('ept_managed_revoked','site_org2','rt_org2_def','managed_default','https','revoked.org2.test','','revoked',clock_timestamp(),true,false,clock_timestamp(),'em_mr')`,
        /Managed default entrypoint must be created active and verified/,
      ],
      [
        `UPDATE site_entrypoints SET state='revoked',revoked_at=clock_timestamp() WHERE id='ept_a1'`,
        /Managed default entrypoint stays active and verified/,
      ],
      [
        `UPDATE site_entrypoints SET verified=false,verified_at=NULL WHERE id='ept_a1'`,
        /Managed default entrypoint stays active and verified/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    query(
      db,
      `UPDATE site_entrypoints SET host='moved.org1.test', base_path='/s/moved-slug', metadata_version='em_moved' WHERE id='ept_a1';`,
    );
    assert.equal(
      query(
        db,
        `SELECT host || base_path || state FROM site_entrypoints WHERE id='ept_a1';`,
      ),
      "moved.org1.test/s/moved-slugactive",
    );
    // P3-T026/P3-T027 lifecycle is tenant-only now: a revoked custom_domain is
    // restorable inside the same Site, comes back unverified, and can be
    // terminally released to free its address.
    query(
      db,
      `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,verified,is_primary,verified_at,metadata_version) VALUES ('ept_t1','site_org1_slug','rt_org1_def','custom_domain','https','lifecycle.org1.test','',true,false,clock_timestamp(),'em_t1');`,
    );
    query(
      db,
      `UPDATE site_entrypoints SET state='revoked',revoked_at=clock_timestamp(),metadata_version='em_rev' WHERE id='ept_t1';`,
    );
    assert.equal(
      query(db, `SELECT is_primary FROM site_entrypoints WHERE id='ept_t1';`),
      "f",
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `UPDATE site_entrypoints SET site_id='site_org2' WHERE id='ept_t1'`,
        /Site entrypoint identity is immutable/,
      ],
      [
        `UPDATE site_entrypoints SET state='active',revoked_at=NULL WHERE id='ept_t1'`,
        /Restored site entrypoint must be re-verified/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    query(
      db,
      `UPDATE site_entrypoints SET state='active',revoked_at=NULL,verified=false,verified_at=NULL,metadata_version='em_rev4' WHERE id='ept_t1';`,
    );
    assert.equal(
      query(
        db,
        `SELECT state || '/' || verified::text FROM site_entrypoints WHERE id='ept_t1';`,
      ),
      "active/false",
    );
    // P3-T027: released is terminal and frees (host, base_path); only
    // revoked -> released is a reachable transition, and released rows must be
    // unverified. The 0053 restore guard stays in force.
    assert.match(
      query(
        db,
        `SELECT indexdef FROM pg_indexes WHERE indexname='site_entrypoints_host_base_path_unreleased'`,
      ),
      /WHERE \(state <> 'released'::text\)/,
    );
    assert.match(
      query(
        db,
        `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='site_entrypoints_released_at'`,
      ),
      /state = 'released'::text/,
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `UPDATE site_entrypoints SET state='released',released_at=clock_timestamp(),revoked_at=NULL,verified=false,verified_at=NULL,verification_token=NULL WHERE id='ept_t1'`,
        /Site entrypoint can only be released from revoked/,
      ],
      [
        `INSERT INTO site_entrypoints(id,site_id,kind,scheme,host,base_path,state,released_at,metadata_version) VALUES ('ept_released_insert','site_org1_slug','custom_domain','https','inserted.example.test','','released',clock_timestamp(),'em5')`,
        /Site entrypoint can only be released from revoked/,
      ],
      [
        `INSERT INTO site_entrypoints(id,site_id,kind,scheme,host,base_path,state,released_at,metadata_version) VALUES ('ept_active_released_at','site_org1_slug','custom_domain','https','badtime.example.test','','active',clock_timestamp(),'em6')`,
        /site_entrypoints_released_at/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    query(
      db,
      `UPDATE site_entrypoints SET verified=true,verified_at=clock_timestamp(),state='revoked',revoked_at=clock_timestamp() WHERE id='ept_t1';`,
    );
    assert.match(
      query(
        db,
        `UPDATE site_entrypoints SET state='released',released_at=clock_timestamp(),revoked_at=NULL WHERE id='ept_t1'`,
        false,
      ),
      /Released site entrypoint must be unverified/,
    );
    query(
      db,
      `UPDATE site_entrypoints SET state='released',released_at=clock_timestamp(),revoked_at=NULL,verified=false,verified_at=NULL,verification_token=NULL,metadata_version='em_released' WHERE id='ept_t1';`,
    );
    assert.equal(
      query(
        db,
        `SELECT state || '/' || verified::text || '/' || (released_at IS NOT NULL)::text || '/' || (revoked_at IS NOT NULL)::text FROM site_entrypoints WHERE id='ept_t1';`,
      ),
      "released/false/true/false",
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `UPDATE site_entrypoints SET state='active',released_at=NULL WHERE id='ept_t1'`,
        /Released site entrypoint is terminal/,
      ],
      [
        `UPDATE site_entrypoints SET state='revoked',released_at=NULL,revoked_at=clock_timestamp() WHERE id='ept_t1'`,
        /Released site entrypoint is terminal/,
      ],
      [
        `DELETE FROM site_entrypoints WHERE id='ept_t1'`,
        /Site entrypoints are retained/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    query(
      db,
      `INSERT INTO site_entrypoints(id,site_id,kind,scheme,host,base_path,verified,is_primary,state,verified_at,metadata_version) VALUES ('ept_after_release','site_org2','custom_domain','https','lifecycle.org1.test','',true,false,'active',clock_timestamp(),'em7');`,
    );
    assert.equal(
      query(
        db,
        `SELECT state || '/' || site_id FROM site_entrypoints WHERE id='ept_after_release';`,
      ),
      "active/site_org2",
    );
    assert.match(
      query(
        db,
        `INSERT INTO site_entrypoints(id,site_id,kind,scheme,host,base_path,verified,is_primary,verified_at,metadata_version) VALUES ('ept_dup_after_release','site_org1_slug','custom_domain','https','lifecycle.org1.test','',false,false,NULL,'em8')`,
        false,
      ),
      /site_entrypoints_host_base_path_unreleased/,
    );

    // P9-T001: Phase 9 AI foundation constraints & triggers (organization_ai_settings,
    // project_ai_settings, site_ai_settings, ai_jobs, ai_usage_events).
    query(
      db,
      `INSERT INTO organization_ai_settings(
         organization_id, enabled, chat_config, chat_api_key_encrypted,
         embedding_config, embedding_api_key_encrypted, vision_config, metadata_version
       ) VALUES (
         'org', true,
         '{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"gpt-4o-mini","temperature":0.2,"maxOutputTokens":2048}'::jsonb,
         decode('76312e6162632e646566','hex'),
         '{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"text-embedding-3-small","dimensions":1536}'::jsonb,
         decode('76312e6162632e313233','hex'),
         '{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"gpt-4o"}'::jsonb,
         'org_ai_v1'
       );
       INSERT INTO project_ai_settings(project_id, metadata_version) VALUES ('project', 'proj_ai_v1');
       INSERT INTO site_ai_settings(site_id, metadata_version) VALUES ('site_a', 'site_ai_v1');
       INSERT INTO ai_jobs(id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload)
         VALUES ('aij_valid_1', 'org', 'project', 'user', 'translate_variant', 'queued', 'document_variant', 'doc', '{"sourceLocale":"en","targetLocale":"zh-CN"}'::jsonb);
       INSERT INTO ai_usage_events(organization_id, project_id, site_id, actor_user_id, session_hash, feature, model, prompt_tokens, completion_tokens, latency_ms, status)
         VALUES ('org', 'project', 'site_a', 'user', repeat('a', 32), 'authoring_rewrite', 'gpt-4o-mini', 100, 50, 220, 'succeeded');`,
    );
    assert.equal(
      query(
        db,
        `SELECT (NOT authoring_enabled) AND (NOT knowledge_assistant_enabled) FROM project_ai_settings WHERE project_id='project';`,
      ),
      "t",
    );
    assert.equal(
      query(
        db,
        `SELECT (NOT hybrid_search_enabled) AND (NOT reader_qa_enabled) AND (rate_limit_rpm = 20) FROM site_ai_settings WHERE site_id='site_a';`,
      ),
      "t",
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `UPDATE organization_ai_settings SET chat_config='[]'::jsonb WHERE organization_id='org'`,
        /must be a JSON object/,
      ],
      [
        `UPDATE organization_ai_settings SET chat_config='{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","unknown":true}'::jsonb WHERE organization_id='org'`,
        /closed set/,
      ],
      [
        `UPDATE organization_ai_settings SET chat_config='{"providerType":"anthropic","baseUrl":"https://api.anthropic.com","model":"claude"}'::jsonb WHERE organization_id='org'`,
        /providerType must be openai_compatible/,
      ],
      [
        `UPDATE organization_ai_settings SET chat_config='{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","temperature":2.1}'::jsonb WHERE organization_id='org'`,
        /temperature must be between 0 and 2/,
      ],
      [
        `UPDATE organization_ai_settings SET embedding_config='[]'::jsonb WHERE organization_id='org'`,
        /must be a JSON object/,
      ],
      [
        `UPDATE organization_ai_settings SET embedding_config='{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"embed","dimensions":1536,"extraKey":1}'::jsonb WHERE organization_id='org'`,
        /closed set/,
      ],
      [
        `UPDATE organization_ai_settings SET embedding_config='{"providerType":"openai_compatible","baseUrl":"https://api.openai.com/v1","model":"embed","dimensions":0}'::jsonb WHERE organization_id='org'`,
        /dimensions must be between 1 and 32768/,
      ],
      [
        `UPDATE site_ai_settings SET rate_limit_rpm=0 WHERE site_id='site_a'`,
        /site_ai_settings_rate_limit_rpm_check/,
      ],
      [
        `UPDATE site_ai_settings SET rate_limit_rpm=121 WHERE site_id='site_a'`,
        /site_ai_settings_rate_limit_rpm_check/,
      ],
      [
        `INSERT INTO ai_jobs(id, organization_id, project_id, job_type, target_kind, target_id) VALUES ('aij_bad_type', 'org', 'project', 'invalid_job', 'document', 'doc')`,
        /ai_jobs_job_type_check/,
      ],
      [
        `INSERT INTO ai_jobs(id, organization_id, project_id, job_type, status, target_kind, target_id) VALUES ('aij_bad_status', 'org', 'project', 'translate_variant', 'paused', 'document', 'doc')`,
        /ai_jobs_status_check/,
      ],
      [
        `INSERT INTO ai_usage_events(organization_id, feature, model, status) VALUES ('org', 'ask', 'gpt-4o', 'unknown_status')`,
        /check constraint/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }

    // P2-T086 (0063): content two-stage deletion, partial unique slugs,
    // controlled immutability exemption, archive trash/restore/purge,
    // deleted-entity guards on space_nodes/site_sources/site_navigation,
    // publication_api_payloads FK decoupling, and revision delete asset cleanup.
    query(
      db,
      `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
         VALUES ('proj86','org','Project 86','en-US','pm86');
       INSERT INTO spaces(id,project_id,name) VALUES ('sp86','proj86','Space 86');
       INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
         VALUES ('site86','proj86','org','site-86','user','{"name":"Help 86"}'::jsonb,'sm86');
       INSERT INTO site_sources(site_id,sources,metadata_version) VALUES ('site86','[]'::jsonb,'ss86');
       INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES ('site86','[]'::jsonb,'sn86');
       INSERT INTO assets(id,project_id,name,default_alt_text) VALUES
         ('ast86_purge','proj86','Purge Only','alt'),
         ('ast86_keep','proj86','Pub Kept','alt');
       INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
         ('ast86_purge',1,'ast86/purge/1','image/png',1,repeat('a',64)),
         ('ast86_keep',1,'ast86/keep/1','image/png',1,repeat('b',64));`,
    );
    const bodyPurgeAsset = JSON.stringify({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "image",
          id: "blk_img_1",
          attrs: { assetId: "ast86_purge", version: 1, altText: "purge" },
        },
        {
          type: "image",
          id: "blk_img_2",
          attrs: { assetId: "ast86_keep", version: 1, altText: "keep" },
        },
      ],
    }).replaceAll("'", "''");
    query(
      db,
      `INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
         ('doc86_a','proj86','sp86','dm86_a','reuse-slug'),
         ('doc86_v','proj86','sp86','dm86_v','variant-slug');
       INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
         ('doc86_a','sp86','document',NULL,1,'doc86_a','sn86_a'),
         ('doc86_v','sp86','document',NULL,2,'doc86_v','sn86_v');
       INSERT INTO document_variants(document_id,locale) VALUES
         ('doc86_a','en-US'),('doc86_v','en-US'),('doc86_v','zh-CN');
       INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
         ('doc86_a','en-US','wc86_a','Doc A','Public','${bodyPurgeAsset}'),
         ('doc86_v','en-US','wc86_ve','Doc V EN','Public','${literal}'),
         ('doc86_v','zh-CN','wc86_vz','Doc V ZH','Public','${bodyPurgeAsset}');
       INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
         ('doc86_a','en-US',1,'wc86_a','Doc A','Public','${bodyPurgeAsset}'),
         ('doc86_v','zh-CN',1,'wc86_vz','Doc V ZH','Public','${bodyPurgeAsset}');
       INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id) VALUES
         ('ded86_a','doc86_a','en-US',1,'submit',1,'user'),
         ('ded86_vz','doc86_v','zh-CN',1,'submit',1,'user');
       INSERT INTO faqs(id,project_id,metadata_version) VALUES ('faq86','proj86','fm86'),('faq86_v','proj86','fm86_v');
       INSERT INTO faq_variants(faq_id,locale,editorial_state,approved_revision) VALUES
         ('faq86','en-US','draft',NULL),
         ('faq86_v','en-US','draft',NULL),
         ('faq86_v','zh-CN','draft',NULL);
       INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES
         ('faq86','en-US','fwc86','Q 86','Public','${bodyPurgeAsset}'),
         ('faq86_v','en-US','fwc86_ve','Q EN','Public','${literal}'),
         ('faq86_v','zh-CN','fwc86_vz','Q ZH','Public','${bodyPurgeAsset}');
       INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer) VALUES
         ('faq86','en-US',1,'fwc86','Q 86','Public','${bodyPurgeAsset}'),
         ('faq86_v','zh-CN',1,'fwc86_vz','Q ZH','Public','${bodyPurgeAsset}');
       INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id) VALUES
         ('fed86','faq86','en-US',1,'submit',1,'user'),
         ('fed86_vz','faq86_v','zh-CN',1,'submit',1,'user');
       UPDATE faq_variants SET approved_revision=1, editorial_state='approved' WHERE faq_id='faq86' AND locale='en-US';
       UPDATE faq_variants SET editorial_state='archived' WHERE faq_id='faq86' AND locale='en-US';
       INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES
         ('api86','proj86','orders-api','Orders API','am86');
       INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES
         ('api86',1,'1.0.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('c',64),'{"operations":0,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','user');
       INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version) VALUES
         ('pub86','site86','proj86','{"schema":"publication","version":3,"assets":[{"assetId":"ast86_keep"}]}'::jsonb,'{}'::jsonb,'{}'::jsonb,'user','pubm86');
       INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content) VALUES
         ('pub86','api86',1,'en-US','apis/api86/r1-en-us.json',repeat('d',64),'application/json',2,'{}'::bytea);`,
    );

    // Paired NULL CHECKs & duplicate active slugs rejected; active revisions/decisions
    // stay blocked even when docfabric.purge_confirmed='true'.
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `UPDATE documents SET deleted_at=now() WHERE id='doc86_a'`,
        /documents_deleted_pair/,
      ],
      [
        `UPDATE documents SET deleted_from_parent_node_id='col_a' WHERE id='doc86_a'`,
        /documents_deleted_parent_check/,
      ],
      [
        `UPDATE document_variants SET deleted_at=now() WHERE document_id='doc86_a' AND locale='en-US'`,
        /document_variants_deleted_pair/,
      ],
      [
        `UPDATE faqs SET deleted_at=now() WHERE id='faq86'`,
        /faqs_deleted_pair/,
      ],
      [
        `UPDATE faq_variants SET deleted_at=now() WHERE faq_id='faq86' AND locale='en-US'`,
        /faq_variants_deleted_pair/,
      ],
      [
        `UPDATE api_definitions SET deleted_at=now() WHERE id='api86'`,
        /api_definitions_deleted_pair/,
      ],
      [
        `INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES ('doc86_dup','proj86','sp86','dm86_d','reuse-slug')`,
        /documents_space_slug_active_key/,
      ],
      [
        `INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES ('api86_dup','proj86','orders-api','Dup','am86_d')`,
        /api_definitions_project_slug_active_key/,
      ],
      [
        `BEGIN; SELECT set_config('docfabric.purge_confirmed','true',true); DELETE FROM document_revisions WHERE document_id='doc86_a'; COMMIT;`,
        /document_revisions rows are immutable/,
      ],
      [
        `BEGIN; SELECT set_config('docfabric.purge_confirmed','true',true); DELETE FROM document_editorial_decisions WHERE id='ded86_a'; COMMIT;`,
        /editorial decisions are immutable/,
      ],
      [
        `BEGIN; SELECT set_config('docfabric.purge_confirmed','true',true); DELETE FROM faq_revisions WHERE faq_id='faq86'; COMMIT;`,
        /faq_revisions rows are immutable/,
      ],
      [
        `BEGIN; SELECT set_config('docfabric.purge_confirmed','true',true); DELETE FROM faq_editorial_decisions WHERE id='fed86'; COMMIT;`,
        /editorial decisions are immutable/,
      ],
      [
        `BEGIN; SELECT set_config('docfabric.purge_confirmed','true',true); DELETE FROM api_definition_revisions WHERE api_definition_id='api86'; COMMIT;`,
        /API definition revision is immutable/,
      ],
      [
        `INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content) VALUES ('pub86','api86',99,'en-US','apis/api86/r99-en-us.json',repeat('e',64),'application/json',2,'{}'::bytea)`,
        /Publication API payload requires an existing non-deleted API definition revision/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }

    // Soft-delete doc86_a, faq86 (archived variant), api86 (archive then trash):
    // slugs release immediately, trashed entities are rejected in space_nodes/site_sources/site_navigation,
    // and revisions remain protected without docfabric.purge_confirmed='true' or on UPDATE.
    query(
      db,
      `DELETE FROM space_nodes WHERE id='doc86_a';
       UPDATE documents SET deleted_at=now(), deleted_by='user', deleted_from_parent_node_id=NULL WHERE id='doc86_a';
       INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES ('doc86_reused','proj86','sp86','dm86_r','reuse-slug');
       UPDATE faq_variants SET deleted_at=now(), deleted_by='user' WHERE faq_id='faq86' AND locale='en-US';
       UPDATE faqs SET deleted_at=now(), deleted_by='user' WHERE id='faq86';
       UPDATE api_definitions SET lifecycle='archived', metadata_version='am86_arch' WHERE id='api86';
       UPDATE api_definitions SET deleted_at=now(), deleted_by='user', metadata_version='am86_tr' WHERE id='api86';
       INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES ('api86_reused','proj86','orders-api','New Orders API','am86_r');`,
    );

    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('doc86_a','sp86','document',NULL,3,'doc86_a','sn86_bad')`,
        /Deleted Document cannot be placed in Space tree/,
      ],
      [
        `UPDATE site_sources SET sources='[{"kind":"api_definition","label":"Deleted API","apiDefinitionId":"api86"}]'::jsonb WHERE site_id='site86'`,
        /API definition source must belong to the Site Project/,
      ],
      [
        `UPDATE site_navigation SET nodes='[{"kind":"page","nodeId":"n86","label":"Deleted Doc","route":"/del","children":null,"documentId":"doc86_a","spaceId":null,"rootNodeId":null}]'::jsonb WHERE site_id='site86'`,
        /Page nodes link a Document of the Site Project/,
      ],
      [
        `INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content) VALUES ('pub86','api86',1,'zh-CN','apis/api86/r1-zh-cn.json',repeat('f',64),'application/json',2,'{}'::bytea)`,
        /Publication API payload requires an existing non-deleted API definition revision/,
      ],
      [
        `DELETE FROM document_revisions WHERE document_id='doc86_a'`,
        /document_revisions rows are immutable/,
      ],
      [
        `BEGIN; SELECT set_config('docfabric.purge_confirmed','true',true); UPDATE document_revisions SET title='Hack' WHERE document_id='doc86_a'; COMMIT;`,
        /document_revisions rows are immutable/,
      ],
      [
        `DELETE FROM api_definition_revisions WHERE api_definition_id='api86'`,
        /API definition revision is immutable/,
      ],
      [
        `UPDATE faq_working_copies SET question='Edit trashed' WHERE faq_id='faq86' AND locale='en-US'`,
        /Trashed FAQ Locale is frozen/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }

    // Verify archived FAQ variant can be restored to draft and archived API can be restored with reallocated slug.
    query(
      db,
      `INSERT INTO api_definitions(id,project_id,slug,name,lifecycle,metadata_version,deleted_at,deleted_by)
         VALUES ('api86_rest','proj86','orders-api','Archived Restore','archived','am86_rest',now(),'user');
       UPDATE api_definitions SET deleted_at=NULL, deleted_by=NULL, slug='orders-api-2', metadata_version='am86_rest2' WHERE id='api86_rest';
       INSERT INTO faqs(id,project_id,metadata_version) VALUES ('faq86_rest','proj86','fm86_rest');
       INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES ('faq86_rest','en-US','draft');
       INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES ('faq86_rest','en-US','fwc86_rest','Q Restored','Public','${literal}');
       INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer) VALUES ('faq86_rest','en-US',1,'fwc86_rest','Q Restored','Public','${literal}');
       UPDATE faq_variants SET approved_revision=1, editorial_state='approved' WHERE faq_id='faq86_rest' AND locale='en-US';
       UPDATE faq_variants SET editorial_state='archived' WHERE faq_id='faq86_rest' AND locale='en-US';
       UPDATE faq_variants SET deleted_at=now(), deleted_by='user' WHERE faq_id='faq86_rest' AND locale='en-US';
       UPDATE faq_variants SET deleted_at=NULL, deleted_by=NULL, editorial_state='draft', review_revision=NULL, approved_revision=NULL WHERE faq_id='faq86_rest' AND locale='en-US';`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT slug||':'||(deleted_at IS NULL) FROM api_definitions WHERE id='api86_rest')
           || '|' || (SELECT editorial_state||':'||(deleted_at IS NULL) FROM faq_variants WHERE faq_id='faq86_rest' AND locale='en-US');`,
      ),
      "orders-api-2:true|draft:true",
    );

    // Controlled purge of doc86_a, single-variant doc86_v/zh-CN, faq86, single-variant faq86_v/zh-CN, and api86:
    // Verify asset_content_references for ast86_purge drops to 0 while ast86_keep remains referenced by pub86,
    // and publication_api_payloads for api86 remains intact.
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM asset_content_references WHERE project_id='proj86' AND asset_id='ast86_purge';`,
      ),
      "8",
    );
    query(
      db,
      `UPDATE document_variants SET deleted_at=now(), deleted_by='user' WHERE document_id='doc86_v' AND locale='zh-CN';
       UPDATE faq_variants SET deleted_at=now(), deleted_by='user' WHERE faq_id='faq86_v' AND locale='zh-CN';
       BEGIN;
       SELECT set_config('docfabric.purge_confirmed','true',true);
       DELETE FROM document_editorial_decisions WHERE document_id='doc86_a';
       DELETE FROM document_revisions WHERE document_id='doc86_a';
       DELETE FROM document_working_copies WHERE document_id='doc86_a';
       DELETE FROM document_variants WHERE document_id='doc86_a';
       DELETE FROM documents WHERE id='doc86_a';
       DELETE FROM document_editorial_decisions WHERE document_id='doc86_v' AND locale='zh-CN';
       DELETE FROM document_revisions WHERE document_id='doc86_v' AND locale='zh-CN';
       DELETE FROM document_working_copies WHERE document_id='doc86_v' AND locale='zh-CN';
       DELETE FROM document_variants WHERE document_id='doc86_v' AND locale='zh-CN';
       UPDATE faq_variants SET approved_revision=NULL, review_revision=NULL WHERE faq_id='faq86';
       DELETE FROM faq_editorial_decisions WHERE faq_id='faq86';
       DELETE FROM faq_revisions WHERE faq_id='faq86';
       DELETE FROM faq_working_copies WHERE faq_id='faq86';
       DELETE FROM faq_variants WHERE faq_id='faq86';
       DELETE FROM faqs WHERE id='faq86';
       DELETE FROM faq_editorial_decisions WHERE faq_id='faq86_v' AND locale='zh-CN';
       DELETE FROM faq_revisions WHERE faq_id='faq86_v' AND locale='zh-CN';
       DELETE FROM faq_working_copies WHERE faq_id='faq86_v' AND locale='zh-CN';
       DELETE FROM faq_variants WHERE faq_id='faq86_v' AND locale='zh-CN';
       DELETE FROM api_definition_revisions WHERE api_definition_id='api86';
       DELETE FROM api_definitions WHERE id='api86';
       COMMIT;`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM asset_content_references WHERE project_id='proj86' AND asset_id='ast86_purge')
           || '|' || (SELECT count(*) FROM asset_content_references WHERE project_id='proj86' AND asset_id='ast86_keep')
           || '|' || (SELECT string_agg(source_kind,',' ORDER BY source_kind) FROM asset_content_references WHERE project_id='proj86' AND asset_id='ast86_keep')
           || '|' || (SELECT count(*) FROM publication_api_payloads WHERE publication_id='pub86' AND api_definition_id='api86')
           || '|' || (SELECT count(*) FROM document_variants WHERE document_id='doc86_v')
           || '|' || (SELECT count(*) FROM faq_variants WHERE faq_id='faq86_v');`,
      ),
      "0|1|publications|1|1|1",
    );

    // P9-T007: ai_chunk_embedding_cache & ai_chunk_projection_inbox constraints.
    query(
      db,
      `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector)
         VALUES ('org','model:d4:abc',repeat('a',64),4,ARRAY[0.1,0.2,0.3,0.4]::real[]);
       INSERT INTO ai_chunk_projection_inbox(consumer,event_id,project_id,attempts,last_error,processed_at)
         VALUES ('admin-chunk-projection-v1','nonexistent-outbox-evt','project',0,NULL,clock_timestamp());`,
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('org','model:d4:abc',repeat('a',64),4,ARRAY[0.1,0.2,0.3,0.4]::real[])`,
        /ai_chunk_embedding_cache_pkey/,
      ],
      [
        `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('org','model:d4:abc',repeat('b',64),4,ARRAY[0.1,0.2]::real[])`,
        /ai_chunk_embedding_cache_check/,
      ],
      [
        `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('org','model:d4:abc','not-sha256',4,ARRAY[0.1,0.2,0.3,0.4]::real[])`,
        /ai_chunk_embedding_cache_content_hash_check/,
      ],
      [
        `INSERT INTO ai_chunk_embedding_cache(organization_id,embedding_model_key,content_hash,dimensions,vector) VALUES ('org','   ',repeat('c',64),4,ARRAY[0.1,0.2,0.3,0.4]::real[])`,
        /ai_chunk_embedding_cache_embedding_model_key_check/,
      ],
      [
        `INSERT INTO ai_chunk_projection_inbox(consumer,event_id,project_id,attempts) VALUES ('admin-chunk-projection-v1','nonexistent-outbox-evt','project',0)`,
        /ai_chunk_projection_inbox_pkey/,
      ],
      [
        `INSERT INTO ai_chunk_projection_inbox(consumer,event_id,project_id,attempts) VALUES ('admin-chunk-projection-v1','evt-neg','project',-1)`,
        /ai_chunk_projection_inbox_attempts_check/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }

    // P8-T031 (0012): admin_chunk_projection_queue constraints, indexes, and zero z_core_change triggers.
    query(
      db,
      `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale,last_event_id)
         VALUES ('project','document','doc_q_1','en-US','evt_q_1'),
                ('project','document','doc_q_2','','evt_q_2'),
                ('project','faq','faq_q_1','zh-CN','evt_q_3'),
                ('project','api_contract','api_q_1','und','evt_q_4');`,
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='admin_chunk_projection_queue' AND indexname IN ('admin_chunk_projection_queue_due_idx','admin_chunk_projection_queue_project_idx');`,
      ),
      "2",
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal AND tgrelid='admin_chunk_projection_queue'::regclass;`,
      ),
      "0",
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale) VALUES ('project','document','doc_q_1','en-US')`,
        /admin_chunk_projection_queue_pkey/,
      ],
      [
        `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale) VALUES ('project','snippet','snp_q_1','en')`,
        /admin_chunk_projection_queue_entity_kind_check/,
      ],
      [
        `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale) VALUES ('project','document','doc_q_bad_loc','not a locale!')`,
        /admin_chunk_projection_queue_locale_check/,
      ],
      [
        `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale,dirty_version) VALUES ('project','document','doc_q_bad_ver','en',0)`,
        /admin_chunk_projection_queue_dirty_version_check/,
      ],
      [
        `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale,attempts) VALUES ('project','document','doc_q_bad_att','en',-1)`,
        /admin_chunk_projection_queue_attempts_check/,
      ],
      [
        `INSERT INTO admin_chunk_projection_queue(project_id,entity_kind,entity_id,locale,last_error) VALUES ('project','document','doc_q_bad_err','en',repeat('x',2001))`,
        /admin_chunk_projection_queue_last_error_check/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    query(
      db,
      `DELETE FROM admin_chunk_projection_queue WHERE project_id='project';`,
    );

    // P2-T103 (0066): document transfer job enum/shape constraints. Every
    // negative case below must be rejected by the database itself, not only by
    // the HTTP contract, so no direct SQL or replay path can park a job that no
    // Worker can honestly consume.
    query(
      db,
      `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at)
         VALUES ('trj_valid_export','org','project','export','export_space_pdf','queued',clock_timestamp()+interval '24 hours');
       INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,input_payload,expires_at)
         VALUES ('trj_valid_import','org','project','import','import_markdown_zip','pending_confirm','{"locale":"en"}'::jsonb,clock_timestamp()+interval '1 hour');
       UPDATE document_transfer_jobs SET
         status='succeeded',
         artifact_storage_key='transfer/exports/project/trj_valid_export.pdf',
         artifact_media_type='application/pdf',
         artifact_filename='handbook.pdf',
         artifact_size_bytes=1024,
         artifact_sha256=repeat('a',64),
         progress_current=3,
         progress_total=3
       WHERE id='trj_valid_export';
       INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,expires_at)
         VALUES ('trj_expired','org','project','export','export_space_markdown_zip','expired','transfer/exports/x.zip','application/zip','x.zip',0,repeat('b',64),clock_timestamp()+interval '24 hours');
       INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at)
         VALUES ('trj_valid_epub','org','project','export','export_space_epub','queued',clock_timestamp()+interval '24 hours');
       INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,direction,job_type,status,expires_at)
         VALUES ('trj_valid_native_export','org','project','space','export','export_space_native','queued',clock_timestamp()+interval '24 hours');
       INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,direction,job_type,status,input_payload,expires_at)
         VALUES ('trj_valid_native_import_space','org','project','space','import','import_space_native','pending_confirm','{"format":"native_package"}'::jsonb,clock_timestamp()+interval '1 hour');
       INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,direction,job_type,status,input_payload,expires_at)
         VALUES ('trj_valid_native_import_new_space','org','project',NULL,'import','import_new_space_native','pending_confirm','{"format":"native_package"}'::jsonb,clock_timestamp()+interval '1 hour');`,
    );
    assert.equal(
      query(
        db,
        `SELECT direction||':'||job_type||':'||status FROM document_transfer_jobs WHERE id='trj_valid_export';`,
      ),
      "export:export_space_pdf:succeeded",
    );
    assert.equal(
      query(
        db,
        `SELECT status FROM document_transfer_jobs WHERE id='trj_valid_import';`,
      ),
      "pending_confirm",
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname IN
           ('document_transfer_jobs_worker_claim',
            'document_transfer_jobs_project_created',
            'document_transfer_jobs_expires_cleanup');`,
      ),
      "3",
    );
    for (const [sql, err] of /** @type {[string, RegExp][]} */ ([
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_bad_direction','org','project','archive','export_space_pdf',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_direction_check/,
      ],
      [
        // An unknown job type violates both the closed enum and the
        // direction/type pair; PostgreSQL does not promise which check reports
        // first, so either rejection is the contract being enforced.
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_bad_type','org','project','export','export_space_pandoc',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_(job_type|direction_type)_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at) VALUES ('trj_bad_status','org','project','export','export_space_pdf','paused',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_status_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_cross_direction','org','project','export','import_markdown_zip',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_direction_type_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at) VALUES ('trj_export_confirm','org','project','export','export_space_pdf','pending_confirm',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_direction_status_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_cross_native_import_space','org','project','export','import_space_native',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_direction_type_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_cross_native_import_new','org','project','export','import_new_space_native',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_direction_type_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_cross_native_export','org','project','import','export_space_native',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_direction_type_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at) VALUES ('trj_native_export_confirm','org','project','export','export_space_native','pending_confirm',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_direction_status_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,input_payload,expires_at) VALUES ('trj_input_array','org','project','export','export_space_pdf','[]'::jsonb,clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_input_payload_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,preview_payload,expires_at) VALUES ('trj_preview_scalar','org','project','import','import_markdown_zip','"preview"'::jsonb,clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_preview_payload_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,result_payload,expires_at) VALUES ('trj_result_array','org','project','export','export_space_pdf','[1]'::jsonb,clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_result_payload_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,artifact_storage_key,expires_at) VALUES ('trj_partial_artifact','org','project','export','export_space_pdf','transfer/exports/x.pdf',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_artifact_shape_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,expires_at) VALUES ('trj_negative_size','org','project','export','export_space_pdf','k','application/pdf','a.pdf',-1,repeat('a',64),clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_artifact_shape_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,expires_at) VALUES ('trj_bad_digest','org','project','export','export_space_pdf','k','application/pdf','a.pdf',1,'NOT-A-SHA',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_artifact_shape_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,expires_at) VALUES ('trj_bad_media_type','org','project','export','export_space_pdf','k','PDF','a.pdf',1,repeat('a',64),clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_artifact_shape_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at) VALUES ('trj_success_without_artifact','org','project','export','export_space_pdf','succeeded',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_succeeded_artifact_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at) VALUES ('trj_expired_without_artifact','org','project','export','export_space_pdf','expired',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_expired_artifact_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,progress_current,expires_at) VALUES ('trj_negative_progress','org','project','export','export_space_pdf',-1,clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_progress_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,max_attempts,expires_at) VALUES ('trj_zero_attempts','org','project','export','export_space_pdf',0,clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_attempts_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_past_expiry','org','project','export','export_space_pdf',clock_timestamp()-interval '1 hour')`,
        /document_transfer_jobs_expiry_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,error_code,expires_at) VALUES ('trj_blank_error','org','project','export','export_space_pdf','   ',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_error_code_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,error_message,expires_at) VALUES ('trj_long_error','org','project','export','export_space_pdf',repeat('x',1001),clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_error_message_check/,
      ],
      [
        `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,expires_at) VALUES ('trj_missing_project','org','missing-project','export','export_space_pdf',clock_timestamp()+interval '1 hour')`,
        /document_transfer_jobs_project_id_fkey/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    console.log(
      "PASS: 0066 document_transfer_jobs rejects invalid direction/job_type/status enums, cross-direction pairs, export pending_confirm, non-object JSONB payloads, partial or negative artifact metadata, malformed media type/digest, succeeded/expired jobs without an artifact, negative progress, zero max_attempts, past expiry and blank error fields.",
    );

    // 0067: mermaid_render_cache constraints.
    query(
      db,
      `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256,created_by_user_id)
       VALUES ('project',repeat('b',64),'transfer/mermaid-cache/project/bbbb.png','image/png',128,400,200,repeat('c',64),'user');`,
    );
    for (const [sql, err] of /** @type {const} */ ([
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('project','NOT-SHA','k','image/png',10,10,10,repeat('c',64))`,
        /mermaid_render_cache_code_sha256_check/,
      ],
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,renderer_version,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('project',repeat('d',64),0,'k','image/png',10,10,10,repeat('c',64))`,
        /mermaid_render_cache_renderer_version_check/,
      ],
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('project',repeat('d',64),'   ','image/png',10,10,10,repeat('c',64))`,
        /mermaid_render_cache_object_key_check/,
      ],
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('project',repeat('d',64),'k','image/svg+xml',10,10,10,repeat('c',64))`,
        /mermaid_render_cache_media_type_check/,
      ],
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('project',repeat('d',64),'k','image/png',0,10,10,repeat('c',64))`,
        /mermaid_render_cache_byte_size_check/,
      ],
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('project',repeat('d',64),'k','image/png',10,0,10,repeat('c',64))`,
        /mermaid_render_cache_dimensions_check/,
      ],
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('project',repeat('d',64),'k','image/png',10,10,10,'BAD')`,
        /mermaid_render_cache_image_sha256_check/,
      ],
      [
        `INSERT INTO mermaid_render_cache(project_id,code_sha256,object_key,media_type,byte_size,width_px,height_px,image_sha256) VALUES ('missing-project',repeat('d',64),'k','image/png',10,10,10,repeat('c',64))`,
        /mermaid_render_cache_project_id_fkey/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    console.log(
      "PASS: 0067 mermaid_render_cache enforces sha256/dimensions/size/media_type/project FK constraints.",
    );

    // 0068: document_annotation_{threads,comments,mentions} constraints and zero z_core_change triggers.
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_trigger
          WHERE tgname = 'z_core_change'
            AND tgrelid IN (
              'public.document_annotation_threads'::regclass,
              'public.document_annotation_comments'::regclass,
              'public.document_annotation_mentions'::regclass
            );`,
      ),
      "0",
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN (
              'document_annotation_threads_doc_locale_status_idx',
              'document_annotation_threads_project_status_idx',
              'document_annotation_threads_idempotency_idx',
              'document_annotation_comments_one_root_per_thread_idx',
              'document_annotation_comments_thread_order_idx',
              'document_annotation_comments_idempotency_idx',
              'document_annotation_mentions_inbox_idx'
            );`,
      ),
      "7",
    );
    query(
      db,
      `INSERT INTO document_annotation_threads(
         id, organization_id, project_id, document_id, locale, status,
         created_by_user_id, anchor_kind, anchor_payload, anchor_context, comment_count
       ) VALUES (
         'at_valid_1', 'org', 'project', 'doc', 'en-US', 'open',
         'user', 'text_range',
         '{"kind":"text_range","startBlockId":"b1","endBlockId":"b1","exactText":"hello","prefix":"","suffix":"","startOffset":0,"endOffset":5}'::jsonb,
         '{"source":"working_copy"}'::jsonb,
         2
       );
       INSERT INTO document_annotation_comments(
         id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body
       ) VALUES (
         'ac_root_1', 'at_valid_1', 'org', 'project', 'doc', 'user', true, 'Initial annotation comment'
       ), (
         'ac_reply_1', 'at_valid_1', 'org', 'project', 'doc', 'user2', false, 'Reply @User'
       );
       INSERT INTO document_annotation_mentions(
         comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id
       ) VALUES (
         'ac_reply_1', 'at_valid_1', 'org', 'project', 'doc', 'user'
       );
       UPDATE document_annotation_threads
          SET status = 'resolved', resolved_by_user_id = 'user2', resolved_at = clock_timestamp()
        WHERE id = 'at_valid_1';`,
    );
    for (const [sql, err] of /** @type {const} */ ([
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,status,anchor_kind,anchor_payload) VALUES ('at_bad_status','org','project','doc','en-US','closed','block','{"kind":"block","blockId":"b1","blockType":"image","excerpt":""}'::jsonb)`,
        /document_annotation_threads_(status|resolved_state)_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,status,resolved_at,anchor_kind,anchor_payload) VALUES ('at_open_resolved_at','org','project','doc','en-US','open',clock_timestamp(),'block','{"kind":"block","blockId":"b1","blockType":"image","excerpt":""}'::jsonb)`,
        /document_annotation_threads_resolved_state_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,status,resolved_by_user_id,anchor_kind,anchor_payload) VALUES ('at_open_resolved_by','org','project','doc','en-US','open','user','block','{"kind":"block","blockId":"b1","blockType":"image","excerpt":""}'::jsonb)`,
        /document_annotation_threads_resolved_state_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,status,resolved_at,anchor_kind,anchor_payload) VALUES ('at_resolved_no_time','org','project','doc','en-US','resolved',NULL,'block','{"kind":"block","blockId":"b1","blockType":"image","excerpt":""}'::jsonb)`,
        /document_annotation_threads_resolved_state_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,anchor_kind,anchor_payload) VALUES ('at_bad_kind','org','project','doc','en-US','line','{"blockId":"b1"}'::jsonb)`,
        /document_annotation_threads_anchor_kind_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,anchor_kind,anchor_payload) VALUES ('at_array_payload','org','project','doc','en-US','block','[]'::jsonb)`,
        /document_annotation_threads_anchor_payload_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,anchor_kind,anchor_payload,anchor_context) VALUES ('at_scalar_ctx','org','project','doc','en-US','block','{"blockId":"b1"}'::jsonb,'"bad"'::jsonb)`,
        /document_annotation_threads_anchor_context_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,anchor_kind,anchor_payload,comment_count) VALUES ('at_neg_count','org','project','doc','en-US','block','{"blockId":"b1"}'::jsonb,-1)`,
        /document_annotation_threads_comment_count_check/,
      ],
      [
        `INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,anchor_kind,anchor_payload) VALUES ('at_missing_variant','org','project','doc','fr-FR','block','{"blockId":"b1"}'::jsonb)`,
        /document_annotation_threads_variant_fkey/,
      ],
      [
        `INSERT INTO document_annotation_comments(id,thread_id,organization_id,project_id,document_id,author_user_id,is_root,body) VALUES ('ac_second_root','at_valid_1','org','project','doc','user',true,'Duplicate root')`,
        /document_annotation_comments_one_root_per_thread_idx/,
      ],
      [
        `INSERT INTO document_annotation_comments(id,thread_id,organization_id,project_id,document_id,author_user_id,is_root,body) VALUES ('ac_blank_body','at_valid_1','org','project','doc','user',false,'   ')`,
        /document_annotation_comments_body_check/,
      ],
      [
        `INSERT INTO document_annotation_comments(id,thread_id,organization_id,project_id,document_id,author_user_id,is_root,body) VALUES ('ac_long_body','at_valid_1','org','project','doc','user',false,repeat('x',4001))`,
        /document_annotation_comments_body_check/,
      ],
      [
        `INSERT INTO document_annotation_mentions(comment_id,thread_id,organization_id,project_id,document_id,mentioned_user_id) VALUES ('ac_reply_1','at_valid_1','org','project','doc','user')`,
        /document_annotation_mentions_pkey/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    // Verify variant deletion cascades cleanly to threads, comments and mentions.
    query(
      db,
      `INSERT INTO document_variants(document_id,locale) VALUES ('doc','de-DE');
       INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,anchor_kind,anchor_payload)
       VALUES ('at_cascade_1','org','project','doc','de-DE','block','{"kind":"block","blockId":"b2","blockType":"divider","excerpt":""}'::jsonb);
       INSERT INTO document_annotation_comments(id,thread_id,organization_id,project_id,document_id,author_user_id,is_root,body)
       VALUES ('ac_cascade_1','at_cascade_1','org','project','doc','user',true,'Cascade check');
       INSERT INTO document_annotation_mentions(comment_id,thread_id,organization_id,project_id,document_id,mentioned_user_id)
       VALUES ('ac_cascade_1','at_cascade_1','org','project','doc','user2');
       DELETE FROM document_variants WHERE document_id='doc' AND locale='de-DE';`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM document_annotation_threads WHERE id='at_cascade_1')
              + (SELECT count(*) FROM document_annotation_comments WHERE id='ac_cascade_1')
              + (SELECT count(*) FROM document_annotation_mentions WHERE comment_id='ac_cascade_1');`,
      ),
      "0",
    );
    console.log(
      "PASS: 0068 document_annotation_{threads,comments,mentions} enforces status/resolved_at pairing, anchor_kind/JSONB shapes, single root comment per thread, 1..4000 body length, variant cascade and zero z_core_change triggers.",
    );

    // 0002_drawings: drawings, drawing_revisions, drawing_content_references, archive guards, and core_drawing_references(jsonb).
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_trigger
          WHERE tgname = 'z_core_change'
            AND tgrelid IN (
              'public.drawings'::regclass,
              'public.drawing_revisions'::regclass,
              'public.drawing_content_references'::regclass
            );`,
      ),
      "0",
    );
    query(
      db,
      `INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version)
       VALUES ('proj_drw_2','org','Active Drawing Project 2','en-US','active','meta_drw_2');
       INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
       VALUES ('drw_c1', 'project', 'Architecture Diagram', 1, 'user');
       INSERT INTO drawing_revisions(
         drawing_id, version, project_id,
         schema_object_key, schema_sha256, schema_byte_size,
         svg_object_key, svg_sha256, svg_byte_size,
         png_object_key, png_sha256, png_byte_size,
         width_px, height_px, extracted_text, created_by_user_id
       ) VALUES (
         'drw_c1', 1, 'project',
         'drawings/project/drw_c1/v1.schema.json', repeat('a', 64), 128,
         'drawings/project/drw_c1/v1.svg', repeat('b', 64), 256,
         'drawings/project/drw_c1/v1.png', repeat('c', 64), 512,
         800, 600, 'API Gateway Auth Service', 'user'
       );
       INSERT INTO drawing_revisions(
         drawing_id, version, project_id,
         schema_object_key, schema_sha256, schema_byte_size,
         svg_object_key, svg_sha256, svg_byte_size,
         width_px, height_px, extracted_text, created_by_user_id
       ) VALUES (
         'drw_c1', 2, 'project',
         'drawings/project/drw_c1/v2.schema.json', repeat('d', 64), 140,
         'drawings/project/drw_c1/v2.svg', repeat('e', 64), 300,
         800, 600, 'API Gateway v2', 'user'
       );
       UPDATE drawings SET current_version = 2 WHERE id = 'drw_c1';`,
    );
    for (const [sql, err] of /** @type {const} */ ([
      [
        `INSERT INTO drawings(id, project_id, title, current_version) VALUES ('drw_bad_ver', 'project', 'Bad', 0)`,
        /core_revision_check/,
      ],
      [
        `INSERT INTO drawings(id, project_id, title, current_version) VALUES ('drw_bad_title', 'project', repeat('x', 201), 1)`,
        /drawings_title_check/,
      ],
      [
        `UPDATE drawings SET project_id = 'proj_drw_2' WHERE id = 'drw_c1'`,
        /Drawing identity and Project are immutable/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px)
         VALUES ('drw_c1', 5, 'project', 'k/s5', repeat('a', 64), 10, 'k/v5', repeat('b', 64), 10, 100, 100)`,
        /drawing revision version must be exactly the current maximum plus one/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px)
         VALUES ('drw_c1', 3, 'project', 'k/s3', 'NOT-HEX', 10, 'k/v3', repeat('b', 64), 10, 100, 100)`,
        /drawing_revisions_schema_sha256_check/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px)
         VALUES ('drw_c1', 3, 'project', 'k/s3', repeat('a', 64), 4194305, 'k/v3', repeat('b', 64), 10, 100, 100)`,
        /drawing_revisions_schema_byte_size_check/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px)
         VALUES ('drw_c1', 3, 'project', 'k/s3', repeat('a', 64), 10, 'k/v3', repeat('b', 64), 4194305, 100, 100)`,
        /drawing_revisions_svg_byte_size_check/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, png_object_key, png_sha256, png_byte_size, width_px, height_px)
         VALUES ('drw_c1', 3, 'project', 'k/s3', repeat('a', 64), 10, 'k/v3', repeat('b', 64), 10, 'k/p3', repeat('c', 64), 8388609, 100, 100)`,
        /drawing_revisions_png_byte_size_check/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, png_object_key, width_px, height_px)
         VALUES ('drw_c1', 3, 'project', 'k/s3', repeat('a', 64), 10, 'k/v3', repeat('b', 64), 10, 'k/p3', 100, 100)`,
        /drawing_revisions_png_tuple_check/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px)
         VALUES ('drw_c1', 3, 'project', 'k/s3', repeat('a', 64), 10, 'k/v3', repeat('b', 64), 10, 0, 100)`,
        /drawing_revisions_width_px_check/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px)
         VALUES ('drw_c1', 3, 'project', 'k/s3', repeat('a', 64), 10, 'k/v3', repeat('b', 64), 10, 100, 16385)`,
        /drawing_revisions_height_px_check/,
      ],
      [
        `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px, extracted_text)
         VALUES ('drw_c1', 3, 'project', 'k/s3', repeat('a', 64), 10, 'k/v3', repeat('b', 64), 10, 100, 100, repeat('x', 32769))`,
        /drawing_revisions_extracted_text_check/,
      ],
      [
        `UPDATE drawing_revisions SET width_px = 900 WHERE drawing_id = 'drw_c1' AND version = 1`,
        /drawing_revisions rows are immutable/,
      ],
      [
        `DELETE FROM drawing_revisions WHERE drawing_id = 'drw_c1' AND version = 1`,
        /drawing_revisions rows are immutable/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }

    // KDoc working-copy trigger tracks (drawing_id, version) in drawing_content_references and blocks cleanup while referenced.
    query(
      db,
      `UPDATE document_working_copies
          SET body = '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"drawingBlock","id":"drw-blk-1","attrs":{"drawingId":"drw_c1","version":1,"title":"Arch"}}]}'::jsonb
        WHERE document_id = 'doc' AND locale = 'en-US';`,
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) || ':' || coalesce(max(source_id), '') FROM drawing_content_references WHERE project_id='project' AND drawing_id='drw_c1' AND version=1 AND source_kind='document_working_copies';`,
      ),
      '1:["doc", "en-US"]',
    );
    assert.match(
      query(
        db,
        `INSERT INTO drawing_content_references(project_id, drawing_id, version, source_kind, source_id)
         VALUES ('project', 'drw_c1', 1, 'document_working_copies', '["doc", "en-US"]');`,
        false,
      ),
      /drawing_content_references_pkey/,
    );
    assert.match(
      query(
        db,
        `BEGIN; SELECT set_config('docfabric.drawing_cleanup', 'true', true); DELETE FROM drawing_revisions WHERE drawing_id='drw_c1' AND version=1; COMMIT;`,
        false,
      ),
      /drawing_revisions rows are immutable/,
    );
    // Moving draft to version 2 drops v1 reference so cleanup can reclaim v1.
    query(
      db,
      `UPDATE document_working_copies
          SET body = '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"drawingBlock","id":"drw-blk-1","attrs":{"drawingId":"drw_c1","version":2,"title":"Arch v2"}}]}'::jsonb
        WHERE document_id = 'doc' AND locale = 'en-US';`,
    );
    assert.equal(
      query(
        db,
        `SELECT coalesce(string_agg(version::text, ',' ORDER BY version), '') FROM drawing_content_references WHERE project_id='project' AND drawing_id='drw_c1' AND source_kind='document_working_copies';`,
      ),
      "2",
    );
    query(
      db,
      `BEGIN; SELECT set_config('docfabric.drawing_cleanup', 'true', true); DELETE FROM drawing_revisions WHERE drawing_id='drw_c1' AND version=1; COMMIT;`,
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM drawing_revisions WHERE drawing_id='drw_c1' AND version=1;`,
      ),
      "0",
    );

    // Archived Project blocks drawing writes and new revisions.
    query(
      db,
      `INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version)
       VALUES ('proj_drw_arch','org','Archived Drawing Project','en-US','archived','meta_drw_arch');`,
    );
    assert.match(
      query(
        db,
        `INSERT INTO drawings(id, project_id, title, current_version) VALUES ('drw_arch_block', 'proj_drw_arch', 'Frozen', 1)`,
        false,
      ),
      /Archived Project freezes drawings/,
    );
    console.log(
      "PASS: 0002_drawings enforces monotonic revisions, 4/8 MiB & sha256/dimension bounds, immutability, archive guard, and core_drawing_references tracking.",
    );

    // 0003_site_seo_and_redirects: site_distribution_settings & site_redirects constraints, defaults, index, and cascade deletes.
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_trigger
          WHERE tgname = 'z_core_change'
            AND tgrelid IN (
              'public.site_distribution_settings'::regclass,
              'public.site_redirects'::regclass
            );`,
      ),
      "0",
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_indexes
          WHERE schemaname='public' AND tablename='site_redirects' AND indexname='site_redirects_site_updated_idx';`,
      ),
      "1",
    );
    query(
      db,
      `INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
       VALUES
         ('site_seo_1','project','org','site-seo-1','user','{"name":"SEO Site 1"}'::jsonb,'seo_m1'),
         ('site_seo_2','project','org','site-seo-2','user','{"name":"SEO Site 2"}'::jsonb,'seo_m2');
       INSERT INTO users(id,display_name) VALUES ('user_seo_creator','SEO Creator');
       INSERT INTO site_distribution_settings(site_id,metadata_version)
         VALUES ('site_seo_1','dist_m1');
       INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version,created_by_user_id)
         VALUES ('red_1','site_seo_1','/docs/old-1','/docs/new-1','red_m1','user_seo_creator');
       INSERT INTO site_redirects(id,site_id,source_path,target_path,status_code,note,metadata_version)
         VALUES
           ('red_2','site_seo_1','/docs/old-2','https://example.com/target',302,'External', 'red_m2'),
           ('red_3','site_seo_1','/docs/old-3','/docs/new-3',307,'Temp 307','red_m3'),
           ('red_4','site_seo_1','/docs/old-4','/docs/new-4',308,'Perm 308','red_m4'),
           ('red_5','site_seo_2','/docs/old-1','/docs/site2-new',301,'Same source on other site','red_m5');`,
    );
    assert.equal(
      query(
        db,
        `SELECT (NOT robots_disallow_all)
            AND (robots_extra_rules = '')
            AND llms_txt_enabled
            AND llms_full_txt_enabled
            AND (llms_full_max_bytes = 2097152)
            AND markdown_endpoints_enabled
         FROM site_distribution_settings WHERE site_id='site_seo_1';`,
      ),
      "t",
    );
    assert.equal(
      query(
        db,
        `SELECT status_code || '|' || note FROM site_redirects WHERE id='red_1';`,
      ),
      "301|",
    );
    for (const [sql, err] of /** @type {const} */ ([
      [
        `UPDATE site_distribution_settings SET robots_extra_rules = repeat('x', 4001) WHERE site_id='site_seo_1'`,
        /site_distribution_settings_robots_extra_rules_check/,
      ],
      [
        `UPDATE site_distribution_settings SET llms_full_max_bytes = 65535 WHERE site_id='site_seo_1'`,
        /site_distribution_settings_llms_full_max_bytes_check/,
      ],
      [
        `UPDATE site_distribution_settings SET llms_full_max_bytes = 10485761 WHERE site_id='site_seo_1'`,
        /site_distribution_settings_llms_full_max_bytes_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version) VALUES ('red_dup','site_seo_1','/docs/old-1','/docs/other','m')`,
        /site_redirects_site_source_key/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,status_code,metadata_version) VALUES ('red_bad_code','site_seo_1','/docs/bad-code','/docs/new',303,'m')`,
        /site_redirects_status_code_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version) VALUES ('red_root','site_seo_1','/','/docs/new','m')`,
        /site_redirects_source_path_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version) VALUES ('red_noslash','site_seo_1','docs/old','/docs/new','m')`,
        /site_redirects_source_path_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version) VALUES ('red_srclen','site_seo_1','/' || repeat('a', 512),'/docs/new','m')`,
        /site_redirects_source_path_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version) VALUES ('red_tgt_blank','site_seo_1','/docs/blank','   ','m')`,
        /site_redirects_target_path_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version) VALUES ('red_tgtlen','site_seo_1','/docs/tgtlen','/' || repeat('b', 1024),'m')`,
        /site_redirects_target_path_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,metadata_version) VALUES ('red_self','site_seo_1','/docs/same','/docs/same','m')`,
        /site_redirects_distinct_paths_check/,
      ],
      [
        `INSERT INTO site_redirects(id,site_id,source_path,target_path,note,metadata_version) VALUES ('red_notelen','site_seo_1','/docs/notelen','/docs/new',repeat('n', 201),'m')`,
        /site_redirects_note_check/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    // Deleting creator sets created_by_user_id to NULL; deleting Site cascades distribution settings and redirects.
    query(
      db,
      `DELETE FROM users WHERE id='user_seo_creator';
       DELETE FROM sites WHERE id='site_seo_2';`,
    );
    assert.equal(
      query(
        db,
        `SELECT coalesce(created_by_user_id, '<NULL>') FROM site_redirects WHERE id='red_1';`,
      ),
      "<NULL>",
    );
    query(db, `DELETE FROM sites WHERE id='site_seo_1';`);
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM site_distribution_settings WHERE site_id IN ('site_seo_1','site_seo_2'))
              + (SELECT count(*) FROM site_redirects WHERE site_id IN ('site_seo_1','site_seo_2'));`,
      ),
      "0",
    );
    console.log(
      "PASS: 0003_site_seo_and_redirects enforces distribution defaults/bounds, redirect uniqueness/status/path/note checks, SET NULL creator, ON DELETE CASCADE, and zero z_core_change triggers.",
    );

    // 0004_mcp_and_token_scopes: mcp_enabled default/not-null and identity_credentials.access_scope default/check.
    query(
      db,
      `INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
         VALUES ('site_mcp_1','project','org','site-mcp-1','user','{"name":"MCP Site"}'::jsonb,'mcp_m1');
       INSERT INTO site_distribution_settings(site_id,metadata_version)
         VALUES ('site_mcp_1','dist_mcp_1');
       INSERT INTO identity_credentials(token_hash,id,user_id,organization_id,name,token_prefix,created_by,expires_at)
         VALUES (repeat('a',64),'tok_default_scope','user','org','Default Scope','AbCd1234','user',now()+interval '1 day');
       INSERT INTO identity_credentials(token_hash,id,user_id,organization_id,name,token_prefix,created_by,access_scope,expires_at)
         VALUES (repeat('b',64),'tok_readonly_scope','user','org','ReadOnly Scope','EfGh5678','user','read_only',now()+interval '1 day');`,
    );
    assert.equal(
      query(
        db,
        `SELECT mcp_enabled FROM site_distribution_settings WHERE site_id='site_mcp_1';`,
      ),
      "t",
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT access_scope FROM identity_credentials WHERE id='tok_default_scope')
           || '|' || (SELECT access_scope FROM identity_credentials WHERE id='tok_readonly_scope');`,
      ),
      "read_write|read_only",
    );
    for (const [sql, err] of /** @type {const} */ ([
      [
        `UPDATE site_distribution_settings SET mcp_enabled = NULL WHERE site_id='site_mcp_1'`,
        /mcp_enabled/,
      ],
      [
        `INSERT INTO identity_credentials(token_hash,id,user_id,organization_id,name,token_prefix,created_by,access_scope,expires_at)
           VALUES (repeat('c',64),'tok_bad_scope','user','org','Bad Scope','IjKl9012','user','admin',now()+interval '1 day')`,
        /identity_credentials_access_scope_check/,
      ],
      [
        `INSERT INTO identity_credentials(token_hash,id,user_id,organization_id,name,token_prefix,created_by,access_scope,expires_at)
           VALUES (repeat('d',64),'tok_empty_scope','user','org','Empty Scope','MnOp3456','user','',now()+interval '1 day')`,
        /identity_credentials_access_scope_check/,
      ],
      [
        `UPDATE identity_credentials SET access_scope = NULL WHERE id='tok_default_scope'`,
        /access_scope/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    query(
      db,
      `DELETE FROM identity_credentials WHERE id IN ('tok_default_scope','tok_readonly_scope');
       DELETE FROM sites WHERE id='site_mcp_1';`,
    );
    console.log(
      "PASS: 0004_mcp_and_token_scopes enforces site_distribution_settings.mcp_enabled (DEFAULT true NOT NULL) and identity_credentials.access_scope (DEFAULT 'read_write' CHECK IN ('read_only','read_write')).",
    );

    // 0005_outbound_webhooks: subscription/delivery/SMTP constraints, same-transaction fan-out
    // (business kinds + optional raw core.change.v1) with unique-index idempotency, and the
    // extended organization audit operation whitelist.
    query(
      db,
      `INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,metadata_version,created_by_user_id,enabled)
         VALUES ('whs_org','org',NULL,'Org Hook','webhook','https://hooks.example.com/org','{"business":["revision.submitted"],"raw":false}'::jsonb,'whs_m1','user',true),
                ('whs_project','org','project','Project Hook','slack','https://hooks.slack.com/services/T000/B000/XXXX','{"business":["revision.submitted","annotation.mentioned"],"raw":true}'::jsonb,'whs_m2','user',true),
                ('whs_off','org','project','Disabled Hook','webhook','https://hooks.example.com/off','{"business":["revision.submitted"],"raw":false}'::jsonb,'whs_m3','user',false);
       INSERT INTO notification_smtp_settings(organization_id,host,port,from_address,metadata_version)
         VALUES ('org','smtp.example.com',587,'docs@example.com','smtp_m1');`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT enabled FROM webhook_subscriptions WHERE id='whs_org')::text
           || '|' || (SELECT security FROM notification_smtp_settings WHERE organization_id='org')
           || '|' || (SELECT count(*) FROM webhook_deliveries);`,
      ),
      "true|starttls|0",
    );
    query(
      db,
      `INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at)
         VALUES ('evt_wh_business','project','notification.event.v1','doc_wh','{"kind":"revision.submitted"}'::jsonb, clock_timestamp());`,
    );
    assert.equal(
      query(
        db,
        `SELECT string_agg(subscription_id || ':' || event_kind || ':' || state, ',' ORDER BY subscription_id)
           FROM webhook_deliveries WHERE event_id='evt_wh_business';`,
      ),
      "whs_org:revision.submitted:pending,whs_project:revision.submitted:pending",
    );
    query(
      db,
      `INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at)
         VALUES ('evt_wh_raw','project','core.change.v1','doc_wh','{"id":"evt_wh_raw","eventType":"core.change.v1"}'::jsonb, clock_timestamp()),
                ('evt_wh_unsubscribed','project','notification.event.v1','doc_wh','{"kind":"document.expired"}'::jsonb, clock_timestamp());`,
    );
    assert.equal(
      query(
        db,
        `SELECT string_agg(subscription_id, ',' ORDER BY subscription_id) FROM webhook_deliveries WHERE event_id='evt_wh_raw';`,
      ),
      "whs_project",
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM webhook_deliveries WHERE event_id='evt_wh_unsubscribed')
           || '|' || (SELECT count(*) FROM webhook_deliveries WHERE event_kind IS NULL)
           || '|' || (SELECT count(*) FROM pg_trigger WHERE tgname='z_webhook_fanout' AND NOT tgisinternal);`,
      ),
      "0|1|1",
    );
    for (const [sql, err] of /** @type {const} */ ([
      [
        `INSERT INTO webhook_deliveries(id,subscription_id,organization_id,project_id,event_id,event_type,event_kind,payload) VALUES ('whd_dup','whs_org','org','project','evt_wh_business','notification.event.v1','revision.submitted','{}'::jsonb)`,
        /webhook_deliveries_subscription_event_key/,
      ],
      [
        `INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,metadata_version,created_by_user_id) VALUES ('whs_bad_channel','org',NULL,'Bad','telegram','https://hooks.example.com/x','{}'::jsonb,'m','user')`,
        /webhook_subscriptions_channel_check/,
      ],
      [
        `INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,recipients,event_filters,metadata_version,created_by_user_id) VALUES ('whs_smtp_target','org',NULL,'Bad','smtp','https://hooks.example.com/x',ARRAY['a@example.com'],'{}'::jsonb,'m','user')`,
        /webhook_subscriptions_channel_target_check/,
      ],
      [
        `INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,recipients,event_filters,metadata_version,created_by_user_id) VALUES ('whs_slack_recipients','org',NULL,'Bad','slack','https://hooks.slack.com/services/A/B/C',ARRAY['a@example.com'],'{}'::jsonb,'m','user')`,
        /webhook_subscriptions_channel_recipients_check/,
      ],
      [
        `INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,secret_encrypted,metadata_version,created_by_user_id) VALUES ('whs_bad_secret','org',NULL,'Bad','webhook','https://hooks.example.com/x','{}'::jsonb,'plaintext','m','user')`,
        /webhook_subscriptions_secret_encrypted_check/,
      ],
      [
        `INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,metadata_version,created_by_user_id) VALUES ('whs_short_url','org',NULL,'Bad','webhook','http://','{}'::jsonb,'m','user')`,
        /webhook_subscriptions_target_url_check/,
      ],
      [
        `INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,metadata_version,created_by_user_id) VALUES ('whs_cross_org','org_absent','project','Bad','webhook','https://hooks.example.com/x','{}'::jsonb,'m','user')`,
        /webhook_subscriptions_project_id_organization_id_fkey|webhook_subscriptions_organization_id_fkey/,
      ],
      [
        `INSERT INTO webhook_deliveries(id,subscription_id,organization_id,project_id,event_type,payload) VALUES ('whd_bad_type','whs_org','org','project','ai.job.v1','{}'::jsonb)`,
        /webhook_deliveries_event_type_check/,
      ],
      [
        `INSERT INTO webhook_deliveries(id,subscription_id,organization_id,project_id,event_type,event_kind,payload) VALUES ('whd_missing_kind','whs_org','org','project','core.change.v1','revision.submitted','{}'::jsonb)`,
        /webhook_deliveries_kind_check/,
      ],
      [
        `INSERT INTO webhook_deliveries(id,subscription_id,organization_id,project_id,event_type,payload,attempts,max_attempts) VALUES ('whd_over_attempts','whs_org','org','project','core.change.v1','{}'::jsonb,9,8)`,
        /webhook_deliveries_attempts_check/,
      ],
      [
        `INSERT INTO webhook_deliveries(id,subscription_id,organization_id,project_id,event_type,payload,error_code) VALUES ('whd_bad_error','whs_org','org','project','core.change.v1','{}'::jsonb,'BOOM')`,
        /webhook_deliveries_error_code_check/,
      ],
      [
        `INSERT INTO notification_smtp_settings(organization_id,host,username,from_address,metadata_version) VALUES ('org','smtp.example.com','user-only','docs@example.com','m2')`,
        /notification_smtp_settings_credentials_check/,
      ],
      [
        `INSERT INTO notification_smtp_settings(organization_id,host,security,from_address,metadata_version) VALUES ('org','smtp.example.com','ssl','docs@example.com','m3')`,
        /notification_smtp_settings_security_check/,
      ],
    ])) {
      assert.match(query(db, sql, false), err);
    }
    // Business emission triggers expand editorial decisions and annotation mentions
    // into notification events for subscribed kinds only. The `site.activated`
    // emitter shares this helper but is proven end to end in the P3-T069 real-stack
    // acceptance, where the real activation path satisfies the active-head guards.
    query(
      db,
      `UPDATE webhook_subscriptions
          SET event_filters = '{"business":["revision.submitted","revision.returned","annotation.mentioned"],"raw":true}'::jsonb
        WHERE id='whs_project';
       INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reason)
         VALUES ('decision_notify','doc','en-US',91,'submit',1,'user',NULL),
                ('decision_notify_return','doc','en-US',92,'return',1,'user','Needs work');
       INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,status,created_by_user_id,anchor_kind,anchor_payload,comment_count)
         VALUES ('at_notify','org','project','doc','en-US','open','user','block','{"kind":"block","blockId":"b1","blockType":"paragraph","excerpt":""}'::jsonb,1);
       INSERT INTO document_annotation_comments(id,thread_id,organization_id,project_id,document_id,author_user_id,is_root,body)
         VALUES ('ac_notify','at_notify','org','project','doc','user',true,'Notify body');
       INSERT INTO document_annotation_mentions(comment_id,thread_id,organization_id,project_id,document_id,mentioned_user_id)
         VALUES ('ac_notify','at_notify','org','project','doc','user');`,
    );
    assert.equal(
      query(
        db,
        `SELECT string_agg(event_kind || '@' || subscription_id, ',' ORDER BY event_kind, subscription_id)
           FROM webhook_deliveries
          WHERE event_kind IN ('revision.submitted','revision.returned','annotation.mentioned')
            AND event_id IN (SELECT id FROM outbox_events WHERE event_type='notification.event.v1' AND jsonb_exists(payload, 'target'));`,
      ),
      "annotation.mentioned@whs_project,revision.returned@whs_project,revision.submitted@whs_org,revision.submitted@whs_project",
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM outbox_events WHERE event_type='notification.event.v1' AND jsonb_exists(payload,'target') AND payload->>'kind'='document.expired')
           || '|' || (SELECT count(*) FROM outbox_events WHERE event_type='notification.event.v1' AND jsonb_exists(payload,'target') AND (jsonb_exists(payload,'body') OR jsonb_exists(payload,'answer') OR jsonb_exists(payload,'comment')))
           || '|' || (SELECT count(*) FROM outbox_events WHERE event_type='notification.event.v1' AND jsonb_exists(payload,'target') AND coalesce(payload->>'deepLink','') NOT LIKE '/projects/%');`,
      ),
      "0|0|0",
    );
    console.log(
      "PASS: 0005 business emission expands editorial decisions and annotation mentions into notification events for subscribed kinds only, carrying target metadata, titles and deep links (no bodies; activation emission proven by P3-T069).",
    );

    // Paired audit: the trigger derives the operation from the transaction context and
    // writes the organization ledger for org-scoped rows and the project ledger otherwise.
    // The Project row is a standard core.change.v1 envelope (target kind
    // webhook_subscription) that is inserted as already processed, so the fan-out
    // trigger never turns an audit row into a delivery.
    query(
      db,
      `BEGIN;
       SELECT set_config('docfabric.actor_id','user',true),
              set_config('docfabric.operation','notification-subscription-create',true),
              set_config('docfabric.mutation_id','mut_wh_audit',true);
       INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,metadata_version,created_by_user_id)
         VALUES ('whs_audit_org','org',NULL,'Audited Org Hook','webhook','https://hooks.example.com/audit-org','{"business":["revision.submitted"],"raw":false}'::jsonb,'whs_m4','user'),
                ('whs_audit_project','org','project','Audited Project Hook','webhook','https://hooks.example.com/audit-project','{"business":["revision.approved"],"raw":false}'::jsonb,'whs_m5','user');
       COMMIT;`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM organization_change_outbox WHERE organization_id='org' AND payload->>'operation'='notification-subscription-create')
           || '|' || (SELECT count(*) FROM organization_change_audit WHERE organization_id='org' AND operation='notification-subscription-create' AND mutation_id='mut_wh_audit')
           || '|' || (SELECT count(*) FROM core_change_audit WHERE operation='notification-subscription-create' AND mutation_id='mut_wh_audit')
           || '|' || (SELECT count(*) FROM outbox_events WHERE event_type='core.change.v1' AND processed_at IS NOT NULL
                        AND payload->>'operation'='notification-subscription-create' AND payload->'target'->>'kind'='webhook_subscription'
                        AND payload->>'id' = id::text AND payload->'versions'->>'metadataVersion'='whs_m5'
                        AND aggregate_id::text='whs_audit_project' AND payload::text !~ 'hooks\\.example\\.com');`,
      ),
      "1|1|1|1",
    );
    // Every earlier row was written without a request context and therefore
    // wrote no audit row; the enabled raw mirror above received none of the
    // audit envelopes although an ordinary core.change.v1 did reach it.
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM organization_change_audit WHERE operation LIKE 'notification-%' AND mutation_id IS DISTINCT FROM 'mut_wh_audit')
           || '|' || (SELECT count(*) FROM core_change_audit WHERE operation LIKE 'notification-%' AND mutation_id IS DISTINCT FROM 'mut_wh_audit')
           || '|' || (SELECT count(*) FROM webhook_deliveries d JOIN outbox_events e ON e.id=d.event_id WHERE e.processed_at IS NOT NULL);`,
      ),
      "0|0|0",
    );
    // A notification operation may only change the row it names: an unrelated
    // change aborts instead of being attributed to the operation.
    assert.match(
      query(
        db,
        `BEGIN;
         SELECT set_config('docfabric.actor_id','user',true),
                set_config('docfabric.operation','notification-subscription-create',true),
                set_config('docfabric.mutation_id','mut_wh_mismatch',true);
         UPDATE webhook_subscriptions SET name='Misattributed' WHERE id='whs_audit_org';
         COMMIT;`,
        false,
      ),
      /notification operation notification-subscription-create may not update webhook_subscriptions/,
    );
    assert.equal(
      query(
        db,
        `SELECT name FROM webhook_subscriptions WHERE id='whs_audit_org'`,
      ),
      "Audited Org Hook",
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM organization_change_audit WHERE mutation_id='mut_wh_mismatch'`,
      ),
      "0",
    );
    assert.match(
      query(
        db,
        `INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
           VALUES ('22222222-2222-2222-2222-222222222222','org','{}'::jsonb, clock_timestamp());
         INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
           VALUES ('22222222-2222-2222-2222-222222222222','org','user','bogus-operation','mut_wh_2',clock_timestamp());`,
        false,
      ),
      /organization_change_audit_operation_check/,
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal
           AND tgrelid IN ('webhook_subscriptions'::regclass,'webhook_deliveries'::regclass,'notification_smtp_settings'::regclass);`,
      ),
      "0",
    );
    query(
      db,
      `DELETE FROM webhook_subscriptions WHERE id IN ('whs_org','whs_project','whs_off','whs_audit_org','whs_audit_project');
       DELETE FROM notification_smtp_settings WHERE organization_id='org';`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM webhook_deliveries)
           || '|' || (SELECT count(*) FROM webhook_subscriptions)
           || '|' || (SELECT count(*) FROM notification_smtp_settings);`,
      ),
      "0|0|0",
    );
    console.log(
      "PASS: 0005_outbound_webhooks enforces subscription channel/target/recipient/secret checks, delivery state/attempt/error/kind checks, SMTP security/credential pairing, same-transaction fan-out for business kinds and optional raw core.change.v1 with unique-index idempotency, CASCADE cleanup, the extended organization audit whitelist, paired context-derived audit that never fans out, and rejection of a change a notification operation may not make.",
    );

    // P8-T032 / 0013_working_copy_digest_and_light_triggers constraints & fallback maintenance
    query(
      db,
      `INSERT INTO assets(id,project_id,name) VALUES ('wc13_ast_a','project','WC13 A'),('wc13_ast_b','project','WC13 B');
       INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
         VALUES ('wc13_ast_a',1,'wc13/a/1','image/png',1,repeat('a',64)),('wc13_ast_b',1,'wc13/b/1','image/png',1,repeat('b',64));
       INSERT INTO drawings(id,project_id,title,current_version,created_by_user_id)
         VALUES ('wc13_drw_1','project','WC13 Drawing',1,'user');
       INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px,created_by_user_id)
         VALUES ('wc13_drw_1',1,'project','wc13/d/1.json',repeat('c',64),10,'wc13/d/1.svg',repeat('d',64),10,100,100,'user');
       INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('wc13_doc','project','space','wc13_m1');
       INSERT INTO document_variants(document_id,locale) VALUES ('wc13_doc','en-US');
       INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
         VALUES ('wc13_doc','en-US','wc13_v1','WC13 Title','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"wc13-img","attrs":{"assetId":"wc13_ast_a","alt":"a"}}]}'::jsonb);
       INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
         SELECT document_id,locale,1,version,title,audience,body FROM document_working_copies WHERE document_id='wc13_doc' AND locale='en-US';
       UPDATE document_variants SET approved_revision=1, editorial_state='approved' WHERE document_id='wc13_doc' AND locale='en-US';`,
    );
    assert.equal(
      query(
        db,
        `SELECT (w.body_sha256 = public.core_jsonb_sha256(w.body))
            AND (r.body_sha256 = public.core_jsonb_sha256(r.body))
            AND (NOT w.has_unapproved_changes)
            AND w.asset_ref_ids = ARRAY['wc13_ast_a']::text[]
            AND w.drawing_refs = '{}'::text[]
         FROM document_working_copies w
         JOIN document_revisions r ON r.document_id=w.document_id AND r.locale=w.locale AND r.revision_no=1
         WHERE w.document_id='wc13_doc' AND w.locale='en-US';`,
      ),
      "t",
    );
    assert.match(
      query(
        db,
        `UPDATE document_working_copies SET body_sha256='bad-sha' WHERE document_id='wc13_doc' AND locale='en-US';`,
        false,
      ),
      /document_working_copies_body_sha256_check/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body,body_sha256)
         VALUES ('wc13_doc','en-US',2,'wc13_v1','WC13 Title','Public','${literal}','INVALID');`,
        false,
      ),
      /document_revisions_body_sha256_check/,
    );
    assert.match(
      query(
        db,
        `UPDATE document_revisions SET body_sha256=repeat('0',64) WHERE document_id='wc13_doc' AND locale='en-US' AND revision_no=1;`,
        false,
      ),
      /document_revisions rows are immutable/,
    );
    // Direct SQL update without GUC must authoritatively recompute body_sha256, refs, ledger rows, and has_unapproved_changes.
    query(
      db,
      `UPDATE document_working_copies
       SET body='{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"wc13-img-2","attrs":{"assetId":"wc13_ast_b","alt":"b"}},{"type":"drawingBlock","id":"wc13-drw-1","attrs":{"drawingId":"wc13_drw_1","version":1}}]}'::jsonb,
           body_sha256=repeat('0',64)
       WHERE document_id='wc13_doc' AND locale='en-US';`,
    );
    assert.equal(
      query(
        db,
        `SELECT (body_sha256 = public.core_jsonb_sha256(body))
            AND has_unapproved_changes
            AND asset_ref_ids = ARRAY['wc13_ast_b']::text[]
            AND drawing_refs = ARRAY['wc13_drw_1:1']::text[]
            AND (SELECT COALESCE(string_agg(asset_id,',' ORDER BY asset_id),'') FROM asset_content_references WHERE project_id='project' AND source_kind='document_working_copies' AND source_id='["wc13_doc", "en-US"]') = 'wc13_ast_b'
            AND (SELECT COALESCE(string_agg(drawing_id||':'||version::text,',' ORDER BY drawing_id,version),'') FROM drawing_content_references WHERE project_id='project' AND source_kind='document_working_copies' AND source_id='["wc13_doc", "en-US"]') = 'wc13_drw_1:1'
         FROM document_working_copies WHERE document_id='wc13_doc' AND locale='en-US';`,
      ),
      "t",
    );
    // Revert back to original body and confirm has_unapproved_changes flips back to false.
    query(
      db,
      `UPDATE document_working_copies
       SET body='{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"wc13-img","attrs":{"assetId":"wc13_ast_a","alt":"a"}}]}'::jsonb
       WHERE document_id='wc13_doc' AND locale='en-US';`,
    );
    assert.equal(
      query(
        db,
        `SELECT (NOT has_unapproved_changes)
            AND (SELECT COALESCE(string_agg(asset_id,','),'') FROM asset_content_references WHERE project_id='project' AND source_kind='document_working_copies' AND source_id='["wc13_doc", "en-US"]') = 'wc13_ast_a'
            AND (SELECT count(*) FROM drawing_content_references WHERE project_id='project' AND source_kind='document_working_copies' AND source_id='["wc13_doc", "en-US"]') = 0
         FROM document_working_copies WHERE document_id='wc13_doc' AND locale='en-US';`,
      ),
      "t",
    );
    console.log(
      "PASS: 0013_working_copy_digest_and_light_triggers enforces body_sha256 checks, revision immutability, fallback digest/reference maintenance, lightweight asset/drawing reference ledger sync, and O(1) has_unapproved_changes.",
    );

    // P2-T158 / 0018_editorial_productivity: templates, editorial settings,
    // assigned reviewer pointer, decision reviewer FK, rotate context and
    // revision action operation vocabulary.
    query(
      db,
      `INSERT INTO organizations(id,name) VALUES ('ed18_org','Ed Org'),('ed18_org2','Ed Org 2');
       INSERT INTO users(id,display_name) VALUES ('ed18_rev','Ed Reviewer'),('ed18_assignee','Ed Assignee');
       INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
         VALUES ('ed18_proj','ed18_org','Ed Project','en-US','ed18_pm1');
       INSERT INTO spaces(id,project_id,name) VALUES ('ed18_sp','ed18_proj','Ed Space');
       INSERT INTO documents(id,project_id,space_id,metadata_version)
         VALUES ('ed18_doc','ed18_proj','ed18_sp','ed18_dm1'),
                ('ed18_draft_doc','ed18_proj','ed18_sp','ed18_dm2'),
                ('ed18_del_doc','ed18_proj','ed18_sp','ed18_dm3');
       INSERT INTO document_variants(document_id,locale)
         VALUES ('ed18_doc','en-US'),('ed18_draft_doc','en-US'),('ed18_del_doc','en-US');
       INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
         VALUES ('ed18_doc','en-US',1,'ed18_draft_1','Ed Doc','Public','${literal}'::jsonb);
       UPDATE document_variants SET review_revision=1, editorial_state='in_review' WHERE document_id='ed18_doc' AND locale='en-US';
       UPDATE document_variants SET deleted_at=clock_timestamp(), deleted_by='user' WHERE document_id='ed18_del_doc' AND locale='en-US';`,
    );
    // document_templates: composite FKs, immutable identity, case-insensitive
    // per-scope naming and asset/drawing reference tracking.
    query(
      db,
      `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,locale,body,metadata_version)
         VALUES ('tpl_ed18','ed18_org','ed18_proj',NULL,'PRD Template','en-US',
                 '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[]}]}'::jsonb,'tpl_m1'),
                ('tpl_ed18_space','ed18_org','ed18_proj','ed18_sp','prd template','en-US',
                 '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[]}]}'::jsonb,'tpl_m2'),
                ('tpl_ed18_ref','ed18_org','ed18_proj',NULL,'Reference Template','en-US',
                 '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"ed18_img","attrs":{"assetId":"ed18_asset"}},{"type":"drawingBlock","id":"ed18_draw","attrs":{"drawingId":"ed18_drw","version":1}}]}'::jsonb,'tpl_m3');`,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,locale,body,metadata_version)
         VALUES ('tpl_ed18_dup','ed18_org','ed18_proj',NULL,'prd template','en-US','{"schema":"kdoc"}'::jsonb,'tpl_m4');`,
        false,
      ),
      /document_templates_project_name_uidx/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,locale,body,metadata_version)
         VALUES ('tpl_ed18_space_dup','ed18_org','ed18_proj','ed18_sp','PRD TEMPLATE','en-US','{"schema":"kdoc"}'::jsonb,'tpl_m4');`,
        false,
      ),
      /document_templates_space_name_uidx/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,locale,body,metadata_version)
         VALUES ('tpl_ed18_cross','ed18_org','ed18_proj','space3','Cross Space','en-US','{"schema":"kdoc"}'::jsonb,'tpl_m4');`,
        false,
      ),
      /document_templates_project_space_fkey/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,locale,body,metadata_version)
         VALUES ('tpl_ed18_orgbad','ed18_org2','ed18_proj',NULL,'Cross Org','en-US','{"schema":"kdoc"}'::jsonb,'tpl_m4');`,
        false,
      ),
      /document_templates_project_org_fkey/,
    );
    assert.match(
      query(
        db,
        `UPDATE document_templates SET id='tpl_ed18_renamed' WHERE id='tpl_ed18';`,
        false,
      ),
      /Document template identity, organization and project are immutable|document_templates_identity_immutable/,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM asset_content_references WHERE project_id='ed18_proj' AND asset_id='ed18_asset' AND source_kind='document_templates' AND source_id LIKE '%tpl_ed18_ref%')
             || '|' || (SELECT count(*) FROM drawing_content_references WHERE project_id='ed18_proj' AND drawing_id='ed18_drw' AND version=1 AND source_kind='document_templates' AND source_id LIKE '%tpl_ed18_ref%');`,
      ),
      "1|1",
    );
    query(
      db,
      `UPDATE document_templates SET body='{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[]}]}'::jsonb WHERE id='tpl_ed18_ref';`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM asset_content_references WHERE project_id='ed18_proj' AND source_kind='document_templates')
             || '|' || (SELECT count(*) FROM drawing_content_references WHERE project_id='ed18_proj' AND source_kind='document_templates');`,
      ),
      "0|0",
    );
    query(db, `DELETE FROM document_templates WHERE id='tpl_ed18_ref';`);
    // document_template_categories: case-insensitive unique name, cross-project FK,
    // category CHECK alignment, immutable identity and delete resets templates to 'custom'.
    query(
      db,
      `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
         VALUES ('ed18_proj2','ed18_org','Ed Project 2','en-US','ed18_pm2');
       INSERT INTO document_template_categories(id,organization_id,project_id,name,sort_order,metadata_version)
         VALUES ('tcat_ed18_1','ed18_org','ed18_proj','设计评审',1,'tcm_1'),
                ('tcat_ed18_other','ed18_org','ed18_proj2','设计评审',1,'tcm_2');
       INSERT INTO document_templates(id,organization_id,project_id,space_id,name,category,custom_category_id,locale,body,metadata_version)
         VALUES ('tpl_ed18_cat','ed18_org','ed18_proj',NULL,'Design Review Template','tcat_ed18_1','tcat_ed18_1','en-US',
                 '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[]}]}'::jsonb,'tpl_cm1');`,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_template_categories(id,organization_id,project_id,name,sort_order,metadata_version)
         VALUES ('tcat_ed18_dup','ed18_org','ed18_proj','设计评审',2,'tcm_dup');`,
        false,
      ),
      /document_template_categories_project_name_uidx/,
    );
    assert.match(
      query(
        db,
        `UPDATE document_template_categories SET id='tcat_ed18_bad' WHERE id='tcat_ed18_1';`,
        false,
      ),
      /Document template category identity, organization and project are immutable|document_template_categories_identity_immutable/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,category,custom_category_id,locale,body,metadata_version)
         VALUES ('tpl_ed18_cat_cross','ed18_org','ed18_proj',NULL,'Cross Cat','tcat_ed18_other','tcat_ed18_other','en-US',
                 '{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb,'tpl_cm2');`,
        false,
      ),
      /document_templates_project_category_fkey/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_templates(id,organization_id,project_id,space_id,name,category,custom_category_id,locale,body,metadata_version)
         VALUES ('tpl_ed18_cat_bad','ed18_org','ed18_proj',NULL,'Invalid Cat','nonexistent_cat',NULL,'en-US',
                 '{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb,'tpl_cm3');`,
        false,
      ),
      /document_templates_category_check/,
    );
    query(
      db,
      `DELETE FROM document_template_categories WHERE id='tcat_ed18_1';`,
    );
    assert.equal(
      query(
        db,
        `SELECT category || '|' || COALESCE(custom_category_id,'NULL') FROM document_templates WHERE id='tpl_ed18_cat';`,
      ),
      "custom|NULL",
    );
    query(db, `DELETE FROM document_templates WHERE id='tpl_ed18_cat';`);
    query(
      db,
      `DELETE FROM document_template_categories WHERE id='tcat_ed18_other';`,
    );
    query(db, `DELETE FROM projects WHERE id='ed18_proj2';`);
    // project_editorial_settings: zero-backfill defaults, policy enum and <=20.
    query(
      db,
      `INSERT INTO project_editorial_settings(project_id,metadata_version) VALUES ('ed18_proj','pes_1');`,
    );
    assert.equal(
      query(
        db,
        `SELECT (unresolved_annotation_policy='warn') AND (rejection_templates='[]'::jsonb) FROM project_editorial_settings WHERE project_id='ed18_proj';`,
      ),
      "t",
    );
    assert.match(
      query(
        db,
        `UPDATE project_editorial_settings SET unresolved_annotation_policy='invalid' WHERE project_id='ed18_proj';`,
        false,
      ),
      /project_editorial_settings_unresolved_annotation_policy_check/,
    );
    assert.match(
      query(
        db,
        `UPDATE project_editorial_settings SET rejection_templates=(SELECT jsonb_agg(jsonb_build_object('id','r'||n,'title','t','body','b')) FROM generate_series(1,21) n) WHERE project_id='ed18_proj';`,
        false,
      ),
      /project_editorial_settings_rejection_templates_check/,
    );
    query(
      db,
      `UPDATE project_editorial_settings SET unresolved_annotation_policy='block', rejection_templates=(SELECT jsonb_agg(jsonb_build_object('id','r'||n,'title','t','body','b')) FROM generate_series(1,20) n) WHERE project_id='ed18_proj';`,
    );
    // document_variants: assigned pointer pairing/state, DELETE SET NULL trigger
    // clearing assigned_at, rotation of editorial_version/meta version.
    const ed18Before = query(
      db,
      `SELECT editorial_version || '|' || (SELECT metadata_version FROM documents WHERE id='ed18_doc') FROM document_variants WHERE document_id='ed18_doc' AND locale='en-US';`,
    );
    query(
      db,
      `UPDATE document_variants SET assigned_reviewer_user_id='ed18_assignee', assigned_at=clock_timestamp()
       WHERE document_id='ed18_doc' AND locale='en-US';`,
    );
    assert.notEqual(
      query(
        db,
        `SELECT editorial_version || '|' || (SELECT metadata_version FROM documents WHERE id='ed18_doc') FROM document_variants WHERE document_id='ed18_doc' AND locale='en-US';`,
      ),
      ed18Before,
    );
    const ed18Assigned = query(
      db,
      `SELECT editorial_version || '|' || (SELECT metadata_version FROM documents WHERE id='ed18_doc') FROM document_variants WHERE document_id='ed18_doc' AND locale='en-US';`,
    );
    query(
      db,
      `UPDATE document_variants SET assigned_reviewer_user_id='ed18_rev', assigned_at=clock_timestamp()
       WHERE document_id='ed18_doc' AND locale='en-US';`,
    );
    assert.notEqual(
      query(
        db,
        `SELECT editorial_version || '|' || (SELECT metadata_version FROM documents WHERE id='ed18_doc') FROM document_variants WHERE document_id='ed18_doc' AND locale='en-US';`,
      ),
      ed18Assigned,
    );
    assert.match(
      query(
        db,
        `UPDATE document_variants SET assigned_at=NULL WHERE document_id='ed18_doc' AND locale='en-US';`,
        false,
      ),
      /document_variants_assigned_pair_check/,
    );
    assert.match(
      query(
        db,
        `UPDATE document_variants SET assigned_reviewer_user_id='ed18_assignee', assigned_at=clock_timestamp()
         WHERE document_id='ed18_draft_doc' AND locale='en-US';`,
        false,
      ),
      /document_variants_assigned_reviewer_state_check/,
    );
    assert.match(
      query(
        db,
        `UPDATE document_variants SET assigned_reviewer_user_id='ed18_assignee', assigned_at=clock_timestamp()
         WHERE document_id='ed18_del_doc' AND locale='en-US';`,
        false,
      ),
      /document_variants_assigned_reviewer_state_check/,
    );
    query(
      db,
      `UPDATE document_variants SET assigned_reviewer_user_id='ed18_assignee', assigned_at=clock_timestamp()
       WHERE document_id='ed18_doc' AND locale='en-US';`,
    );
    query(db, `DELETE FROM users WHERE id='ed18_assignee';`);
    assert.equal(
      query(
        db,
        `SELECT (assigned_reviewer_user_id IS NULL) AND (assigned_at IS NULL)
         FROM document_variants WHERE document_id='ed18_doc' AND locale='en-US';`,
      ),
      "t",
    );
    assert.equal(
      query(
        db,
        `SELECT confdeltype FROM pg_constraint WHERE conname='document_variants_assigned_reviewer_user_id_fkey';`,
      ),
      "n",
    );
    // document_editorial_decisions: assign_reviewer allowed, reviewer_user_id
    // FK is NO ACTION (not SET NULL) so immutable rows are never updated.
    query(
      db,
      `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reviewer_user_id)
       VALUES ('ed18_dec_assign','ed18_doc','en-US',1,'assign_reviewer',1,'user','ed18_rev');`,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id)
         VALUES ('ed18_dec_bad','ed18_doc','en-US',2,'bogus',1,'user');`,
        false,
      ),
      /document_editorial_decisions_action_check/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id)
         VALUES ('ed18_dec_null','ed18_doc','en-US',2,'assign_reviewer',NULL,'user');`,
        false,
      ),
      /document_editorial_decisions_check/,
    );
    assert.equal(
      query(
        db,
        `SELECT confdeltype FROM pg_constraint WHERE conname='document_editorial_decisions_reviewer_user_id_fkey';`,
      ),
      "a",
    );
    assert.match(
      query(db, `DELETE FROM users WHERE id='ed18_rev';`, false),
      /document_editorial_decisions_reviewer_user_id_fkey/,
    );
    // revision_action_requests operation vocabulary.
    query(
      db,
      `INSERT INTO revision_action_requests(principal_id,document_id,locale,operation,request_key,fingerprint,response_body,response_etag)
       VALUES ('user','ed18_doc','en-US','assign-reviewer','ed18_k1','fp1','{}'::jsonb,'"e1"'),
              ('user','ed18_doc','en-US','bulk-submit-review','ed18_k2','fp2','{}'::jsonb,'"e2"');`,
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM revision_action_requests WHERE document_id='ed18_doc' AND operation IN ('assign-reviewer','bulk-submit-review');`,
      ),
      "2",
    );
    assert.match(
      query(
        db,
        `INSERT INTO revision_action_requests(principal_id,document_id,locale,operation,request_key,fingerprint,response_body,response_etag)
         VALUES ('user','ed18_doc','en-US','approve','ed18_k3','fp3','{}'::jsonb,'"e3"');`,
        false,
      ),
      /revision_action_requests_operation_check/,
    );
    console.log(
      "PASS: 0018_editorial_productivity enforces template composite FKs/immutable identity/case-insensitive scope names/asset+drawing reference tracking, editorial settings defaults+policy+templates<=20, assigned reviewer pairing/state+DELETE SET NULL assigned_at clearing+editorial context rotation, immutable decision reviewer_user_id FK without SET NULL, and revision_action_requests operation vocabulary.",
    );

    // P8-T035 / 0019_observability_audit_dlq: outbox DLQ replay/discard columns,
    // webhook delivery replay counters, audit indexes, 14-op audit whitelist,
    // ops_replay_requests idempotency table and SET NULL actor discipline.
    query(
      db,
      `INSERT INTO organizations(id,name) VALUES ('p8t035_org','P8T035 Org');
       INSERT INTO users(id,display_name) VALUES
         ('p8t035_user','P8T035 User'),('p8t035_actor','P8T035 Actor');
       INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
         VALUES ('p8t035_proj','p8t035_org','P8T035 Project','en-US','p8t035_pm');
       INSERT INTO webhook_subscriptions(id,organization_id,project_id,name,channel,target_url,event_filters,created_by_user_id,metadata_version)
         VALUES ('p8t035_sub','p8t035_org','p8t035_proj','P8T035 Hook','webhook','https://example.test/hook','{"business":[],"raw":true}'::jsonb,'p8t035_user','p8t035_sm');
       INSERT INTO webhook_deliveries(id,subscription_id,organization_id,project_id,event_type,payload,state,attempts,max_attempts,is_test)
         VALUES ('p8t035_del','p8t035_sub','p8t035_org','p8t035_proj','core.change.v1','{}'::jsonb,'dead',8,8,false);
       INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,attempts,last_error)
         VALUES ('p8t035_ev','p8t035_proj','core.change.v1','p8t035_agg',
                 '{"id":"p8t035_ev","eventType":"core.change.v1","target":{"kind":"document","id":"p8t035_doc"},"operation":"draft-save","change":"updated","versions":{"metadataVersion":"m1"}}'::jsonb,
                 5,'redacted failure summary');
       INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,processed_at)
         VALUES ('p8t035_ev_proc','p8t035_proj','outbox.probe','p8t035_agg2','{}'::jsonb,clock_timestamp());`,
    );
    assert.equal(
      query(
        db,
        `SELECT to_regclass('public.outbox_events_dlq_idx') IS NOT NULL
            AND to_regclass('public.outbox_events_core_audit_target_idx') IS NOT NULL
            AND to_regclass('public.webhook_deliveries_org_state_created_idx') IS NOT NULL
            AND to_regclass('public.webhook_deliveries_project_state_created_idx') IS NOT NULL
            AND to_regclass('public.core_change_audit_project_time_desc_idx') IS NOT NULL
            AND to_regclass('public.core_change_audit_project_actor_time_idx') IS NOT NULL
            AND to_regclass('public.core_change_audit_project_op_time_idx') IS NOT NULL
            AND to_regclass('public.core_change_audit_project_mutation_idx') IS NOT NULL
            AND to_regclass('public.organization_change_audit_org_time_desc_idx') IS NOT NULL
            AND to_regclass('public.organization_change_audit_org_actor_time_idx') IS NOT NULL
            AND to_regclass('public.organization_change_audit_org_op_time_idx') IS NOT NULL
            AND to_regclass('public.ops_replay_requests_completed_idx') IS NOT NULL;`,
      ),
      "t",
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_constraint
          WHERE conname IN ('outbox_events_last_replayed_by_user_id_fkey','outbox_events_discarded_by_user_id_fkey','webhook_deliveries_last_replayed_by_user_id_fkey')
            AND confdeltype='n';`,
      ),
      "3",
    );
    // Replay/discard state CHECKs on outbox_events.
    query(
      db,
      `UPDATE outbox_events
          SET replay_count=1,last_replayed_at=clock_timestamp(),last_replayed_by_user_id='p8t035_actor'
        WHERE id='p8t035_ev';`,
    );
    query(
      db,
      `UPDATE outbox_events
          SET discarded_at=clock_timestamp(),discarded_by_user_id='p8t035_actor',discard_reason='obsolete'
        WHERE id='p8t035_ev';`,
    );
    assert.equal(
      query(
        db,
        "SELECT replay_count || '|' || (last_replayed_at IS NOT NULL) || '|' || (discarded_at IS NOT NULL) || '|' || (discard_reason='obsolete') FROM outbox_events WHERE id='p8t035_ev';",
      ),
      "1|true|true|true",
    );
    for (const [sql, pattern] of [
      [
        "UPDATE outbox_events SET replay_count=-1 WHERE id='p8t035_ev'",
        /outbox_events_replay_count_check/,
      ],
      [
        "UPDATE outbox_events SET replay_count=0 WHERE id='p8t035_ev'",
        /outbox_events_replay_state_check/,
      ],
      [
        "UPDATE outbox_events SET last_replayed_at=NULL WHERE id='p8t035_ev'",
        /outbox_events_replay_state_check/,
      ],
      [
        "UPDATE outbox_events SET discard_reason='   ' WHERE id='p8t035_ev'",
        /outbox_events_discard_reason_check/,
      ],
      [
        `UPDATE outbox_events SET discard_reason=repeat('x',501) WHERE id='p8t035_ev'`,
        /outbox_events_discard_reason_check/,
      ],
      [
        "UPDATE outbox_events SET discarded_at=NULL WHERE id='p8t035_ev'",
        /outbox_events_discard_state_check/,
      ],
      [
        "UPDATE outbox_events SET discard_reason=NULL WHERE id='p8t035_ev'",
        /outbox_events_discard_state_check/,
      ],
      [
        "UPDATE outbox_events SET discarded_at=clock_timestamp(),discard_reason='x' WHERE id='p8t035_ev_proc'",
        /outbox_events_discard_unprocessed_check/,
      ],
      [
        `UPDATE outbox_events SET payload='{"tampered":true}'::jsonb WHERE id='p8t035_ev'`,
        /core change envelope is immutable/,
      ],
      [
        `UPDATE outbox_events SET event_type='outbox.probe' WHERE id='p8t035_ev'`,
        /core change envelope is immutable/,
      ],
    ]) {
      assert.match(
        query(db, String(sql), false),
        /** @type {RegExp} */ (pattern),
      );
    }
    // Replay state CHECKs on webhook_deliveries.
    query(
      db,
      `UPDATE webhook_deliveries
          SET replay_count=1,last_replayed_at=clock_timestamp(),last_replayed_by_user_id='p8t035_actor'
        WHERE id='p8t035_del';`,
    );
    for (const [sql, pattern] of [
      [
        "UPDATE webhook_deliveries SET replay_count=-1 WHERE id='p8t035_del'",
        /webhook_deliveries_replay_count_check/,
      ],
      [
        "UPDATE webhook_deliveries SET replay_count=0 WHERE id='p8t035_del'",
        /webhook_deliveries_replay_state_check/,
      ],
      [
        "UPDATE webhook_deliveries SET last_replayed_at=NULL WHERE id='p8t035_del'",
        /webhook_deliveries_replay_state_check/,
      ],
    ]) {
      assert.match(
        query(db, String(sql), false),
        /** @type {RegExp} */ (pattern),
      );
    }
    // Deleting the actor triggers ON DELETE SET NULL without violating any CHECK.
    query(db, "DELETE FROM users WHERE id='p8t035_actor';");
    assert.equal(
      query(
        db,
        `SELECT (SELECT last_replayed_by_user_id IS NULL AND discarded_by_user_id IS NULL AND replay_count=1 AND last_replayed_at IS NOT NULL AND discarded_at IS NOT NULL FROM outbox_events WHERE id='p8t035_ev')
            AND (SELECT last_replayed_by_user_id IS NULL AND replay_count=1 AND last_replayed_at IS NOT NULL FROM webhook_deliveries WHERE id='p8t035_del');`,
      ),
      "t",
    );
    // ops_replay_requests PK, operation/status/body checks and principal cascade.
    query(
      db,
      `INSERT INTO ops_replay_requests(principal_id,scope_key,operation,request_key,fingerprint,response_status,response_body)
       VALUES ('p8t035_user','organization:p8t035_org','outbox-dlq-replay','p8t035_req','fp','200','{}'::jsonb);`,
    );
    assert.equal(
      query(
        db,
        "SELECT count(*) FROM ops_replay_requests WHERE request_key='p8t035_req' AND completed_at IS NOT NULL;",
      ),
      "1",
    );
    for (const [sql, pattern] of [
      [
        `INSERT INTO ops_replay_requests(principal_id,scope_key,operation,request_key,fingerprint,response_status,response_body)
         VALUES ('p8t035_user','organization:p8t035_org','outbox-dlq-replay','p8t035_req','fp','200','{}'::jsonb);`,
        /ops_replay_requests_pkey/,
      ],
      [
        `INSERT INTO ops_replay_requests(principal_id,scope_key,operation,request_key,fingerprint,response_status,response_body)
         VALUES ('p8t035_user','organization:p8t035_org','replay-bogus','p8t035_req2','fp','200','{}'::jsonb);`,
        /ops_replay_requests_operation_check/,
      ],
      [
        `INSERT INTO ops_replay_requests(principal_id,scope_key,operation,request_key,fingerprint,response_status,response_body)
         VALUES ('p8t035_user','organization:p8t035_org','outbox-dlq-discard','p8t035_req3','fp','199','{}'::jsonb);`,
        /ops_replay_requests_status_check/,
      ],
      [
        `INSERT INTO ops_replay_requests(principal_id,scope_key,operation,request_key,fingerprint,response_status,response_body)
         VALUES ('p8t035_user','organization:p8t035_org','outbox-dlq-discard','p8t035_req4','fp','300','{}'::jsonb);`,
        /ops_replay_requests_status_check/,
      ],
      [
        `INSERT INTO ops_replay_requests(principal_id,scope_key,operation,request_key,fingerprint,response_status,response_body)
         VALUES ('p8t035_user','organization:p8t035_org','outbox-dlq-discard','p8t035_req5','fp','204','[]'::jsonb);`,
        /ops_replay_requests_body_check/,
      ],
    ]) {
      assert.match(
        query(db, String(sql), false),
        /** @type {RegExp} */ (pattern),
      );
    }
    assert.equal(
      query(
        db,
        "SELECT confdeltype FROM pg_constraint WHERE conname='ops_replay_requests_principal_id_fkey';",
      ),
      "c",
    );
    // organization_change_audit accepts all 14 operations (9 existing + 5 new).
    const orgAuditOps = [
      "organization-profile-update",
      "site-runtime-create",
      "site-runtime-update",
      "notification-subscription-create",
      "notification-subscription-update",
      "notification-subscription-delete",
      "notification-subscription-rotate",
      "notification-subscription-test",
      "notification-smtp-settings-update",
      "audit-log-export",
      "outbox-dlq-replay",
      "outbox-dlq-discard",
      "webhook-delivery-replay",
      "webhook-delivery-bulk-replay",
    ];
    query(
      db,
      orgAuditOps
        .map((op, index) => {
          const eventId = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
          return `INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
                    VALUES ('${eventId}','p8t035_org','{}'::jsonb,clock_timestamp());
                  INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
                    VALUES ('${eventId}','p8t035_org','p8t035_user','${op}','abcdefghijklmnopqrstuvwxyz0123456789_ABCDEF',clock_timestamp());`;
        })
        .join("\n"),
    );
    assert.equal(
      query(
        db,
        "SELECT count(*) || '|' || count(DISTINCT operation) FROM organization_change_audit WHERE organization_id='p8t035_org';",
      ),
      "14|14",
    );
    assert.match(
      query(
        db,
        `INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
         VALUES ('00000000-0000-4000-8000-000000000099','p8t035_org','{}'::jsonb,clock_timestamp());
         INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
         VALUES ('00000000-0000-4000-8000-000000000099','p8t035_org','p8t035_user','bogus-operation','abcdefghijklmnopqrstuvwxyz0123456789_ABCDEF',clock_timestamp());`,
        false,
      ),
      /organization_change_audit_operation_check/,
    );
    console.log(
      "PASS: 0019_observability_audit_dlq enforces outbox/webhook replay and discard checks, ON DELETE SET NULL actor clearing without CHECK violations, immutable core change envelope protection, ops_replay_requests PK/operation/status/body constraints and the 14-operation organization audit whitelist.",
    );

    // P2-T170 / 0020_multi_type_documents: document_kind immutability, leaf
    // constraint, KDoc table isolation, file/board version monotonicity,
    // immutability, cascade deletion, drawing reference sync and zero new z_core_change triggers.
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM pg_trigger
          WHERE tgname = 'z_core_change' AND NOT tgisinternal
            AND tgrelid = ANY(ARRAY[
              'document_file_states'::regclass,
              'document_file_versions'::regclass,
              'document_file_editorial_decisions'::regclass,
              'document_board_states'::regclass,
              'document_board_versions'::regclass,
              'document_board_editorial_decisions'::regclass
            ]);`,
      ),
      "0",
    );
    query(
      db,
      `INSERT INTO organizations(id,name) VALUES ('mtype_org','MultiType Org');
       INSERT INTO users(id,display_name) VALUES ('mtype_u','MultiType User');
       INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
         VALUES ('mtype_proj','mtype_org','MultiType Project','en-US','mtype_p1');
       INSERT INTO spaces(id,project_id,name) VALUES ('mtype_sp','mtype_proj','MultiType Space');
       INSERT INTO documents(id,project_id,space_id,metadata_version,document_kind,description)
         VALUES ('mtype_kdoc','mtype_proj','mtype_sp','mtype_d1','kdoc','KDoc desc'),
                ('mtype_file','mtype_proj','mtype_sp','mtype_d2','file','File desc'),
                ('mtype_board','mtype_proj','mtype_sp','mtype_d3','board','Board desc'),
                ('mtype_child','mtype_proj','mtype_sp','mtype_d4','kdoc','');
       INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version)
         VALUES ('mtype_fld','mtype_sp','folder',NULL,1,'Docs','mtype_n0');
       INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
         VALUES ('mtype_kdoc','mtype_sp','document','mtype_fld',1,'mtype_kdoc','mtype_n1'),
                ('mtype_file','mtype_sp','document','mtype_kdoc',1,'mtype_file','mtype_n2'),
                ('mtype_board','mtype_sp','document','mtype_kdoc',2,'mtype_board','mtype_n3'),
                ('mtype_child','mtype_sp','document',NULL,2,'mtype_child','mtype_n4');`,
    );
    assert.match(
      query(
        db,
        `INSERT INTO documents(id,project_id,space_id,metadata_version,document_kind)
           VALUES ('mtype_bad','mtype_proj','mtype_sp','mtype_dx','wiki');`,
        false,
      ),
      /documents_document_kind_check/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO documents(id,project_id,space_id,metadata_version,description)
           VALUES ('mtype_longdesc','mtype_proj','mtype_sp','mtype_dl',repeat('x',2001));`,
        false,
      ),
      /documents_description_check/,
    );
    assert.match(
      query(
        db,
        `UPDATE documents SET document_kind='file' WHERE id='mtype_kdoc';`,
        false,
      ),
      /document_kind is immutable/,
    );
    assert.match(
      query(
        db,
        `UPDATE documents SET document_kind='kdoc' WHERE id='mtype_file';`,
        false,
      ),
      /document_kind is immutable/,
    );
    // Leaf constraint: forbid mounting any child under file/board.
    for (const parent of ["mtype_file", "mtype_board"]) {
      assert.match(
        query(
          db,
          `UPDATE space_nodes SET parent_node_id='${parent}' WHERE id='mtype_child';`,
          false,
        ),
        /File and board documents cannot have child nodes/,
      );
      assert.match(
        query(
          db,
          `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version)
             VALUES ('mtype_subfld_${parent}','mtype_sp','folder','${parent}',1,'Sub','mtype_sf');`,
          false,
        ),
        /File and board documents cannot have child nodes/,
      );
    }
    // KDoc table isolation: file and board cannot enter document_variants / document_working_copies / document_revisions.
    for (const docId of ["mtype_file", "mtype_board"]) {
      assert.match(
        query(
          db,
          `INSERT INTO document_variants(document_id,locale) VALUES ('${docId}','en-US');`,
          false,
        ),
        /Only kdoc documents/,
      );
      assert.match(
        query(
          db,
          `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
             VALUES ('${docId}','en-US','wc1','T','Internal','{"type":"doc","content":[]}'::jsonb);`,
          false,
        ),
        /Only kdoc documents/,
      );
      assert.match(
        query(
          db,
          `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
             VALUES ('${docId}','en-US',1,'wc1','T','Internal','{"type":"doc","content":[]}'::jsonb);`,
          false,
        ),
        /Only kdoc documents/,
      );
    }
    // File domain tables: kind guard, monotonic version, immutability, object_key reuse for restore, editorial decisions, cascade delete.
    assert.match(
      query(
        db,
        `INSERT INTO document_file_states(document_id,project_id,title,current_version)
           VALUES ('mtype_kdoc','mtype_proj','Wrong',1);`,
        false,
      ),
      /Only file documents/,
    );
    query(
      db,
      `INSERT INTO document_file_states(document_id,project_id,title,current_version)
         VALUES ('mtype_file','mtype_proj','Handbook',1);
       INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,created_by_user_id)
         VALUES ('mtype_file',1,'mtype_proj','files/mtype_proj/mtype_file/v1','handbook.pdf','.pdf','application/pdf','application/pdf',1024,repeat('a',64),'Initial','mtype_u');
       INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,restored_from_version,created_by_user_id)
         VALUES ('mtype_file',2,'mtype_proj','files/mtype_proj/mtype_file/v1','handbook.pdf','.pdf','application/pdf','application/pdf',1024,repeat('a',64),'Restored',1,'mtype_u');
       UPDATE document_file_states SET current_version=2,editorial_state='in_review',review_version=2 WHERE document_id='mtype_file';
       INSERT INTO document_file_editorial_decisions(id,document_id,sequence_no,action,version,actor_id)
         VALUES ('mtype_fd1','mtype_file',1,'submit',2,'mtype_u');`,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256)
           VALUES ('mtype_file',4,'mtype_proj','files/mtype_proj/mtype_file/v4','skip.pdf','.pdf','application/pdf','application/pdf',10,repeat('b',64));`,
        false,
      ),
      /must be exactly the current maximum plus one/,
    );
    assert.match(
      query(
        db,
        `UPDATE document_file_versions SET note='tamper' WHERE document_id='mtype_file' AND version=1;`,
        false,
      ),
      /immutable/,
    );
    assert.match(
      query(
        db,
        `DELETE FROM document_file_versions WHERE document_id='mtype_file' AND version=1;`,
        false,
      ),
      /immutable/,
    );
    assert.match(
      query(
        db,
        `UPDATE document_file_editorial_decisions SET reason='x' WHERE id='mtype_fd1';`,
        false,
      ),
      /immutable/,
    );
    assert.match(
      query(
        db,
        `DELETE FROM document_file_editorial_decisions WHERE id='mtype_fd1';`,
        false,
      ),
      /immutable/,
    );
    assert.match(
      query(
        db,
        `INSERT INTO document_file_editorial_decisions(id,document_id,sequence_no,action,version,actor_id,reason)
           VALUES ('mtype_fd2','mtype_file',2,'return',2,'mtype_u','   ');`,
        false,
      ),
      /document_file_editorial_decisions_return_reason_check/,
    );
    // Board domain tables: kind guard, draft fields, milestone drawing reference sync & cascade delete.
    assert.match(
      query(
        db,
        `INSERT INTO document_board_states(document_id,project_id,title,draft_schema_object_key,draft_schema_sha256,draft_schema_byte_size,draft_svg_object_key,draft_svg_sha256,draft_svg_byte_size,draft_width_px,draft_height_px)
           VALUES ('mtype_file','mtype_proj','Wrong','s',repeat('a',64),10,'g',repeat('b',64),10,100,100);`,
        false,
      ),
      /Only board documents/,
    );
    query(
      db,
      `INSERT INTO drawings(id,project_id,title,current_version,created_by_user_id)
         VALUES ('mtype_drw','mtype_proj','Arch',1,'mtype_u');
       INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px,created_by_user_id)
         VALUES ('mtype_drw',1,'mtype_proj','drawings/mtype_proj/mtype_drw/v1.schema.json',repeat('c',64),12,'drawings/mtype_proj/mtype_drw/v1.svg',repeat('d',64),14,320,240,'mtype_u');
       INSERT INTO document_board_states(document_id,project_id,title,draft_schema_object_key,draft_schema_sha256,draft_schema_byte_size,draft_svg_object_key,draft_svg_sha256,draft_svg_byte_size,draft_width_px,draft_height_px)
         VALUES ('mtype_board','mtype_proj','System Map','boards/mtype_proj/mtype_board/draft.schema.json',repeat('c',64),12,'boards/mtype_proj/mtype_board/draft.svg',repeat('d',64),14,320,240);
       INSERT INTO document_board_versions(document_id,version,project_id,drawing_id,drawing_version,note,created_by_user_id)
         VALUES ('mtype_board',1,'mtype_proj','mtype_drw',1,'Milestone 1','mtype_u');
       UPDATE document_board_states SET current_version=1,editorial_state='in_review',review_version=1 WHERE document_id='mtype_board';
       INSERT INTO document_board_editorial_decisions(id,document_id,sequence_no,action,version,actor_id)
         VALUES ('mtype_bd1','mtype_board',1,'submit',1,'mtype_u');`,
    );
    assert.equal(
      query(
        db,
        `SELECT count(*) FROM drawing_content_references
          WHERE project_id='mtype_proj' AND drawing_id='mtype_drw' AND version=1 AND source_kind='document_board_versions';`,
      ),
      "1",
    );
    assert.match(
      query(
        db,
        `UPDATE document_board_versions SET note='tamper' WHERE document_id='mtype_board' AND version=1;`,
        false,
      ),
      /immutable/,
    );
    assert.match(
      query(
        db,
        `DELETE FROM document_board_versions WHERE document_id='mtype_board' AND version=1;`,
        false,
      ),
      /immutable/,
    );
    // Physical deletion of parent documents must cascade child rows and clean drawing_content_references.
    query(
      db,
      `DELETE FROM space_nodes WHERE id IN ('mtype_file','mtype_board');
       DELETE FROM documents WHERE id IN ('mtype_file','mtype_board');`,
    );
    assert.equal(
      query(
        db,
        `SELECT (SELECT count(*) FROM document_file_states WHERE document_id='mtype_file')
             || '|' || (SELECT count(*) FROM document_file_versions WHERE document_id='mtype_file')
             || '|' || (SELECT count(*) FROM document_file_editorial_decisions WHERE document_id='mtype_file')
             || '|' || (SELECT count(*) FROM document_board_states WHERE document_id='mtype_board')
             || '|' || (SELECT count(*) FROM document_board_versions WHERE document_id='mtype_board')
             || '|' || (SELECT count(*) FROM document_board_editorial_decisions WHERE document_id='mtype_board')
             || '|' || (SELECT count(*) FROM drawing_content_references WHERE project_id='mtype_proj' AND drawing_id='mtype_drw' AND source_kind='document_board_versions');`,
      ),
      "0|0|0|0|0|0|0",
    );
    console.log(
      "PASS: 0020_multi_type_documents enforces immutable document_kind, file/board leaf constraint, KDoc table isolation, monotonic/immutable file & board versions with cascade delete, drawing_content_references sync and zero added z_core_change triggers.",
    );

    console.log(
      `PASS (${db}): ownership/membership/primary, variant uniqueness, monotonic revision/asset-version allocation, immutable document/asset/snippet history, asset basis rotation and Project immutability, one-way snippet approval, exact state targets, working-copy optimistic concurrency, search metric surface isolation and generated zero-result, FAQ identity/exact-revision/append-only-decision/archive freezes, FAQ category name/identity/archive and same-Project membership guards, API definition slug/identity/archive/Project freezes and monotonic immutable definition revisions, tenant-only SiteEntrypoint restore with forced re-verification, terminal released state with a partial unreleased uniqueness index and reachable released addresses, and the 0055 managed_default one-per-Site/always-active-verified/in-place-address rules.`,
    );
  }
  console.log(
    "LIMIT: effective ACL/inheritance, archive write rejection, runtime transaction concurrency, durable idempotency and publication atomicity remain service/Phase 1+ obligations.",
  );
} finally {
  if (ownsContainer) {
    docker(["rm", "--force", "--volumes", container]);
    console.log("Disposable PostgreSQL container/anonymous volume removed.");
  } else {
    for (const db of [FRESH, UPGRADE]) {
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
      `Isolated databases (${FRESH}, ${UPGRADE}) removed from shared container ${container}.`,
    );
  }
}
