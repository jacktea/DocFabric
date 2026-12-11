package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestNormalizeBaseURL(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    string
		wantErr bool
	}{
		{"host", "https://docs.example.com", "https://docs.example.com/api/v1", false},
		{"host slash", "https://docs.example.com/", "https://docs.example.com/api/v1", false},
		{"api root", "https://docs.example.com/api/v1", "https://docs.example.com/api/v1", false},
		{"api root slash", "https://docs.example.com/api/v1/", "https://docs.example.com/api/v1", false},
		{"prefix", "https://docs.example.com/docfabric", "https://docs.example.com/docfabric/api/v1", false},
		{"prefix api", "https://docs.example.com/docfabric/api/v1", "https://docs.example.com/docfabric/api/v1", false},
		{"localhost http", "http://127.0.0.1:8080", "http://127.0.0.1:8080/api/v1", false},
		{"missing scheme", "docs.example.com", "", true},
		{"bad scheme", "ftp://docs.example.com", "", true},
		{"credentials", "https://user:pass@docs.example.com", "", true},
		{"query", "https://docs.example.com?token=x", "", true},
		{"fragment", "https://docs.example.com#x", "", true},
		{"empty", "", "", true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := NormalizeBaseURL(test.input)
			if test.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %q", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != test.want {
				t.Fatalf("got %q, want %q", got, test.want)
			}
		})
	}
}

func TestLoadConfigRejectsUnknownFields(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(`{"baseUrl":"https://example.com","typo":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := LoadConfig(path); err == nil {
		t.Fatal("expected unknown field to be rejected")
	}
}

func TestLoadConfigMissingFileIsEmpty(t *testing.T) {
	cfg, _, err := LoadConfig(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.BaseURL != "" {
		t.Fatalf("expected empty config, got %+v", cfg)
	}
}

func TestGlobalFlagsAfterCommand(t *testing.T) {
	flags, rest, err := parseGlobalFlags([]string{"api", "push", "--file", "spec.yaml", "--json", "--base-url", "https://example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if !flags.JSON {
		t.Fatal("expected --json to be consumed after command")
	}
	if flags.BaseURL != "https://example.com" {
		t.Fatalf("unexpected base URL %q", flags.BaseURL)
	}
	want := []string{"api", "push", "--file", "spec.yaml"}
	if len(rest) != len(want) {
		t.Fatalf("rest = %v, want %v", rest, want)
	}
	for index := range want {
		if rest[index] != want[index] {
			t.Fatalf("rest = %v, want %v", rest, want)
		}
	}
}

func TestGlobalFlagsBeforeCommandRejectUnknown(t *testing.T) {
	if _, _, err := parseGlobalFlags([]string{"--file", "x", "api"}); err == nil {
		t.Fatal("expected unknown flag before command to fail")
	}
}
