package search

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode/utf16"
)

// Verdict values shared with the Node fixture matrix.
const (
	VerdictValid   = "valid"
	VerdictInvalid = "invalid"
)

// Issue is one validation finding, shaped like the Node contract issues.
// The shared fixture matrix pins verdicts and complete issue lists.
type Issue struct {
	Path    string `json:"path"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

var (
	idPattern          = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	tokenPattern       = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	localePattern      = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	adminKeyShape      = regexp.MustCompile(`^adm:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	engineKeyShape     = regexp.MustCompile(`^adm-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	timePattern        = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$`)
	audienceValues     = map[string]bool{"Public": true, "Customer": true, "Partner": true, "Internal": true, "Private": true}
	stateValues        = map[string]bool{"draft": true, "in_review": true, "approved": true, "archived": true}
	documentKindValues = map[string]bool{"kdoc": true, "file": true, "board": true}
)

// adminSchemaFields is the closed property set of admin-document.schema.json.
var adminSchemaFields = []string{
	"schema", "version", "projection", "documentKey", "indexId", "kind",
	"documentKind", "fileExtension", "originalFilename", "mediaType",
	"projectId", "spaceId", "documentId", "locale", "editorialState",
	"workingCopyVersion", "approvedRevision", "reviewRevision", "title",
	"bodyText", "audience", "ownerUserId",
	"updatedAt",
}

func isOptionalDocumentField(field string) bool {
	switch field {
	case "indexId", "documentKind", "fileExtension", "originalFilename", "mediaType":
		return true
	default:
		return false
	}
}

// AdminDeclaredStates mirrors the manifest's declared admin editorial states.
var AdminDeclaredStates = []string{"draft", "in_review", "approved", "archived"}

// ValidateAdmin mirrors the Node validator for the admin projection: the
// declared projection is an exact discriminator, closed-schema findings come
// next and only a structurally valid document reaches the cross-field
// isolation checks (key identity, pointer targets, state coverage).
func ValidateAdmin(input any) (verdict string, issues []Issue) {
	issues = validateAdminIssues(input)
	if len(issues) > 0 {
		return VerdictInvalid, sortIssues(issues)
	}
	return VerdictValid, []Issue{}
}

func validateAdminIssues(input any) []Issue {
	object, ok := input.(map[string]any)
	if !ok {
		return []Issue{{Path: "", Code: "schema", Message: "must be object"}}
	}
	// Exact discriminator: a document bound to the reader index is one
	// deterministic contract violation here, not a pile of structural errors.
	if declared, ok := object["projection"].(string); ok && declared != "admin" {
		return []Issue{{
			Path:    "/projection",
			Code:    "isolation",
			Message: fmt.Sprintf("document declares projection '%s' but is validated as 'admin'", declared),
		}}
	}
	// P5-T005: kind discriminates the two closed admin document types inside
	// the same index. A FAQ document uses its own key family and fields.
	if kind, ok := object["kind"].(string); ok && kind == "faq" {
		return validateAdminFaqIssues(object)
	}
	// P6-T007: API definitions are their own closed admin document type: no
	// locale, Space or editorial state machine.
	if kind, ok := object["kind"].(string); ok && kind == "api_contract" {
		return validateAdminAPIIssues(object)
	}
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	// indexId is the additive engine key (P4-T002): optional so the frozen
	// V1 fixtures stay valid, but closed like every other field.
	allowed := make(map[string]bool, len(adminSchemaFields))
	for _, field := range adminSchemaFields {
		allowed[field] = true
		if isOptionalDocumentField(field) {
			continue
		}
		if _, present := object[field]; !present {
			add("", fmt.Sprintf("must have required property '%s'", field))
		}
	}
	for field := range object {
		if !allowed[field] {
			add("/"+field, "must NOT have additional properties")
		}
	}
	text := func(field string) (string, bool) {
		value, ok := object[field].(string)
		if !ok {
			add("/"+field, "must be string")
		}
		return value, ok
	}
	pattern := func(field string, re *regexp.Regexp) {
		if value, ok := text(field); ok && !re.MatchString(value) {
			add("/"+field, fmt.Sprintf("must match pattern %q", re.String()))
		}
	}
	if value, ok := object["schema"].(string); !ok || ok && value != "search-projection" {
		add("/schema", "must be equal to constant")
	}
	if value, ok := object["version"].(float64); !ok || ok && value != 1 {
		add("/version", "must be equal to constant")
	}
	if value, ok := object["projection"].(string); !ok || ok && value != "admin" {
		add("/projection", "must be equal to constant")
	}
	if value, ok := object["kind"].(string); !ok || ok && value != "document" {
		add("/kind", "must be equal to constant")
	}
	if value, present := object["documentKind"]; present {
		dk, ok := value.(string)
		if !ok || !documentKindValues[dk] {
			add("/documentKind", "must be equal to one of the allowed values")
		}
	}
	if _, present := object["fileExtension"]; present {
		if value, ok := text("fileExtension"); ok && utf16Length(value) > 32 {
			add("/fileExtension", "must NOT have more than 32 characters")
		}
	}
	if _, present := object["originalFilename"]; present {
		if value, ok := text("originalFilename"); ok && (utf16Length(value) < 1 || utf16Length(value) > 255) {
			add("/originalFilename", "must have length between 1 and 255")
		}
	}
	if _, present := object["mediaType"]; present {
		if value, ok := text("mediaType"); ok && (utf16Length(value) < 1 || utf16Length(value) > 255) {
			add("/mediaType", "must have length between 1 and 255")
		}
	}
	pattern("documentKey", adminKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", engineKeyShape)
	}
	pattern("projectId", idPattern)
	pattern("spaceId", idPattern)
	pattern("documentId", idPattern)
	pattern("locale", localePattern)
	pattern("workingCopyVersion", tokenPattern)
	if value, ok := text("title"); ok && utf16Length(value) < 1 {
		add("/title", "must have at least 1 characters")
	}
	text("bodyText")
	if value, ok := object["audience"].(string); !ok || ok && !audienceValues[value] {
		add("/audience", "must be equal to one of the allowed values")
	}
	nullableRevision := func(field string) {
		value := object[field]
		if value == nil {
			return
		}
		number, ok := value.(float64)
		if !ok || number != float64(int64(number)) || number < 1 || number > 9007199254740991 {
			add("/"+field, "must be integer between 1 and 9007199254740991 or null")
		}
	}
	nullableRevision("approvedRevision")
	nullableRevision("reviewRevision")
	if value, present := object["ownerUserId"]; present && value != nil {
		if _, ok := value.(string); !ok {
			add("/ownerUserId", "must be string or null")
		} else {
			pattern("ownerUserId", idPattern)
		}
	}
	if value, present := object["editorialState"]; present {
		state, ok := value.(string)
		if !ok || !stateValues[state] {
			add("/editorialState", "must be equal to one of the allowed values")
		}
	}
	pattern("updatedAt", timePattern)
	if len(issues) > 0 {
		return issues
	}
	// The closed schema has established structure; cross-field checks follow.
	var isolation []Issue
	parts := strings.Split(object["documentKey"].(string), ":")
	if parts[1] != object["projectId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/projectId", Code: "isolation", Message: "key projectId differs from the body"})
	}
	if parts[2] != object["documentId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/documentId", Code: "isolation", Message: "key documentId differs from the body"})
	}
	if parts[3] != object["locale"] {
		isolation = append(isolation, Issue{Path: "/documentKey/locale", Code: "isolation", Message: "key locale differs from the body"})
	}
	state := object["editorialState"].(string)
	declared := false
	for _, candidate := range AdminDeclaredStates {
		if candidate == state {
			declared = true
		}
	}
	if !declared {
		isolation = append(isolation, Issue{Path: "/editorialState", Code: "isolation", Message: "admin projection must cover every declared editorial state"})
	}
	if state == "in_review" && object["reviewRevision"] == nil {
		isolation = append(isolation, Issue{Path: "/reviewRevision", Code: "isolation", Message: "in_review requires an exact review target revision"})
	}
	if state == "approved" && object["approvedRevision"] == nil {
		isolation = append(isolation, Issue{Path: "/approvedRevision", Code: "isolation", Message: "approved requires an exact approved revision"})
	}
	// The engine key is optional (V1 documents predate it), but whenever it is
	// present it must be the canonical bijective encoding of documentKey.
	if indexID, present := object["indexId"]; present {
		if indexID != IndexKeyFormat(parts[1], parts[2], parts[3]) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of documentKey"})
		}
	}
	return isolation
}

// ValidateAdminDocument round-trips a built document through JSON and
// validates the exact bytes the index would receive.
func ValidateAdminDocument(document AdminDocument) (string, []Issue, error) {
	encoded, err := json.Marshal(document)
	if err != nil {
		return "", nil, err
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		return "", nil, err
	}
	verdict, issues := ValidateAdmin(decoded)
	return verdict, issues, nil
}

// sortIssues mirrors the Node ordering: JSON Pointer path (numeric tokens
// compare numerically), then code, then message, both by UTF-8 bytes.
func sortIssues(issues []Issue) []Issue {
	sort.SliceStable(issues, func(i, j int) bool {
		if difference := comparePointerPaths(issues[i].Path, issues[j].Path); difference != 0 {
			return difference < 0
		}
		if difference := strings.Compare(issues[i].Code, issues[j].Code); difference != 0 {
			return difference < 0
		}
		return strings.Compare(issues[i].Message, issues[j].Message) < 0
	})
	return issues
}

func comparePointerPaths(a, b string) int {
	left, right := pointerTokens(a), pointerTokens(b)
	for i := 0; i < len(left) && i < len(right); i++ {
		x, y := left[i], right[i]
		numericX, numericY := isNumericToken(x), isNumericToken(y)
		if numericX && numericY {
			// Same-length digit tokens compare numerically; longer digit
			// strings are larger numbers.
			if len(x) != len(y) {
				if len(x) < len(y) {
					return -1
				}
				return 1
			}
			if x != y {
				if x < y {
					return -1
				}
				return 1
			}
			continue
		}
		if x != y {
			if x < y {
				return -1
			}
			return 1
		}
	}
	return len(left) - len(right)
}

func isNumericToken(token string) bool {
	if token == "" {
		return false
	}
	for _, r := range token {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func pointerTokens(path string) []string {
	if path == "" {
		return nil
	}
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for i, part := range parts {
		parts[i] = strings.ReplaceAll(strings.ReplaceAll(part, "~1", "/"), "~0", "~")
	}
	return parts
}

// utf16Length matches Ajv's minLength basis (UTF-16 code units).
func utf16Length(value string) int {
	return len(utf16.Encode([]rune(value)))
}
