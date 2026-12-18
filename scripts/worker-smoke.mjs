// Real worker binary, real Go worker code and real PostgreSQL only. Like
// server:smoke, worker processes must reach PostgreSQL over TCP, so the
// disposable container publishes one port on 127.0.0.1 only (random host
// port, anonymous volume, removed in finally). It applies the full ordered
// migration set, then verifies: configuration diagnostics, the env-gated
// real-database Go outbox tests (claim/success, retry/backoff, dead letter,
// concurrent claim boundary), a two-session FOR UPDATE SKIP LOCKED
// demonstration at the SQL level, and the worker binary's start/claim/
// success/failure/retry-cap/shutdown behavior including two concurrent
// workers on one queue.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

import {
  loadMigrations,
  migrationSQL,
  migrationDirectory,
  psql,
} from "./db-migrate.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  readFileSync(join(migrationDirectory, "manifest.json"), "utf8"),
);
const externalContainer = process.env.DOCFABRIC_PG_CONTAINER?.trim() || "";
const ownsContainer = !externalContainer;
const container = externalContainer || `docfabric-p0-t015-${process.pid}`;
const database =
  process.env.DOCFABRIC_PG_DATABASE?.trim() || "docfabric_worker_smoke";
const buildDir = mkdtempSync(join(tmpdir(), "docfabric-worker-smoke-"));
const binary = join(buildDir, "docfabric-worker");
/** @type {import("node:child_process").ChildProcess[]} */
const running = [];
/** @type {import("node:http").Server[]} */
const servers = [];
/** @param {string[]} args */
function run(args, options = {}) {
  const result = spawnSync(args[0], args.slice(1), {
    encoding: "utf8",
    ...options,
  });
  return result;
}
/** @param {string[]} args */
function mustRun(args, options = {}) {
  const result = run(args, options);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout.trim();
}
/** Minimal environment: no inherited PG* or DOCFABRIC* variables. */
function workerEnv(/** @type {{[name: string]: string}} */ overrides = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...overrides,
  };
}
/** SQL through the container's psql, failing loudly. @param {string} statement */
function sql(statement) {
  const result = psql(statement, container, database);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
/**
 * @param {() => string} output returns everything the process printed so far
 * @param {string} needle
 * @param {number} timeoutMs
 * @returns {Promise<string>} the full output once needle appears
 */
async function waitForOutput(output, needle, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const text = output();
    if (text.includes(needle)) return text;
    if (Date.now() > deadline)
      throw new Error(`timeout waiting for ${needle}; captured: ${text}`);
    await new Promise((resolveTick) => setTimeout(resolveTick, 50));
  }
}
/**
 * Start a worker binary, keeping its full stdout for later assertions.
 * @param {{[name: string]: string}} env
 * @returns {{child: import("node:child_process").ChildProcess, stdout: import("node:stream").Readable, output: () => string}}
 */
function startWorker(env) {
  const child = spawn(binary, [], {
    env: workerEnv(env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const { stdout } = child;
  if (!stdout) throw new Error("worker started without a stdout pipe");
  stdout.setEncoding("utf8");
  /** @type {string[]} */
  const chunks = [];
  stdout.on("data", (chunk) => {
    chunks.push(chunk);
  });
  running.push(child);
  return { child, stdout, output: () => chunks.join("") };
}
/**
 * Stop a worker with SIGTERM and assert a clean exit 0 after its stdout ended.
 * @param {import("node:child_process").ChildProcess} child
 * @param {string} label
 */
async function stopWorker(child, label) {
  child.kill("SIGTERM");
  const exited = new Promise((resolveExit) => child.on("exit", resolveExit));
  const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
  const code = await exited;
  clearTimeout(timer);
  assert.equal(code, 0, `${label}: graceful shutdown must exit 0, got ${code}`);
}
/** Seed one organization/project and outbox events with distinct ids. */
function seed(
  /** @type {string} */ prefix,
  /** @type {string[]} */ eventTypes,
) {
  sql(
    `INSERT INTO organizations (id, name) VALUES ('${prefix}', '${prefix}');`,
  );
  sql(`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version)
VALUES ('${prefix}', '${prefix}', '${prefix}', 'en', 'smoke');`);
  eventTypes.forEach((eventType, index) => {
    sql(`INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload)
VALUES ('${prefix}-evt-${String(index + 1).padStart(2, "0")}', '${prefix}', '${eventType}', '${prefix}',
'{"smoke":true}'::jsonb);`);
  });
}
/** Remove one scenario's seed rows so later workers never see them. */
function cleanup(/** @type {string} */ prefix) {
  sql(`DELETE FROM outbox_events WHERE id LIKE '${prefix}-%';`);
  sql(`DELETE FROM projects WHERE id = '${prefix}';`);
  sql(`DELETE FROM organizations WHERE id = '${prefix}';`);
}
/** Poll until a query returns the expected value or fail with context. */
async function until(
  /** @type {string} */ query,
  /** @type {string} */ expected,
  /** @type {string} */ label,
  timeoutMs = 15000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = sql(query);
    if (value === expected) return value;
    if (Date.now() > deadline)
      throw new Error(`${label}: expected ${expected}, last value ${value}`);
    await new Promise((resolveTick) => setTimeout(resolveTick, 100));
  }
}
const claimQuery = `SELECT id FROM outbox_events
WHERE processed_at IS NULL AND available_at <= now() AND attempts < 9
ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`;
/**
 * One interactive psql session for the lock demonstration.
 * @param {string} statement
 * @param {{stdout: import("node:stream").Readable, stdin: import("node:stream").Writable, buffer: string, seq: number}} session
 * @param {number} timeoutMs
 * @returns {Promise<string>} the statement's output rows
 */
async function send(session, statement, timeoutMs = 10000) {
  session.seq += 1;
  const marker = `psql-marker-${session.seq}`;
  const seen = new Promise((resolveMarker) => {
    /** @param {string} chunk */
    session.stdout.on("data", function onData(chunk) {
      session.buffer += chunk;
      if (session.buffer.includes(marker)) {
        session.stdout.removeListener("data", onData);
        resolveMarker(undefined);
      }
    });
  });
  const terminated = statement.trimEnd().endsWith(";")
    ? statement
    : `${statement};`;
  session.stdin.write(`${terminated}\nSELECT '${marker}';\n`);
  await Promise.race([
    seen,
    new Promise((_, rejectStall) =>
      setTimeout(
        () =>
          rejectStall(
            new Error(
              `psql session stalled on: ${statement}; captured: ${session.buffer}`,
            ),
          ),
        timeoutMs,
      ),
    ),
  ]);
  const output = session.buffer.slice(0, session.buffer.indexOf(marker)).trim();
  session.buffer = session.buffer.slice(
    session.buffer.indexOf(marker) + marker.length,
  );
  return output;
}
function psqlSession() {
  const child = spawn(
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
      "--dbname",
      database,
    ],
    { env: workerEnv(), stdio: ["pipe", "pipe", "pipe"] },
  );
  const { stdout, stdin } = child;
  if (!stdout || !stdin) throw new Error("psql session started without pipes");
  stdout.setEncoding("utf8");
  return { child, stdout, stdin, buffer: "", seq: 0 };
}
/** Extract the event ids from the worker's "event processed" log lines. */
function processedIds(/** @type {string} */ output) {
  return output
    .split("\n")
    .filter((line) => line.includes('"event processed"'))
    .map((line) => {
      const parsed = JSON.parse(line);
      assert.equal(typeof parsed.id, "string");
      return parsed.id;
    });
}

// P3-T066/P3-T067: seal a notification secret exactly like ai.SealSecretWithAAD
// (AES-256-GCM, AAD docfabric-notify-v1, envelope v1.<nonce>.<ciphertext+tag>).
const webhookKeyHex =
  "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const webhookSecret = "smoke-webhook-secret";
function sealNotificationSecret(
  /** @type {string} */ keyHex,
  /** @type {string} */ plain,
) {
  const key = Buffer.from(keyHex, "hex");
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("docfabric-notify-v1", "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `v1.${nonce.toString("base64url")}.${ciphertext.toString("base64url")}`;
}
/** Seed one org/project/webhook subscription plus one pending delivery. */
function seedWebhookDelivery(
  /** @type {string} */ prefix,
  /** @type {string} */ targetUrl,
  /** @type {string} */ secretEnvelope,
) {
  sql(
    `INSERT INTO users (id, display_name) VALUES ('${prefix}-user', 'Smoke User');`,
  );
  sql(
    `INSERT INTO organizations (id, name) VALUES ('${prefix}', '${prefix}');`,
  );
  sql(`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version)
VALUES ('${prefix}', '${prefix}', '${prefix}', 'en', 'smoke');`);
  sql(`INSERT INTO webhook_subscriptions
(id, organization_id, project_id, name, channel, target_url, event_filters,
 secret_encrypted, created_by_user_id, metadata_version)
VALUES ('${prefix}-sub', '${prefix}', '${prefix}', 'Smoke webhook', 'webhook', '${targetUrl}',
        '{"business":["revision.submitted"],"raw":false}'::jsonb, '${secretEnvelope}',
        '${prefix}-user', 'smoke');`);
  const payload = JSON.stringify({
    kind: "revision.submitted",
    organizationId: prefix,
    projectId: prefix,
    target: { kind: "document", id: `${prefix}-doc` },
    actor: { userId: `${prefix}-user`, displayName: "Smoke" },
    title: "Smoke document",
    summary: "Smoke submitted a revision",
    occurredAt: "2026-12-11T09:00:00Z",
    deepLink: `/projects/${prefix}/documents/${prefix}-doc`,
  });
  sql(`INSERT INTO webhook_deliveries
(id, subscription_id, organization_id, project_id, event_type, event_kind, payload)
VALUES ('${prefix}-del', '${prefix}-sub', '${prefix}', '${prefix}',
        'notification.event.v1', 'revision.submitted', '${payload}'::jsonb);`);
}
function cleanupWebhook(/** @type {string} */ prefix) {
  sql(`DELETE FROM outbox_events WHERE project_id = '${prefix}';`);
  sql(`DELETE FROM webhook_subscriptions WHERE organization_id = '${prefix}';`);
  sql(`DELETE FROM projects WHERE id = '${prefix}';`);
  sql(`DELETE FROM organizations WHERE id = '${prefix}';`);
  sql(`DELETE FROM users WHERE id = '${prefix}-user';`);
}
/** Loopback receiver that captures the first delivery and answers 204. */
async function startWebhookReceiver() {
  /** @type {{headers?: import("node:http").IncomingHttpHeaders, body?: Buffer}} */
  const received = {};
  const server = createServer((request, response) => {
    /** @type {Buffer[]} */
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received.headers = request.headers;
      received.body = Buffer.concat(chunks);
      response.writeHead(204);
      response.end();
    });
  });
  await new Promise((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen(undefined));
  });
  servers.push(server);
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    server,
    received,
    url: `http://127.0.0.1:${address.port}/hook`,
  };
}

try {
  console.log(
    `Worker smoke: container=${container}; database=${database}; loopback-only published port; cwd=${process.cwd()}`,
  );
  mustRun(["go", "build", "-o", binary, "./cmd/worker"], {
    cwd: join(repository, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  console.log(`Worker binary built: ${binary}`);

  // Configuration failure must be diagnosable and exit non-zero.
  const missing = run([binary], { encoding: "utf8", env: workerEnv() });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /PGHOST, PGUSER, PGDATABASE/);
  console.log(
    `PASS: unset database variables rejected with exit ${missing.status} and a named-variable diagnostic`,
  );

  // Start the disposable migrated database (or isolate a fresh db in shared container).
  if (ownsContainer) {
    mustRun([
      "docker",
      "run",
      "--detach",
      "--name",
      container,
      "--publish",
      "127.0.0.1::5432",
      "--env",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      "--env",
      `POSTGRES_DB=${database}`,
      manifest.image,
    ]);
    let ready = false;
    for (let i = 0; i < 60; i++) {
      if (
        run([
          "docker",
          "exec",
          container,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ]).status === 0
      ) {
        ready = true;
        break;
      }
      await new Promise((resolveReady) => setTimeout(resolveReady, 250));
    }
    assert(ready, "PostgreSQL readiness timeout");
  } else {
    mustRun([
      "docker",
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-c",
      `DROP DATABASE IF EXISTS "${database}" WITH (FORCE);`,
    ]);
    mustRun([
      "docker",
      "exec",
      container,
      "createdb",
      "-U",
      "postgres",
      database,
    ]);
  }
  const published = mustRun(["docker", "port", container, "5432/tcp"]).split(
    "\n",
  )[0];
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const port = published.split(":")[1];
  // Probe/claim smoke exercises no object or search index operations. Real
  // artifact bytes and the production business registry are verified by
  // core:integration and admin-sites-core's real Worker binary against
  // disposable RustFS; the admin search projection consumer is verified by
  // admin-search-core against a disposable Meilisearch. Dummy loopback
  // endpoints follow the object-store convention: configuration is required,
  // connection happens lazily per business event.
  const dbEnv = {
    AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
    AWS_ACCESS_KEY_ID: "probe-smoke",
    AWS_SECRET_ACCESS_KEY: "probe-smoke-unused-local",
    DOCFABRIC_S3_BUCKET: "probe-smoke",
    DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:1",
    DOCFABRIC_MEILISEARCH_API_KEY: "probe-smoke-unused-local",
    PGHOST: "127.0.0.1",
    PGPORT: port,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
  };
  console.log(`PostgreSQL 17.2 ready on ${published} (${manifest.image})`);

  process.env.PGDATABASE = database;
  const migrations = loadMigrations();
  const migrated = psql(migrationSQL(migrations), container, database);
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.match(migrated.stdout, new RegExp(`\\b${migrations.length}\\b`));
  console.log(
    `Migrations applied through ${migrations.length} ordered versions`,
  );

  // Unreachable database is refused with a diagnosable error.
  const unreachable = run([binary], {
    encoding: "utf8",
    env: workerEnv({ ...dbEnv, PGPORT: "1" }),
  });
  assert.notEqual(unreachable.status, 0);
  assert.match(
    unreachable.stdout,
    new RegExp(
      `connect to PostgreSQL postgres@127\\.0\\.0\\.1:1/${database.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
    ),
  );
  console.log(
    `PASS: unreachable database rejected with exit ${unreachable.status} naming the target`,
  );

  // Real-database Go outbox tests: claim/success, retry/backoff, dead letter
  // and the concurrent-claim boundary of the worker code itself.
  const goTests = run(["go", "test", "-count=1", "-v", "./internal/worker/"], {
    cwd: join(repository, "backend"),
    env: workerEnv({
      ...dbEnv,
      DOCFABRIC_WORKER_DB_TEST: "1",
      GOTOOLCHAIN: "local",
    }),
  });
  assert.equal(goTests.status, 0, goTests.stdout + goTests.stderr);
  for (const name of [
    "TestProcessOneClaimsAndRecordsSuccess",
    "TestProcessOneRetriesWithBackoffThenSucceeds",
    "TestProcessOneDeadLettersAfterMaxAttempts",
    "TestConcurrentWorkersClaimEachEventExactlyOnce",
    "TestAIJobTranslateVariantCreatesDraftVariant",
    "TestAIJobTranslateVariantExistingVariantStagesWithoutOverwrite",
    "TestAIJobTranslateVariantRetriesAndCancelsSafely",
    // Independent review fix: the translation watcher is bound to its attempt —
    // a job taken over by another attempt aborts the upstream call and the
    // lost attempt never renews the new owner's lease.
    "TestAIJobTranslateWatcherStopsTakenOverAttempt",
    // Independent review fix: the resume checkpoint is bound to the source it
    // was produced from — a retry after the source draft changed restarts from
    // the first batch instead of mapping stale translations by position.
    "TestAIJobTranslateCheckpointRestartsWhenSourceChanges",
    "TestAIJobTranslateTerminalFailureDoesNotDoubleBillUsage",
    // P9-T013 cross-entity generation consumers: staged FAQ candidates, staged
    // API guide with apiRef whitelist, and cancellation mid-call.
    "TestAIJobGenerateFaqDraftsStagesCandidates",
    "TestAIJobGenerateApiGuideStagesGuide",
    "TestAIJobCrossEntityRespectsCancelled",
    "TestChunkProjectionDeduplicatesCacheAndSkipsUnconfigured",
    "TestProcessDueChunkRetriesFencedAndShutdownReleasesLease",
    "TestP8T031OutboxBatchClaimAndMicroBatchCoalescing",
    "TestP8T031ZeroDBTransactionOrLockDuringMeilisearchIO",
    "TestP8T031CrashReplayIdempotencyAndDualIndexIsolation",
    "TestP8T031AdminChunkDelayQuietWindowMaxDelayCacheAndFaultIsolation",
    "TestP8T033OutboxFilterBipartitionAndIsolation",
    "TestP8T033ProjectionAndHeavyWorkersIsolatedUnderSlowLoad",
    "TestP8T033ReaderChunkDeferredHandoffAcrossSplitWorkers",
    "TestP8T033NonOutboxRuntimeLifecycle",
    "TestHistoryCleanupMaxConns1AndAllSnapshotTables",
    "TestAssetCleanupDeletesObjectsOutsideTransaction",
    "TestDrawingCleanupTombstoneRetriesAfterStorageFailure",
    "TestTransferCleanupReclaimsFailedImportAndTombstoneRetries",
    // P2-T106 export pipeline: permission-trimmed whole-Space ZIP, approved-mode
    // warnings, empty scope, missing renderer, lease reclaim, 24h cleanup sweep
    // and the retry/dead-letter bound.
    "TestTransferJobMarkdownZipTrimsRestrictedDocuments",
    "TestTransferJobApprovedModeWarnsWithoutApproval",
    "TestTransferJobEmptyScopeFails",
    "TestTransferJobPDFWithoutRendererFails",
    "TestTransferJobSchedulerRespectsCancelAndExpiredLease",
    // P8-T027: after a second instance reclaims the expired lease (attempts
    // advances), the old instance's success commit changes zero rows and is
    // reported as fenced instead of being logged as a success.
    "TestTransferJobFencedCommitAfterTakeover",
    "TestTransferJobCleanupExpiresArtifacts",
    "TestTransferJobDeadLettersAfterMaxAttempts",
    // P2-T111 archive import pipeline: tree rebuild, image deduplication,
    // same-archive documentLink rewriting, staging deletion, unsafe/too-deep
    // refusal and the unconfirmed-preview retention sweep.
    "TestImportMarkdownZipBuildsTree",
    "TestImportMarkdownZipUnsafeArchiveFails",
    "TestImportMarkdownZipTooDeepArchiveFails",
    "TestTransferCleanupReclaimsUnconfirmedImport",
    // P3-T066/P3-T067 outbound webhooks: signed claim/success, retry then
    // dead-letter, non-retryable terminal classification, retention deleting
    // only old terminal rows, expiry-scan idempotency + zero-subscription rule
    // and the build-failure notification emitter.
    "TestWebhookDeliveryClaimSuccessSignsAndCompletes",
    "TestWebhookDeliveryRetriesThenDeadLetters",
    "TestWebhookDeliveryNonRetryableDiesImmediately",
    "TestWebhookTestDeliveryDiesAfterOneFailure",
    "TestWebhookMaxAttemptsConfigCapsFanoutRetries",
    "TestWebhookShutdownCancellationDoesNotCountAttempt",
    "TestWebhookSMTPDeliveryReadsSettingsInClaimTransaction",
    "TestWebhookRetentionDeletesOnlyOldTerminalRows",
    "TestExpiryScanIsIdempotentAndRequiresSubscription",
    "TestFinishDeadBuildEmitsSiteBuildFailedNotification",
    "TestWebhookDeliveryFencedAfterLeaseTakeoverAndShutdown",
    "TestImportArchiveFencedBeforeCommitPreservesStagingAndWritesZeroDocs",
    "TestImportArchiveRejectsSpaceArchivedBeforeCommit",
    "TestAutoActivationVerifiesArchivesOutsideDBTransaction",
  ])
    assert.match(goTests.stdout, new RegExp(`--- PASS: ${name}`));
  console.log(
    "PASS: real-database Go worker tests (claim/success, retry+backoff, dead letter, concurrent exactly-once claim, ai_jobs translate_variant + generate_faq_drafts + generate_api_guide, transfer export jobs + 24h artifact cleanup)",
  );

  // Two concurrent psql sessions prove the claim statement's lock boundary
  // at the SQL level: a locked row is skipped by the second claimer, and a
  // rolled-back claim releases the row for redelivery (at-least-once).
  seed("smokelock", ["smokelock.a", "smokelock.b"]);
  const sessionA = psqlSession();
  // psql prints the BEGIN command tag before the claim row; take the row.
  const first = (await send(sessionA, `BEGIN;\n${claimQuery}`))
    .trim()
    .split("\n")
    .pop();
  assert.equal(first, "smokelock-evt-01");
  const second = sql(claimQuery);
  assert.equal(second, "smokelock-evt-02");
  await send(sessionA, "ROLLBACK;");
  const afterRollback = sql(claimQuery);
  assert.equal(afterRollback, "smokelock-evt-01");
  sessionA.stdin.end();
  console.log(
    "PASS: FOR UPDATE SKIP LOCKED boundary — second session skips the locked row; rollback releases it for redelivery",
  );
  cleanup("smokelock");

  // Worker binary, success path: probe events are claimed, processed and
  // recorded with attempts 0 and no last_error.
  seed("smokeok", ["outbox.probe", "outbox.probe"]);
  const okWorker = startWorker({
    ...dbEnv,
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
    DOCFABRIC_WORKER_RETRY_BACKOFF: "1s",
  });
  await waitForOutput(okWorker.output, "worker started", 15000);
  await until(
    "SELECT count(*) FROM outbox_events WHERE id LIKE 'smokeok-%' AND processed_at IS NOT NULL;",
    "2",
    "probe events processed",
  );
  assert.equal(
    sql(
      "SELECT count(*) FROM outbox_events WHERE id LIKE 'smokeok-%' AND (attempts <> 0 OR last_error IS NOT NULL);",
    ),
    "0",
  );
  await stopWorker(okWorker.child, "success-path worker");
  const okProcessed = processedIds(okWorker.output());
  assert.deepEqual(okProcessed.sort(), ["smokeok-evt-01", "smokeok-evt-02"]);
  console.log(
    "PASS: worker started, claimed and recorded both probe successes (attempts 0, no last_error)",
  );
  cleanup("smokeok");

  // Failure path: an unregistered event type fails honestly, records
  // last_error, retries with backoff and dead-letters at the attempt cap.
  seed("smokeunk", ["docfabric.unregistered.example"]);
  const unknownWorker = startWorker({
    ...dbEnv,
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_WORKER_MAX_ATTEMPTS: "2",
    DOCFABRIC_WORKER_RETRY_BACKOFF: "400ms",
  });
  await waitForOutput(unknownWorker.output, "worker started", 15000);
  await until(
    "SELECT attempts FROM outbox_events WHERE id = 'smokeunk-evt-01';",
    "2",
    "unknown event dead-lettered after max attempts",
  );
  assert.match(
    sql("SELECT last_error FROM outbox_events WHERE id = 'smokeunk-evt-01';"),
    /no handler registered for event type "docfabric\.unregistered\.example"/,
  );
  assert.equal(
    sql(
      "SELECT processed_at IS NULL FROM outbox_events WHERE id = 'smokeunk-evt-01';",
    ),
    "t",
  );
  await new Promise((resolveTick) => setTimeout(resolveTick, 1200));
  assert.equal(
    sql("SELECT attempts FROM outbox_events WHERE id = 'smokeunk-evt-01';"),
    "2",
    "dead-lettered events must not be claimed again",
  );
  await stopWorker(unknownWorker.child, "failure-path worker");
  const unknownOutput = unknownWorker.output();
  assert.match(unknownOutput, /"event failed"/);
  assert.match(unknownOutput, /"dead_lettered":true/);
  console.log(
    "PASS: unknown event type recorded failures with last_error, retried with backoff and stayed dead at the cap",
  );
  cleanup("smokeunk");

  // Outbound webhook delivery through the real worker binary: a signed
  // notification delivery is claimed, posted to a loopback receiver and
  // recorded as succeeded. The receiver independently recomputes the HMAC.
  const receiver = await startWebhookReceiver();
  const sealedSecret = sealNotificationSecret(webhookKeyHex, webhookSecret);
  seedWebhookDelivery("smokewh", receiver.url, sealedSecret);
  const webhookWorker = startWorker({
    ...dbEnv,
    DOCFABRIC_OIDC_SECRET_KEY: webhookKeyHex,
    DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK: "1",
    DOCFABRIC_WEBHOOK_TIMEOUT: "2s",
    DOCFABRIC_WORKER_WEBHOOK_POLL_INTERVAL: "50ms",
    DOCFABRIC_WORKER_WEBHOOK_CLEANUP_INTERVAL: "1h",
    DOCFABRIC_WORKER_EXPIRY_SCAN_INTERVAL: "1h",
    DOCFABRIC_WORKER_MAX_ATTEMPTS: "1",
  });
  await waitForOutput(webhookWorker.output, "worker started", 15000);
  await until(
    "SELECT state FROM webhook_deliveries WHERE id = 'smokewh-del';",
    "succeeded",
    "signed webhook delivery succeeded",
    20000,
  );
  await stopWorker(webhookWorker.child, "webhook delivery worker");
  assert(receiver.received.headers && receiver.received.body);
  const deliveredAt = receiver.received.headers["x-docfabric-timestamp"];
  const deliveredSignature = receiver.received.headers["x-docfabric-signature"];
  assert.equal(typeof deliveredAt, "string");
  assert.equal(
    receiver.received.headers["x-docfabric-delivery"],
    "smokewh-del",
  );
  assert.equal(
    receiver.received.headers["x-docfabric-event"],
    "revision.submitted",
  );
  const expectedSignature = `sha256=${crypto
    .createHmac("sha256", webhookSecret)
    .update(`${deliveredAt}.`)
    .update(receiver.received.body)
    .digest("hex")}`;
  assert.equal(deliveredSignature, expectedSignature);
  const envelope = JSON.parse(receiver.received.body.toString("utf8"));
  assert.equal(envelope.version, 1);
  assert.equal(envelope.deliveryId, "smokewh-del");
  assert.equal(envelope.event, "notification.event.v1");
  assert.equal(envelope.eventKind, "revision.submitted");
  assert.equal(
    envelope.payload.deepLink,
    "/projects/smokewh/documents/smokewh-doc",
  );
  assert.equal(
    sql(
      "SELECT attempts || '|' || response_status FROM webhook_deliveries WHERE id = 'smokewh-del';",
    ),
    "1|204",
  );
  receiver.server.closeAllConnections?.();
  receiver.server.close();
  console.log(
    "PASS: real worker binary delivered a signed webhook (headers + HMAC recomputed) and recorded succeeded/204",
  );
  cleanupWebhook("smokewh");

  // Concurrent workers: eight probe events, two worker processes, every
  // event processed exactly once across both.
  seed(
    "smokecc",
    Array.from({ length: 8 }, () => "outbox.probe"),
  );
  const ccEnv = {
    ...dbEnv,
    DOCFABRIC_WORKER_POLL_INTERVAL: "50ms",
    DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
    DOCFABRIC_WORKER_RETRY_BACKOFF: "1s",
  };
  const ccOne = startWorker(ccEnv);
  const ccTwo = startWorker(ccEnv);
  await waitForOutput(ccOne.output, "worker started", 15000);
  await waitForOutput(ccTwo.output, "worker started", 15000);
  await until(
    "SELECT count(*) FROM outbox_events WHERE id LIKE 'smokecc-%' AND processed_at IS NOT NULL;",
    "8",
    "all events processed across two workers",
  );
  await stopWorker(ccOne.child, "concurrent worker 1");
  await stopWorker(ccTwo.child, "concurrent worker 2");
  const ccCounts = new Map();
  for (const id of [
    ...processedIds(ccOne.output()),
    ...processedIds(ccTwo.output()),
  ])
    ccCounts.set(id, (ccCounts.get(id) ?? 0) + 1);
  assert.equal(
    ccCounts.size,
    8,
    `expected 8 distinct processed ids, got ${[...ccCounts].length}`,
  );
  for (const [id, count] of ccCounts)
    assert.equal(
      count,
      1,
      `event ${id} processed ${count} times across workers`,
    );
  assert.equal(
    sql(
      "SELECT count(*) FROM outbox_events WHERE id LIKE 'smokecc-%' AND (processed_at IS NULL OR attempts <> 0);",
    ),
    "0",
  );
  console.log(
    "PASS: two concurrent workers processed 8 events, each exactly once",
  );
  cleanup("smokecc");

  // Shutdown: SIGTERM after a claim lets the loop finish and exit 0, with
  // no leaked worker connections in pg_stat_activity.
  seed("smokegr", ["outbox.probe"]);
  const graceful = startWorker({
    ...dbEnv,
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
  });
  await waitForOutput(graceful.output, "event claimed", 15000);
  await stopWorker(graceful.child, "graceful worker");
  await until(
    "SELECT count(*) FROM outbox_events WHERE id = 'smokegr-evt-01' AND processed_at IS NOT NULL;",
    "1",
    "claimed event completed",
  );
  assert.equal(
    sql(
      "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'docfabric-worker' AND datname = current_database();",
    ),
    "0",
  );
  console.log(
    "PASS: SIGTERM after a claim exited 0, the claimed event completed and no worker connections remain",
  );

  console.log(
    "PASS: configuration diagnostics, migrated-database startup, claim/success/failure/retry/dead-letter, concurrent claim boundary, signed outbound webhook delivery, graceful shutdown.",
  );
  console.log(
    "LIMIT: claim-loop smoke plus one loopback webhook delivery — Core producer/actor/transaction acceptance is in core:integration; channel-specific IM/SMTP mocks and retry/dead-letter/retention/expiry are covered by the real-database Go tests above; delivery is at-least-once.",
  );
} finally {
  for (const child of running)
    if (child.exitCode === null) child.kill("SIGKILL");
  for (const server of servers) {
    server.closeAllConnections?.();
    server.close();
  }
  if (ownsContainer) {
    spawnSync("docker", ["rm", "--force", "--volumes", container]);
    console.log(
      "Disposable PostgreSQL container and worker build directory removed.",
    );
  } else {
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
        `DROP DATABASE IF EXISTS "${database}" WITH (FORCE);`,
      ],
      { stdio: "ignore" },
    );
    console.log(
      `Isolated database ${database} removed from shared container ${container} and worker build directory removed.`,
    );
  }
  rmSync(buildDir, { recursive: true, force: true });
}
