package markdown_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
)

func collectMarksByType(node any, markType string) []map[string]any {
	var out []map[string]any
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if x["type"] == "text" {
				if marks, ok := x["marks"].([]any); ok {
					for _, rm := range marks {
						if mm, ok := rm.(map[string]any); ok && mm["type"] == markType {
							out = append(out, mm)
						}
					}
				}
			}
			if content, ok := x["content"].([]any); ok {
				for _, ch := range content {
					walk(ch)
				}
			}
		case []any:
			for _, ch := range x {
				walk(ch)
			}
		}
	}
	walk(node)
	return out
}

func collectAllBlockIDs(node any) map[string]int {
	counts := map[string]int{}
	var walk func(any)
	walk = func(v any) {
		m, ok := v.(map[string]any)
		if !ok {
			return
		}
		if typ, _ := m["type"].(string); typ != "" && typ != "document" && typ != "text" && typ != "hardBreak" && typ != "mention" && typ != "inlineMath" {
			if id, _ := m["id"].(string); id != "" {
				counts[id]++
			}
		}
		if content, ok := m["content"].([]any); ok {
			for _, ch := range content {
				walk(ch)
			}
		}
	}
	walk(node)
	return counts
}

func TestRenderAnnotatedMarkdownAndBlockIDFilter(t *testing.T) {
	t.Parallel()

	doc := kdoc.Document{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h_intro",
				"attrs":   map[string]any{"level": float64(1), "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "Intro"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h_detail",
				"attrs":   map[string]any{"level": float64(1), "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "Detail"}},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p_links",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Overview",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_1",
									"documentId":   "doc_overview",
								},
							},
						},
					},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{
						"type": "text",
						"text": "Section",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_2",
									"documentId":   "doc_arch",
									"blockId":      "blk_sec_2",
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "divider",
				"id":   "div_mid",
			},
			map[string]any{
				"type":  "image",
				"id":    "img_hero",
				"attrs": map[string]any{"assetId": "ast_hero_01", "altText": "Hero Diagram"},
			},
			map[string]any{
				"type":  "callout",
				"id":    "cal_outer",
				"attrs": map[string]any{"kind": "tip"},
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      "p_nested_tip",
						"content": []any{map[string]any{"type": "text", "text": "Nested tip text"}},
					},
				},
			},
		},
	}

	fullMD, err := markdown.RenderAnnotatedMarkdown(doc, markdown.Options{})
	if err != nil {
		t.Fatalf("RenderAnnotatedMarkdown failed: %v", err)
	}
	for _, want := range []string{
		"# 1 Intro <!-- id=h_intro -->",
		"# 2 Detail <!-- id=h_detail -->",
		"[Overview](kdoc://doc/doc_overview)",
		"[Section](kdoc://doc/doc_arch#blk_sec_2)",
		"<!-- id=div_mid -->\n---",
		"<!-- id=img_hero -->\n![Hero Diagram](kdoc://asset/ast_hero_01)",
		"<!-- id=cal_outer -->\n> [!TIP]",
	} {
		if !strings.Contains(fullMD, want) {
			t.Fatalf("missing %q in annotated markdown:\n%s", want, fullMD)
		}
	}

	// Empty filter behaves as full export.
	emptyFilterMD, err := markdown.RenderAnnotatedMarkdown(doc, markdown.Options{BlockIDFilter: []string{}})
	if err != nil || emptyFilterMD != fullMD {
		t.Fatalf("empty filter mismatch: err=%v\ngot:\n%s\nwant:\n%s", err, emptyFilterMD, fullMD)
	}

	// Filter keeps real heading numbering and skips PrependTitleIfMissing synthesis.
	filteredHeading, err := markdown.RenderAnnotatedMarkdown(doc, markdown.Options{
		BlockIDFilter:         []string{"h_detail", "p_nested_tip", "missing_id"},
		PrependTitleIfMissing: true,
	})
	if err != nil {
		t.Fatalf("filtered RenderAnnotatedMarkdown failed: %v", err)
	}
	if !strings.Contains(filteredHeading, "# 2 Detail <!-- id=h_detail -->") {
		t.Fatalf("expected true heading number 2 preserved:\n%s", filteredHeading)
	}
	if !strings.Contains(filteredHeading, "Nested tip text <!-- id=p_nested_tip -->") {
		t.Fatalf("expected nested block extracted:\n%s", filteredHeading)
	}
	if strings.Contains(filteredHeading, "cal_outer") || strings.Contains(filteredHeading, "h_intro") {
		t.Fatalf("unmatched blocks leaked into filtered output:\n%s", filteredHeading)
	}

	// Selecting both parent and nested child emits parent once without duplicating child.
	parentAndChild, err := markdown.RenderAnnotatedMarkdown(doc, markdown.Options{
		BlockIDFilter: []string{"cal_outer", "p_nested_tip"},
	})
	if err != nil {
		t.Fatalf("parent+child filter failed: %v", err)
	}
	if strings.Count(parentAndChild, "Nested tip text") != 1 {
		t.Fatalf("expected nested child rendered once when parent matched:\n%s", parentAndChild)
	}

	// Non-matching filter returns empty string.
	noneMD, err := markdown.RenderAnnotatedMarkdown(doc, markdown.Options{BlockIDFilter: []string{"no_such_id"}})
	if err != nil || noneMD != "" {
		t.Fatalf("expected empty output for unmatched filter, got (%q, %v)", noneMD, err)
	}

	// Empty document returns empty string without error.
	emptyDoc := kdoc.Document{"schema": "kdoc", "version": float64(1), "type": "document", "content": []any{}}
	if out, err := markdown.RenderAnnotatedMarkdown(emptyDoc, markdown.Options{}); err != nil || out != "" {
		t.Fatalf("expected empty doc to render empty string, got (%q, %v)", out, err)
	}

	// Round-trip full annotated markdown back into KDoc V1.
	reparsed, err := markdown.Parse([]byte(fullMD), markdown.ParseOptions{})
	if err != nil {
		t.Fatalf("round-trip Parse failed: %v", err)
	}
	assertValidKDoc(t, reparsed.Body)
	if hasImportWarning(reparsed.Warnings, transfer.ImportWarningHTMLStripped) {
		t.Fatalf("unexpected html_stripped on annotated block ID comments: %+v", reparsed.Warnings)
	}
	if hasImportWarning(reparsed.Warnings, transfer.ImportWarningImageUnavailable) {
		t.Fatalf("unexpected image_unavailable on kdoc://asset/: %+v", reparsed.Warnings)
	}

	rawJSON, _ := json.Marshal(reparsed.Body)
	if strings.Contains(string(rawJSON), `"content":null`) {
		t.Fatalf("round-tripped KDoc emitted content:null: %s", rawJSON)
	}

	idCounts := collectAllBlockIDs(reparsed.Body)
	for _, wantID := range []string{"h_intro", "h_detail", "p_links", "div_mid", "img_hero", "cal_outer"} {
		if idCounts[wantID] != 1 {
			t.Fatalf("expected preserved unique block ID %q (count=1), got %d in %+v", wantID, idCounts[wantID], idCounts)
		}
	}

	// Verify documentLink marks and never leaking kdoc:// into ordinary link.attrs.href.
	docLinks := collectMarksByType(reparsed.Body, "documentLink")
	if len(docLinks) != 2 {
		t.Fatalf("expected 2 documentLink marks, got %+v", docLinks)
	}
	occSeen := map[string]bool{}
	for _, m := range docLinks {
		attrs := m["attrs"].(map[string]any)
		occ, _ := attrs["occurrenceId"].(string)
		if occ == "" || occSeen[occ] {
			t.Fatalf("documentLink occurrenceId missing or duplicated: %+v", docLinks)
		}
		occSeen[occ] = true
	}
	attrs0 := docLinks[0]["attrs"].(map[string]any)
	attrs1 := docLinks[1]["attrs"].(map[string]any)
	if attrs0["documentId"] != "doc_overview" || attrs0["blockId"] != nil {
		t.Fatalf("unexpected first documentLink attrs: %+v", attrs0)
	}
	if attrs1["documentId"] != "doc_arch" || attrs1["blockId"] != "blk_sec_2" {
		t.Fatalf("unexpected second documentLink attrs: %+v", attrs1)
	}
	if plainLinks := collectMarksByType(reparsed.Body, "link"); len(plainLinks) != 0 {
		t.Fatalf("kdoc:// must never become ordinary link marks: %+v", plainLinks)
	}

	// Verify image.attrs.assetId preserved verbatim.
	assetIDs := collectImageAssetIDs(reparsed.Body)
	if len(assetIDs) != 1 || assetIDs[0] != "ast_hero_01" {
		t.Fatalf("expected image assetId [ast_hero_01], got %v", assetIDs)
	}
}

func TestParseKDocURIsValidationDuplicateIDsAndLegacyCompat(t *testing.T) {
	t.Parallel()

	src := `
First paragraph <!-- id=dup_id -->

Second paragraph <!-- id=dup_id -->

Third paragraph without anchor

Links: [Valid](kdoc://doc/doc_1#blk_a), [NoFrag](kdoc://doc/doc_2), [BadEmpty](kdoc://doc/), [BadFrag](kdoc://doc/doc_3#), [BadSpace](kdoc://doc/doc_4#bad$id), [BadScheme](kdoc://asset/ast_1), [Unknown](kdoc://other/xyz)

Auto: <kdoc://doc/doc_auto#h1>

Split: [Line1<br>Line2](kdoc://doc/doc_split#b1)

![KDocImg](kdoc://asset/ast_kdoc_1)

<img src="kdoc://asset/ast_kdoc_html" alt="HTML KDoc"/>

![LegacyImg](docfabric://asset/ast_legacy_1)

![BadAsset](kdoc://asset/bad/path)
`
	res, err := markdown.Parse([]byte(src), markdown.ParseOptions{})
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	assertValidKDoc(t, res.Body)

	// Duplicate block IDs must be deduplicated cleanly.
	idCounts := collectAllBlockIDs(res.Body)
	for id, cnt := range idCounts {
		if cnt != 1 {
			t.Fatalf("block ID %q duplicated %d times", id, cnt)
		}
	}
	if idCounts["dup_id"] != 1 {
		t.Fatalf("expected first dup_id preserved once, got %d", idCounts["dup_id"])
	}

	// Zero kdoc:// leaked into ordinary link.attrs.href.
	for _, lm := range collectMarksByType(res.Body, "link") {
		attrs, _ := lm["attrs"].(map[string]any)
		href, _ := attrs["href"].(string)
		if strings.Contains(strings.ToLower(href), "kdoc://") {
			t.Fatalf("kdoc:// leaked into ordinary link.attrs.href: %q", href)
		}
	}

	// Verify valid documentLinks (doc_1#blk_a, doc_2, doc_auto#h1, and split doc_split#b1 with distinct occurrenceIds).
	docLinks := collectMarksByType(res.Body, "documentLink")
	if len(docLinks) < 5 {
		t.Fatalf("expected >= 5 documentLink runs (including split link), got %d: %+v", len(docLinks), docLinks)
	}
	seenOcc := map[string]bool{}
	seenTargets := map[string]int{}
	for _, m := range docLinks {
		attrs := m["attrs"].(map[string]any)
		occ, _ := attrs["occurrenceId"].(string)
		docID, _ := attrs["documentId"].(string)
		blkID, _ := attrs["blockId"].(string)
		if occ == "" {
			t.Fatalf("missing occurrenceId: %+v", attrs)
		}
		if seenOcc[occ] {
			t.Fatalf("non-contiguous or duplicate occurrenceId %q reused in %+v", occ, docLinks)
		}
		seenOcc[occ] = true
		seenTargets[docID+"#"+blkID]++
	}
	for _, wantTarget := range []string{"doc_1#blk_a", "doc_2#", "doc_auto#h1", "doc_split#b1"} {
		if seenTargets[wantTarget] == 0 {
			t.Fatalf("missing documentLink target %q in %+v", wantTarget, seenTargets)
		}
	}
	if seenTargets["doc_split#b1"] != 2 {
		t.Fatalf("expected split link across <br> to get 2 distinct occurrenceIds, got %+v", seenTargets)
	}

	// Verify both kdoc://asset/ and docfabric://asset/ map directly to image.attrs.assetId.
	imgIDs := collectImageAssetIDs(res.Body)
	if len(imgIDs) != 3 || imgIDs[0] != "ast_kdoc_1" || imgIDs[1] != "ast_kdoc_html" || imgIDs[2] != "ast_legacy_1" {
		t.Fatalf("unexpected image assetIds: %v", imgIDs)
	}
	if len(res.Images) != 3 {
		t.Fatalf("expected 3 ImportImageRef entries, got %+v", res.Images)
	}
	if res.Images[0].PlaceholderAssetID != "ast_kdoc_1" || res.Images[0].SourceRef != "kdoc://asset/ast_kdoc_1" ||
		res.Images[1].PlaceholderAssetID != "ast_kdoc_html" || res.Images[1].SourceRef != "kdoc://asset/ast_kdoc_html" ||
		res.Images[2].PlaceholderAssetID != "ast_legacy_1" || res.Images[2].SourceRef != "docfabric://asset/ast_legacy_1" {
		t.Fatalf("unexpected image refs: %+v", res.Images)
	}

	if !hasImportWarning(res.Warnings, transfer.ImportWarningLinkTargetUnresolved) {
		t.Fatalf("expected link_target_unresolved for invalid kdoc:// links: %+v", res.Warnings)
	}
	if !hasImportWarning(res.Warnings, transfer.ImportWarningImageUnavailable) {
		t.Fatalf("expected image_unavailable for invalid kdoc://asset/bad/path: %+v", res.Warnings)
	}
}

func TestDefaultRenderDocumentPreservesSpaceIsolationAndParseBlocksWithApplyBlockOps(t *testing.T) {
	t.Parallel()

	// Default Options{} (UseKDocURIs: false) must still degrade out-of-scope documentLinks.
	docBody := kdoc.Document{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "p_1",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Hidden",
						"marks": []any{
							map[string]any{
								"type":  "documentLink",
								"attrs": map[string]any{"occurrenceId": "occ_h", "documentId": "doc_secret"},
							},
						},
					},
				},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc_home",
		Locale:     "en",
		Title:      "Home",
		Body:       docBody,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	out := markdown.RenderDocument(bundle, bundle.OrderedDocs[0], markdown.Options{})
	if strings.Contains(out, "doc_secret") || strings.Contains(out, "kdoc://") {
		t.Fatalf("default RenderDocument must degrade out-of-scope documentLink without leaking ID: %q", out)
	}

	// Integration with kdoc.ApplyBlockOps via markdown.ParseBlocks.
	patched, err := kdoc.ApplyBlockOps(docBody, []kdoc.BlockPatchOp{
		{
			Op:            "insert_after",
			TargetBlockID: "p_1",
			Markdown:      "See [Spec](kdoc://doc/doc_spec#h_api)\n\n![Pic](kdoc://asset/ast_pic)",
		},
	}, markdown.ParseBlocks)
	if err != nil {
		t.Fatalf("ApplyBlockOps with markdown.ParseBlocks failed: %v", err)
	}
	assertValidKDoc(t, patched.Doc)
	if got := collectImageAssetIDs(patched.Doc); len(got) != 1 || got[0] != "ast_pic" {
		t.Fatalf("expected patched image [ast_pic], got %v", got)
	}
	if links := collectMarksByType(patched.Doc, "documentLink"); len(links) != 2 {
		t.Fatalf("expected 2 documentLinks after patch, got %+v", links)
	}
}
