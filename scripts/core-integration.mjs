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
const externalContainer = process.env.DOCFABRIC_PG_CONTAINER?.trim() || "";
const ownsContainer = !externalContainer;
const container = externalContainer || `docfabric-p1-t001-${process.pid}`;
const database =
  process.env.DOCFABRIC_PG_DATABASE?.trim() || "docfabric_core_integration";
const previewDatabase = ownsContainer
  ? "docfabric_asset_preview_integration"
  : `${database}_preview`;
const templateDatabase = ownsContainer
  ? "docfabric_core_template"
  : `${database}_template`;
const objectContainer = `docfabric-p1-t007-${process.pid}`;
const meiliContainer = `docfabric-p4-t008-${process.pid}`;
const meiliKey = "core-integration-" + crypto.randomBytes(12).toString("hex");
/** @param {string[]} args @param {import("node:child_process").SpawnSyncOptionsWithStringEncoding} [options] */
function docker(args, options = { encoding: "utf8" }) {
  // The whole-table event queries below outgrew Node's 1 MiB default buffer
  // as the suites grew; the go test runner already uses the same bound.
  const r = spawnSync("docker", args, { maxBuffer: 64 << 20, ...options });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
/** @param {string} sql @param {string} [db] */
function query(sql, db = database) {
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
      db,
    ],
    { encoding: "utf8", input: sql },
  );
}
try {
  if (ownsContainer) {
    docker([
      "run",
      "-d",
      "--name",
      container,
      "-e",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      "-e",
      `POSTGRES_DB=${database}`,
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
            database,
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
  } else {
    query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE);`, "postgres");
    query(
      `DROP DATABASE IF EXISTS "${previewDatabase}" WITH (FORCE);`,
      "postgres",
    );
    query(
      `DROP DATABASE IF EXISTS "${templateDatabase}" WITH (FORCE);`,
      "postgres",
    );
    query(`CREATE DATABASE "${database}";`, "postgres");
  }
  const migrations = loadMigrations();
  query(migrationSQL(migrations));
  query(migrationSQL(migrations));
  query(`CREATE DATABASE "${templateDatabase}";`, "postgres");
  query(migrationSQL(migrations), templateDatabase);
  const legacySpaceFingerprint = crypto
    .createHash("sha256")
    .update(JSON.stringify({ name: "Legacy before rename" }))
    .digest("hex");
  const legacySpaceCredential = crypto
    .createHash("sha256")
    .update("legacy-space-upgrade-" + "h".repeat(30))
    .digest("hex");
  const legacySessionHash = crypto
    .createHash("sha256")
    .update("legacy-organization-session-" + "s".repeat(30))
    .digest("hex");
  query(`INSERT INTO organizations(id,name,description,metadata_version) VALUES ('historical','Historical','','initial');
    INSERT INTO users(id,display_name) VALUES ('historical','Historical');
    INSERT INTO organization_memberships VALUES('historical','historical','viewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('legacy-permission-project','historical','Legacy','en','legacy1');
    INSERT INTO project_memberships VALUES('legacy-permission-project','historical','administrator');
    INSERT INTO spaces(id,project_id,name,lifecycle) VALUES
      ('legacy-permission-space','legacy-permission-project','Legacy','active'),
      ('legacy-settings-space','legacy-permission-project','Historical archived','archived');
    INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('legacy-permission-document','legacy-permission-project','legacy-permission-space','legacyd1');
    INSERT INTO space_role_grants VALUES('legacy-permission-space','historical','reviewer');
    INSERT INTO document_role_grants VALUES('legacy-permission-document','historical','editor');
    INSERT INTO identity_credentials(token_hash,user_id,expires_at)
      VALUES('${legacySpaceCredential}','historical',clock_timestamp()+interval '1 day');
    INSERT INTO space_create_requests(principal_id,project_id,request_key,fingerprint,space_id,response_body,response_etag,response_metadata_version)
      VALUES('historical','legacy-permission-project','legacy-space-replay-key','${legacySpaceFingerprint}',
      'legacy-permission-space',
      '{"spaceId":"legacy-permission-space","projectId":"legacy-permission-project","name":"Legacy before rename","lifecycle":"active","authorization":{"principalId":"historical","organizationId":"historical","projectId":"legacy-permission-project","spaceId":"legacy-permission-space","role":"administrator"}}',
      '"legacy-space-etag"',
      NULL);
    INSERT INTO space_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at)
      SELECT 'legacy-space-cursor','historical','legacy-permission-project',1,o.permission_generation,
      jsonb_build_array(
        jsonb_build_object(
          'spaceId','legacy-permission-space','projectId','legacy-permission-project','name','Legacy snapshot','lifecycle','active',
          'slug',s1.slug,'description','','defaultAudience','Customer','defaultLocale',NULL,'ownerTeamId',NULL,'ownerUserId',NULL,'coverImageAssetId',NULL,
          'authorization',jsonb_build_object('principalId','historical','organizationId','historical','projectId','legacy-permission-project','spaceId','legacy-permission-space','role','administrator')
        ),
        jsonb_build_object(
          'spaceId','legacy-settings-space','projectId','legacy-permission-project','name','Old list title','lifecycle','active',
          'slug',s2.slug,'description','','defaultAudience','Customer','defaultLocale',NULL,'ownerTeamId',NULL,'ownerUserId',NULL,'coverImageAssetId',NULL,
          'authorization',jsonb_build_object('principalId','historical','organizationId','historical','projectId','legacy-permission-project','spaceId','legacy-settings-space','role','administrator')
        )
      ),
      1,clock_timestamp()+interval '15 minutes'
      FROM organizations o
      JOIN spaces s1 ON s1.id='legacy-permission-space'
      JOIN spaces s2 ON s2.id='legacy-settings-space'
      WHERE o.id='historical';
    INSERT INTO auth_sessions(id,organization_id,user_id,auth_method,token_hash,expires_at)
      VALUES('legacy-organization-session','historical','historical','password','${legacySessionHash}',clock_timestamp()+interval '1 day');`);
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
  assert.equal(
    query(
      `SELECT jsonb_build_array(description,metadata_version) FROM organizations WHERE id='historical';`,
    ),
    '["", "initial"]',
  );
  assert.equal(query("SELECT count(*) FROM organization_change_outbox"), "0");
  assert.equal(query("SELECT count(*) FROM organization_change_audit"), "0");
  console.log(
    `PASS: v1.0 baseline (${migrations.length} migration) apply + idempotent replay passes; compatibility seeds initialized with zero synthetic organization change events.`,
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
    PGDATABASE: database,
    PGSSLMODE: "disable",
    DOCFABRIC_CORE_INTEGRATION: "1",
    DOCFABRIC_PG_TEMPLATE_DB: templateDatabase,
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
      "Test(Projects|Counts|P8T014Keyset|P8T014Final|P8T015|P8T025.*|P8T032.*|Permissions|Spaces|SpaceDeletion|SpaceTree|Versions|Documents|DocumentAuthoring|DocumentDeletion|DocumentGovernance|DocumentHealth|ProjectGovernance|AnalyticsEvents|P2T071ReadabilityAndPermissionMask|P3T033DocumentLinksExcerpts|WorkingCopies|Revisions|Assets|AssetAdminMedia|AssetFolders|AssetCleanup|AssetQuery|Snippets|Faq|FaqClassification|FaqDeletion|FaqPublication|ApiPublication|ApiDefinitionImport|ApiDefinition|ApiDefinitionDeletion|ApiDefinitionTryIt|CliDownloads|Sites|SiteSources|SiteNavigation|SiteTheme|SiteAppearanceAndPublicationV3|SitePublications|PublicationBuilds|SitePreviews|SiteAudienceRisk|SiteRuntimeAndEntrypoints|SiteDistributionAndRedirects|PublicationActivation|PublicationHistory|PublicationHistoryV3Compat|PublicationDeletion|PublicReader|SiteDeactivation|PublishingJoint|ReaderSearch|SearchMetrics|SearchJoint|Events|KnowledgeCore|Identity|OrganizationMembers|OrganizationProfile|LocalAccounts|ApiTokenAccessScopeAndGlobalReadOnlyGuard|AdminMCPReadOnlyEndpoint|AdminMCPWriteEndpoint|AdminMCPAuthoringAndAssets|AiFoundation|AiAuthoring|AiVariantTranslation|AiCrossEntity|AiRagAndHybridSearch|DocumentExport|DocumentExportCrossOrgIsolation|SpaceImport|DocumentImport|DocumentAnnotations|Drawings|WebhooksEmission|Webhooks)Integration|ConcurrentAclMutationsIntegration|ConcurrentOrganizationMemberCreateDoesNotDeadlock|LockOrderInterleavingIntegration|AuthLockOrderInterleavingIntegration|RevisionListIncludeBodyIntegration|LockObservabilityIntegration",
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
  // P8-T025 trusted operator surface: the primary entrypoint replacement must
  // be transactional, so a failed insert preserves the previous primary.
  const siteEntrypointTests = spawnSync(
    "go",
    [
      "test",
      "-count=1",
      "-v",
      "./cmd/site-entrypoint",
      "-run",
      "^TestP8T025PrimaryEntrypointTransactionIntegration$",
    ],
    {
      cwd: new URL("../backend", import.meta.url),
      env,
      encoding: "utf8",
      maxBuffer: 64 << 20,
    },
  );
  assert.equal(
    siteEntrypointTests.status,
    0,
    siteEntrypointTests.stderr || siteEntrypointTests.stdout,
  );
  console.log(
    "PASS: site-entrypoint --primary keeps the previous primary when the new insert fails.",
  );
  const coreIsolatedTests = spawnSync(
    "go",
    ["test", "-count=1", "-v", "./internal/core", "-run", "Integration$"],
    {
      cwd: new URL("../backend", import.meta.url),
      env,
      encoding: "utf8",
      maxBuffer: 64 << 20,
    },
  );
  assert.equal(
    coreIsolatedTests.status,
    0,
    coreIsolatedTests.stdout || coreIsolatedTests.stderr,
  );
  console.log(
    "PASS: isolated template-cloned ./internal/core integration tests passed in parallel.",
  );
  query(`CREATE DATABASE "${previewDatabase}";`, "postgres");
  // Apply the baseline schema, seed legacy un-previewed assets, then clear
  // asset_preview_jobs so TestAssetPreviewIntegration exercises backfill queuing.
  query(migrationSQL(migrations), previewDatabase);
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
             clock_timestamp()-interval '1 day' FROM assets WHERE project_id='pv-history';
    DELETE FROM asset_preview_jobs;`,
    previewDatabase,
  );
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
  assert.deepEqual(
    [...coveredOperations].sort(),
    [...formalOperations].sort(),
    `missing live HTTP operation coverage (missing: ${JSON.stringify(formalOperations.filter((op) => !coveredOperations.has(op)))})`,
  );
  console.log(
    `PASS: ${captures} actual HTTP responses (${captures - jointCaptures} predecessor + ${jointCaptures} joint) validated against formal OpenAPI schemas and headers; all ${coveredOperations.size}/${formalOperations.length} OpenAPI operations covered with zero exemptions; ${publishingJointCaptures} from the P3-T014 publishing joint acceptance suite; ${searchJointCaptures} from the P4-T008 first-document closed-loop search-joint suite.`,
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
     (e.payload->>'change' = 'deleted' AND e.payload->>'operation' NOT IN ('document-purge','document-variant-purge','space-delete'))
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
           AND d.payload->>'operation' IN ('document-purge','document-variant-purge','space-delete')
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
  // P3-T065 (ADR-071): every business notification envelope validates against
  // its formal schema and repeats its envelope columns. No Worker runs in this
  // runner, so each one is still unprocessed and every production delivery is
  // an untouched snapshot of its source event. The kinds the Worker's own
  // emitters write are exercised by the Worker suites, not here.
  const workerNotificationKinds = [
    "site.build_failed",
    "document.expiring",
    "document.expired",
  ];
  const notificationEvents = query(
    `SELECT json_build_object('projectId',e.project_id,'organizationId',p.organization_id,
       'occurredAt',to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'payload',e.payload)
     FROM outbox_events e LEFT JOIN projects p ON p.id = e.project_id
     WHERE e.event_type='notification.event.v1' ORDER BY e.id`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert(notificationEvents.length > 0, "no live notification events");
  const notificationKinds = new Set();
  for (const {
    projectId,
    organizationId,
    occurredAt,
    payload,
  } of notificationEvents) {
    assert(
      events.notificationEvent?.(payload),
      JSON.stringify({ payload, errors: events.notificationEvent?.errors }),
    );
    assert.equal(payload.projectId, projectId);
    assert.equal(payload.organizationId, organizationId);
    assert.equal(payload.occurredAt, occurredAt);
    notificationKinds.add(payload.kind);
  }
  /** @type {string[]} */
  const schemaNotificationKinds = events.notificationKinds ?? [];
  const coreNotificationKinds = schemaNotificationKinds.filter(
    (kind) => !workerNotificationKinds.includes(kind),
  );
  assert.deepEqual(
    [...notificationKinds]
      .filter((kind) => !workerNotificationKinds.includes(kind))
      .sort(),
    coreNotificationKinds.sort(),
    "missing notification source coverage",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM outbox_events WHERE event_type='notification.event.v1' AND processed_at IS NOT NULL`,
    ),
    "0",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id
       WHERE d.is_test OR d.payload <> e.payload OR d.event_type <> e.event_type
          OR d.project_id IS DISTINCT FROM e.project_id
          OR NOT EXISTS (
            SELECT 1 FROM webhook_subscriptions s
             WHERE s.id = d.subscription_id AND s.organization_id = (
               SELECT p.organization_id FROM projects p WHERE p.id = e.project_id)
               AND (s.project_id = e.project_id OR s.project_id IS NULL))`,
    ),
    "0",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id
       WHERE e.event_type='core.change.v1' AND e.processed_at IS NOT NULL`,
    ),
    "0",
    "an audit-only ledger row was delivered",
  );
  console.log(
    `PASS: ${notificationEvents.length} live notification events validate against the formal notification schema; all ${notificationKinds.size} Core-emitted kinds covered (${workerNotificationKinds.length} Worker-emitted kinds exercised by the Worker suites); envelope columns match, none is processed and every delivery row is an exact snapshot.`,
  );
} finally {
  if (ownsContainer) {
    spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  } else {
    for (const db of [database, previewDatabase, templateDatabase]) {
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
  }
  spawnSync("docker", ["rm", "-fv", objectContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
}
