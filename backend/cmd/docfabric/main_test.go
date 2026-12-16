package main

import (
	"fmt"
	"strings"
	"testing"
)

func TestVersionAndHelp(t *testing.T) {
	version = "test-version"
	result := runCLI(t, "--version")
	if result.code != exitOK || !strings.Contains(result.stdout, "test-version") {
		t.Fatalf("version: code=%d stdout=%q", result.code, result.stdout)
	}
	result = runCLI(t, "--help")
	if result.code != exitOK || !strings.Contains(result.stdout, "api push") {
		t.Fatalf("help: code=%d stdout=%q", result.code, result.stdout)
	}
}

func TestUnknownCommandIsUsage(t *testing.T) {
	result := runCLI(t, "frobnicate")
	if result.code != exitUsage {
		t.Fatalf("code=%d, want %d", result.code, exitUsage)
	}
	if !strings.Contains(result.stderr, "unknown command") {
		t.Fatalf("stderr=%q", result.stderr)
	}
}

func TestAPIHelp(t *testing.T) {
	result := runCLI(t, "api", "--help")
	if result.code != exitOK || !strings.Contains(result.stdout, "usage: docfabric api push") {
		t.Fatalf("code=%d stdout=%q stderr=%q", result.code, result.stdout, result.stderr)
	}
}

func TestMissingTokenIsUsage(t *testing.T) {
	result := runCLI(t, "--base-url", "https://example.com", "api", "push", "--file", writeOpenAPI(t, "openapi: 3.1.0\n"), "--api-definition", "api_1")
	if result.code != exitUsage {
		t.Fatalf("code=%d, want %d; stderr=%q", result.code, exitUsage, result.stderr)
	}
	if !strings.Contains(result.stderr, "API token is required") {
		t.Fatalf("stderr=%q", result.stderr)
	}
}

var forbiddenCLIVerbs = map[string]bool{
	"approve":    true,
	"reject":     true,
	"activate":   true,
	"rollback":   true,
	"deactivate": true,
	"delete":     true,
	"purge":      true,
	"permission": true,
	"role":       true,
	"secret":     true,
	"oidc":       true,
}

func assertNoForbiddenCLICommands(helpText string) error {
	for _, rawLine := range strings.Split(helpText, "\n") {
		trimmed := strings.TrimSpace(rawLine)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, "usage: docfabric ") {
			fields := strings.Fields(strings.TrimPrefix(trimmed, "usage: docfabric "))
			for _, f := range fields {
				if strings.HasPrefix(f, "-") || strings.HasPrefix(f, "<") || strings.HasPrefix(f, "[") {
					break
				}
				if forbiddenCLIVerbs[strings.ToLower(f)] {
					return fmt.Errorf("CLI usage exposes forbidden command %q; CLI only creates drafts, imports, or candidate builds and must not bypass human review or manage permissions", f)
				}
			}
			continue
		}
		if strings.HasPrefix(rawLine, "  ") && !strings.HasPrefix(trimmed, "-") && !strings.HasPrefix(trimmed, "(") && !strings.HasPrefix(trimmed, "0 ") {
			fields := strings.Fields(trimmed)
			if len(fields) == 0 {
				continue
			}
			cmdTokens := []string{fields[0]}
			if len(fields) > 1 && !strings.HasPrefix(fields[1], "-") && !strings.HasPrefix(fields[1], "<") {
				cmdTokens = append(cmdTokens, fields[1])
			}
			for _, tok := range cmdTokens {
				if forbiddenCLIVerbs[strings.ToLower(tok)] {
					return fmt.Errorf("CLI help lists forbidden command %q; CLI only creates drafts, imports, or candidate builds and must not bypass human review or manage permissions", tok)
				}
			}
		}
	}
	return nil
}

func TestCLIForbiddenSurfaceAndTokenArgvBoundary(t *testing.T) {
	for _, args := range [][]string{
		{"--help"},
		{"api", "--help"},
		{"doc", "--help"},
		{"site", "--help"},
		{"asset", "--help"},
		{"mcp", "--help"},
		{"agent", "--help"},
	} {
		res := runCLI(t, args...)
		if res.code != exitOK {
			t.Fatalf("help %v failed: code=%d stderr=%q", args, res.code, res.stderr)
		}
		if err := assertNoForbiddenCLICommands(res.stdout); err != nil {
			t.Fatalf("help %v: %v", args, err)
		}
	}

	if err := assertNoForbiddenCLICommands("  approve   Approve a revision\n"); err == nil {
		t.Fatal("expected synthetic forbidden command help line to fail check")
	}

	for _, cmd := range []string{
		"approve", "reject", "activate", "rollback",
		"deactivate", "delete", "purge", "permission", "role",
	} {
		res := runCLI(t, cmd)
		if res.code != exitUsage {
			t.Fatalf("forbidden command %q returned code=%d, want %d (exitUsage)", cmd, res.code, exitUsage)
		}
	}

	// Token must come from DOCFABRIC_TOKEN or --token-file, never --token on argv.
	res := runCLI(t, "--token", "secret-token-value", "version")
	if res.code != exitUsage {
		t.Fatalf("--token flag returned code=%d, want %d (exitUsage); stdout=%q stderr=%q", res.code, exitUsage, res.stdout, res.stderr)
	}
}
