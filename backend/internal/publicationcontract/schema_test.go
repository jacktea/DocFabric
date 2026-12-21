package publicationcontract

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func TestEmbeddedPublicationSchemas(t *testing.T) {
	files := []struct {
		id   string
		path string
	}{
		{"https://docfabric.dev/schemas/publication/v1/schema.json", "schema.json"},
		{"https://docfabric.dev/schemas/publication/v2/schema.json", "schema-v2.json"},
		{"https://docfabric.dev/schemas/publication/v3/schema.json", "schema-v3.json"},
		{"https://docfabric.dev/schemas/publication-faq-payload/v1/schema.json", "faq-payload.schema.json"},
		{"https://docfabric.dev/schemas/publication-faq-payload/v3/schema.json", "faq-payload-v3.schema.json"},
	}

	if len(formalSchemas) != len(files)+1 {
		t.Fatalf("expected %d schemas (5 publication + kdoc v1 ref), got %d", len(files)+1, len(formalSchemas))
	}
	for id := range formalSchemas {
		if strings.Contains(id, "/schemas/package/") {
			t.Fatalf("unexpected package schema %q in publicationcontract", id)
		}
	}
	if _, ok := formalSchemas[kdoc.FormalSchemaID]; !ok {
		t.Fatalf("missing kdoc schema reference %q", kdoc.FormalSchemaID)
	}

	for _, f := range files {
		raw, err := os.ReadFile(filepath.Join("..", "..", "..", "packages", "publication-schema", f.path))
		if err != nil {
			t.Fatalf("read %s: %v", f.path, err)
		}
		var parsed any
		if err := json.Unmarshal(raw, &parsed); err != nil {
			t.Fatalf("unmarshal %s: %v", f.path, err)
		}
		if !reflect.DeepEqual(formalSchemas[f.id], parsed) {
			t.Fatalf("embedded schema %s differs from %s", f.id, f.path)
		}
	}

	// Verify cross-schema $ref resolution against kdoc.FormalSchemaID works.
	faqRaw, err := os.ReadFile(filepath.Join("..", "..", "..", "packages", "publication-schema", "examples", "faq-payload-v3.json"))
	if err != nil {
		t.Fatalf("read faq-payload-v3 example: %v", err)
	}
	var faq map[string]any
	if err := json.Unmarshal(faqRaw, &faq); err != nil {
		t.Fatalf("unmarshal faq-payload-v3 example: %v", err)
	}
	if issues := FormalSchema("https://docfabric.dev/schemas/publication-faq-payload/v3/schema.json").ValidateStructure(faq); len(issues) != 0 {
		t.Fatalf("faq-payload-v3 structural validation failed: %+v", issues)
	}
	// Corrupt nested KDoc answer and ensure $ref catches it.
	faq["answer"] = map[string]any{"schema": "kdoc", "version": float64(1), "type": "document", "content": []any{map[string]any{"type": "html", "id": "bad"}}}
	if issues := FormalSchema("https://docfabric.dev/schemas/publication-faq-payload/v3/schema.json").ValidateStructure(faq); len(issues) == 0 {
		t.Fatal("expected invalid nested KDoc answer to fail structural validation via $ref")
	}

	manifestRaw, err := os.ReadFile(filepath.Join("..", "..", "..", "packages", "publication-schema", "fixtures", "v3", "valid.json"))
	if err != nil {
		t.Fatalf("read v3 valid manifest fixture: %v", err)
	}
	var manifest any
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		t.Fatalf("unmarshal v3 valid manifest fixture: %v", err)
	}
	if issues := FormalSchema("https://docfabric.dev/schemas/publication/v3/schema.json").ValidateStructure(manifest); len(issues) != 0 {
		t.Fatalf("publication v3 manifest structural validation failed: %+v", issues)
	}
}
