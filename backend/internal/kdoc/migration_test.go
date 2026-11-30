package kdoc

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

func migrationRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate migration test")
	}
	return filepath.Join(filepath.Dir(file), "..", "..", "..")
}

func newTestMigrator(t *testing.T) *Migrator {
	t.Helper()
	migrator, err := NewMigrator(loadSchema(t))
	if err != nil {
		t.Fatal(err)
	}
	return migrator
}

func TestMigrationSharedMatrix(t *testing.T) {
	root := migrationRoot(t)
	report, err := RunMigrationMatrix(filepath.Join(root, "packages/kdoc-schema/migration/cases.json"), filepath.Join(root, "packages/kdoc-schema/schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Results) != 23 || !report.OK {
		t.Fatalf("migration fixture mismatch: %+v", report)
	}
}

func TestMigrationSchemaVersionDriftFailsClosed(t *testing.T) {
	schema := loadSchema(t).(map[string]any)
	version := schema["properties"].(map[string]any)["version"].(map[string]any)
	if version["const"] != float64(CurrentVersion) {
		t.Fatal("current version disagrees with formal schema")
	}
	version["const"] = float64(2)
	if _, err := NewMigrator(schema); err == nil {
		t.Fatal("schema drift accepted")
	}
	if _, err := NewMigrator(nil); err == nil {
		t.Fatal("missing schema accepted")
	}
}

func TestMigrationAllValidatorFixtures(t *testing.T) {
	root := filepath.Join(migrationRoot(t), "packages/kdoc-schema/fixtures")
	data, err := os.ReadFile(filepath.Join(root, "cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest Manifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	if len(manifest.Entries) != 111 {
		t.Fatal("validator fixture inventory changed")
	}
	migrator := newTestMigrator(t)
	for _, entry := range manifest.Entries {
		t.Run(entry.File, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join(root, entry.File))
			if err != nil {
				t.Fatal(err)
			}
			var input any
			if err := json.Unmarshal(data, &input); err != nil {
				t.Fatal(err)
			}
			before := cloneJSON(input)
			actual := migrator.Migrate(input)
			expected := MigrationResult{Status: "invalid", Issues: entry.Issues}
			if entry.Expect == VerdictValid {
				expected = MigrationResult{Status: "current", Document: before, Issues: []Issue{}}
				if again := migrator.Migrate(actual.Document); !reflect.DeepEqual(again, actual) {
					t.Fatal("current processing not idempotent")
				}
			} else if input.(map[string]any)["version"] == float64(2) {
				expected = MigrationResult{Status: "unsupported_version", Issues: []Issue{{Path: "/version", Code: "unsupported_version", Message: "unsupported KDoc version; current version is 1"}}}
			}
			if !reflect.DeepEqual(actual, expected) || !reflect.DeepEqual(input, before) {
				t.Fatalf("result or input differs: %+v want %+v", actual, expected)
			}
		})
	}
}

func TestMigrationOutputCannotMutateInput(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(migrationRoot(t), "packages/kdoc-schema/fixtures/rich-document.json"))
	if err != nil {
		t.Fatal(err)
	}
	var input, before any
	if err := json.Unmarshal(data, &input); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &before); err != nil {
		t.Fatal(err)
	}
	result := newTestMigrator(t).Migrate(input)
	if result.Status != "current" {
		t.Fatalf("unexpected failure: %+v", result)
	}
	var mutate func(any)
	mutate = func(value any) {
		switch typed := value.(type) {
		case map[string]any:
			for _, child := range typed {
				mutate(child)
			}
			typed["changed"] = true
		case []any:
			for _, child := range typed {
				mutate(child)
			}
			if len(typed) > 0 {
				typed[0] = nil
			}
		}
	}
	mutate(result.Document)
	if !reflect.DeepEqual(input, before) {
		t.Fatal("output aliases input")
	}
}

func TestMigrationMatrixConfigurationFailures(t *testing.T) {
	root := t.TempDir()
	manifest := filepath.Join(root, "cases.json")
	schema := filepath.Join(migrationRoot(t), "packages/kdoc-schema/schema.json")
	if _, err := RunMigrationMatrix(manifest, schema); err == nil {
		t.Fatal("missing fixture accepted")
	}
	for _, fixture := range []string{`{"entries":[]}`, `{"entries":[{"name":"dup","input":null,"status":"invalid","issues":[]},{"name":"dup","input":null,"status":"invalid","issues":[]}]}`} {
		if err := os.WriteFile(manifest, []byte(fixture), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := RunMigrationMatrix(manifest, schema); err == nil {
			t.Fatal("invalid fixture accepted")
		}
	}
	if err := os.WriteFile(manifest, []byte(`{"entries":[{"name":"wrong-expectation","input":null,"status":"invalid","issues":[]}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	report, err := RunMigrationMatrix(manifest, schema)
	if err != nil {
		t.Fatal(err)
	}
	if report.OK {
		t.Fatal("wrong expectation accepted")
	}
}
