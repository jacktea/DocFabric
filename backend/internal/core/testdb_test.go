package core

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	templateCloneMu     sync.Mutex
	lazyTemplateOnce    sync.Once
	lazyTemplateDB      string
	lazyTemplateErr     error
	lazyTemplateCreated bool
	isolatedDBSeq       atomic.Uint64
)

func TestMain(m *testing.M) {
	code := m.Run()
	if lazyTemplateCreated && lazyTemplateDB != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		if cfg, err := pgxpool.ParseConfig(""); err == nil {
			cfg.ConnConfig.Database = "postgres"
			if conn, err := pgx.ConnectConfig(ctx, cfg.ConnConfig); err == nil {
				_, _ = conn.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{lazyTemplateDB}.Sanitize()+" WITH (FORCE)")
				_ = conn.Close(ctx)
			}
		}
		cancel()
	}
	os.Exit(code)
}

func ensureCoreTemplateDB(t *testing.T) string {
	t.Helper()
	if tpl := strings.TrimSpace(os.Getenv("DOCFABRIC_PG_TEMPLATE_DB")); tpl != "" {
		return tpl
	}
	lazyTemplateOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()

		cfg, err := pgxpool.ParseConfig("")
		if err != nil {
			lazyTemplateErr = fmt.Errorf("parse pgx config: %w", err)
			return
		}
		tplName := fmt.Sprintf("docfabric_core_tpl_%d", os.Getpid())

		adminCfg := cfg.ConnConfig.Copy()
		adminCfg.Database = "postgres"
		adminConn, err := pgx.ConnectConfig(ctx, adminCfg)
		if err != nil {
			lazyTemplateErr = fmt.Errorf("connect postgres admin db: %w", err)
			return
		}
		if _, err := adminConn.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{tplName}.Sanitize()+" WITH (FORCE)"); err != nil {
			_ = adminConn.Close(ctx)
			lazyTemplateErr = fmt.Errorf("drop stale template db %s: %w", tplName, err)
			return
		}
		if _, err := adminConn.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{tplName}.Sanitize()); err != nil {
			_ = adminConn.Close(ctx)
			lazyTemplateErr = fmt.Errorf("create template db %s: %w", tplName, err)
			return
		}
		_ = adminConn.Close(ctx)

		tplCfg := cfg.ConnConfig.Copy()
		tplCfg.Database = tplName
		tplConn, err := pgx.ConnectConfig(ctx, tplCfg)
		if err != nil {
			lazyTemplateErr = fmt.Errorf("connect template db %s: %w", tplName, err)
			return
		}

		manifestBytes, err := os.ReadFile(filepath.Join("..", "..", "migrations", "manifest.json"))
		if err != nil {
			_ = tplConn.Close(ctx)
			lazyTemplateErr = fmt.Errorf("read migrations manifest: %w", err)
			return
		}
		var manifest struct {
			Files []string `json:"files"`
		}
		if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
			_ = tplConn.Close(ctx)
			lazyTemplateErr = fmt.Errorf("parse migrations manifest: %w", err)
			return
		}

		tx, err := tplConn.Begin(ctx)
		if err != nil {
			_ = tplConn.Close(ctx)
			lazyTemplateErr = fmt.Errorf("begin migration tx: %w", err)
			return
		}
		if _, err := tx.Exec(ctx, "SET LOCAL search_path = public, pg_catalog"); err != nil {
			_ = tx.Rollback(ctx)
			_ = tplConn.Close(ctx)
			lazyTemplateErr = fmt.Errorf("set search_path: %w", err)
			return
		}
		for _, file := range manifest.Files {
			sqlBytes, readErr := os.ReadFile(filepath.Join("..", "..", "migrations", file))
			if readErr != nil {
				_ = tx.Rollback(ctx)
				_ = tplConn.Close(ctx)
				lazyTemplateErr = fmt.Errorf("read migration %s: %w", file, readErr)
				return
			}
			if _, execErr := tx.Exec(ctx, string(sqlBytes)); execErr != nil {
				_ = tx.Rollback(ctx)
				_ = tplConn.Close(ctx)
				lazyTemplateErr = fmt.Errorf("apply migration %s: %w", file, execErr)
				return
			}
		}
		if err := tx.Commit(ctx); err != nil {
			_ = tplConn.Close(ctx)
			lazyTemplateErr = fmt.Errorf("commit template migrations: %w", err)
			return
		}
		_ = tplConn.Close(ctx)

		lazyTemplateDB = tplName
		lazyTemplateCreated = true
	})
	if lazyTemplateErr != nil {
		t.Fatalf("initialize lazy core template database: %v", lazyTemplateErr)
	}
	return lazyTemplateDB
}

func cloneCoreTemplateDB(ctx context.Context, baseCfg *pgxpool.Config, templateDB, dbName string) error {
	templateCloneMu.Lock()
	defer templateCloneMu.Unlock()

	adminCfg := baseCfg.ConnConfig.Copy()
	adminCfg.Database = "postgres"
	adminConn, err := pgx.ConnectConfig(ctx, adminCfg)
	if err != nil {
		return fmt.Errorf("connect postgres to clone %s: %w", dbName, err)
	}
	defer adminConn.Close(ctx)

	stmt := fmt.Sprintf("CREATE DATABASE %s TEMPLATE %s",
		pgx.Identifier{dbName}.Sanitize(),
		pgx.Identifier{templateDB}.Sanitize(),
	)
	if _, err := adminConn.Exec(ctx, stmt); err != nil {
		return fmt.Errorf("clone template %s -> %s: %w", templateDB, dbName, err)
	}
	return nil
}

// openIsolatedCoreDB clones the schema-only template database into an isolated
// PostgreSQL database for the calling test so package core tests can run with
// t.Parallel() without sharing tables or needing z_-prefixed serial files.
func openIsolatedCoreDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" && strings.TrimSpace(os.Getenv("DOCFABRIC_PG_TEMPLATE_DB")) == "" {
		t.Skip("set DOCFABRIC_CORE_INTEGRATION=1 or DOCFABRIC_PG_TEMPLATE_DB to run real PostgreSQL core tests")
	}

	templateDB := ensureCoreTemplateDB(t)
	cfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatalf("parse pgxpool config: %v", err)
	}
	seq := isolatedDBSeq.Add(1)
	dbName := fmt.Sprintf("docfabric_core_iso_%d_%d", os.Getpid(), seq)

	cloneCtx, cloneCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cloneCancel()
	if err := cloneCoreTemplateDB(cloneCtx, cfg, templateDB, dbName); err != nil {
		t.Fatalf("%v", err)
	}

	poolCfg := cfg.Copy()
	poolCfg.ConnConfig.Database = dbName
	poolCfg.MaxConns = 8
	pool, err := pgxpool.NewWithConfig(context.Background(), poolCfg)
	if err != nil {
		dropIsolatedCoreDB(cfg, dbName)
		t.Fatalf("open isolated pool %s: %v", dbName, err)
	}

	t.Cleanup(func() {
		pool.Close()
		dropIsolatedCoreDB(cfg, dbName)
	})
	return pool
}

func dropIsolatedCoreDB(baseCfg *pgxpool.Config, dbName string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	adminCfg := baseCfg.ConnConfig.Copy()
	adminCfg.Database = "postgres"
	adminConn, err := pgx.ConnectConfig(ctx, adminCfg)
	if err != nil {
		return
	}
	defer adminConn.Close(ctx)
	_, _ = adminConn.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{dbName}.Sanitize()+" WITH (FORCE)")
}
