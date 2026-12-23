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
      "0006_document_expiry_indexes.sql",
      "0007_perf_indexes_and_projections.sql",
      "0008_analytics_incremental_and_cleanup_indexes.sql",
      "0009_ai_job_translation_checkpoint.sql",
      "0010_cleanup_tombstones_and_indexes.sql",
      "0011_space_folder_labels.sql",
      "0012_admin_chunk_projection_queue.sql",
      "0013_working_copy_digest_and_light_triggers.sql",
      "0014_native_package_transfer_jobs.sql",
      "0015_space_single_docx_export_job.sql",
      "0016_raise_navigation_and_transfer_limits.sql",
      "0017_drop_legacy_list_snapshots.sql",
      "0018_editorial_productivity.sql",
      "0019_observability_audit_dlq.sql",
      "0020_multi_type_documents.sql",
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
test("frozen baseline migrations stay byte-for-byte unchanged", () => {
  // 0001_core.sql is frozen from v1.0 onward; 0002..0004 are already released
  // baselines. Every later migration must be a new forward file (ADR-071 rule
  // enforced for the P3-E14 batch and all future batches).
  /** @type {Record<string, string>} */
  const frozen = {
    "0001_core.sql":
      "c2944c948e9961de748879710756192c62a38107b26d4d7b3c81505cd270d24e",
    "0002_drawings.sql":
      "c361342094eda9a53370f27df8f2340c1479aba8b48618f02389cda0fa309475",
    "0003_site_seo_and_redirects.sql":
      "df3ed930c42d4979cc057a61e7b647976c3db3e19b4487850e376db35a763cdc",
    "0004_mcp_and_token_scopes.sql":
      "ef78693990e9c72931e195ce0cac77c5f011fb192eebaba9ea7bfddda325a850",
  };
  for (const migration of loadMigrations()) {
    if (!(migration.name in frozen)) continue;
    assert.equal(
      migration.checksum,
      frozen[migration.name],
      `${migration.name} must stay byte-for-byte frozen`,
    );
  }
});
