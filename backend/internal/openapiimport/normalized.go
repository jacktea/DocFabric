package openapiimport

// P6-T004: read-only normalization of one exact stored revision. The contract
// is derived on every read and never persisted, published or indexed.

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

func (e *loadError) Error() string { return e.message }

// Contract normalizes the raw revision document into the frozen read model.
// Syntax-invalid documents cannot be stored, but a structurally unexpected
// document still yields an empty contract instead of failing the read.
func Contract(raw string) (*coreapi.ApiDefinitionContract, error) {
	doc, err := load(raw, detectFormat(raw))
	if err != nil {
		return nil, err
	}
	root := asMap(doc.root)
	contract := &coreapi.ApiDefinitionContract{
		ApiVersion:           rootString(root, "apiVersion"),
		OpenapiVersion:       rootString(root, "openapi"),
		Tags:                 []coreapi.ApiContractTag{},
		Operations:           []coreapi.ApiContractOperation{},
		Schemas:              []coreapi.ApiContractSchema{},
		SecuritySchemes:      []coreapi.ApiContractSecurityScheme{},
		Security:             []coreapi.ApiContractSecurityRequirement{},
		Servers:              []coreapi.ApiContractServer{},
		UnresolvedReferences: []coreapi.ApiContractUnresolvedReference{},
	}
	info := asMap(root["info"])
	if contract.ApiVersion == "" {
		contract.ApiVersion = rootString(info, "version")
	}
	contract.Operations = contractOperations(root, doc)
	contract.Tags = contractTags(root, contract.Operations)
	contract.Schemas = contractSchemas(root, doc)
	contract.SecuritySchemes = contractSecuritySchemes(root)
	contract.Security = securityRequirements(root["security"])
	contract.Servers = contractServers(root["servers"])
	contract.UnresolvedReferences = unresolvedReferences(doc)
	return contract, nil
}

func contractTags(root map[string]any, operations []coreapi.ApiContractOperation) []coreapi.ApiContractTag {
	declared := map[string]coreapi.ApiContractTag{}
	order := []string{}
	for _, raw := range asSlice(root["tags"]) {
		tag := asMap(raw)
		name := rootString(tag, "name")
		if name == "" {
			continue
		}
		if _, seen := declared[name]; !seen {
			order = append(order, name)
		}
		declared[name] = coreapi.ApiContractTag{Name: name, Description: nullableText(rootString(tag, "description"))}
	}
	counts := map[string]int{}
	for _, op := range operations {
		seen := map[string]bool{}
		for _, name := range op.Tags {
			if seen[name] {
				continue
			}
			seen[name] = true
			counts[name]++
		}
	}
	result := []coreapi.ApiContractTag{}
	for _, name := range order {
		tag := declared[name]
		tag.OperationCount = counts[name]
		result = append(result, tag)
		delete(counts, name)
	}
	extra := make([]string, 0, len(counts))
	for name := range counts {
		extra = append(extra, name)
	}
	sort.Strings(extra)
	for _, name := range extra {
		result = append(result, coreapi.ApiContractTag{Name: name, OperationCount: counts[name]})
	}
	return result
}

func contractOperations(root map[string]any, doc *document) []coreapi.ApiContractOperation {
	result := []coreapi.ApiContractOperation{}
	for _, path := range sortedKeys(asMap(root["paths"])) {
		if path == "$ref" || path == "summary" || path == "description" || path == "servers" || path == "parameters" {
			continue
		}
		result = appendContractOperations(result, doc, path, asMap(root["paths"])[path])
	}
	// P6-T002 stats count OpenAPI 3.1 webhooks as operations. The contract keeps
	// the declared webhook key as path because the frozen operation shape has no
	// separate webhook flag; readers label keys that are not URI templates.
	for _, name := range sortedKeys(asMap(root["webhooks"])) {
		result = appendContractOperations(result, doc, name, asMap(root["webhooks"])[name])
	}
	return result
}

func appendContractOperations(result []coreapi.ApiContractOperation, doc *document, path string, raw any) []coreapi.ApiContractOperation {
	item := asMap(resolveMap(doc, raw, ""))
	pathParams := asSlice(item["parameters"])
	for _, method := range httpMethods {
		rawOperation, ok := item[method]
		if !ok {
			continue
		}
		op := asMap(rawOperation)
		if len(op) == 0 {
			continue
		}
		operation := coreapi.ApiContractOperation{
			Method:           strings.ToUpper(method),
			Path:             path,
			OperationId:      nullableText(rootString(op, "operationId")),
			Summary:          nullableText(rootString(op, "summary")),
			Description:      nullableText(rootString(op, "description")),
			Deprecated:       rootBool(op, "deprecated"),
			Tags:             uniqueStrings(stringSlice(op["tags"])),
			Parameters:       contractParameters(doc, pathParams, asSlice(op["parameters"])),
			RequestBody:      contractRequestBody(doc, op["requestBody"]),
			Responses:        contractResponses(doc, op["responses"]),
			Security:         nullable.NewNullNullable[[]coreapi.ApiContractSecurityRequirement](),
			SecurityExplicit: false,
		}
		if value, exists := op["security"]; exists {
			operation.Security = nullable.NewNullableWithValue(securityRequirements(value))
			operation.SecurityExplicit = true
		}
		result = append(result, operation)
	}
	return result
}

func contractParameters(doc *document, pathLevel, operationLevel []any) []coreapi.ApiContractParameter {
	merged := []any{}
	byKey := map[string]int{}
	for _, group := range [][]any{pathLevel, operationLevel} {
		for _, raw := range group {
			param := asMap(resolveMap(doc, raw, ""))
			name, in := rootString(param, "name"), rootString(param, "in")
			if name == "" || in == "" {
				continue
			}
			key := in + "\x00" + name
			if index, ok := byKey[key]; ok {
				merged[index] = raw
				continue
			}
			byKey[key] = len(merged)
			merged = append(merged, raw)
		}
	}
	result := []coreapi.ApiContractParameter{}
	for _, raw := range merged {
		param := asMap(resolveMap(doc, raw, ""))
		in := rootString(param, "in")
		valid := false
		for _, value := range []string{"path", "query", "header", "cookie"} {
			if value == in {
				valid = true
			}
		}
		if !valid {
			continue
		}
		result = append(result, coreapi.ApiContractParameter{
			Name:        rootString(param, "name"),
			In:          coreapi.ApiContractParameterIn(in),
			Required:    rootBool(param, "required"),
			Deprecated:  rootBool(param, "deprecated"),
			Description: nullableText(rootString(param, "description")),
			Schema:      contractTypeRef(doc, param["schema"], nil),
		})
	}
	return result
}

func contractRequestBody(doc *document, raw any) nullable.Nullable[coreapi.ApiContractRequestBody] {
	if raw == nil {
		return nullable.NewNullNullable[coreapi.ApiContractRequestBody]()
	}
	body := asMap(resolveMap(doc, raw, ""))
	if len(body) == 0 {
		return nullable.NewNullNullable[coreapi.ApiContractRequestBody]()
	}
	content := asMap(body["content"])
	types := sortedKeys(content)
	schema := contractTypeRef(doc, contentSchema(doc, content, types), nil)
	return nullable.NewNullableWithValue(coreapi.ApiContractRequestBody{
		Required:     rootBool(body, "required"),
		Description:  nullableText(rootString(body, "description")),
		ContentTypes: types,
		Schema:       schema,
	})
}

func contractResponses(doc *document, raw any) []coreapi.ApiContractResponse {
	responses := asMap(raw)
	result := []coreapi.ApiContractResponse{}
	statuses := make([]string, 0, len(responses))
	for status := range responses {
		statuses = append(statuses, status)
	}
	sort.SliceStable(statuses, func(i, j int) bool {
		left, leftErr := strconv.Atoi(statuses[i])
		right, rightErr := strconv.Atoi(statuses[j])
		if leftErr == nil && rightErr == nil {
			return left < right
		}
		return statuses[i] < statuses[j]
	})
	for _, status := range statuses {
		response := asMap(resolveMap(doc, responses[status], ""))
		content := asMap(response["content"])
		types := sortedKeys(content)
		result = append(result, coreapi.ApiContractResponse{
			Status:       status,
			Description:  nullableText(rootString(response, "description")),
			ContentTypes: types,
			Schema:       contractTypeRef(doc, contentSchema(doc, content, types), nil),
		})
	}
	return result
}

func contentSchema(doc *document, content map[string]any, types []string) any {
	if len(types) == 0 {
		return nil
	}
	media := asMap(resolveMap(doc, content[types[0]], ""))
	return media["schema"]
}

func contractSecuritySchemes(root map[string]any) []coreapi.ApiContractSecurityScheme {
	schemes := asMap(asMap(root["components"])["securitySchemes"])
	result := []coreapi.ApiContractSecurityScheme{}
	for _, name := range sortedKeys(schemes) {
		scheme := asMap(schemes[name])
		kind := rootString(scheme, "type")
		valid := false
		for _, value := range []string{"http", "apiKey", "oauth2", "openIdConnect", "mutualTLS"} {
			if value == kind {
				valid = true
			}
		}
		if !valid {
			kind = "unknown"
		}
		item := coreapi.ApiContractSecurityScheme{
			Name:             name,
			Type:             coreapi.ApiContractSecuritySchemeType(kind),
			Description:      nullableText(rootString(scheme, "description")),
			Deprecated:       rootBool(scheme, "deprecated"),
			Scheme:           nullableText(rootString(scheme, "scheme")),
			BearerFormat:     nullableText(rootString(scheme, "bearerFormat")),
			ParamName:        nullableText(rootString(scheme, "name")),
			OpenIdConnectUrl: nullableText(rootString(scheme, "openIdConnectUrl")),
			Flows:            []coreapi.ApiContractSecurityFlow{},
		}
		if in := rootString(scheme, "in"); in == "query" || in == "header" || in == "cookie" {
			item.In = nullable.NewNullableWithValue(coreapi.ApiContractSecuritySchemeIn(in))
		} else {
			item.In = nullable.NewNullNullable[coreapi.ApiContractSecuritySchemeIn]()
		}
		for _, flowName := range []string{"implicit", "password", "clientCredentials", "authorizationCode"} {
			flow := asMap(asMap(scheme["flows"])[flowName])
			if len(flow) == 0 {
				continue
			}
			scopes := asMap(flow["scopes"])
			entries := []coreapi.ApiContractSecurityScope{}
			for _, scope := range sortedKeys(scopes) {
				entries = append(entries, coreapi.ApiContractSecurityScope{
					Name:        scope,
					Description: nullableText(rootString(scopes, scope)),
				})
			}
			item.Flows = append(item.Flows, coreapi.ApiContractSecurityFlow{
				Name:             coreapi.ApiContractSecurityFlowName(flowName),
				AuthorizationUrl: nullableText(rootString(flow, "authorizationUrl")),
				TokenUrl:         nullableText(rootString(flow, "tokenUrl")),
				RefreshUrl:       nullableText(rootString(flow, "refreshUrl")),
				Scopes:           entries,
			})
		}
		result = append(result, item)
	}
	return result
}

func securityRequirements(raw any) []coreapi.ApiContractSecurityRequirement {
	result := []coreapi.ApiContractSecurityRequirement{}
	for _, entry := range asSlice(raw) {
		requirement := coreapi.ApiContractSecurityRequirement{}
		for name, scopes := range asMap(entry) {
			requirement[name] = stringSlice(scopes)
		}
		result = append(result, requirement)
	}
	return result
}

func contractServers(raw any) []coreapi.ApiContractServer {
	result := []coreapi.ApiContractServer{}
	for _, entry := range asSlice(raw) {
		server := asMap(entry)
		url := rootString(server, "url")
		if url == "" {
			continue
		}
		result = append(result, coreapi.ApiContractServer{Url: url, Description: nullableText(rootString(server, "description"))})
	}
	return result
}

func contractSchemas(root map[string]any, doc *document) []coreapi.ApiContractSchema {
	components := asMap(asMap(root["components"])["schemas"])
	names := sortedKeys(components)
	cyclic := cyclicSchemas(names, components)
	result := []coreapi.ApiContractSchema{}
	for _, name := range names {
		raw := asMap(components[name])
		props := asMap(raw["properties"])
		required := map[string]bool{}
		for _, value := range stringSlice(raw["required"]) {
			required[value] = true
		}
		schema := coreapi.ApiContractSchema{
			Name:        name,
			Type:        typeName(doc, raw),
			Format:      nullableText(rootString(raw, "format")),
			Nullable:    nullableOf(doc, raw),
			Description: nullableText(rootString(raw, "description")),
			Deprecated:  rootBool(raw, "deprecated"),
			Required:    stringSlice(raw["required"]),
			Properties:  []coreapi.ApiContractSchemaProperty{},
			AllOf:       refList(doc, raw["allOf"]),
			OneOf:       refList(doc, raw["oneOf"]),
			AnyOf:       refList(doc, raw["anyOf"]),
			Cycle:       cyclic[name],
		}
		if schema.Required == nil {
			schema.Required = []string{}
		}
		for _, propName := range sortedKeys(props) {
			prop := asMap(props[propName])
			ref := componentRef(prop)
			schema.Properties = append(schema.Properties, coreapi.ApiContractSchemaProperty{
				Name:        propName,
				Type:        typeName(doc, prop),
				Format:      nullableText(rootString(prop, "format")),
				Nullable:    nullableOf(doc, prop),
				Ref:         nullableText(ref),
				Required:    required[propName],
				ReadOnly:    rootBool(prop, "readOnly"),
				Deprecated:  rootBool(prop, "deprecated"),
				Description: nullableText(rootString(prop, "description")),
				Enum:        enumValues(prop["enum"]),
				Constraints: constraintsOf(prop),
				Cycle:       cyclic[componentName(ref)],
			})
		}
		result = append(result, schema)
	}
	return result
}

func contractTypeRef(doc *document, raw any, seen []string) coreapi.ApiContractTypeRef {
	ref := componentRef(asMap(raw))
	if ref != "" {
		for _, visit := range seen {
			if visit == ref {
				// A recursive array/ref chain stops at the already visited model;
				// the reader shows the model name instead of infinitely expanding.
				return coreapi.ApiContractTypeRef{
					Type:     ref,
					Format:   nullable.NewNullNullable[string](),
					Nullable: false,
					Ref:      nullable.NewNullableWithValue("#/components/schemas/" + ref),
					Items:    nullable.NewNullNullable[coreapi.ApiContractTypeRef](),
				}
			}
		}
		seen = append(seen, ref)
	}
	resolved := asMap(raw)
	if ref != "" {
		resolved = asMap(resolveMap(doc, raw, ""))
	}
	typeNameValue, nullableValue := normalizedType(doc, resolved)
	items := nullable.NewNullNullable[coreapi.ApiContractTypeRef]()
	if itemRaw, ok := resolved["items"]; ok {
		item := contractTypeRef(doc, itemRaw, seen)
		items = nullable.NewNullableWithValue(item)
	}
	return coreapi.ApiContractTypeRef{
		Type:     typeNameValue,
		Format:   nullableText(rootString(resolved, "format")),
		Nullable: nullableValue,
		Ref:      nullableText(componentRef(asMap(raw))),
		Items:    items,
	}
}

func typeName(doc *document, schema map[string]any) string {
	name, _ := normalizedType(doc, schema)
	return name
}

func nullableOf(doc *document, schema map[string]any) bool {
	_, value := normalizedType(doc, schema)
	return value
}

func normalizedType(doc *document, schema map[string]any) (string, bool) {
	return normalizedTypeSeen(doc, schema, map[string]bool{})
}

func normalizedTypeSeen(doc *document, schema map[string]any, seen map[string]bool) (string, bool) {
	if schema == nil {
		return "unknown", false
	}
	nullableValue := rootBool(schema, "nullable")
	switch value := schema["type"].(type) {
	case string:
		if value == "null" {
			return "unknown", true
		}
		return value, nullableValue
	case []any:
		parts := []string{}
		for _, entry := range value {
			if text, ok := entry.(string); ok {
				if text == "null" {
					nullableValue = true
					continue
				}
				parts = append(parts, text)
			}
		}
		if len(parts) == 1 {
			return parts[0], nullableValue
		}
		if len(parts) > 1 {
			return strings.Join(parts, " | "), nullableValue
		}
	}
	if ref := componentRef(schema); ref != "" {
		if seen[ref] {
			return "unknown", nullableValue
		}
		seen[ref] = true
		if target, ok := resolveLocalRef(doc, "#/components/schemas/"+ref); ok {
			return normalizedTypeSeen(doc, asMap(target), seen)
		}
		return "unknown", nullableValue
	}
	if len(stringSlice(schema["enum"])) > 0 {
		return "enum", nullableValue
	}
	if _, ok := schema["allOf"]; ok {
		return "object", nullableValue
	}
	if _, ok := schema["oneOf"]; ok {
		return "union", nullableValue
	}
	if _, ok := schema["anyOf"]; ok {
		return "union", nullableValue
	}
	if _, ok := schema["properties"]; ok {
		return "object", nullableValue
	}
	if _, ok := schema["items"]; ok {
		return "array", nullableValue
	}
	return "unknown", nullableValue
}

func constraintsOf(schema map[string]any) coreapi.ApiContractConstraints {
	result := coreapi.ApiContractConstraints{
		MinLength: nullable.NewNullNullable[int](),
		MaxLength: nullable.NewNullNullable[int](),
		Minimum:   nullable.NewNullNullable[float32](),
		Maximum:   nullable.NewNullNullable[float32](),
		Pattern:   nullable.NewNullNullable[string](),
		Default:   nullable.NewNullNullable[string](),
	}
	if value, ok := integerValue(schema["minLength"]); ok {
		result.MinLength = nullable.NewNullableWithValue(value)
	}
	if value, ok := integerValue(schema["maxLength"]); ok {
		result.MaxLength = nullable.NewNullableWithValue(value)
	}
	if value, ok := numberValue(schema["minimum"]); ok {
		result.Minimum = nullable.NewNullableWithValue(value)
	}
	if value, ok := numberValue(schema["maximum"]); ok {
		result.Maximum = nullable.NewNullableWithValue(value)
	}
	if value := rootString(schema, "pattern"); value != "" {
		result.Pattern = nullable.NewNullableWithValue(value)
	}
	if value, exists := schema["default"]; exists && value != nil {
		result.Default = nullable.NewNullableWithValue(clampRunes(fmt.Sprint(value), 1024))
	}
	return result
}

func refList(doc *document, raw any) []string {
	result := []string{}
	for _, entry := range asSlice(raw) {
		if ref := componentRef(asMap(entry)); ref != "" {
			result = append(result, ref)
		}
	}
	return result
}

func componentRef(schema map[string]any) string {
	if schema == nil {
		return ""
	}
	value, _ := schema["$ref"].(string)
	if strings.HasPrefix(value, "#/components/schemas/") {
		return strings.TrimPrefix(value, "#/components/schemas/")
	}
	return ""
}

func componentName(ref string) string {
	if ref == "" {
		return ""
	}
	return strings.TrimPrefix(ref, "#/components/schemas/")
}

// cyclicSchemas marks exactly the component schemas that participate in a
// reference cycle. Merely reaching a cycle elsewhere does not mark a schema.
func cyclicSchemas(names []string, components map[string]any) map[string]bool {
	graph := map[string][]string{}
	for _, name := range names {
		graph[name] = schemaRefs(asMap(components[name]))
	}
	index := 0
	indices := map[string]int{}
	lowlink := map[string]int{}
	onStack := map[string]bool{}
	stack := []string{}
	cyclic := map[string]bool{}
	var visit func(string)
	visit = func(current string) {
		indices[current] = index
		lowlink[current] = index
		index++
		stack = append(stack, current)
		onStack[current] = true
		for _, next := range graph[current] {
			if _, known := indices[next]; !known {
				visit(next)
				if lowlink[next] < lowlink[current] {
					lowlink[current] = lowlink[next]
				}
			} else if onStack[next] && indices[next] < lowlink[current] {
				lowlink[current] = indices[next]
			}
		}
		if lowlink[current] == indices[current] {
			component := []string{}
			for {
				last := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				onStack[last] = false
				component = append(component, last)
				if last == current {
					break
				}
			}
			if len(component) > 1 {
				for _, name := range component {
					cyclic[name] = true
				}
				return
			}
			for _, next := range graph[current] {
				if next == current {
					cyclic[current] = true
				}
			}
		}
	}
	for _, name := range names {
		if _, known := indices[name]; !known {
			visit(name)
		}
	}
	return cyclic
}

func schemaRefs(schema map[string]any) []string {
	result := []string{}
	if ref := componentName(componentRef(schema)); ref != "" {
		result = append(result, ref)
	}
	for _, group := range [][]any{asSlice(schema["allOf"]), asSlice(schema["oneOf"]), asSlice(schema["anyOf"])} {
		for _, entry := range group {
			if ref := componentName(componentRef(asMap(entry))); ref != "" {
				result = append(result, ref)
			}
		}
	}
	for _, prop := range asMap(schema["properties"]) {
		result = append(result, schemaRefs(asMap(prop))...)
	}
	if items := schema["items"]; items != nil {
		result = append(result, schemaRefs(asMap(items))...)
	}
	if additional := asMap(schema["additionalProperties"]); additional != nil {
		result = append(result, schemaRefs(additional)...)
	}
	if not := asMap(schema["not"]); not != nil {
		result = append(result, schemaRefs(not)...)
	}
	return result
}

func resolveMap(doc *document, raw any, path string) any {
	value := asMap(raw)
	if value == nil {
		return raw
	}
	ref, _ := value["$ref"].(string)
	if ref == "" {
		return value
	}
	if target, ok := resolveLocalRef(doc, ref); ok {
		return target
	}
	return value
}

func resolveLocalRef(doc *document, ref string) (any, bool) {
	if !strings.HasPrefix(ref, "#/") {
		return nil, false
	}
	current := doc.root
	for _, token := range strings.Split(strings.TrimPrefix(ref, "#/"), "/") {
		mapping, ok := current.(map[string]any)
		if !ok {
			return nil, false
		}
		next, exists := mapping[unescapePointer(token)]
		if !exists {
			return nil, false
		}
		current = next
	}
	if _, ok := current.(map[string]any); ok {
		return current, true
	}
	if _, ok := current.([]any); ok {
		return current, true
	}
	if current == nil {
		return nil, false
	}
	return current, true
}

func unresolvedReferences(doc *document) []coreapi.ApiContractUnresolvedReference {
	result := []coreapi.ApiContractUnresolvedReference{}
	seen := map[string]bool{}
	var walk func(any, string)
	walk = func(value any, path string) {
		if len(result) >= 200 {
			return
		}
		switch typed := value.(type) {
		case map[string]any:
			if ref, ok := typed["$ref"].(string); ok && ref != "" {
				if _, resolved := resolveLocalRef(doc, ref); !resolved {
					key := path + "\x00" + ref
					if !seen[key] {
						seen[key] = true
						result = append(result, coreapi.ApiContractUnresolvedReference{Path: clampRunes(path, 1024), Ref: clampRunes(ref, 1024)})
					}
				}
			}
			for _, key := range sortedKeys(typed) {
				walk(typed[key], path+"/"+escapePointer(key))
			}
		case []any:
			for index, entry := range typed {
				walk(entry, path+"/"+strconv.Itoa(index))
			}
		}
	}
	walk(doc.root, "#")
	return result
}

func asMap(raw any) map[string]any {
	if value, ok := raw.(map[string]any); ok {
		return value
	}
	return nil
}

func asSlice(raw any) []any {
	if value, ok := raw.([]any); ok {
		return value
	}
	return nil
}

func rootString(mapping map[string]any, key string) string {
	if mapping == nil {
		return ""
	}
	if value, ok := mapping[key].(string); ok {
		return value
	}
	return ""
}

func rootBool(mapping map[string]any, key string) bool {
	if mapping == nil {
		return false
	}
	if value, ok := mapping[key].(bool); ok {
		return value
	}
	return false
}

func stringSlice(raw any) []string {
	result := []string{}
	for _, entry := range asSlice(raw) {
		if text, ok := entry.(string); ok && text != "" {
			result = append(result, text)
		}
	}
	return result
}

func uniqueStrings(values []string) []string {
	result := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, value := range values {
		if seen[value] {
			continue
		}
		seen[value] = true
		result = append(result, value)
	}
	return result
}

func enumValues(raw any) []string {
	result := []string{}
	for _, entry := range asSlice(raw) {
		if entry == nil {
			result = append(result, "null")
			continue
		}
		result = append(result, clampRunes(fmt.Sprint(entry), 512))
	}
	if len(result) > 100 {
		result = result[:100]
	}
	return result
}

func integerValue(raw any) (int, bool) {
	switch value := raw.(type) {
	case int64:
		return int(value), true
	case float64:
		return int(value), true
	}
	return 0, false
}

func numberValue(raw any) (float32, bool) {
	switch value := raw.(type) {
	case int64:
		return float32(value), true
	case float64:
		return float32(value), true
	}
	return 0, false
}

func nullableText(value string) nullable.Nullable[string] {
	if value == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(value)
}
