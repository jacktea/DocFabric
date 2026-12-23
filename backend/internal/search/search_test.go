package search

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// repoRoot locates the repository from this file, like the KDoc dual-end
// tests: the Go end reads the same shared contract inputs as the Node end.
func repoRoot(t *testing.T) string {
	t.Helper()
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	return filepath.Join(filepath.Dir(thisFile), "..", "..", "..")
}

// TestSharedFixtureMatrix pins both Go validators to the exact verdicts and
// issue lists recorded in the shared isolation matrix; the Node validator runs
// the same entries in scripts/search-projection-contract.mjs.
func TestSharedFixtureMatrix(t *testing.T) {
	root := repoRoot(t)
	matrixBytes, err := os.ReadFile(filepath.Join(root, "packages", "search-projection-schema", "fixtures", "cases.json"))
	if err != nil {
		t.Fatalf("read cases.json: %v", err)
	}
	var matrix struct {
		Entries []struct {
			File       string  `json:"file"`
			Projection string  `json:"projection"`
			Expect     string  `json:"expect"`
			Issues     []Issue `json:"issues"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(matrixBytes, &matrix); err != nil {
		t.Fatalf("parse cases.json: %v", err)
	}
	adminEntries, readerEntries, adminChunkEntries, readerChunkEntries := 0, 0, 0, 0
	for _, entry := range matrix.Entries {
		var verdict string
		var issues []Issue
		switch entry.Projection {
		case "admin":
			adminEntries++
		case "reader":
			readerEntries++
		case "admin_chunk":
			adminChunkEntries++
		case "reader_chunk":
			readerChunkEntries++
		default:
			t.Fatalf("%s: unknown projection %q", entry.File, entry.Projection)
		}
		documentBytes, err := os.ReadFile(filepath.Join(root, "packages", "search-projection-schema", "fixtures", entry.File))
		if err != nil {
			t.Fatalf("read fixture %s: %v", entry.File, err)
		}
		var document any
		if err := json.Unmarshal(documentBytes, &document); err != nil {
			t.Fatalf("parse fixture %s: %v", entry.File, err)
		}
		switch entry.Projection {
		case "admin":
			verdict, issues = ValidateAdmin(document)
		case "reader":
			verdict, issues = ValidateReader(document)
		case "admin_chunk":
			verdict, issues = ValidateAdminChunk(document)
		case "reader_chunk":
			verdict, issues = ValidateReaderChunk(document)
		}
		if verdict != entry.Expect {
			t.Fatalf("%s as %s: verdict %s, want %s (%v)", entry.File, entry.Projection, verdict, entry.Expect, issues)
		}
		expected := entry.Issues
		if expected == nil {
			expected = []Issue{}
		}
		if issues == nil {
			issues = []Issue{}
		}
		if !reflect.DeepEqual(issues, expected) {
			t.Fatalf("%s as %s: issues\n got %v\nwant %v", entry.File, entry.Projection, issues, expected)
		}
		// Validation never mutates the input.
		after, _ := json.Marshal(document)
		var before any
		_ = json.Unmarshal(documentBytes, &before)
		beforeJSON, _ := json.Marshal(before)
		if string(after) != string(beforeJSON) {
			t.Fatalf("%s: validation mutated the input", entry.File)
		}
	}
	if adminEntries == 0 || readerEntries == 0 || adminChunkEntries == 0 || readerChunkEntries == 0 {
		t.Fatalf("shared matrix must cover all projections: admin=%d reader=%d admin_chunk=%d reader_chunk=%d", adminEntries, readerEntries, adminChunkEntries, readerChunkEntries)
	}
}

// TestClassificationMatchesManifest pins the embedded admin classification,
// index identity and filterable attributes to the isolation manifest, so
// neither side can drift without failing `go test`.
func TestClassificationMatchesManifest(t *testing.T) {
	root := repoRoot(t)
	manifestBytes, err := os.ReadFile(filepath.Join(root, "packages", "search-projection-schema", "manifest.json"))
	if err != nil {
		t.Fatalf("read manifest.json: %v", err)
	}
	type manifestProjection struct {
		Projection          string   `json:"projection"`
		EditorialStates     []string `json:"editorialStates"`
		EventClassification []struct {
			Kind       string   `json:"kind"`
			Role       string   `json:"role"`
			Operations []string `json:"operations"`
		} `json:"eventClassification"`
		Index struct {
			UID        string `json:"uid"`
			PrimaryKey string `json:"primaryKey"`
		} `json:"index"`
	}
	var manifest struct {
		Projections []manifestProjection `json:"projections"`
		Delivery    struct {
			IndexWrite map[string]bool `json:"indexWrite"`
			Consumers  []string        `json:"consumers"`
		} `json:"delivery"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		t.Fatalf("parse manifest.json: %v", err)
	}
	var adminProjection *manifestProjection
	for i := range manifest.Projections {
		if manifest.Projections[i].Projection == "admin" {
			adminProjection = &manifest.Projections[i]
		}
	}
	if adminProjection == nil {
		t.Fatal("manifest carries no admin projection")
	}
	if len(adminProjection.EventClassification) != len(AdminClassification) {
		t.Fatalf("classification size %d, manifest has %d", len(AdminClassification), len(adminProjection.EventClassification))
	}
	for _, entry := range adminProjection.EventClassification {
		rule, ok := ClassifyAdmin(entry.Kind)
		if !ok {
			t.Fatalf("manifest kind %q missing from the Go classification", entry.Kind)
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
	if _, ok := ClassifyAdmin("definitely_not_a_kind"); ok {
		t.Fatal("unknown kinds must not classify")
	}
	if got := len(AdminFilterableAttributes); got != 10 {
		t.Fatalf("expected 10 admin filterable attributes, got %d (%v)", got, AdminFilterableAttributes)
	}
	if !AdmittedTrigger("document_working_copy", "draft-save") {
		t.Fatal("draft-save must be an admitted trigger")
	}
	if AdmittedTrigger("document_working_copy", "document-create") {
		t.Fatal("a trigger kind with an operation outside its allowlist must not be admitted")
	}
	if AdmittedTrigger("space_grant", "permissions-update") {
		t.Fatal("permission events must never re-index")
	}
	if !reflect.DeepEqual(adminProjection.EditorialStates, AdminDeclaredStates) {
		t.Fatalf("declared states %v, manifest says %v", AdminDeclaredStates, adminProjection.EditorialStates)
	}
	if adminProjection.Index.UID != AdminIndexUID || adminProjection.Index.PrimaryKey != "indexId" {
		t.Fatalf("index identity drift: %s / %s", adminProjection.Index.UID, adminProjection.Index.PrimaryKey)
	}
	// The engine key is the canonical bijective encoding of the logical key.
	if got := IndexKeyFormat("airplm", "getting-started", "en"); got != "adm-6-airplm-15-getting-started-en" {
		t.Fatalf("engine key derivation drift: %s", got)
	}
	if derived, ok := IndexKeyFromLogical("adm:airplm:getting-started:en"); !ok || derived != "adm-6-airplm-15-getting-started-en" {
		t.Fatalf("logical→engine derivation drift: %s %v", derived, ok)
	}
	// The delivered consumer identities are pinned on both ends too: P4-T004
	// added the reader write, which must not be rolled back here.
	if !manifest.Delivery.IndexWrite["admin"] || !manifest.Delivery.IndexWrite["reader"] {
		t.Fatalf("delivery indexWrite drift: %v", manifest.Delivery.IndexWrite)
	}
	consumerRegistered := false
	for _, consumer := range manifest.Delivery.Consumers {
		if consumer == AdminSearchConsumer {
			consumerRegistered = true
		}
	}
	if !consumerRegistered {
		t.Fatalf("manifest consumers %v do not include %s", manifest.Delivery.Consumers, AdminSearchConsumer)
	}
}

// TestPlainText pins the WorkingCopy body → searchable text extraction: the
// contract fixes the source, this walker fixes the order and coverage.
func TestPlainText(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 2},
				"content": []any{
					map[string]any{"type": "text", "text": "Install "},
					map[string]any{"type": "text", "text": "AirPLM", "marks": []any{map[string]any{"type": "bold"}}},
				}},
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{
				map[string]any{"type": "text", "text": "Sign in, "},
				map[string]any{"type": "hardBreak"},
				map[string]any{"type": "text", "text": "then pick a space."},
				map[string]any{"type": "mention", "attrs": map[string]any{"userId": "u_1"}},
			}},
			map[string]any{"type": "codeBlock", "id": "c1", "attrs": map[string]any{"language": "sh"},
				"content": []any{map[string]any{"type": "text", "text": "docfabric serve"}}},
			map[string]any{"type": "bulletList", "id": "l1", "content": []any{
				map[string]any{"type": "listItem", "id": "li1", "content": []any{
					map[string]any{"type": "paragraph", "id": "p2", "content": []any{
						map[string]any{"type": "text", "text": "First step"},
					}},
				}},
			}},
			map[string]any{"type": "table", "id": "t1", "content": []any{
				map[string]any{"type": "tableRow", "id": "tr1", "content": []any{
					map[string]any{"type": "tableCell", "id": "tc1", "content": []any{
						map[string]any{"type": "paragraph", "id": "p3", "content": []any{
							map[string]any{"type": "text", "text": "Cell text"},
						}},
					}},
				}},
			}},
			map[string]any{"type": "image", "id": "i1", "attrs": map[string]any{"assetId": "a_1", "altText": "Architecture diagram"}},
			map[string]any{"type": "tabs", "id": "tb1", "content": []any{
				map[string]any{"type": "tab", "id": "tab1", "attrs": map[string]any{"label": "Cloud"},
					"content": []any{map[string]any{"type": "paragraph", "id": "p4", "content": []any{
						map[string]any{"type": "text", "text": "Hosted setup"},
					}}},
				},
			}},
			map[string]any{"type": "details", "id": "d1", "attrs": map[string]any{"summary": "Troubleshooting"},
				"content": []any{map[string]any{"type": "paragraph", "id": "p5", "content": []any{
					map[string]any{"type": "text", "text": "Check logs"},
				}}},
			},
			map[string]any{"type": "snippetRef", "id": "s1", "attrs": map[string]any{"snippetId": "sn_1", "revision": 3}},
			map[string]any{"type": "mathBlock", "id": "m1", "attrs": map[string]any{"latex": "E = mc^2"}},
			map[string]any{"type": "mermaidBlock", "id": "mmd1", "attrs": map[string]any{"code": "flowchart LR\nA-->B"}},
			map[string]any{"type": "paragraph", "id": "p6", "content": []any{
				map[string]any{"type": "text", "text": "Inline "},
				map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": "a^2+b^2=c^2"}},
			}},
			map[string]any{"type": "divider", "id": "dv1"},
		},
	}
	want := "Install AirPLM\nSign in, \nthen pick a space.\ndocfabric serve\nFirst step\nCell text\nArchitecture diagram\nCloud\nHosted setup\nTroubleshooting\nCheck logs\nE = mc^2\nflowchart LR\nA-->B\nInline a^2+b^2=c^2"
	if got := PlainText(body); got != want {
		t.Fatalf("PlainText mismatch:\n got %q\nwant %q", got, want)
	}
	if got := PlainText(map[string]any{"content": []any{}}); got != "" {
		t.Fatalf("empty body must project empty text, got %q", got)
	}
	if got := PlainText(nil); got != "" {
		t.Fatalf("nil body must project empty text, got %q", got)
	}
}

// TestBuildAdminDocumentProjectsWorkingCopyTruth pins the projection field
// mapping, including the nonce (not ETag) working-copy version and the exact
// key shape.
func TestBuildAdminDocumentProjectsWorkingCopyTruth(t *testing.T) {
	owner := "u_writer"
	approved := int64(4)
	truth := TruthRow{
		DocumentID: "getting-started", ProjectID: "airplm", SpaceID: "airplm-help",
		OwnerUserID: &owner, Locale: "en", EditorialState: "draft",
		Approved: &approved, WCVersion: "5f1c9a2b7d", Title: "Getting Started",
		Audience:  "Public",
		Body:      []byte(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Install the service"}]}]}`),
		UpdatedAt: time.Date(2026, 11, 2, 5, 12, 44, 123456000, time.UTC),
	}
	document, err := BuildAdminDocument(truth)
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if document.DocumentKey != "adm:airplm:getting-started:en" {
		t.Fatalf("key %q", document.DocumentKey)
	}
	if document.BodyText != "Install the service" {
		t.Fatalf("bodyText %q", document.BodyText)
	}
	if document.WorkingCopyVersion != "5f1c9a2b7d" || document.UpdatedAt != "2026-11-02T05:12:44.123456Z" {
		t.Fatalf("truth basis drifted: %+v", document)
	}
	verdict, issues, err := ValidateAdminDocument(document)
	if err != nil || verdict != VerdictValid {
		t.Fatalf("built document must validate: %v %v %v", verdict, issues, err)
	}
	// A draft whose pointer contract is broken must never reach the index.
	broken := document
	broken.EditorialState = "in_review"
	broken.ReviewRevision = nil
	verdict, issues, _ = ValidateAdminDocument(broken)
	if verdict != VerdictInvalid || len(issues) != 1 || issues[0].Message != "in_review requires an exact review target revision" {
		t.Fatalf("in_review without target must fail exactly once: %v %v", verdict, issues)
	}
	// No permission-shaped field exists on the projection: the closed schema
	// property set is the allowlist.
	encoded, _ := json.Marshal(document)
	var fields map[string]any
	_ = json.Unmarshal(encoded, &fields)
	allowed := make(map[string]bool, len(adminSchemaFields))
	for _, field := range adminSchemaFields {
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
}

// TestSearchReaderRequestShape pins the reader query path, the head-bound
// filter and the shared <mark> highlight contract (P4-T005). The reader index
// is never the admin index and the filter is built by the caller from the
// database head, never from index content.
func TestSearchReaderRequestShape(t *testing.T) {
	var gotPath, gotMethod string
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotMethod = r.URL.Path, r.Method
		raw, _ := io.ReadAll(r.Body)
		_ = r.Body.Close()
		if err := json.Unmarshal(raw, &gotBody); err != nil {
			t.Errorf("search request body is not JSON: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"hits": []map[string]any{
				{
					"documentKey":    "rdr:site-1:pub-1:doc-1:en",
					"indexId":        "rdr-6-site-1-5-pub-1-5-doc-1-en",
					"kind":           "document",
					"siteId":         "site-1",
					"publicationId":  "pub-1",
					"documentId":     "doc-1",
					"revision":       3,
					"locale":         "en",
					"actualLocale":   "en",
					"localeFallback": false,
					"title":          "Reader guide",
					"bodyText":       "Version three body",
					"route":          "/reader-guide",
					"audience":       "Public",
				},
			},
			"query":              "guide",
			"offset":             0,
			"limit":              20,
			"estimatedTotalHits": 1,
			"totalHits":          1,
			"facetDistribution":  map[string]any{"kind": map[string]any{"document": 1}},
		})
	}))
	defer server.Close()
	engine, err := NewMeili(MeiliConfig{Endpoint: server.URL, APIKey: "unit-key"})
	if err != nil {
		t.Fatal(err)
	}
	result, err := engine.SearchReader(context.Background(), SearchQueryParams{
		Q:                     "guide",
		Filter:                `siteId = "site-1" AND publicationId = "pub-1"`,
		Offset:                0,
		Limit:                 20,
		Facets:                []string{"kind", "locale"},
		AttributesToHighlight: []string{"title", "bodyText"},
		AttributesToCrop:      []string{"bodyText"},
		CropLength:            160,
	})
	if err != nil {
		t.Fatal(err)
	}
	if gotMethod != "POST" || gotPath != "/indexes/"+ReaderIndexUID+"/search" {
		t.Fatalf("reader search must hit its own index search path: %s %s", gotMethod, gotPath)
	}
	if gotBody["filter"] != `siteId = "site-1" AND publicationId = "pub-1"` {
		t.Fatalf("head-bound filter missing from request body: %v", gotBody["filter"])
	}
	if gotBody["highlightPreTag"] != "<mark>" || gotBody["highlightPostTag"] != "</mark>" {
		t.Fatalf("highlight tags drifted: %v", gotBody)
	}
	if len(result.Hits) != 1 || result.Hits[0].DocumentID != "doc-1" || result.Hits[0].Revision != 3 {
		t.Fatalf("unexpected reader hits: %+v", result.Hits)
	}
	if result.TotalHits != 1 || result.FacetDistribution["kind"]["document"] != 1 {
		t.Fatalf("unexpected reader totals/facets: %d %v", result.TotalHits, result.FacetDistribution)
	}
}

func TestPlainTextWithDrawingsAndProjectors(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p1",
				"content": []any{map[string]any{"type": "text", "text": "Service Overview"}},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_1",
				"attrs": map[string]any{
					"drawingId": "drw_topo",
					"version":   float64(2),
					"title":     "Edge Topology",
				},
			},
			map[string]any{
				"type": "callout",
				"id":   "c1",
				"attrs": map[string]any{
					"tone": "info",
				},
				"content": []any{
					map[string]any{
						"type": "drawingBlock",
						"id":   "blk_drw_2",
						"attrs": map[string]any{
							"drawingId": "drw_flow",
							"version":   float64(1),
							"title":     "",
						},
					},
				},
			},
		},
	}

	refs := CollectDrawingRefs(body)
	if len(refs) != 2 {
		t.Fatalf("CollectDrawingRefs len = %d, want 2 (%+v)", len(refs), refs)
	}

	texts := map[string]string{
		DrawingTextKey("drw_topo", 2): "API Gateway Kafka Broker",
		DrawingTextKey("drw_flow", 1): "Auth Check JWT Issue",
	}

	plain := PlainTextWithDrawings(body, texts)
	for _, want := range []string{"Service Overview", "Edge Topology", "API Gateway", "Kafka Broker", "Auth Check", "JWT Issue"} {
		if !strings.Contains(plain, want) {
			t.Fatalf("PlainTextWithDrawings missing %q in %q", want, plain)
		}
	}
	if strings.Contains(plain, "drw_topo") || strings.Contains(plain, "drw_flow") {
		t.Fatalf("PlainTextWithDrawings leaked internal drawingId: %q", plain)
	}

	rawBody, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	if len(CollectDrawingRefsFromRaw(rawBody)) != 2 {
		t.Fatalf("CollectDrawingRefsFromRaw did not detect both drawing refs")
	}
	if len(CollectDrawingRefsFromRaw([]byte(`{"type":"document","content":[]}`))) != 0 {
		t.Fatalf("expected empty refs when drawingBlock absent")
	}

	// A Publication Manifest nests the KDoc bodies under documents[*].body.
	// Scanning the manifest envelope directly used to find no refs, which left
	// the reader index without any drawing extracted text (P2-T126).
	manifest, err := json.Marshal(map[string]any{
		"schema":  "publication",
		"version": 3,
		"documents": []any{
			map[string]any{"documentId": "doc_arch", "body": body},
			map[string]any{
				"documentId": "doc_empty",
				"body": map[string]any{
					"schema":  "kdoc",
					"version": float64(1),
					"type":    "document",
					"content": []any{},
				},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	manifestRefs, err := CollectDrawingRefsFromPublicationManifest(manifest)
	if err != nil {
		t.Fatalf("CollectDrawingRefsFromPublicationManifest: %v", err)
	}
	if len(manifestRefs) != 2 {
		t.Fatalf("manifest refs len = %d, want 2 (%+v)", len(manifestRefs), manifestRefs)
	}
	if _, err := CollectDrawingRefsFromPublicationManifest([]byte(`{"documents":"broken"}`)); err == nil {
		t.Fatalf("expected a parse error for a malformed manifest")
	}

	truth := TruthRow{
		DocumentID:     "doc_arch",
		ProjectID:      "proj_1",
		SpaceID:        "sp_1",
		Locale:         "en",
		EditorialState: "draft",
		WCVersion:      "v1",
		Title:          "Architecture",
		Audience:       "Public",
		Body:           rawBody,
		UpdatedAt:      time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC),
	}
	adminDoc, err := BuildAdminDocumentWithDrawings(truth, texts)
	if err != nil {
		t.Fatalf("BuildAdminDocumentWithDrawings: %v", err)
	}
	if !strings.Contains(adminDoc.BodyText, "Kafka Broker") || !strings.Contains(adminDoc.BodyText, "Edge Topology") {
		t.Fatalf("admin BodyText missing drawing text: %q", adminDoc.BodyText)
	}

	manifestBytes, err := json.Marshal(map[string]any{
		"schema":        "publication",
		"version":       3,
		"publicationId": "pub_1",
		"site": map[string]any{
			"siteId":    "site_1",
			"projectId": "proj_1",
		},
		"documents": []any{
			map[string]any{
				"documentId": "doc_arch",
				"spaceId":    "sp_1",
				"revision":   1,
				"locale": map[string]any{
					"target":   "en",
					"actual":   "en",
					"fallback": false,
				},
				"title":    "Architecture",
				"route":    "/architecture",
				"audience": "Public",
				"body":     body,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	readerDocs, err := BuildReaderDocumentsWithDrawings("site_1", "pub_1", manifestBytes, texts)
	if err != nil || len(readerDocs) != 1 {
		t.Fatalf("BuildReaderDocumentsWithDrawings err=%v docs=%d", err, len(readerDocs))
	}
	if !strings.Contains(readerDocs[0].BodyText, "Kafka Broker") || !strings.Contains(readerDocs[0].BodyText, "JWT Issue") {
		t.Fatalf("reader BodyText missing drawing text: %q", readerDocs[0].BodyText)
	}

	chunks, err := BuildAdminDocumentChunks(truth, "text-embedding-3-small:1536", ChunkOptions{DrawingTexts: texts})
	if err != nil || len(chunks) == 0 {
		t.Fatalf("BuildAdminDocumentChunks err=%v chunks=%d", err, len(chunks))
	}
	joinedChunks := ""
	for _, c := range chunks {
		joinedChunks += c.BodyText + "\n"
	}
	if !strings.Contains(joinedChunks, "Kafka Broker") || !strings.Contains(joinedChunks, "Edge Topology") {
		t.Fatalf("chunks missing drawing text: %q", joinedChunks)
	}
}

func TestMeiliEnsureIndexCachesPerProcessAndRetriesOnFailure(t *testing.T) {
	var createAdmin atomic.Int32
	var createReader atomic.Int32
	var failFirst atomic.Bool
	failFirst.Store(true)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/indexes":
			var body struct {
				UID string `json:"uid"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.UID == AdminIndexUID && failFirst.CompareAndSwap(true, false) {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"code":"internal"}`))
				return
			}
			if body.UID == AdminIndexUID {
				createAdmin.Add(1)
			} else if body.UID == ReaderIndexUID {
				createReader.Add(1)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"uid": body.UID})
		case r.Method == http.MethodPut && strings.Contains(r.URL.Path, "/settings/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": 1})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/tasks/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "succeeded"})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client, err := NewMeili(MeiliConfig{Endpoint: srv.URL, Timeout: 2 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.EnsureAdminIndex(context.Background()); err == nil {
		t.Fatal("expected initial EnsureAdminIndex failure to propagate without poisoning cache")
	}

	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := client.EnsureAdminIndex(context.Background()); err != nil {
				t.Errorf("EnsureAdminIndex failed: %v", err)
			}
			if err := client.EnsureReaderIndex(context.Background()); err != nil {
				t.Errorf("EnsureReaderIndex failed: %v", err)
			}
		}()
	}
	wg.Wait()

	if got := createAdmin.Load(); got != 1 {
		t.Fatalf("EnsureAdminIndex hit Meili %d times after recovery, want 1", got)
	}
	if got := createReader.Load(); got != 1 {
		t.Fatalf("EnsureReaderIndex hit Meili %d times, want 1", got)
	}
}

func TestAddAdminBatchAndDeleteAdminFamilies(t *testing.T) {
	var postCount atomic.Int32
	var deleteFilters []string
	var lastAdded []map[string]any
	var mu sync.Mutex

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+AdminIndexUID+"/documents":
			postCount.Add(1)
			var docs []map[string]any
			if err := json.NewDecoder(r.Body).Decode(&docs); err != nil {
				t.Fatalf("decode batch docs: %v", err)
			}
			mu.Lock()
			lastAdded = docs
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": 1})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes/"+AdminIndexUID+"/documents/delete":
			var body struct {
				Filter string `json:"filter"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatalf("decode delete filter: %v", err)
			}
			mu.Lock()
			deleteFilters = append(deleteFilters, body.Filter)
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": 2})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/tasks/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "succeeded"})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	engine, err := NewMeili(MeiliConfig{Endpoint: srv.URL, APIKey: "unit-key"})
	if err != nil {
		t.Fatal(err)
	}

	doc, err := BuildAdminDocument(TruthRow{
		DocumentID: "doc-1", ProjectID: "proj-1", SpaceID: "sp-1", Locale: "en",
		EditorialState: "draft", WCVersion: "v1", Title: "Doc One", Audience: "Public",
		Body:      []byte(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Hello"}]}]}`),
		UpdatedAt: time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}
	faq, err := BuildAdminFaqDocument(AdminFaqTruthRow{
		FaqID: "faq-1", ProjectID: "proj-1", Locale: "en", State: "draft",
		WCVersion: "fv1", Title: "FAQ One?", Audience: "Public",
		Answer:      []byte(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p2","content":[{"type":"text","text":"Answer"}]}]}`),
		CategoryIDs: []byte(`[]`),
		UpdatedAt:   time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}
	apiDoc, err := BuildAdminAPIDocument(AdminAPITruthRow{
		APIDefinitionID: "api-1", ProjectID: "proj-1", Name: "Orders API",
		Description: "Orders spec", Lifecycle: "active",
		UpdatedAt: time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Invalid document must reject before any HTTP request is sent.
	badDoc := doc
	badDoc.EditorialState = "in_review"
	badDoc.ReviewRevision = nil
	if err := engine.AddAdminBatch(context.Background(), []AdminDocument{badDoc}, []AdminFaqDocument{faq}, []AdminAPIDocument{apiDoc}); err == nil {
		t.Fatal("expected AddAdminBatch to reject invalid admin document before HTTP")
	}
	if postCount.Load() != 0 {
		t.Fatalf("expected 0 HTTP requests on validation failure, got %d", postCount.Load())
	}

	// Valid mixed Document/FAQ/API batch sends a single POST request.
	if err := engine.AddAdminBatch(context.Background(), []AdminDocument{doc}, []AdminFaqDocument{faq}, []AdminAPIDocument{apiDoc}); err != nil {
		t.Fatalf("AddAdminBatch failed: %v", err)
	}
	if postCount.Load() != 1 {
		t.Fatalf("expected 1 batched POST request, got %d", postCount.Load())
	}
	mu.Lock()
	if len(lastAdded) != 3 {
		t.Fatalf("expected 3 documents in single POST payload, got %d", len(lastAdded))
	}
	mu.Unlock()

	// Family deletions: single ID uses '=', multiple deduplicated IDs use 'IN [...]'.
	if err := engine.DeleteAdminDocumentFamilies(context.Background(), []string{"doc-1", "doc-1", ""}); err != nil {
		t.Fatalf("single DeleteAdminDocumentFamilies failed: %v", err)
	}
	if err := engine.DeleteAdminFaqFamilies(context.Background(), []string{"faq-1", "faq-2", "faq-1"}); err != nil {
		t.Fatalf("multi DeleteAdminFaqFamilies failed: %v", err)
	}
	if err := engine.DeleteAdminAPIFamilies(context.Background(), []string{"api-1", "api-2"}); err != nil {
		t.Fatalf("multi DeleteAdminAPIFamilies failed: %v", err)
	}

	mu.Lock()
	gotFilters := append([]string(nil), deleteFilters...)
	mu.Unlock()
	wantFilters := []string{
		`documentId = "doc-1"`,
		`faqId IN ["faq-1", "faq-2"]`,
		`apiDefinitionId IN ["api-1", "api-2"]`,
	}
	if !reflect.DeepEqual(gotFilters, wantFilters) {
		t.Fatalf("delete filters = %v, want %v", gotFilters, wantFilters)
	}
}
