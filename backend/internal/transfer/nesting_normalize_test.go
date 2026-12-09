package transfer_test

import (
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
)

func TestSharedNestedMatrixFixturesValidate(t *testing.T) {
	t.Parallel()

	for name, body := range map[string]map[string]any{
		"MatrixDocumentBody":      nestedfixture.MatrixDocumentBody(),
		"LongPaginatedNestedBody": nestedfixture.LongPaginatedNestedBody(25),
	} {
		verdict, issues := kdoc.NewFormal().Validate(body)
		if verdict != kdoc.VerdictValid {
			t.Fatalf("%s failed kdoc.Validate: %+v", name, issues)
		}
	}
}

func TestNormalizeKDocNestingFlattensIllegalStructuresPreservingContent(t *testing.T) {
	t.Parallel()

	illegal := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			// 1. table -> tableCell -> table (R1 nested_table)
			map[string]any{
				"type": "table",
				"id":   "outer-tbl",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "outer-r1",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "outer-c1",
								"content": []any{
									map[string]any{
										"type": "table",
										"id":   "inner-tbl",
										"content": []any{
											map[string]any{
												"type": "tableRow",
												"id":   "inner-r1",
												"content": []any{
													map[string]any{
														"type": "tableCell",
														"id":   "inner-c1",
														"content": []any{
															map[string]any{
																"type":    "paragraph",
																"id":      "inner-p1",
																"content": []any{map[string]any{"type": "text", "text": "Preserved nested cell text"}},
															},
														},
													},
													map[string]any{
														"type": "tableCell",
														"id":   "inner-c2",
														"content": []any{
															map[string]any{
																"type":  "image",
																"id":    "inner-img",
																"attrs": map[string]any{"assetId": "ast-preserved", "altText": "Inner Img"},
															},
														},
													},
												},
											},
										},
									},
								},
							},
						},
					},
				},
			},
			// 2. tabs -> tab -> tabs (R2 nested_tabs)
			map[string]any{
				"type": "tabs",
				"id":   "outer-tabs",
				"content": []any{
					map[string]any{
						"type":  "tab",
						"id":    "outer-tab1",
						"attrs": map[string]any{"label": "Outer Tab"},
						"content": []any{
							map[string]any{
								"type": "tabs",
								"id":   "inner-tabs",
								"content": []any{
									map[string]any{
										"type":  "tab",
										"id":    "inner-tab1",
										"attrs": map[string]any{"label": "Inner Tab"},
										"content": []any{
											map[string]any{
												"type":    "paragraph",
												"id":      "inner-tab-p",
												"content": []any{map[string]any{"type": "text", "text": "Inner tab body"}},
											},
										},
									},
								},
							},
						},
					},
				},
			},
			// 3. details(1) -> callout(2) -> blockquote(3) -> callout(4) (R3 depth > 3)
			map[string]any{
				"type":  "details",
				"id":    "d4-details",
				"attrs": map[string]any{"summary": "Outer"},
				"content": []any{
					map[string]any{
						"type":  "callout",
						"id":    "d4-co1",
						"attrs": map[string]any{"kind": "info"},
						"content": []any{
							map[string]any{
								"type": "blockquote",
								"id":   "d4-bq",
								"content": []any{
									map[string]any{
										"type":  "callout",
										"id":    "d4-co2",
										"attrs": map[string]any{"kind": "tip"},
										"content": []any{
											map[string]any{
												"type":    "paragraph",
												"id":      "d4-leaf-p",
												"content": []any{map[string]any{"type": "text", "text": "Depth 4 surviving text"}},
											},
										},
									},
								},
							},
						},
					},
				},
			},
		},
	}

	// Verify it fails validation before normalization.
	if verdict, _ := kdoc.NewFormal().Validate(illegal); verdict == kdoc.VerdictValid {
		t.Fatalf("expected illegal nested document to fail kdoc.Validate before normalization")
	}

	stats := transfer.NormalizeKDocNesting(illegal, transfer.NewBlockIDAllocator())
	if stats.FlattenedNestedTables != 1 || stats.FlattenedNestedTabs != 1 || stats.FlattenedOverDepth != 1 {
		t.Fatalf("unexpected normalize stats: %+v", stats)
	}
	if err := transfer.ValidateKDocBody(illegal); err != nil {
		t.Fatalf("expected normalized document to pass ValidateKDocBody, got %v", err)
	}
}

func TestNormalizeKDocNestingHandlesColumnsConstraintsAndNesting(t *testing.T) {
	col := func(id string, blocks ...any) map[string]any {
		return map[string]any{
			"type":    "column",
			"id":      id,
			"attrs":   map[string]any{"width": float64(50)},
			"content": blocks,
		}
	}
	para := func(id, text string) map[string]any {
		return map[string]any{
			"type": "paragraph",
			"id":   id,
			"content": []any{
				map[string]any{"type": "text", "text": text},
			},
		}
	}

	doc := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			// 1. Legal columns containing nested columns (must flatten inner columns) and a table (allowed).
			map[string]any{
				"type":  "columns",
				"id":    "cols-outer",
				"attrs": map[string]any{"gap": float64(16)},
				"content": []any{
					col("col-a", map[string]any{
						"type": "columns",
						"id":   "cols-inner",
						"content": []any{
							col("col-a1", para("p-a1", "Inner col 1")),
							col("col-a2", para("p-a2", "Inner col 2")),
						},
					}),
					col("col-b", para("p-b", "Outer col B")),
				},
			},
			// 2. Columns inside a table cell (must flatten).
			map[string]any{
				"type": "table",
				"id":   "tbl-with-cols",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "tbl-row",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "tbl-cell",
								"content": []any{
									map[string]any{
										"type": "columns",
										"id":   "cols-in-tbl",
										"content": []any{
											col("ct1", para("p-ct1", "In cell col 1")),
											col("ct2", para("p-ct2", "In cell col 2")),
										},
									},
								},
							},
						},
					},
				},
			},
			// 3. Single-column container unwraps; >6 columns folds into 6th.
			map[string]any{
				"type": "columns",
				"id":   "cols-single",
				"content": []any{
					col("cs1", para("p-cs1", "Single col paragraph")),
				},
			},
			map[string]any{
				"type": "columns",
				"id":   "cols-seven",
				"content": []any{
					col("c1", para("pc1", "C1")),
					col("c2", para("pc2", "C2")),
					col("c3", para("pc3", "C3")),
					col("c4", para("pc4", "C4")),
					col("c5", para("pc5", "C5")),
					col("c6", para("pc6", "C6")),
					col("c7", para("pc7", "C7")),
				},
			},
		},
	}

	stats := transfer.NormalizeKDocNesting(doc, transfer.NewBlockIDAllocator())
	if stats.FlattenedNestedColumns != 1 || stats.FlattenedColumnsInTable != 1 {
		t.Fatalf("expected 1 nested columns and 1 columns-in-table flattened, got %+v", stats)
	}
	if err := transfer.ValidateKDocBody(doc); err != nil {
		t.Fatalf("expected normalized columns document to pass ValidateKDocBody, got %v", err)
	}

	content := doc["content"].([]any)
	// Expected: cols-outer, tbl-with-cols, p-cs1 (unwrapped single col), cols-seven (clamped to 6)
	if len(content) != 4 {
		t.Fatalf("expected 4 top-level blocks after single-column unwrap, got %d", len(content))
	}
	seven := content[3].(map[string]any)
	sevenCols := seven["content"].([]any)
	if len(sevenCols) != 6 {
		t.Fatalf("expected >6 columns folded to 6, got %d", len(sevenCols))
	}
	sixthBlocks := sevenCols[5].(map[string]any)["content"].([]any)
	if len(sixthBlocks) != 2 {
		t.Fatalf("expected 6th column to hold folded 7th column block, got %d blocks", len(sixthBlocks))
	}
}
