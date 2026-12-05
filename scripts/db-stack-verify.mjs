// Shared disposable PostgreSQL 17.2 stack runner for db:smoke, db:constraints,
// core:integration, and worker:smoke. Keeps each standalone script intact while
// letting local verification share one PG container across isolated databases.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrationDirectory } from "./db-migrate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  readFileSync(join(migrationDirectory, "manifest.json"), "utf8"),
);
const serial =
  process.argv.includes("--serial") ||
  process.env.DOCFABRIC_STACK_SERIAL === "1";
const container = `docfabric-shared-pg-${process.pid}`;

const tasks = [
  {
    name: "db:smoke",
    script: "scripts/db-smoke.mjs",
    database: "docfabric_smoke",
  },
  {
    name: "db:constraints",
    script: "scripts/db-constraints.mjs",
    database: "docfabric_constraints",
  },
  {
    name: "core:integration",
    script: "scripts/core-integration.mjs",
    database: "docfabric_core",
  },
  {
    name: "worker:smoke",
    script: "scripts/worker-smoke.mjs",
    database: "docfabric_worker",
  },
];

/** @param {string[]} args */
function docker(args) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `docker ${args.join(" ")} failed: ${result.stderr || result.error}`,
    );
  }
  return result.stdout.trim();
}

/**
 * @param {{name: string, script: string, database: string}} task
 * @returns {Promise<{name: string, status: number, durationMs: number, output: string}>}
 */
function runTask(task) {
  const start = Date.now();
  return new Promise((resolveTask, rejectTask) => {
    const child = spawn(process.execPath, [join(root, task.script)], {
      cwd: root,
      env: {
        ...process.env,
        GOTOOLCHAIN: "local",
        DOCFABRIC_PG_CONTAINER: container,
        DOCFABRIC_PG_DATABASE: task.database,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {string[]} */
    const chunks = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", rejectTask);
    child.on("close", (code) => {
      resolveTask({
        name: task.name,
        status: code ?? 1,
        durationMs: Date.now() - start,
        output: chunks.join(""),
      });
    });
  });
}

const overallStart = Date.now();
try {
  console.log(
    `Starting shared PostgreSQL container ${container} (${manifest.image}; mode=${serial ? "serial" : "parallel"})`,
  );
  docker([
    "run",
    "--detach",
    "--name",
    container,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "--env",
    "POSTGRES_DB=postgres",
    manifest.image,
  ]);
  let ready = false;
  for (let i = 0; i < 80; i++) {
    const probe = spawnSync(
      "docker",
      ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
      { encoding: "utf8" },
    );
    if (probe.status === 0) {
      ready = true;
      break;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  if (!ready) throw new Error("Shared PostgreSQL readiness timeout");
  console.log(
    `Shared PostgreSQL ready in ${((Date.now() - overallStart) / 1000).toFixed(2)}s`,
  );

  /** @type {{name: string, status: number, durationMs: number, output: string}[]} */
  const results = [];
  if (serial) {
    for (const task of tasks) {
      console.log(`RUN ${task.name} (db=${task.database})`);
      const res = await runTask(task);
      results.push(res);
      console.log(
        `${res.status === 0 ? "PASS" : "FAIL"} ${res.name} (${(res.durationMs / 1000).toFixed(2)}s)`,
      );
      if (res.status !== 0) {
        process.stderr.write(res.output);
        process.exitCode = res.status;
        break;
      }
    }
  } else {
    console.log(
      `Running in parallel against isolated DBs: ${tasks.map((t) => `${t.name}(${t.database})`).join(", ")}`,
    );
    const settled = await Promise.all(
      tasks.map(async (task) => {
        const res = await runTask(task);
        console.log(
          `${res.status === 0 ? "PASS" : "FAIL"} ${res.name} (${(res.durationMs / 1000).toFixed(2)}s)`,
        );
        return res;
      }),
    );
    results.push(...settled);
    const failed = results.find((r) => r.status !== 0);
    if (failed) {
      for (const item of results.filter((r) => r.status !== 0)) {
        console.error(`\n--- ${item.name} output ---\n${item.output}`);
      }
      process.exitCode = failed.status;
    }
  }

  const totalSec = ((Date.now() - overallStart) / 1000).toFixed(2);
  console.log(
    `Shared DB stack finished in ${totalSec}s (${results.filter((r) => r.status === 0).length}/${tasks.length} passed)`,
  );
} finally {
  spawnSync("docker", ["rm", "--force", "--volumes", container], {
    stdio: "ignore",
  });
  console.log(`Shared PostgreSQL container ${container} removed.`);
}
