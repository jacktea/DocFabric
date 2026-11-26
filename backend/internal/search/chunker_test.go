package search

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestChunkKDocBodyHeadingTreeAtomicBlocksAndOverlap(t *testing.T) {
	longCode := strings.Repeat("fmt.Println(\"hello\")\n", 15)
	body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h1",
				"attrs":   map[string]any{"level": 1},
				"content": []any{map[string]any{"type": "text", "text": "Authentication"}},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p1",
				"content": []any{map[string]any{"type": "text", "text": "First short intro paragraph."}},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p2",
				"content": []any{map[string]any{"type": "text", "text": "Second paragraph with details."}},
			},
			map[string]any{
				"type":    "codeBlock",
				"id":      "cb1",
				"attrs":   map[string]any{"language": "go"},
				"content": []any{map[string]any{"type": "text", "text": longCode}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h2",
				"attrs":   map[string]any{"level": 2},
				"content": []any{map[string]any{"type": "text", "text": "Token Rotation"}},
			},
			map[string]any{
				"type":  "callout",
				"id":    "co1",
				"attrs": map[string]any{"kind": "warning"},
				"content": []any{
					map[string]any{"type": "paragraph", "id": "cop1", "content": []any{map[string]any{"type": "text", "text": "Rotate keys regularly."}}},
				},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl1",
				"content": []any{
					map[string]any{"type": "tableRow", "id": "tr1", "content": []any{
						map[string]any{"type": "tableCell", "id": "tc1", "content": []any{
							map[string]any{"type": "paragraph", "id": "tp1", "content": []any{map[string]any{"type": "text", "text": "TTL 30d"}}},
						}},
					}},
				},
			},
			map[string]any{
				"type": "steps",
				"id":   "st1",
				"content": []any{
					map[string]any{"type": "step", "id": "step1", "content": []any{
						map[string]any{"type": "paragraph", "id": "sp1", "content": []any{map[string]any{"type": "text", "text": "Step one issue new token"}}},
					}},
				},
			},
		},
	}

	// Small threshold triggers split before oversized atomic codeBlock, preserving overlap and atomic blocks.
	chunks := ChunkKDocBody(body, ChunkOptions{MaxChunkRunes: 120})
	if len(chunks) < 3 {
		t.Fatalf("expected at least 3 chunks, got %d: %+v", len(chunks), chunks)
	}
	if !reflect.DeepEqual(chunks[0].HeadingPath, []string{"Authentication"}) {
		t.Fatalf("chunk 0 headingPath = %v", chunks[0].HeadingPath)
	}
	if chunks[0].StartBlockID == nil || *chunks[0].StartBlockID != "h1" {
		t.Fatalf("chunk 0 startBlockId = %v", chunks[0].StartBlockID)
	}
	// Find codeBlock chunk and verify it kept the entire code block intact in one chunk.
	codeChunks := 0
	for _, c := range chunks {
		for _, bid := range c.BlockIDs {
			if bid == "cb1" {
				codeChunks++
				if !strings.Contains(c.BodyText, strings.TrimRight(longCode, "\n")) {
					t.Fatalf("codeBlock split or truncated in chunk: %q", c.BodyText)
				}
			}
		}
	}
	if codeChunks != 1 {
		t.Fatalf("expected atomic codeBlock in exactly 1 chunk, got %d", codeChunks)
	}

	// Verify nested heading path for H2 under H1.
	foundH2 := false
	for _, c := range chunks {
		if reflect.DeepEqual(c.HeadingPath, []string{"Authentication", "Token Rotation"}) {
			foundH2 = true
			if c.StartBlockID == nil || *c.StartBlockID != "h2" {
				t.Fatalf("H2 chunk should start at h2, got %v", c.StartBlockID)
			}
		}
	}
	if !foundH2 {
		t.Fatalf("missing nested H1 > H2 headingPath in %+v", chunks)
	}
}

func TestBuildAdminAndReaderChunksValidation(t *testing.T) {
	modelKey := EmbeddingModelKey("https://api.openai.com/v1", "text-embedding-3-small", 1536)
	now := time.Date(2026, 11, 26, 10, 0, 0, 0, time.UTC)

	docTruth := TruthRow{
		DocumentID:     "doc-1",
		ProjectID:      "proj-1",
		SpaceID:        "sp-1",
		Locale:         "en-US",
		EditorialState: "draft",
		WCVersion:      "wc_1",
		Title:          "Guide",
		Audience:       "Public",
		Body:           []byte(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Hello chunk"}]}]}`),
		UpdatedAt:      now,
	}
	docChunks, err := BuildAdminDocumentChunks(docTruth, modelKey, ChunkOptions{})
	if err != nil || len(docChunks) != 1 {
		t.Fatalf("BuildAdminDocumentChunks: err=%v len=%d", err, len(docChunks))
	}
	if v, issues, err := ValidateAdminChunkDocument(docChunks[0]); err != nil || v != VerdictValid {
		t.Fatalf("admin doc chunk invalid: err=%v v=%s issues=%v", err, v, issues)
	}

	faqTruth := AdminFaqTruthRow{
		FaqID:       "faq-1",
		ProjectID:   "proj-1",
		Locale:      "en-US",
		State:       "approved",
		WCVersion:   "fwc_1",
		Title:       "What is DocFabric?",
		Audience:    "Public",
		Answer:      []byte(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"fp1","content":[{"type":"text","text":"A knowledge base."}]}]}`),
		CategoryIDs: []byte(`["cat-1"]`),
		UpdatedAt:   now,
	}
	faqChunks, err := BuildAdminFaqChunks(faqTruth, modelKey)
	if err != nil || len(faqChunks) != 1 {
		t.Fatalf("BuildAdminFaqChunks: err=%v len=%d", err, len(faqChunks))
	}
	if v, issues, err := ValidateAdminChunkDocument(faqChunks[0]); err != nil || v != VerdictValid {
		t.Fatalf("admin faq chunk invalid: err=%v v=%s issues=%v", err, v, issues)
	}

	apiChunks := BuildAdminAPIChunks(AdminAPITruthRow{
		APIDefinitionID: "api-1",
		ProjectID:       "proj-1",
		Name:            "Orders API",
		Description:     "Manage orders",
		Lifecycle:       "active",
		UpdatedAt:       now,
	}, modelKey)
	if len(apiChunks) != 1 || apiChunks[0].Locale != "und" {
		t.Fatalf("unexpected admin api chunk: %+v", apiChunks)
	}
	if v, issues, err := ValidateAdminChunkDocument(apiChunks[0]); err != nil || v != VerdictValid {
		t.Fatalf("admin api chunk invalid: err=%v v=%s issues=%v", err, v, issues)
	}
}

func TestChunkManifestMatches(t *testing.T) {
	root := repoRoot(t)
	manifestBytes, err := os.ReadFile(filepath.Join(root, "packages", "search-projection-schema", "manifest.json"))
	if err != nil {
		t.Fatalf("read manifest.json: %v", err)
	}
	var manifest struct {
		ChunkProjections []struct {
			Projection string `json:"projection"`
			Index      struct {
				UID        string   `json:"uid"`
				PrimaryKey string   `json:"primaryKey"`
				LogicalKey string   `json:"logicalKey"`
				Embedders  []string `json:"embedders"`
			} `json:"index"`
		} `json:"chunkProjections"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		t.Fatalf("parse manifest: %v", err)
	}
	if len(manifest.ChunkProjections) != 2 {
		t.Fatalf("expected 2 chunkProjections, got %d", len(manifest.ChunkProjections))
	}
	if manifest.ChunkProjections[0].Index.UID != AdminChunkIndexUID || manifest.ChunkProjections[1].Index.UID != ReaderChunkIndexUID {
		t.Fatalf("chunk index uids drifted: %+v", manifest.ChunkProjections)
	}
	expectedEmbedders := []string{"vec_d384", "vec_d512", "vec_d768", "vec_d1024", "vec_d1536", "vec_d3072"}
	for _, cp := range manifest.ChunkProjections {
		if cp.Index.PrimaryKey != "indexId" || cp.Index.LogicalKey != "chunkKey" {
			t.Fatalf("chunk index keys drifted: %+v", cp.Index)
		}
		if !reflect.DeepEqual(cp.Index.Embedders, expectedEmbedders) {
			t.Fatalf("chunk embedders drifted: %v", cp.Index.Embedders)
		}
	}
}

func TestPrepareMeiliChunkPayloadsSetsExplicitNullOptOuts(t *testing.T) {
	chunks := []AdminChunkDocument{
		{
			ChunkKey: "admc:p1:document:d1:en:0",
			Vectors: map[string][]float32{
				"vec_d1024": make([]float32, 1024),
			},
		},
	}
	payloads, err := prepareMeiliChunkPayloads(chunks)
	if err != nil {
		t.Fatalf("prepareMeiliChunkPayloads: %v", err)
	}
	vecMap, ok := payloads[0]["_vectors"].(map[string]any)
	if !ok {
		t.Fatalf("expected _vectors map, got %T", payloads[0]["_vectors"])
	}
	if len(vecMap) != len(SupportedChunkDimensions) {
		t.Fatalf("expected %d embedder entries, got %d", len(SupportedChunkDimensions), len(vecMap))
	}
	for _, dim := range SupportedChunkDimensions {
		name := fmt.Sprintf("vec_d%d", dim)
		if dim == 1024 {
			if vecMap[name] == nil {
				t.Fatalf("expected active %s vector, got nil", name)
			}
		} else if vecMap[name] != nil {
			t.Fatalf("expected inactive %s to be nil opt-out, got %v", name, vecMap[name])
		}
	}
}
