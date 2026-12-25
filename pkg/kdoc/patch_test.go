package kdoc

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

func testPara(id, text string) Block {
	return Block{
		"type": "paragraph",
		"id":   id,
		"content": []any{
			map[string]any{"type": "text", "text": text},
		},
	}
}

func testDoc(blocks ...Block) Document {
	content := make([]any, len(blocks))
	for i, b := range blocks {
		content[i] = b
	}
	return Document{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": content,
	}
}

func TestApplyBlockOpsTopLevelAndAppend(t *testing.T) {
	orig := testDoc(testPara("p1", "First"), testPara("p2", "Second"))
	snapshot := cloneNormalized(orig).(Document)

	res, err := ApplyBlockOps(orig, []BlockPatchOp{
		{Op: "insert_after", TargetBlockID: "", Markdown: "Appended"},
		{Op: "insert_before", TargetBlockID: "p1", Blocks: []Block{testPara("p0", "Zero")}},
		{Op: "insert_after", TargetBlockID: "p1", Blocks: []Block{testPara("p1b", "After First")}},
		{Op: "replace", TargetBlockID: "p2", Blocks: []Block{testPara("p2", "Second Updated")}},
		{Op: "delete", TargetBlockID: "p1b"},
		{Op: "move", TargetBlockID: "p2", AfterBlockID: "p0"},
	}, func(md string) ([]Block, error) {
		return []Block{{"type": "paragraph", "content": []any{map[string]any{"type": "text", "text": md}}}}, nil
	})
	if err != nil {
		t.Fatalf("ApplyBlockOps failed: %v", err)
	}
	if !reflect.DeepEqual(orig, snapshot) {
		t.Fatal("input document was mutated")
	}

	content := res.Doc["content"].([]any)
	if len(content) != 4 {
		t.Fatalf("len(content) = %d, want 4", len(content))
	}
	gotIDs := []string{
		content[0].(map[string]any)["id"].(string),
		content[1].(map[string]any)["id"].(string),
		content[2].(map[string]any)["id"].(string),
		content[3].(map[string]any)["id"].(string),
	}
	if gotIDs[0] != "p0" || gotIDs[1] != "p2" || gotIDs[2] != "p1" || gotIDs[3] != "blk_1" {
		t.Fatalf("unexpected block order/ids: %v", gotIDs)
	}
	if len(res.AffectedBlockIDs) == 0 {
		t.Fatal("expected AffectedBlockIDs to be populated")
	}

	// Appending to an empty document works cleanly.
	empty := testDoc()
	emptyRes, err := ApplyBlockOps(empty, []BlockPatchOp{
		{Op: "insert_after", TargetBlockID: "", Blocks: []Block{testPara("", "Hello")}},
	}, nil)
	if err != nil {
		t.Fatalf("append to empty doc failed: %v", err)
	}
	if len(emptyRes.Doc["content"].([]any)) != 1 {
		t.Fatalf("expected 1 block after append to empty doc")
	}
}

func TestApplyBlockOpsFreeContainerRecursion(t *testing.T) {
	containers := []struct {
		name  string
		build func(p1, p2 Block) Block
	}{
		{"callout", func(p1, p2 Block) Block {
			return Block{"type": "callout", "id": "box1", "attrs": map[string]any{"kind": "info"}, "content": []any{p1, p2}}
		}},
		{"details", func(p1, p2 Block) Block {
			return Block{"type": "details", "id": "box1", "attrs": map[string]any{"summary": "S"}, "content": []any{p1, p2}}
		}},
		{"blockquote", func(p1, p2 Block) Block {
			return Block{"type": "blockquote", "id": "box1", "content": []any{p1, p2}}
		}},
		{"column", func(p1, p2 Block) Block {
			return Block{"type": "columns", "id": "outer1", "content": []any{
				Block{"type": "column", "id": "col1", "content": []any{p1, p2}},
				Block{"type": "column", "id": "col2", "content": []any{testPara("other", "Other")}},
			}}
		}},
		{"tab", func(p1, p2 Block) Block {
			return Block{"type": "tabs", "id": "outer1", "content": []any{
				Block{"type": "tab", "id": "tab1", "attrs": map[string]any{"label": "A"}, "content": []any{p1, p2}},
			}}
		}},
		{"step", func(p1, p2 Block) Block {
			return Block{"type": "steps", "id": "outer1", "content": []any{
				Block{"type": "step", "id": "step1", "content": []any{p1, p2}},
			}}
		}},
		{"listItem", func(p1, p2 Block) Block {
			return Block{"type": "bulletList", "id": "outer1", "content": []any{
				Block{"type": "listItem", "id": "li1", "content": []any{p1, p2}},
			}}
		}},
		{"taskItem", func(p1, p2 Block) Block {
			return Block{"type": "taskList", "id": "outer1", "content": []any{
				Block{"type": "taskItem", "id": "ti1", "attrs": map[string]any{"checked": false}, "content": []any{p1, p2}},
			}}
		}},
		{"tableCell", func(p1, p2 Block) Block {
			return Block{"type": "table", "id": "outer1", "content": []any{
				Block{"type": "tableRow", "id": "tr1", "content": []any{
					Block{"type": "tableCell", "id": "tc1", "content": []any{p1, p2}},
				}},
			}}
		}},
		{"tableHeader", func(p1, p2 Block) Block {
			return Block{"type": "table", "id": "outer1", "content": []any{
				Block{"type": "tableRow", "id": "tr1", "content": []any{
					Block{"type": "tableHeader", "id": "th1", "content": []any{p1, p2}},
				}},
			}}
		}},
	}

	for _, tc := range containers {
		t.Run(tc.name, func(t *testing.T) {
			doc := testDoc(tc.build(testPara("p1", "One"), testPara("p2", "Two")))
			res, err := ApplyBlockOps(doc, []BlockPatchOp{
				{Op: "insert_after", TargetBlockID: "p1", Blocks: []Block{testPara("p_mid", "Mid")}},
				{Op: "replace", TargetBlockID: "p2", Blocks: []Block{testPara("p2_new", "Two New")}},
				{Op: "move", TargetBlockID: "p2_new", AfterBlockID: "p1"},
				{Op: "delete", TargetBlockID: "p_mid"},
			}, nil)
			if err != nil {
				t.Fatalf("%s ops failed: %v", tc.name, err)
			}
			idx := ExtractIndex(res.Doc)
			if !strings.Contains(idx.PlainText, "One\nTwo New") {
				t.Fatalf("%s unexpected plain text: %q", tc.name, idx.PlainText)
			}
		})
	}
}

func TestApplyBlockOpsProtectedStructuralShells(t *testing.T) {
	doc := testDoc(
		Block{"type": "table", "id": "tbl_1", "content": []any{
			Block{"type": "tableRow", "id": "row_1", "content": []any{
				Block{"type": "tableHeader", "id": "th_1", "content": []any{testPara("th_p", "H")}},
				Block{"type": "tableCell", "id": "tc_1", "content": []any{testPara("tc_p", "C")}},
			}},
		}},
		Block{"type": "tabs", "id": "tabs_1", "content": []any{
			Block{"type": "tab", "id": "tab_1", "attrs": map[string]any{"label": "L"}, "content": []any{testPara("tab_p", "T")}},
		}},
		Block{"type": "steps", "id": "steps_1", "content": []any{
			Block{"type": "step", "id": "step_1", "content": []any{testPara("step_p", "S")}},
		}},
		Block{"type": "columns", "id": "cols_1", "content": []any{
			Block{"type": "column", "id": "col_1", "content": []any{testPara("col_p1", "1")}},
			Block{"type": "column", "id": "col_2", "content": []any{testPara("col_p2", "2")}},
		}},
		Block{"type": "bulletList", "id": "bl_1", "content": []any{
			Block{"type": "listItem", "id": "li_1", "content": []any{testPara("li_p", "B")}},
		}},
		Block{"type": "taskList", "id": "tl_1", "content": []any{
			Block{"type": "taskItem", "id": "ti_1", "attrs": map[string]any{"checked": true}, "content": []any{testPara("ti_p", "K")}},
		}},
	)
	snapshot := cloneNormalized(doc).(Document)

	cases := []struct {
		targetID    string
		wantEncID   string
		wantEncType string
	}{
		{"row_1", "tbl_1", "table"},
		{"th_1", "tbl_1", "table"},
		{"tc_1", "tbl_1", "table"},
		{"tab_1", "tabs_1", "tabs"},
		{"step_1", "steps_1", "steps"},
		{"col_1", "cols_1", "columns"},
		{"li_1", "bl_1", "bulletList"},
		{"ti_1", "tl_1", "taskList"},
	}

	for _, tc := range cases {
		for _, op := range []BlockPatchOp{
			{Op: "replace", TargetBlockID: tc.targetID, Blocks: []Block{testPara("x", "X")}},
			{Op: "delete", TargetBlockID: tc.targetID},
			{Op: "insert_after", TargetBlockID: tc.targetID, Blocks: []Block{testPara("x", "X")}},
			{Op: "move", TargetBlockID: tc.targetID, AfterBlockID: ""},
		} {
			_, err := ApplyBlockOps(doc, []BlockPatchOp{op}, nil)
			var pe *PatchError
			if !errors.As(err, &pe) {
				t.Fatalf("target %s op %s: expected PatchError, got %v", tc.targetID, op.Op, err)
			}
			if pe.Code != PatchErrProtectedNode {
				t.Fatalf("target %s op %s: code = %s, want %s", tc.targetID, op.Op, pe.Code, PatchErrProtectedNode)
			}
			if pe.EnclosingBlockID != tc.wantEncID || pe.EnclosingBlockType != tc.wantEncType {
				t.Fatalf("target %s op %s: enclosing = (%s, %s), want (%s, %s)", tc.targetID, op.Op, pe.EnclosingBlockID, pe.EnclosingBlockType, tc.wantEncID, tc.wantEncType)
			}
			if !strings.Contains(pe.Error(), tc.wantEncID) {
				t.Fatalf("error message missing enclosing ID %q: %s", tc.wantEncID, pe.Error())
			}
		}
	}
	if !reflect.DeepEqual(doc, snapshot) {
		t.Fatal("input document mutated on protected node errors")
	}
}

func TestApplyBlockOpsEmptyContainerInterception(t *testing.T) {
	doc := testDoc(
		testPara("top_p", "Top"),
		Block{"type": "callout", "id": "call_1", "attrs": map[string]any{"kind": "warning"}, "content": []any{testPara("call_p", "Only")}},
		Block{"type": "details", "id": "det_1", "attrs": map[string]any{"summary": "S"}, "content": []any{testPara("det_p", "Only")}},
		Block{"type": "blockquote", "id": "bq_1", "content": []any{testPara("bq_p", "Only")}},
		Block{"type": "table", "id": "tbl_1", "content": []any{
			Block{"type": "tableRow", "id": "row_1", "content": []any{
				Block{"type": "tableCell", "id": "tc_1", "content": []any{testPara("tc_p", "Only")}},
			}},
		}},
		Block{"type": "tabs", "id": "tabs_1", "content": []any{
			Block{"type": "tab", "id": "tab_1", "attrs": map[string]any{"label": "L"}, "content": []any{testPara("tab_p", "Only")}},
		}},
		Block{"type": "columns", "id": "cols_1", "content": []any{
			Block{"type": "column", "id": "col_1", "content": []any{testPara("col_p1", "Only")}},
			Block{"type": "column", "id": "col_2", "content": []any{testPara("col_p2", "Other")}},
		}},
		Block{"type": "steps", "id": "steps_1", "content": []any{
			Block{"type": "step", "id": "step_1", "content": []any{testPara("step_p", "Only")}},
		}},
		Block{"type": "bulletList", "id": "bl_1", "content": []any{
			Block{"type": "listItem", "id": "li_1", "content": []any{testPara("li_p", "Only")}},
		}},
		Block{"type": "taskList", "id": "tl_1", "content": []any{
			Block{"type": "taskItem", "id": "ti_1", "attrs": map[string]any{"checked": false}, "content": []any{testPara("ti_p", "Only")}},
		}},
	)
	cases := []struct {
		targetID  string
		wantEncID string
	}{
		{"call_p", "call_1"},
		{"det_p", "det_1"},
		{"bq_p", "bq_1"},
		{"tc_p", "tbl_1"},
		{"tab_p", "tabs_1"},
		{"col_p1", "cols_1"},
		{"step_p", "steps_1"},
		{"li_p", "bl_1"},
		{"ti_p", "tl_1"},
	}
	for _, tc := range cases {
		for _, op := range []BlockPatchOp{
			{Op: "delete", TargetBlockID: tc.targetID},
			{Op: "move", TargetBlockID: tc.targetID, AfterBlockID: "top_p"},
		} {
			_, err := ApplyBlockOps(doc, []BlockPatchOp{op}, nil)
			var pe *PatchError
			if !errors.As(err, &pe) || pe.Code != PatchErrEmptyContainer {
				t.Fatalf("target %s op %s: expected PatchErrEmptyContainer, got %v", tc.targetID, op.Op, err)
			}
			if pe.EnclosingBlockID != tc.wantEncID {
				t.Fatalf("target %s op %s: enclosing = %q, want %q", tc.targetID, op.Op, pe.EnclosingBlockID, tc.wantEncID)
			}
		}
	}
}

func TestApplyBlockOpsNestingViolationsMoveCycleAndPayloads(t *testing.T) {
	// Nested table inside table
	tblDoc := testDoc(Block{"type": "table", "id": "t1", "content": []any{
		Block{"type": "tableRow", "id": "r1", "content": []any{
			Block{"type": "tableCell", "id": "c1", "content": []any{testPara("cp1", "Cell")}},
		}},
	}})
	innerTbl := Block{"type": "table", "id": "t2", "content": []any{
		Block{"type": "tableRow", "id": "r2", "content": []any{
			Block{"type": "tableCell", "id": "c2", "content": []any{testPara("cp2", "Nested")}},
		}},
	}}
	if _, err := ApplyBlockOps(tblDoc, []BlockPatchOp{{Op: "insert_after", TargetBlockID: "cp1", Blocks: []Block{innerTbl}}}, nil); err == nil {
		t.Fatal("expected nested_table rejection")
	} else {
		var pe *PatchError
		if !errors.As(err, &pe) || pe.Code != PatchErrNestingViolation {
			t.Fatalf("expected PatchErrNestingViolation, got %v", err)
		}
	}

	// Columns in table
	cols := Block{"type": "columns", "id": "cols_bad", "content": []any{
		Block{"type": "column", "id": "c_a", "content": []any{testPara("ca_p", "A")}},
		Block{"type": "column", "id": "c_b", "content": []any{testPara("cb_p", "B")}},
	}}
	if _, err := ApplyBlockOps(tblDoc, []BlockPatchOp{{Op: "insert_after", TargetBlockID: "cp1", Blocks: []Block{cols}}}, nil); err == nil {
		t.Fatal("expected columns_in_table rejection")
	}

	// Depth > 3
	depthDoc := testDoc(
		Block{"type": "details", "id": "d1", "attrs": map[string]any{"summary": "1"}, "content": []any{
			Block{"type": "callout", "id": "c2", "attrs": map[string]any{"kind": "info"}, "content": []any{
				Block{"type": "blockquote", "id": "b3", "content": []any{testPara("leaf", "Leaf")}},
			}},
		}},
	)
	extraContainer := Block{"type": "callout", "id": "c4", "attrs": map[string]any{"kind": "tip"}, "content": []any{testPara("leaf2", "Too deep")}}
	if _, err := ApplyBlockOps(depthDoc, []BlockPatchOp{{Op: "insert_after", TargetBlockID: "leaf", Blocks: []Block{extraContainer}}}, nil); err == nil {
		t.Fatal("expected max_nesting_depth rejection")
	}

	// Move cycle
	if _, err := ApplyBlockOps(depthDoc, []BlockPatchOp{{Op: "move", TargetBlockID: "d1", AfterBlockID: "leaf"}}, nil); err == nil {
		t.Fatal("expected move cycle error")
	} else {
		var pe *PatchError
		if !errors.As(err, &pe) || pe.Code != PatchErrMoveCycle {
			t.Fatalf("expected PatchErrMoveCycle, got %v", err)
		}
	}

	// Move to start and same-container reorder forward/backward
	listDoc := testDoc(testPara("a", "A"), testPara("b", "B"), testPara("c", "C"))
	moved, err := ApplyBlockOps(listDoc, []BlockPatchOp{
		{Op: "move", TargetBlockID: "c", AfterBlockID: ""},
		{Op: "move", TargetBlockID: "c", AfterBlockID: "b"},
		{Op: "move", TargetBlockID: "b", AfterBlockID: "b"},
	}, nil)
	if err != nil {
		t.Fatalf("move sequence failed: %v", err)
	}
	mc := moved.Doc["content"].([]any)
	if mc[0].(map[string]any)["id"] != "a" || mc[1].(map[string]any)["id"] != "b" || mc[2].(map[string]any)["id"] != "c" {
		t.Fatalf("unexpected moved order: %+v", mc)
	}

	// Payload validation errors
	if _, err := ApplyBlockOps(listDoc, []BlockPatchOp{{Op: "insert_after", TargetBlockID: "a", Markdown: "x", Blocks: []Block{testPara("y", "Y")}}}, nil); err == nil {
		t.Fatal("expected error when both markdown and blocks are provided")
	}
	if _, err := ApplyBlockOps(listDoc, []BlockPatchOp{{Op: "insert_after", TargetBlockID: "a", Markdown: "x"}}, nil); err == nil {
		t.Fatal("expected error when mdParser is nil")
	}
	if _, err := ApplyBlockOps(listDoc, []BlockPatchOp{{Op: "insert_after", TargetBlockID: "a", Markdown: "x"}}, func(string) ([]Block, error) {
		return nil, errors.New("boom")
	}); err == nil {
		t.Fatal("expected markdown parse error")
	}
	if _, err := ApplyBlockOps(listDoc, []BlockPatchOp{{Op: "insert_after", TargetBlockID: "a", Markdown: "x"}}, func(string) ([]Block, error) {
		return []Block{}, nil
	}); err == nil {
		t.Fatal("expected empty markdown blocks error")
	}
	if _, err := ApplyBlockOps(listDoc, []BlockPatchOp{{Op: "bogus", TargetBlockID: "a"}}, nil); err == nil {
		t.Fatal("expected invalid op error")
	}
}

func TestApplyBlockOpsIDAllocationNilSlicesAndInlinePurity(t *testing.T) {
	orig := testDoc(testPara("p1", "Keep"))
	var nilContent []any
	res, err := ApplyBlockOps(orig, []BlockPatchOp{
		{Op: "insert_after", TargetBlockID: "p1", Blocks: []Block{
			// Colliding ID "p1" must be reassigned; inline nodes must never get IDs; nil slice becomes [].
			{
				"type": "paragraph",
				"id":   "p1",
				"content": []any{
					map[string]any{"type": "text", "id": "bad_inline_id", "text": "New"},
					map[string]any{"type": "hardBreak", "id": "bad_hb_id"},
					map[string]any{"type": "mention", "id": "bad_m_id", "attrs": map[string]any{"userId": "u1"}},
					map[string]any{"type": "inlineMath", "id": "bad_im_id", "attrs": map[string]any{"latex": "x"}},
				},
			},
			// Empty paragraph with nil content slice.
			{"type": "paragraph", "id": "", "content": nilContent},
		}},
		// Replacing p1 while reusing its own ID is allowed.
		{Op: "replace", TargetBlockID: "p1", Blocks: []Block{testPara("p1", "Replaced Self")}},
	}, nil)
	if err != nil {
		t.Fatalf("ApplyBlockOps failed: %v", err)
	}
	content := res.Doc["content"].([]any)
	if len(content) != 3 {
		t.Fatalf("len(content) = %d, want 3", len(content))
	}
	p0 := content[0].(map[string]any)
	p1 := content[1].(map[string]any)
	p2 := content[2].(map[string]any)
	if p0["id"] != "p1" {
		t.Fatalf("expected replaced block to keep p1, got %v", p0["id"])
	}
	if p1["id"] == "p1" || p1["id"] == "" {
		t.Fatalf("expected colliding block to get unique id, got %v", p1["id"])
	}
	if p2["content"] == nil || len(p2["content"].([]any)) != 0 {
		t.Fatalf("expected nil content slice normalized to empty slice, got %#v", p2["content"])
	}
	for _, rawInline := range p1["content"].([]any) {
		inline := rawInline.(map[string]any)
		if _, hasID := inline["id"]; hasID {
			t.Fatalf("inline node %q must not carry an id: %+v", inline["type"], inline)
		}
	}
}

func TestApplyBlockOpsSectionAndDocumentInclude(t *testing.T) {
	sec := func(id string, children ...Block) Block {
		content := make([]any, len(children))
		for i, c := range children {
			content[i] = c
		}
		return Block{"type": "section", "id": id, "content": content}
	}
	inc := func(id, docID string) Block {
		return Block{"type": "documentInclude", "id": id, "attrs": map[string]any{"documentId": docID}}
	}

	orig := testDoc(
		testPara("top_p", "Top"),
		sec("sec_1", testPara("s1_p1", "Only")),
		inc("inc_1", "doc_mod_1"),
	)

	// Deleting or moving out the last child inside a section fails with PatchErrEmptyContainer.
	for _, op := range []BlockPatchOp{
		{Op: PatchOpDelete, TargetBlockID: "s1_p1"},
		{Op: PatchOpMove, TargetBlockID: "s1_p1", AfterBlockID: "top_p"},
	} {
		_, err := ApplyBlockOps(orig, []BlockPatchOp{op}, nil)
		var pe *PatchError
		if !errors.As(err, &pe) || pe.Code != PatchErrEmptyContainer {
			t.Fatalf("op %s: expected PatchErrEmptyContainer, got %v", op.Op, err)
		}
		if pe.EnclosingBlockID != "sec_1" || pe.EnclosingBlockType != "section" {
			t.Fatalf("op %s: enclosing = (%q, %q), want (sec_1, section)", op.Op, pe.EnclosingBlockID, pe.EnclosingBlockType)
		}
	}

	// Inserting a section inside a non-top-level container (section or callout) fails schema validation.
	for _, tc := range []struct {
		name   string
		doc    Document
		target string
	}{
		{"inside section", orig, "s1_p1"},
		{"inside callout", testDoc(Block{"type": "callout", "id": "call_1", "attrs": map[string]any{"kind": "info"}, "content": []any{testPara("cp1", "C")}}), "cp1"},
		{"inside blockquote", testDoc(Block{"type": "blockquote", "id": "bq_1", "content": []any{testPara("bp1", "B")}}), "bp1"},
	} {
		_, err := ApplyBlockOps(tc.doc, []BlockPatchOp{
			{Op: PatchOpInsertAfter, TargetBlockID: tc.target, Blocks: []Block{sec("nested_sec", testPara("np", "Bad"))}},
		}, nil)
		var pe *PatchError
		if !errors.As(err, &pe) || pe.Code != PatchErrValidationFailed {
			t.Fatalf("%s: expected PatchErrValidationFailed, got %v", tc.name, err)
		}
		if !strings.Contains(pe.Message, "no allowed node schema matches type 'section'") {
			t.Fatalf("%s: unexpected error message: %s", tc.name, pe.Message)
		}
	}

	// Top-level section is editable (not protectedShellTypes): insert, replace, move, delete, plus documentInclude leaf ops.
	res, err := ApplyBlockOps(orig, []BlockPatchOp{
		{Op: PatchOpInsertAfter, TargetBlockID: "s1_p1", Blocks: []Block{inc("inc_in_sec", "doc_mod_2")}},
		{Op: PatchOpInsertBefore, TargetBlockID: "sec_1", Blocks: []Block{sec("sec_0", testPara("s0_p1", "Zero"))}},
		{Op: PatchOpMove, TargetBlockID: "sec_1", AfterBlockID: "inc_1"},
		{Op: PatchOpReplace, TargetBlockID: "inc_1", Blocks: []Block{inc("inc_1", "doc_mod_updated")}},
		{Op: PatchOpDelete, TargetBlockID: "sec_0"},
	}, nil)
	if err != nil {
		t.Fatalf("section + documentInclude ops failed: %v", err)
	}
	content := res.Doc["content"].([]any)
	if len(content) != 3 {
		t.Fatalf("len(content) = %d, want 3", len(content))
	}
	if content[0].(map[string]any)["id"] != "top_p" ||
		content[1].(map[string]any)["id"] != "inc_1" ||
		content[2].(map[string]any)["id"] != "sec_1" {
		t.Fatalf("unexpected top-level order: %+v", content)
	}
}
