package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"reflect"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

func TestPrepareKDocBodySinglePassRefsAndSorting(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "callout",
				"id":    "c1",
				"attrs": map[string]any{"kind": "info"},
				"content": []any{
					map[string]any{
						"type": "paragraph",
						"id":   "p-link",
						"content": []any{
							map[string]any{
								"type": "text",
								"text": "See doc",
								"marks": []any{
									map[string]any{
										"type": "documentLink",
										"attrs": map[string]any{
											"occurrenceId": "occ_1",
											"documentId":   "doc_inline_1",
											"blockId":      "blk_1",
										},
									},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl1",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "tr1",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "tc1",
								"content": []any{
									map[string]any{
										"type":  "image",
										"id":    "img1",
										"attrs": map[string]any{"assetId": "ast_z"},
									},
									map[string]any{
										"type":  "attachment",
										"id":    "att1",
										"attrs": map[string]any{"assetId": "ast_a"},
									},
									map[string]any{
										"type":  "image",
										"id":    "img2",
										"attrs": map[string]any{"assetId": "ast_z"},
									},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "tc2",
								"content": []any{
									map[string]any{
										"type":  "snippetRef",
										"id":    "sr1",
										"attrs": map[string]any{"snippetId": "snp_1", "revision": float64(2)},
									},
									map[string]any{
										"type":  "snippetRef",
										"id":    "sr2",
										"attrs": map[string]any{"snippetId": "snp_1", "revision": float64(2)},
									},
									map[string]any{
										"type":  "documentRef",
										"id":    "dr1",
										"attrs": map[string]any{"documentId": "doc_ref_1", "blockId": "b_target"},
									},
									map[string]any{
										"type":  "drawingBlock",
										"id":    "db10",
										"attrs": map[string]any{"drawingId": "drw_a", "version": float64(10)},
									},
									map[string]any{
										"type":  "drawingBlock",
										"id":    "db2",
										"attrs": map[string]any{"drawingId": "drw_a", "version": float64(2)},
									},
									map[string]any{
										"type":  "drawingBlock",
										"id":    "db_b",
										"attrs": map[string]any{"drawingId": "drw_b", "version": float64(1)},
									},
								},
							},
						},
					},
				},
			},
		},
	}

	prepared, dErr := prepareKDocBody(body, true, "/body")
	if dErr != nil {
		t.Fatalf("unexpected error: %+v", dErr)
	}
	if !prepared.HasInlineLinks || !reflect.DeepEqual(prepared.InlineDocIDs, []string{"doc_inline_1"}) {
		t.Fatalf("unexpected inline links: has=%v ids=%v", prepared.HasInlineLinks, prepared.InlineDocIDs)
	}
	if !reflect.DeepEqual(prepared.DocumentRefIDs, []string{"doc_ref_1"}) {
		t.Fatalf("unexpected documentRefs: %v", prepared.DocumentRefIDs)
	}
	if !reflect.DeepEqual(prepared.SnippetRefs, []snippetOccurrence{{id: "snp_1", revision: 2}}) {
		t.Fatalf("unexpected snippetRefs: %+v", prepared.SnippetRefs)
	}
	if !reflect.DeepEqual(prepared.AssetRefIDs, []string{"ast_a", "ast_z"}) {
		t.Fatalf("unexpected assetRefIDs: %v", prepared.AssetRefIDs)
	}
	if !reflect.DeepEqual(prepared.DrawingRefs, []string{"drw_a:2", "drw_a:10", "drw_b:1"}) {
		t.Fatalf("unexpected drawingRefs (numeric version order required): %v", prepared.DrawingRefs)
	}

	if _, reject := prepareKDocBody(body, false, "/body"); reject == nil || reject.Code != "VALIDATION_FAILED" {
		t.Fatalf("expected VALIDATION_FAILED when inlineDocumentLinks=false, got %+v", reject)
	}

	// Verify invalid assetId and non-integer drawing version are safely ignored by extractor.
	refs := extractKDocReferences(map[string]any{
		"content": []any{
			map[string]any{"assetId": "bad asset!", "drawingId": "drw_x", "version": float64(1.5)},
			map[string]any{"assetId": "ok_asset", "drawingId": "drw_x", "version": float64(0)},
		},
	})
	if !reflect.DeepEqual(refs.AssetRefIDs, []string{"ok_asset"}) || len(refs.DrawingRefs) != 0 {
		t.Fatalf("unexpected defensive extractor output: %+v", refs)
	}
}

func TestWritePGJSONValueAndWorkingCopyVersionByteParity(t *testing.T) {
	specialText := "a & b <script> > \"q\" \\slash\b\f\n\r\t\x01\x1f\u2028\u2029 ✅中文"
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "p-special",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": specialText,
						"marks": []any{
							map[string]any{
								"type":  "link",
								"attrs": map[string]any{"href": "https://example.test/?a=1&b=2"},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "drawingBlock",
				"id":    "drw-blk",
				"attrs": map[string]any{"drawingId": "drw_1", "version": float64(12), "title": specialText},
			},
		},
	}
	prepared, dErr := prepareKDocBody(body, true, "/body")
	if dErr != nil {
		t.Fatalf("prepareKDocBody failed: %+v", dErr)
	}
	kdocMarshaled, err := json.Marshal(prepared.KDocBody)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(prepared.CompactKDocJSON, kdocMarshaled) {
		t.Fatalf("CompactKDocJSON != json.Marshal(KDocBody):\ngot:  %s\nwant: %s", prepared.CompactKDocJSON, kdocMarshaled)
	}

	var pgBuf bytes.Buffer
	if err := writePGJSONValue(&pgBuf, body, true, false); err != nil {
		t.Fatal(err)
	}
	pgSum := sha256.Sum256(pgBuf.Bytes())
	if got := hex.EncodeToString(pgSum[:]); got != prepared.BodySHA256 {
		t.Fatalf("BodySHA256 = %s, want PG sum %s", prepared.BodySHA256, got)
	}

	// Simulate legacy draftRepresentationTx path: unmarshal PG text into coreapi.WorkingCopy -> json.Marshal -> sha256.
	approved := 3
	approvedNullable := nullable.NewNullableWithValue(approved)
	title := "Title <with> & 中文"
	var legacyWC coreapi.WorkingCopy
	legacyWC.DocumentId = "doc_1"
	legacyWC.Locale = "zh-CN"
	legacyWC.Title = title
	legacyWC.Audience = coreapi.Audience("Internal")
	legacyWC.ApprovedRevision = approvedNullable
	if err := json.Unmarshal(pgBuf.Bytes(), &legacyWC.Body); err != nil {
		t.Fatal(err)
	}
	legacyBytes, err := json.Marshal(legacyWC)
	if err != nil {
		t.Fatal(err)
	}
	wantToken := digest("nonce-1|usr-1|editor|" + string(legacyBytes))

	gotFromKDoc, err := workingCopyVersionFromKDocJSON("nonce-1", "usr-1", "editor", approvedNullable, "Internal", prepared.CompactKDocJSON, "doc_1", "zh-CN", title)
	if err != nil {
		t.Fatal(err)
	}
	if gotFromKDoc != wantToken {
		t.Fatalf("workingCopyVersionFromKDocJSON = %q, want %q", gotFromKDoc, wantToken)
	}

	gotFromPG, err := workingCopyVersionFromPGBytes("nonce-1", "usr-1", "editor", approvedNullable, "Internal", pgBuf.Bytes(), "doc_1", "zh-CN", title)
	if err != nil {
		t.Fatal(err)
	}
	if gotFromPG != wantToken {
		t.Fatalf("workingCopyVersionFromPGBytes = %q, want %q", gotFromPG, wantToken)
	}

	// Verify -0.0, max JS safe int, and multi-byte UTF-8 key ordering (length ASC, then C byte order ASC).
	var edgeBuf bytes.Buffer
	edgeVal := map[string]any{
		"é":  float64(9007199254740991),
		"a":  math.Copysign(0, -1),
		"ab": 1,
		"aa": 2,
	}
	if err := writePGJSONValue(&edgeBuf, edgeVal, false, false); err != nil {
		t.Fatal(err)
	}
	wantEdge := `{"a":0,"aa":2,"ab":1,"é":9007199254740991}`
	if edgeBuf.String() != wantEdge {
		t.Fatalf("writePGJSONValue edge = %s, want %s", edgeBuf.String(), wantEdge)
	}
	if err := writePGJSONValue(&edgeBuf, math.NaN(), false, false); err == nil {
		t.Fatal("expected error for NaN float64")
	}
	if err := writePGJSONValue(&edgeBuf, math.Inf(1), false, false); err == nil {
		t.Fatal("expected error for +Inf float64")
	}
}

func TestSaveDocumentWorkingCopyOutOfTxRejectsZeroDB(t *testing.T) {
	ctx := context.Background()
	rt := &DomainRuntime{inlineDocumentLinks: false}
	auth := CallerAuth{BearerToken: "valid-token-shape"}

	validDoc := func(id1, id2 string) json.RawMessage {
		raw, _ := json.Marshal(map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": id1, "content": []any{map[string]any{"type": "text", "text": "one"}}},
				map[string]any{"type": "paragraph", "id": id2, "content": []any{map[string]any{"type": "text", "text": "two"}}},
			},
		})
		return raw
	}
	makePayload := func(bodyRaw json.RawMessage) map[string]json.RawMessage {
		return map[string]json.RawMessage{
			"title":                    json.RawMessage(`"Title"`),
			"audience":                 json.RawMessage(`"Internal"`),
			"body":                     bodyRaw,
			"expectedApprovedRevision": json.RawMessage(`null`),
		}
	}

	cases := []struct {
		name    string
		payload map[string]json.RawMessage
	}{
		{
			name:    "invalid_html_kdoc",
			payload: makePayload(json.RawMessage(`{"type":"html","html":"<script>x</script>"}`)),
		},
		{
			name:    "duplicate_block_id",
			payload: makePayload(validDoc("dup-id", "dup-id")),
		},
		{
			name:    "inline_link_disabled",
			payload: makePayload(json.RawMessage(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"x","marks":[{"type":"documentLink","attrs":{"occurrenceId":"occ1","documentId":"doc2","blockId":"b1"}}]}]}]}`)),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := rt.SaveDocumentWorkingCopy(ctx, auth, SaveDocumentWorkingCopyInput{
				DocumentID:         "doc1",
				HasIfMatch:         true,
				IfMatchCount:       1,
				IfMatch:            `"wc_v1"`,
				HasAuthCredentials: true,
				HasBodyField:       true,
				PrepareRESTBody: func() (*preparedSaveWorkingCopy, *DomainError) {
					return parseAndPrepareSaveWorkingCopyBody(tc.payload, rt.inlineDocumentLinks)
				},
			})
			dErr, ok := asDomainError(err)
			if !ok || dErr.Status != http.StatusUnprocessableEntity || dErr.Code != "VALIDATION_FAILED" {
				t.Fatalf("expected out-of-tx 422 VALIDATION_FAILED without touching DB, got err=%v", err)
			}
		})
	}

	// Preserve priority when anonymous, missing If-Match, malformed If-Match, or missing "body" ({}) -> must reach runDomainWrite (ErrNotImplemented when db==nil).
	deferredCases := []struct {
		name string
		auth CallerAuth
		in   SaveDocumentWorkingCopyInput
	}{
		{
			name: "unauthenticated",
			auth: CallerAuth{},
			in: SaveDocumentWorkingCopyInput{
				DocumentID: "doc1", HasIfMatch: true, IfMatchCount: 1, IfMatch: `"wc_v1"`, HasBodyField: true,
				PrepareRESTBody: func() (*preparedSaveWorkingCopy, *DomainError) {
					return parseAndPrepareSaveWorkingCopyBody(makePayload(json.RawMessage(`{"bad":1}`)), true)
				},
			},
		},
		{
			name: "missing_if_match",
			auth: auth,
			in: SaveDocumentWorkingCopyInput{
				DocumentID: "doc1", HasAuthCredentials: true, HasBodyField: true,
				PrepareRESTBody: func() (*preparedSaveWorkingCopy, *DomainError) {
					return parseAndPrepareSaveWorkingCopyBody(makePayload(json.RawMessage(`{"bad":1}`)), true)
				},
			},
		},
		{
			name: "empty_json_object_without_body_field",
			auth: auth,
			in: SaveDocumentWorkingCopyInput{
				DocumentID: "doc1", HasAuthCredentials: true, HasIfMatch: true, IfMatchCount: 1, IfMatch: `"wc_v1"`, HasBodyField: false,
				PrepareRESTBody: func() (*preparedSaveWorkingCopy, *DomainError) {
					return parseAndPrepareSaveWorkingCopyBody(map[string]json.RawMessage{}, true)
				},
			},
		},
		{
			name: "missing_title_with_valid_body_defers_to_tx_precedence",
			auth: auth,
			in: SaveDocumentWorkingCopyInput{
				DocumentID: "doc1", HasAuthCredentials: true, HasIfMatch: true, IfMatchCount: 1, IfMatch: `"wc_v1"`, HasBodyField: true,
				PrepareRESTBody: func() (*preparedSaveWorkingCopy, *DomainError) {
					return parseAndPrepareSaveWorkingCopyBody(map[string]json.RawMessage{
						"audience":                 json.RawMessage(`"Public"`),
						"expectedApprovedRevision": json.RawMessage(`null`),
						"body":                     validDoc("p1", "p2"),
					}, true)
				},
			},
		},
		{
			name: "invalid_document_id_defers_to_tx_precedence",
			auth: auth,
			in: SaveDocumentWorkingCopyInput{
				DocumentID: "bad!doc", HasAuthCredentials: true, HasIfMatch: true, IfMatchCount: 1, IfMatch: `"wc_v1"`, HasBodyField: true,
				PrepareRESTBody: func() (*preparedSaveWorkingCopy, *DomainError) {
					return parseAndPrepareSaveWorkingCopyBody(makePayload(json.RawMessage(`{"bad":1}`)), true)
				},
			},
		},
	}
	for _, tc := range deferredCases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := rt.SaveDocumentWorkingCopy(ctx, tc.auth, tc.in)
			if !errors.Is(err, ErrNotImplemented) {
				t.Fatalf("expected request to proceed into transaction gate (ErrNotImplemented with nil db), got %v", err)
			}
		})
	}
}
