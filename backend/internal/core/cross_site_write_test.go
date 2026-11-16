package core

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func crossSiteFixtureBodies(t *testing.T) []map[string]any {
	t.Helper()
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
	bodies := make([]map[string]any, 0, len(candidate.Sources))
	for _, source := range candidate.Sources {
		bodies = append(bodies, source.Body)
	}
	return bodies
}

func TestCrossSiteWriteAdmissionRemainsClosed(t *testing.T) {
	for _, body := range crossSiteFixtureBodies(t) {
		if verdict, _ := kdoc.NewFormalV2().Validate(body); verdict != kdoc.VerdictValid {
			t.Fatal("fixture is not valid V2")
		}
		for _, inline := range []bool{false, true} {
			session := projectSession{api: (&API{}).WithInlineDocumentLinks(inline)}
			if session.validKDocForWrite(body) {
				t.Fatalf("write admitted under inline switch %v", inline)
			}
			if reject, err := session.validateInlineDocumentTargets("project", body, "/body"); err != nil || reject == nil || reject.status != 422 {
				t.Fatalf("stored V2 editor transition not refused: %v", err)
			}
			// Explicit removal of all new references permits a V1 write. The
			// read projection itself is never submitted as an automatic save.
			if !session.validKDocForWrite(kdoc.ProjectCrossSiteBody(body)) {
				t.Fatal("valid V1 after removal rejected")
			}
		}
	}
}

func TestCrossSiteWriteAdmissionOpensOnlyWithSwitch(t *testing.T) {
	closed := projectSession{api: &API{}}
	open := projectSession{api: (&API{}).WithCrossSiteDocumentLinks(true)}
	for _, body := range crossSiteFixtureBodies(t) {
		if closed.validKDocForWrite(body) {
			t.Fatal("V2 admitted without the authorized switch")
		}
		if !open.validKDocForWrite(body) {
			t.Fatal("structurally valid V2 rejected with the authorized switch")
		}
		// The legacy inline switch never opens V2 on its own.
		legacy := projectSession{api: (&API{}).WithInlineDocumentLinks(true)}
		if legacy.validKDocForWrite(body) {
			t.Fatal("inline switch alone opened the V2 write path")
		}
	}
	// V1 bodies stay admitted without any switch.
	for _, body := range crossSiteFixtureBodies(t) {
		if !closed.validKDocForWrite(kdoc.ProjectCrossSiteBody(body)) {
			t.Fatal("V1 projection rejected without switches")
		}
	}
}
