// Command site-entrypoint is the trusted operator surface for the P3-T018
// managed Reader entrypoints. Domain purchase, DNS, TLS and deployment remain
// outside the product; this command only records or revokes an already verified
// HTTPS origin and managed prefix for one Site.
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
		rows, err := pool.Query(ctx, `SELECT id,site_id,host,base_path,renderer_url,priority,verified,state,created_at,verified_at,revoked_at FROM site_entrypoints ORDER BY site_id,host,base_path`)
		if err != nil {
			fail("list entrypoints: " + err.Error())
		}
		defer rows.Close()
		items := []map[string]any{}
		for rows.Next() {
			var id, siteID, entryHost, entryPath, renderer, state string
			var priority int
			var verified bool
			var createdAt, verifiedAt, revokedAt any
			if err := rows.Scan(&id, &siteID, &entryHost, &entryPath, &renderer, &priority, &verified, &state, &createdAt, &verifiedAt, &revokedAt); err != nil {
				fail(err.Error())
			}
			items = append(items, map[string]any{
				"id": id, "siteId": siteID, "host": entryHost, "basePath": entryPath,
				"rendererUrl": renderer, "priority": priority, "verified": verified,
				"state": state, "createdAt": createdAt, "verifiedAt": verifiedAt, "revokedAt": revokedAt,
			})
		}
		output(map[string]any{"entrypoints": items})
		return
	}
	if *revoke != "" {
		tag, err := pool.Exec(ctx, `UPDATE site_entrypoints SET state='revoked',revoked_at=clock_timestamp(),metadata_version=$2 WHERE id=$1 AND state='active'`, *revoke, token())
		if err != nil {
			fail("revoke entrypoint: " + err.Error())
		}
		if tag.RowsAffected() != 1 {
			fail("entrypoint is not active or does not exist")
		}
		output(map[string]any{"revoked": *revoke})
		return
	}
	if *site == "" || *host == "" || *rendererURL == "" {
		fail("--site-id, --host and --renderer-url are required for registration")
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
	id := "ept_" + token()
	var query string
	if *verify {
		query = `INSERT INTO site_entrypoints(id,site_id,host,base_path,renderer_url,priority,verified,verified_at,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,true,clock_timestamp(),$7)`
	} else {
		query = `INSERT INTO site_entrypoints(id,site_id,host,base_path,renderer_url,priority,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7)`
	}
	if _, err := pool.Exec(ctx, query, id, *site, hostValue, pathValue, *rendererURL, *priority, token()); err != nil {
		fail("register entrypoint: " + err.Error())
	}
	output(map[string]any{"entrypointId": id, "siteId": *site, "host": hostValue, "basePath": pathValue, "verified": *verify, "projectId": siteProject})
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
