import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

export const repository = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const migrationDirectory = resolve(repository, "backend/migrations");
/** @param {string} [directory] */
export function loadMigrations(directory = migrationDirectory) {
  const manifest = JSON.parse(
    readFileSync(resolve(directory, "manifest.json"), "utf8"),
  );
  /** @type {string[]} */
  const names = manifest.files;
  if (
    !Array.isArray(names) ||
    !names.length ||
    new Set(names).size !== names.length
  )
    throw new Error("Empty or duplicate migration manifest");
  const actual = readdirSync(directory)
    .filter((p) => p.endsWith(".sql"))
    .sort();
  if (JSON.stringify(actual) !== JSON.stringify(names))
    throw new Error("Missing, unordered or unowned SQL migration");
  return names.map((name, index) => {
    if (
      !new RegExp(`^${String(index + 1).padStart(4, "0")}_[a-z_]+\\.sql$`).test(
        name,
      )
    )
      throw new Error("Invalid migration sequence/name");
    const sql = readFileSync(resolve(directory, name), "utf8");
    // Transaction and psql control belong exclusively to this runner.
    if (
      !sql.trim() ||
      /(^|;)\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\b/im.test(sql) ||
      /^\s*\\/m.test(sql)
    )
      throw new Error("Empty migration or forbidden transaction/psql control");
    return {
      version: index + 1,
      name,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
  });
}
/** @param {ReturnType<typeof loadMigrations>} migrations */
export function migrationSQL(migrations) {
  const checks = migrations
    .map((m) => `(${m.version}, '${m.name}', '${m.checksum}')`)
    .join(",\n");
  return `BEGIN;
SET LOCAL search_path = public, pg_catalog;
SELECT pg_advisory_xact_lock(173802, 12);
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version integer PRIMARY KEY, name text NOT NULL UNIQUE,
  checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TEMP TABLE expected_migrations(version integer, name text, checksum text) ON COMMIT DROP;
INSERT INTO expected_migrations VALUES ${checks};
DO $guard$ BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations s LEFT JOIN expected_migrations e USING(version)
    WHERE e.version IS NULL OR s.name <> e.name OR s.checksum <> e.checksum)
    OR EXISTS (SELECT 1 FROM public.schema_migrations s WHERE s.version >
      (SELECT count(*) FROM public.schema_migrations)) THEN
    RAISE EXCEPTION 'Migration history mismatch (unknown, changed or non-prefix version)';
  END IF;
END $guard$;
${migrations
  .map(
    (
      m,
    ) => `SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=${m.version}) AS apply_migration \\gset
\\if :apply_migration
${m.sql}
INSERT INTO public.schema_migrations(version,name,checksum) VALUES (${m.version},'${m.name}','${m.checksum}');
\\endif`,
  )
  .join("\n")}
COMMIT;
SELECT version, name, checksum FROM public.schema_migrations ORDER BY version;
`;
}
/** @param {string} sql @param {string | undefined} [container] @param {string | undefined} [database] */
export function psql(
  sql,
  container = process.env.DOCFABRIC_DB_CONTAINER,
  database = process.env.PGDATABASE || "docfabric_migration_smoke",
) {
  const args = [
    "-X",
    "-A",
    "-t",
    "--set",
    "ON_ERROR_STOP=on",
    "--dbname",
    database,
  ];
  const result = container
    ? spawnSync(
        "docker",
        ["exec", "-i", container, "psql", "-U", "postgres", ...args],
        { input: sql, encoding: "utf8" },
      )
    : spawnSync("psql", args, { input: sql, encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const migrations = loadMigrations();
    if (process.argv[2] === "--check")
      console.log(
        `Migration inputs OK: ${migrations.length} ordered SQL files`,
      );
    else {
      if (process.argv.length > 2)
        throw new Error("Usage: db-migrate.mjs [--check]");
      const result = psql(migrationSQL(migrations));
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      process.exitCode = result.status ?? 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
