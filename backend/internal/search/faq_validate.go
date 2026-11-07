package search

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// P5-T005: the FAQ document type inside each existing projection. The shapes
// are closed against admin-faq-document.schema.json and
// reader-faq-document.schema.json; this file mirrors the Node matrix so a
// FAQ projection can never drift on one end without failing `go test`.

var (
	adminFaqKeyShape       = regexp.MustCompile(`^admf:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	adminFaqEngineKeyShape = regexp.MustCompile(`^admf-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	readerFaqKeyShape      = regexp.MustCompile(`^rdrf:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	readerFaqEngineShape   = regexp.MustCompile(`^rdrf-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	faqCategoryKeyPattern  = regexp.MustCompile(`^cat-[0-9a-f]{12}$`)
)

// adminFaqSchemaFields is the closed property set of
// admin-faq-document.schema.json.
var adminFaqSchemaFields = []string{
	"schema", "version", "projection", "documentKey", "indexId", "kind",
	"projectId", "faqId", "locale", "editorialState", "workingCopyVersion",
	"approvedRevision", "reviewRevision", "title", "bodyText", "audience",
	"applicableProductVersionIds", "ownerUserId", "faqCategoryIds", "updatedAt",
}

// readerFaqSchemaFields is the closed property set of
// reader-faq-document.schema.json.
var readerFaqSchemaFields = []string{
	"schema", "version", "projection", "documentKey", "indexId", "kind",
	"siteId", "publicationId", "faqId", "revision", "locale", "actualLocale",
	"localeFallback", "title", "bodyText", "route", "audience",
	"faqCategoryKeys",
}

// validateAdminFaqIssues is the FAQ branch of ValidateAdmin. Structural
// findings run first; cross-field isolation checks only follow a closed-schema
// pass, exactly like the document branch.
func validateAdminFaqIssues(object map[string]any) []Issue {
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	allowed := make(map[string]bool, len(adminFaqSchemaFields))
	for _, field := range adminFaqSchemaFields {
		allowed[field] = true
		if field == "indexId" {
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
	if value, ok := object["kind"].(string); !ok || ok && value != "faq" {
		add("/kind", "must be equal to constant")
	}
	pattern("documentKey", adminFaqKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", adminFaqEngineKeyShape)
	}
	pattern("projectId", idPattern)
	pattern("faqId", idPattern)
	pattern("locale", localePattern)
	pattern("workingCopyVersion", tokenPattern)
	pattern("updatedAt", timePattern)
	if value, ok := text("title"); ok && utf16Length(value) < 1 {
		add("/title", "must have at least 1 characters")
	}
	text("bodyText")
	if value, ok := object["audience"].(string); !ok || ok && !audienceValues[value] {
		add("/audience", "must be equal to one of the allowed values")
	}
	if value, present := object["editorialState"]; present {
		state, ok := value.(string)
		if !ok || !stateValues[state] {
			add("/editorialState", "must be equal to one of the allowed values")
		}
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
	idArray := func(field string) {
		value, ok := object[field]
		if !ok {
			return
		}
		items, isArray := value.([]any)
		if !isArray {
			add("/"+field, "must be array")
			return
		}
		seen := map[string]bool{}
		for _, item := range items {
			id, isString := item.(string)
			if !isString || !idPattern.MatchString(id) {
				add("/"+field, "must match pattern \"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$\"")
				continue
			}
			if seen[id] {
				add("/"+field, "must NOT have duplicate items")
			}
			seen[id] = true
		}
	}
	idArray("applicableProductVersionIds")
	idArray("faqCategoryIds")
	if len(issues) > 0 {
		return issues
	}
	var isolation []Issue
	parts := strings.Split(object["documentKey"].(string), ":")
	if parts[1] != object["projectId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/projectId", Code: "isolation", Message: "key projectId differs from the body"})
	}
	if parts[2] != object["faqId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/faqId", Code: "isolation", Message: "key faqId differs from the body"})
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
	if indexID, present := object["indexId"]; present {
		if indexID != AdminFaqIndexKeyFormat(parts[1], parts[2], parts[3]) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of documentKey"})
		}
	}
	return isolation
}

// validateReaderFaqIssues is the FAQ branch of ValidateReader.
func validateReaderFaqIssues(object map[string]any) []Issue {
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	allowed := make(map[string]bool, len(readerFaqSchemaFields))
	for _, field := range readerFaqSchemaFields {
		allowed[field] = true
		if field == "indexId" {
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
	if value, ok := object["kind"].(string); !ok || ok && value != "faq" {
		add("/kind", "must be equal to constant")
	}
	pattern("documentKey", readerFaqKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", readerFaqEngineShape)
	}
	pattern("siteId", idPattern)
	pattern("publicationId", idPattern)
	pattern("faqId", idPattern)
	pattern("locale", localePattern)
	pattern("actualLocale", localePattern)
	pattern("route", routePattern)
	if value, ok := text("title"); ok && utf16Length(value) < 1 {
		add("/title", "must have at least 1 characters")
	}
	text("bodyText")
	if value, ok := object["audience"].(string); !ok || ok && !audienceValues[value] {
		add("/audience", "must be equal to one of the allowed values")
	}
	if _, ok := object["localeFallback"].(bool); !ok {
		add("/localeFallback", "must be boolean")
	}
	if value, ok := object["revision"].(float64); !ok || value != float64(int64(value)) || value < 1 || value > 9007199254740991 {
		add("/revision", "must be integer between 1 and 9007199254740991")
	}
	if value, ok := object["faqCategoryKeys"]; ok {
		items, isArray := value.([]any)
		if !isArray {
			add("/faqCategoryKeys", "must be array")
		} else {
			seen := map[string]bool{}
			for _, item := range items {
				key, isString := item.(string)
				if !isString || !faqCategoryKeyPattern.MatchString(key) {
					add("/faqCategoryKeys", "must match pattern \"^cat-[0-9a-f]{12}$\"")
					continue
				}
				if seen[key] {
					add("/faqCategoryKeys", "must NOT have duplicate items")
				}
				seen[key] = true
			}
		}
	}
	if len(issues) > 0 {
		return issues
	}
	var isolation []Issue
	parts := strings.Split(object["documentKey"].(string), ":")
	if parts[1] != object["siteId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/siteId", Code: "isolation", Message: "key siteId differs from the body"})
	}
	if parts[2] != object["publicationId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/publicationId", Code: "isolation", Message: "key publicationId differs from the body"})
	}
	if parts[3] != object["faqId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/faqId", Code: "isolation", Message: "key faqId differs from the body"})
	}
	if parts[4] != object["locale"] {
		isolation = append(isolation, Issue{Path: "/documentKey/locale", Code: "isolation", Message: "key locale differs from the body"})
	}
	if object["localeFallback"].(bool) != (object["actualLocale"].(string) != object["locale"].(string)) {
		isolation = append(isolation, Issue{Path: "/localeFallback", Code: "isolation", Message: "localeFallback must match whether the actual locale differs"})
	}
	if indexID, present := object["indexId"]; present {
		if indexID != ReaderFaqIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of documentKey"})
		}
	}
	return isolation
}

// ValidateAdminFaqDocument round-trips a built FAQ document through JSON and
// validates the exact bytes the index would receive.
func ValidateAdminFaqDocument(document AdminFaqDocument) (string, []Issue, error) {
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

// ValidateReaderFaqDocument round-trips a built reader FAQ document through
// JSON and validates the exact bytes the index would receive.
func ValidateReaderFaqDocument(document ReaderFaqDocument) (string, []Issue, error) {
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
