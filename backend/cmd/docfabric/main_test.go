package main

import (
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
