package search

import (
	"fmt"
	"regexp"
	"strings"
)

// P6-T007: the API document types inside each existing projection. The shapes
// are closed against admin-api-document.schema.json and
// reader-api-document.schema.json; the Node fixture matrix and Go validators
// are mirrored so is isolation cannot drift on one end only.

var (
	adminAPIKeyShape       = regexp.MustCompile(`^adma:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	adminAPIEngineKeyShape = regexp.MustCompile(`^adma-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	readerAPIKeyShape      = regexp.MustCompile(`^rdra:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
	readerAPIEngineShape   = regexp.MustCompile(`^rdra-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
)

// adminAPISchemaFields is the closed property set of
// admin-api-document.schema.json. API definitions are locale-neutral, so there
// is deliberately no locale, Space, editorial-state or audience field.
var adminAPISchemaFields = []string{
	"schema", "version", "projection", "documentKey", "indexId", "kind",
	"projectId", "apiDefinitionId", "definitionRevision", "apiVersion",
	"openapiVersion", "lifecycle", "validationState", "title", "bodyText",
	"applicableProductVersionIds", "ownerUserId", "ownerTeamId", "updatedAt",
}

// readerAPISchemaFields is the closed property set of
// reader-api-document.schema.json.
var readerAPISchemaFields = []string{
	"schema", "version", "projection", "documentKey", "indexId", "kind",
	"siteId", "publicationId", "apiDefinitionId", "revision", "locale",
	"actualLocale", "localeFallback", "title", "bodyText", "route", "audience",
}

// validateAdminAPIIssues is the API branch of ValidateAdmin.
func validateAdminAPIIssues(object map[string]any) []Issue {
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	allowed := make(map[string]bool, len(adminAPISchemaFields))
	for _, field := range adminAPISchemaFields {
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
			add("/"+field, "must match the declared pattern")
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
	if value, ok := object["kind"].(string); !ok || ok && value != "api_contract" {
		add("/kind", "must be equal to constant")
	}
	pattern("documentKey", adminAPIKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", adminAPIEngineKeyShape)
	}
	pattern("projectId", idPattern)
	pattern("apiDefinitionId", idPattern)
	if value, ok := object["lifecycle"].(string); !ok || ok && value != "active" && value != "archived" {
		add("/lifecycle", "must be equal to one of the allowed values")
	}
	nullableRevision := func(field string) {
		value, present := object[field]
		if !present {
			return
		}
		if value == nil {
			return
		}
		number, ok := value.(float64)
		if !ok || number != float64(int64(number)) || number < 1 || number > 9007199254740991 {
			add("/"+field, "must be integer between 1 and 9007199254740991 or null")
		}
	}
	nullableRevision("definitionRevision")
	nullableString := func(field string, nonempty bool) {
		value, present := object[field]
		if !present {
			return
		}
		if value == nil {
			return
		}
		if text, ok := value.(string); !ok || nonempty && text == "" {
			add("/"+field, "must be string or null")
		}
	}
	nullableString("apiVersion", true)
	nullableString("openapiVersion", true)
	nullableID := func(field string) {
		value, present := object[field]
		if !present || value == nil {
			return
		}
		if text, ok := value.(string); !ok || !idPattern.MatchString(text) {
			add("/"+field, "must match the declared pattern")
		}
	}
	nullableID("ownerUserId")
	nullableID("ownerTeamId")
	if value := object["validationState"]; value != nil {
		state, ok := value.(string)
		if !ok || state != "valid" && state != "warning" && state != "invalid" {
			add("/validationState", "must be equal to one of the allowed values or null")
		}
	}
	if value, ok := text("title"); ok && utf16Length(value) < 1 {
		add("/title", "must have at least 1 characters")
	}
	text("bodyText")
	if value, ok := object["applicableProductVersionIds"]; ok {
		items, isArray := value.([]any)
		if !isArray {
			add("/applicableProductVersionIds", "must be array")
		} else {
			seen := map[string]bool{}
			for _, item := range items {
				id, isString := item.(string)
				if !isString || !idPattern.MatchString(id) {
					add("/applicableProductVersionIds", "must match the declared pattern")
					continue
				}
				if seen[id] {
					add("/applicableProductVersionIds", "must NOT have duplicate items")
				}
				seen[id] = true
			}
		}
	}
	pattern("updatedAt", timePattern)
	if len(issues) > 0 {
		return issues
	}
	var isolation []Issue
	parts := strings.Split(object["documentKey"].(string), ":")
	if parts[1] != object["projectId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/projectId", Code: "isolation", Message: "key projectId differs from the body"})
	}
	if parts[2] != object["apiDefinitionId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/apiDefinitionId", Code: "isolation", Message: "key apiDefinitionId differs from the body"})
	}
	hasRevision := object["definitionRevision"] != nil
	if !hasRevision {
		if object["apiVersion"] != nil || object["openapiVersion"] != nil || object["validationState"] != nil {
			isolation = append(isolation, Issue{Path: "/definitionRevision", Code: "isolation", Message: "a definition without a revision cannot carry revision-scoped fields"})
		}
	} else if object["apiVersion"] == nil || object["openapiVersion"] == nil || object["validationState"] == nil {
		isolation = append(isolation, Issue{Path: "/definitionRevision", Code: "isolation", Message: "a definition with a revision requires apiVersion, openapiVersion and validationState"})
	}
	if indexID, present := object["indexId"]; present {
		if indexID != AdminAPIIndexKeyFormat(parts[1], parts[2]) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of documentKey"})
		}
	}
	return isolation
}

// validateReaderAPIIssues is the API branch of ValidateReader.
func validateReaderAPIIssues(object map[string]any) []Issue {
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	allowed := make(map[string]bool, len(readerAPISchemaFields))
	for _, field := range readerAPISchemaFields {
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
			add("/"+field, "must match the declared pattern")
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
	if value, ok := object["kind"].(string); !ok || ok && value != "api_contract" {
		add("/kind", "must be equal to constant")
	}
	pattern("documentKey", readerAPIKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", readerAPIEngineShape)
	}
	pattern("siteId", idPattern)
	pattern("publicationId", idPattern)
	pattern("apiDefinitionId", idPattern)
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
	if parts[3] != object["apiDefinitionId"] {
		isolation = append(isolation, Issue{Path: "/documentKey/apiDefinitionId", Code: "isolation", Message: "key apiDefinitionId differs from the body"})
	}
	if parts[4] != object["locale"] {
		isolation = append(isolation, Issue{Path: "/documentKey/locale", Code: "isolation", Message: "key locale differs from the body"})
	}
	if object["localeFallback"].(bool) != (object["actualLocale"].(string) != object["locale"].(string)) {
		isolation = append(isolation, Issue{Path: "/localeFallback", Code: "isolation", Message: "localeFallback must match whether the actual locale differs"})
	}
	if indexID, present := object["indexId"]; present {
		if indexID != ReaderAPIIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of documentKey"})
		}
	}
	return isolation
}
