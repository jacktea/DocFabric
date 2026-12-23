// Package pkgschema validates @docfabric/package-schema (.dfpkg V1) payloads
// using the embedded Draft 2020-12 JSON Schemas plus the exact domain semantic
// rules shared with scripts/package-contract.mjs.
package pkgschema

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/jacktea/DocFabric/pkg/kdoc"
)

// Formal JSON Schema resource IDs for .dfpkg V1.
const (
	ManifestSchemaID  = "https://docfabric.dev/schemas/package/v1/manifest.schema.json"
	SpaceSchemaID     = "https://docfabric.dev/schemas/package/v1/space.schema.json"
	DocumentSchemaID  = "https://docfabric.dev/schemas/package/v1/document.schema.json"
	VariantSchemaID   = "https://docfabric.dev/schemas/package/v1/variant.schema.json"
	ResourcesSchemaID = "https://docfabric.dev/schemas/package/v1/resources.schema.json"
)

var (
	safePathSegment = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
	localePattern   = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
)

// MatrixEntry matches one entry in packages/package-schema/fixtures/cases.json.
type MatrixEntry struct {
	ID                 string   `json:"id"`
	Target             string   `json:"target"`
	Expect             string   `json:"expect"`
	ExpectedIssueCodes []string `json:"expectedIssueCodes,omitempty"`
	Input              any      `json:"input"`
}

// MatrixManifest is packages/package-schema/fixtures/cases.json.
type MatrixManifest struct {
	Description string        `json:"description"`
	Entries     []MatrixEntry `json:"entries"`
}

// EntryResult records one Go validation outcome for a matrix entry.
type EntryResult struct {
	ID      string       `json:"id"`
	Target  string       `json:"target"`
	Verdict string       `json:"verdict"`
	Issues  []kdoc.Issue `json:"issues"`
	Matches bool         `json:"matches"`
}

// MatrixReport aggregates the shared fixture matrix run.
type MatrixReport struct {
	OK      bool          `json:"ok"`
	Results []EntryResult `json:"results"`
}

// Validate validates an unmarshaled JSON value against one target contract
// ("manifest", "space", "document", "variant", "assets", "drawings", "snippets").
func Validate(target string, input any) (string, []kdoc.Issue, error) {
	structural := structuralValidator(target)
	if structural == nil {
		return "", nil, fmt.Errorf("pkgschema: unknown target %q", target)
	}
	issues := structural.ValidateStructure(input)
	if len(issues) > 0 {
		return kdoc.VerdictInvalid, sortIssues(issues), nil
	}

	var semantic []kdoc.Issue
	addSemantic := func(path, code, message string) {
		semantic = append(semantic, kdoc.Issue{Path: path, Code: code, Message: message})
	}

	switch target {
	case "manifest":
		m := input.(map[string]any)
		kind, _ := m["kind"].(string)
		scope, _ := m["scope"].(string)
		if kind == "document" && scope != "document" {
			addSemantic("/scope", "invalid_scope", "document package must declare scope 'document'")
		}
		if kind == "space" && scope == "document" {
			addSemantic("/scope", "invalid_scope", "space package cannot declare scope 'document'")
		}
		if fv, _ := m["formatVersion"].(float64); fv == 1 {
			locales, _ := m["locales"].([]any)
			if len(locales) == 0 {
				addSemantic("/locales", "v1_requires_locale", "formatVersion 1 packages must declare at least one locale")
			}
			stats, _ := m["stats"].(map[string]any)
			if fc, _ := stats["fileCount"].(float64); fc > 0 {
				addSemantic("/stats/fileCount", "invalid_format_version", "fileCount requires formatVersion 2")
			}
			if bc, _ := stats["boardCount"].(float64); bc > 0 {
				addSemantic("/stats/boardCount", "invalid_format_version", "boardCount requires formatVersion 2")
			}
		}
		files, _ := m["files"].([]any)
		seenPaths := make(map[string]bool, len(files))
		for idx, raw := range files {
			entry, _ := raw.(map[string]any)
			p, _ := entry["path"].(string)
			switch validatePackageRelPath(p) {
			case "unsafe_path":
				addSemantic("/files/"+strconv.Itoa(idx)+"/path", "unsafe_path", fmt.Sprintf("unsafe package file path '%s'", p))
			case "reserved_path":
				addSemantic("/files/"+strconv.Itoa(idx)+"/path", "reserved_path", "manifest.json cannot list itself in files[]")
			default:
				if seenPaths[p] {
					addSemantic("/files/"+strconv.Itoa(idx)+"/path", "duplicate_path", fmt.Sprintf("duplicate package file path '%s'", p))
				}
			}
			seenPaths[p] = true
		}

	case "space":
		sp := input.(map[string]any)
		nodes, _ := sp["nodes"].([]any)
		seenNodes := make(map[string]bool, len(nodes))
		docKinds := make(map[string]string, len(nodes))
		for idx, raw := range nodes {
			n, _ := raw.(map[string]any)
			origID, _ := n["originalId"].(string)
			if seenNodes[origID] {
				addSemantic("/nodes/"+strconv.Itoa(idx)+"/originalId", "duplicate_node_id", fmt.Sprintf("duplicate space node originalId '%s'", origID))
			}
			if parentRaw, hasParent := n["parentOriginalId"]; hasParent && parentRaw != nil {
				parentID, _ := parentRaw.(string)
				if !seenNodes[parentID] {
					addSemantic("/nodes/"+strconv.Itoa(idx)+"/parentOriginalId", "non_preorder_node", fmt.Sprintf("parent node '%s' must appear before child '%s'", parentID, origID))
				} else if parentDocKind := docKinds[parentID]; parentDocKind == "file" || parentDocKind == "board" {
					addSemantic("/nodes/"+strconv.Itoa(idx)+"/parentOriginalId", "child_under_leaf_document", fmt.Sprintf("leaf %s document '%s' cannot have child nodes", parentDocKind, parentID))
				}
			}
			seenNodes[origID] = true
			nodeKind, _ := n["kind"].(string)
			switch nodeKind {
			case "folder":
				if dkRaw, hasDK := n["documentKind"]; hasDK && dkRaw != nil {
					addSemantic("/nodes/"+strconv.Itoa(idx)+"/documentKind", "invalid_document_kind", "folder node cannot declare documentKind")
				}
				name, ok := n["name"].(string)
				if !ok || len(name) == 0 {
					addSemantic("/nodes/"+strconv.Itoa(idx)+"/name", "missing_folder_name", "folder node requires non-empty name")
				}
				if labels, ok := n["labels"].(map[string]any); ok {
					for loc, rawLabel := range labels {
						label, isStr := rawLabel.(string)
						if !localePattern.MatchString(loc) || !isStr || len(strings.TrimSpace(label)) == 0 {
							addSemantic("/nodes/"+strconv.Itoa(idx)+"/labels/"+escapeToken(loc), "invalid_folder_label", fmt.Sprintf("invalid folder label entry for locale '%s'", loc))
						}
					}
				}
			case "document":
				dk, _ := n["documentKind"].(string)
				if dk == "" {
					dk = "kdoc"
				}
				docKinds[origID] = dk
				docID, _ := n["documentId"].(string)
				if docID != origID {
					addSemantic("/nodes/"+strconv.Itoa(idx)+"/documentId", "document_node_id_mismatch", "document node requires documentId equal to originalId")
				}
			}
		}

	case "variant":
		v := input.(map[string]any)
		state, _ := v["sourceState"].(string)
		revVal, hasRev := v["sourceRevisionNo"]
		if state == "approved" && (!hasRev || revVal == nil) {
			addSemantic("/sourceRevisionNo", "missing_source_revision", "approved variant requires sourceRevisionNo")
		}
		if state == "working_copy" && hasRev && revVal != nil {
			addSemantic("/sourceRevisionNo", "unexpected_source_revision", "working_copy variant must omit or null sourceRevisionNo")
		}
		kdocVal := kdoc.NewFormal()
		_, kdocIssues := kdocVal.Validate(v["body"])
		for _, iss := range kdocIssues {
			iss.Path = "/body" + iss.Path
			semantic = append(semantic, iss)
		}

	case "assets":
		arr := input.([]any)
		seen := make(map[string]bool, len(arr))
		for idx, raw := range arr {
			a, _ := raw.(map[string]any)
			origID, _ := a["originalId"].(string)
			if seen[origID] {
				addSemantic("/"+strconv.Itoa(idx)+"/originalId", "duplicate_asset_id", fmt.Sprintf("duplicate asset originalId '%s'", origID))
			}
			seen[origID] = true
			sha, _ := a["sha256"].(string)
			bp, _ := a["blobPath"].(string)
			if bp != "blobs/"+sha {
				addSemantic("/"+strconv.Itoa(idx)+"/blobPath", "blob_path_mismatch", "blobPath must equal blobs/<sha256>")
			}
		}

	case "drawings":
		arr := input.([]any)
		seen := make(map[string]bool, len(arr))
		for idx, raw := range arr {
			d, _ := raw.(map[string]any)
			origID, _ := d["originalId"].(string)
			ver, _ := d["version"].(float64)
			key := origID + ":" + strconv.FormatFloat(ver, 'f', 0, 64)
			if seen[key] {
				addSemantic("/"+strconv.Itoa(idx)+"/version", "duplicate_drawing_version", fmt.Sprintf("duplicate drawing '%s'", key))
			}
			seen[key] = true
			schemaSha, _ := d["schemaSha256"].(string)
			schemaPath, _ := d["schemaBlobPath"].(string)
			if schemaPath != "blobs/"+schemaSha {
				addSemantic("/"+strconv.Itoa(idx)+"/schemaBlobPath", "blob_path_mismatch", "schemaBlobPath must equal blobs/<schemaSha256>")
			}
			svgSha, _ := d["svgSha256"].(string)
			svgPath, _ := d["svgBlobPath"].(string)
			if svgPath != "blobs/"+svgSha {
				addSemantic("/"+strconv.Itoa(idx)+"/svgBlobPath", "blob_path_mismatch", "svgBlobPath must equal blobs/<svgSha256>")
			}
			pngSha, hasPngSha := d["pngSha256"].(string)
			_, hasPngBytes := d["pngBytes"].(float64)
			pngPath, hasPngPath := d["pngBlobPath"].(string)
			if hasPngSha || hasPngBytes || hasPngPath {
				if !(hasPngSha && hasPngBytes && hasPngPath) {
					addSemantic("/"+strconv.Itoa(idx), "incomplete_png_triple", "pngSha256, pngBytes and pngBlobPath must all be present or all omitted/null")
				} else if pngPath != "blobs/"+pngSha {
					addSemantic("/"+strconv.Itoa(idx)+"/pngBlobPath", "blob_path_mismatch", "pngBlobPath must equal blobs/<pngSha256>")
				}
			}
		}

	case "snippets":
		arr := input.([]any)
		seen := make(map[string]bool, len(arr))
		kdocVal := kdoc.NewFormal()
		for sIdx, raw := range arr {
			s, _ := raw.(map[string]any)
			origID, _ := s["originalId"].(string)
			rev, _ := s["revision"].(float64)
			key := origID + ":" + strconv.FormatFloat(rev, 'f', 0, 64)
			if seen[key] {
				addSemantic("/"+strconv.Itoa(sIdx)+"/revision", "duplicate_snippet_revision", fmt.Sprintf("duplicate snippet '%s'", key))
			}
			seen[key] = true
			variants, _ := s["variants"].([]any)
			seenLocales := make(map[string]bool, len(variants))
			for vIdx, vRaw := range variants {
				v, _ := vRaw.(map[string]any)
				loc, _ := v["locale"].(string)
				if seenLocales[loc] {
					addSemantic("/"+strconv.Itoa(sIdx)+"/variants/"+strconv.Itoa(vIdx)+"/locale", "duplicate_snippet_locale", fmt.Sprintf("duplicate snippet locale '%s'", loc))
				}
				seenLocales[loc] = true
				_, kdocIssues := kdocVal.Validate(v["body"])
				for _, iss := range kdocIssues {
					iss.Path = "/" + strconv.Itoa(sIdx) + "/variants/" + strconv.Itoa(vIdx) + "/body" + iss.Path
					semantic = append(semantic, iss)
				}
			}
		}

	case "files":
		arr := input.([]any)
		seen := make(map[string]bool, len(arr))
		for idx, raw := range arr {
			f, _ := raw.(map[string]any)
			docID, _ := f["documentId"].(string)
			if seen[docID] {
				addSemantic("/"+strconv.Itoa(idx)+"/documentId", "duplicate_file_document_id", fmt.Sprintf("duplicate file documentId '%s'", docID))
			}
			seen[docID] = true
			sha, _ := f["sha256"].(string)
			bp, _ := f["blobPath"].(string)
			if bp != "blobs/"+sha {
				addSemantic("/"+strconv.Itoa(idx)+"/blobPath", "blob_path_mismatch", "blobPath must equal blobs/<sha256>")
			}
		}

	case "boards":
		arr := input.([]any)
		seen := make(map[string]bool, len(arr))
		for idx, raw := range arr {
			b, _ := raw.(map[string]any)
			docID, _ := b["documentId"].(string)
			if seen[docID] {
				addSemantic("/"+strconv.Itoa(idx)+"/documentId", "duplicate_board_document_id", fmt.Sprintf("duplicate board documentId '%s'", docID))
			}
			seen[docID] = true
			state, _ := b["sourceState"].(string)
			verVal, hasVer := b["sourceVersion"]
			if state == "approved" && (!hasVer || verVal == nil) {
				addSemantic("/"+strconv.Itoa(idx)+"/sourceVersion", "missing_source_version", "approved board requires sourceVersion")
			}
			schemaSha, _ := b["schemaSha256"].(string)
			schemaPath, _ := b["schemaBlobPath"].(string)
			if schemaPath != "blobs/"+schemaSha {
				addSemantic("/"+strconv.Itoa(idx)+"/schemaBlobPath", "blob_path_mismatch", "schemaBlobPath must equal blobs/<schemaSha256>")
			}
			svgSha, _ := b["svgSha256"].(string)
			svgPath, _ := b["svgBlobPath"].(string)
			if svgPath != "blobs/"+svgSha {
				addSemantic("/"+strconv.Itoa(idx)+"/svgBlobPath", "blob_path_mismatch", "svgBlobPath must equal blobs/<svgSha256>")
			}
			pngSha, hasPngSha := b["pngSha256"].(string)
			_, hasPngBytes := b["pngBytes"].(float64)
			pngPath, hasPngPath := b["pngBlobPath"].(string)
			if hasPngSha || hasPngBytes || hasPngPath {
				if !(hasPngSha && hasPngBytes && hasPngPath) {
					addSemantic("/"+strconv.Itoa(idx), "incomplete_png_triple", "pngSha256, pngBytes and pngBlobPath must all be present or all omitted/null")
				} else if pngPath != "blobs/"+pngSha {
					addSemantic("/"+strconv.Itoa(idx)+"/pngBlobPath", "blob_path_mismatch", "pngBlobPath must equal blobs/<pngSha256>")
				}
			}
		}
	}

	if len(semantic) > 0 {
		return kdoc.VerdictInvalid, sortIssues(semantic), nil
	}
	return kdoc.VerdictValid, []kdoc.Issue{}, nil
}

// RunMatrix executes packages/package-schema/fixtures/cases.json through the
// Go validator and fails closed on unregistered fixture files.
func RunMatrix(casesPath string) (*MatrixReport, error) {
	dir := filepath.Dir(casesPath)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") && entry.Name() != "cases.json" {
			return nil, fmt.Errorf("pkgschema: unregistered fixture file in fixtures/: %s", entry.Name())
		}
	}

	raw, err := os.ReadFile(casesPath)
	if err != nil {
		return nil, err
	}
	var manifest MatrixManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, fmt.Errorf("pkgschema cases.json: %w", err)
	}

	report := &MatrixReport{OK: true, Results: make([]EntryResult, 0, len(manifest.Entries))}
	seenIDs := make(map[string]bool, len(manifest.Entries))
	for _, entry := range manifest.Entries {
		if seenIDs[entry.ID] {
			return nil, fmt.Errorf("pkgschema: duplicate case id %q", entry.ID)
		}
		seenIDs[entry.ID] = true
		verdict, issues, err := Validate(entry.Target, entry.Input)
		if err != nil {
			return nil, fmt.Errorf("case %s: %w", entry.ID, err)
		}
		matchesVerdict := verdict == entry.Expect
		matchesCodes := true
		if entry.Expect == kdoc.VerdictInvalid && len(entry.ExpectedIssueCodes) > 0 {
			got := make(map[string]bool, len(issues))
			for _, iss := range issues {
				got[iss.Code] = true
			}
			for _, wantCode := range entry.ExpectedIssueCodes {
				if !got[wantCode] {
					matchesCodes = false
					break
				}
			}
		}
		matches := matchesVerdict && matchesCodes
		if !matches {
			report.OK = false
		}
		report.Results = append(report.Results, EntryResult{
			ID:      entry.ID,
			Target:  entry.Target,
			Verdict: verdict,
			Issues:  issues,
			Matches: matches,
		})
	}
	return report, nil
}

func structuralValidator(target string) *kdoc.Validator {
	switch target {
	case "manifest":
		return FormalSchema(ManifestSchemaID)
	case "space":
		return FormalSchema(SpaceSchemaID)
	case "document":
		return FormalSchema(DocumentSchemaID)
	case "variant":
		return FormalSchema(VariantSchemaID)
	case "assets":
		return FormalSubschema(ResourcesSchemaID, "assets")
	case "drawings":
		return FormalSubschema(ResourcesSchemaID, "drawings")
	case "snippets":
		return FormalSubschema(ResourcesSchemaID, "snippets")
	case "files":
		return FormalSubschema(ResourcesSchemaID, "files")
	case "boards":
		return FormalSubschema(ResourcesSchemaID, "boards")
	default:
		return nil
	}
}

func validatePackageRelPath(p string) string {
	if p == "" || strings.HasPrefix(p, "/") || strings.Contains(p, "\\") || strings.HasSuffix(p, "/") {
		return "unsafe_path"
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "" || seg == "." || seg == ".." || !safePathSegment.MatchString(seg) {
			return "unsafe_path"
		}
	}
	if p == "manifest.json" {
		return "reserved_path"
	}
	return ""
}

func escapeToken(token string) string {
	return strings.ReplaceAll(strings.ReplaceAll(token, "~", "~0"), "/", "~1")
}

func comparePaths(a, b string) int {
	split := func(pointer string) []string {
		if pointer == "" {
			return nil
		}
		return strings.Split(pointer[1:], "/")
	}
	left, right := split(a), split(b)
	for i := 0; i < len(left) && i < len(right); i++ {
		x, y := left[i], right[i]
		xNum, yNum := isDigits(x), isDigits(y)
		if xNum != yNum {
			if xNum {
				return -1
			}
			return 1
		}
		order := 0
		if xNum && yNum {
			px, py := strings.TrimLeft(x, "0"), strings.TrimLeft(y, "0")
			order = len(px) - len(py)
			if order == 0 {
				order = strings.Compare(px, py)
			}
		}
		if order == 0 {
			order = strings.Compare(x, y)
		}
		if order != 0 {
			return order
		}
	}
	return len(left) - len(right)
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func sortIssues(issues []kdoc.Issue) []kdoc.Issue {
	if len(issues) == 0 {
		return []kdoc.Issue{}
	}
	sort.SliceStable(issues, func(i, j int) bool {
		if order := comparePaths(issues[i].Path, issues[j].Path); order != 0 {
			return order < 0
		}
		if issues[i].Code != issues[j].Code {
			return issues[i].Code < issues[j].Code
		}
		return issues[i].Message < issues[j].Message
	})
	return issues
}
