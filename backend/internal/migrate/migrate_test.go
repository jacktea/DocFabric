package migrate

import (
	"strings"
	"testing"
	"testing/fstest"
)

func TestLoadEmbedded(t *testing.T) {
	migrations, err := LoadEmbedded()
	if err != nil {
		t.Fatalf("LoadEmbedded failed: %v", err)
	}
	if len(migrations) == 0 {
		t.Fatal("expected at least 1 embedded migration")
	}
	if migrations[0].Version != 1 || migrations[0].Name != "0001_core.sql" {
		t.Fatalf("unexpected first migration: %+v", migrations[0])
	}
	if len(migrations[0].Checksum) != 64 {
		t.Fatalf("expected 64-char sha256 checksum, got %q", migrations[0].Checksum)
	}
}

func TestLoadRejectsInvalidInputs(t *testing.T) {
	cases := []struct {
		name string
		fs   fstest.MapFS
		want string
	}{
		{
			name: "empty manifest",
			fs: fstest.MapFS{
				"manifest.json": {Data: []byte(`{"files":[]}`)},
			},
			want: "empty migration manifest",
		},
		{
			name: "unowned sql file",
			fs: fstest.MapFS{
				"manifest.json":  {Data: []byte(`{"files":["0001_core.sql"]}`)},
				"0001_core.sql":  {Data: []byte("CREATE TABLE t(id int);")},
				"0002_extra.sql": {Data: []byte("CREATE TABLE u(id int);")},
			},
			want: "missing, unordered or unowned SQL migration",
		},
		{
			name: "forbidden transaction control",
			fs: fstest.MapFS{
				"manifest.json": {Data: []byte(`{"files":["0001_core.sql"]}`)},
				"0001_core.sql": {Data: []byte("BEGIN;\nCREATE TABLE t(id int);\nCOMMIT;")},
			},
			want: "forbidden transaction/psql control",
		},
		{
			name: "forbidden psql backslash",
			fs: fstest.MapFS{
				"manifest.json": {Data: []byte(`{"files":["0001_core.sql"]}`)},
				"0001_core.sql": {Data: []byte("\\echo hi\nCREATE TABLE t(id int);")},
			},
			want: "forbidden transaction/psql control",
		},
		{
			name: "allows plpgsql block BEGIN",
			fs: fstest.MapFS{
				"manifest.json": {Data: []byte(`{"files":["0001_core.sql"]}`)},
				"0001_core.sql": {Data: []byte("DO $guard$ BEGIN\n  PERFORM 1;\nEND $guard$;")},
			},
			want: "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Load(tc.fs)
			if tc.want == "" {
				if err != nil {
					t.Fatalf("expected nil error, got %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func TestValidateHistory(t *testing.T) {
	expected := []Migration{
		{Version: 1, Name: "0001_core.sql", Checksum: "aaa"},
		{Version: 2, Name: "0002_next.sql", Checksum: "bbb"},
	}
	if err := validateHistory([]AppliedMigration{{Version: 1, Name: "0001_core.sql", Checksum: "aaa"}}, expected); err != nil {
		t.Fatalf("valid prefix failed: %v", err)
	}
	if err := validateHistory([]AppliedMigration{{Version: 1, Name: "0001_core.sql", Checksum: "changed"}}, expected); err == nil {
		t.Fatal("expected checksum mismatch error")
	}
	if err := validateHistory([]AppliedMigration{{Version: 2, Name: "0002_next.sql", Checksum: "bbb"}}, expected); err == nil {
		t.Fatal("expected non-prefix error")
	}
	if err := validateHistory([]AppliedMigration{
		{Version: 1, Name: "0001_core.sql", Checksum: "aaa"},
		{Version: 2, Name: "0002_next.sql", Checksum: "bbb"},
		{Version: 3, Name: "0003_future.sql", Checksum: "ccc"},
	}, expected); err == nil {
		t.Fatal("expected unknown future version error")
	}
}
