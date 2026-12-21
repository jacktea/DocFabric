package pkgschema

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func TestEmbeddedPackageSchemas(t *testing.T) {
	wantIDs := []string{
		ManifestSchemaID,
		SpaceSchemaID,
		DocumentSchemaID,
		VariantSchemaID,
		ResourcesSchemaID,
		kdoc.FormalSchemaID,
	}
	if len(formalSchemas) != len(wantIDs) {
		t.Fatalf("expected %d schemas (5 package + kdoc v1 ref), got %d", len(wantIDs), len(formalSchemas))
	}
	for _, id := range wantIDs {
		if formalSchemas[id] == nil {
			t.Fatalf("missing embedded schema %q", id)
		}
	}
	for id := range formalSchemas {
		if strings.Contains(id, "/schemas/publication") {
			t.Fatalf("unexpected publication schema %q in pkgschema", id)
		}
	}
}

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
