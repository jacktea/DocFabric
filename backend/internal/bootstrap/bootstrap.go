// Package bootstrap implements the trusted operator command that creates or
// repairs the first Organization administrator, an optional local console
// password, and an automation/break-glass bearer credential.
package bootstrap

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/password"
	usernames "github.com/jacktea/DocFabric/backend/internal/username"
)

var validIdentityRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

// Run parses bootstrap CLI flags from args, creates or repairs the initial
// organization administrator in PostgreSQL, and writes the JSON result to stdout.
func Run(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("bootstrap-admin", flag.ContinueOnError)
	user := fs.String("user-id", "", "Explicit user identity")
	org := fs.String("organization-id", "", "Explicit organization identity")
	display := fs.String("display-name", "", "Initial user name")
	name := fs.String("organization-name", "", "Initial organization name")
	email := fs.String("email", "", "Optional local login email for the console")
	loginName := fs.String("username", "", "Optional local username; derived from --email when omitted")
	plain := fs.String("password", "", "Optional initial local password; omitted generates one")
	lifetime := fs.Duration("expires-in", 24*time.Hour, "Bearer credential validity")
	if err := fs.Parse(args); err != nil {
		return err
	}

	if !validIdentityRe.MatchString(*user) || !validIdentityRe.MatchString(*org) || *display == "" || *name == "" || *lifetime <= 0 {
		return fmt.Errorf("require valid user-id, organization-id, display-name, organization-name and positive expires-in")
	}
	normalizedEmail := strings.ToLower(strings.TrimSpace(*email))
	if normalizedEmail != "" && !validEmail(normalizedEmail) {
		return fmt.Errorf("email %q is not a valid login identifier", *email)
	}
	requestedUsername := usernames.Normalize(*loginName)
	if requestedUsername != "" && !usernames.Valid(requestedUsername) {
		return fmt.Errorf("username must be 3-32 lowercase letters, digits, '.', '_' or '-', starting and ending with a letter or digit")
	}
	if *plain != "" && normalizedEmail == "" {
		return fmt.Errorf("password requires --email")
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

	// Resolve the username before hashing so the password cannot equal it.
	var existingUsername *string
	err = tx.QueryRow(ctx, "SELECT username FROM users WHERE id=$1", *user).Scan(&existingUsername)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	var usernameValue any
	finalUsername := ""
	switch {
	case requestedUsername != "":
		finalUsername, err = allocateUsername(ctx, tx, requestedUsername, *user, true)
		if err != nil {
			return err
		}
		usernameValue = finalUsername
	case existingUsername != nil:
		finalUsername = *existingUsername
	case normalizedEmail != "":
		finalUsername, err = allocateUsername(ctx, tx, usernames.DeriveFromEmail(normalizedEmail), *user, false)
		if err != nil {
			return err
		}
		usernameValue = finalUsername
	}

	generatedPassword := ""
	passwordHash := ""
	if normalizedEmail != "" {
		initial := *plain
		if initial == "" {
			initial = randomSecret()
			generatedPassword = initial
		}
		if !password.Validate(initial, normalizedEmail, *display, finalUsername) {
			return fmt.Errorf("password must be 8-256 characters and differ from the email, display name and username")
		}
		hashed, err := password.Hash(initial)
		if err != nil {
			return err
		}
		passwordHash = hashed
	}

	var secret [32]byte
	if _, err = rand.Read(secret[:]); err != nil {
		return err
	}
	token := base64.RawURLEncoding.EncodeToString(secret[:])
	hash := sha256.Sum256([]byte(token))
	expires := time.Now().UTC().Add(*lifetime)
	var emailValue, passwordValue any
	if normalizedEmail != "" {
		emailValue = normalizedEmail
	}
	if passwordHash != "" {
		passwordValue = passwordHash
	}
	statements := []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO users(id,display_name,email,username,password_hash,must_change_password,status)
VALUES($1,$2,$3,$4,$5,($5::text IS NOT NULL),'active')
ON CONFLICT (id) DO UPDATE SET
  display_name=EXCLUDED.display_name,
  email=COALESCE(EXCLUDED.email,users.email),
  username=COALESCE(EXCLUDED.username,users.username),
  password_hash=COALESCE(EXCLUDED.password_hash,users.password_hash),
  must_change_password=CASE WHEN EXCLUDED.password_hash IS NOT NULL THEN true ELSE users.must_change_password END,
  updated_at=clock_timestamp()`,
			[]any{*user, *display, emailValue, usernameValue, passwordValue}},
		{"INSERT INTO organizations(id,name) VALUES($1,$2) ON CONFLICT(id) DO NOTHING", []any{*org, *name}},
		{"INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator') ON CONFLICT DO NOTHING", []any{*org, *user}},
		{`INSERT INTO identity_credentials(token_hash,id,user_id,expires_at)
VALUES($1,$2,$3,$4)`, []any{hex.EncodeToString(hash[:]), "tok_" + randomSecret(), *user, expires}},
	}
	for _, statement := range statements {
		if _, err = tx.Exec(ctx, statement.sql, statement.args...); err != nil {
			return err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	output := map[string]any{
		"principalId": *user, "organizationId": *org,
		"bearerToken": token, "expiresAt": expires,
	}
	if finalUsername != "" {
		output["username"] = finalUsername
	}
	if generatedPassword != "" {
		output["initialPassword"] = generatedPassword
	}
	return json.NewEncoder(stdout).Encode(output)
}

// allocateUsername returns an explicit username after checking global
// uniqueness or the first free derived candidate. The target user is excluded
// so a repeated bootstrap run keeps its own name.
func allocateUsername(ctx context.Context, tx pgx.Tx, base, userID string, explicit bool) (string, error) {
	for suffix := 1; suffix <= 1000; suffix++ {
		candidate := usernames.Candidate(base, suffix)
		var existingID string
		err := tx.QueryRow(ctx, "SELECT id FROM users WHERE username=$1", candidate).Scan(&existingID)
		if errors.Is(err, pgx.ErrNoRows) {
			return candidate, nil
		}
		if err != nil {
			return "", err
		}
		if existingID == userID {
			return candidate, nil
		}
		if explicit {
			return "", fmt.Errorf("username %q is already used by another account", candidate)
		}
	}
	return "", fmt.Errorf("could not allocate a unique username")
}

func validEmail(value string) bool {
	if len(value) < 3 || len(value) > 320 {
		return false
	}
	parts := strings.Split(value, "@")
	return len(parts) == 2 && parts[0] != "" && strings.Contains(parts[1], ".") && !strings.ContainsAny(value, " \t\r\n")
}

func randomSecret() string {
	var raw [24]byte
	if _, err := rand.Read(raw[:]); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(raw[:])
}
