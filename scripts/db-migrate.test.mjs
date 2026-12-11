import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";

test("migration inputs reject missing/unowned/empty/transaction-control SQL", () => {
  const dir = mkdtempSync(join(tmpdir(), "docfabric-migrations-"));
  try {
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({ files: ["0001_core.sql"] }),
    );
    assert.throws(() => loadMigrations(dir), /Missing/);
    for (const sql of ["", "COMMIT;", "\\quit"]) {
      writeFileSync(join(dir, "0001_core.sql"), sql);
      assert.throws(() => loadMigrations(dir), /Empty migration/);
    }
    writeFileSync(join(dir, "0001_core.sql"), "CREATE TABLE example(id int);");
    assert.equal(loadMigrations(dir).length, 1);
    writeFileSync(join(dir, "9999_unowned.sql"), "SELECT 1;");
    assert.throws(() => loadMigrations(dir), /unowned/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("migration plan discovers exact files and uses version/checksum transaction guards", () => {
  const migrations = loadMigrations();
  assert(migrations.length >= 1);
  assert.equal(migrations[0].name, "0001_core.sql");
  assert.deepEqual(
    migrations.map((m) => m.name),
    [
      "0001_core.sql",
      "0002_drawings.sql",
      "0003_site_seo_and_redirects.sql",
      "0004_mcp_and_token_scopes.sql",
      "0005_outbound_webhooks.sql",
    ],
  );
  assert.deepEqual(
    migrations.map((m) => m.version),
    Array.from({ length: migrations.length }, (_, i) => i + 1),
  );
  const sql = migrationSQL(migrations);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /Migration history mismatch/);
  assert(migrations.every((m) => sql.includes(m.checksum)));
});
