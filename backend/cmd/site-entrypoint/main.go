// Command site-entrypoint is the trusted operator surface for the P3-T018 /
// P3-T020 managed Reader entrypoints. Domain purchase, DNS, TLS and deployment
// remain outside the product; this command only records or revokes an origin
// and managed prefix for one Site.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// entrypointOperationTimeout bounds one operator invocation, including the
// database connection attempt, so a stuck pool or lock cannot hang the CLI.
const entrypointOperationTimeout = 30 * time.Second

type registerOptions struct {
	SiteID      string
	Host        string
	BasePath    string
	RendererURL string
	RuntimeID   string
	Kind        string
	Scheme      string
	Primary     bool
	Priority    int
	Verify      bool
}

func main() {
	var (
		site        = flag.String("site-id", "", "Site id")
		host        = flag.String("host", "", "verified host, optionally with port")
		basePath    = flag.String("base-path", "", "managed prefix, e.g. /docs")
		rendererURL = flag.String("renderer-url", "", "internal renderer origin serving verified pages")
		runtimeID   = flag.String("runtime-id", "", "optional SiteRuntime id (rt_...)")
		kind        = flag.String("kind", "custom_domain", "entrypoint kind: managed_default, custom_domain or external")
		scheme      = flag.String("scheme", "https", "entrypoint scheme: http or https")
		primary     = flag.Bool("primary", false, "mark as primary entrypoint for the Site")
		priority    = flag.Int("priority", 0, "higher priority wins when several entrypoints are active")
		verify      = flag.Bool("verify", false, "mark the origin verified")
		revoke      = flag.String("revoke", "", "entrypoint id to revoke")
		list        = flag.Bool("list", false, "list registered entrypoints")
	)
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), entrypointOperationTimeout)
	defer cancel()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		fail("connect database: " + err.Error())
	}
	defer pool.Close()
	if *list {
		items, err := listEntrypoints(ctx, pool)
		if err != nil {
			fail("list entrypoints: " + err.Error())
		}
		output(map[string]any{"entrypoints": items})
		return
	}
	if *revoke != "" {
		if err := revokeEntrypoint(ctx, pool, *revoke); err != nil {
			fail(err.Error())
		}
		output(map[string]any{"revoked": *revoke})
		return
	}
	if *site == "" || *host == "" || (*rendererURL == "" && *runtimeID == "" && *kind != "external") {
		fail("--site-id, --host and (--renderer-url or --runtime-id) are required for registration")
	}
	if *primary && !*verify {
		fail("--primary requires --verify")
	}
	result, err := registerEntrypoint(ctx, pool, registerOptions{
		SiteID:      *site,
		Host:        *host,
		BasePath:    *basePath,
		RendererURL: *rendererURL,
		RuntimeID:   *runtimeID,
		Kind:        *kind,
		Scheme:      *scheme,
		Primary:     *primary,
		Priority:    *priority,
		Verify:      *verify,
	})
	if err != nil {
		fail(err.Error())
	}
	output(result)
}

// registerEntrypoint records one entrypoint. When Primary is set, clearing the
// previous primary and inserting the new one run in a single database
// transaction: an insert failure leaves the previous primary untouched instead
// of leaving the Site permanently without a primary entrypoint.
func registerEntrypoint(ctx context.Context, pool *pgxpool.Pool, opt registerOptions) (map[string]any, error) {
	hostValue := strings.ToLower(strings.TrimSuffix(opt.Host, "."))
	pathValue := strings.TrimSuffix(opt.BasePath, "/")
	if pathValue != "" && !strings.HasPrefix(pathValue, "/") {
		return nil, errors.New("--base-path must start with /")
	}
	var siteProject string
	if err := pool.QueryRow(ctx, `SELECT project_id FROM sites WHERE id=$1`, opt.SiteID).Scan(&siteProject); err != nil {
		return nil, fmt.Errorf("site not found: %w", err)
	}
	var rtPtr *string
	if strings.TrimSpace(opt.RuntimeID) != "" {
		rt := strings.TrimSpace(opt.RuntimeID)
		rtPtr = &rt
	}
	var rendererPtr *string
	if strings.TrimSpace(opt.RendererURL) != "" {
		rURL := strings.TrimSpace(opt.RendererURL)
		rendererPtr = &rURL
	}
	id := "ept_" + token()
	insertQuery := `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,verified_at,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,clock_timestamp(),$11)`
	insertArgs := []any{id, opt.SiteID, rtPtr, opt.Kind, opt.Scheme, hostValue, pathValue, rendererPtr, opt.Priority, opt.Primary, token()}
	if !opt.Verify {
		insertQuery = `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,false,false,$10)`
		insertArgs = []any{id, opt.SiteID, rtPtr, opt.Kind, opt.Scheme, hostValue, pathValue, rendererPtr, opt.Priority, token()}
	}

	if opt.Primary {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return nil, fmt.Errorf("begin primary entrypoint transaction: %w", err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err = tx.Exec(ctx, `UPDATE site_entrypoints SET is_primary=false,metadata_version=$2 WHERE site_id=$1 AND state='active' AND is_primary=true`, opt.SiteID, token()); err != nil {
			return nil, fmt.Errorf("clear previous primary: %w", err)
		}
		if _, err = tx.Exec(ctx, insertQuery, insertArgs...); err != nil {
			return nil, fmt.Errorf("register entrypoint: %w", err)
		}
		if err = tx.Commit(ctx); err != nil {
			return nil, fmt.Errorf("commit primary entrypoint: %w", err)
		}
	} else if _, err := pool.Exec(ctx, insertQuery, insertArgs...); err != nil {
		return nil, fmt.Errorf("register entrypoint: %w", err)
	}

	return map[string]any{
		"entrypointId": id, "siteId": opt.SiteID, "runtimeId": rtPtr, "kind": opt.Kind, "scheme": opt.Scheme,
		"host": hostValue, "basePath": pathValue, "verified": opt.Verify, "isPrimary": opt.Primary, "projectId": siteProject,
	}, nil
}

func listEntrypoints(ctx context.Context, pool *pgxpool.Pool) ([]map[string]any, error) {
	rows, err := pool.Query(ctx, `
				SELECT id,site_id,runtime_id,kind,scheme,host,base_path,COALESCE(renderer_url,''),priority,verified,is_primary,state,created_at,verified_at,revoked_at
				FROM site_entrypoints ORDER BY site_id,is_primary DESC,priority DESC,host,base_path`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, siteID, entryKind, entryScheme, entryHost, entryPath, renderer, state string
		var rtID *string
		var prio int
		var verified, isPrimary bool
		var createdAt, verifiedAt, revokedAt any
		if err := rows.Scan(&id, &siteID, &rtID, &entryKind, &entryScheme, &entryHost, &entryPath, &renderer, &prio, &verified, &isPrimary, &state, &createdAt, &verifiedAt, &revokedAt); err != nil {
			return nil, err
		}
		items = append(items, map[string]any{
			"id": id, "siteId": siteID, "runtimeId": rtID, "kind": entryKind, "scheme": entryScheme,
			"host": entryHost, "basePath": entryPath, "rendererUrl": renderer, "priority": prio,
			"verified": verified, "isPrimary": isPrimary, "state": state,
			"createdAt": createdAt, "verifiedAt": verifiedAt, "revokedAt": revokedAt,
		})
	}
	return items, rows.Err()
}

func revokeEntrypoint(ctx context.Context, pool *pgxpool.Pool, entrypointID string) error {
	tag, err := pool.Exec(ctx, `UPDATE site_entrypoints SET state='revoked',is_primary=false,revoked_at=clock_timestamp(),metadata_version=$2 WHERE id=$1 AND state='active'`, entrypointID, token())
	if err != nil {
		return fmt.Errorf("revoke entrypoint: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return errors.New("entrypoint is not active or does not exist")
	}
	return nil
}

func token() string {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		fail("random token: " + err.Error())
	}
	return hex.EncodeToString(value)
}

func fail(message string) {
	fmt.Fprintln(os.Stderr, message)
	os.Exit(1)
}

func output(value any) {
	raw, _ := json.MarshalIndent(value, "", "  ")
	fmt.Println(string(raw))
}
