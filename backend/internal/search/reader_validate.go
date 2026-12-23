package search

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

var (
	readerKeyShape       = regexp.MustCompile(`^rdr:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	readerEngineKeyShape = regexp.MustCompile(`^rdr-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	routePattern         = regexp.MustCompile(`^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$`)
)

// readerSchemaFields is the closed property set of reader-document.schema.json.
var readerSchemaFields = []string{
	"schema", "version", "projection", "documentKey", "indexId", "kind",
	"documentKind", "fileExtension", "originalFilename", "mediaType",
	"siteId", "publicationId", "documentId", "revision", "locale",
	"actualLocale", "localeFallback", "title", "bodyText", "route", "audience",
}

// ValidateReader mirrors the Node validator for the reader projection. The
// declared projection is an exact discriminator; closed-schema findings come
// next and only a structurally valid document reaches the cross-field
// isolation checks (key identity, fallback self-consistency, engine key).
func ValidateReader(input any) (verdict string, issues []Issue) {
	issues = validateReaderIssues(input)
	if len(issues) > 0 {
		return VerdictInvalid, sortIssues(issues)
	}
	return VerdictValid, []Issue{}
}

func validateReaderIssues(input any) []Issue {
	object, ok := input.(map[string]any)
	if !ok {
		return []Issue{{Path: "", Code: "schema", Message: "must be object"}}
	}
	// A document bound to the admin index is one deterministic violation here,
	// not a pile of structural errors.
	if declared, ok := object["projection"].(string); ok && declared != "reader" {
		return []Issue{{
			Path:    "/projection",
			Code:    "isolation",
			Message: fmt.Sprintf("document declares projection '%s' but is validated as 'reader'", declared),
		}}
	}
	// P5-T005: the reader index now carries two closed document types, told
	// apart by the same kind discriminator the query already exposes.
	if kind, ok := object["kind"].(string); ok && kind == "faq" {
		return validateReaderFaqIssues(object)
	}
	// P6-T007: reader API documents are their own closed type, always pinned to
	// one exact Publication and one definition revision.
	if kind, ok := object["kind"].(string); ok && kind == "api_contract" {
		return validateReaderAPIIssues(object)
	}
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	// indexId is the additive engine key (P4-T004): optional so the frozen V1
	// fixtures stay valid, but closed like every other field.
	allowed := make(map[string]bool, len(readerSchemaFields))
	for _, field := range readerSchemaFields {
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
	if value, ok := object["projection"].(string); !ok || ok && value != "reader" {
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
	pattern("documentKey", readerKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", readerEngineKeyShape)
	}
	pattern("siteId", idPattern)
	pattern("publicationId", idPattern)
	pattern("documentId", idPattern)
	pattern("locale", localePattern)
	pattern("actualLocale", localePattern)
	if value, ok := text("title"); ok && utf16Length(value) < 1 {
		add("/title", "must have at least 1 characters")
	}
	text("bodyText")
	pattern("route", routePattern)
	if value, ok := object["audience"].(string); !ok || ok && !audienceValues[value] {
		add("/audience", "must be equal to one of the allowed values")
	}
	if _, ok := object["localeFallback"].(bool); !ok {
		add("/localeFallback", "must be boolean")
	}
	if value, ok := object["revision"].(float64); !ok || value != float64(int64(value)) || value < 1 || value > 9007199254740991 {
		add("/revision", "must be integer between 1 and 9007199254740991")
	}
	if len(issues) > 0 {
		return issues
	}
	// The closed schema has established structure; cross-field checks follow.
	var isolation []Issue
	parts := strings.Split(object["documentKey"].(string), ":")
	if parts[1] != object["siteId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/siteId", Code: "isolation", Message: "key siteId differs from the body"})
	}
	if parts[2] != object["publicationId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/publicationId", Code: "isolation", Message: "key publicationId differs from the body"})
	}
	if parts[3] != object["documentId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/documentId", Code: "isolation", Message: "key documentId differs from the body"})
	}
	if parts[4] != object["locale"] {
		isolation = append(isolation, Issue{Path: "/documentKey/locale", Code: "isolation", Message: "key locale differs from the body"})
	}
	// Reader content is served from one exact Publication; a fallback result
	// must say so and a translated result must not claim a fallback.
	if object["localeFallback"].(bool) != (object["actualLocale"].(string) != object["locale"].(string)) {
		isolation = append(isolation, Issue{Path: "/localeFallback", Code: "isolation", Message: "localeFallback must match whether the actual locale differs"})
	}
	// The engine key is optional (V1 documents predate it), but whenever it is
	// present it must be the canonical bijective encoding of documentKey.
	if indexID, present := object["indexId"]; present {
		if indexID != ReaderIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of documentKey"})
		}
	}
	return isolation
}

// ValidateReaderDocument round-trips a built document through JSON and
// validates the exact bytes the index would receive.
func ValidateReaderDocument(document ReaderDocument) (string, []Issue, error) {
	encoded, err := json.Marshal(document)
	if err != nil {
		return "", nil, err
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		return "", nil, err
	}
	verdict, issues := ValidateReader(decoded)
	return verdict, issues, nil
}
