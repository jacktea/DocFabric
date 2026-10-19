// identity-bootstrap is a trusted operator command, never an HTTP registration
// endpoint. The raw bearer credential is printed only after a successful commit.
package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "identity bootstrap failed:", err)
		os.Exit(1)
	}
}
func run() error {
	user := flag.String("user-id", "", "Explicit user identity")
	org := flag.String("organization-id", "", "Explicit organization identity")
	display := flag.String("display-name", "", "Initial user name")
	name := flag.String("organization-name", "", "Initial organization name")
	lifetime := flag.Duration("expires-in", 24*time.Hour, "Credential validity")
	flag.Parse()
	valid := regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	if !valid.MatchString(*user) || !valid.MatchString(*org) || *display == "" || *name == "" || *lifetime <= 0 {
		return fmt.Errorf("require valid user-id, organization-id, display-name, organization-name and positive expires-in")
	}
	if os.Getenv("PGDATABASE") == "" {
		return fmt.Errorf("PGDATABASE must explicitly name the target database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		return err
	}
	defer pool.Close()
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var secret [32]byte
	if _, err = rand.Read(secret[:]); err != nil {
		return err
	}
	token := base64.RawURLEncoding.EncodeToString(secret[:])
	hash := sha256.Sum256([]byte(token))
	expires := time.Now().UTC().Add(*lifetime)
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{"INSERT INTO users(id,display_name) VALUES($1,$2) ON CONFLICT(id) DO NOTHING", []any{*user, *display}},
		{"INSERT INTO organizations(id,name) VALUES($1,$2) ON CONFLICT(id) DO NOTHING", []any{*org, *name}},
		{"INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator') ON CONFLICT DO NOTHING", []any{*org, *user}},
		{"INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,$3)", []any{hex.EncodeToString(hash[:]), *user, expires}},
	} {
		if _, err = tx.Exec(ctx, q.sql, q.args...); err != nil {
			return err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"principalId": *user, "organizationId": *org, "bearerToken": token, "expiresAt": expires})
}
