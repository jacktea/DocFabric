package nativepkg

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func strPtr(s string) *string { return &s }
func intPtr(i int) *int       { return &i }
func int64Ptr(i int64) *int64 { return &i }

func mustSHA256Bytes(t *testing.T, data []byte) string {
	t.Helper()
	var buf bytes.Buffer
	sw, err := NewStreamWriter(&buf, WriterConfig{
		Kind:        KindDocument,
		Scope:       ScopeDocument,
		ContentMode: ContentModeWorkingCopy,
	})
	if err != nil {
		t.Fatal(err)
	}
	ref, err := sw.WriteBlobBytes(data, DefaultMaxAssetBytes)
	if err != nil {
		t.Fatal(err)
	}
	return ref.SHA256
}

func buildAll23BlocksKDoc() map[string]any {
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "heading",
				"id":   "blk_heading_1",
				"attrs": map[string]any{
					"level":          float64(1),
					"align":          "left",
					"indent":         float64(1),
					"numbering":      true,
					"numberingStart": float64(3),
				},
				"content": []any{
					map[string]any{"type": "text", "text": "Title "},
					map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": "E=mc^2"}},
				},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "blk_para_marks",
				"attrs": map[string]any{
					"align":  "justify",
					"indent": float64(2),
				},
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Styled",
						"marks": []any{
							map[string]any{"type": "bold"},
							map[string]any{"type": "italic"},
							map[string]any{"type": "underline"},
							map[string]any{"type": "strike"},
							map[string]any{"type": "code"},
							map[string]any{
								"type":  "highlight",
								"attrs": map[string]any{"color": "#FFEE00", "opacity": float64(80)},
							},
							map[string]any{
								"type":  "textStyle",
								"attrs": map[string]any{"color": "#112233", "fontSize": float64(16)},
							},
						},
					},
					map[string]any{"type": "hardBreak"},
					map[string]any{
						"type": "text",
						"text": "External",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "https://example.com/docs"}},
						},
					},
					map[string]any{"type": "text", "text": " "},
					map[string]any{
						"type": "text",
						"text": "InternalDoc",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_101",
									"documentId":   "doc_2",
									"blockId":      "blk_target_2",
								},
							},
						},
					},
					map[string]any{"type": "mention", "attrs": map[string]any{"userId": "usr_alice"}},
				},
			},
			map[string]any{
				"type": "blockquote",
				"id":   "blk_quote_1",
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      "blk_quote_para",
						"content": []any{map[string]any{"type": "text", "text": "Quoted text"}},
					},
				},
			},
			map[string]any{
				"type":  "codeBlock",
				"id":    "blk_code_1",
				"attrs": map[string]any{"language": "go", "wrap": true},
				"content": []any{
					map[string]any{"type": "text", "text": "fmt.Println(\"ok\")"},
				},
			},
			map[string]any{
				"type": "divider",
				"id":   "blk_div_1",
			},
			map[string]any{
				"type": "bulletList",
				"id":   "blk_blist_1",
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "blk_bli_1",
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_bli_p1",
								"content": []any{map[string]any{"type": "text", "text": "Bullet item"}},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "blk_olist_1",
				"attrs": map[string]any{"start": float64(5)},
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "blk_oli_1",
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_oli_p1",
								"content": []any{map[string]any{"type": "text", "text": "Ordered item"}},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "taskList",
				"id":   "blk_tlist_1",
				"content": []any{
					map[string]any{
						"type":  "taskItem",
						"id":    "blk_ti_1",
						"attrs": map[string]any{"checked": true},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_ti_p1",
								"content": []any{map[string]any{"type": "text", "text": "Task done"}},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "image",
				"id":   "blk_img_1",
				"attrs": map[string]any{
					"assetId": "asset_img_1",
					"altText": "Diagram",
					"width":   float64(640),
					"height":  float64(480),
					"align":   "center",
				},
			},
			map[string]any{
				"type":  "attachment",
				"id":    "blk_att_1",
				"attrs": map[string]any{"assetId": "asset_pdf_1"},
			},
			map[string]any{
				"type": "table",
				"id":   "blk_tbl_1",
				"attrs": map[string]any{
					"borderStyle":   "dashed",
					"borderWidth":   float64(2),
					"borderColor":   "#334455",
					"borderOpacity": float64(75),
				},
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "blk_tr_1",
						"content": []any{
							map[string]any{
								"type": "tableHeader",
								"id":   "blk_th_1",
								"attrs": map[string]any{
									"colspan":           float64(2),
									"colwidth":          []any{float64(120), float64(180)},
									"backgroundColor":   "#F0F4F8",
									"backgroundOpacity": float64(90),
									"borderStyle":       "solid",
									"borderWidth":       float64(1),
									"borderColor":       "#CCCCCC",
									"borderOpacity":     float64(100),
								},
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "blk_th_p1",
										"content": []any{map[string]any{"type": "text", "text": "Header"}},
									},
								},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "blk_tr_2",
						"content": []any{
							map[string]any{
								"type":  "tableCell",
								"id":    "blk_td_1",
								"attrs": map[string]any{"colspan": float64(1), "rowspan": float64(1)},
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "blk_td_p1",
										"content": []any{map[string]any{"type": "text", "text": "Cell A"}},
									},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "blk_td_2",
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "blk_td_p2",
										"content": []any{map[string]any{"type": "text", "text": "Cell B"}},
									},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "callout",
				"id":    "blk_callout_1",
				"attrs": map[string]any{"kind": "tip"},
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      "blk_callout_p1",
						"content": []any{map[string]any{"type": "text", "text": "Pro tip"}},
					},
				},
			},
			map[string]any{
				"type": "steps",
				"id":   "blk_steps_1",
				"content": []any{
					map[string]any{
						"type": "step",
						"id":   "blk_step_1",
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_step_p1",
								"content": []any{map[string]any{"type": "text", "text": "Step 1"}},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "tabs",
				"id":   "blk_tabs_1",
				"content": []any{
					map[string]any{
						"type":  "tab",
						"id":    "blk_tab_1",
						"attrs": map[string]any{"label": "Go"},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_tab_p1",
								"content": []any{map[string]any{"type": "text", "text": "Go SDK"}},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "details",
				"id":    "blk_details_1",
				"attrs": map[string]any{"summary": "More info"},
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      "blk_details_p1",
						"content": []any{map[string]any{"type": "text", "text": "Hidden details"}},
					},
				},
			},
			map[string]any{
				"type":  "snippetRef",
				"id":    "blk_snip_1",
				"attrs": map[string]any{"snippetId": "snip_1", "revision": float64(2)},
			},
			map[string]any{
				"type":  "documentRef",
				"id":    "blk_docref_1",
				"attrs": map[string]any{"documentId": "doc_2", "blockId": "blk_target_2"},
			},
			map[string]any{
				"type":  "apiRef",
				"id":    "blk_apiref_1",
				"attrs": map[string]any{"apiDefinitionId": "api_1", "operationId": "getUser"},
			},
			map[string]any{
				"type":  "embed",
				"id":    "blk_embed_yt",
				"attrs": map[string]any{"provider": "youtube", "resourceId": "dQw4w9WgXcQ"},
			},
			map[string]any{
				"type":  "mathBlock",
				"id":    "blk_math_1",
				"attrs": map[string]any{"latex": "\\int_0^1 x^2 dx", "align": "center"},
			},
			map[string]any{
				"type":  "mermaidBlock",
				"id":    "blk_mermaid_1",
				"attrs": map[string]any{"code": "graph TD; A-->B;", "align": "left"},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_draw_1",
				"attrs": map[string]any{
					"drawingId": "drw_1",
					"version":   float64(3),
					"title":     "Arch Diagram",
					"width":     float64(800),
					"align":     "center",
				},
			},
			map[string]any{
				"type":  "columns",
				"id":    "blk_cols_1",
				"attrs": map[string]any{"gap": float64(16)},
				"content": []any{
					map[string]any{
						"type":  "column",
						"id":    "blk_col_1",
						"attrs": map[string]any{"width": float64(40)},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_col_p1",
								"content": []any{map[string]any{"type": "text", "text": "Left"}},
							},
						},
					},
					map[string]any{
						"type":  "column",
						"id":    "blk_col_2",
						"attrs": map[string]any{"width": float64(60)},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_col_p2",
								"content": []any{map[string]any{"type": "text", "text": "Right"}},
							},
						},
					},
				},
			},
		},
	}
}

func collectKDocNodeCoverage(doc map[string]any) (blocks map[string]bool, inlines map[string]bool, marks map[string]bool) {
	blocks = make(map[string]bool)
	inlines = make(map[string]bool)
	marks = make(map[string]bool)
	inlineTypes := map[string]bool{"text": true, "hardBreak": true, "mention": true, "inlineMath": true}
	subContainers := map[string]bool{
		"listItem": true, "taskItem": true, "tableRow": true,
		"tableCell": true, "tableHeader": true, "step": true,
		"tab": true, "column": true,
	}

	var walk func(any, bool)
	walk = func(v any, inCodeBlock bool) {
		node, ok := v.(map[string]any)
		if !ok {
			return
		}
		typ, _ := node["type"].(string)
		if typ != "" && typ != "document" {
			if inlineTypes[typ] {
				if !inCodeBlock {
					inlines[typ] = true
				}
			} else if !subContainers[typ] {
				blocks[typ] = true
			}
		}
		if mList, ok := node["marks"].([]any); ok {
			for _, rawMark := range mList {
				m, _ := rawMark.(map[string]any)
				if mt, _ := m["type"].(string); mt != "" {
					marks[mt] = true
				}
			}
		}
		if content, ok := node["content"].([]any); ok {
			nextCode := inCodeBlock || typ == "codeBlock"
			for _, child := range content {
				walk(child, nextCode)
			}
		}
	}
	walk(doc, false)
	return blocks, inlines, marks
}

func TestSpaceRoundTripAll23Blocks4Inlines9MarksAndDeduplication(t *testing.T) {
	doc1Body := buildAll23BlocksKDoc()

	// Verify test fixture genuinely covers all 23 blocks, 4 inlines, and 9 marks.
	blocks, inlines, marks := collectKDocNodeCoverage(doc1Body)
	if len(blocks) != 23 {
		t.Fatalf("expected 23 distinct KDoc block types, got %d: %+v", len(blocks), blocks)
	}
	if len(inlines) != 4 {
		t.Fatalf("expected 4 distinct KDoc inline types, got %d: %+v", len(inlines), inlines)
	}
	if len(marks) != 9 {
		t.Fatalf("expected 9 distinct KDoc mark types, got %d: %+v", len(marks), marks)
	}

	doc2Body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "blk_target_2",
				"attrs":   map[string]any{"level": float64(2)},
				"content": []any{map[string]any{"type": "text", "text": "Target heading"}},
			},
			map[string]any{
				"type":  "embed",
				"id":    "blk_embed_vimeo",
				"attrs": map[string]any{"provider": "vimeo", "resourceId": "123456789"},
			},
		},
	}

	snippetBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "snip_p1",
				"content": []any{map[string]any{"type": "text", "text": "Reusable disclaimer"}},
			},
		},
	}
	snippetSHA, err := CanonicalJSONSHA256(snippetBody)
	if err != nil {
		t.Fatal(err)
	}

	sharedImageBytes := []byte("\x89PNG\r\n\x1a\nshared-image-bytes")
	sharedImageSHA := mustSHA256Bytes(t, sharedImageBytes)
	pdfBytes := []byte("%PDF-1.4\n%binary-attachment")
	pdfSHA := mustSHA256Bytes(t, pdfBytes)
	schemaBytes := []byte(`{"elements":[{"id":"e1"}]}`)
	schemaSHA := mustSHA256Bytes(t, schemaBytes)
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`)
	svgSHA := mustSHA256Bytes(t, svgBytes)
	pngBytes := []byte("\x89PNG\r\n\x1a\ndrawing-png")
	pngSHA := mustSHA256Bytes(t, pngBytes)

	input := PackageInput{
		Config: WriterConfig{
			Kind:        KindSpace,
			Scope:       ScopeFull,
			ContentMode: ContentModeWorkingCopy,
			ExportedAt:  time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC),
			Source: ManifestSource{
				OrganizationID: strPtr("org_1"),
				ProjectID:      strPtr("proj_1"),
				SpaceID:        strPtr("spc_1"),
			},
		},
		Space: &SpaceSnapshot{
			Space: SpaceMetadata{
				OriginalID:        "spc_1",
				Name:              "Engineering Handbook",
				Slug:              "eng-handbook",
				Description:       "All core docs",
				DefaultAudience:   "Internal",
				DefaultLocale:     strPtr("zh-CN"),
				CoverImageAssetID: strPtr("asset_cover_1"),
				OwnerUserID:       strPtr("usr_owner"),
			},
			Nodes: []SpaceNode{
				{
					OriginalID:       "fld_1",
					Kind:             NodeKindFolder,
					ParentOriginalID: nil,
					Position:         1,
					Name:             strPtr("Guides"),
					Slug:             strPtr("guides"),
					Labels: map[string]string{
						"zh-CN": "指南",
						"en":    "Guides",
					},
				},
				{
					OriginalID:       "doc_1",
					Kind:             NodeKindDocument,
					ParentOriginalID: strPtr("fld_1"),
					Position:         1,
					DocumentID:       strPtr("doc_1"),
				},
				{
					OriginalID:       "doc_2",
					Kind:             NodeKindDocument,
					ParentOriginalID: nil,
					Position:         2,
					DocumentID:       strPtr("doc_2"),
				},
			},
		},
		Documents: []DocumentBundle{
			{
				Document: DocumentMetadata{
					OriginalID:     "doc_1",
					Slug:           strPtr("all-blocks"),
					ReviewDate:     strPtr("2027-01-15"),
					ExpirationDate: strPtr("2027-12-31"),
					OwnerUserID:    strPtr("usr_doc1"),
				},
				Variants: []Variant{
					{
						Locale:      "zh-CN",
						Title:       "全部 23 块文档",
						Audience:    "Internal",
						SourceState: ContentModeWorkingCopy,
						Body:        doc1Body,
					},
					{
						Locale:      "en",
						Title:       "All 23 Blocks",
						Audience:    "Public",
						SourceState: ContentModeWorkingCopy,
						Body:        doc1Body,
					},
				},
			},
			{
				Document: DocumentMetadata{
					OriginalID: "doc_2",
					Slug:       strPtr("target-doc"),
				},
				Variants: []Variant{
					{
						Locale:      "zh-CN",
						Title:       "目标文档",
						Audience:    "Internal",
						SourceState: ContentModeWorkingCopy,
						Body:        doc2Body,
					},
				},
			},
		},
		Assets: []AssetEntry{
			{
				OriginalID:     "asset_img_1",
				Name:           "diagram.png",
				MediaType:      "image/png",
				ByteSize:       int64(len(sharedImageBytes)),
				SHA256:         sharedImageSHA,
				DefaultAltText: strPtr("Shared diagram"),
				FolderName:     strPtr("Architecture"),
				BlobPath:       "blobs/" + sharedImageSHA,
			},
			{
				// Shares exact bytes with asset_img_1 to test SHA-256 blob deduplication.
				OriginalID: "asset_cover_1",
				Name:       "cover.png",
				MediaType:  "image/png",
				ByteSize:   int64(len(sharedImageBytes)),
				SHA256:     sharedImageSHA,
				BlobPath:   "blobs/" + sharedImageSHA,
			},
			{
				OriginalID: "asset_pdf_1",
				Name:       "spec.pdf",
				MediaType:  "application/pdf",
				ByteSize:   int64(len(pdfBytes)),
				SHA256:     pdfSHA,
				FolderName: strPtr("Attachments"),
				BlobPath:   "blobs/" + pdfSHA,
			},
		},
		Drawings: []DrawingEntry{
			{
				OriginalID:     "drw_1",
				Version:        3,
				Title:          "Arch Diagram",
				WidthPx:        800,
				HeightPx:       600,
				ExtractedText:  strPtr("Service A -> Service B"),
				SchemaSHA256:   schemaSHA,
				SchemaBytes:    int64(len(schemaBytes)),
				SchemaBlobPath: "blobs/" + schemaSHA,
				SVGSHA256:      svgSHA,
				SVGBytes:       int64(len(svgBytes)),
				SVGBlobPath:    "blobs/" + svgSHA,
				PNGSHA256:      strPtr(pngSHA),
				PNGBytes:       int64Ptr(int64(len(pngBytes))),
				PNGBlobPath:    strPtr("blobs/" + pngSHA),
			},
			{
				// Drawing without optional PNG triple.
				OriginalID:     "drw_2",
				Version:        1,
				Title:          "Vector Only",
				WidthPx:        400,
				HeightPx:       300,
				SchemaSHA256:   schemaSHA,
				SchemaBytes:    int64(len(schemaBytes)),
				SchemaBlobPath: "blobs/" + schemaSHA,
				SVGSHA256:      svgSHA,
				SVGBytes:       int64(len(svgBytes)),
				SVGBlobPath:    "blobs/" + svgSHA,
			},
		},
		Snippets: []SnippetEntry{
			{
				OriginalID: "snip_1",
				Name:       "Disclaimer",
				Revision:   2,
				Variants: []SnippetVariant{
					{
						Locale:     "zh-CN",
						BodySHA256: snippetSHA,
						Body:       snippetBody,
					},
					{
						// Leave BodySHA256 empty to verify automatic canonical hashing.
						Locale: "en",
						Body:   snippetBody,
					},
				},
			},
		},
		Blobs: map[string][]byte{
			sharedImageSHA: sharedImageBytes,
			pdfSHA:         pdfBytes,
			schemaSHA:      schemaBytes,
			svgSHA:         svgBytes,
			pngSHA:         pngBytes,
		},
	}

	var archiveBuf bytes.Buffer
	manifest, err := WritePackage(&archiveBuf, input)
	if err != nil {
		t.Fatalf("WritePackage failed: %v", err)
	}
	if manifest.Stats.BlobCount != 5 {
		t.Fatalf("expected 5 deduplicated blobs, got %d", manifest.Stats.BlobCount)
	}
	if manifest.Stats.AssetCount != 3 || manifest.Stats.DrawingCount != 2 || manifest.Stats.SnippetCount != 1 {
		t.Fatalf("unexpected resource stats: %+v", manifest.Stats)
	}

	// Write to temp file and verify streaming OpenArchiveFile + CopyBlob + byte-level equivalence.
	pkgPath := filepath.Join(t.TempDir(), "space.dfpkg")
	if err := os.WriteFile(pkgPath, archiveBuf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	arch, closer, err := OpenArchiveFile(pkgPath, nil)
	if err != nil {
		t.Fatalf("OpenArchiveFile failed: %v", err)
	}
	defer func() { _ = closer.Close() }()

	if !reflect.DeepEqual(arch.Space, input.Space) {
		t.Fatalf("space mismatch after roundtrip:\ngot:  %+v\nwant: %+v", arch.Space, input.Space)
	}

	doc1, ok := arch.DocumentByID("doc_1")
	if !ok {
		t.Fatal("missing doc_1 after roundtrip")
	}
	if !reflect.DeepEqual(doc1.Document, input.Documents[0].Document) {
		t.Fatalf("doc_1 metadata mismatch: got=%+v want=%+v", doc1.Document, input.Documents[0].Document)
	}
	if len(doc1.Variants) != 2 {
		t.Fatalf("expected 2 variants on doc_1, got %d", len(doc1.Variants))
	}
	var gotZh Variant
	for _, v := range doc1.Variants {
		if v.Locale == "zh-CN" {
			gotZh = v
		}
	}
	if !reflect.DeepEqual(gotZh.Body, doc1Body) {
		gotJSON, _ := json.Marshal(gotZh.Body)
		wantJSON, _ := json.Marshal(doc1Body)
		t.Fatalf("doc_1 zh-CN body mismatch:\ngot:  %s\nwant: %s", gotJSON, wantJSON)
	}

	// Verify Remap preserves all existing block IDs & occurrenceIds while rewriting IDs.
	remappedBody, remapRes, err := RemapKDocBody(gotZh.Body, RemapOptions{
		DocumentIDMap: map[string]string{"doc_2": "doc_new_2"},
		AssetIDMap:    map[string]string{"asset_img_1": "asset_new_1", "asset_pdf_1": "asset_new_pdf"},
		DrawingMap:    map[DrawingRef]DrawingRef{{DrawingID: "drw_1", Version: 3}: {DrawingID: "drw_new_1", Version: 1}},
		SnippetMap:    map[SnippetRef]SnippetRef{{SnippetID: "snip_1", Revision: 2}: {SnippetID: "snip_new_1", Revision: 1}},
	})
	if err != nil {
		t.Fatalf("RemapKDocBody failed: %v", err)
	}
	if len(remapRes.Warnings) != 0 {
		t.Fatalf("expected 0 warnings on full in-package remap, got %+v", remapRes.Warnings)
	}

	origBlocks, _ := collectExistingIDs(doc1Body)
	remappedBlocks, remappedOccs := collectExistingIDs(remappedBody)
	if !reflect.DeepEqual(origBlocks, remappedBlocks) {
		t.Fatalf("block IDs altered during lossless remap: orig=%+v remapped=%+v", origBlocks, remappedBlocks)
	}
	if !remappedOccs["occ_101"] {
		t.Fatal("expected occurrenceId occ_101 to remain stable after remap")
	}

	// Stream-verify all blobs via CopyBlob.
	for sha, wantBytes := range input.Blobs {
		var copied bytes.Buffer
		n, err := arch.CopyBlob(&copied, sha)
		if err != nil {
			t.Fatalf("CopyBlob(%s) failed: %v", sha, err)
		}
		if n != int64(len(wantBytes)) || !bytes.Equal(copied.Bytes(), wantBytes) {
			t.Fatalf("blob %s bytes mismatch", sha)
		}
	}
}

func TestSingleDocumentAndApprovedSubtreePackages(t *testing.T) {
	simpleBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p_1",
				"content": []any{map[string]any{"type": "text", "text": "Approved text"}},
			},
		},
	}

	var docBuf bytes.Buffer
	docManifest, err := WritePackage(&docBuf, PackageInput{
		Config: WriterConfig{
			Kind:        KindDocument,
			Scope:       ScopeDocument,
			ContentMode: ContentModeApproved,
			Source: ManifestSource{
				RootDocumentID: strPtr("doc_single"),
			},
		},
		Documents: []DocumentBundle{
			{
				Document: DocumentMetadata{OriginalID: "doc_single"},
				Variants: []Variant{
					{
						Locale:           "en",
						Title:            "Single Doc",
						Audience:         "Public",
						SourceState:      ContentModeApproved,
						SourceRevisionNo: intPtr(4),
						Body:             simpleBody,
					},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("single doc WritePackage failed: %v", err)
	}
	if docManifest.Kind != KindDocument || docManifest.Scope != ScopeDocument {
		t.Fatalf("unexpected manifest kind/scope: %+v", docManifest)
	}
	docArch, err := OpenArchiveBytes(docBuf.Bytes(), nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes single doc failed: %v", err)
	}
	if docArch.Space != nil || len(docArch.Documents) != 1 {
		t.Fatalf("unexpected single doc archive state: space=%v docs=%d", docArch.Space, len(docArch.Documents))
	}

	// Subtree space package with empty folder preserved after approved filtering.
	var subBuf bytes.Buffer
	subManifest, err := WritePackage(&subBuf, PackageInput{
		Config: WriterConfig{
			Kind:                   KindSpace,
			Scope:                  ScopeSubtree,
			ContentMode:            ContentModeApproved,
			SkippedUnapprovedCount: 2,
			Source: ManifestSource{
				SpaceID:    strPtr("spc_1"),
				RootNodeID: strPtr("fld_root"),
			},
		},
		Space: &SpaceSnapshot{
			Space: SpaceMetadata{
				OriginalID:      "spc_1",
				Name:            "Subtree",
				Slug:            "subtree",
				Description:     "",
				DefaultAudience: "Internal",
				DefaultLocale:   nil,
			},
			Nodes: []SpaceNode{
				{
					OriginalID:       "fld_empty",
					Kind:             NodeKindFolder,
					ParentOriginalID: nil,
					Position:         1,
					Name:             strPtr("Empty Approved Folder"),
					Labels:           map[string]string{"en": "Empty"},
				},
				{
					OriginalID:       "doc_sub",
					Kind:             NodeKindDocument,
					ParentOriginalID: nil,
					Position:         2,
					DocumentID:       strPtr("doc_sub"),
				},
			},
		},
		Documents: []DocumentBundle{
			{
				Document: DocumentMetadata{OriginalID: "doc_sub"},
				Variants: []Variant{
					{
						Locale:           "en",
						Title:            "Sub Doc",
						Audience:         "Internal",
						SourceState:      ContentModeApproved,
						SourceRevisionNo: intPtr(1),
						Body:             simpleBody,
					},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("subtree WritePackage failed: %v", err)
	}
	if subManifest.Stats.FolderCount != 1 || subManifest.Stats.SkippedUnapprovedCount != 2 {
		t.Fatalf("unexpected subtree stats: %+v", subManifest.Stats)
	}
	subArch, err := OpenArchiveBytes(subBuf.Bytes(), nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes subtree failed: %v", err)
	}
	if subArch.Space.Space.DefaultLocale != nil {
		t.Fatalf("expected nil DefaultLocale preserved, got %v", subArch.Space.Space.DefaultLocale)
	}
}

func TestDocumentUnderDocumentTreeAllowedFolderUnderDocumentRejected(t *testing.T) {
	simpleBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p_1",
				"content": []any{map[string]any{"type": "text", "text": "Nested doc"}},
			},
		},
	}
	var buf bytes.Buffer
	_, err := WritePackage(&buf, PackageInput{
		Config: WriterConfig{
			Kind:        KindSpace,
			Scope:       ScopeFull,
			ContentMode: ContentModeWorkingCopy,
		},
		Space: &SpaceSnapshot{
			Space: SpaceMetadata{
				OriginalID:      "spc_doc_tree",
				Name:            "Doc Tree",
				Slug:            "doc-tree",
				Description:     "",
				DefaultAudience: "Internal",
				DefaultLocale:   strPtr("en"),
			},
			Nodes: []SpaceNode{
				{OriginalID: "doc_parent", Kind: NodeKindDocument, ParentOriginalID: nil, Position: 1, DocumentID: strPtr("doc_parent")},
				{OriginalID: "doc_child", Kind: NodeKindDocument, ParentOriginalID: strPtr("doc_parent"), Position: 1, DocumentID: strPtr("doc_child")},
			},
		},
		Documents: []DocumentBundle{
			{
				Document: DocumentMetadata{OriginalID: "doc_parent"},
				Variants: []Variant{{Locale: "en", Title: "Parent", Audience: "Internal", SourceState: ContentModeWorkingCopy, Body: simpleBody}},
			},
			{
				Document: DocumentMetadata{OriginalID: "doc_child"},
				Variants: []Variant{{Locale: "en", Title: "Child", Audience: "Internal", SourceState: ContentModeWorkingCopy, Body: simpleBody}},
			},
		},
	})
	if err != nil {
		t.Fatalf("document-under-document should succeed, got %v", err)
	}
	arch, err := OpenArchiveBytes(buf.Bytes(), nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes failed: %v", err)
	}
	if len(arch.Space.Nodes) != 2 || *arch.Space.Nodes[1].ParentOriginalID != "doc_parent" {
		t.Fatalf("unexpected round-tripped doc tree nodes: %+v", arch.Space.Nodes)
	}

	var badBuf bytes.Buffer
	sw, err := NewStreamWriter(&badBuf, WriterConfig{
		Kind:        KindSpace,
		Scope:       ScopeFull,
		ContentMode: ContentModeWorkingCopy,
	})
	if err != nil {
		t.Fatal(err)
	}
	err = sw.WriteSpace(SpaceSnapshot{
		Space: SpaceMetadata{
			OriginalID:      "spc_bad",
			Name:            "Bad",
			Slug:            "bad",
			Description:     "",
			DefaultAudience: "Internal",
			DefaultLocale:   strPtr("en"),
		},
		Nodes: []SpaceNode{
			{OriginalID: "doc_parent", Kind: NodeKindDocument, ParentOriginalID: nil, Position: 1, DocumentID: strPtr("doc_parent")},
			{OriginalID: "fld_child", Kind: NodeKindFolder, ParentOriginalID: strPtr("doc_parent"), Position: 1, Name: strPtr("Bad Folder")},
		},
	})
	if !errors.Is(err, ErrValidationFailed) {
		t.Fatalf("folder-under-document: got %v, want ErrValidationFailed", err)
	}
}
