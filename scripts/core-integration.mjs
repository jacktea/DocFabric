// P1-T001 real PostgreSQL + real HTTP integration, isolated from application data.
// P1-T007 adds a disposable RustFS container so Asset bytes hit a real
// S3-compatible store under an isolated bucket/prefix.
// P4-T008 adds the compose-pinned Meilisearch so the first-document closed
// loop can prove both query surfaces against the real engine.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  loadMigrations,
  migrationSQL,
  migrationDirectory,
} from "./db-migrate.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { compileCoreEvents } from "./core-events-contract.mjs";
const manifest = JSON.parse(
  readFileSync(`${migrationDirectory}/manifest.json`, "utf8"),
);
const meiliImage = (() => {
  const compose = readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const container = `docfabric-p1-t001-${process.pid}`;
const objectContainer = `docfabric-p1-t007-${process.pid}`;
const meiliContainer = `docfabric-p4-t008-${process.pid}`;
const meiliKey = "core-integration-" + crypto.randomBytes(12).toString("hex");
/** @param {string[]} args @param {import("node:child_process").SpawnSyncOptionsWithStringEncoding} [options] */
function docker(args, options = { encoding: "utf8" }) {
  const r = spawnSync("docker", args, options);
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
/** @param {string} sql */
function query(sql, database = "docfabric_core_integration") {
  return docker(
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { encoding: "utf8", input: sql },
  );
}
try {
  docker([
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=docfabric_core_integration",
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  ]);
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (
      spawnSync(
        "docker",
        [
          "exec",
          container,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          "docfabric_core_integration",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(ready, "PostgreSQL did not become ready");
  const migrations = loadMigrations();
  query(migrationSQL(migrations.slice(0, 4)));
  query(
    "INSERT INTO organizations(id,name) VALUES ('historical','Historical'); INSERT INTO users(id,display_name) VALUES ('historical','Historical');",
  );
  query(migrationSQL(migrations.slice(0, 5)));
  query(`INSERT INTO organization_memberships VALUES('historical','historical','viewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('legacy-permission-project','historical','Legacy','en','legacy1');
    INSERT INTO project_memberships VALUES('legacy-permission-project','historical','administrator');
    INSERT INTO spaces(id,project_id,name) VALUES('legacy-permission-space','legacy-permission-project','Legacy');
    INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('legacy-permission-document','legacy-permission-project','legacy-permission-space','legacyd1');
    INSERT INTO space_role_grants VALUES('legacy-permission-space','historical','reviewer');
    INSERT INTO document_role_grants VALUES('legacy-permission-document','historical','editor');`);
  query(
    migrationSQL(migrations.filter((migration) => migration.version <= 46)),
  );
  const legacySpaceFingerprint = crypto
    .createHash("sha256")
    .update(JSON.stringify({ name: "Legacy before rename" }))
    .digest("hex");
  const legacySpaceCredential = crypto
    .createHash("sha256")
    .update("legacy-space-upgrade-" + "h".repeat(30))
    .digest("hex");
  query(`INSERT INTO spaces(id,project_id,name,lifecycle) VALUES
      ('legacy-settings-space','legacy-permission-project','Historical archived','archived');
    INSERT INTO identity_credentials(token_hash,user_id,expires_at)
      VALUES('${legacySpaceCredential}','historical',clock_timestamp()+interval '1 day');
    INSERT INTO space_create_requests(principal_id,project_id,request_key,fingerprint,space_id,response_body,response_etag)
      VALUES('historical','legacy-permission-project','legacy-space-replay-key','${legacySpaceFingerprint}',
      'legacy-permission-space',
      '{"spaceId":"legacy-permission-space","projectId":"legacy-permission-project","name":"Legacy before rename","lifecycle":"active","authorization":{"principalId":"historical","organizationId":"historical","projectId":"legacy-permission-project","spaceId":"legacy-permission-space","role":"administrator"}}',
      '"legacy-space-etag"');
    INSERT INTO space_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at)
      SELECT 'legacy-space-cursor','historical','legacy-permission-project',1,permission_generation,
      '[{"spaceId":"legacy-permission-space","projectId":"legacy-permission-project","name":"Legacy snapshot","lifecycle":"active","authorization":{"principalId":"historical","organizationId":"historical","projectId":"legacy-permission-project","spaceId":"legacy-permission-space","role":"administrator"}},
        {"spaceId":"legacy-settings-space","projectId":"legacy-permission-project","name":"Old list title","lifecycle":"active","authorization":{"principalId":"historical","organizationId":"historical","projectId":"legacy-permission-project","spaceId":"legacy-settings-space","role":"administrator"}}]',
      1,clock_timestamp()+interval '15 minutes' FROM organizations WHERE id='historical';`);
  query(
    migrationSQL(migrations.filter((migration) => migration.version <= 47)),
  );
  const legacySessionHash = crypto
    .createHash("sha256")
    .update("legacy-organization-session-" + "s".repeat(30))
    .digest("hex");
  query(`INSERT INTO auth_sessions(id,organization_id,user_id,auth_method,token_hash,expires_at)
    VALUES('legacy-organization-session','historical','historical','password','${legacySessionHash}',clock_timestamp()+interval '1 day');`);
  const legacyOrganizationState = () =>
    query(`SELECT jsonb_build_object(
      'organization',(SELECT to_jsonb(o)-'description'-'metadata_version' FROM organizations o WHERE id='historical'),
      'session',(SELECT to_jsonb(s) FROM auth_sessions s WHERE id='legacy-organization-session'),
      'project',(SELECT to_jsonb(p)-'default_product_version_id' FROM projects p WHERE id='legacy-permission-project'),
      'space',(SELECT to_jsonb(s) FROM spaces s WHERE id='legacy-permission-space'),
      'document',(SELECT to_jsonb(d)-'slug'-'deleted_at'-'deleted_by'-'deleted_from_parent_node_id' FROM documents d WHERE id='legacy-permission-document')
    );`);
  const historicalOrganization = legacyOrganizationState();
  query(migrationSQL(migrations));
  assert.equal(
    query(
      "SELECT s.permission_mode||'|'||d.permission_mode||'|'||sg.role::text||'|'||dg.role::text FROM spaces s JOIN documents d ON d.space_id=s.id JOIN space_role_grants sg ON sg.space_id=s.id JOIN document_role_grants dg ON dg.document_id=d.id WHERE d.id='legacy-permission-document'",
    ),
    "inherit|inherit|reviewer|editor",
  );
  assert.equal(
    query("SELECT count(*) FROM organizations WHERE id='historical';"),
    "1",
  );
  query(migrationSQL(migrations));
  console.log(
    `PASS: P0 prefix 1..4 → all ${migrations.length} delivered versions upgrade preserves pre-existing identities, explicit grants and default inheritance; migration replay passes.`,
  );
  assert.equal(legacyOrganizationState(), historicalOrganization);
  assert.equal(
    query(
      `SELECT jsonb_build_array(description,metadata_version) FROM organizations WHERE id='historical';`,
    ),
    '["", "initial"]',
  );
  assert.equal(query("SELECT count(*) FROM organization_change_outbox"), "0");
  assert.equal(query("SELECT count(*) FROM organization_change_audit"), "0");
  console.log(
    "PASS: 0047 → 0048 preserves Organization identity, name, ACL generation, session, Project, Space and Document rows; default description/version and zero historical change events.",
  );
  const mapping = docker(["port", container, "5432/tcp"]);
  const port = mapping.split(":").at(-1);
  const objectStorage = await startObjectStorage(objectContainer);
  console.log(
    `PASS: disposable RustFS (pinned digest) healthy at ${objectStorage.endpoint}; isolated bucket docfabric-core-integration, prefix core-integration/.`,
  );
  // P4-T008: a disposable Meilisearch with the compose-pinned digest. The API
  // key is a server-only credential and never enters a browser or a log line.
  docker([
    "run",
    "-d",
    "--name",
    meiliContainer,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  ]);
  const meiliPort = docker(["port", meiliContainer, "7700/tcp"])
    .split(":")
    .at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  let meiliReady = false;
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${meiliBase}/health`)).ok) {
        meiliReady = true;
        break;
      }
    } catch {
      // not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(meiliReady, "Meilisearch did not become ready");
  console.log(
    `PASS: disposable Meilisearch (compose-pinned digest) healthy at ${meiliBase}; admin/reader indexes are created by the real consumers.`,
  );
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: port,
    PGUSER: "postgres",
    PGDATABASE: "docfabric_core_integration",
    PGSSLMODE: "disable",
    DOCFABRIC_CORE_INTEGRATION: "1",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    ...objectStorage.env,
    DOCFABRIC_S3_BUCKET: "docfabric-core-integration",
    DOCFABRIC_S3_PREFIX: "core-integration/",
  };
  // Exercise the actual trusted operator CLI, without printing its raw token.
  const bootstrap = spawnSync(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "bootstrap-user",
      "--organization-id",
      "bootstrap-org",
      "--display-name",
      "Operator",
      "--organization-name",
      "Bootstrap",
      "--email",
      "bootstrap@example.test",
      "--username",
      "bootstrap-admin",
      "--password",
      "bootstrap-pass-1",
    ],
    { cwd: new URL("../backend", import.meta.url), env, encoding: "utf8" },
  );
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  const credential = JSON.parse(bootstrap.stdout);
  assert.equal(credential.principalId, "bootstrap-user");
  assert.equal(credential.username, "bootstrap-admin");
  assert.match(credential.bearerToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    query(
      "SELECT count(*) FROM identity_credentials WHERE user_id='bootstrap-user' AND length(token_hash)=64;",
    ),
    "1",
  );
  assert.equal(
    query("SELECT username FROM users WHERE id='bootstrap-user';"),
    "bootstrap-admin",
  );
  console.log(
    "PASS: actual identity-bootstrap CLI commits user, explicit username, organization, explicit membership and hashed random credential; token omitted from logs.",
  );
  const tests = spawnSync(
    "go",
    [
      "test",
      "-count=1",
      "-v",
      "./internal/server",
      "-run",
      "Test(Projects|Permissions|Spaces|SpaceTree|Versions|Documents|DocumentAuthoring|DocumentDeletion|DocumentGovernance|DocumentHealth|ProjectGovernance|AnalyticsEvents|P2T071ReadabilityAndPermissionMask|P3T033DocumentLinksExcerpts|WorkingCopies|Revisions|Assets|AssetAdminMedia|AssetFolders|AssetCleanup|AssetQuery|Snippets|Faq|FaqClassification|FaqDeletion|FaqPublication|ApiPublication|ApiDefinitionImport|ApiDefinition|ApiDefinitionDeletion|Sites|SiteSources|SiteNavigation|SiteTheme|SiteAppearanceAndPublicationV3|SitePublications|PublicationBuilds|SitePreviews|SiteAudienceRisk|SiteRuntimeAndEntrypoints|PublicationActivation|PublicationHistory|PublicationHistoryV3Compat|PublicationDeletion|PublicReader|SiteDeactivation|PublishingJoint|ReaderSearch|SearchMetrics|SearchJoint|Events|KnowledgeCore|Identity|OrganizationMembers|OrganizationProfile|LocalAccounts|AiFoundation|AiAuthoring|AiVariantTranslation|AiRagAndHybridSearch|DocumentExport)Integration",
    ],
    {
      cwd: new URL("../backend", import.meta.url),
      env,
      encoding: "utf8",
      maxBuffer: 64 << 20,
    },
  );
  assert.equal(
    tests.status,
    0,
    tests.stdout
      ?.split("\n")
      .filter((line) => !line.includes("LIVE_CONTRACT "))
      .join("\n") || tests.stderr,
  );
  const previewDatabase = "docfabric_asset_preview_integration";
  query(`CREATE DATABASE ${previewDatabase};`);
  // Seed the legacy library at the pre-preview schema. Cutting by name keeps
  // that boundary fixed while later migrations (0041 Asset folders and
  // successors) replay after the seed without re-running the preview DDL.
  const previewBoundary = migrations.findIndex(
    (migration) => migration.name === "0040_asset_version_previews.sql",
  );
  assert(previewBoundary > 0, "preview migration boundary missing");
  query(migrationSQL(migrations.slice(0, previewBoundary)), previewDatabase);
  const legacyPreviewSource =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4JmYDAAMeATnZpFRVAAAAAElFTkSuQmCC";
  const legacyBytes = Buffer.from(legacyPreviewSource, "base64");
  const legacyDigest = crypto
    .createHash("sha256")
    .update(legacyBytes)
    .digest("hex");
  query(
    `INSERT INTO organizations(id,name) VALUES('pv-org','Preview Organization');
    INSERT INTO users(id,display_name) VALUES ('pv-admin','Admin'),('pv-viewer','Viewer'),('pv-outsider','Outsider');
    INSERT INTO organization_memberships VALUES ('pv-org','pv-admin','administrator'),('pv-org','pv-viewer','viewer'),('pv-org','pv-outsider','viewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('pv-project','pv-org','Preview','en','pv1'),('pv-archive','pv-org','Archive','en','pv1'),
      ('pv-retire','pv-org','Retirement','en','pv1'),('pv-history','pv-org','Legacy','en','pv1');
    INSERT INTO project_memberships VALUES ('pv-project','pv-admin','administrator'),('pv-project','pv-viewer','viewer'),
      ('pv-archive','pv-admin','administrator'),('pv-retire','pv-admin','administrator'),('pv-history','pv-admin','administrator');
    INSERT INTO assets(id,project_id,name)
      SELECT 'pv-legacy-'||lpad(n::text,3,'0'),'pv-history','Historical '||n FROM generate_series(1,102) AS n;
    INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
      SELECT id,1,'core-integration/preview-legacy/'||id,'image/png',${legacyBytes.length},'${legacyDigest}',
             clock_timestamp()-interval '1 day' FROM assets WHERE project_id='pv-history';`,
    previewDatabase,
  );
  query(migrationSQL(migrations), previewDatabase);
  assert.equal(
    query("SELECT count(*) FROM asset_preview_jobs;", previewDatabase),
    "0",
  );
  const previewTests = spawnSync(
    "go",
    [
      "test",
      "-count=1",
      "-v",
      "./internal/server",
      "-run",
      "^TestAssetPreviewIntegration$",
    ],
    {
      cwd: new URL("../backend", import.meta.url),
      env: {
        ...env,
        PGDATABASE: previewDatabase,
        DOCFABRIC_PREVIEW_LEGACY_SOURCE: legacyPreviewSource,
      },
      encoding: "utf8",
      maxBuffer: 16 << 20,
    },
  );
  assert.equal(
    previewTests.status,
    0,
    previewTests.stdout
      ?.split("\n")
      .filter((line) => !line.includes("LIVE_CONTRACT "))
      .join("\n") || previewTests.stderr,
  );
  const seqDatabase = "docfabric_publication_seq_upgrade_integration";
  query(`CREATE DATABASE ${seqDatabase};`);
  const seqBoundary = migrations.findIndex(
    (migration) => migration.name === "0049_publication_sequence_numbers.sql",
  );
  assert(seqBoundary > 0, "0049 publication sequence migration missing");
  query(migrationSQL(migrations.slice(0, seqBoundary)), seqDatabase);
  query(
    `INSERT INTO organizations(id,name) VALUES('legacy-seq-org','Legacy Seq Org');
    INSERT INTO users(id,display_name) VALUES('legacy-seq-user','Legacy Seq User');
    INSERT INTO organization_memberships VALUES('legacy-seq-org','legacy-seq-user','administrator');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('legacy-seq-project','legacy-seq-org','Legacy Seq Project','en','lp0');
    INSERT INTO project_memberships VALUES('legacy-seq-project','legacy-seq-user','administrator');
    INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version)
      VALUES('legacy-seq-site','legacy-seq-project','legacy-seq-user','{"name":"Legacy Seq","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}','ls0');
    INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,created_at,metadata_version) VALUES
      ('legacy-seq-pub-1','legacy-seq-site','legacy-seq-project','{"schema":"publication","version":1,"marker":"one"}'::jsonb,'{"brandPrimary":"#4338CA"}'::jsonb,'{"visible":1}'::jsonb,'legacy-seq-user','2026-11-01T00:00:00Z','lp1'),
      ('legacy-seq-pub-2','legacy-seq-site','legacy-seq-project','{"schema":"publication","version":1,"marker":"two"}'::jsonb,'{"brandPrimary":"#4338CA"}'::jsonb,'{"visible":2}'::jsonb,'legacy-seq-user','2026-11-02T00:00:00Z','lp2');
    INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,created_at,metadata_version) VALUES
      ('legacy-seq-bld-1','legacy-seq-pub-1','legacy-seq-site','legacy-seq-project','legacy-seq-user','2026-11-01T01:00:00Z','lb1'),
      ('legacy-seq-bld-2','legacy-seq-pub-2','legacy-seq-site','legacy-seq-project','legacy-seq-user','2026-11-02T01:00:00Z','lb2');
    INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
      VALUES('legacy-seq-bld-1','legacy-seq/a1',repeat('a',64),128,'application/zip');
    UPDATE publication_builds SET state='resolving' WHERE id='legacy-seq-bld-1';
    UPDATE publication_builds SET state='validating' WHERE id='legacy-seq-bld-1';
    UPDATE publication_builds SET state='building' WHERE id='legacy-seq-bld-1';
    UPDATE publication_builds SET state='succeeded' WHERE id='legacy-seq-bld-1';
    UPDATE sites SET current_publication_id='legacy-seq-pub-1' WHERE id='legacy-seq-site';
    INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES('legacy-seq-site','legacy-seq-bld-1','lh1');`,
    seqDatabase,
  );
  const legacySeqBaseline = query(
    `SELECT string_agg(id||':'||md5(manifest::text||effective_theme::text||summary::text),'|' ORDER BY id)
       || '##' || (SELECT sha256||':'||byte_size FROM publication_build_artifacts WHERE build_id='legacy-seq-bld-1')
       || '##' || (SELECT count(*) FROM outbox_events)
     FROM publications WHERE site_id='legacy-seq-site';`,
    seqDatabase,
  );
  query(migrationSQL(migrations), seqDatabase);
  assert.equal(
    query(
      `SELECT string_agg(id||':'||md5(manifest::text||effective_theme::text||summary::text),'|' ORDER BY id)
         || '##' || (SELECT sha256||':'||byte_size FROM publication_build_artifacts WHERE build_id='legacy-seq-bld-1')
         || '##' || (SELECT count(*) FROM outbox_events)
       FROM publications WHERE site_id='legacy-seq-site';`,
      seqDatabase,
    ),
    legacySeqBaseline,
  );
  assert.equal(
    query(
      `SELECT string_agg(id||':'||snapshot_no,',' ORDER BY snapshot_no) FROM publications WHERE site_id='legacy-seq-site';`,
      seqDatabase,
    ),
    "legacy-seq-pub-1:1,legacy-seq-pub-2:2",
  );
  assert.equal(
    query(
      `SELECT string_agg(id||':'||build_no,',' ORDER BY build_no) FROM publication_builds WHERE site_id='legacy-seq-site';`,
      seqDatabase,
    ),
    "legacy-seq-bld-1:1,legacy-seq-bld-2:2",
  );
  query(migrationSQL(migrations), seqDatabase);
  console.log(
    "PASS: isolated pre-0049 -> 0049 upgrade backfills snapshot_no/build_no 1..N with zero ActivePublication SHA-256 or manifest drift.",
  );
  const validator = compileAPI(await loadOpenAPI());
  // The frozen Publication manifest validator (schema + snapshot-integrity
  // checks incl. embedded KDoc) judges every real generated manifest that the
  // SitePublications suite fetches over live HTTP.
  const { checkResponseSemantics } = await import("./api-protocol.mjs");
  const { createPublicationValidator } =
    await import("./publication-contract.mjs");
  const publication = createPublicationValidator();
  let validatedManifests = 0;
  let captures = 0;
  let jointCaptures = 0;
  let publishingJointCaptures = 0;
  let searchJointCaptures = 0;
  let faqPublicationCaptures = 0;
  const coveredOperations = new Set();
  for (const line of (tests.stdout + previewTests.stdout).split("\n")) {
    const marker = line.indexOf("LIVE_CONTRACT ");
    if (marker < 0) {
      console.log(line);
      continue;
    }
    const capture = JSON.parse(line.slice(marker + "LIVE_CONTRACT ".length));
    let validation;
    try {
      validation = validator.validateOperation(
        capture.operationId,
        "response",
        capture.input,
        capture.status,
      );
    } catch (error) {
      console.error("INVALID LIVE CAPTURE", JSON.stringify(capture));
      throw error;
    }
    assert(
      validation.valid,
      JSON.stringify({ capture, errors: validation.errors }),
    );
    if (
      [
        "getSitePublication",
        "getSitePreview",
        "createSitePreview",
        "getPublicSitePublication",
      ].includes(capture.operationId) &&
      [200, 201].includes(capture.status)
    ) {
      const snapshot = publication.validate(
        capture.input.body.manifest ?? capture.input.body.snapshot.manifest,
      );
      assert(
        snapshot.verdict === "valid",
        JSON.stringify({
          publicationId: capture.input.body.publicationId,
          issues: snapshot.issues,
        }),
      );
      validatedManifests++;
    }
    if (
      capture.operationId === "getSiteRollbackComparison" &&
      capture.status === 200
    ) {
      for (const side of ["current", "target"]) {
        const result = publication.validate(capture.input.body[side].manifest);
        assert.equal(result.verdict, "valid", JSON.stringify(result.issues));
        validatedManifests++;
      }
    }
    if (capture.operationId === "getAssetVersionPreview") {
      assert.deepEqual(
        checkResponseSemantics(
          capture.operationId,
          capture.status,
          capture.input,
        ),
        [],
      );
    }
    captures++;
    if (capture.suite === "knowledge-core") jointCaptures++;
    if (capture.suite === "publishing-joint") publishingJointCaptures++;
    if (capture.suite === "search-joint") searchJointCaptures++;
    if (capture.suite === "faq-publication") faqPublicationCaptures++;
    coveredOperations.add(capture.operationId);
  }
  assert(
    captures - jointCaptures >= 1140,
    "predecessor live response coverage lost",
  );
  assert(jointCaptures > 0, "joint API journey was not executed");
  // P3-T014: the publishing joint-acceptance suite must actually have run;
  // appended strictly after the frozen predecessor assertions above.
  assert(
    publishingJointCaptures > 0,
    "publishing joint acceptance journey was not executed",
  );
  // P4-T008: the first-document closed loop must run against the real engine.
  assert(
    searchJointCaptures > 0,
    "search joint acceptance journey was not executed",
  );
  // P5-T004: the FAQ publication journey must run after all predecessor gates.
  assert(
    faqPublicationCaptures > 0,
    "FAQ publication journey was not executed",
  );
  assert(
    validatedManifests > 0,
    "no real Publication manifest was validated by the frozen schema",
  );
  console.log(
    `PASS: ${validatedManifests} live Publication V1/V2/V3 manifests validate against the frozen Publication schema and snapshot-integrity checks.`,
  );
  const formalOperations = Object.values((await loadOpenAPI()).paths).flatMap(
    (path) =>
      Object.values(path)
        .filter((op) => op && typeof op === "object" && "operationId" in op)
        .map((op) => op.operationId),
  );
  // P2-T109 declares the four stage-2 import operations but their parsers,
  // staging, Asset deduplication and If-Match draft write belong to
  // P2-T110/P2-T111. They have no live 2xx capture yet, and pretending a 501 is
  // a contract pass would be dishonest. The exemption is closed: every listed
  // operation must still be declared by the formal contract, and any other
  // uncovered operation keeps failing this gate.
  const runtimePendingOperations = [
    "previewSpaceImport",
    "commitSpaceImport",
    "previewDocumentImport",
    "applyDocumentImport",
  ];
  for (const operation of runtimePendingOperations)
    assert(
      formalOperations.includes(operation),
      `runtime-pending exemption names an undeclared operation: ${operation}`,
    );
  assert.deepEqual(
    [...coveredOperations].sort(),
    formalOperations
      .filter((op) => !runtimePendingOperations.includes(op))
      .sort(),
    `missing live HTTP operation coverage (missing: ${JSON.stringify(formalOperations.filter((op) => !coveredOperations.has(op) && !runtimePendingOperations.includes(op)))})`,
  );
  console.log(
    `PASS: ${runtimePendingOperations.length} P2-T109 import operations are declared by OpenAPI 0.89.0 and stay runtime-pending (P2-T110/P2-T111); every other operation has a live capture.`,
  );
  console.log(
    `PASS: ${captures} actual HTTP responses (${captures - jointCaptures} predecessor + ${jointCaptures} joint) validated against formal OpenAPI schemas and headers; all ${coveredOperations.size} runtime-implemented operations covered (${formalOperations.length - coveredOperations.size} import operations stay declared-but-runtime-pending); ${publishingJointCaptures} from the P3-T014 publishing joint acceptance suite; ${searchJointCaptures} from the P4-T008 first-document closed-loop search-joint suite.`,
  );
  const events = compileCoreEvents();
  const organizationChanges = query(`SELECT json_build_object(
    'payload',e.payload,'id',e.id,'organizationId',e.organization_id,
    'occurredAt',to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'audit',CASE WHEN a.event_id IS NOT NULL THEN json_build_object(
      'eventId',a.event_id,'organizationId',a.organization_id,'actorId',a.actor_id,
      'operation',a.operation,'mutationId',a.mutation_id,
      'occurredAt',to_char(a.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END)
    FROM organization_change_outbox e LEFT JOIN organization_change_audit a ON a.event_id=e.id
    ORDER BY e.id`)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert(organizationChanges.length > 0);
  for (const {
    payload,
    id,
    organizationId,
    occurredAt,
    audit,
  } of organizationChanges) {
    assert(
      events.organizationProfileEvent?.(payload),
      JSON.stringify(events.organizationProfileEvent?.errors),
    );
    assert(
      events.organizationProfileAudit(audit),
      JSON.stringify(events.organizationProfileAudit.errors),
    );
    assert.equal(payload.id, id);
    assert.equal(payload.organizationId, organizationId);
    assert.equal(payload.occurredAt, occurredAt);
    assert.deepEqual(audit, {
      eventId: id,
      organizationId,
      occurredAt,
      actorId: payload.actorId,
      operation: payload.operation,
      mutationId: payload.mutationId,
    });
  }
  console.log(
    `PASS: ${organizationChanges.length} Organization profile events with immutable paired audit rows satisfy the formal Organization-scoped schemas.`,
  );
  const payloads = query(
    "SELECT payload FROM outbox_events WHERE event_type='core.change.v1' ORDER BY id",
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const audits = query(
    `SELECT json_build_object('eventId',event_id,'projectId',project_id,'actorId',actor_id,'operation',operation,'mutationId',mutation_id,'occurredAt',to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) FROM core_change_audit ORDER BY event_id`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert(payloads.length > 0);
  assert.equal(audits.length, payloads.length);
  const kinds = new Set();
  const operations = new Set();
  for (const [i, payload] of payloads.entries()) {
    assert(
      events.event?.(payload),
      JSON.stringify({ payload, errors: events.event?.errors }),
    );
    assert(events.audit(audits[i]), JSON.stringify(events.audit.errors));
    assert.deepEqual(audits[i], {
      eventId: payload.id,
      projectId: payload.projectId,
      actorId: payload.actorId,
      operation: payload.operation,
      mutationId: payload.mutationId,
      occurredAt: payload.occurredAt,
    });
    kinds.add(payload.target.kind);
    operations.add(payload.operation);
  }
  assert.deepEqual(
    [...kinds].sort(),
    [...events.kinds].sort(),
    "missing source coverage",
  );
  assert.deepEqual(
    [...operations].sort(),
    [...events.operations].sort(),
    "missing mutation coverage",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM outbox_events WHERE event_type='core.change.v1' AND (id<>payload->>'id' OR project_id<>payload->>'projectId' OR event_type<>payload->>'eventType' OR aggregate_id<>payload->'target'->>'id' OR occurred_at<>(payload->>'occurredAt')::timestamptz)`,
    ),
    "0",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM outbox_events e
 LEFT JOIN document_revisions r ON r.document_id=e.aggregate_id AND r.locale=e.payload->'target'->>'locale' AND r.revision_no=(e.payload->'versions'->>'revision')::bigint
 WHERE e.event_type='core.change.v1'
   AND e.payload->'target'->>'kind'='document_revision'
   AND (
     (e.payload->>'change' = 'deleted' AND e.payload->>'operation' NOT IN ('document-purge','document-variant-purge'))
     OR (
       e.payload->>'change' <> 'deleted'
       AND (r.document_id IS NULL OR r.source_working_copy_version<>e.payload->'versions'->>'sourceWorkingCopyVersion')
       AND NOT EXISTS (
         SELECT 1 FROM outbox_events d
         WHERE d.event_type='core.change.v1'
           AND d.project_id=e.project_id
           AND d.aggregate_id=e.aggregate_id
           AND d.payload->'target'->>'kind'='document_revision'
           AND d.payload->>'change'='deleted'
           AND d.payload->'target'->>'locale'=e.payload->'target'->>'locale'
           AND (d.payload->'versions'->>'revision')::bigint=(e.payload->'versions'->>'revision')::bigint
           AND d.payload->>'operation' IN ('document-purge','document-variant-purge')
       )
     )
   )`,
    ),
    "0",
  );
  for (const [kind, table, idColumn, versionColumn, versionField, locale] of [
    [
      "asset_version",
      "asset_versions",
      "asset_id",
      "version",
      "assetVersion",
      false,
    ],
    [
      "snippet_revision",
      "snippet_revisions",
      "snippet_id",
      "revision_no",
      "revision",
      true,
    ],
    [
      "api_definition_revision",
      "api_definition_revisions",
      "api_definition_id",
      "revision_no",
      "revision",
      false,
    ],
  ]) {
    const extraGuard =
      kind === "asset_version"
        ? "AND NOT EXISTS (SELECT 1 FROM asset_cleanup_objects o JOIN asset_cleanup_jobs j ON j.id=o.job_id WHERE j.project_id=e.project_id AND o.asset_id=e.aggregate_id AND o.version=(e.payload->'versions'->>'assetVersion')::bigint)"
        : kind === "api_definition_revision"
          ? `AND NOT (e.payload->>'change'='deleted' AND e.payload->>'operation'='api-definition-purge') AND NOT EXISTS (SELECT 1 FROM outbox_events d WHERE d.event_type='core.change.v1' AND d.project_id=e.project_id AND d.aggregate_id=e.aggregate_id AND d.payload->'target'->>'kind'='api_definition_revision' AND d.payload->>'change'='deleted' AND d.payload->>'operation'='api-definition-purge' AND (d.payload->'versions'->>'revision')::bigint=(e.payload->'versions'->>'revision')::bigint)`
          : "";
    assert.equal(
      query(
        `SELECT count(*) FROM outbox_events e LEFT JOIN ${table} r ON r.${idColumn}=e.aggregate_id AND r.${versionColumn}=(e.payload->'versions'->>'${versionField}')::bigint ${locale ? "AND r.locale=e.payload->'target'->>'locale'" : ""} WHERE e.event_type='core.change.v1' AND e.payload->'target'->>'kind'='${kind}' AND r.${idColumn} IS NULL ${extraGuard}`,
      ),
      "0",
    );
  }
  console.log(
    `PASS: ${payloads.length} live Core events and paired audits validate against formal V1 schemas; all ${kinds.size} source kinds and ${operations.size} mutation operations covered; envelope columns and exact immutable Revision/Asset/Snippet sources match.`,
  );
} finally {
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", objectContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
}
