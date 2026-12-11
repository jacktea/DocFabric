// P3-T069 stack lifecycle: one-shot PostgreSQL 17.2 + RustFS + Meilisearch,
// real Go Core/Worker and the production admin-web embedded at /admin/.
// Every round gets its own containers, bucket prefix, ports, database and temp
// directory; two rounds run strictly serial because `console:embed` rewrites
// the shared backend/internal/console/dist tree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  createResourceTracker,
  freePort,
  startMeilisearch,
  startPostgres,
  startRustfsWithBucket,
  waitFor,
} from "../../../../scripts/acceptance-harness.mjs";
import { loadMigrations, migrationSQL } from "../../../../scripts/db-migrate.mjs";

export const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

/** @param {string} bin @param {string[]} args @param {{cwd?: string, env?: Record<string,string|undefined>, input?: string}} [options] */
export function runCapture(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    cwd: options.cwd ?? repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    input: options.input,
    env: {
      ...process.env,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
  return {
    status: result.status ?? 1,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
  };
}

/** @param {string} bin @param {string[]} args @param {{cwd?: string, env?: Record<string,string|undefined>, input?: string}} [options] */
export function runOk(bin, args, options = {}) {
  const result = runCapture(bin, args, options);
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (exit ${result.status}):\n${(result.stderr || result.stdout).slice(-5000)}`,
  );
  return result.stdout;
}

/**
 * Build the packages the console consumes, the production admin-web bundle
 * (base /admin/), and the real Go binaries. Returns the step ledger.
 * @param {{tempDir: string, goBin: string, pathEnv: string}} options
 */
export function buildWorkspaceArtifacts({ tempDir, goBin, pathEnv }) {
  /** @type {{label: string, command: string, exitCode: number, seconds: number}[]} */
  const steps = [];
  /** @param {string} label @param {string} bin @param {string[]} args @param {{cwd?: string, env?: Record<string,string|undefined>}} [options] */
  const step = (label, bin, args, options = {}) => {
    const started = Date.now();
    const result = runCapture(bin, args, {
      ...options,
      env: {
        ...options.env,
        PATH: pathEnv,
        GOTOOLCHAIN: "local",
      },
    });
    steps.push({
      label,
      command: `${bin} ${args.join(" ")}`,
      exitCode: result.status,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    assert.equal(
      result.status,
      0,
      `${label} failed (exit ${result.status}):\n${(result.stderr || result.stdout).slice(-5000)}`,
    );
    return result.stdout;
  };

  for (const pkg of [
    "@docfabric/ui",
    "@docfabric/core-client",
    "@docfabric/kdoc-renderer",
    "@docfabric/kdoc-tiptap",
    "@docfabric/kdoc-diff",
    "@docfabric/kdoc-editor",
  ]) {
    step(`pnpm --filter ${pkg} build`, "pnpm", ["--filter", pkg, "build"], {
      env: { PATH: pathEnv },
    });
  }
  step("pnpm console:embed --skip-go", "pnpm", ["console:embed", "--skip-go"], {
    env: { PATH: pathEnv },
  });

  const serverBin = path.join(tempDir, "docfabric-server");
  const workerBin = path.join(tempDir, "docfabric-worker");
  const bootstrapBin = path.join(tempDir, "identity-bootstrap");
  const backend = path.join(repoRoot, "backend");
  step("go build ./cmd/server", goBin, ["build", "-o", serverBin, "./cmd/server"], {
    cwd: backend,
    env: { PATH: pathEnv },
  });
  step("go build ./cmd/worker", goBin, ["build", "-o", workerBin, "./cmd/worker"], {
    cwd: backend,
    env: { PATH: pathEnv },
  });
  step(
    "go build ./cmd/identity-bootstrap",
    goBin,
    ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"],
    { cwd: backend, env: { PATH: pathEnv } },
  );

  const adminIndex = path.join(
    repoRoot,
    "backend/internal/console/dist/index.html",
  );
  assert.ok(fs.existsSync(adminIndex), "embedded admin index missing");
  assert.match(
    fs.readFileSync(adminIndex, "utf8"),
    /\/admin\/assets\//,
    "embedded admin build is not served from /admin/",
  );
  return { steps, serverBin, workerBin, bootstrapBin };
}

/**
 * Start the disposable PostgreSQL, RustFS and Meilisearch trio. The caller
 * applies migrations so the S1 drill can create its own upgrade database on
 * the same container.
 * @param {{tracker: ReturnType<typeof createResourceTracker>, round: string, tempDir: string}} options
 */
export async function startInfrastructure({ tracker, round, tempDir }) {
  const tag = `p3t069-${round}-${process.pid}`;
  const pgContainer = `${tag}-pg`;
  const storageContainer = `${tag}-storage`;
  const meiliContainer = `${tag}-meili`;
  const bucket = `docfabric-p3t069-${round}-${process.pid}`;
  const prefix = `p3t069/${round}/`;

  const compose = fs.readFileSync(
    path.join(repoRoot, "deploy/compose.yaml"),
    "utf8",
  );
  const rustfsImage = compose.match(
    /image:\s*(rustfs\/rustfs@sha256:[0-9a-f]{64})/,
  );
  assert.ok(rustfsImage, "deploy/compose.yaml must pin RustFS by digest");
  const pg = await startPostgres(tracker, pgContainer);
  const storage = await startRustfsWithBucket(tracker, storageContainer, bucket);
  const meili = await startMeilisearch(tracker, meiliContainer);

  const coreOrigin = `http://127.0.0.1:${await freePort()}`;
  const coreBase = `${coreOrigin}/api/v1`;
  const secretKey = crypto.randomBytes(32).toString("hex");
  const rendererSecret = `p3t069-renderer-${crypto.randomBytes(12).toString("hex")}`;

  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: String(pg.port),
    PGUSER: "postgres",
    PGDATABASE: `${round}_docfabric`,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: prefix,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: secretKey,
    DOCFABRIC_CONSOLE_ORIGINS: coreOrigin,
    DOCFABRIC_MEILISEARCH_URL: meili.baseUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meili.masterKey,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK: "true",
    DOCFABRIC_WEBHOOK_ALLOW_PLAINTEXT_SMTP: "1",
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_ALLOW_PRIVATE: "true",
  };

  return {
    tag,
    pg,
    pgContainer,
    storage,
    storageContainer,
    meili,
    meiliContainer,
    bucket,
    prefix,
    pgImage: pg.image,
    rustfsImage: rustfsImage[1],
    meiliImage: meili.image,
    coreOrigin,
    coreBase,
    secretKey,
    sharedEnv,
    tempDir,
  };
}

/** @param {Awaited<ReturnType<typeof startInfrastructure>>} stack */
export function migrateMainDatabase(stack) {
  const migrations = loadMigrations();
  const database = `${stack.tag}-main`.replaceAll("-", "_");
  stack.pg.createDb(database);
  stack.pg.applySQL(database, migrationSQL(migrations));
  stack.sharedEnv.PGDATABASE = database;
  return { database, migrations };
}

/**
 * Run identity-bootstrap for one Organization and return its bearer token.
 * @param {string} bin
 * @param {ReturnType<typeof startInfrastructure>} stack
 * @param {{userId: string, organizationId: string, displayName: string, organizationName: string, email: string, password: string}} input
 */
export function bootstrapOrganization(bin, stack, input) {
  const output = runOk(
    bin,
    [
      "--user-id",
      input.userId,
      "--organization-id",
      input.organizationId,
      "--display-name",
      input.displayName,
      "--organization-name",
      input.organizationName,
      "--email",
      input.email,
      "--password",
      input.password,
      "--expires-in",
      "2h",
    ],
    {
      cwd: path.join(repoRoot, "backend"),
      env: { ...stack.sharedEnv, PATH: process.env.PATH ?? "" },
    },
  );
  return JSON.parse(output);
}

/**
 * Seed the additional users, memberships and Projects needed by the permission
 * matrix. The password hash of every additional user copies the bootstrap admin
 * hash so the same password authenticates; `must_change_password` is false.
 * @param {ReturnType<typeof startInfrastructure>} stack
 * @param {string} database
 * @param {Record<string, unknown>} ids
 * @param {Awaited<ReturnType<typeof bootstrapOrganization>>} admin
 */
export function seedWorkspace(stack, database, ids, admin) {
  const { orgId, projectId, archiveProjectId, mainSpaceId, buildSpaceId, siteSpaceId } = /** @type {any} */ (ids);
  const sql = `
UPDATE users SET must_change_password=false WHERE id IN ('${admin.userId}','usr-p3t069-other');
INSERT INTO users(id, display_name, email, password_hash, status, username, must_change_password)
SELECT v.id, v.display_name, v.email, (SELECT password_hash FROM users WHERE id='${admin.userId}'), 'active', v.username, false
FROM (VALUES
  ('usr-p3t069-member', 'P3T069 Member', 'p3t069-member@example.com', 'p3t069-member'),
  ('usr-p3t069-padmin', 'P3T069 Project Admin', 'p3t069-padmin@example.com', 'p3t069-padmin'),
  ('usr-p3t069-editor', 'P3T069 Editor', 'p3t069-editor@example.com', 'p3t069-editor'),
  ('usr-p3t069-viewer', 'P3T069 Viewer', 'p3t069-viewer@example.com', 'p3t069-viewer')
) AS v(id, display_name, email, username);
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ('${orgId}','usr-p3t069-member','viewer'),
  ('${orgId}','usr-p3t069-padmin','editor'),
  ('${orgId}','usr-p3t069-editor','editor'),
  ('${orgId}','usr-p3t069-viewer','viewer');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('${projectId}','${orgId}','P3-E14 Notifications 验收项目','en','p3t069-prj-main'),
  ('${archiveProjectId}','${orgId}','P3-E14 归档项目','en','p3t069-prj-arch');
INSERT INTO project_memberships(project_id,user_id,role) VALUES
  ('${projectId}','${admin.userId}','administrator'),
  ('${projectId}','usr-p3t069-padmin','administrator'),
  ('${projectId}','usr-p3t069-editor','editor'),
  ('${projectId}','usr-p3t069-viewer','viewer'),
  ('${archiveProjectId}','${admin.userId}','administrator');
INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
  ('${mainSpaceId}','${projectId}','通知验收空间','en','inherit','p3t069-main'),
  ('${buildSpaceId}','${projectId}','构建失败演练空间','en','inherit','p3t069-build'),
  ('${siteSpaceId}','${projectId}','站点公开空间','en','inherit','p3t069-site');
`;
  stack.pg.applySQL(database, sql);
}

/** @param {ReturnType<typeof startInfrastructure>} stack @param {string} database */
export function databaseCounts(stack, database) {
  return {
    tables: Number(
      stack.pg.queryDb(
        database,
        "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
      ),
    ),
    triggers: Number(
      stack.pg.queryDb(
        database,
        "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal",
      ),
    ),
    webhookDeliveries: Number(
      stack.pg.queryDb(database, "SELECT count(*) FROM webhook_deliveries"),
    ),
  };
}

/**
 * Start the real Core server and wait for readiness.
 * @param {ReturnType<createResourceTracker>} tracker
 * @param {ReturnType<typeof startInfrastructure>} stack
 * @param {string} serverBin
 */
export async function startCore(tracker, stack, serverBin) {
  const env = {
    ...process.env,
    ...stack.sharedEnv,
    DOCFABRIC_SERVER_ADDR: `127.0.0.1:${new URL(stack.coreOrigin).port}`,
  };
  const state = tracker.startProcess("core", serverBin, [], {
    cwd: path.join(repoRoot, "backend"),
    env,
  });
  await waitFor(
    "core ready",
    async () => {
      try {
        return (await fetch(`${stack.coreOrigin}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    180000,
    200,
  );
  return state;
}

/**
 * Start the real Worker with the webhook/expiry/cleanup cadence the acceptance
 * matrix needs. Returning the state allows a scene to stop and restart it.
 * @param {ReturnType<createResourceTracker>} tracker
 * @param {ReturnType<typeof startInfrastructure>} stack
 * @param {string} workerBin
 */
export function startWorker(tracker, stack, workerBin) {
  return tracker.startProcess("worker", workerBin, [], {
    cwd: path.join(repoRoot, "backend"),
    env: {
      ...process.env,
      ...stack.sharedEnv,
      DOCFABRIC_WORKER_POLL_INTERVAL: "150ms",
      DOCFABRIC_WORKER_TRANSFER_CONCURRENCY: "1",
      DOCFABRIC_EXPORT_TIMEOUT: "5m",
      DOCFABRIC_WORKER_WEBHOOK_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS: "3",
      DOCFABRIC_WORKER_WEBHOOK_CONCURRENCY: "4",
      DOCFABRIC_WORKER_WEBHOOK_RETENTION_DAYS: "1",
      DOCFABRIC_WORKER_WEBHOOK_CLEANUP_INTERVAL: "2s",
      DOCFABRIC_WORKER_EXPIRY_SCAN_INTERVAL: "1s",
      DOCFABRIC_WORKER_EXPIRY_WINDOW_DAYS: "30",
    },
  });
}

/** @param {ReturnType<createResourceTracker>} tracker @param {any} state */
export async function stopProcess(tracker, state) {
  await tracker.stopProcess(state);
  await waitFor(
    "worker process exit",
    () => state.child.exitCode !== null,
    10000,
    100,
  );
}
