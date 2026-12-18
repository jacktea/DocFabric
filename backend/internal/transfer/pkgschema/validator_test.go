package pkgschema

import (
	"path/filepath"
	"testing"
)

func TestPackageSchemaMatrix(t *testing.T) {
	casesPath := filepath.Join("..", "..", "..", "..", "packages", "package-schema", "fixtures", "cases.json")
	report, err := RunMatrix(casesPath)
	if err != nil {
		t.Fatalf("RunMatrix failed: %v", err)
	}
	if !report.OK {
		for _, r := range report.Results {
			if !r.Matches {
				t.Errorf("case %s (%s) mismatch: verdict=%s issues=%+v", r.ID, r.Target, r.Verdict, r.Issues)
			}
		}
	}
	if len(report.Results) < 20 {
		t.Fatalf("expected >= 20 matrix entries, got %d", len(report.Results))
	}
}
