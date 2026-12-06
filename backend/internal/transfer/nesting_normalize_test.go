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
