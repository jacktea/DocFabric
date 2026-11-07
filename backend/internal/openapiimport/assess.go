// Package openapiimport parses and validates a single OpenAPI 3.0.x/3.1.x
// document for P6-T002. It never performs network or filesystem access, never
// mutates the document and returns deterministic diagnostics with real
// line/column locations. A normalized in-memory view is produced for
// validation; persistence remains the immutable original revision.
package openapiimport

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"gopkg.in/yaml.v3"
)

const (
	// MaxDocumentBytes mirrors the api_definition_revisions byte_size bound.
	MaxDocumentBytes = 8388608
	// MaxDiagnostics caps the returned list; counts always cover every finding.
	MaxDiagnostics = 200
)

var (
	openapiVersionPattern = regexp.MustCompile(`^3\.(0|1)(\.\d+)?$`)
	responseKeyPattern    = regexp.MustCompile(`^[1-5](\d{2}|XX)$`)
	pathTemplatePattern   = regexp.MustCompile(`\{([^}/]+)\}`)
	yamlLinePattern       = regexp.MustCompile(`line (\d+)`)
	httpMethods           = []string{"get", "put", "post", "delete", "options", "head", "patch", "trace"}
	validParameterIn      = map[string]bool{"query": true, "header": true, "path": true, "cookie": true}
)

type Diagnostic struct {
	Severity string `json:"severity"`
	Path     string `json:"path"`
	Message  string `json:"message"`
	Blocking bool   `json:"blocking,omitempty"`
	Line     int    `json:"line,omitempty"`
	Column   int    `json:"column,omitempty"`
}

type Validation struct {
	State           string       `json:"state"`
	ErrorCount      int          `json:"errorCount"`
	WarningCount    int          `json:"warningCount"`
	SuggestionCount int          `json:"suggestionCount"`
	Diagnostics     []Diagnostic `json:"diagnostics"`
}

type Stats struct {
	Operations int `json:"operations"`
	Tags       int `json:"tags"`
	Schemas    int `json:"schemas"`
}

type Assessment struct {
	SourceFormat   string
	ByteSize       int
	Sha256         string
	ApiVersion     string
	OpenapiVersion string
	Stats          *Stats
	Validation     Validation
	Blocking       int
	CanImport      bool
}

type position struct{ line, column int }

type document struct {
	root      any
	positions map[string]position
	format    string
}

// Assess parses and validates one document. It is pure: the caller decides
// whether to persist anything, so preflight and commit observe identical
// results for identical bytes.
func Assess(raw string) Assessment {
	assessment := Assessment{SourceFormat: detectFormat(raw)}
	sum := sha256.Sum256([]byte(raw))
	assessment.Sha256 = hex.EncodeToString(sum[:])
	assessment.ByteSize = len(raw)
	if len(raw) == 0 {
		return blockedOnly(assessment, "#", 1, 1, "document is empty")
	}
	if !utf8.ValidString(raw) {
		return blockedOnly(assessment, "#", 1, 1, "document is not valid UTF-8")
	}
	if len(raw) > MaxDocumentBytes {
		return blockedOnly(assessment, "#", 1, 1, fmt.Sprintf("document exceeds %d bytes", MaxDocumentBytes))
	}
	doc, err := load(raw, assessment.SourceFormat)
	if err != nil {
		return blockedOnly(assessment, err.path, err.line, err.column, err.message)
	}
	v := &validator{doc: doc, operationIDs: map[string]string{}}
	assessment.ApiVersion, assessment.OpenapiVersion = v.validateRoot()
	if assessment.ApiVersion != "" || assessment.OpenapiVersion != "" {
		v.checkReferences()
		assessment.Stats = computeStats(doc.root)
	} else {
		v.checkReferences()
	}
	assessment.Validation = v.finish()
	assessment.Blocking = v.blocking
	assessment.CanImport = assessment.Blocking == 0
	return assessment
}

// Sha256 and ByteSize are exported through the assessment even though the
// struct is not part of the JSON contract; the HTTP layer copies them.

type loadError struct {
	path         string
	line, column int
	message      string
}

func blockedOnly(a Assessment, path string, line, column int, message string) Assessment {
	a.Validation = Validation{
		State:       "invalid",
		ErrorCount:  1,
		Diagnostics: []Diagnostic{{Severity: "error", Path: path, Message: message, Blocking: true, Line: line, Column: column}},
	}
	a.Blocking = 1
	a.CanImport = false
	return a
}

func detectFormat(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		return "json"
	}
	return "yaml"
}

func load(raw, format string) (*document, *loadError) {
	if format == "json" {
		var probe any
		if err := json.Unmarshal([]byte(raw), &probe); err != nil {
			line, column := 1, 1
			if syntax, ok := err.(*json.SyntaxError); ok {
				line, column = offsetPosition(raw, syntax.Offset)
			}
			return nil, &loadError{path: "#", line: line, column: column, message: "invalid JSON: " + err.Error()}
		}
	}
	var node yaml.Node
	if err := yaml.Unmarshal([]byte(raw), &node); err != nil {
		line, column := 1, 1
		if match := yamlLinePattern.FindStringSubmatch(err.Error()); match != nil {
			line, _ = strconv.Atoi(match[1])
		}
		return nil, &loadError{path: "#", line: line, column: column, message: "invalid YAML: " + strings.TrimPrefix(err.Error(), "yaml: ")}
	}
	if len(node.Content) == 0 {
		return nil, &loadError{path: "#", line: 1, column: 1, message: "document is empty"}
	}
	doc := &document{positions: map[string]position{}, format: format}
	root, mergeErr := buildValue(node.Content[0], "", doc.positions, map[*yaml.Node]bool{})
	if mergeErr != nil {
		return nil, mergeErr
	}
	doc.positions["#"] = doc.positions[""]
	doc.root = root
	return doc, nil
}

func offsetPosition(raw string, offset int64) (int, int) {
	line, column := 1, 1
	for i := int64(0); i < offset && i < int64(len(raw)); i++ {
		if raw[i] == '\n' {
			line++
			column = 1
		} else {
			column++
		}
	}
	return line, column
}

func buildValue(node *yaml.Node, path string, positions map[string]position, resolving map[*yaml.Node]bool) (any, *loadError) {
	if node == nil {
		return nil, &loadError{path: path, line: 1, column: 1, message: "missing node"}
	}
	positions[path] = position{line: node.Line, column: node.Column}
	switch node.Kind {
	case yaml.DocumentNode:
		if len(node.Content) == 0 {
			return nil, nil
		}
		return buildValue(node.Content[0], path, positions, resolving)
	case yaml.AliasNode:
		if resolving[node] {
			return nil, &loadError{path: path, line: node.Line, column: node.Column, message: "cyclic YAML alias"}
		}
		resolving[node] = true
		value, err := buildValue(node.Alias, path, positions, resolving)
		delete(resolving, node)
		return value, err
	case yaml.MappingNode:
		mapping := map[string]any{}
		for i := 0; i+1 < len(node.Content); i += 2 {
			keyNode, valueNode := node.Content[i], node.Content[i+1]
			if keyNode.Tag == "!!merge" {
				if mergeErr := mergeKeys(mapping, valueNode, path, positions, resolving); mergeErr != nil {
					return nil, mergeErr
				}
				continue
			}
			key := keyNode.Value
			childPath := path + "/" + escapePointer(key)
			value, err := buildValue(valueNode, childPath, positions, resolving)
			if err != nil {
				return nil, err
			}
			if _, exists := mapping[key]; exists {
				return nil, &loadError{path: childPath, line: keyNode.Line, column: keyNode.Column, message: fmt.Sprintf("duplicate mapping key %q", key)}
			}
			mapping[key] = value
		}
		return mapping, nil
	case yaml.SequenceNode:
		sequence := make([]any, 0, len(node.Content))
		for i, child := range node.Content {
			value, err := buildValue(child, path+"/"+strconv.Itoa(i), positions, resolving)
			if err != nil {
				return nil, err
			}
			sequence = append(sequence, value)
		}
		return sequence, nil
	case yaml.ScalarNode:
		return scalarValue(node), nil
	default:
		return nil, &loadError{path: path, line: node.Line, column: node.Column, message: "unsupported YAML node"}
	}
}

func mergeKeys(target map[string]any, node *yaml.Node, path string, positions map[string]position, resolving map[*yaml.Node]bool) *loadError {
	if node.Kind == yaml.AliasNode {
		node = node.Alias
	}
	if node == nil {
		return nil
	}
	if node.Kind == yaml.SequenceNode {
		for _, child := range node.Content {
			if err := mergeKeys(target, child, path, positions, resolving); err != nil {
				return err
			}
		}
		return nil
	}
	if node.Kind != yaml.MappingNode {
		return &loadError{path: path, line: node.Line, column: node.Column, message: "merge key requires a mapping"}
	}
	for i := 0; i+1 < len(node.Content); i += 2 {
		key := node.Content[i].Value
		if _, exists := target[key]; exists {
			continue
		}
		childPath := path + "/" + escapePointer(key)
		value, err := buildValue(node.Content[i+1], childPath, positions, resolving)
		if err != nil {
			return err
		}
		target[key] = value
	}
	return nil
}

func scalarValue(node *yaml.Node) any {
	switch node.Tag {
	case "!!null":
		return nil
	case "!!bool":
		var value bool
		if node.Decode(&value) == nil {
			return value
		}
	case "!!int":
		var value int64
		if node.Decode(&value) == nil {
			return value
		}
	case "!!float":
		var value float64
		if node.Decode(&value) == nil {
			return value
		}
	}
	return node.Value
}

func escapePointer(token string) string {
	return strings.ReplaceAll(strings.ReplaceAll(token, "~", "~0"), "/", "~1")
}

func unescapePointer(token string) string {
	return strings.ReplaceAll(strings.ReplaceAll(token, "~1", "/"), "~0", "~")
}

type validator struct {
	doc          *document
	diags        []Diagnostic
	blocking     int
	operationIDs map[string]string
}

func (v *validator) report(severity, path string, blocking bool, message string) {
	point := v.positionFor(path)
	diag := Diagnostic{Severity: severity, Path: clampRunes(path, 1024), Message: clampRunes(message, 1000), Blocking: blocking}
	if point.line > 0 {
		diag.Line = point.line
	}
	if point.column > 0 {
		diag.Column = point.column
	}
	if blocking {
		v.blocking++
	}
	v.diags = append(v.diags, diag)
}

func (v *validator) positionFor(path string) position {
	for candidate := path; candidate != ""; {
		if point, ok := v.doc.positions[candidate]; ok {
			return point
		}
		if index := strings.LastIndex(candidate, "/"); index > 1 {
			candidate = candidate[:index]
			continue
		}
		break
	}
	if point, ok := v.doc.positions[""]; ok {
		return point
	}
	return position{line: 1, column: 1}
}

func (v *validator) errorf(path string, blocking bool, format string, args ...any) {
	v.report("error", path, blocking, fmt.Sprintf(format, args...))
}

func (v *validator) warningf(path string, format string, args ...any) {
	v.report("warning", path, false, fmt.Sprintf(format, args...))
}

func (v *validator) suggestionf(path string, format string, args ...any) {
	v.report("suggestion", path, false, fmt.Sprintf(format, args...))
}

func (v *validator) validateRoot() (apiVersion, openapiVersion string) {
	root, ok := v.doc.root.(map[string]any)
	if !ok {
		v.errorf("#", true, "document root must be an object")
		return "", ""
	}
	rawOpenapi, hasOpenapi := root["openapi"]
	rawString, isString := rawOpenapi.(string)
	if !hasOpenapi || !isString || strings.TrimSpace(rawString) == "" {
		v.errorf("/openapi", true, "openapi version is required and must be a string")
	} else if !openapiVersionPattern.MatchString(rawString) {
		if _, hasSwagger := root["swagger"]; hasSwagger {
			v.errorf("/openapi", true, "OpenAPI 2.0 (swagger) is not supported; import an OpenAPI 3.0.x or 3.1.x document")
		} else {
			v.errorf("/openapi", true, "unsupported OpenAPI version %q; only 3.0.x and 3.1.x are supported", rawString)
		}
	} else {
		openapiVersion = rawString
		major := "3.0"
		if strings.HasPrefix(rawString, "3.1") {
			major = "3.1"
		}
		apiVersion = v.validateInfo(root)
		v.validateComponents(root)
		v.validateRootMetadata(root)
		v.validateRootSecurity(root)
		v.validatePaths(root, major)
	}
	return apiVersion, openapiVersion
}

func (v *validator) validateInfo(root map[string]any) string {
	raw, ok := root["info"]
	if !ok {
		v.errorf("/info", true, "info object is required")
		return ""
	}
	info, ok := raw.(map[string]any)
	if !ok {
		v.errorf("/info", true, "info must be an object")
		return ""
	}
	title, _ := info["title"].(string)
	if strings.TrimSpace(title) == "" {
		v.errorf("/info/title", false, "info.title is required and must not be empty")
	}
	version, _ := info["version"].(string)
	version = strings.TrimSpace(version)
	switch {
	case version == "":
		v.errorf("/info/version", true, "info.version is required and must not be empty")
	case len([]rune(version)) > 128:
		v.errorf("/info/version", true, "info.version exceeds the 128-character storage bound")
	}
	if _, ok := info["description"]; !ok {
		v.suggestionf("/info", "info.description is missing")
	}
	return version
}

func (v *validator) validateComponents(root map[string]any) {
	raw, ok := root["components"]
	if !ok {
		return
	}
	components, ok := raw.(map[string]any)
	if !ok {
		v.errorf("/components", true, "components must be an object")
		return
	}
	if rawSchemas, ok := components["schemas"]; ok {
		if _, ok := rawSchemas.(map[string]any); !ok {
			v.errorf("/components/schemas", false, "components.schemas must be an object")
		}
	}
	if rawSchemes, ok := components["securitySchemes"]; ok {
		if _, ok := rawSchemes.(map[string]any); !ok {
			v.errorf("/components/securitySchemes", false, "components.securitySchemes must be an object")
		}
	}
}

func (v *validator) validateRootMetadata(root map[string]any) {
	if rawServers, ok := root["servers"]; !ok {
		v.suggestionf("/servers", "root servers are missing")
	} else if servers, ok := rawServers.([]any); !ok {
		v.errorf("/servers", false, "servers must be an array")
	} else if len(servers) == 0 {
		v.suggestionf("/servers", "root servers are empty")
	}
	rawTags, ok := root["tags"]
	if !ok {
		return
	}
	tags, ok := rawTags.([]any)
	if !ok {
		v.errorf("/tags", false, "tags must be an array")
		return
	}
	seen := map[string]bool{}
	for index, entry := range tags {
		tagPath := "/tags/" + strconv.Itoa(index)
		tag, ok := entry.(map[string]any)
		if !ok {
			v.errorf(tagPath, false, "tag must be an object")
			continue
		}
		name, _ := tag["name"].(string)
		if strings.TrimSpace(name) == "" {
			v.errorf(tagPath+"/name", false, "tag name is required")
			continue
		}
		if seen[name] {
			v.warningf(tagPath+"/name", "tag %q is declared more than once", name)
		}
		seen[name] = true
		if _, ok := tag["description"]; !ok {
			v.suggestionf(tagPath, "tag %q has no description", name)
		}
	}
}

func (v *validator) validateRootSecurity(root map[string]any) {
	raw, ok := root["security"]
	if !ok {
		return
	}
	v.validateSecurityRequirements("/security", raw, root)
}

func (v *validator) validateSecurityRequirements(path string, raw any, root map[string]any) {
	schemes := map[string]any{}
	if components, ok := root["components"].(map[string]any); ok {
		if rawSchemes, ok := components["securitySchemes"].(map[string]any); ok {
			schemes = rawSchemes
		}
	}
	requirements, ok := raw.([]any)
	if !ok {
		v.errorf(path, false, "security must be an array")
		return
	}
	for index, entry := range requirements {
		requirement, ok := entry.(map[string]any)
		if !ok {
			v.errorf(path+"/"+strconv.Itoa(index), false, "security requirement must be an object")
			continue
		}
		for _, name := range sortedKeys(requirement) {
			if _, exists := schemes[name]; !exists {
				v.errorf(path+"/"+strconv.Itoa(index), false, "security scheme %q is not defined", name)
			}
		}
	}
}

func (v *validator) validatePaths(root map[string]any, major string) {
	rawPaths, hasPaths := root["paths"]
	rawWebhooks, hasWebhooks := root["webhooks"]
	_, hasComponents := root["components"]
	paths, pathsObject := rawPaths.(map[string]any)
	webhooks, webhooksObject := rawWebhooks.(map[string]any)
	if hasPaths && !pathsObject {
		v.errorf("/paths", true, "paths must be an object")
	}
	if hasWebhooks && !webhooksObject {
		v.errorf("/webhooks", true, "webhooks must be an object")
	}
	if major == "3.0" && !hasPaths {
		v.errorf("/paths", true, "paths is required for OpenAPI 3.0.x")
	}
	if major == "3.1" && !hasPaths && !hasWebhooks && !hasComponents {
		v.errorf("/paths", true, "OpenAPI 3.1 requires at least one of paths, webhooks or components")
	}
	if pathsObject {
		for _, key := range sortedKeys(paths) {
			if key == "$ref" || key == "summary" || key == "description" || key == "servers" || key == "parameters" {
				continue
			}
			if !strings.HasPrefix(key, "/") {
				v.errorf("/paths/"+escapePointer(key), false, "path key %q must start with /", key)
			}
			v.validatePathItem("/paths/"+escapePointer(key), paths[key], false)
		}
	}
	if webhooksObject {
		for _, key := range sortedKeys(webhooks) {
			v.validatePathItem("/webhooks/"+escapePointer(key), webhooks[key], true)
		}
	}
}

func (v *validator) validatePathItem(path string, raw any, webhook bool) {
	item, ok := raw.(map[string]any)
	if !ok {
		v.errorf(path, false, "path item must be an object")
		return
	}
	pathParams := map[string]bool{}
	if rawParams, ok := item["parameters"]; ok {
		pathParams = v.validateParameters(path+"/parameters", rawParams)
	}
	for _, method := range httpMethods {
		rawOperation, ok := item[method]
		if !ok {
			continue
		}
		operationPath := path + "/" + method
		operation, ok := rawOperation.(map[string]any)
		if !ok {
			v.errorf(operationPath, false, "operation must be an object")
			continue
		}
		operationParams := map[string]bool{}
		if rawParams, ok := operation["parameters"]; ok {
			operationParams = v.validateParameters(operationPath+"/parameters", rawParams)
		}
		if !webhook {
			v.validatePathTemplate(operationPath, path, pathParams, operationParams)
		}
		v.validateResponses(operationPath, operation)
		v.validateOperationMetadata(operationPath, operation)
		if rawSecurity, ok := operation["security"]; ok {
			v.validateSecurityRequirements(operationPath+"/security", rawSecurity, v.rootObject())
		}
	}
}

func (v *validator) validatePathTemplate(operationPath, path string, pathLevel, operationLevel map[string]bool) {
	for _, match := range pathTemplatePattern.FindAllStringSubmatch(path, -1) {
		name := match[1]
		if !pathLevel["path|"+name] && !operationLevel["path|"+name] {
			v.errorf(operationPath+"/parameters", false, "path template parameter {%s} has no in:path parameter definition", name)
		}
	}
}

func (v *validator) validateParameters(path string, raw any) map[string]bool {
	seen := map[string]bool{}
	list, ok := raw.([]any)
	if !ok {
		v.errorf(path, false, "parameters must be an array")
		return seen
	}
	for index, entry := range list {
		entryPath := path + "/" + strconv.Itoa(index)
		parameter, ok := v.resolveObject(entry)
		if !ok {
			v.errorf(entryPath, false, "parameter must be an object or a local reference")
			continue
		}
		name, _ := parameter["name"].(string)
		location, _ := parameter["in"].(string)
		if strings.TrimSpace(name) == "" {
			v.errorf(entryPath+"/name", false, "parameter name is required")
		}
		if !validParameterIn[location] {
			v.errorf(entryPath+"/in", false, "parameter in must be query, header, path or cookie")
		}
		if location == "path" {
			required, _ := parameter["required"].(bool)
			if !required {
				v.errorf(entryPath+"/required", false, "path parameter %q must set required: true", name)
			}
		}
		key := location + "|" + name
		if name != "" && location != "" {
			if seen[key] {
				v.errorf(entryPath, false, "duplicate parameter %q in %q", name, location)
			}
			seen[key] = true
		}
	}
	return seen
}

func (v *validator) validateResponses(operationPath string, operation map[string]any) {
	raw, ok := operation["responses"]
	if !ok {
		v.errorf(operationPath+"/responses", false, "responses is required")
		return
	}
	responses, ok := raw.(map[string]any)
	if !ok || len(responses) == 0 {
		v.errorf(operationPath+"/responses", false, "responses must be a non-empty object")
		return
	}
	for _, code := range sortedKeys(responses) {
		codePath := operationPath + "/responses/" + escapePointer(code)
		if code != "default" && !responseKeyPattern.MatchString(code) {
			v.errorf(codePath, false, "response key %q must be default or an HTTP status code", code)
		}
		if _, ok := v.resolveObject(responses[code]); !ok {
			v.errorf(codePath, false, "response must be an object or a local reference")
		}
	}
}

func (v *validator) validateOperationMetadata(operationPath string, operation map[string]any) {
	rawID, hasID := operation["operationId"]
	if !hasID {
		v.warningf(operationPath, "operationId is missing")
	} else if id, ok := rawID.(string); !ok || strings.TrimSpace(id) == "" {
		v.errorf(operationPath+"/operationId", false, "operationId must be a non-empty string")
	} else if previous, exists := v.operationIDs[id]; exists {
		v.errorf(operationPath+"/operationId", false, "operationId %q is already used at %s", id, previous)
	} else {
		v.operationIDs[id] = operationPath + "/operationId"
	}
	rawTags, hasTags := operation["tags"]
	if !hasTags {
		v.warningf(operationPath, "operation has no tags")
	} else if tags, ok := rawTags.([]any); !ok {
		v.errorf(operationPath+"/tags", false, "tags must be an array of strings")
	} else {
		for index, tag := range tags {
			if _, ok := tag.(string); !ok {
				v.errorf(operationPath+"/tags/"+strconv.Itoa(index), false, "tag must be a string")
			}
		}
	}
	if _, ok := operation["summary"]; !ok {
		v.warningf(operationPath, "operation summary is missing")
	}
	if _, ok := operation["description"]; !ok {
		v.suggestionf(operationPath, "operation description is missing")
	}
}

func (v *validator) rootObject() map[string]any {
	root, _ := v.doc.root.(map[string]any)
	return root
}

func (v *validator) resolveObject(raw any) (map[string]any, bool) {
	if object, ok := raw.(map[string]any); ok {
		if ref, hasRef := object["$ref"].(string); hasRef && len(object) == 1 {
			if target, ok := v.resolvePointer(ref); ok {
				if resolved, ok := target.(map[string]any); ok {
					return resolved, true
				}
				return nil, false
			}
			return nil, false
		}
		return object, true
	}
	return nil, false
}

func (v *validator) checkReferences() {
	var walk func(any, string)
	walk = func(node any, path string) {
		switch value := node.(type) {
		case map[string]any:
			if rawRef, ok := value["$ref"]; ok {
				ref, ok := rawRef.(string)
				if !ok {
					v.errorf(path+"/$ref", true, "$ref must be a string")
				} else if ref == "#" {
					// Whole-document reference is legal but cannot be expanded.
				} else if !strings.HasPrefix(ref, "#/") {
					v.errorf(path+"/$ref", true, "remote or relative reference %q is not supported", ref)
				} else if _, found := v.resolvePointer(ref); !found {
					v.errorf(path+"/$ref", true, "unresolved reference %q", ref)
				}
			}
			for _, key := range sortedKeys(value) {
				walk(value[key], path+"/"+escapePointer(key))
			}
		case []any:
			for index, child := range value {
				walk(child, path+"/"+strconv.Itoa(index))
			}
		}
	}
	walk(v.doc.root, "")
}

func (v *validator) resolvePointer(ref string) (any, bool) {
	if ref == "#" {
		return v.doc.root, true
	}
	if !strings.HasPrefix(ref, "#/") {
		return nil, false
	}
	current := v.doc.root
	for _, token := range strings.Split(strings.TrimPrefix(ref, "#/"), "/") {
		token = unescapePointer(token)
		switch holder := current.(type) {
		case map[string]any:
			next, ok := holder[token]
			if !ok {
				return nil, false
			}
			current = next
		case []any:
			index, err := strconv.Atoi(token)
			if err != nil || index < 0 || index >= len(holder) {
				return nil, false
			}
			current = holder[index]
		default:
			return nil, false
		}
	}
	return current, true
}

func (v *validator) finish() Validation {
	sort.SliceStable(v.diags, func(i, j int) bool {
		left, right := v.diags[i], v.diags[j]
		if left.Line != right.Line {
			return left.Line < right.Line
		}
		if left.Column != right.Column {
			return left.Column < right.Column
		}
		if left.Path != right.Path {
			return left.Path < right.Path
		}
		if severityRank(left.Severity) != severityRank(right.Severity) {
			return severityRank(left.Severity) < severityRank(right.Severity)
		}
		return left.Message < right.Message
	})
	validation := Validation{Diagnostics: []Diagnostic{}}
	for _, diag := range v.diags {
		switch diag.Severity {
		case "error":
			validation.ErrorCount++
		case "warning":
			validation.WarningCount++
		default:
			validation.SuggestionCount++
		}
	}
	validation.State = "valid"
	if validation.ErrorCount > 0 {
		validation.State = "invalid"
	} else if validation.WarningCount > 0 {
		validation.State = "warning"
	}
	if len(v.diags) > MaxDiagnostics {
		validation.Diagnostics = append(validation.Diagnostics, v.diags[:MaxDiagnostics]...)
	} else {
		validation.Diagnostics = append(validation.Diagnostics, v.diags...)
	}
	return validation
}

func computeStats(root any) *Stats {
	object, ok := root.(map[string]any)
	if !ok {
		return nil
	}
	stats := &Stats{}
	tags := map[string]bool{}
	if rawTags, ok := object["tags"].([]any); ok {
		for _, entry := range rawTags {
			if tag, ok := entry.(map[string]any); ok {
				if name, ok := tag["name"].(string); ok && name != "" {
					tags[name] = true
				}
			}
		}
	}
	countItems := func(raw any) {
		items, ok := raw.(map[string]any)
		if !ok {
			return
		}
		for _, key := range sortedKeys(items) {
			item, ok := items[key].(map[string]any)
			if !ok {
				continue
			}
			for _, method := range httpMethods {
				operation, ok := item[method].(map[string]any)
				if !ok {
					continue
				}
				stats.Operations++
				if rawTags, ok := operation["tags"].([]any); ok {
					for _, tag := range rawTags {
						if name, ok := tag.(string); ok && name != "" {
							tags[name] = true
						}
					}
				}
			}
		}
	}
	countItems(object["paths"])
	countItems(object["webhooks"])
	if components, ok := object["components"].(map[string]any); ok {
		if schemas, ok := components["schemas"].(map[string]any); ok {
			stats.Schemas = len(schemas)
		}
	}
	stats.Tags = len(tags)
	return stats
}

func severityRank(severity string) int {
	switch severity {
	case "error":
		return 0
	case "warning":
		return 1
	default:
		return 2
	}
}

func sortedKeys(mapping map[string]any) []string {
	keys := make([]string, 0, len(mapping))
	for key := range mapping {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func clampRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}
