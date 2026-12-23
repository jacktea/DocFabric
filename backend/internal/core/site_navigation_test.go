package core

import (
	"fmt"
	"slices"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func testStrPtr(s string) *string { return &s }

func testFolderNode(id, parent string, pos int, name string, slug *string) *subtreeSpaceNode {
	var p *string
	if parent != "" {
		p = testStrPtr(parent)
	}
	return &subtreeSpaceNode{
		ID:           id,
		Kind:         "folder",
		ParentNodeID: p,
		Position:     pos,
		Name:         testStrPtr(name),
		Slug:         slug,
	}
}

func testDocNode(id, parent string, pos int, slug *string) *subtreeSpaceNode {
	var p *string
	if parent != "" {
		p = testStrPtr(parent)
	}
	return &subtreeSpaceNode{
		ID:           id,
		Kind:         "document",
		ParentNodeID: p,
		Position:     pos,
		Slug:         slug,
		DocumentID:   testStrPtr(id),
	}
}

func collectManifestStats(items []map[string]any) (maxDepth int, count int, ids map[string]bool, emptyGroups []string) {
	ids = map[string]bool{}
	var walk func(list []map[string]any, depth int)
	walk = func(list []map[string]any, depth int) {
		for _, item := range list {
			if depth > maxDepth {
				maxDepth = depth
			}
			count++
			id := item["id"].(string)
			ids[id] = true
			children, _ := item["children"].([]map[string]any)
			if item["kind"] == "group" && len(children) == 0 {
				emptyGroups = append(emptyGroups, id)
			}
			walk(children, depth+1)
		}
	}
	walk(items, 1)
	return
}

func collectPreviewStats(items []coreapi.ResolvedNavigationNode) (maxDepth int, count int, ids map[string]bool, routes map[string]bool, emptyGroups []string) {
	ids = map[string]bool{}
	routes = map[string]bool{}
	var walk func(list []coreapi.ResolvedNavigationNode, depth int)
	walk = func(list []coreapi.ResolvedNavigationNode, depth int) {
		for _, item := range list {
			if depth > maxDepth {
				maxDepth = depth
			}
			count++
			ids[string(item.NodeId)] = true
			routes[string(item.Route)] = true
			var children []coreapi.ResolvedNavigationNode
			if !item.Children.IsNull() {
				children, _ = item.Children.Get()
			}
			if item.Kind == coreapi.ResolvedNavigationNodeKindGroup && len(children) == 0 {
				emptyGroups = append(emptyGroups, string(item.NodeId))
			}
			walk(children, depth+1)
		}
	}
	walk(items, 1)
	return
}

func TestBuildNavigationSubtreeOrderingAndRootKinds(t *testing.T) {
	nodes := []*subtreeSpaceNode{
		testFolderNode("f_root", "", 1, "Root", nil),
		testDocNode("d_b", "f_root", 2, testStrPtr("beta")),
		testDocNode("d_Z", "f_root", 1, testStrPtr("zeta")),
		testDocNode("d_a", "f_root", 1, testStrPtr("alpha")),
		testFolderNode("f_sub", "f_root", 3, "Subfolder", testStrPtr("sub")),
		testDocNode("d_child", "d_a", 1, testStrPtr("alpha-child")),
	}
	folderTree := buildNavigationSubtree("f_root", nodes)
	if folderTree == nil || len(folderTree.ExpandSeeds) != 4 {
		t.Fatalf("expected 4 direct seeds under folder, got %+v", folderTree)
	}
	// Ties in position break by C-collation ASCII id: "d_Z" < "d_a".
	gotSeedOrder := []string{folderTree.ExpandSeeds[0].ID, folderTree.ExpandSeeds[1].ID, folderTree.ExpandSeeds[2].ID, folderTree.ExpandSeeds[3].ID}
	wantSeedOrder := []string{"d_Z", "d_a", "d_b", "f_sub"}
	if !slices.Equal(gotSeedOrder, wantSeedOrder) {
		t.Fatalf("seed order = %v, want %v", gotSeedOrder, wantSeedOrder)
	}
	var docOrder []string
	for _, d := range folderTree.Documents {
		docOrder = append(docOrder, d.ID)
	}
	if !slices.Equal(docOrder, []string{"d_Z", "d_a", "d_child", "d_b"}) {
		t.Fatalf("document pre-order = %v", docOrder)
	}

	docNodes := []*subtreeSpaceNode{
		testDocNode("d_a", "f_root", 1, testStrPtr("alpha")),
		testDocNode("d_child", "d_a", 1, testStrPtr("alpha-child")),
	}
	docTree := buildNavigationSubtree("d_a", docNodes)
	if docTree == nil || len(docTree.ExpandSeeds) != 1 || docTree.ExpandSeeds[0].ID != "d_a" {
		t.Fatalf("document-rooted subtree must include root document itself: %+v", docTree)
	}
	if len(docTree.Documents) != 2 || docTree.Documents[0].ID != "d_a" || docTree.Documents[1].ID != "d_child" {
		t.Fatalf("unexpected document-rooted pre-order: %+v", docTree.Documents)
	}
}

func TestExpandSubtreeHierarchyPruningAndPromotion(t *testing.T) {
	nodes := []*subtreeSpaceNode{
		testFolderNode("f_root", "", 1, "Root", nil),
		testFolderNode("f_empty", "f_root", 1, "Empty", testStrPtr("empty")),
		testFolderNode("f_draft_only", "f_root", 2, "DraftOnly", testStrPtr("draft-only")),
		testDocNode("d_draft_inner", "f_draft_only", 1, testStrPtr("draft-inner")),
		testFolderNode("f_guides", "f_root", 3, "Guides", testStrPtr("guides")),
		testDocNode("d_parent_unapproved", "f_guides", 1, testStrPtr("unapproved-parent")),
		testDocNode("d_parent_unapproved_2", "d_parent_unapproved", 1, testStrPtr("unapproved-parent-2")),
		testDocNode("d_promoted", "d_parent_unapproved_2", 1, testStrPtr("promoted")),
		testDocNode("d_visible_parent", "f_guides", 2, testStrPtr("visible-parent")),
		testDocNode("d_visible_child", "d_visible_parent", 1, testStrPtr("visible-child")),
	}
	tree := buildNavigationSubtree("f_root", nodes)
	stored := []navEntry{{
		node: &coreapi.SiteNavigationNode{
			Kind:   "subtree",
			NodeId: "sub1",
			Label:  "Docs",
			Route:  "/docs",
		},
		depth: 1,
	}}
	routes, _, ok := assignSubtreeRoutes(stored, map[string]*navigationSubtree{"sub1": tree})
	if !ok {
		t.Fatal("assignSubtreeRoutes failed")
	}
	visible := map[string]*pinnedDocument{
		"d_promoted":       {document: "d_promoted", title: "Promoted"},
		"d_visible_parent": {document: "d_visible_parent", title: "Visible Parent"},
		"d_visible_child":  {document: "d_visible_child", title: "Visible Child"},
	}
	seen := map[string]bool{"sub1": true}
	reserved := map[string]bool{"sub1": true}
	budget := maxNavigationNodes
	claimedRoutes := map[string]bool{}
	claimRoute := func(_, _, route string) bool {
		if claimedRoutes[route] {
			return false
		}
		claimedRoutes[route] = true
		return true
	}

	items, ok := expandSubtreeForManifest("sub1", "Docs", 1, tree, visibleNavItems(visible, nil, nil), routes["sub1"], "/", "en", "", seen, reserved, &budget, claimRoute)
	if !ok || len(items) != 1 {
		t.Fatalf("expected 1 top-level subtree group, got ok=%v items=%v", ok, items)
	}
	maxD, total, _, empty := collectManifestStats(items)
	if maxD != 4 || total != 5 || len(empty) != 0 {
		t.Fatalf("unexpected manifest stats: depth=%d total=%d empty=%v items=%v", maxD, total, empty, items)
	}
	topChildren := items[0]["children"].([]map[string]any)
	// f_empty and f_draft_only must be pruned, leaving only f_guides.
	if len(topChildren) != 1 || topChildren[0]["label"] != "Guides" || topChildren[0]["kind"] != "group" {
		t.Fatalf("expected empty/draft-only folders pruned leaving Guides group, got %v", topChildren)
	}
	guideChildren := topChildren[0]["children"].([]map[string]any)
	if len(guideChildren) != 2 {
		t.Fatalf("expected promoted doc + visible parent under Guides, got %v", guideChildren)
	}
	if guideChildren[0]["target"].(map[string]any)["documentId"] != "d_promoted" {
		t.Fatalf("expected multi-hop promoted child first, got %v", guideChildren[0])
	}
	if guideChildren[1]["target"].(map[string]any)["documentId"] != "d_visible_parent" {
		t.Fatalf("expected visible parent second, got %v", guideChildren[1])
	}
	nested := guideChildren[1]["children"].([]map[string]any)
	if len(nested) != 1 || nested[0]["target"].(map[string]any)["documentId"] != "d_visible_child" {
		t.Fatalf("expected visible child nested under visible parent, got %v", nested)
	}
}

func TestExpandSubtreeDocumentRootVisibleAndPromoted(t *testing.T) {
	nodes := []*subtreeSpaceNode{
		testDocNode("d_root", "f_any", 1, testStrPtr("root-doc")),
		testDocNode("d_sub1", "d_root", 1, testStrPtr("sub-1")),
		testDocNode("d_sub2", "d_root", 2, testStrPtr("sub-2")),
	}
	tree := buildNavigationSubtree("d_root", nodes)
	stored := []navEntry{{
		node:  &coreapi.SiteNavigationNode{Kind: "subtree", NodeId: "subdoc", Label: "Guide", Route: "/guide"},
		depth: 1,
	}}
	routes, _, ok := assignSubtreeRoutes(stored, map[string]*navigationSubtree{"subdoc": tree})
	if !ok {
		t.Fatal("assignSubtreeRoutes failed")
	}

	// Case 1: root document is visible and hosts nested children[].
	visibleAll := map[string]*pinnedDocument{
		"d_root": {document: "d_root", title: "Root"},
		"d_sub1": {document: "d_sub1", title: "Sub 1"},
		"d_sub2": {document: "d_sub2", title: "Sub 2"},
	}
	budget := maxNavigationNodes
	items, ok := expandSubtreeForManifest("subdoc", "Guide", 1, tree, visibleNavItems(visibleAll, nil, nil), routes["subdoc"], "/", "en", "", map[string]bool{"subdoc": true}, map[string]bool{"subdoc": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok || len(items) != 1 {
		t.Fatalf("case 1 failed: ok=%v items=%v", ok, items)
	}
	topKids := items[0]["children"].([]map[string]any)
	if len(topKids) != 1 || topKids[0]["target"].(map[string]any)["documentId"] != "d_root" {
		t.Fatalf("expected d_root at depth 2, got %v", topKids)
	}
	if len(topKids[0]["children"].([]map[string]any)) != 2 {
		t.Fatalf("expected 2 nested children under d_root, got %v", topKids[0])
	}

	// Case 2: root document is unapproved -> promoted children directly under subtree group.
	visibleKidsOnly := map[string]*pinnedDocument{
		"d_sub1": {document: "d_sub1", title: "Sub 1"},
		"d_sub2": {document: "d_sub2", title: "Sub 2"},
	}
	budget = maxNavigationNodes
	items, ok = expandSubtreeForManifest("subdoc", "Guide", 1, tree, visibleNavItems(visibleKidsOnly, nil, nil), routes["subdoc"], "/", "zh-CN", "", map[string]bool{"subdoc": true}, map[string]bool{"subdoc": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok || len(items) != 1 {
		t.Fatalf("case 2 failed: ok=%v items=%v", ok, items)
	}
	promoted := items[0]["children"].([]map[string]any)
	if len(promoted) != 2 || promoted[0]["target"].(map[string]any)["documentId"] != "d_sub1" || promoted[1]["target"].(map[string]any)["documentId"] != "d_sub2" {
		t.Fatalf("expected promoted children under subtree group, got %v", promoted)
	}
}

func TestExpandSubtreeDeepFlatteningAtDepth4(t *testing.T) {
	// 6-level mixed hierarchy: f_root -> f_1 -> f_2 -> d_3 -> d_4 -> d_5 -> d_6
	nodes := []*subtreeSpaceNode{
		testFolderNode("f_root", "", 1, "Root", nil),
		testFolderNode("f_1", "f_root", 1, "Level1", nil),
		testFolderNode("f_2", "f_1", 1, "Level2", nil),
		testDocNode("d_3", "f_2", 1, testStrPtr("d3")),
		testDocNode("d_4", "d_3", 1, testStrPtr("d4")),
		testDocNode("d_5", "d_4", 1, testStrPtr("d5")),
		testDocNode("d_6", "d_5", 1, testStrPtr("d6")),
		testDocNode("d_7", "f_root", 2, testStrPtr("d7")),
	}
	tree := buildNavigationSubtree("f_root", nodes)
	stored := []navEntry{{
		node:  &coreapi.SiteNavigationNode{Kind: "subtree", NodeId: "deep", Label: "Deep", Route: "/deep"},
		depth: 1,
	}}
	routes, claimed, ok := assignSubtreeRoutes(stored, map[string]*navigationSubtree{"deep": tree})
	if !ok {
		t.Fatal("assignSubtreeRoutes failed")
	}
	visible := map[string]*pinnedDocument{
		"d_3": {document: "d_3", title: "D3"},
		"d_4": {document: "d_4", title: "D4"},
		"d_5": {document: "d_5", title: "D5"},
		"d_6": {document: "d_6", title: "D6"},
		"d_7": {document: "d_7", title: "D7"},
	}

	// Subtree at depth 1: f_2 (depth 3) must flatten d_3..d_6 at depth 4 in pre-order.
	budget := maxNavigationNodes
	items, ok := expandSubtreeForManifest("deep", "Deep", 1, tree, visibleNavItems(visible, nil, nil), routes["deep"], "/", "en", "", map[string]bool{"deep": true}, map[string]bool{"deep": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok {
		t.Fatal("manifest depth=1 expansion failed")
	}
	maxD, total, _, empty := collectManifestStats(items)
	if maxD > maxNavigationDepth || len(empty) != 0 || total != 8 {
		t.Fatalf("depth 1 stats: maxD=%d total=%d empty=%v items=%v", maxD, total, empty, items)
	}
	f1 := items[0]["children"].([]map[string]any)[0]
	f2 := f1["children"].([]map[string]any)[0]
	flatDocs := f2["children"].([]map[string]any)
	var gotOrder []string
	for _, item := range flatDocs {
		gotOrder = append(gotOrder, item["target"].(map[string]any)["documentId"].(string))
		if _, hasChildren := item["children"]; hasChildren {
			t.Fatalf("flattened depth-4 leaf must not nest children: %v", item)
		}
	}
	if !slices.Equal(gotOrder, []string{"d_3", "d_4", "d_5", "d_6"}) {
		t.Fatalf("pre-order flattened docs = %v", gotOrder)
	}

	// Subtree itself placed at depth 4 (inside 3 nested manual groups): flattens into leaves directly.
	budget = maxNavigationNodes
	at4, ok := expandSubtreeForManifest("deep", "Deep", 4, tree, visibleNavItems(visible, nil, nil), routes["deep"], "/", "en", "", map[string]bool{"deep": true}, map[string]bool{"deep": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok || len(at4) != 5 {
		t.Fatalf("expected 5 flat pages when subtree sits at depth 4, got ok=%v len=%d (%v)", ok, len(at4), at4)
	}
	for _, leaf := range at4 {
		if leaf["kind"] != "page" {
			t.Fatalf("subtree at depth 4 must emit only flat page leaves, got %v", leaf)
		}
	}

	// Preview expansion also caps depth at 4 while assigning conflict-free routes.
	previewClaimed := cloneRouteClaims(claimed)
	previewBudget := maxNavigationNodes - 1
	pSeen := map[string]bool{}
	pConflicts := map[string]bool{}
	pNodes, stats, ok := expandSubtreeForPreview(
		"deep", "/deep", 2, tree.ExpandSeeds, routes["deep"], previewClaimed,
		pSeen, map[string]bool{"deep": true}, &previewBudget,
		func(string) navContent { return usableNav(false) },
		func(doc string) string { return doc },
		nil,
		func(route, _ string) {
			if pConflicts[route] {
				t.Fatalf("duplicate preview route %s", route)
			}
			pConflicts[route] = true
		},
	)
	if !ok || stats.generatedCount != 5 || stats.publishableCount != 5 {
		t.Fatalf("preview stats mismatch: ok=%v stats=%+v", ok, stats)
	}
	pMaxD, _, _, _, pEmpty := collectPreviewStats(pNodes)
	// pNodes start at depth 2 under the stored subtree node, so relative depth <= 3 (total <= 4).
	if pMaxD > 3 || len(pEmpty) != 0 {
		t.Fatalf("preview exceeded depth or emitted empty group: relDepth=%d empty=%v", pMaxD, pEmpty)
	}
}

func TestExpandSubtreeNodeBudgetCapAndRoutePriority(t *testing.T) {
	// Root folder with nested folder whose slug collides with a document slug, plus documents exceeding maxNavigationNodes.
	nodes := []*subtreeSpaceNode{
		testFolderNode("f_root", "", 1, "Root", nil),
		testFolderNode("f_guide", "f_root", 1, "Guide Folder", testStrPtr("guide")),
	}
	visible := map[string]*pinnedDocument{}
	for i := 1; i <= maxNavigationNodes+30; i++ {
		id := fmt.Sprintf("d_%05d", i)
		parent := "f_root"
		pos := i + 1
		var slug *string
		if i == 1 {
			parent = "f_guide"
			pos = 1
			slug = testStrPtr("guide")
		}
		nodes = append(nodes, testDocNode(id, parent, pos, slug))
		visible[id] = &pinnedDocument{document: id, title: "Doc " + id}
	}
	tree := buildNavigationSubtree("f_root", nodes)
	stored := []navEntry{{
		node:  &coreapi.SiteNavigationNode{Kind: "subtree", NodeId: "big", Label: "Big", Route: "/big"},
		depth: 1,
	}}
	routes, claimed, ok := assignSubtreeRoutes(stored, map[string]*navigationSubtree{"big": tree})
	if !ok {
		t.Fatal("assignSubtreeRoutes failed")
	}
	// Document must claim "/big/guide" first; preview folder must disambiguate.
	if routes["big"]["d_00001"] != "/big/guide" {
		t.Fatalf("document lost clean slug priority: got %q", routes["big"]["d_00001"])
	}

	budget := maxNavigationNodes
	items, ok := expandSubtreeForManifest("big", "Big", 1, tree, visibleNavItems(visible, nil, nil), routes["big"], "/", "en", "", map[string]bool{"big": true}, map[string]bool{"big": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok {
		t.Fatal("manifest node-cap expansion failed")
	}
	maxD, total, ids, empty := collectManifestStats(items)
	if total != maxNavigationNodes || len(ids) != maxNavigationNodes || maxD > maxNavigationDepth || len(empty) != 0 {
		t.Fatalf("node-cap invariant broken: total=%d uniqueIDs=%d maxD=%d empty=%v", total, len(ids), maxD, empty)
	}

	// Verify preview also respects budget <= maxNavigationNodes and disambiguates folder route away from "/big/guide".
	previewClaimed := cloneRouteClaims(claimed)
	previewBudget := maxNavigationNodes - 1
	pSeen := map[string]bool{}
	var folderRoute string
	pNodes, _, ok := expandSubtreeForPreview(
		"big", "/big", 2, tree.ExpandSeeds, routes["big"], previewClaimed,
		pSeen, map[string]bool{"big": true}, &previewBudget,
		func(string) navContent { return usableNav(false) },
		func(doc string) string { return doc },
		nil,
		func(route, nodeID string) {
			if nodeID == generatedNavigationID("big", "f_guide") {
				folderRoute = route
			}
		},
	)
	if !ok {
		t.Fatal("preview node-cap failed")
	}
	if folderRoute == "" || folderRoute == "/big/guide" {
		t.Fatalf("preview folder stole or failed to disambiguate doc slug: %q", folderRoute)
	}
	wantPreviewTotal := maxNavigationNodes - 1
	_, pTotal, pIDs, pRoutes, pEmpty := collectPreviewStats(pNodes)
	if pTotal != wantPreviewTotal || len(pIDs) != wantPreviewTotal || len(pRoutes) != wantPreviewTotal || len(pEmpty) != 0 {
		t.Fatalf("preview node-cap invariant broken: total=%d ids=%d routes=%d empty=%v", pTotal, len(pIDs), len(pRoutes), pEmpty)
	}
}

func TestResolvedNavigationLabel(t *testing.T) {
	labels := map[string]string{"en-US": "Custom Part One", "ja": "パート1"}
	if got := resolvedNavigationLabel(&labels, "en-us", "zh-CN", "第一部分", "Part One", true); got != "Custom Part One" {
		t.Fatalf("explicit case-insensitive override failed: got %q", got)
	}
	if got := resolvedNavigationLabel(nil, "en-US", "zh-CN", "第一部分", "Part One", true); got != "Part One" {
		t.Fatalf("non-default page should fall back to docTitle: got %q", got)
	}
	if got := resolvedNavigationLabel(nil, "zh-CN", "zh-CN", "第一部分（导航定制）", "第一部分", true); got != "第一部分（导航定制）" {
		t.Fatalf("default locale page should preserve authored label: got %q", got)
	}
	if got := resolvedNavigationLabel(nil, "en-US", "zh-CN", "指南分组", "ignored", false); got != "指南分组" {
		t.Fatalf("group without override should keep baseLabel: got %q", got)
	}
}

func TestResolveSubtreeFolderLabelAndManifestLocalization(t *testing.T) {
	fGuides := testFolderNode("f_guides", "f_root", 1, "快速上手", testStrPtr("quick-start"))
	fGuides.Labels = map[string]string{"en-US": "Quick Start", "ja": "クイックスタート"}
	nodes := []*subtreeSpaceNode{
		testFolderNode("f_root", "", 1, "根目录", nil),
		fGuides,
		testDocNode("d_intro", "f_guides", 1, testStrPtr("intro")),
	}
	tree := buildNavigationSubtree("f_root", nodes)
	tree.SpaceDefaultLocale = "zh-CN"
	stored := []navEntry{{
		node: &coreapi.SiteNavigationNode{
			Kind:   "subtree",
			NodeId: "sub1",
			Label:  "Docs",
			Route:  "/docs",
		},
		depth: 1,
	}}
	routes, _, ok := assignSubtreeRoutes(stored, map[string]*navigationSubtree{"sub1": tree})
	if !ok {
		t.Fatal("assignSubtreeRoutes failed")
	}
	visible := map[string]*pinnedDocument{
		"d_intro": {document: "d_intro", title: "Introduction"},
	}

	budget := maxNavigationNodes
	enItems, ok := expandSubtreeForManifest("sub1", "Docs", 1, tree, visibleNavItems(visible, nil, nil), routes["sub1"], "/", "en-US", "zh-CN", map[string]bool{"sub1": true}, map[string]bool{"sub1": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok || len(enItems) != 1 {
		t.Fatalf("en-US manifest failed: ok=%v items=%v", ok, enItems)
	}
	enGroup := enItems[0]["children"].([]map[string]any)[0]
	if enGroup["label"] != "Quick Start" {
		t.Fatalf("expected en-US folder label Quick Start, got %v", enGroup["label"])
	}

	budget = maxNavigationNodes
	frItems, ok := expandSubtreeForManifest("sub1", "Docs", 1, tree, visibleNavItems(visible, nil, nil), routes["sub1"], "/", "fr-FR", "zh-CN", map[string]bool{"sub1": true}, map[string]bool{"sub1": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok || len(frItems) != 1 {
		t.Fatalf("fr-FR manifest failed: ok=%v items=%v", ok, frItems)
	}
	frGroup := frItems[0]["children"].([]map[string]any)[0]
	if frGroup["label"] != "快速上手" {
		t.Fatalf("expected fr-FR folder fallback label 快速上手, got %v", frGroup["label"])
	}
}
