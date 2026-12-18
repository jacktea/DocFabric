package source

import (
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
)

func TestProjectNativeSpaceTreeZeroLeakSkeletonAndDocNesting(t *testing.T) {
	t.Parallel()

	nodes := []spaceNode{
		{
			id: "fld_kept_empty", kind: string(transfer.NodeKindFolder), position: 1,
			name: ptr("Empty Approved"), slug: ptr("empty-approved"),
			labels: map[string]string{"en": "Empty Approved", "zh-CN": "已批准空目录"},
		},
		{
			id: "doc_unapproved", kind: string(transfer.NodeKindDocument), parent: ptr("fld_kept_empty"),
			position: 1, documentID: ptr("doc_unapproved"),
		},
		{
			id: "doc_secret", kind: string(transfer.NodeKindDocument), position: 2,
			documentID: ptr("doc_secret"),
		},
		{
			id: "doc_child_of_secret", kind: string(transfer.NodeKindDocument), parent: ptr("doc_secret"),
			position: 1, documentID: ptr("doc_child_of_secret"),
		},
		{
			id: "doc_parent", kind: string(transfer.NodeKindDocument), position: 3,
			documentID: ptr("doc_parent"),
		},
		{
			id: "doc_nested", kind: string(transfer.NodeKindDocument), parent: ptr("doc_parent"),
			position: 1, documentID: ptr("doc_nested"),
		},
	}

	readable := map[string]nativepkg.DocumentBundle{
		"doc_child_of_secret": {Document: nativepkg.DocumentMetadata{OriginalID: "doc_child_of_secret"}},
		"doc_parent":          {Document: nativepkg.DocumentMetadata{OriginalID: "doc_parent"}},
		"doc_nested":          {Document: nativepkg.DocumentMetadata{OriginalID: "doc_nested"}},
	}

	projected, docIDs := projectNativeSpaceTree(nodes, readable)

	if len(docIDs) != 3 || docIDs[0] != "doc_child_of_secret" || docIDs[1] != "doc_parent" || docIDs[2] != "doc_nested" {
		t.Fatalf("unexpected docIDs order: %+v", docIDs)
	}
	if len(projected) != 4 {
		t.Fatalf("expected 4 nodes (1 empty folder + 3 visible docs), got %d: %+v", len(projected), projected)
	}

	// Folder skeleton preserved with labels and position 1.
	if projected[0].OriginalID != "fld_kept_empty" || projected[0].Kind != nativepkg.NodeKindFolder || projected[0].Position != 1 {
		t.Fatalf("unexpected folder node: %+v", projected[0])
	}
	if projected[0].Labels["zh-CN"] != "已批准空目录" {
		t.Fatalf("expected folder labels preserved, got %+v", projected[0].Labels)
	}

	// Child of unreadable doc floated to root with dense position 2 (no gap from hidden parent).
	if projected[1].OriginalID != "doc_child_of_secret" || projected[1].ParentOriginalID != nil || projected[1].Position != 2 {
		t.Fatalf("expected floated doc at root pos 2, got %+v", projected[1])
	}

	// Visible parent doc at root pos 3, with nested child doc under doc_parent pos 1.
	if projected[2].OriginalID != "doc_parent" || projected[2].Position != 3 {
		t.Fatalf("unexpected parent doc node: %+v", projected[2])
	}
	if projected[3].OriginalID != "doc_nested" || projected[3].ParentOriginalID == nil || *projected[3].ParentOriginalID != "doc_parent" || projected[3].Position != 1 {
		t.Fatalf("unexpected nested doc node: %+v", projected[3])
	}
}

func TestNativeWarningCollectorAndHelpers(t *testing.T) {
	t.Parallel()

	c := newNativeWarningCollector()
	c.add(coreapi.ExportWarningNoApprovedRevision, "skipped unapproved", "doc_2")
	c.add(coreapi.ExportWarningNoApprovedRevision, "skipped unapproved", "doc_2")
	c.add(coreapi.ExportWarningNoApprovedRevision, "skipped unapproved", "doc_1")
	c.add(coreapi.ExportWarningMissingLocale, "missing locale", "doc_1")

	res := &NativeExportResult{Warnings: c.list()}
	if len(res.Warnings) != 2 {
		t.Fatalf("expected 2 deduplicated warnings, got %d", len(res.Warnings))
	}
	if len(res.Warnings[0].DocumentIds) != 2 {
		t.Fatalf("expected 2 documentIds on first warning, got %+v", res.Warnings[0].DocumentIds)
	}
	codes := res.WarningCodes()
	if len(codes) != 2 || codes[0] != coreapi.ExportWarningMissingLocale || codes[1] != coreapi.ExportWarningNoApprovedRevision {
		t.Fatalf("unexpected sorted warning codes: %+v", codes)
	}

	var nilRes *NativeExportResult
	if got := nilRes.WarningCodes(); got == nil || len(got) != 0 {
		t.Fatalf("expected non-nil empty slice for nil result, got %#v", got)
	}

	if got := normalizeMediaType("IMAGE/PNG; charset=utf-8"); got != "image/png" {
		t.Fatalf("normalizeMediaType = %q, want image/png", got)
	}
	if got := normalizeMediaType(""); got != "application/octet-stream" {
		t.Fatalf("normalizeMediaType empty = %q, want application/octet-stream", got)
	}
	locs := normalizeLocaleSlice([]string{" zh-CN ", "en", "zh-CN", ""})
	if len(locs) != 2 || locs[0] != "zh-CN" || locs[1] != "en" {
		t.Fatalf("normalizeLocaleSlice = %+v", locs)
	}
}
