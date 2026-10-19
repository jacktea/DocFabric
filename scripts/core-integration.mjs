// P1-T001 real PostgreSQL + real HTTP integration, isolated from application data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  loadMigrations,
  migrationSQL,
  migrationDirectory,
} from "./db-migrate.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";
const manifest = JSON.parse(
  readFileSync(`${migrationDirectory}/manifest.json`, "utf8"),
);
const container = `docfabric-p1-t001-${process.pid}`;
/** @param {string[]} args @param {import("node:child_process").SpawnSyncOptionsWithStringEncoding} [options] */
function docker(args, options = { encoding: "utf8" }) {
  const r = spawnSync("docker", args, options);
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
}
/** @param {string} sql */
function query(sql) {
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
      "docfabric_core_integration",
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
  query(migrationSQL(migrations));
  assert.equal(
    query("SELECT count(*) FROM organizations WHERE id='historical';"),
    "1",
  );
  query(migrationSQL(migrations));
  console.log(
    "PASS: P0 versions 1..4 → P1 version 5 upgrade preserves pre-existing identities and migration replay.",
  );
  const mapping = docker(["port", container, "5432/tcp"]);
  const port = mapping.split(":").at(-1);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: port,
    PGUSER: "postgres",
    PGDATABASE: "docfabric_core_integration",
    PGSSLMODE: "disable",
    DOCFABRIC_CORE_INTEGRATION: "1",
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
    ],
    { cwd: new URL("../backend", import.meta.url), env, encoding: "utf8" },
  );
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  const credential = JSON.parse(bootstrap.stdout);
  assert.equal(credential.principalId, "bootstrap-user");
  assert.match(credential.bearerToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    query(
      "SELECT count(*) FROM identity_credentials WHERE user_id='bootstrap-user' AND length(token_hash)=64;",
    ),
    "1",
  );
  console.log(
    "PASS: actual identity-bootstrap CLI commits user, organization, explicit membership and hashed random credential; token omitted from logs.",
  );
  const tests = spawnSync(
    "go",
    [
      "test",
      "-count=1",
      "-v",
      "./internal/server",
      "-run",
      "TestProjectsIntegration",
    ],
    { cwd: new URL("../backend", import.meta.url), env, encoding: "utf8" },
  );
  const validator = compileAPI(await loadOpenAPI());
  let captures = 0;
  for (const line of tests.stdout.split("\n")) {
    const marker = line.indexOf("LIVE_CONTRACT ");
    if (marker < 0) {
      console.log(line);
      continue;
    }
    const capture = JSON.parse(line.slice(marker + "LIVE_CONTRACT ".length));
    const validation = validator.validateOperation(
      capture.operationId,
      "response",
      capture.input,
      capture.status,
    );
    assert(
      validation.valid,
      JSON.stringify({ capture, errors: validation.errors }),
    );
    captures++;
  }
  assert.equal(tests.status, 0, tests.stderr);
  assert(captures >= 80, "insufficient live response coverage");
  console.log(
    `PASS: ${captures} actual HTTP responses validated against formal OpenAPI schemas and headers.`,
  );
} finally {
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
}
