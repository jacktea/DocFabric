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
  assert.deepEqual(
    migrations.map((m) => m.version),
    [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
      22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39,
      40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57,
      58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70,
    ],
  );
  const sql = migrationSQL(migrations);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /Migration history mismatch/);
  assert(migrations.every((m) => sql.includes(m.checksum)));
});
