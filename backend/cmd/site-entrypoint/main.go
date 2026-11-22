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
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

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
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		fail("connect database: " + err.Error())
	}
	defer pool.Close()
	if *list {
		rows, err := pool.Query(ctx, `
			SELECT id,site_id,runtime_id,kind,scheme,host,base_path,COALESCE(renderer_url,''),priority,verified,is_primary,state,created_at,verified_at,revoked_at
			FROM site_entrypoints ORDER BY site_id,is_primary DESC,priority DESC,host,base_path`)
		if err != nil {
			fail("list entrypoints: " + err.Error())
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
				fail(err.Error())
			}
			items = append(items, map[string]any{
				"id": id, "siteId": siteID, "runtimeId": rtID, "kind": entryKind, "scheme": entryScheme,
				"host": entryHost, "basePath": entryPath, "rendererUrl": renderer, "priority": prio,
				"verified": verified, "isPrimary": isPrimary, "state": state,
				"createdAt": createdAt, "verifiedAt": verifiedAt, "revokedAt": revokedAt,
			})
		}
		output(map[string]any{"entrypoints": items})
		return
	}
	if *revoke != "" {
		tag, err := pool.Exec(ctx, `UPDATE site_entrypoints SET state='revoked',is_primary=false,revoked_at=clock_timestamp(),metadata_version=$2 WHERE id=$1 AND state='active'`, *revoke, token())
		if err != nil {
			fail("revoke entrypoint: " + err.Error())
		}
		if tag.RowsAffected() != 1 {
			fail("entrypoint is not active or does not exist")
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
	hostValue := strings.ToLower(strings.TrimSuffix(*host, "."))
	pathValue := strings.TrimSuffix(*basePath, "/")
	if pathValue != "" && !strings.HasPrefix(pathValue, "/") {
		fail("--base-path must start with /")
	}
	var siteProject string
	if err := pool.QueryRow(ctx, `SELECT project_id FROM sites WHERE id=$1`, *site).Scan(&siteProject); err != nil {
		fail("site not found: " + err.Error())
	}
	var rtPtr *string
	if strings.TrimSpace(*runtimeID) != "" {
		rt := strings.TrimSpace(*runtimeID)
		rtPtr = &rt
	}
	var rendererPtr *string
	if strings.TrimSpace(*rendererURL) != "" {
		rURL := strings.TrimSpace(*rendererURL)
		rendererPtr = &rURL
	}
	if *primary {
		if _, err := pool.Exec(ctx, `UPDATE site_entrypoints SET is_primary=false,metadata_version=$2 WHERE site_id=$1 AND state='active' AND is_primary=true`, *site, token()); err != nil {
			fail("clear previous primary: " + err.Error())
		}
	}
	id := "ept_" + token()
	var query string
	if *verify {
		query = `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,verified_at,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,clock_timestamp(),$11)`
	} else {
		query = `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,false,false,$10)`
	}
	var execErr error
	if *verify {
		_, execErr = pool.Exec(ctx, query, id, *site, rtPtr, *kind, *scheme, hostValue, pathValue, rendererPtr, *priority, *primary, token())
	} else {
		_, execErr = pool.Exec(ctx, query, id, *site, rtPtr, *kind, *scheme, hostValue, pathValue, rendererPtr, *priority, token())
	}
	if execErr != nil {
		fail("register entrypoint: " + execErr.Error())
	}
	output(map[string]any{
		"entrypointId": id, "siteId": *site, "runtimeId": rtPtr, "kind": *kind, "scheme": *scheme,
		"host": hostValue, "basePath": pathValue, "verified": *verify, "isPrimary": *primary, "projectId": siteProject,
	})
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
