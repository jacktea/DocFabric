// Package kdoc is the Go side of the P0-T005 shared KDoc validator.
//
// It interprets the closed JSON Schema keyword subset used by
// packages/kdoc-schema/schema.json (the same file Ajv compiles on the TS
// side) and applies the same document-local duplicate-block-ID supplement.
// Unknown schema keywords fail closed, so schema evolution cannot silently
// bypass the Go end. Message templates, issue paths and ordering must stay
// identical to scripts/kdoc-validator.mjs; the shared fixture matrix in
// packages/kdoc-schema/fixtures/cases.json pins that contract.
package kdoc

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Document and Block keep the canonical decoded JSON object carrier used across
// validators, migrators, extractors, patchers, and transfer pipelines.
type Document = map[string]any
type Block = map[string]any

// Verdict values used by the shared fixture matrix.
const (
	VerdictValid   = "valid"
	VerdictInvalid = "invalid"
)

// Issue is one validation finding. Path is a JSON Pointer ("" is the root).
type Issue struct {
	Path    string `json:"path"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Validator validates KDoc documents against one compiled schema tree.
type Validator struct {
	schema     any
	references map[string]any
}

// New binds a validator to a parsed schema.json document.
func New(schema any) *Validator { return &Validator{schema: schema} }

// NewWithReferences binds known JSON Schema resources without network resolution.
func NewWithReferences(schema any, references map[string]any) *Validator {
	return &Validator{schema: schema, references: references}
}

// ValidateStructure validates a closed envelope without KDoc-specific checks.
func (v *Validator) ValidateStructure(value any) []Issue {
	return sortIssues(v.validate(value, v.schema, ""))
}

// ValidateIntegrity is the stored-content layer: structural shape, duplicate
// block identities and document link occurrence consistency. Write-only
// semantics that postdate stored history (for example the documentRef blockId
// requirement and P2-T127 container nesting rules) are deliberately excluded.
func (v *Validator) ValidateIntegrity(document any) (verdict string, issues []Issue) {
	structural := v.validate(document, v.schema, "")
	if len(structural) > 0 {
		return VerdictInvalid, sortIssues(structural)
	}
	_, linkIssues := InspectDocumentLinks(document)
	semantic := append(duplicateBlockIssues(document), linkIssues...)
	if len(semantic) > 0 {
		return VerdictInvalid, sortIssues(semantic)
	}
	return VerdictValid, []Issue{}
}

// Validate runs the structural layer and, only when it passes, the
// document-local semantic layer. Structure issues are reported alone; semantic
// supplements never run on a structurally invalid document.
func (v *Validator) Validate(document any) (verdict string, issues []Issue) {
	structural := v.validate(document, v.schema, "")
	if len(structural) > 0 {
		return VerdictInvalid, sortIssues(structural)
	}
	_, linkIssues := InspectDocumentLinks(document)
	semantic := append(duplicateBlockIssues(document), linkIssues...)
	semantic = append(semantic, documentRefIssues(document)...)
	semantic = append(semantic, nestingIssues(document)...)
	if len(semantic) > 0 {
		return VerdictInvalid, sortIssues(semantic)
	}
	// Empty, not nil, so JSON consumers see [] instead of null.
	return VerdictValid, []Issue{}
}

func (v *Validator) validate(value any, schema any, path string) []Issue {
	switch typed := schema.(type) {
	case map[string]any:
		return v.validateObject(value, typed, path)
	case bool:
		if typed {
			return nil
		}
		return []Issue{{Path: path, Code: "schema", Message: "boolean schema is false"}}
	default:
		return []Issue{{Path: path, Code: "schema", Message: "unsupported schema kind"}}
	}
}

// Keyword subset: $ref, oneOf, type, const, enum, pattern, minimum, maximum,
// minLength, maxLength, minItems, maxItems, uniqueItems, required, properties,
// items and additionalProperties:false. Anything else fails closed.
var supportedKeywords = map[string]bool{
	"$schema": true, "$id": true, "$defs": true, "$ref": true, "title": true,
	"description": true, "oneOf": true, "type": true, "const": true,
	"enum": true, "pattern": true, "minimum": true, "maximum": true,
	"minLength": true, "maxLength": true, "minItems": true, "maxItems": true, "uniqueItems": true, "required": true, "properties": true,
	"items": true, "additionalProperties": true,
}

func (v *Validator) validateObject(value any, schema map[string]any, path string) []Issue {
	for keyword := range schema {
		if !supportedKeywords[keyword] {
			return []Issue{{
				Path: path, Code: "schema",
				Message: fmt.Sprintf("unsupported schema keyword '%s'", keyword),
			}}
		}
	}
	if ref, ok := schema["$ref"].(string); ok {
		owner, schema := v.resolve(ref)
		return owner.validate(value, schema, path)
	}
	if branches, ok := schema["oneOf"].([]any); ok {
		return v.validateOneOf(value, branches, path)
	}
	var issues []Issue
	if wanted, ok := schema["type"].(string); ok && !jsonTypeIs(value, wanted) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: "must be " + wanted})
	}
	if constant, ok := schema["const"]; ok && !reflect.DeepEqual(value, constant) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: "must be equal to constant"})
	}
	if allowed, ok := schema["enum"].([]any); ok && !containsValue(allowed, value) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: "must be one of the allowed values"})
	}
	if text, ok := value.(string); ok {
		if minLength, ok := schema["minLength"].(float64); ok && utf16Length(text) < int(minLength) {
			issues = append(issues, Issue{Path: path, Code: "schema",
				Message: fmt.Sprintf("must have at least %s characters", formatLimit(minLength))})
		}
		if maxLength, ok := schema["maxLength"].(float64); ok && utf8.RuneCountInString(text) > int(maxLength) {
			issues = append(issues, Issue{Path: path, Code: "schema",
				Message: fmt.Sprintf("must have at most %s characters", formatLimit(maxLength))})
		}
		if pattern, ok := schema["pattern"].(string); ok {
			re, err := regexp.Compile(pattern)
			if err != nil {
				return []Issue{{Path: path, Code: "schema",
					Message: fmt.Sprintf("schema pattern failed to compile: %v", err)}}
			}
			if !re.MatchString(text) {
				issues = append(issues, Issue{Path: path, Code: "schema",
					Message: fmt.Sprintf("must match pattern '%s'", pattern)})
			}
		}
	}
	if number, ok := value.(float64); ok {
		if minimum, ok := schema["minimum"].(float64); ok && number < minimum {
			issues = append(issues, Issue{Path: path, Code: "schema",
				Message: fmt.Sprintf("must be >= %s", formatLimit(minimum))})
		}
		if maximum, ok := schema["maximum"].(float64); ok && number > maximum {
			issues = append(issues, Issue{Path: path, Code: "schema",
				Message: fmt.Sprintf("must be <= %s", formatLimit(maximum))})
		}
	}
	if object, ok := value.(map[string]any); ok {
		for _, name := range schemaStringList(schema["required"]) {
			if _, present := object[name]; !present {
				issues = append(issues, Issue{Path: path, Code: "schema",
					Message: fmt.Sprintf("must have required property '%s'", name)})
			}
		}
		if properties, ok := schema["properties"].(map[string]any); ok {
			names := make([]string, 0, len(properties))
			for name := range properties {
				names = append(names, name)
			}
			sort.Strings(names)
			for _, name := range names {
				if child, present := object[name]; present {
					issues = append(issues, v.validate(child, properties[name], path+"/"+escapeToken(name))...)
				}
			}
		}
		if schema["additionalProperties"] == false {
			declaredProperties, _ := schema["properties"].(map[string]any)
			extra := make([]string, 0)
			for name := range object {
				if _, declared := declaredProperties[name]; !declared {
					extra = append(extra, name)
				}
			}
			sort.Strings(extra)
			for _, name := range extra {
				issues = append(issues, Issue{Path: path + "/" + escapeToken(name),
					Code: "schema", Message: "unexpected property"})
			}
		}
	}
	if array, ok := value.([]any); ok {
		if minItems, ok := schema["minItems"].(float64); ok && len(array) < int(minItems) {
			issues = append(issues, Issue{Path: path, Code: "schema",
				Message: fmt.Sprintf("must have at least %s items", formatLimit(minItems))})
		}
		if maxItems, ok := schema["maxItems"].(float64); ok && len(array) > int(maxItems) {
			issues = append(issues, Issue{Path: path, Code: "schema",
				Message: fmt.Sprintf("must have at most %s items", formatLimit(maxItems))})
		}
		if schema["uniqueItems"] == true {
			seen := make(map[string]bool, len(array))
			for _, item := range array {
				key, _ := json.Marshal(item)
				if seen[string(key)] {
					issues = append(issues, Issue{Path: path, Code: "schema", Message: "must have unique items"})
					break
				}
				seen[string(key)] = true
			}
		}
		if schema["items"] != nil {
			for index, element := range array {
				issues = append(issues, v.validate(element, schema["items"], path+"/"+strconv.Itoa(index))...)
			}
		}
	}
	return issues
}

type oneOfBranch struct {
	owner  *Validator
	schema any
}

// flattenOneOfBranches recursively expands pure `oneOf` wrapper branches (such
// as root content.items = oneOf[$defs/section, $defs/block]) while guarding
// against cyclic `$ref` chains. Mirrors scripts/kdoc-validator.mjs.
func (v *Validator) flattenOneOfBranches(branches []any, seenRefs map[string]bool) []oneOfBranch {
	flat := make([]oneOfBranch, 0, len(branches))
	for _, branch := range branches {
		owner := v
		resolved := branch
		nextSeen := seenRefs
		if object, ok := branch.(map[string]any); ok {
			if ref, ok := object["$ref"].(string); ok {
				if seenRefs[ref] {
					continue
				}
				nextSeen = make(map[string]bool, len(seenRefs)+1)
				for k, val := range seenRefs {
					nextSeen[k] = val
				}
				nextSeen[ref] = true
				owner, resolved = v.resolve(ref)
			}
		}
		if object, ok := resolved.(map[string]any); ok && len(object) == 1 {
			if subBranches, ok := object["oneOf"].([]any); ok {
				flat = append(flat, owner.flattenOneOfBranches(subBranches, nextSeen)...)
				continue
			}
		}
		flat = append(flat, oneOfBranch{owner: owner, schema: resolved})
	}
	return flat
}

func (v *Validator) validateOneOf(value any, branches []any, path string) []Issue {
	flat := v.flattenOneOfBranches(branches, nil)
	key := discriminatorKeyFlat(flat)
	if key != "" {
		// Every branch discriminates on a unique const and objects are
		// closed, so at most one branch can ever match or pass; evaluating
		// the rest would be exponential and its errors are always discarded
		// by the noise-reduction rule below.
		var discriminator any
		if object, ok := value.(map[string]any); ok {
			discriminator = object[key]
		}
		matched := -1
		ambiguous := false
		for index, branch := range flat {
			if constant, ok := schemaPropertyConst(branch.schema, key); ok && reflect.DeepEqual(constant, discriminator) {
				if matched >= 0 {
					ambiguous = true
				}
				matched = index
			}
		}
		if matched < 0 {
			if text, ok := discriminator.(string); ok {
				return []Issue{{Path: path, Code: "schema",
					Message: fmt.Sprintf("no allowed node schema matches %s '%s'", key, text)}}
			}
			return []Issue{{Path: path, Code: "schema", Message: "must match one allowed node schema"}}
		}
		if ambiguous {
			return []Issue{{Path: path, Code: "schema", Message: "must match one allowed node schema"}}
		}
		branchErrs := flat[matched].owner.validate(value, flat[matched].schema, path)
		if len(branchErrs) == 0 {
			return nil
		}
		return branchErrs
	}
	// Schema branches without a shared discriminator: evaluate all of them
	// with full oneOf semantics.
	branchErrs := make([][]Issue, len(flat))
	passed := 0
	for index, branch := range flat {
		branchErrs[index] = branch.owner.validate(value, branch.schema, path)
		if len(branchErrs[index]) == 0 {
			passed++
		}
	}
	if passed == 1 {
		return nil
	}
	if passed > 1 {
		return []Issue{{Path: path, Code: "schema", Message: "must match exactly one allowed schema"}}
	}
	return []Issue{{Path: path, Code: "schema", Message: "must match one allowed node schema"}}
}

func (v *Validator) resolveBranch(branch any) any {
	if object, ok := branch.(map[string]any); ok {
		if ref, ok := object["$ref"].(string); ok {
			_, schema := v.resolve(ref)
			return schema
		}
	}
	return branch
}

func (v *Validator) resolve(ref string) (*Validator, any) {
	resource, fragment, _ := strings.Cut(ref, "#")
	owner := v
	if resource != "" {
		root := v.references[resource]
		if root == nil {
			panic(fmt.Sprintf("kdoc: unsupported $ref %q", ref))
		}
		owner = NewWithReferences(root, v.references)
	}
	current := owner.schema
	if fragment == "" {
		return owner, current
	}
	if !strings.HasPrefix(fragment, "/") {
		panic(fmt.Sprintf("kdoc: unsupported $ref %q", ref))
	}
	for _, token := range strings.Split(strings.TrimPrefix(fragment, "/"), "/") {
		object, ok := current.(map[string]any)
		if !ok {
			panic(fmt.Sprintf("kdoc: unresolvable $ref %q", ref))
		}
		current = object[unescapeToken(token)]
	}
	if current == nil {
		panic(fmt.Sprintf("kdoc: unresolvable $ref %q", ref))
	}
	return owner, current
}

// discriminatorKey mirrors scripts/kdoc-validator.mjs: every branch must
// discriminate on the same const property ("type" or "provider").
func (v *Validator) discriminatorKey(branches []any) string {
	return discriminatorKeyFlat(v.flattenOneOfBranches(branches, nil))
}

func discriminatorKeyFlat(branches []oneOfBranch) string {
	key := ""
	constants := map[any]bool{}
	for _, branch := range branches {
		resolved := branch.schema
		object, ok := resolved.(map[string]any)
		if !ok {
			return ""
		}
		properties, ok := object["properties"].(map[string]any)
		if !ok {
			return ""
		}
		branchKey := ""
		if typeSchema, ok := properties["type"].(map[string]any); ok {
			if _, has := typeSchema["const"]; has {
				branchKey = "type"
			}
		}
		if branchKey == "" {
			if providerSchema, ok := properties["provider"].(map[string]any); ok {
				if _, has := providerSchema["const"]; has {
					branchKey = "provider"
				}
			}
		}
		if branchKey == "" || (key != "" && key != branchKey) {
			return ""
		}
		constant, _ := schemaPropertyConst(resolved, branchKey)
		if constants[constant] {
			return ""
		}
		constants[constant] = true
		key = branchKey
	}
	return key
}

func schemaPropertyConst(schema any, name string) (any, bool) {
	object, ok := schema.(map[string]any)
	if !ok {
		return nil, false
	}
	properties, ok := object["properties"].(map[string]any)
	if !ok {
		return nil, false
	}
	property, ok := properties[name].(map[string]any)
	if !ok {
		return nil, false
	}
	constant, has := property["const"]
	return constant, has
}

// duplicateBlockIssues reports every repeat occurrence of a block ID with its
// exact path, mirroring duplicateBlockIds + the TS walk.
func duplicateBlockIssues(document any) []Issue {
	seen := map[string]bool{}
	var issues []Issue
	var walk func(node any, path string)
	walk = func(node any, path string) {
		object, ok := node.(map[string]any)
		if !ok {
			return
		}
		if id, ok := object["id"].(string); ok {
			if seen[id] {
				issues = append(issues, Issue{Path: path, Code: "duplicate_block_id",
					Message: fmt.Sprintf("duplicate block id '%s'", id)})
			} else {
				seen[id] = true
			}
		}
		content, ok := object["content"].([]any)
		if !ok {
			return
		}
		for index, child := range content {
			walk(child, path+"/content/"+strconv.Itoa(index))
		}
	}
	walk(document, "")
	return issues
}

func schemaStringList(value any) []string {
	array, ok := value.([]any)
	if !ok {
		return nil
	}
	names := make([]string, 0, len(array))
	for _, element := range array {
		if name, ok := element.(string); ok {
			names = append(names, name)
		}
	}
	return names
}

func containsValue(values []any, target any) bool {
	for _, value := range values {
		if reflect.DeepEqual(value, target) {
			return true
		}
	}
	return false
}

func jsonTypeIs(value any, wanted string) bool {
	switch wanted {
	case "object":
		_, ok := value.(map[string]any)
		return ok
	case "array":
		_, ok := value.([]any)
		return ok
	case "string":
		_, ok := value.(string)
		return ok
	case "boolean":
		_, ok := value.(bool)
		return ok
	case "number":
		_, ok := value.(float64)
		return ok
	case "integer":
		number, ok := value.(float64)
		return ok && number == math.Trunc(number)
	case "null":
		return value == nil
	default:
		return false
	}
}

// utf16Length counts UTF-16 code units like JavaScript's String.length. V1
// only uses minLength: 1, where both engines agree.
func utf16Length(text string) int {
	count := 0
	for _, symbol := range text {
		if symbol > 0xFFFF {
			count += 2
		} else {
			count++
		}
	}
	return count
}

// formatLimit renders numbers like JavaScript's String(): plain digits for
// integral values below 1e21.
func formatLimit(value float64) string {
	if value == math.Trunc(value) && math.Abs(value) < 1e21 {
		return strconv.FormatFloat(value, 'f', 0, 64)
	}
	return strconv.FormatFloat(value, 'g', -1, 64)
}

func escapeToken(token string) string {
	return strings.ReplaceAll(strings.ReplaceAll(token, "~", "~0"), "/", "~1")
}

func unescapeToken(token string) string {
	return strings.ReplaceAll(strings.ReplaceAll(token, "~1", "/"), "~0", "~")
}

// comparePaths orders JSON Pointers: digit-only segments first, by integer
// value, then raw token bytes for ties; other segments by UTF-8 bytes; shorter
// prefix first. Compare digits as strings to avoid integer overflow.
// Must stay identical to comparePaths in scripts/kdoc-validator.mjs.
func comparePaths(a, b string) int {
	split := func(pointer string) []string {
		if pointer == "" {
			return nil
		}
		return strings.Split(pointer[1:], "/")
	}
	left, right := split(a), split(b)
	for index := 0; index < len(left) && index < len(right); index++ {
		x, y := left[index], right[index]
		xNumeric, yNumeric := isNumeric(x), isNumeric(y)
		if xNumeric != yNumeric {
			if xNumeric {
				return -1
			}
			return 1
		}
		order := 0
		if xNumeric && yNumeric {
			px := strings.TrimLeft(x, "0")
			py := strings.TrimLeft(y, "0")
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

func isNumeric(token string) bool {
	if token == "" {
		return false
	}
	for _, symbol := range token {
		if symbol < '0' || symbol > '9' {
			return false
		}
	}
	return true
}

func sortIssues(issues []Issue) []Issue {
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

// ManifestEntry pins one fixture file's expected verdict and exact issues.
type ManifestEntry struct {
	File   string  `json:"file"`
	Expect string  `json:"expect"`
	Issues []Issue `json:"issues"`
}

// Manifest is packages/kdoc-schema/fixtures/cases.json.
type Manifest struct {
	Description string          `json:"description"`
	Entries     []ManifestEntry `json:"entries"`
}

// EntryResult records one matrix outcome.
type EntryResult struct {
	File            string  `json:"file"`
	Verdict         string  `json:"verdict"`
	Issues          []Issue `json:"issues"`
	MatchesManifest bool    `json:"matchesManifest"`
}

// MatrixReport aggregates the shared fixture matrix run.
type MatrixReport struct {
	Results []EntryResult `json:"results"`
	OK      bool          `json:"ok"`
}

// collectFixtureFiles lists every *.json under root relative to root with
// slash separators, sorted. Mirrors collectFixtureFiles in the TS validator.
func collectFixtureFiles(root string) ([]string, error) {
	var found []string
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if strings.HasSuffix(entry.Name(), ".json") {
			relative, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			found = append(found, filepath.ToSlash(relative))
		}
		return nil
	})
	sort.Strings(found)
	return found, err
}

// RunMatrix executes the shared TS/Go fixture matrix: every entry must
// reproduce the verdict and exact issue list recorded in cases.json, and
// every committed fixture file must be referenced by the manifest. The
// schema path is passed explicitly so the manifest location stays free.
func RunMatrix(manifestPath, schemaPath string) (*MatrixReport, error) {
	manifestBytes, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, err
	}
	var manifest Manifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return nil, fmt.Errorf("cases.json: %w", err)
	}
	root := filepath.Dir(manifestPath)
	schemaBytes, err := os.ReadFile(schemaPath)
	if err != nil {
		return nil, err
	}
	var schema any
	if err := json.Unmarshal(schemaBytes, &schema); err != nil {
		return nil, fmt.Errorf("schema.json: %w", err)
	}
	validator := New(schema)
	referenced := map[string]bool{}
	for _, entry := range manifest.Entries {
		referenced[entry.File] = true
	}
	present, err := collectFixtureFiles(root)
	if err != nil {
		return nil, err
	}
	for _, file := range present {
		if file != "cases.json" && !referenced[file] {
			return nil, fmt.Errorf("fixture file not registered in cases.json: %s", file)
		}
	}
	report := &MatrixReport{OK: true}
	for _, entry := range manifest.Entries {
		documentBytes, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(entry.File)))
		if err != nil {
			return nil, err
		}
		var document any
		if err := json.Unmarshal(documentBytes, &document); err != nil {
			return nil, fmt.Errorf("%s: %w", entry.File, err)
		}
		verdict, issues := validator.Validate(document)
		expected := entry.Issues
		if expected == nil {
			expected = []Issue{}
		}
		matches := verdict == entry.Expect && reflect.DeepEqual(issues, expected)
		if !matches {
			report.OK = false
		}
		report.Results = append(report.Results, EntryResult{
			File:            entry.File,
			Verdict:         verdict,
			Issues:          issues,
			MatchesManifest: matches,
		})
	}
	return report, nil
}
