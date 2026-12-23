package transfer_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/pkg/transfer"
)

func simpleBody(id, text string) map[string]any {
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   id,
				"content": []any{
					map[string]any{
						"type": "text",
						"text": text,
					},
				},
			},
		},
	}
}

func TestSanitizeFilenameAndDeduplicator(t *testing.T) {
	t.Parallel()

	cases := []struct {
		raw      string
		fallback string
		want     string
		changed  bool
	}{
		{"Normal Name", "fallback", "Normal Name", false},
		{"  a/b\\c:d*e?f\"g<h>i|j. ", "fallback", "a-b-c-d-e-f-g-h-i-j", true},
		{"CON", "fallback", "CON_", true},
		{"lpt1", "fallback", "lpt1_", true},
		{"...", "fallback", "fallback", true},
		{strings.Repeat("汉", 130), "fallback", strings.Repeat("汉", 120), true},
	}
	for _, tc := range cases {
		got, changed := transfer.SanitizeFilename(tc.raw, tc.fallback)
		if got != tc.want || changed != tc.changed {
			t.Fatalf("SanitizeFilename(%q)=%q,%v want %q,%v", tc.raw, got, changed, tc.want, tc.changed)
		}
	}

	assetName, assetChanged := transfer.SanitizeAssetFilename("../../dir/my:chart?.PNG", "asset-1", ".png")
	if assetName != "my-chart-.png" || !assetChanged {
		t.Fatalf("SanitizeAssetFilename got %q,%v", assetName, assetChanged)
	}

	dedup := transfer.NewNameDeduplicator()
	if n, d := dedup.Allocate("Guide"); n != "Guide" || d {
		t.Fatalf("first allocate got %q,%v", n, d)
	}
	if n, d := dedup.Allocate("guide"); n != "guide (2)" || !d {
		t.Fatalf("case-insensitive collision got %q,%v", n, d)
	}
	if n, d := dedup.Allocate("Guide"); n != "Guide (3)" || !d {
		t.Fatalf("third allocate got %q,%v", n, d)
	}
}

func TestBuildSpaceBundlePruningPermissionsAndContainerDocs(t *testing.T) {
	t.Parallel()

	rev1 := int64(1)
	in := transfer.SpaceBundleInput{
		SpaceID:     "sp_1",
		SpaceName:   "Product Docs",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:       "fld_empty_after_trim",
				Kind:     transfer.NodeKindFolder,
				Title:    "Secret Folder",
				Position: 1,
				Children: []*transfer.TreeNodeInput{
					{
						ID:                  "doc_secret",
						DocumentID:          "doc_secret",
						Kind:                transfer.NodeKindDocument,
						Title:               "Top Secret Roadmap",
						Position:            1,
						Readable:            false,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             &transfer.DocumentContent{DocumentID: "doc_secret", Locale: "zh-CN", Title: "Top Secret Roadmap", Body: simpleBody("b-sec", "secret")},
					},
				},
			},
			{
				ID:                  "doc_unreadable_parent",
				DocumentID:          "doc_unreadable_parent",
				Kind:                transfer.NodeKindDocument,
				Title:               "Hidden Parent",
				Position:            2,
				Readable:            false,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content:             &transfer.DocumentContent{DocumentID: "doc_unreadable_parent", Locale: "zh-CN", Title: "Hidden Parent", Body: simpleBody("b-hp", "hidden")},
				Children: []*transfer.TreeNodeInput{
					{
						ID:                  "doc_lifted_child",
						DocumentID:          "doc_lifted_child",
						Kind:                transfer.NodeKindDocument,
						Title:               "Lifted Child",
						Position:            1,
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             &transfer.DocumentContent{DocumentID: "doc_lifted_child", Locale: "zh-CN", Title: "Lifted Child", Revision: &rev1, Body: simpleBody("b-lc", "visible child")},
					},
				},
			},
			{
				ID:                  "doc_container",
				DocumentID:          "doc_container",
				Kind:                transfer.NodeKindDocument,
				Title:               "QuickStart",
				Position:            3,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content:             &transfer.DocumentContent{DocumentID: "doc_container", Locale: "zh-CN", Title: "QuickStart", Revision: &rev1, Body: simpleBody("b-qs", "overview")},
				Children: []*transfer.TreeNodeInput{
					{
						ID:                  "doc_install",
						DocumentID:          "doc_install",
						Kind:                transfer.NodeKindDocument,
						Title:               "Install",
						Position:            1,
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             &transfer.DocumentContent{DocumentID: "doc_install", Locale: "zh-CN", Title: "Install", Revision: &rev1, Body: simpleBody("b-ins", "install steps")},
					},
					{
						ID:                  "doc_draft_only",
						DocumentID:          "doc_draft_only",
						Kind:                transfer.NodeKindDocument,
						Title:               "Draft Only",
						Position:            2,
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: false,
						Content:             &transfer.DocumentContent{DocumentID: "doc_draft_only", Locale: "zh-CN", Title: "Draft Only", Body: simpleBody("b-do", "draft")},
					},
					{
						ID:                  "doc_no_locale",
						DocumentID:          "doc_no_locale",
						Kind:                transfer.NodeKindDocument,
						Title:               "English Only",
						Position:            3,
						Readable:            true,
						HasLocale:           false,
						HasApprovedRevision: false,
					},
				},
			},
		},
	}

	bundle, err := transfer.BuildSpaceBundle(context.Background(), in, transfer.FuncResolver{})
	if err != nil {
		t.Fatalf("BuildSpaceBundle unexpected err: %v", err)
	}
	if bundle.DocumentCount != 3 {
		t.Fatalf("expected 3 visible docs, got %d", bundle.DocumentCount)
	}
	// Empty folder "fld_empty_after_trim" must be pruned.
	for _, n := range bundle.Nodes {
		if n.ID == "fld_empty_after_trim" || n.DocumentID == "doc_secret" || n.DocumentID == "doc_unreadable_parent" {
			t.Fatalf("unexpected leaked or unpruned node: %+v", n)
		}
	}
	// Container doc path must be QuickStart/QuickStart.md and child QuickStart/Install.md.
	if got := bundle.Documents["doc_container"].FilePath(".md"); got != "QuickStart/QuickStart.md" {
		t.Fatalf("container doc path got %q", got)
	}
	if got := bundle.Documents["doc_install"].FilePath(".md"); got != "QuickStart/Install.md" {
		t.Fatalf("child doc path got %q", got)
	}
	if got := bundle.Documents["doc_lifted_child"].FilePath(".md"); got != "Lifted Child.md" {
		t.Fatalf("lifted child path got %q", got)
	}

	// Verify warnings never mention secret/unreadable documents.
	for _, w := range bundle.Warnings {
		for _, id := range w.DocumentIDs {
			if id == "doc_secret" || id == "doc_unreadable_parent" {
				t.Fatalf("unreadable document %q leaked into warning %+v", id, w)
			}
		}
		if strings.Contains(w.Message, "Top Secret") || strings.Contains(w.Message, "Hidden Parent") {
			t.Fatalf("unreadable title leaked in warning message: %q", w.Message)
		}
	}
	codes := bundle.WarningCodes()
	if !containsCode(codes, transfer.ExportWarningMissingLocale) || !containsCode(codes, transfer.ExportWarningNoApprovedRevision) {
		t.Fatalf("expected missing_locale and no_approved_revision warnings, got %v", codes)
	}
}

func TestBuildSpaceBundleEmptyScope(t *testing.T) {
	t.Parallel()

	_, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp_1",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:       "fld_1",
				Kind:     transfer.NodeKindFolder,
				Title:    "Empty",
				Position: 1,
				Children: []*transfer.TreeNodeInput{
					{ID: "doc_hidden", DocumentID: "doc_hidden", Kind: transfer.NodeKindDocument, Readable: false},
				},
			},
		},
	}, nil)
	if !errors.Is(err, transfer.ErrEmptyScope) {
		t.Fatalf("expected ErrEmptyScope, got %v", err)
	}
}

func TestResolverSnippetCycleDocumentRefPlaceholderAndLinks(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "snippetRef",
				"id":   "blk-snip-ok",
				"attrs": map[string]any{
					"snippetId": "snip-1",
					"revision":  float64(3),
				},
			},
			map[string]any{
				"type": "snippetRef",
				"id":   "blk-snip-cycle",
				"attrs": map[string]any{
					"snippetId": "snip-cycle",
					"revision":  float64(1),
				},
			},
			map[string]any{
				"type": "documentRef",
				"id":   "blk-docref-ok",
				"attrs": map[string]any{
					"documentId": "doc-auth",
					"blockId":    "b1",
				},
			},
			map[string]any{
				"type": "documentRef",
				"id":   "blk-docref-secret",
				"attrs": map[string]any{
					"documentId": "doc-forbidden",
					"blockId":    "b-secret",
				},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "blk-link-para",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Outside target",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ-1",
									"documentId":   "doc-outside",
								},
							},
						},
					},
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Snippet: func(_ context.Context, snippetID string, rev int64) (*transfer.SnippetContent, error) {
			if snippetID == "snip-1" && rev == 3 {
				return &transfer.SnippetContent{
					SnippetID: "snip-1",
					Revision:  3,
					Blocks: []map[string]any{
						{
							"type": "paragraph",
							"id":   "snip-p1",
							"content": []any{
								map[string]any{"type": "text", "text": "Approved legal footer"},
							},
						},
					},
				}, nil
			}
			if snippetID == "snip-cycle" {
				return &transfer.SnippetContent{
					SnippetID: "snip-cycle",
					Revision:  1,
					Blocks: []map[string]any{
						{
							"type":  "snippetRef",
							"id":    "snip-nested-cycle",
							"attrs": map[string]any{"snippetId": "snip-cycle", "revision": float64(1)},
						},
					},
				}, nil
			}
			return nil, errors.New("not found")
		},
		DocumentRef: func(_ context.Context, docID, blockID string) (*transfer.DocumentRefContent, error) {
			if docID == "doc-auth" && blockID == "b1" {
				return &transfer.DocumentRefContent{
					DocumentID:    "doc-auth",
					DocumentTitle: "Glossary",
					BlockID:       "b1",
					Blocks: []map[string]any{
						{
							"type": "paragraph",
							"id":   "b1",
							"content": []any{
								map[string]any{"type": "text", "text": "Authorized excerpt."},
							},
						},
					},
				}, nil
			}
			return nil, errors.New("forbidden")
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-main",
		Locale:     "zh-CN",
		Title:      "Main Doc",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}

	doc := bundle.OrderedDocs[0]
	if len(doc.ResolvedBlocks) != 5 {
		t.Fatalf("expected 5 resolved blocks, got %d", len(doc.ResolvedBlocks))
	}
	// snip-1 expanded
	if doc.ResolvedBlocks[0].Unavailable || len(doc.ResolvedBlocks[0].SnippetBlocks) != 1 {
		t.Fatalf("expected snip-1 expanded, got %+v", doc.ResolvedBlocks[0])
	}
	// snip-cycle expanded depth 1 then hit cycle guard on inner snippetRef
	cycleOuter := doc.ResolvedBlocks[1]
	if len(cycleOuter.SnippetBlocks) != 1 || !cycleOuter.SnippetBlocks[0].Unavailable {
		t.Fatalf("expected cycle snippet inner block to be marked unavailable, got %+v", cycleOuter)
	}
	// docref-ok expanded
	if doc.ResolvedBlocks[2].Unavailable || doc.ResolvedBlocks[2].DocumentRefTitle != "Glossary" {
		t.Fatalf("expected authorized documentRef, got %+v", doc.ResolvedBlocks[2])
	}
	// docref-secret neutral placeholder without leaking target title
	if !doc.ResolvedBlocks[3].Unavailable || doc.ResolvedBlocks[3].DocumentRefTitle != "" {
		t.Fatalf("expected neutral placeholder for unauthorized documentRef, got %+v", doc.ResolvedBlocks[3])
	}

	codes := bundle.WarningCodes()
	for _, want := range []transfer.ExportWarningCode{
		transfer.ExportWarningSnippetUnavailable,
		transfer.ExportWarningDocumentRefUnavailable,
		transfer.ExportWarningLinkTargetOutsideScope,
	} {
		if !containsCode(codes, want) {
			t.Fatalf("expected warning code %q in %v", want, codes)
		}
	}
}

func containsCode(list []transfer.ExportWarningCode, target transfer.ExportWarningCode) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}

func TestBuildSpaceBundleSkipsNonKdocDocuments(t *testing.T) {
	t.Parallel()

	kdocBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "blk-1",
				"content": []any{map[string]any{"type": "text", "text": "Readable KDoc"}},
			},
		},
	}

	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "spc_mixed",
		SpaceName:   "Mixed Space",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeLatestDraft,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:           "doc_kdoc",
				DocumentID:   "doc_kdoc",
				Kind:         transfer.NodeKindDocument,
				DocumentKind: "kdoc",
				Title:        "在线文档",
				Position:     1,
				Readable:     true,
				HasLocale:    true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc_kdoc",
					Locale:     "zh-CN",
					Title:      "在线文档",
					Body:       kdocBody,
				},
			},
			{
				ID:           "doc_file",
				DocumentID:   "doc_file",
				Kind:         transfer.NodeKindDocument,
				DocumentKind: "file",
				Title:        "产品手册.pdf",
				Position:     2,
				Readable:     true,
			},
			{
				ID:           "doc_board",
				DocumentID:   "doc_board",
				Kind:         transfer.NodeKindDocument,
				DocumentKind: "board",
				Title:        "架构图",
				Position:     3,
				Readable:     true,
			},
			{
				ID:           "doc_secret_file",
				DocumentID:   "doc_secret_file",
				Kind:         transfer.NodeKindDocument,
				DocumentKind: "file",
				Title:        "机密.pdf",
				Position:     4,
				Readable:     false,
			},
		},
	}, nil)
	if err != nil {
		t.Fatalf("mixed BuildSpaceBundle failed: %v", err)
	}
	if bundle.DocumentCount != 1 {
		t.Fatalf("DocumentCount = %d, want 1", bundle.DocumentCount)
	}
	if bundle.SkippedNonKdocCount != 2 {
		t.Fatalf("SkippedNonKdocCount = %d, want 2 (unreadable file must not count)", bundle.SkippedNonKdocCount)
	}
	if !containsCode(bundle.WarningCodes(), transfer.ExportWarningNonKdocSkipped) {
		t.Fatalf("expected non_kdoc_skipped warning, got %v", bundle.WarningCodes())
	}

	// Scope containing ONLY file/board must return ErrEmptyScope.
	_, err = transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "spc_nonkdoc",
		SpaceName:   "Files Only",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeLatestDraft,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:           "doc_file",
				DocumentID:   "doc_file",
				Kind:         transfer.NodeKindDocument,
				DocumentKind: "file",
				Title:        "仅文件.pdf",
				Position:     1,
				Readable:     true,
			},
			{
				ID:           "doc_board",
				DocumentID:   "doc_board",
				Kind:         transfer.NodeKindDocument,
				DocumentKind: "board",
				Title:        "仅画板",
				Position:     2,
				Readable:     true,
			},
		},
	}, nil)
	if !errors.Is(err, transfer.ErrEmptyScope) {
		t.Fatalf("non-kdoc-only scope: got %v, want ErrEmptyScope", err)
	}
}
