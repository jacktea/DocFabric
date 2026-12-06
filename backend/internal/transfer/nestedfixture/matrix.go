// Package nestedfixture provides a canonical, kdoc.Validate-verified nested
// container test matrix shared across transfer format tests (DOCX, Typst PDF,
// Markdown, EPUB).
package nestedfixture

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"image"
	"image/color"
	"image/png"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

// MatrixHeadingOutsideTableTitle is the sole top-level heading in MatrixDocumentBody.
const MatrixHeadingOutsideTableTitle = "Nested Matrix Overview"

// MatrixCellHeadingTitle is placed inside a tableCell and must NEVER enter PDF outline() or EPUB nav TOC.
const MatrixCellHeadingTitle = "Cell Secret Heading Should Not Enter TOC"

// TestPNGBytes returns a deterministic valid PNG of size w x h.
func TestPNGBytes(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 37, G: 99, B: 235, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

// TestDrawingSVG returns a valid sanitized drawing SVG.
func TestDrawingSVG() []byte {
	return []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240"><rect x="8" y="8" width="464" height="224" fill="#EFF6FF" stroke="#2563EB"/><text x="24" y="48" fill="#0F172A">Nested Topology</text></svg>`)
}

// TestDrawingSchema returns a valid minimal ViewSchema JSON payload.
func TestDrawingSchema() []byte {
	return []byte(`{"schemaVersion":1,"elements":[{"id":"r1","type":"rectangle","x":8,"y":8,"width":464,"height":224}],"edges":[]}`)
}

// Resolver returns a deterministic transfer.FuncResolver serving assets,
// drawings, and mermaid PNGs used by MatrixDocumentBody.
func Resolver() transfer.FuncResolver {
	widePNG := TestPNGBytes(640, 320)
	mermaidPNG := TestPNGBytes(400, 180)
	drawingPNG := TestPNGBytes(480, 240)
	drawingSVG := TestDrawingSVG()
	drawingSchema := TestDrawingSchema()

	mCode := transfer.CanonicalMermaidCode("flowchart LR\n  A-->B")
	mSum := sha256.Sum256([]byte(mCode))
	mSha := hex.EncodeToString(mSum[:])

	return transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID:        assetID,
				Filename:       assetID + ".png",
				MediaType:      "image/png",
				ByteSize:       int64(len(widePNG)),
				Data:           widePNG,
				DefaultAltText: "Matrix Diagram",
			}, nil
		},
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			return &transfer.ExportDrawing{
				DrawingID:  drawingID,
				Version:    version,
				Title:      "Nested Board",
				WidthPx:    480,
				HeightPx:   240,
				SvgData:    drawingSVG,
				PngData:    drawingPNG,
				SchemaData: drawingSchema,
			}, nil
		},
		Mermaid: func(_ context.Context, codeSha256 string) (*transfer.MermaidRender, error) {
			if codeSha256 != mSha {
				return nil, nil
			}
			return &transfer.MermaidRender{
				CodeSha256: codeSha256,
				MediaType:  "image/png",
				Data:       mermaidPNG,
				WidthPx:    400,
				HeightPx:   180,
			}, nil
		},
	}
}

func txt(s string, marks ...map[string]any) map[string]any {
	node := map[string]any{"type": "text", "text": s}
	if len(marks) > 0 {
		arr := make([]any, 0, len(marks))
		for _, m := range marks {
			arr = append(arr, m)
		}
		node["marks"] = arr
	}
	return node
}

func para(id string, inlines ...any) map[string]any {
	return map[string]any{
		"type":    "paragraph",
		"id":      id,
		"content": inlines,
	}
}

func heading(id string, level int, text string) map[string]any {
	return map[string]any{
		"type":    "heading",
		"id":      id,
		"attrs":   map[string]any{"level": float64(level)},
		"content": []any{txt(text)},
	}
}

func simpleTable(idPrefix string, rows [][]string, colWidths []float64) map[string]any {
	outRows := make([]any, 0, len(rows))
	for rIdx, row := range rows {
		cellType := "tableCell"
		if rIdx == 0 {
			cellType = "tableHeader"
		}
		cells := make([]any, 0, len(row))
		for cIdx, val := range row {
			attrs := map[string]any{}
			if cIdx < len(colWidths) && colWidths[cIdx] > 0 {
				attrs["colwidth"] = []any{colWidths[cIdx]}
			}
			cell := map[string]any{
				"type": cellType,
				"id":   idPrefix + "-r" + itoa(rIdx) + "c" + itoa(cIdx),
				"content": []any{
					para(idPrefix+"-p"+itoa(rIdx)+"c"+itoa(cIdx), txt(val)),
				},
			}
			if len(attrs) > 0 {
				cell["attrs"] = attrs
			}
			cells = append(cells, cell)
		}
		outRows = append(outRows, map[string]any{
			"type":    "tableRow",
			"id":      idPrefix + "-row-" + itoa(rIdx),
			"content": cells,
		})
	}
	return map[string]any{
		"type":    "table",
		"id":      idPrefix,
		"content": outRows,
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var digits []byte
	for n > 0 {
		digits = append([]byte{byte('0' + n%10)}, digits...)
		n /= 10
	}
	return string(digits)
}

// MatrixDocumentBody returns a KDoc V1 document covering all legal nested
// container combinations required by P2-T130.
func MatrixDocumentBody() map[string]any {
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			heading("mx-h1", 1, MatrixHeadingOutsideTableTitle),

			// 1. details -> table
			map[string]any{
				"type":  "details",
				"id":    "mx-details-tbl",
				"attrs": map[string]any{"summary": "Details With Table"},
				"content": []any{
					para("mx-dt-p", txt("Table inside details:")),
					simpleTable("mx-dt-t", [][]string{
						{"Feature", "Status"},
						{"Details Table", "Supported | Verified"},
					}, []float64{220, 240}),
				},
			},

			// 2. tabs -> table + image + drawingBlock + codeBlock
			map[string]any{
				"type": "tabs",
				"id":   "mx-tabs",
				"content": []any{
					map[string]any{
						"type":  "tab",
						"id":    "mx-tab-1",
						"attrs": map[string]any{"label": "Tab Table & Image"},
						"content": []any{
							simpleTable("mx-tab-tbl", [][]string{
								{"Column A", "Column B"},
								{"Alpha", "Beta"},
							}, []float64{200, 200}),
							map[string]any{
								"type": "image",
								"id":   "mx-tab-img",
								"attrs": map[string]any{
									"assetId": "ast-mx-tab",
									"altText": "Tab Embedded Diagram",
									"width":   float64(640),
								},
							},
						},
					},
					map[string]any{
						"type":  "tab",
						"id":    "mx-tab-2",
						"attrs": map[string]any{"label": "Tab Drawing & Code"},
						"content": []any{
							map[string]any{
								"type": "drawingBlock",
								"id":   "mx-tab-drw",
								"attrs": map[string]any{
									"drawingId": "drw-mx-1",
									"version":   float64(1),
									"title":     "Tab Architecture Drawing",
									"width":     float64(480),
								},
							},
							map[string]any{
								"type":    "codeBlock",
								"id":      "mx-tab-code",
								"attrs":   map[string]any{"language": "go"},
								"content": []any{txt("fmt.Println(\"tab-code\")")},
							},
						},
					},
				},
			},

			// 3. callout -> codeBlock + table + mathBlock + bulletList
			map[string]any{
				"type":  "callout",
				"id":    "mx-callout",
				"attrs": map[string]any{"kind": "tip"},
				"content": []any{
					map[string]any{
						"type":    "codeBlock",
						"id":      "mx-co-code",
						"attrs":   map[string]any{"language": "json"},
						"content": []any{txt(`{"nested": true, "pipe": "a|b"}`)},
					},
					simpleTable("mx-co-tbl", [][]string{
						{"Key", "Expr"},
						{"A|B", "Val"},
					}, []float64{180, 180}),
					map[string]any{
						"type":  "mathBlock",
						"id":    "mx-co-math",
						"attrs": map[string]any{"latex": `\frac{a^2 + b^2}{c}`, "align": "center"},
					},
					map[string]any{
						"type": "bulletList",
						"id":   "mx-co-list",
						"content": []any{
							map[string]any{
								"type":    "listItem",
								"id":      "mx-co-li1",
								"content": []any{para("mx-co-lip1", txt("Callout bullet 1"))},
							},
						},
					},
				},
			},

			// 4. tableCell -> heading + list + codeBlock + image + callout + details + drawingBlock + mathBlock
			map[string]any{
				"type": "table",
				"id":   "mx-rich-tbl",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "mx-rt-r0",
						"content": []any{
							map[string]any{
								"type":    "tableHeader",
								"id":      "mx-rt-h0",
								"attrs":   map[string]any{"colwidth": []any{float64(200)}},
								"content": []any{para("mx-rt-hp0", txt("Complex Cell A"))},
							},
							map[string]any{
								"type":    "tableHeader",
								"id":      "mx-rt-h1",
								"attrs":   map[string]any{"colwidth": []any{float64(200)}},
								"content": []any{para("mx-rt-hp1", txt("Complex Cell B"))},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "mx-rt-r1",
						"content": []any{
							map[string]any{
								"type":  "tableCell",
								"id":    "mx-rt-c0",
								"attrs": map[string]any{"colwidth": []any{float64(200)}},
								"content": []any{
									heading("mx-cell-h", 2, MatrixCellHeadingTitle),
									map[string]any{
										"type": "bulletList",
										"id":   "mx-cell-ul",
										"content": []any{
											map[string]any{
												"type":    "listItem",
												"id":      "mx-cell-li1",
												"content": []any{para("mx-cell-lip1", txt("Cell item | pipe", map[string]any{"type": "bold"}))},
											},
										},
									},
									map[string]any{
										"type":    "codeBlock",
										"id":      "mx-cell-code",
										"attrs":   map[string]any{"language": "ts"},
										"content": []any{txt("const pipe = a | b;\nconsole.log(pipe);")},
									},
									map[string]any{
										"type": "image",
										"id":   "mx-cell-img",
										"attrs": map[string]any{
											"assetId": "ast-mx-cell",
											"altText": "Cell Wide Image | Escaped",
											"width":   float64(640),
										},
									},
									map[string]any{
										"type":  "callout",
										"id":    "mx-cell-co",
										"attrs": map[string]any{"kind": "info"},
										"content": []any{
											para("mx-cell-cop", txt("Cell callout ending cell")),
										},
									},
								},
							},
							map[string]any{
								"type":  "tableCell",
								"id":    "mx-rt-c1",
								"attrs": map[string]any{"colwidth": []any{float64(200)}},
								"content": []any{
									map[string]any{
										"type":  "details",
										"id":    "mx-cell-dt",
										"attrs": map[string]any{"summary": "Cell Details"},
										"content": []any{
											para("mx-cell-dtp", txt("Inside cell details")),
										},
									},
									map[string]any{
										"type": "drawingBlock",
										"id":   "mx-cell-drw",
										"attrs": map[string]any{
											"drawingId": "drw-mx-cell",
											"version":   float64(1),
											"title":     "Cell Drawing",
											"width":     float64(480),
										},
									},
									map[string]any{
										"type":  "mathBlock",
										"id":    "mx-cell-math",
										"attrs": map[string]any{"latex": `x = \sqrt{a + b}`},
									},
									map[string]any{
										"type":    "codeBlock",
										"id":      "mx-cell-code2",
										"attrs":   map[string]any{"language": "sh"},
										"content": []any{txt("echo 'cell-end-code'")},
									},
								},
							},
						},
					},
				},
			},

			// 5. details -> callout -> table (depth 3)
			map[string]any{
				"type":  "details",
				"id":    "mx-d3-details",
				"attrs": map[string]any{"summary": "Depth 3 Container"},
				"content": []any{
					map[string]any{
						"type":  "callout",
						"id":    "mx-d3-callout",
						"attrs": map[string]any{"kind": "warning"},
						"content": []any{
							para("mx-d3-p", txt("Depth 3 table inside callout inside details:")),
							simpleTable("mx-d3-tbl", [][]string{
								{"Depth", "Rule"},
								{"3", "Valid structural nesting"},
							}, []float64{120, 260}),
						},
					},
				},
			},

			// 6. steps -> step -> table + codeBlock
			map[string]any{
				"type": "steps",
				"id":   "mx-steps",
				"content": []any{
					map[string]any{
						"type": "step",
						"id":   "mx-step-1",
						"content": []any{
							simpleTable("mx-step-tbl", [][]string{
								{"Step", "Check"},
								{"1", "Direct table in step"},
							}, nil),
						},
					},
					map[string]any{
						"type": "step",
						"id":   "mx-step-2",
						"content": []any{
							para("mx-step2-p", txt("Run verification:")),
							map[string]any{
								"type":    "codeBlock",
								"id":      "mx-step2-cb",
								"attrs":   map[string]any{"language": "bash"},
								"content": []any{txt("go test ./internal/transfer/...")},
							},
						},
					},
				},
			},

			// 7. blockquote -> bulletList -> codeBlock + mermaidBlock
			map[string]any{
				"type": "blockquote",
				"id":   "mx-bq",
				"content": []any{
					map[string]any{
						"type": "bulletList",
						"id":   "mx-bq-ul",
						"content": []any{
							map[string]any{
								"type": "listItem",
								"id":   "mx-bq-li",
								"content": []any{
									para("mx-bq-lip", txt("Quoted list item")),
									map[string]any{
										"type":    "codeBlock",
										"id":      "mx-bq-cb",
										"attrs":   map[string]any{"language": "txt"},
										"content": []any{txt("quoted-code")},
									},
								},
							},
						},
					},
					map[string]any{
						"type":  "mermaidBlock",
						"id":    "mx-bq-mmd",
						"attrs": map[string]any{"code": "flowchart LR\n  A-->B"},
					},
				},
			},
		},
	}
}

// LongPaginatedNestedBody builds a KDoc document containing multi-page tables
// inside details, tabs, callout, and steps for Typst offline PDF pagination tests.
func LongPaginatedNestedBody(rowsPerTable int) map[string]any {
	if rowsPerTable < 10 {
		rowsPerTable = 28
	}
	makeRows := func(prefix string) [][]string {
		rows := make([][]string, 0, rowsPerTable+1)
		rows = append(rows, []string{"Row #", "Container", "Payload"})
		for i := 1; i <= rowsPerTable; i++ {
			rows = append(rows, []string{
				itoa(i),
				prefix,
				strings.Repeat("Paginated table row content ", 2) + itoa(i),
			})
		}
		return rows
	}

	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			heading("lp-h1", 1, "Paginated Nested Containers"),
			map[string]any{
				"type":  "details",
				"id":    "lp-details",
				"attrs": map[string]any{"summary": "Long Table in Details"},
				"content": []any{
					simpleTable("lp-dt-tbl", makeRows("details"), []float64{70, 110, 320}),
				},
			},
			map[string]any{
				"type": "tabs",
				"id":   "lp-tabs",
				"content": []any{
					map[string]any{
						"type":  "tab",
						"id":    "lp-tab-1",
						"attrs": map[string]any{"label": "Long Tab Table"},
						"content": []any{
							simpleTable("lp-tab-tbl", makeRows("tab"), []float64{70, 110, 320}),
						},
					},
				},
			},
			map[string]any{
				"type":  "callout",
				"id":    "lp-callout",
				"attrs": map[string]any{"kind": "info"},
				"content": []any{
					simpleTable("lp-co-tbl", makeRows("callout"), []float64{70, 110, 320}),
				},
			},
			map[string]any{
				"type": "steps",
				"id":   "lp-steps",
				"content": []any{
					map[string]any{
						"type": "step",
						"id":   "lp-step-1",
						"content": []any{
							simpleTable("lp-step-tbl", makeRows("step"), []float64{70, 110, 320}),
						},
					},
				},
			},
		},
	}
}
