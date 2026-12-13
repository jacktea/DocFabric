package core

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func TestCanManageSpaceTreePolicy(t *testing.T) {
	if !canManageSpaceTree("administrator") || !canManageSpaceTree("reviewer") || !canManageSpaceTree("editor") {
		t.Fatal("expected administrator, reviewer, and editor to manage space tree")
	}
	if canManageSpaceTree("viewer") || canManageSpaceTree("") {
		t.Fatal("expected viewer and empty role to be denied space tree management")
	}
}

func TestSpaceFolderInputParsers(t *testing.T) {
	for _, bad := range []string{`null`, `""`, `"   "`, `123`, `"` + strings.Repeat("a", maxSpaceFolderName+1) + `"`, `"a\u0000b"`} {
		if _, rej := parseSpaceFolderName(json.RawMessage(bad)); rej == nil {
			t.Fatalf("expected invalid name for %s", bad)
		}
	}
	if got, rej := parseSpaceFolderName(json.RawMessage(`"  Guides  "`)); rej != nil || got != "Guides" {
		t.Fatalf("unexpected trimmed name %q / %v", got, rej)
	}

	for _, bad := range []string{`null`, `0`, `-1`, `"1"`, `1.5`, `{}`} {
		if _, rej := parseSpacePosition(json.RawMessage(bad)); rej == nil {
			t.Fatalf("expected invalid position for %s", bad)
		}
	}
	if got, rej := parseSpacePosition(json.RawMessage(`3`)); rej != nil || got != 3 {
		t.Fatalf("unexpected position %d / %v", got, rej)
	}

	if got, rej := parseOptionalParentNodeID(nil); rej != nil || got != nil {
		t.Fatalf("expected nil parent for absent field, got %v / %v", got, rej)
	}
	if got, rej := parseOptionalParentNodeID(json.RawMessage(`null`)); rej != nil || got != nil {
		t.Fatalf("expected nil parent for JSON null, got %v / %v", got, rej)
	}
	if _, rej := parseOptionalParentNodeID(json.RawMessage(`"bad id"`)); rej == nil {
		t.Fatal("expected invalid parent for malformed id")
	}
	if got, rej := parseOptionalParentNodeID(json.RawMessage(`"f_123"`)); rej != nil || got == nil || *got != "f_123" {
		t.Fatalf("unexpected parent %v / %v", got, rej)
	}
}

func TestProjectVisibleSpaceTreeMaskingAndFloating(t *testing.T) {
	str := func(s string) *string { return &s }
	variant := func(locale, title, state string) coreapi.VariantSummary {
		return coreapi.VariantSummary{
			Locale:         locale,
			Title:          title,
			EditorialState: coreapi.VariantSummaryEditorialState(state),
		}
	}

	// Tree layout:
	// - f_root (pos 1)
	//   - d_1 (visible, pos 1)
	//   - d_secret (hidden, pos 2)
	//     - d_child_a (visible, pos 1)
	//     - d_secret_nested (hidden, pos 2)
	//       - d_grandchild (visible, pos 1)
	//     - d_child_b (visible, pos 3)
	//   - d_2 (visible, pos 3)
	// - d_secret_root (hidden, pos 2)
	//   - d_floated_to_root (visible, pos 1)
	nodes := []spaceNodeRow{
		{id: "f_root", space: "s1", project: "p1", kind: "folder", parent: nil, position: 1, name: str("Guides"), slug: str("guides"), version: "v1"},
		{id: "d_secret_root", space: "s1", project: "p1", kind: "document", parent: nil, position: 2, documentID: str("d_secret_root"), version: "v2"},
		{id: "d_1", space: "s1", project: "p1", kind: "document", parent: str("f_root"), position: 1, documentID: str("d_1"), version: "v3"},
		{id: "d_secret", space: "s1", project: "p1", kind: "document", parent: str("f_root"), position: 2, documentID: str("d_secret"), version: "v4"},
		{id: "d_2", space: "s1", project: "p1", kind: "document", parent: str("f_root"), position: 3, documentID: str("d_2"), version: "v5"},
		{id: "d_child_a", space: "s1", project: "p1", kind: "document", parent: str("d_secret"), position: 1, documentID: str("d_child_a"), version: "v6"},
		{id: "d_secret_nested", space: "s1", project: "p1", kind: "document", parent: str("d_secret"), position: 2, documentID: str("d_secret_nested"), version: "v7"},
		{id: "d_child_b", space: "s1", project: "p1", kind: "document", parent: str("d_secret"), position: 3, documentID: str("d_child_b"), version: "v8"},
		{id: "d_grandchild", space: "s1", project: "p1", kind: "document", parent: str("d_secret_nested"), position: 1, documentID: str("d_grandchild"), version: "v9"},
		{id: "d_floated_to_root", space: "s1", project: "p1", kind: "document", parent: str("d_secret_root"), position: 1, documentID: str("d_floated_to_root"), version: "v10"},
	}

	visibleDocs := map[string]rawTreeDocumentMeta{
		"d_1":               {role: str("viewer"), slug: str("d-1"), variants: []coreapi.VariantSummary{variant("en", "Doc 1", "approved")}},
		"d_2":               {role: str("viewer"), slug: str("d-2"), variants: []coreapi.VariantSummary{variant("en", "Doc 2", "draft"), variant("zh-CN", "文档 2", "in_review")}},
		"d_child_a":         {role: str("viewer"), slug: str("child-a"), variants: []coreapi.VariantSummary{variant("en", "Child A", "draft")}},
		"d_grandchild":      {role: str("viewer"), slug: str("grandchild"), variants: []coreapi.VariantSummary{variant("en", "Grandchild", "approved")}},
		"d_child_b":         {role: str("viewer"), slug: str("child-b"), variants: []coreapi.VariantSummary{variant("en", "Child B", "draft")}},
		"d_floated_to_root": {role: str("viewer"), slug: str("floated-root"), variants: []coreapi.VariantSummary{variant("en", "Floated Root", "draft")}},
	}

	reqLocale := "zh-CN"
	projected, placements := projectVisibleSpaceTree(nodes, visibleDocs, "org1", "u1", "viewer", "en", &reqLocale)

	if len(projected) != 7 {
		t.Fatalf("expected 7 visible nodes, got %d", len(projected))
	}
	for _, n := range projected {
		if n.NodeId == "d_secret" || n.NodeId == "d_secret_nested" || n.NodeId == "d_secret_root" {
			t.Fatalf("leaked hidden node %s", n.NodeId)
		}
	}

	// Root ordering: f_root(1), d_floated_to_root(2)
	if projected[0].NodeId != "f_root" || projected[0].Position != 1 || nullableIDStr(projected[0].ParentNodeId) != "" {
		t.Fatalf("unexpected root[0]: %+v", projected[0])
	}
	if projected[1].NodeId != "d_floated_to_root" || projected[1].Position != 2 || nullableIDStr(projected[1].ParentNodeId) != "" {
		t.Fatalf("unexpected root[1]: %+v", projected[1])
	}

	// Under f_root: d_1(1), d_child_a(2), d_grandchild(3), d_child_b(4), d_2(5)
	expectedUnderRoot := []string{"d_1", "d_child_a", "d_grandchild", "d_child_b", "d_2"}
	for idx, expectedID := range expectedUnderRoot {
		got := projected[2+idx]
		if got.NodeId != expectedID || got.Position != idx+1 || nullableIDStr(got.ParentNodeId) != "f_root" {
			t.Fatalf("under f_root slot %d: got %s pos=%d parent=%s, want %s pos=%d", idx, got.NodeId, got.Position, nullableIDStr(got.ParentNodeId), expectedID, idx+1)
		}
	}

	// Verify locale projection: d_2 has zh-CN, d_1 falls back to en with missingRequestedLocale=true
	if got := projected[2]; !got.MissingRequestedLocale || got.DisplayTitle.MustGet() != "Doc 1" || got.EditorialState.MustGet() != "approved" {
		t.Fatalf("unexpected d_1 fallback projection: %+v", got)
	}
	if got := projected[6]; got.MissingRequestedLocale || got.DisplayTitle.MustGet() != "文档 2" || got.EditorialState.MustGet() != "in_review" {
		t.Fatalf("unexpected d_2 zh-CN projection: %+v", got)
	}

	// Verify placements ancestorPath contains no hidden ancestor
	gp := placements["d_grandchild"]
	if gp.visibleParent == nil || *gp.visibleParent != "f_root" || gp.position != 3 || len(gp.ancestors) != 1 || gp.ancestors[0].NodeId != "f_root" {
		t.Fatalf("unexpected grandchild placement: %+v", gp)
	}
	fp := placements["d_floated_to_root"]
	if fp.visibleParent != nil || fp.position != 2 || len(fp.ancestors) != 0 {
		t.Fatalf("unexpected floated_to_root placement: %+v", fp)
	}
}

func TestSpaceFolderLabelsParsingAndProjection(t *testing.T) {
	for _, bad := range []string{`null`, `[]`, `"Guides"`, `{"bad locale":"x"}`, `{"en-US":""}`, `{"en-US":"   "}`, `{"en-us":"A","en-US":"B"}`} {
		if _, rej := parseSpaceFolderLabels(json.RawMessage(bad)); rej == nil {
			t.Fatalf("expected invalid labels for %s", bad)
		}
	}
	empty, rej := parseSpaceFolderLabels(json.RawMessage(`{}`))
	if rej != nil || len(empty) != 0 {
		t.Fatalf("expected empty map for {}, got %v / %v", empty, rej)
	}
	parsed, rej := parseSpaceFolderLabels(json.RawMessage(`{"en-us":"  Getting Started  ","ja":"スタート"}`))
	if rej != nil {
		t.Fatalf("unexpected error parsing labels: %+v", rej)
	}
	if parsed["en-US"] != "Getting Started" || parsed["ja"] != "スタート" {
		t.Fatalf("unexpected normalized labels: %+v", parsed)
	}

	str := func(s string) *string { return &s }
	nodes := []spaceNodeRow{
		{
			id: "f_1", space: "s1", project: "p1", kind: "folder", parent: nil, position: 1,
			name: str("快速上手"), labels: map[string]string{"en-US": "Quick Start"}, slug: str("quick-start"), version: "v1",
		},
		{
			id: "f_2", space: "s1", project: "p1", kind: "folder", parent: nil, position: 2,
			name: str("进阶指南"), slug: str("advanced"), version: "v2",
		},
	}

	reqEn := "en-US"
	projected, _ := projectVisibleSpaceTree(nodes, map[string]rawTreeDocumentMeta{}, "org1", "u1", "viewer", "zh-CN", &reqEn)
	if projected[0].DisplayTitle.MustGet() != "Quick Start" || projected[0].MissingRequestedLocale {
		t.Fatalf("expected f_1 en-US projection Quick Start without missing flag, got %+v", projected[0])
	}
	if projected[0].Labels == nil || (*projected[0].Labels)["en-US"] != "Quick Start" {
		t.Fatalf("expected f_1 labels preserved, got %+v", projected[0].Labels)
	}
	if projected[1].DisplayTitle.MustGet() != "进阶指南" || !projected[1].MissingRequestedLocale {
		t.Fatalf("expected f_2 en-US fallback 进阶指南 with missingRequestedLocale=true, got %+v", projected[1])
	}

	reqZh := "zh-CN"
	projectedZh, _ := projectVisibleSpaceTree(nodes, map[string]rawTreeDocumentMeta{}, "org1", "u1", "viewer", "zh-CN", &reqZh)
	if projectedZh[1].DisplayTitle.MustGet() != "进阶指南" || projectedZh[1].MissingRequestedLocale {
		t.Fatalf("expected f_2 default locale zh-CN not marked missing, got %+v", projectedZh[1])
	}
}
