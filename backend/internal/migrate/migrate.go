// Package migrate loads, verifies, and applies embedded DocFabric PostgreSQL
// migrations with parity to scripts/db-migrate.mjs.
package migrate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"regexp"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/migrations"
)

// Advisory lock keys matching scripts/db-migrate.mjs.
const (
	migrationAdvisoryLockKey1 = 173802
	migrationAdvisoryLockKey2 = 12
	roleAdvisoryLockKey2      = 13
)

var (
	forbiddenTxControlRe = regexp.MustCompile(`(?im)(^|;)\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\b`)
	forbiddenPsqlCmdRe   = regexp.MustCompile(`(?m)^\s*\\`)
	validSQLIdentifierRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// Manifest mirrors backend/migrations/manifest.json.
type Manifest struct {
	PostgresVersion string   `json:"postgresVersion"`
	Image           string   `json:"image"`
	Files           []string `json:"files"`
}

// Migration represents one ordered SQL migration file and its SHA-256 digest.
type Migration struct {
	Version  int
	Name     string
	SQL      string
	Checksum string
}

// AppliedMigration represents one row in public.schema_migrations.
type AppliedMigration struct {
	Version  int
	Name     string
	Checksum string
}

// Status summarizes the database's migration state against the expected list.
type Status struct {
	Initialized   bool
	ExpectedCount int
	AppliedCount  int
	Pending       []Migration
	Applied       []AppliedMigration
}

// LoadEmbedded reads and validates the migrations embedded in the binary.
func LoadEmbedded() ([]Migration, error) {
	return Load(migrations.FS)
}

// Load reads and validates ordered SQL migrations from fsys using the same
// invariants as scripts/db-migrate.mjs.
func Load(fsys fs.FS) ([]Migration, error) {
	rawManifest, err := fs.ReadFile(fsys, "manifest.json")
	if err != nil {
		return nil, fmt.Errorf("read manifest.json: %w", err)
	}
	var manifest Manifest
	if err := json.Unmarshal(rawManifest, &manifest); err != nil {
		return nil, fmt.Errorf("parse manifest.json: %w", err)
	}
	if len(manifest.Files) == 0 {
		return nil, fmt.Errorf("empty migration manifest")
	}
	seen := make(map[string]struct{}, len(manifest.Files))
	for _, name := range manifest.Files {
		if _, dup := seen[name]; dup {
			return nil, fmt.Errorf("duplicate migration in manifest: %s", name)
		}
		seen[name] = struct{}{}
	}

	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("list migration directory: %w", err)
	}
	var actual []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".sql") {
			actual = append(actual, entry.Name())
		}
	}
	sort.Strings(actual)
	if len(actual) != len(manifest.Files) {
		return nil, fmt.Errorf("missing, unordered or unowned SQL migration (manifest=%d, files=%d)", len(manifest.Files), len(actual))
	}
	for i := range actual {
		if actual[i] != manifest.Files[i] {
			return nil, fmt.Errorf("missing, unordered or unowned SQL migration (expected %s, got %s)", manifest.Files[i], actual[i])
		}
	}

	out := make([]Migration, 0, len(manifest.Files))
	for i, name := range manifest.Files {
		namePattern := regexp.MustCompile(fmt.Sprintf(`^%04d_[a-z_]+\.sql$`, i+1))
		if !namePattern.MatchString(name) {
			return nil, fmt.Errorf("invalid migration sequence/name: %s", name)
		}
		rawSQL, err := fs.ReadFile(fsys, name)
		if err != nil {
			return nil, fmt.Errorf("read migration %s: %w", name, err)
		}
		sqlText := string(rawSQL)
		if strings.TrimSpace(sqlText) == "" ||
			forbiddenTxControlRe.MatchString(sqlText) ||
			forbiddenPsqlCmdRe.MatchString(sqlText) {
			return nil, fmt.Errorf("empty migration or forbidden transaction/psql control in %s", name)
		}
		sum := sha256.Sum256(rawSQL)
		out = append(out, Migration{
			Version:  i + 1,
			Name:     name,
			SQL:      sqlText,
			Checksum: hex.EncodeToString(sum[:]),
		})
	}
	return out, nil
}

// Check inspects public.schema_migrations in read-only mode and validates that
// all applied migrations form an exact, unmodified prefix of expected.
func Check(ctx context.Context, pool *pgxpool.Pool, expected []Migration) (Status, error) {
	status := Status{ExpectedCount: len(expected)}
	var exists bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('public.schema_migrations') IS NOT NULL`).Scan(&exists); err != nil {
		return status, fmt.Errorf("check schema_migrations existence: %w", err)
	}
	if !exists {
		status.Pending = append([]Migration(nil), expected...)
		return status, nil
	}
	status.Initialized = true

	applied, err := readApplied(ctx, pool)
	if err != nil {
		return status, err
	}
	if err := validateHistory(applied, expected); err != nil {
		return status, err
	}
	status.Applied = applied
	status.AppliedCount = len(applied)
	if len(applied) < len(expected) {
		status.Pending = append([]Migration(nil), expected[len(applied):]...)
	}
	return status, nil
}

// Verify ensures the database schema is initialized and exactly matches the
// expected migration set. If not, it returns an actionable error.
func Verify(ctx context.Context, pool *pgxpool.Pool, expected []Migration) error {
	status, err := Check(ctx, pool, expected)
	if err != nil {
		return err
	}
	if !status.Initialized {
		return fmt.Errorf(`database schema is not initialized (missing public.schema_migrations); run "docfabric-server migrate" before starting`)
	}
	if len(status.Pending) > 0 {
		return fmt.Errorf(`database schema is out of date (%d/%d migrations applied, next pending: %s); run "docfabric-server migrate" to upgrade`,
			status.AppliedCount, status.ExpectedCount, status.Pending[0].Name)
	}
	return nil
}

// Apply executes all pending migrations in a single advisory-locked transaction.
func Apply(ctx context.Context, pool *pgxpool.Pool, expected []Migration) ([]AppliedMigration, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin migration transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, "SET LOCAL search_path = public, pg_catalog"); err != nil {
		return nil, fmt.Errorf("set search_path: %w", err)
	}
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1, $2)", migrationAdvisoryLockKey1, migrationAdvisoryLockKey2); err != nil {
		return nil, fmt.Errorf("acquire migration advisory lock: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS public.schema_migrations (
			version integer PRIMARY KEY,
			name text NOT NULL UNIQUE,
			checksum text NOT NULL,
			applied_at timestamptz NOT NULL DEFAULT now()
		)`); err != nil {
		return nil, fmt.Errorf("ensure schema_migrations table: %w", err)
	}

	applied, err := readApplied(ctx, tx)
	if err != nil {
		return nil, err
	}
	if err := validateHistory(applied, expected); err != nil {
		return nil, err
	}

	for _, m := range expected[len(applied):] {
		// Use PostgreSQL's simple query protocol so multi-statement DDL scripts
		// (functions, triggers, tables, seed rows) run identically to psql.
		results := tx.Conn().PgConn().Exec(ctx, m.SQL)
		if _, err := results.ReadAll(); err != nil {
			return nil, fmt.Errorf("apply migration %s: %w", m.Name, err)
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO public.schema_migrations(version, name, checksum) VALUES ($1, $2, $3)`,
			m.Version, m.Name, m.Checksum,
		); err != nil {
			return nil, fmt.Errorf("record migration %s: %w", m.Name, err)
		}
	}

	finalApplied, err := readApplied(ctx, tx)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit migration transaction: %w", err)
	}
	return finalApplied, nil
}

// EnsureAppRole idempotently creates the least-privilege application role (if
// missing) and grants DML privileges on existing and future public tables and
// sequences, mirroring deploy/postgres/init/01-app-role.sh for sourceless and
// managed PostgreSQL deployments.
func EnsureAppRole(ctx context.Context, pool *pgxpool.Pool, appUser, appPassword string) error {
	appUser = strings.TrimSpace(appUser)
	if !validSQLIdentifierRe.MatchString(appUser) {
		return fmt.Errorf("invalid app role name %q: must match [A-Za-z_][A-Za-z0-9_]*", appUser)
	}
	if appPassword == "" {
		return fmt.Errorf("app role password must not be empty")
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin role setup transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1, $2)", migrationAdvisoryLockKey1, roleAdvisoryLockKey2); err != nil {
		return fmt.Errorf("acquire role setup lock: %w", err)
	}

	var currentUser, currentDB string
	if err := tx.QueryRow(ctx, "SELECT current_user, current_database()").Scan(&currentUser, &currentDB); err != nil {
		return fmt.Errorf("inspect current database role: %w", err)
	}
	if appUser == currentUser {
		if err := tx.Commit(ctx); err != nil {
			return fmt.Errorf("commit role setup: %w", err)
		}
		return nil
	}

	var exists bool
	if err := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1)", appUser).Scan(&exists); err != nil {
		return fmt.Errorf("check role %s: %w", appUser, err)
	}

	roleIdent := pgx.Identifier{appUser}.Sanitize()
	dbIdent := pgx.Identifier{currentDB}.Sanitize()
	ownerIdent := pgx.Identifier{currentUser}.Sanitize()
	quotedPass := quoteLiteral(appPassword)

	if !exists {
		if _, err := tx.Exec(ctx, fmt.Sprintf("CREATE ROLE %s LOGIN PASSWORD %s", roleIdent, quotedPass)); err != nil {
			return fmt.Errorf("create role %s: %w", appUser, err)
		}
	}

	statements := []string{
		fmt.Sprintf("GRANT CONNECT ON DATABASE %s TO %s", dbIdent, roleIdent),
		fmt.Sprintf("GRANT USAGE ON SCHEMA public TO %s", roleIdent),
		fmt.Sprintf("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %s", roleIdent),
		fmt.Sprintf("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %s", roleIdent),
		fmt.Sprintf("ALTER DEFAULT PRIVILEGES FOR ROLE %s IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %s", ownerIdent, roleIdent),
		fmt.Sprintf("ALTER DEFAULT PRIVILEGES FOR ROLE %s IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %s", ownerIdent, roleIdent),
	}
	for _, stmt := range statements {
		if _, err := tx.Exec(ctx, stmt); err != nil {
			return fmt.Errorf("grant privileges to %s: %w", appUser, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit role setup: %w", err)
	}
	return nil
}

type rowQuerier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func readApplied(ctx context.Context, q rowQuerier) ([]AppliedMigration, error) {
	rows, err := q.Query(ctx, `SELECT version, name, checksum FROM public.schema_migrations ORDER BY version`)
	if err != nil {
		return nil, fmt.Errorf("read schema_migrations: %w", err)
	}
	defer rows.Close()

	var applied []AppliedMigration
	for rows.Next() {
		var row AppliedMigration
		if err := rows.Scan(&row.Version, &row.Name, &row.Checksum); err != nil {
			return nil, fmt.Errorf("scan schema_migrations: %w", err)
		}
		applied = append(applied, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate schema_migrations: %w", err)
	}
	return applied, nil
}

func validateHistory(applied []AppliedMigration, expected []Migration) error {
	for i, row := range applied {
		if row.Version != i+1 || row.Version < 1 || row.Version > len(expected) {
			return fmt.Errorf("migration history mismatch (unknown or non-prefix version %d at position %d)", row.Version, i+1)
		}
		exp := expected[row.Version-1]
		if row.Name != exp.Name || row.Checksum != exp.Checksum {
			return fmt.Errorf("migration history mismatch at version %d (db=%s/%s, expected=%s/%s)",
				row.Version, row.Name, row.Checksum, exp.Name, exp.Checksum)
		}
	}
	return nil
}

func quoteLiteral(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}
