package worker

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

const (
	opsDefaultTimeout       = 30 * time.Minute
	opsSearchRebuildTimeout = 30 * time.Minute
	opsBackupVerifyTimeout  = 10 * time.Minute
)

// RebuildSearchOptions configures RunRebuildSearch.
type RebuildSearchOptions struct {
	All       bool
	ProjectID string
	SiteID    string
	Chunks    bool
}

// RebuildProjectOutcome summarizes one project's admin search rebuild.
type RebuildProjectOutcome struct {
	ProjectID     string `json:"projectId"`
	Written       int    `json:"written"`
	Deleted       int    `json:"deleted"`
	ChunksWritten int    `json:"chunksWritten,omitempty"`
	ChunksDeleted int    `json:"chunksDeleted,omitempty"`
	ChunksSkipped bool   `json:"chunksSkipped,omitempty"`
}

// RebuildSiteOutcome summarizes one site's reader search rebuild.
type RebuildSiteOutcome struct {
	SiteID        string `json:"siteId"`
	PublicationID string `json:"publicationId,omitempty"`
	Written       int    `json:"written"`
	Deleted       int    `json:"deleted"`
	ChunksWritten int    `json:"chunksWritten,omitempty"`
	ChunksDeleted int    `json:"chunksDeleted,omitempty"`
	ChunksSkipped bool   `json:"chunksSkipped,omitempty"`
}

// RebuildSearchResult summarizes a rebuild-search execution.
type RebuildSearchResult struct {
	OK                  bool                    `json:"ok"`
	Command             string                  `json:"command"`
	Scope               string                  `json:"scope"`
	Chunks              bool                    `json:"chunks"`
	AdminIndex          string                  `json:"adminIndex"`
	ReaderIndex         string                  `json:"readerIndex"`
	Projects            []RebuildProjectOutcome `json:"projects,omitempty"`
	Sites               []RebuildSiteOutcome    `json:"sites,omitempty"`
	PurgedAdminProjects []string                `json:"purgedAdminProjects,omitempty"`
	PurgedReaderSites   []string                `json:"purgedReaderSites,omitempty"`
	TotalAdminWritten   int                     `json:"totalAdminWritten"`
	TotalAdminDeleted   int                     `json:"totalAdminDeleted"`
	TotalReaderWritten  int                     `json:"totalReaderWritten"`
	TotalReaderDeleted  int                     `json:"totalReaderDeleted"`
	TotalChunksWritten  int                     `json:"totalChunksWritten,omitempty"`
	TotalChunksDeleted  int                     `json:"totalChunksDeleted,omitempty"`
}

// RebuildSearchCommand runs `docfabric-worker rebuild-search`.
func RebuildSearchCommand(args []string, getenv func(string) (string, bool), stdout, stderr io.Writer) int {
	jsonMode := hasJSONFlag(args)
	fs := flag.NewFlagSet("rebuild-search", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	allFlag := fs.Bool("all", false, "Rebuild all admin projects and reader sites")
	projectFlag := fs.String("project", "", "Rebuild admin search index for one project ID")
	siteFlag := fs.String("site", "", "Rebuild reader search index for one site ID")
	chunksFlag := fs.Bool("chunks", false, "Also rebuild semantic chunk vector indexes")
	jsonFlag := fs.Bool("json", false, "Emit structured JSON output")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(stdout, "usage: docfabric-worker rebuild-search [--all | --project <id> | --site <id>] [--chunks] [--json]")
			return 0
		}
		return writeOpsError(stdout, stderr, "rebuild-search", jsonMode, 2, err, nil)
	}
	if fs.NArg() > 0 {
		return writeOpsError(stdout, stderr, "rebuild-search", *jsonFlag || jsonMode, 2, fmt.Errorf("unexpected positional argument %q", fs.Arg(0)), nil)
	}

	projectID := strings.TrimSpace(*projectFlag)
	siteID := strings.TrimSpace(*siteFlag)
	selected := 0
	if *allFlag {
		selected++
	}
	if projectID != "" {
		selected++
	}
	if siteID != "" {
		selected++
	}
	if selected != 1 {
		return writeOpsError(stdout, stderr, "rebuild-search", *jsonFlag, 2, errors.New("specify exactly one of --all, --project <id>, or --site <id>"), nil)
	}

	ctx, cancel := context.WithTimeout(context.Background(), opsSearchRebuildTimeout)
	defer cancel()

	pool, err := loadOpsDBPool(ctx, getenv, 4)
	if err != nil {
		return writeOpsError(stdout, stderr, "rebuild-search", *jsonFlag, 1, err, nil)
	}
	defer pool.Close()

	meiliEndpoint, meiliKey, err := loadOpsMeiliConfig(getenv)
	if err != nil {
		return writeOpsError(stdout, stderr, "rebuild-search", *jsonFlag, 1, err, nil)
	}
	engine, err := search.NewMeili(search.MeiliConfig{
		Endpoint: meiliEndpoint,
		APIKey:   meiliKey,
	})
	if err != nil {
		return writeOpsError(stdout, stderr, "rebuild-search", *jsonFlag, 1, err, nil)
	}

	logger := NewLogger("error")
	var chunkCfg ChunkProjectionConfig
	if *chunksFlag {
		chunkCfg, err = loadOpsChunkConfig(getenv, logger)
		if err != nil {
			return writeOpsError(stdout, stderr, "rebuild-search", *jsonFlag, 1, err, nil)
		}
	}

	res, err := RunRebuildSearch(ctx, pool, pool, engine, chunkCfg, RebuildSearchOptions{
		All:       *allFlag,
		ProjectID: projectID,
		SiteID:    siteID,
		Chunks:    *chunksFlag,
	})
	if err != nil {
		return writeOpsError(stdout, stderr, "rebuild-search", *jsonFlag, 1, err, res)
	}
	if *jsonFlag {
		return writeOpsJSON(stdout, stderr, res)
	}
	fmt.Fprintf(stdout, "rebuild-search (%s): projects=%d sites=%d admin_written=%d admin_deleted=%d reader_written=%d reader_deleted=%d\n",
		res.Scope, len(res.Projects), len(res.Sites), res.TotalAdminWritten, res.TotalAdminDeleted, res.TotalReaderWritten, res.TotalReaderDeleted)
	return 0
}

// RunRebuildSearch rebuilds admin and/or reader Meilisearch indexes from PostgreSQL
// truth tables while preserving strict dual-index physical isolation (ADR-005).
func RunRebuildSearch(
	ctx context.Context,
	q search.Queryer,
	chunkPool *pgxpool.Pool,
	engine *search.Meili,
	chunkCfg ChunkProjectionConfig,
	opts RebuildSearchOptions,
) (RebuildSearchResult, error) {
	res := RebuildSearchResult{
		Command:     "rebuild-search",
		Chunks:      opts.Chunks,
		AdminIndex:  search.AdminIndexUID,
		ReaderIndex: search.ReaderIndexUID,
	}
	if q == nil {
		return res, errors.New("database queryer is nil")
	}
	if engine == nil {
		return res, errors.New("meilisearch client is nil")
	}

	reconcileProject := func(projectID string) error {
		written, deleted, err := search.ReconcileProject(ctx, q, engine, projectID)
		if err != nil {
			return fmt.Errorf("reconcile admin project %s: %w", projectID, err)
		}
		outcome := RebuildProjectOutcome{
			ProjectID: projectID,
			Written:   len(written),
			Deleted:   len(deleted),
		}
		res.TotalAdminWritten += len(written)
		res.TotalAdminDeleted += len(deleted)
		if opts.Chunks && chunkPool != nil {
			cw, cd, skipped, chunkErr := ReconcileAdminProjectChunks(ctx, chunkPool, engine, chunkCfg, projectID)
			if chunkErr != nil {
				return fmt.Errorf("reconcile admin chunks for project %s: %w", projectID, chunkErr)
			}
			outcome.ChunksWritten = len(cw)
			outcome.ChunksDeleted = len(cd)
			outcome.ChunksSkipped = skipped
			res.TotalChunksWritten += len(cw)
			res.TotalChunksDeleted += len(cd)
		}
		res.Projects = append(res.Projects, outcome)
		return nil
	}

	reconcileSite := func(siteID string) error {
		pubID, written, deleted, err := search.ReconcileSite(ctx, q, engine, siteID)
		if err != nil {
			return fmt.Errorf("reconcile reader site %s: %w", siteID, err)
		}
		outcome := RebuildSiteOutcome{
			SiteID:        siteID,
			PublicationID: pubID,
			Written:       len(written),
			Deleted:       len(deleted),
		}
		res.TotalReaderWritten += len(written)
		res.TotalReaderDeleted += len(deleted)
		if opts.Chunks && chunkPool != nil {
			_, cw, cd, skipped, chunkErr := ReconcileReaderSiteChunks(ctx, chunkPool, engine, chunkCfg, siteID)
			if chunkErr != nil {
				return fmt.Errorf("reconcile reader chunks for site %s: %w", siteID, chunkErr)
			}
			outcome.ChunksWritten = len(cw)
			outcome.ChunksDeleted = len(cd)
			outcome.ChunksSkipped = skipped
			res.TotalChunksWritten += len(cw)
			res.TotalChunksDeleted += len(cd)
		}
		res.Sites = append(res.Sites, outcome)
		return nil
	}

	switch {
	case opts.ProjectID != "":
		res.Scope = "project"
		var exists bool
		if err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM public.projects WHERE id = $1)`, opts.ProjectID).Scan(&exists); err != nil {
			return res, fmt.Errorf("check project %s: %w", opts.ProjectID, err)
		}
		if !exists {
			return res, fmt.Errorf("project %q not found", opts.ProjectID)
		}
		if err := reconcileProject(opts.ProjectID); err != nil {
			return res, err
		}
	case opts.SiteID != "":
		res.Scope = "site"
		var exists bool
		if err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM public.sites WHERE id = $1)`, opts.SiteID).Scan(&exists); err != nil {
			return res, fmt.Errorf("check site %s: %w", opts.SiteID, err)
		}
		if !exists {
			return res, fmt.Errorf("site %q not found", opts.SiteID)
		}
		if err := reconcileSite(opts.SiteID); err != nil {
			return res, err
		}
	case opts.All:
		res.Scope = "all"
		if err := engine.EnsureAdminIndex(ctx); err != nil {
			return res, fmt.Errorf("ensure admin index: %w", err)
		}
		if err := engine.EnsureReaderIndex(ctx); err != nil {
			return res, fmt.Errorf("ensure reader index: %w", err)
		}

		projectIDs, err := queryIDList(ctx, q, `SELECT id FROM public.projects ORDER BY id`)
		if err != nil {
			return res, fmt.Errorf("list projects: %w", err)
		}
		projectSet := make(map[string]bool, len(projectIDs))
		for _, pid := range projectIDs {
			projectSet[pid] = true
			if err := reconcileProject(pid); err != nil {
				return res, err
			}
		}
		indexedProjects, err := engine.ListAdminIndexedProjectIDs(ctx)
		if err != nil {
			return res, fmt.Errorf("list indexed admin projects: %w", err)
		}
		sort.Strings(indexedProjects)
		for _, pid := range indexedProjects {
			if !projectSet[pid] {
				if err := engine.DeleteAdminProjectFamily(ctx, pid); err != nil {
					return res, fmt.Errorf("purge stale admin project %s: %w", pid, err)
				}
				res.PurgedAdminProjects = append(res.PurgedAdminProjects, pid)
			}
		}

		siteIDs, err := queryIDList(ctx, q, `SELECT id FROM public.sites ORDER BY id`)
		if err != nil {
			return res, fmt.Errorf("list sites: %w", err)
		}
		siteSet := make(map[string]bool, len(siteIDs))
		for _, sid := range siteIDs {
			siteSet[sid] = true
			if err := reconcileSite(sid); err != nil {
				return res, err
			}
		}
		indexedSites, err := engine.ListReaderIndexedSiteIDs(ctx)
		if err != nil {
			return res, fmt.Errorf("list indexed reader sites: %w", err)
		}
		sort.Strings(indexedSites)
		for _, sid := range indexedSites {
			if !siteSet[sid] {
				if err := engine.DeleteReaderSiteFamily(ctx, sid); err != nil {
					return res, fmt.Errorf("purge stale reader site %s: %w", sid, err)
				}
				res.PurgedReaderSites = append(res.PurgedReaderSites, sid)
			}
		}

		if opts.Chunks {
			chunkProjects, err := engine.ListAdminChunkIndexedProjectIDs(ctx)
			if err != nil {
				return res, fmt.Errorf("list indexed admin chunk projects: %w", err)
			}
			for _, pid := range chunkProjects {
				if !projectSet[pid] {
					if err := engine.DeleteAdminChunkProjectFamily(ctx, pid); err != nil {
						return res, fmt.Errorf("purge stale admin chunks for project %s: %w", pid, err)
					}
				}
			}
			chunkSites, err := engine.ListReaderChunkIndexedSiteIDs(ctx)
			if err != nil {
				return res, fmt.Errorf("list indexed reader chunk sites: %w", err)
			}
			for _, sid := range chunkSites {
				if !siteSet[sid] {
					if err := engine.DeleteReaderChunkSiteFamily(ctx, sid); err != nil {
						return res, fmt.Errorf("purge stale reader chunks for site %s: %w", sid, err)
					}
				}
			}
		}
	default:
		return res, errors.New("specify one of --all, --project, or --site")
	}

	res.OK = true
	return res, nil
}

// ObjectBackupCommand runs `docfabric-worker object-backup`.
func ObjectBackupCommand(args []string, getenv func(string) (string, bool), stdout, stderr io.Writer) int {
	jsonMode := hasJSONFlag(args)
	fs := flag.NewFlagSet("object-backup", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	outFlag := fs.String("out", "", "Output backup directory")
	concurrencyFlag := fs.Int("concurrency", defaultOpsConcurrency, "Concurrent object download workers")
	jsonFlag := fs.Bool("json", false, "Emit structured JSON output")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(stdout, "usage: docfabric-worker object-backup --out <dir> [--concurrency N] [--json]")
			return 0
		}
		return writeOpsError(stdout, stderr, "object-backup", jsonMode, 2, err, nil)
	}
	if fs.NArg() > 0 {
		return writeOpsError(stdout, stderr, "object-backup", *jsonFlag || jsonMode, 2, fmt.Errorf("unexpected positional argument %q", fs.Arg(0)), nil)
	}
	concurrency, err := parseConcurrencyFlag(*concurrencyFlag)
	if err != nil {
		return writeOpsError(stdout, stderr, "object-backup", *jsonFlag, 2, err, nil)
	}
	outDir := strings.TrimSpace(*outFlag)
	if outDir == "" {
		return writeOpsError(stdout, stderr, "object-backup", *jsonFlag, 2, errors.New("--out <dir> is required"), nil)
	}

	storeCfg, err := storage.LoadConfig(getenv)
	if err != nil {
		return writeOpsError(stdout, stderr, "object-backup", *jsonFlag, 1, err, nil)
	}
	store := storage.New(storeCfg)
	ctx, cancel := context.WithTimeout(context.Background(), opsDefaultTimeout)
	defer cancel()

	res, err := RunObjectBackup(ctx, store, ObjectBackupOptions{
		OutDir:      outDir,
		Bucket:      storeCfg.Bucket,
		Prefix:      storeCfg.Prefix,
		Concurrency: concurrency,
	})
	if err != nil {
		return writeOpsError(stdout, stderr, "object-backup", *jsonFlag, 1, err, res)
	}
	if *jsonFlag {
		return writeOpsJSON(stdout, stderr, res)
	}
	fmt.Fprintf(stdout, "object-backup: bucket=%s objects=%d bytes=%d manifest=%s\n",
		res.Bucket, res.ObjectCount, res.TotalBytes, res.ManifestPath)
	return 0
}

// ObjectRestoreCommand runs `docfabric-worker object-restore`.
func ObjectRestoreCommand(args []string, getenv func(string) (string, bool), stdout, stderr io.Writer) int {
	jsonMode := hasJSONFlag(args)
	fs := flag.NewFlagSet("object-restore", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	inFlag := fs.String("in", "", "Input backup directory")
	concurrencyFlag := fs.Int("concurrency", defaultOpsConcurrency, "Concurrent object upload workers")
	jsonFlag := fs.Bool("json", false, "Emit structured JSON output")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(stdout, "usage: docfabric-worker object-restore --in <dir> [--concurrency N] [--json]")
			return 0
		}
		return writeOpsError(stdout, stderr, "object-restore", jsonMode, 2, err, nil)
	}
	if fs.NArg() > 0 {
		return writeOpsError(stdout, stderr, "object-restore", *jsonFlag || jsonMode, 2, fmt.Errorf("unexpected positional argument %q", fs.Arg(0)), nil)
	}
	concurrency, err := parseConcurrencyFlag(*concurrencyFlag)
	if err != nil {
		return writeOpsError(stdout, stderr, "object-restore", *jsonFlag, 2, err, nil)
	}
	inDir := strings.TrimSpace(*inFlag)
	if inDir == "" {
		return writeOpsError(stdout, stderr, "object-restore", *jsonFlag, 2, errors.New("--in <dir> is required"), nil)
	}

	storeCfg, err := storage.LoadConfig(getenv)
	if err != nil {
		return writeOpsError(stdout, stderr, "object-restore", *jsonFlag, 1, err, nil)
	}
	client := storage.New(storeCfg)
	ctx, cancel := context.WithTimeout(context.Background(), opsDefaultTimeout)
	defer cancel()

	if err := client.EnsureBucket(ctx); err != nil {
		return writeOpsError(stdout, stderr, "object-restore", *jsonFlag, 1, fmt.Errorf("ensure target bucket: %w", err), nil)
	}
	res, err := RunObjectRestore(ctx, client, ObjectRestoreOptions{
		InDir:       inDir,
		Concurrency: concurrency,
	})
	if err != nil {
		return writeOpsError(stdout, stderr, "object-restore", *jsonFlag, 1, err, res)
	}
	if *jsonFlag {
		return writeOpsJSON(stdout, stderr, res)
	}
	fmt.Fprintf(stdout, "object-restore: verified=%d restored=%d bytes=%d dir=%s\n",
		res.VerifiedCount, res.RestoredCount, res.TotalBytes, res.InDir)
	return 0
}

// BackupVerifyCommand runs `docfabric-worker backup-verify`.
func BackupVerifyCommand(args []string, getenv func(string) (string, bool), stdout, stderr io.Writer) int {
	jsonMode := hasJSONFlag(args)
	fs := flag.NewFlagSet("backup-verify", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dirFlag := fs.String("dir", "", "Backup directory to verify")
	onlineDBFlag := fs.Bool("online-db", false, "Require online PostgreSQL verification (schema_migrations and 5 object tables)")
	offlineFlag := fs.Bool("offline", false, "Force offline-only verification even when PG env variables are present")
	jsonFlag := fs.Bool("json", false, "Emit structured JSON output")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(stdout, "usage: docfabric-worker backup-verify --dir <dir> [--online-db | --offline] [--json]")
			return 0
		}
		return writeOpsError(stdout, stderr, "backup-verify", jsonMode, 2, err, nil)
	}
	if fs.NArg() > 0 {
		return writeOpsError(stdout, stderr, "backup-verify", *jsonFlag || jsonMode, 2, fmt.Errorf("unexpected positional argument %q", fs.Arg(0)), nil)
	}
	if *onlineDBFlag && *offlineFlag {
		return writeOpsError(stdout, stderr, "backup-verify", *jsonFlag, 2, errors.New("--online-db and --offline cannot be combined"), nil)
	}
	dir := strings.TrimSpace(*dirFlag)
	if dir == "" {
		return writeOpsError(stdout, stderr, "backup-verify", *jsonFlag, 2, errors.New("--dir <dir> is required"), nil)
	}

	ctx, cancel := context.WithTimeout(context.Background(), opsBackupVerifyTimeout)
	defer cancel()

	var pool *pgxpool.Pool
	shouldConnectDB := !*offlineFlag && (*onlineDBFlag || hasOpsDBEnv(getenv))
	if shouldConnectDB {
		var err error
		pool, err = loadOpsDBPool(ctx, getenv, 2)
		if err != nil {
			return writeOpsError(stdout, stderr, "backup-verify", *jsonFlag, 1, err, nil)
		}
		defer pool.Close()
	}

	res, err := RunBackupVerify(ctx, pool, BackupVerifyOptions{
		Dir:    dir,
		Online: *onlineDBFlag,
	})
	if err != nil {
		return writeOpsError(stdout, stderr, "backup-verify", *jsonFlag, 1, err, res)
	}
	if *jsonFlag {
		return writeOpsJSON(stdout, stderr, res)
	}
	fmt.Fprintf(stdout, "backup-verify: dir=%s objects=%d verified=%d online_db=%t schema_verified=%t\n",
		res.Dir, res.ObjectCount, res.VerifiedObjects, res.OnlineDBChecked, res.SchemaVerified)
	return 0
}

func queryIDList(ctx context.Context, q search.Queryer, sql string) ([]string, error) {
	rows, err := q.Query(ctx, sql)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func hasOpsDBEnv(getenv func(string) (string, bool)) bool {
	for _, name := range []string{"PGHOST", "PGUSER", "PGDATABASE"} {
		v, ok := getenv(name)
		if !ok || strings.TrimSpace(v) == "" {
			return false
		}
	}
	return true
}

func loadOpsDBPool(ctx context.Context, getenv func(string) (string, bool), maxConns int32) (*pgxpool.Pool, error) {
	_, _, _, _, poolMode, queryExecMode, connectTimeout, err := loadDBEnvSettings(getenv, false)
	if err != nil {
		return nil, err
	}

	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		return nil, fmt.Errorf("parse database environment: %w", err)
	}
	if maxConns < 1 {
		maxConns = 4
	}
	poolConfig.MaxConns = maxConns
	if connectTimeout > 0 {
		poolConfig.ConnConfig.ConnectTimeout = connectTimeout
	}
	poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-worker-ops"
	mode, err := resolveWorkerPGXQueryExecMode(queryExecMode)
	if err != nil {
		return nil, err
	}
	poolConfig.ConnConfig.DefaultQueryExecMode = mode
	if poolMode == DBPoolModeTransaction {
		delete(poolConfig.ConnConfig.RuntimeParams, "statement_timeout")
		delete(poolConfig.ConnConfig.RuntimeParams, "idle_in_transaction_session_timeout")
		delete(poolConfig.ConnConfig.RuntimeParams, "lock_timeout")
	} else {
		poolConfig.ConnConfig.RuntimeParams["statement_timeout"] = "600000"
		poolConfig.ConnConfig.RuntimeParams["lock_timeout"] = "10000"
	}

	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("open database pool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("database health check failed: %w", err)
	}
	return pool, nil
}

func loadOpsMeiliConfig(getenv func(string) (string, bool)) (string, string, error) {
	var missing []string
	endpoint, ok := optionalEnv(getenv, "DOCFABRIC_MEILISEARCH_URL")
	if !ok {
		missing = append(missing, "DOCFABRIC_MEILISEARCH_URL")
	}
	apiKey, ok := optionalEnv(getenv, "DOCFABRIC_MEILISEARCH_API_KEY")
	if !ok {
		missing = append(missing, "DOCFABRIC_MEILISEARCH_API_KEY")
	}
	if len(missing) > 0 {
		return "", "", fmt.Errorf("required search variable(s) unset or empty: %s", strings.Join(missing, ", "))
	}
	return endpoint, apiKey, nil
}

func loadOpsChunkConfig(getenv func(string) (string, bool), logger *slog.Logger) (ChunkProjectionConfig, error) {
	var cfg ChunkProjectionConfig
	if rawKey, ok := optionalEnv(getenv, "DOCFABRIC_OIDC_SECRET_KEY"); ok {
		key, err := ai.ParseSecretKey(rawKey)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_OIDC_SECRET_KEY is invalid: %w", err)
		}
		cfg.SecretKey = key
	}
	aiCfg, err := ai.LoadEnvConfig(getenv)
	if err != nil {
		return cfg, err
	}
	cfg.EnvAI = aiCfg
	cfg.RetryBackoff = DefaultRetryBackoff
	cfg.MaxAttempts = DefaultMaxAttempts
	cfg.PollInterval = DefaultPollInterval
	cfg.Logger = logger
	return cfg, nil
}

func hasJSONFlag(args []string) bool {
	for _, arg := range args {
		if arg == "--json" || arg == "-json" || strings.HasPrefix(arg, "--json=") || strings.HasPrefix(arg, "-json=") {
			return true
		}
	}
	return false
}

func writeOpsJSON(stdout, stderr io.Writer, value any) int {
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(value); err != nil {
		fmt.Fprintf(stderr, "encode json output: %v\n", err)
		return 1
	}
	return 0
}

func writeOpsError(stdout, stderr io.Writer, command string, jsonMode bool, exitCode int, err error, detail any) int {
	if jsonMode {
		payload := map[string]any{
			"ok":      false,
			"command": command,
			"error":   err.Error(),
		}
		if detail != nil {
			if verifyRes, ok := detail.(BackupVerifyResult); ok && len(verifyRes.Failures) > 0 {
				payload["failures"] = verifyRes.Failures
			}
		}
		_ = writeOpsJSON(stdout, stderr, payload)
		return exitCode
	}
	fmt.Fprintf(stderr, "%s: %v\n", command, err)
	return exitCode
}
