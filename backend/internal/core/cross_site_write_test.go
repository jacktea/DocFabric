package core

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func TestCrossSiteWriteAdmissionRemainsClosed(t *testing.T) {
	data, err := os.ReadFile("../../../packages/publication-schema/fixtures/cross-site-v2/candidate.json")
	if err != nil {
		t.Fatal(err)
	}
	var candidate struct {
		Sources []struct{ Body map[string]any }
	}
	if err = json.Unmarshal(data, &candidate); err != nil {
		t.Fatal(err)
	}
	for _, source := range candidate.Sources {
		if verdict, _ := kdoc.NewFormalV2().Validate(source.Body); verdict != kdoc.VerdictValid {
			t.Fatal("fixture is not valid V2")
		}
		for _, inline := range []bool{false, true} {
			session := projectSession{api: (&API{}).WithInlineDocumentLinks(inline)}
			if session.validKDocForWrite(source.Body) {
				t.Fatalf("write admitted under inline switch %v", inline)
			}
			if reject, err := session.validateInlineDocumentTargets("project", source.Body, "/body"); err != nil || reject == nil || reject.status != 422 {
				t.Fatalf("stored V2 editor transition not refused: %v", err)
			}
			// Explicit removal of all new references permits a V1 write. The
			// read projection itself is never submitted as an automatic save.
			if !session.validKDocForWrite(kdoc.ProjectCrossSiteBody(source.Body)) {
				t.Fatal("valid V1 after removal rejected")
			}
		}
	}
}
