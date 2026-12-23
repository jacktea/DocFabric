package search

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

// TestReaderClassificationMatchesManifest pins the embedded reader
// classification, index identity and delivery facts to the isolation manifest.
func TestReaderClassificationMatchesManifest(t *testing.T) {
	root := repoRoot(t)
	manifestBytes, err := os.ReadFile(filepath.Join(root, "packages", "search-projection-schema", "manifest.json"))
	if err != nil {
		t.Fatalf("read manifest.json: %v", err)
	}
	type manifestProjection struct {
		Projection          string `json:"projection"`
		EventClassification []struct {
			Kind       string   `json:"kind"`
			Role       string   `json:"role"`
			Operations []string `json:"operations"`
		} `json:"eventClassification"`
		Index struct {
			UID                 string `json:"uid"`
			PrimaryKey          string `json:"primaryKey"`
			LogicalKey          string `json:"logicalKey"`
			EngineKeyDerivation string `json:"engineKeyDerivation"`
		} `json:"index"`
		QueryEntry struct {
			HTTPContract string   `json:"httpContract"`
			DeferredTo   []string `json:"deferredTo"`
		} `json:"queryEntry"`
		SourceOfTruth struct {
			ActivationGate string `json:"activationGate"`
		} `json:"sourceOfTruth"`
		AccessContext struct {
			ActivationGate   string `json:"activationGate"`
			ServingStateGate string `json:"servingStateGate"`
		} `json:"accessContext"`
	}
	var manifest struct {
		Projections []manifestProjection `json:"projections"`
		Delivery    struct {
			IndexWrite        map[string]bool     `json:"indexWrite"`
			Consumers         []string            `json:"consumers"`
			ReaderDeliveredIn string              `json:"readerIndexWriteDeliveredIn"`
			DeferredTo        map[string][]string `json:"deferredTo"`
		} `json:"delivery"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		t.Fatalf("parse manifest.json: %v", err)
	}
	var readerProjection *manifestProjection
	for i := range manifest.Projections {
		if manifest.Projections[i].Projection == "reader" {
			readerProjection = &manifest.Projections[i]
		}
	}
	if readerProjection == nil {
		t.Fatal("manifest carries no reader projection")
	}
	if len(readerProjection.EventClassification) != len(ReaderClassification) {
		t.Fatalf("classification size %d, manifest has %d", len(ReaderClassification), len(readerProjection.EventClassification))
	}
	for _, entry := range readerProjection.EventClassification {
		rule, ok := ClassifyReader(entry.Kind)
		if !ok {
			t.Fatalf("manifest kind %q missing from the Go reader classification", entry.Kind)
		}
		if string(rule.Role) != entry.Role {
			t.Fatalf("kind %q role %q, manifest says %q", entry.Kind, rule.Role, entry.Role)
		}
		operations := entry.Operations
		if operations == nil {
			operations = []string{}
		}
		goOperations := rule.Operations
		if goOperations == nil {
			goOperations = []string{}
		}
		if !reflect.DeepEqual(goOperations, operations) {
			t.Fatalf("kind %q operations %v, manifest says %v", entry.Kind, goOperations, operations)
		}
	}
	if _, ok := ClassifyReader("definitely_not_a_kind"); ok {
		t.Fatal("unknown kinds must not classify")
	}
	for _, admitted := range []string{"publication-activate", "publication-auto-activate"} {
		if !AdmittedReaderTrigger("publication_activation", admitted) {
			t.Fatalf("%s must be an admitted reader trigger", admitted)
		}
	}
	if !AdmittedReaderTrigger("publication_rollback", "publication-rollback") {
		t.Fatal("publication-rollback must be an admitted reader trigger")
	}
	if !AdmittedReaderTrigger("site_deactivation", "site-deactivate") {
		t.Fatal("site-deactivate must be an admitted reader trigger")
	}
	if AdmittedReaderTrigger("publication_activation", "document-create") {
		t.Fatal("a reader trigger with an operation outside its allowlist must not be admitted")
	}
	for _, kind := range []string{"publication_snapshot", "publication_build", "publication_build_intent", "site_preview", "site_audience_confirmation"} {
		rule, ok := ClassifyReader(kind)
		if !ok || rule.Role != RoleCandidate {
			t.Fatalf("%s must be candidate, got %v %v", kind, rule.Role, ok)
		}
	}
	if readerProjection.Index.UID != ReaderIndexUID || readerProjection.Index.PrimaryKey != "indexId" || readerProjection.Index.LogicalKey != "documentKey" {
		t.Fatalf("reader index identity drift: %+v", readerProjection.Index)
	}
	if got := ReaderIndexKeyFormat("airplm-help-center", "airplm-v1-normal", "getting-started", "en"); got != "rdr-18-airplm-help-center-16-airplm-v1-normal-15-getting-started-en" {
		t.Fatalf("reader engine key derivation drift: %s", got)
	}
	if derived, ok := ReaderIndexKeyFromLogical("rdr:airplm-help-center:airplm-v1-normal:getting-started:en"); !ok || derived != "rdr-18-airplm-help-center-16-airplm-v1-normal-15-getting-started-en" {
		t.Fatalf("reader logical→engine derivation drift: %s %v", derived, ok)
	}
	// The actual 0026 vocabulary is 'serving'; the contract must never regress
	// to the non-existent 'active' value.
	for _, gate := range []string{
		readerProjection.SourceOfTruth.ActivationGate,
		readerProjection.AccessContext.ActivationGate,
		readerProjection.AccessContext.ServingStateGate,
	} {
		if !strings.Contains(gate, "serving_state='serving'") || strings.Contains(gate, "serving_state='active'") {
			t.Fatalf("reader serving gate drifted: %q", gate)
		}
	}
	// P4-T005 delivered the reader query: the contract names the anonymous
	// searchSite operation and nothing is deferred any more.
	if readerProjection.QueryEntry.HTTPContract != "searchSite" || !reflect.DeepEqual(readerProjection.QueryEntry.DeferredTo, []string{}) {
		t.Fatalf("reader query entry must name searchSite with nothing deferred: %+v", readerProjection.QueryEntry)
	}
	if !manifest.Delivery.IndexWrite["reader"] || manifest.Delivery.ReaderDeliveredIn != "P4-T004" {
		t.Fatalf("delivery reader facts drifted: %+v", manifest.Delivery)
	}
	consumerRegistered := false
	for _, consumer := range manifest.Delivery.Consumers {
		if consumer == ReaderSearchConsumer {
			consumerRegistered = true
		}
	}
	if !consumerRegistered {
		t.Fatalf("manifest consumers %v do not include %s", manifest.Delivery.Consumers, ReaderSearchConsumer)
	}
	// P4-T005 delivered the reader query handler: nothing is deferred.
	if !reflect.DeepEqual(manifest.Delivery.DeferredTo["reader"], []string{}) {
		t.Fatalf("reader deferred delivery drifted: %v", manifest.Delivery.DeferredTo)
	}
}

const readerTestManifest = `{
 "schema":"publication","version":1,"publicationId":"airplm-v1-normal",
 "site":{"siteId":"airplm-help-center","projectId":"airplm"},
 "documents":[
  {"documentId":"getting-started","spaceId":"airplm-help","revision":4,
   "locale":{"target":"en","actual":"en","fallback":false},
   "audience":"Public","title":"Getting Started","route":"/en/v1/getting-started",
   "body":{"schema":"kdoc","version":1,"type":"document","content":[
    {"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"Getting Started"}]},
    {"type":"paragraph","id":"p1","content":[{"type":"text","text":"Install the service"}]}]},
   "bindings":{"assets":[],"snippets":[],"documents":[],"apis":[]}},
  {"documentId":"create-user","spaceId":"airplm-help","revision":3,
   "locale":{"target":"zh-CN","actual":"en","fallback":true},
   "audience":"Public","title":"Create a user","route":"/zh-CN/v1/create-user",
   "body":{"schema":"kdoc","version":1,"type":"document","content":[
    {"type":"paragraph","id":"p2","content":[{"type":"text","text":"Create a user in the console"}]}]},
   "bindings":{"assets":[],"snippets":[],"documents":[],"apis":[]}}
 ]
}`

// TestBuildReaderDocumentsProjectsManifest pins the Manifest V1 → reader
// document mapping: exact revision/title/route/body text, target vs actual
// locale, logical key and engine key, and the absence of Space/editorial
// fields. It also pins deterministic key ordering.
func TestBuildReaderDocumentsProjectsManifest(t *testing.T) {
	documents, err := BuildReaderDocuments("airplm-help-center", "airplm-v1-normal", []byte(readerTestManifest))
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if len(documents) != 2 {
		t.Fatalf("documents %d, want 2", len(documents))
	}
	fallback := documents[0]
	if fallback.DocumentKey != "rdr:airplm-help-center:airplm-v1-normal:create-user:zh-CN" {
		t.Fatalf("order/key drift: %+v", documents)
	}
	if fallback.IndexID != "rdr-18-airplm-help-center-16-airplm-v1-normal-11-create-user-zh-CN" {
		t.Fatalf("engine key %q", fallback.IndexID)
	}
	if fallback.Revision != 3 || fallback.Locale != "zh-CN" || fallback.ActualLocale != "en" || !fallback.LocaleFallback {
		t.Fatalf("fallback locale projection drifted: %+v", fallback)
	}
	if fallback.Title != "Create a user" || fallback.Route != "/zh-CN/v1/create-user" || fallback.BodyText != "Create a user in the console" {
		t.Fatalf("fallback content drifted: %+v", fallback)
	}
	normal := documents[1]
	if normal.DocumentID != "getting-started" || normal.Revision != 4 || normal.LocaleFallback {
		t.Fatalf("normal projection drifted: %+v", normal)
	}
	if normal.BodyText != "Getting Started\nInstall the service" {
		t.Fatalf("body text %q", normal.BodyText)
	}
	for _, document := range documents {
		if document.Schema != "search-projection" || document.Version != 1 || document.Projection != "reader" || document.Kind != "document" {
			t.Fatalf("constants drifted: %+v", document)
		}
		if document.SiteID != "airplm-help-center" || document.PublicationID != "airplm-v1-normal" || document.Audience != "Public" {
			t.Fatalf("identity drifted: %+v", document)
		}
		verdict, issues, err := ValidateReaderDocument(document)
		if err != nil || verdict != VerdictValid {
			t.Fatalf("built document must validate: %v %v %v", verdict, issues, err)
		}
		// No Space/Project/editorial/permission field may exist: the closed
		// schema property set is the allowlist.
		encoded, _ := json.Marshal(document)
		var fields map[string]any
		_ = json.Unmarshal(encoded, &fields)
		allowed := make(map[string]bool, len(readerSchemaFields))
		for _, field := range readerSchemaFields {
			allowed[field] = true
			if isOptionalDocumentField(field) && field != "indexId" {
				continue
			}
			if _, ok := fields[field]; !ok {
				t.Fatalf("projection is missing schema field %q", field)
			}
		}
		for field := range fields {
			if !allowed[field] {
				t.Fatalf("projection field set drifted with unexpected %q: %v", field, fields)
			}
		}
		for _, forbidden := range []string{"spaceId", "projectId", "editorialState", "workingCopyVersion", "approvedRevision", "reviewRevision"} {
			if _, present := fields[forbidden]; present {
				t.Fatalf("reader projection leaked %q", forbidden)
			}
		}
	}
}

func TestBuildReaderDocumentsRejectsWrongSnapshotIdentity(t *testing.T) {
	if _, err := BuildReaderDocuments("other-site", "airplm-v1-normal", []byte(readerTestManifest)); err == nil {
		t.Fatal("a manifest from another site must be rejected")
	}
	if _, err := BuildReaderDocuments("airplm-help-center", "airplm-v1-other", []byte(readerTestManifest)); err == nil {
		t.Fatal("a manifest from another publication must be rejected")
	}
	if _, err := BuildReaderDocuments("airplm-help-center", "airplm-v1-normal", []byte(`{"schema":"publication","version":4}`)); err == nil {
		t.Fatal("an unsupported manifest version must be rejected")
	}
}

// ADR-057: V3 manifests project documents identically to V2 (with excerpts
// ignored for search subjects and no productVersion metadata).
func TestBuildReaderDocumentsAcceptsV3WithoutIndexingExcerpts(t *testing.T) {
	var manifest map[string]any
	if err := json.Unmarshal([]byte(readerTestManifest), &manifest); err != nil {
		t.Fatal(err)
	}
	manifest["version"] = 3
	manifest["excerpts"] = []any{
		map[string]any{
			"sourceBlockId": "excerpt-source",
			"available":     true,
			"target": map[string]any{
				"documentId": "outside-target", "revision": 2,
				"locale": map[string]any{"target": "en", "actual": "en", "fallback": false},
				"title":  "Outside target", "blockId": "p-outside",
				"content": []any{map[string]any{"type": "paragraph", "id": "p-outside", "content": []any{
					map[string]any{"type": "text", "text": "EXCERPT-ONLY-CONTENT"},
				}}},
			},
		},
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	documents, err := BuildReaderDocuments("airplm-help-center", "airplm-v1-normal", raw)
	if err != nil {
		t.Fatalf("V3 manifest rejected by the reader projection: %v", err)
	}
	if len(documents) != 2 {
		t.Fatalf("documents %d, want 2", len(documents))
	}
	for _, document := range documents {
		if strings.Contains(document.BodyText, "EXCERPT-ONLY-CONTENT") {
			t.Fatalf("excerpt content leaked into the reader index: %+v", document)
		}
		verdict, issues, err := ValidateReaderDocument(document)
		if err != nil || verdict != VerdictValid {
			t.Fatalf("built V3 document must validate: %v %v %v", verdict, issues, err)
		}
	}
}

// P3-T033: V2 manifests are projected from documents only. Frozen excerpts are
// presentational content and must never become a second search subject.
func TestBuildReaderDocumentsAcceptsV2WithoutIndexingExcerpts(t *testing.T) {
	var manifest map[string]any
	if err := json.Unmarshal([]byte(readerTestManifest), &manifest); err != nil {
		t.Fatal(err)
	}
	manifest["version"] = 2
	manifest["excerpts"] = []any{
		map[string]any{
			"sourceBlockId": "excerpt-source",
			"available":     true,
			"target": map[string]any{
				"documentId": "outside-target", "revision": 2,
				"locale": map[string]any{"target": "en", "actual": "en", "fallback": false},
				"title":  "Outside target", "blockId": "p-outside",
				"content": []any{map[string]any{"type": "paragraph", "id": "p-outside", "content": []any{
					map[string]any{"type": "text", "text": "EXCERPT-ONLY-CONTENT"},
				}}},
			},
		},
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	documents, err := BuildReaderDocuments("airplm-help-center", "airplm-v1-normal", raw)
	if err != nil {
		t.Fatalf("V2 manifest rejected by the reader projection: %v", err)
	}
	if len(documents) != 2 {
		t.Fatalf("documents %d, want 2", len(documents))
	}
	for _, document := range documents {
		if strings.Contains(document.BodyText, "EXCERPT-ONLY-CONTENT") {
			t.Fatalf("excerpt content leaked into the reader index: %+v", document)
		}
	}
}

func TestBuildReaderDocumentsRejectsDuplicateKeys(t *testing.T) {
	manifest := strings.Replace(readerTestManifest,
		`"documentId":"create-user"`, `"documentId":"getting-started"`, 1)
	manifest = strings.Replace(manifest,
		`"locale":{"target":"zh-CN","actual":"en","fallback":true}`,
		`"locale":{"target":"en","actual":"en","fallback":false}`, 1)
	if _, err := BuildReaderDocuments("airplm-help-center", "airplm-v1-normal", []byte(manifest)); err == nil ||
		!strings.Contains(err.Error(), "duplicate reader document") {
		t.Fatalf("duplicate keys must fail, got %v", err)
	}
}

// TestValidateReaderRejectsInconsistentFallback proves the built bytes cannot
// claim a fallback state the Manifest contradicts.
func TestValidateReaderRejectsInconsistentFallback(t *testing.T) {
	documents, err := BuildReaderDocuments("airplm-help-center", "airplm-v1-normal", []byte(readerTestManifest))
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	broken := documents[0]
	broken.LocaleFallback = false
	verdict, issues, err := ValidateReaderDocument(broken)
	if err != nil || verdict != VerdictInvalid || len(issues) != 1 || issues[0].Path != "/localeFallback" {
		t.Fatalf("fallback mismatch must fail exactly once: %v %v %v", verdict, issues, err)
	}
}

type stubMetaRow struct {
	fn func(dest ...any) error
}

func (r stubMetaRow) Scan(dest ...any) error { return r.fn(dest...) }

type stubMetaQueryer struct {
	queries []string
}

func (q *stubMetaQueryer) Query(_ context.Context, _ string, _ ...any) (pgx.Rows, error) {
	return nil, nil
}

func (q *stubMetaQueryer) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	q.queries = append(q.queries, sql)
	switch {
	case strings.Contains(sql, "FROM sites"):
		return stubMetaRow{fn: func(dest ...any) error {
			*(dest[0].(*string)) = "prj_1"
			pub := "pub_1"
			*(dest[1].(**string)) = &pub
			*(dest[2].(*string)) = "serving"
			return nil
		}}
	case strings.Contains(sql, "FROM site_activation_heads"):
		return stubMetaRow{fn: func(dest ...any) error {
			head := "bld_1"
			*(dest[0].(**string)) = &head
			return nil
		}}
	default:
		return stubMetaRow{fn: func(dest ...any) error {
			*(dest[0].(*string)) = "prj_1"
			*(dest[1].(*string)) = "restricted"
			return nil
		}}
	}
}

func TestLoadServingPublicationMeta_ProjectsAccessModeWithoutFullManifest(t *testing.T) {
	q := &stubMetaQueryer{}
	meta, err := LoadServingPublicationMeta(context.Background(), q, "site_1")
	if err != nil {
		t.Fatalf("LoadServingPublicationMeta error: %v", err)
	}
	if meta == nil || meta.AccessMode != "restricted" || meta.PublicationID != "pub_1" || meta.BuildID != "bld_1" {
		t.Fatalf("unexpected meta: %+v", meta)
	}
	pubQuery := q.queries[len(q.queries)-1]
	if !strings.Contains(pubQuery, "manifest->'site'->'access'->>'mode'") || strings.Contains(pubQuery, "p.manifest\n") {
		t.Fatalf("expected SQL JSONB projection without full p.manifest column, got %q", pubQuery)
	}
}
