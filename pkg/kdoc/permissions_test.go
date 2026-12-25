package kdoc

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

type expectedPermissionViolation struct {
	BlockID *string `json:"blockId"`
	Code    string  `json:"code"`
	Path    string  `json:"path"`
}

type permissionFixtureEntry struct {
	Name             string                         `json:"name"`
	Policy           BlockPermissionConfig          `json:"policy"`
	BaseDoc          any                            `json:"baseDoc"`
	NextDoc          any                            `json:"nextDoc"`
	ExpectResolved   map[string]BlockPermissionBits `json:"expectResolved"`
	ExpectViolations []expectedPermissionViolation  `json:"expectViolations"`
}

type permissionFixtureMatrix struct {
	Entries []permissionFixtureEntry `json:"entries"`
}

func TestSharedPermissionsFixtureMatrix(t *testing.T) {
	path := filepath.Join(repoRoot(t), "packages", "kdoc-tiptap", "fixtures", "permissions-cases.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read permissions-cases.json: %v", err)
	}
	var matrix permissionFixtureMatrix
	if err := json.Unmarshal(raw, &matrix); err != nil {
		t.Fatalf("parse permissions-cases.json: %v", err)
	}
	if len(matrix.Entries) == 0 {
		t.Fatal("permissions matrix is empty")
	}

	for _, entry := range matrix.Entries {
		t.Run(entry.Name, func(t *testing.T) {
			if entry.ExpectResolved != nil {
				gotResolved := ResolveBlockPermissions(entry.BaseDoc, entry.Policy)
				if !reflect.DeepEqual(gotResolved, entry.ExpectResolved) {
					t.Errorf("resolved mismatch:\ngot:  %+v\nwant: %+v", gotResolved, entry.ExpectResolved)
				}
			}
			result := ValidateBlockPermissionChanges(entry.BaseDoc, entry.NextDoc, entry.Policy)
			if result.OK != (len(entry.ExpectViolations) == 0) {
				t.Errorf("ok mismatch: got %v, want %v (violations: %+v)", result.OK, len(entry.ExpectViolations) == 0, result.Violations)
			}
			got := make([]expectedPermissionViolation, 0, len(result.Violations))
			for _, v := range result.Violations {
				got = append(got, expectedPermissionViolation{
					BlockID: v.BlockID,
					Code:    v.Code,
					Path:    v.Path,
				})
			}
			want := entry.ExpectViolations
			if want == nil {
				want = []expectedPermissionViolation{}
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("violations mismatch:\ngot:  %+v\nwant: %+v", got, want)
			}
		})
	}
}

func TestPermissionsResolverSessionPolicyAndStructureValidator(t *testing.T) {
	rawDoc := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"paragraph","id":"p_static_then_dyn","content":[{"type":"text","text":"a"}]},
		{"type":"paragraph","id":"p_session_new","content":[{"type":"text","text":"b"}]}
	]}`
	var doc any
	if err := json.Unmarshal([]byte(rawDoc), &doc); err != nil {
		t.Fatalf("parse doc: %v", err)
	}

	editTrue := true
	resolvedInherit := ResolveBlockPermissions(doc, BlockPermissionConfig{
		DefaultPermission: ReadonlyOverride(),
		Blocks: map[string]BlockPermissionOverride{
			"p_static_then_dyn": ReadonlyOverride(),
		},
		Resolve: func(ctx BlockPermissionContext) *BlockPermissionOverride {
			if ctx.BlockID == "p_static_then_dyn" {
				ov := PartialOverride(BlockPermissionPatch{Edit: &editTrue})
				return &ov
			}
			return nil
		},
	}, WithSessionCreatedRootIDs([]string{"p_session_new"}))

	if !resolvedInherit["p_static_then_dyn"].Edit || resolvedInherit["p_static_then_dyn"].Delete {
		t.Fatalf("unexpected dynamic override result: %+v", resolvedInherit["p_static_then_dyn"])
	}
	wantInherit := BlockPermissionBits{
		Edit: false, Delete: true, Move: true, InsertBefore: true, InsertAfter: true, InsertChild: false,
	}
	if resolvedInherit["p_session_new"] != wantInherit {
		t.Fatalf("session inherit mismatch: got %+v want %+v", resolvedInherit["p_session_new"], wantInherit)
	}

	resolvedEditable := ResolveBlockPermissions(doc, BlockPermissionConfig{
		DefaultPermission: ReadonlyOverride(),
		NewBlockPolicy:    NewBlockPolicyEditable,
	}, WithSessionCreatedRootIDs([]string{"p_session_new"}))
	if resolvedEditable["p_session_new"] != EditablePermission {
		t.Fatalf("session editable mismatch: got %+v", resolvedEditable["p_session_new"])
	}

	resolvedDefault := ResolveBlockPermissions(doc, BlockPermissionConfig{
		DefaultPermission: ReadonlyOverride(),
		NewBlockPolicy:    NewBlockPolicyDefault,
	}, WithSessionCreatedRootIDs([]string{"p_session_new"}))
	if resolvedDefault["p_session_new"] != ReadonlyPermission {
		t.Fatalf("session default mismatch: got %+v", resolvedDefault["p_session_new"])
	}

	// Explicit override immediately revokes session exemption.
	resolvedCancelled := ResolveBlockPermissions(doc, BlockPermissionConfig{
		DefaultPermission: ReadonlyOverride(),
		NewBlockPolicy:    NewBlockPolicyEditable,
		Blocks:            map[string]BlockPermissionOverride{"p_session_new": ReadonlyOverride()},
	}, WithSessionCreatedRootIDs([]string{"p_session_new"}))
	if resolvedCancelled["p_session_new"] != ReadonlyPermission {
		t.Fatalf("explicit override should revoke session exemption: got %+v", resolvedCancelled["p_session_new"])
	}

	// Invalid KDoc and duplicate IDs rejected before permission diff.
	dupRaw := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"paragraph","id":"dup","content":[]},
		{"type":"paragraph","id":"dup","content":[]}
	]}`
	var dupDoc any
	_ = json.Unmarshal([]byte(dupRaw), &dupDoc)
	dupRes := ValidateBlockPermissionChanges(dupDoc, doc, BlockPermissionConfig{})
	if dupRes.OK || len(dupRes.Violations) == 0 || dupRes.Violations[0].Code != "duplicate_block_id" {
		t.Fatalf("expected duplicate_block_id rejection, got %+v", dupRes)
	}

	invalidRes := ValidateBlockPermissionChanges(map[string]any{"bad": true}, doc, BlockPermissionConfig{})
	if invalidRes.OK || len(invalidRes.Violations) == 0 {
		t.Fatalf("expected schema rejection, got %+v", invalidRes)
	}

	// Structure validator callback merges deterministically.
	secRaw := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"section","id":"s1","content":[
			{"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"One"}]},
			{"type":"heading","id":"h2","attrs":{"level":2},"content":[{"type":"text","text":"Two"}]}
		]}
	]}`
	var secDoc any
	_ = json.Unmarshal([]byte(secRaw), &secDoc)
	checked := ValidateBlockPermissionChanges(secDoc, secDoc, BlockPermissionConfig{}, WithStructureValidator(func(next Document) []StructureViolation {
		h2 := "h2"
		return []StructureViolation{{
			Code:    "custom_heading_limit",
			Message: "too many headings in section",
			Path:    "/content/0/content/1",
			BlockID: &h2,
		}}
	}))
	if checked.OK || len(checked.Violations) != 1 || checked.Violations[0].Code != "custom_heading_limit" || checked.Violations[0].Path != "/content/0/content/1" {
		t.Fatalf("unexpected structure validation result: %+v", checked)
	}
}
