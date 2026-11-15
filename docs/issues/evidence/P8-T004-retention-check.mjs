// P8-T004 retention command acceptance: disposable PostgreSQL + the real
// analytics-retention and search-metrics-purge commands. Proves the dry-run
// report, the exact 90-day delete boundary, the long-term aggregate for a
// deleted day, the partially purged cutoff day, and idempotent reruns.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";

const root = process.cwd();
const container = `docfabric-p8t004-retention-${process.pid}`;
const manifest = JSON.parse(
  readFileSync(`${root}/backend/migrations/manifest.json`, "utf8"),
);
const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed: ${result.stderr}`,
  );
  return result.stdout.trim();
};
const docker = (...args) => command("docker", args);
const query = (sql) =>
  command(
    "docker",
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
      "retention_test",
    ],
    { input: sql },
  );

try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=retention_test",
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  );
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (
      spawnSync(
        "docker",
        [
          "exec",
          container,
          "psql",
          "-U",
          "postgres",
          "-d",
          "retention_test",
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
  query(migrationSQL(loadMigrations()));
  const port = docker("port", container, "5432/tcp").split(":").at(-1);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: port,
    PGUSER: "postgres",
    PGDATABASE: "retention_test",
    PGSSLMODE: "disable",
  };
  // Two views and one vote outside the window; one view inside; two views on
  // the cutoff day, straddling the exact boundary (only the earlier one is
  // deleted). Search detail exercises the same date bucketing.
  query(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at) VALUES
 ('site','pub','/docs/a',repeat('a',32),now()-interval '91 days'),
 ('site','pub','/docs/a',repeat('b',32),now()-interval '89 days'),
 ('site','pub','/docs/a',repeat('c',32),now()-interval '90 days'-interval '1 hour'),
 ('site','pub','/docs/a',repeat('d',32),now()-interval '90 days'+interval '1 hour');
INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful,created_at,updated_at) VALUES
 ('site','pub','/docs/a',repeat('e',32),true,now()-interval '91 days',now()-interval '91 days'),
 ('site','pub','/docs/a',repeat('f',32),false,now()-interval '89 days',now()-interval '89 days');
INSERT INTO search_query_metrics(surface,project_id,query_text,result_total,occurred_at) VALUES
 ('admin','project','retention-query',0,now()-interval '91 days'),
 ('admin','project','retention-hit',3,now()-interval '89 days');`);

  const dry = command("go", ["run", "./cmd/analytics-retention", "--dry-run"], {
    cwd: `${root}/backend`,
    env,
  });
  console.log("DRY:", dry);
  assert.match(
    dry,
    /mode=dry-run .*page_views_deleted=2 .*feedback_votes_deleted=1 .*search_metrics_deleted=1/,
  );
  assert.equal(query("SELECT count(*) FROM analytics_page_views"), "4");

  const real = command("go", ["run", "./cmd/analytics-retention"], {
    cwd: `${root}/backend`,
    env,
  });
  console.log("RUN:", real);
  assert.match(
    real,
    /mode=retention .*page_views_deleted=2 .*feedback_votes_deleted=1 .*search_metrics_deleted=1/,
  );
  assert.equal(query("SELECT count(*) FROM analytics_page_views"), "2");
  assert.equal(query("SELECT count(*) FROM analytics_feedback_votes"), "1");
  assert.equal(query("SELECT count(*) FROM search_query_metrics"), "1");
  assert.equal(
    query(
      "SELECT page_views FROM analytics_daily_page_views WHERE site_id='site' AND route='/docs/a' AND day=(current_date-interval '90 days')::date",
    ),
    "2",
  );
  assert.equal(
    query(
      "SELECT searches||'/'||zero_results FROM analytics_daily_searches WHERE surface='admin' AND project_id='project' AND day=(current_date-interval '91 days')::date",
    ),
    "1/1",
  );

  const second = command("go", ["run", "./cmd/analytics-retention"], {
    cwd: `${root}/backend`,
    env,
  });
  console.log("SECOND:", second);
  assert.match(
    second,
    /page_views_deleted=0 .*feedback_votes_deleted=0 .*search_metrics_deleted=0/,
  );
  assert.equal(
    query(
      "SELECT page_views FROM analytics_daily_page_views WHERE site_id='site' AND route='/docs/a' AND day=(current_date-interval '90 days')::date",
    ),
    "2",
  );
  console.log(
    "PASS: analytics-retention dry-run, 90-day boundary, long-term aggregate, cutoff-day safety and idempotent rerun.",
  );

  // The legacy search-only command must aggregate before it deletes.
  query(
    `INSERT INTO search_query_metrics(surface,project_id,query_text,result_total,occurred_at) VALUES ('admin','project','legacy-old',0,now()-interval '95 days');`,
  );
  const legacyDry = command(
    "go",
    ["run", "./cmd/search-metrics-purge", "--dry-run"],
    { cwd: `${root}/backend`, env },
  );
  console.log("LEGACY DRY:", legacyDry);
  assert.match(legacyDry, /deleted=1 dry_run=true/);
  const legacy = command("go", ["run", "./cmd/search-metrics-purge"], {
    cwd: `${root}/backend`,
    env,
  });
  console.log("LEGACY RUN:", legacy);
  assert.match(legacy, /deleted=1 dry_run=false/);
  assert.equal(
    query(
      "SELECT searches||'/'||zero_results FROM analytics_daily_searches WHERE surface='admin' AND project_id='project' AND day=(current_date-interval '95 days')::date",
    ),
    "1/1",
  );
  console.log("PASS: search-metrics-purge aggregates its day before deletion.");
} finally {
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
}
