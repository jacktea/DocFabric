// Container-facing helper commands (P3-T029 / ADR-054 + sourceless runtime ops).
//
// The published server image is distroless and therefore has no shell, curl
// or wget. Subcommands keep the image self-sufficient without adding any
// management surface to the HTTP API:
//
//	docfabric-server gen-secret            # print a fresh renderer secret
//	docfabric-server healthcheck [URL]     # compose health probe for /readyz
//	docfabric-server migrate [flags]       # apply or verify embedded SQL migrations
//	docfabric-server bootstrap-admin ...   # create/repair initial org admin
package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/bootstrap"
	"github.com/jacktea/DocFabric/backend/internal/migrate"
)

// RendererSecretBytes is the entropy behind gen-secret: 32 random bytes become
// 64 hex characters, comfortably inside the 16..256 bound enforced by
// DOCFABRIC_RENDERER_SECRET on both the Core and the renderer.
const RendererSecretBytes = 32

// DefaultHealthcheckURL probes the container's own readiness endpoint. The
// default listen address is 127.0.0.1:8080 outside containers; the compose
// service always passes its explicit URL.
const DefaultHealthcheckURL = "http://127.0.0.1:8080/readyz"

const healthcheckTimeout = 3 * time.Second

// GenerateRendererSecret returns RendererSecretBytes of hex-encoded entropy.
func GenerateRendererSecret() (string, error) {
	buf := make([]byte, RendererSecretBytes)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", fmt.Errorf("read random bytes: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

// GenSecretCommand prints one generated secret to stdout and returns the
// process exit code. The value is never written to logs or disk.
func GenSecretCommand() int {
	secret, err := GenerateRendererSecret()
	if err != nil {
		fmt.Fprintf(os.Stderr, "gen-secret: %v\n", err)
		return 1
	}
	fmt.Println(secret)
	return 0
}

// HealthcheckCommand GETs the readiness probe URL and returns 0 for any 2xx
// response. Readiness semantics stay with /readyz; this command only adapts
// them to an exec probe inside a shell-less image.
func HealthcheckCommand(args []string) int {
	target := DefaultHealthcheckURL
	if len(args) > 0 && strings.TrimSpace(args[0]) != "" {
		target = strings.TrimSpace(args[0])
	}
	client := &http.Client{Timeout: healthcheckTimeout}
	if err := probeReadiness(client, target); err != nil {
		fmt.Fprintf(os.Stderr, "healthcheck: %v\n", err)
		return 1
	}
	return 0
}

// probeReadiness performs the actual GET so the command stays testable
// without swapping os.Stderr.
func probeReadiness(client *http.Client, target string) error {
	response, err := client.Get(target)
	if err != nil {
		return fmt.Errorf("%s: %w", target, err)
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("%s returned HTTP %d", target, response.StatusCode)
	}
	return nil
}

// MigrateCommand applies or checks the embedded PostgreSQL migrations using
// standard libpq environment variables (PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE).
func MigrateCommand(args []string) int {
	if err := runMigrateCommand(args, os.LookupEnv, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "migrate: %v\n", err)
		return 1
	}
	return 0
}

func runMigrateCommand(args []string, getenv func(string) (string, bool), stdout io.Writer) error {
	fs := flag.NewFlagSet("migrate", flag.ContinueOnError)
	checkOnly := fs.Bool("check", false, "Verify schema migrations without applying changes")
	ensureAppRole := fs.Bool("ensure-app-role", false, "Idempotently create least-privilege application role and DML grants")
	appUser := fs.String("app-user", "", "Application role name (defaults to POSTGRES_APP_USER)")
	appPassword := fs.String("app-password", "", "Application role password (defaults to POSTGRES_APP_PASSWORD)")
	timeout := fs.Duration("timeout", 2*time.Minute, "Overall migration timeout")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *timeout <= 0 {
		return fmt.Errorf("timeout must be positive")
	}
	if *checkOnly && *ensureAppRole {
		return fmt.Errorf("--check cannot be combined with --ensure-app-role")
	}
	dbName, _ := getenv("PGDATABASE")
	if strings.TrimSpace(dbName) == "" {
		return fmt.Errorf("PGDATABASE must explicitly name the target database")
	}

	migrations, err := migrate.LoadEmbedded()
	if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), *timeout)
	defer cancel()

	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		return fmt.Errorf("parse libpq configuration: %w", err)
	}
	poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-migrate"
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return fmt.Errorf("create database pool: %w", err)
	}
	defer pool.Close()

	if err := pool.Ping(ctx); err != nil {
		return fmt.Errorf("connect to PostgreSQL database %s: %w", dbName, err)
	}

	if *checkOnly {
		if err := migrate.Verify(ctx, pool, migrations); err != nil {
			return err
		}
		latest := migrations[len(migrations)-1]
		return json.NewEncoder(stdout).Encode(map[string]any{
			"status":        "up_to_date",
			"appliedCount":  len(migrations),
			"expectedCount": len(migrations),
			"latestVersion": latest.Version,
			"latestName":    latest.Name,
		})
	}

	applied, err := migrate.Apply(ctx, pool, migrations)
	if err != nil {
		return err
	}
	if *ensureAppRole {
		roleUser := strings.TrimSpace(*appUser)
		if roleUser == "" {
			roleUser, _ = getenv("POSTGRES_APP_USER")
		}
		rolePass := *appPassword
		if rolePass == "" {
			rolePass, _ = getenv("POSTGRES_APP_PASSWORD")
		}
		if err := migrate.EnsureAppRole(ctx, pool, roleUser, rolePass); err != nil {
			return err
		}
	}
	latest := applied[len(applied)-1]
	return json.NewEncoder(stdout).Encode(map[string]any{
		"status":        "migrated",
		"appliedCount":  len(applied),
		"latestVersion": latest.Version,
		"latestName":    latest.Name,
		"appRoleReady":  *ensureAppRole,
	})
}

// BootstrapAdminCommand runs the trusted initial organization administrator
// bootstrap inside the server binary so sourceless deployments do not require Go.
func BootstrapAdminCommand(args []string) int {
	if err := bootstrap.Run(args, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "bootstrap-admin: %v\n", err)
		return 1
	}
	return 0
}
