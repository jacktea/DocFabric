package source

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/pkg/transfer"
)

// TestEffectiveRoleComposition pins the ADR-010/ADR-039 role composition the
// loader applies: the Project role applies for administrators or inherit
// chains, Space grants supplement unless the Document is custom, and Document
// grants always apply. The Project membership gate itself is enforced by
// Loader.Document, which refuses every role when core_project_role is NULL.
func TestEffectiveRoleComposition(t *testing.T) {
	cases := []struct {
		name                         string
		member, spaceGrant, docGrant string
		docMode, spaceMode           string
		want                         string
	}{
		{"project administrator wins", "administrator", "", "", "custom", "restricted", "administrator"},
		{"inherit chain uses the project role", "editor", "", "", "inherit", "inherit", "editor"},
		{"restricted space drops the project role", "editor", "", "", "inherit", "restricted", ""},
		{"space grant supplements an inherit space", "viewer", "editor", "", "inherit", "inherit", "editor"},
		{"custom document ignores the space grant", "viewer", "administrator", "", "custom", "inherit", ""},
		{"custom document keeps document grants", "viewer", "administrator", "reviewer", "custom", "inherit", "reviewer"},
		{"document grant always applies", "viewer", "", "reviewer", "custom", "restricted", "reviewer"},
		{"highest source wins", "viewer", "editor", "administrator", "inherit", "inherit", "administrator"},
	}
	for _, tc := range cases {
		got := effectiveRole(tc.member, tc.spaceGrant, tc.docGrant, tc.docMode, tc.spaceMode)
		if got != tc.want {
			t.Errorf("%s: effectiveRole = %q, want %q", tc.name, got, tc.want)
		}
	}
}

// TestSelectSubtree covers whole-Space selection, a subtree root and the masked
// error for a root outside the Space.
func TestSelectSubtree(t *testing.T) {
	nodes := []spaceNode{
		{id: "folder", kind: string(transfer.NodeKindFolder)},
		{id: "child", kind: string(transfer.NodeKindDocument), parent: ptr("folder"), documentID: ptr("doc1")},
		{id: "grandchild", kind: string(transfer.NodeKindDocument), parent: ptr("child"), documentID: ptr("doc2")},
		{id: "root-doc", kind: string(transfer.NodeKindDocument), documentID: ptr("doc3")},
	}
	whole, err := selectSubtree(nodes, "")
	if err != nil || len(whole) != len(nodes) {
		t.Fatalf("whole space: %v len=%d", err, len(whole))
	}
	subtree, err := selectSubtree(nodes, "child")
	if err != nil {
		t.Fatalf("subtree: %v", err)
	}
	if len(subtree) != 2 || subtree[0].id != "child" || subtree[1].id != "grandchild" {
		t.Fatalf("subtree = %+v, want child and grandchild", subtree)
	}
	if _, err := selectSubtree(nodes, "missing"); !errors.Is(err, ErrNoRoot) {
		t.Fatalf("missing root error = %v, want ErrNoRoot", err)
	}
}

func ptr(value string) *string { return &value }

// TestFindBlockAndSection proves the excerpt lookup picks the exact block and
// returns the section a heading introduces, so a paragraph excerpt narrows to
// one block while a section heading keeps its whole section.
func TestFindBlockAndSection(t *testing.T) {
	blocks := []map[string]any{
		{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1}},
		{"type": "paragraph", "id": "p1"},
		{"type": "heading", "id": "h2", "attrs": map[string]any{"level": 2}},
		{"type": "paragraph", "id": "p2"},
		{"type": "heading", "id": "h3", "attrs": map[string]any{"level": 1}},
	}
	paragraph, section := findBlock(blocks, "p1")
	if paragraph["id"] != "p1" || len(section) != 3 {
		t.Fatalf("paragraph lookup = %v / %d section blocks", paragraph, len(section))
	}
	heading, section := findBlock(blocks, "h2")
	if heading["id"] != "h2" {
		t.Fatalf("heading lookup = %v", heading)
	}
	if len(section) != 2 || section[0]["id"] != "h2" || section[1]["id"] != "p2" {
		t.Fatalf("heading section = %v, want h2 and its paragraph", section)
	}
	if found, _ := findBlock(blocks, "absent"); found != nil {
		t.Fatalf("absent block must not resolve")
	}
}

// TestLookupOperation reads both YAML and JSON OpenAPI documents through the
// same generic tree so an apiRef card can name its method and path.
func TestLookupOperation(t *testing.T) {
	yamlDocument := []byte("openapi: 3.1.0\npaths:\n  /documents/{documentId}/export:\n    post:\n      operationId: exportDocument\n")
	path, method, ok := lookupOperation(yamlDocument, "exportDocument")
	if !ok || path != "/documents/{documentId}/export" || method != "POST" {
		t.Fatalf("yaml lookup = %q %q %v", path, method, ok)
	}
	jsonDocument := []byte(`{"paths":{"/spaces/{spaceId}/export-jobs":{"post":{"operationId":"createSpaceExportJob"}}}}`)
	path, method, ok = lookupOperation(jsonDocument, "createSpaceExportJob")
	if !ok || path != "/spaces/{spaceId}/export-jobs" || method != "POST" {
		t.Fatalf("json lookup = %q %q %v", path, method, ok)
	}
	if _, _, ok := lookupOperation(jsonDocument, "exportDocument"); ok {
		t.Fatalf("absent operation must not resolve")
	}
}

type mockRow struct {
	scanFn func(dest ...any) error
}

func (r mockRow) Scan(dest ...any) error {
	return r.scanFn(dest...)
}

type mockRows struct {
	pgx.Rows
	items [][]any
	idx   int
	err   error
}

func (r *mockRows) Next() bool {
	if r.idx >= len(r.items) {
		return false
	}
	r.idx++
	return true
}

func (r *mockRows) Scan(dest ...any) error {
	row := r.items[r.idx-1]
	for i := range dest {
		switch ptr := dest[i].(type) {
		case *string:
			*ptr = row[i].(string)
		case *int:
			*ptr = row[i].(int)
		case **string:
			if row[i] == nil {
				*ptr = nil
			} else {
				v := row[i].(string)
				*ptr = &v
			}
		case *bool:
			*ptr = row[i].(bool)
		}
	}
	return nil
}

func (r *mockRows) Err() error { return r.err }
func (r *mockRows) Close()     {}

type mockQuerier struct {
	onQueryRow func(sql string, args ...any) pgx.Row
	onQuery    func(sql string, args ...any) (pgx.Rows, error)
}

func (q *mockQuerier) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	return q.onQueryRow(sql, args...)
}

func (q *mockQuerier) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	return q.onQuery(sql, args...)
}

func TestSpaceBundlePropagatesUnexpectedDBErrorAndResolveDocumentRefPinsLocale(t *testing.T) {
	dbBoom := errors.New("db connection reset")
	var capturedRefSQL string
	var capturedRefArgs []any

	q := &mockQuerier{
		onQueryRow: func(sql string, args ...any) pgx.Row {
			switch {
			case strings.Contains(sql, "core_project_role($1,$2) IS NOT NULL"):
				return mockRow{scanFn: func(dest ...any) error {
					*(dest[0].(*bool)) = true
					return nil
				}}
			case strings.Contains(sql, "FROM spaces s WHERE s.id=$1"):
				return mockRow{scanFn: func(dest ...any) error {
					*(dest[0].(*string)) = "prj_1"
					*(dest[1].(*string)) = "Space Name"
					*(dest[2].(*string)) = ""
					*(dest[3].(*string)) = "editor"
					return nil
				}}
			case strings.Contains(sql, "FROM documents d"):
				return mockRow{scanFn: func(dest ...any) error {
					if len(args) > 0 && args[0] == "doc_boom" {
						return dbBoom
					}
					*(dest[0].(*string)) = "prj_1"
					*(dest[1].(*string)) = "spc_1"
					*(dest[2].(*string)) = "doc-ref"
					*(dest[3].(*string)) = "kdoc"
					*(dest[4].(*string)) = "inherit"
					*(dest[5].(*string)) = "inherit"
					*(dest[6].(*string)) = "editor"
					*(dest[7].(*string)) = ""
					*(dest[8].(*string)) = ""
					return nil
				}}
			case strings.Contains(sql, "FROM document_variants v"):
				capturedRefSQL = sql
				capturedRefArgs = args
				return mockRow{scanFn: func(dest ...any) error {
					*(dest[0].(*string)) = "Target Title"
					*(dest[1].(*[]byte)) = []byte(`{"type":"document","content":[{"type":"paragraph","id":"blk_1","content":[{"type":"text","text":"Target text"}]}]}`)
					return nil
				}}
			default:
				return mockRow{scanFn: func(dest ...any) error { return pgx.ErrNoRows }}
			}
		},
		onQuery: func(sql string, _ ...any) (pgx.Rows, error) {
			if strings.Contains(sql, "FROM space_nodes") {
				return &mockRows{
					items: [][]any{
						{"node_1", "document", nil, 1, nil, []byte("{}"), nil, "doc_boom"},
					},
				}, nil
			}
			return &mockRows{}, nil
		},
	}

	loader := New(q, nil, "prj_1", "usr_1", "zh-CN", transfer.ContentModeApproved)
	if _, err := loader.SpaceBundle(context.Background(), "spc_1", ""); !errors.Is(err, dbBoom) {
		t.Fatalf("expected SpaceBundle to propagate db error, got %v", err)
	}

	ref, err := loader.ResolveDocumentRef(context.Background(), "doc_ref", "blk_1")
	if err != nil {
		t.Fatalf("ResolveDocumentRef failed: %v", err)
	}
	if ref == nil || ref.DocumentTitle != "Target Title" {
		t.Fatalf("unexpected resolved ref: %+v", ref)
	}
	if !strings.Contains(capturedRefSQL, "v.locale=$2") || len(capturedRefArgs) != 2 || capturedRefArgs[1] != "zh-CN" {
		t.Fatalf("expected ResolveDocumentRef to filter by target locale zh-CN, sql=%q args=%v", capturedRefSQL, capturedRefArgs)
	}
}
