package kdoc

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"reflect"
)

// CurrentVersion must match the formal schema and TS CURRENT_VERSION.
const CurrentVersion = 1

// MigrationResult has a document only on success. Failures never expose a
// partial or sanitized document that a caller could accidentally persist.
type MigrationResult struct {
	Status   string  `json:"status"`
	Document any     `json:"document"`
	Issues   []Issue `json:"issues"`
}

// Migrator is bound to the current formal schema. Inputs are decoded JSON
// (encoding/json.Unmarshal into any, including float64 numbers).
type Migrator struct{ validator *Validator }

// NewMigrator fails closed on version configuration drift. Adding a version
// later requires explicit source schemas and steps, not just a constant bump.
func NewMigrator(schema any) (*Migrator, error) {
	root, _ := schema.(map[string]any)
	properties, _ := root["properties"].(map[string]any)
	version, _ := properties["version"].(map[string]any)
	if version["const"] != float64(CurrentVersion) {
		return nil, fmt.Errorf("KDoc migration current version disagrees with schema.json")
	}
	return &Migrator{validator: New(schema)}, nil
}

// Migrate implements the same ordered dispatch and diagnostics as TS. V1 is
// validated and copied without rewriting; no older/future conversion exists.
// Callers must handle status before using Document. This does not save data.
func (m *Migrator) Migrate(input any) MigrationResult {
	fail := func(status, path, code, message string) MigrationResult {
		return MigrationResult{Status: status, Issues: []Issue{{Path: path, Code: code, Message: message}}}
	}
	object, ok := input.(map[string]any)
	if !ok || object == nil {
		return fail("invalid", "", "invalid_kdoc", "expected KDoc document object")
	}
	if object["schema"] != "kdoc" {
		return fail("invalid", "/schema", "invalid_kdoc", "expected KDoc schema 'kdoc'")
	}
	version, ok := object["version"].(float64)
	if !ok || math.IsNaN(version) || math.IsInf(version, 0) || math.Trunc(version) != version || version < 1 || version > 9007199254740991 {
		return fail("invalid", "/version", "invalid_version", "version must be a positive safe integer")
	}
	if version != CurrentVersion {
		return fail("unsupported_version", "/version", "unsupported_version", fmt.Sprintf("unsupported KDoc version; current version is %d", CurrentVersion))
	}
	verdict, issues := m.validator.Validate(input)
	if verdict != VerdictValid {
		return MigrationResult{Status: "invalid", Issues: issues}
	}
	return MigrationResult{Status: "current", Document: cloneJSON(input), Issues: []Issue{}}
}

// cloneJSON keeps decoded JSON values intact and severs every container alias.
func cloneJSON(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		cloned := make(map[string]any, len(typed))
		for key, child := range typed {
			cloned[key] = cloneJSON(child)
		}
		return cloned
	case []any:
		cloned := make([]any, len(typed))
		for index, child := range typed {
			cloned[index] = cloneJSON(child)
		}
		return cloned
	default:
		return value
	}
}

type migrationEntry struct {
	Name   string          `json:"name"`
	Input  json.RawMessage `json:"input"`
	Status string          `json:"status"`
	Issues []Issue         `json:"issues"`
}

// MigrationEntryResult pins exact status, JSON output, diagnostics and purity.
type MigrationEntryResult struct {
	Name string `json:"name"`
	MigrationResult
	MatchesManifest bool `json:"matchesManifest"`
}

// MigrationReport is compared in full against the TS matrix report.
type MigrationReport struct {
	CurrentVersion int                    `json:"currentVersion"`
	Results        []MigrationEntryResult `json:"results"`
	OK             bool                   `json:"ok"`
}

// RunMigrationMatrix executes the same inline input fixture as TS. Filesystem
// or fixture configuration errors are returned, never converted to success.
func RunMigrationMatrix(manifestPath, schemaPath string) (*MigrationReport, error) {
	data, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, err
	}
	var manifest struct {
		Entries []migrationEntry `json:"entries"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		return nil, err
	}
	if len(manifest.Entries) == 0 {
		return nil, fmt.Errorf("Migration matrix must contain entries")
	}
	schemaBytes, err := os.ReadFile(schemaPath)
	if err != nil {
		return nil, err
	}
	var schema any
	if err := json.Unmarshal(schemaBytes, &schema); err != nil {
		return nil, err
	}
	migrator, err := NewMigrator(schema)
	if err != nil {
		return nil, err
	}
	report := &MigrationReport{CurrentVersion: CurrentVersion, OK: true, Results: []MigrationEntryResult{}}
	names := map[string]bool{}
	for _, entry := range manifest.Entries {
		if entry.Name == "" || names[entry.Name] || len(entry.Input) == 0 || entry.Issues == nil || (entry.Status != "current" && entry.Status != "invalid" && entry.Status != "unsupported_version") {
			return nil, fmt.Errorf("Invalid or duplicate migration matrix entry")
		}
		names[entry.Name] = true
		var input any
		if err := json.Unmarshal(entry.Input, &input); err != nil {
			return nil, err
		}
		before := cloneJSON(input)
		actual := migrator.Migrate(input)
		expected := MigrationResult{Status: entry.Status, Issues: entry.Issues}
		if entry.Status == "current" {
			expected.Document = before
		}
		matches := reflect.DeepEqual(actual, expected) && reflect.DeepEqual(input, before)
		if !matches {
			report.OK = false
		}
		report.Results = append(report.Results, MigrationEntryResult{Name: entry.Name, MigrationResult: actual, MatchesManifest: matches})
	}
	return report, nil
}
