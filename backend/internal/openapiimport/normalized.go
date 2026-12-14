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

const maxSchemaDepth = 16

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
		ApiVersion:           clampRunes(rootString(root, "apiVersion"), 128),
		OpenapiVersion:       clampRunes(rootString(root, "openapi"), 32),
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
		contract.ApiVersion = clampRunes(rootString(info, "version"), 128)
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
		name := clampRunes(rootString(tag, "name"), 128)
		if name == "" {
			continue
		}
		if _, seen := declared[name]; !seen {
			order = append(order, name)
		}
		declared[name] = coreapi.ApiContractTag{
			Name:        name,
			Description: nullableClampedText(rootString(tag, "description"), 4096),
		}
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
		result = append(result, coreapi.ApiContractTag{
			Name:           name,
			Description:    nullable.NewNullNullable[string](),
			OperationCount: counts[name],
		})
	}
	if len(result) > 200 {
		result = result[:200]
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
	if len(result) > 2000 {
		result = result[:2000]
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
		tags := uniqueStrings(stringSlice(op["tags"]))
		if len(tags) > 50 {
			tags = tags[:50]
		}
		operation := coreapi.ApiContractOperation{
			Method:           strings.ToUpper(method),
			Path:             clampRunes(path, 2048),
			OperationId:      nullableClampedText(rootString(op, "operationId"), 256),
			Summary:          nullableClampedText(rootString(op, "summary"), 1024),
			Description:      nullableClampedText(rootString(op, "description"), 4096),
			Deprecated:       rootBool(op, "deprecated"),
			Tags:             tags,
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
		item := coreapi.ApiContractParameter{
			Name:        clampRunes(rootString(param, "name"), 256),
			In:          coreapi.ApiContractParameterIn(in),
			Required:    rootBool(param, "required"),
			Deprecated:  rootBool(param, "deprecated"),
			Description: nullableClampedText(rootString(param, "description"), 4096),
			Schema:      contractTypeRef(doc, param["schema"], nil),
			Example:     extractPrimaryExample(doc, param),
		}
		result = append(result, item)
		if len(result) >= 200 {
			break
		}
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
	if len(types) > 50 {
		types = types[:50]
	}
	mediaTypes, primarySchema, primaryExample := contractMediaTypes(doc, content, types)
	reqBody := coreapi.ApiContractRequestBody{
		Required:     rootBool(body, "required"),
		Description:  nullableClampedText(rootString(body, "description"), 4096),
		ContentTypes: types,
		Schema:       primarySchema,
		Example:      primaryExample,
	}
	if len(mediaTypes) > 0 {
		reqBody.MediaTypes = &mediaTypes
	}
	return nullable.NewNullableWithValue(reqBody)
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
		if len(types) > 50 {
			types = types[:50]
		}
		mediaTypes, primarySchema, primaryExample := contractMediaTypes(doc, content, types)
		headers := contractResponseHeaders(doc, response["headers"])
		item := coreapi.ApiContractResponse{
			Status:       clampRunes(status, 16),
			Description:  nullableClampedText(rootString(response, "description"), 4096),
			ContentTypes: types,
			Schema:       primarySchema,
			Example:      primaryExample,
		}
		if len(mediaTypes) > 0 {
			item.MediaTypes = &mediaTypes
		}
		if len(headers) > 0 {
			item.Headers = &headers
		}
		result = append(result, item)
		if len(result) >= 200 {
			break
		}
	}
	return result
}

func contractMediaTypes(doc *document, content map[string]any, types []string) ([]coreapi.ApiContractMediaType, coreapi.ApiContractTypeRef, *coreapi.ApiContractExampleValue) {
	if len(types) == 0 {
		return nil, unknownTypeRef(), nil
	}
	mediaTypes := make([]coreapi.ApiContractMediaType, 0, len(types))
	primaryType := preferredMediaType(types)
	primarySchema := unknownTypeRef()
	var primaryExample *coreapi.ApiContractExampleValue
	for _, ct := range types {
		media := asMap(resolveMap(doc, content[ct], ""))
		schemaRef := contractTypeRef(doc, media["schema"], nil)
		mediaExample := extractMediaExample(doc, media)
		namedExamples := extractNamedExamples(doc, media)
		entry := coreapi.ApiContractMediaType{
			ContentType: clampRunes(ct, 256),
			Schema:      schemaRef,
			Example:     mediaExample,
		}
		if len(namedExamples) > 0 {
			entry.Examples = &namedExamples
		}
		mediaTypes = append(mediaTypes, entry)
		if ct == primaryType {
			primarySchema = schemaRef
			primaryExample = firstExamplePtr(mediaExample, namedExamples, schemaRef.Example)
		}
	}
	return mediaTypes, primarySchema, primaryExample
}

func preferredMediaType(types []string) string {
	for _, preferred := range []string{"application/json", "application/problem+json"} {
		for _, ct := range types {
			if ct == preferred {
				return ct
			}
		}
	}
	return types[0]
}

func firstExamplePtr(mediaExample *coreapi.ApiContractExampleValue, named []coreapi.ApiContractNamedExample, schemaExample *coreapi.ApiContractExampleValue) *coreapi.ApiContractExampleValue {
	if mediaExample != nil {
		return mediaExample
	}
	if len(named) > 0 {
		val := named[0].Value
		return &val
	}
	return schemaExample
}

func contractResponseHeaders(doc *document, raw any) []coreapi.ApiContractHeader {
	headersMap := asMap(raw)
	if len(headersMap) == 0 {
		return nil
	}
	names := sortedKeys(headersMap)
	result := make([]coreapi.ApiContractHeader, 0, len(names))
	for _, name := range names {
		hdr := asMap(resolveMap(doc, headersMap[name], ""))
		result = append(result, coreapi.ApiContractHeader{
			Name:        clampRunes(name, 256),
			Required:    rootBool(hdr, "required"),
			Deprecated:  rootBool(hdr, "deprecated"),
			Description: nullableClampedText(rootString(hdr, "description"), 4096),
			Schema:      contractTypeRef(doc, hdr["schema"], nil),
			Example:     extractPrimaryExample(doc, hdr),
		})
		if len(result) >= 100 {
			break
		}
	}
	return result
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
			Name:             clampRunes(name, 256),
			Type:             coreapi.ApiContractSecuritySchemeType(kind),
			Description:      nullableClampedText(rootString(scheme, "description"), 4096),
			Deprecated:       rootBool(scheme, "deprecated"),
			Scheme:           nullableClampedText(rootString(scheme, "scheme"), 64),
			BearerFormat:     nullableClampedText(rootString(scheme, "bearerFormat"), 64),
			ParamName:        nullableClampedText(rootString(scheme, "name"), 256),
			OpenIdConnectUrl: nullableClampedText(rootString(scheme, "openIdConnectUrl"), 1024),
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
					Name:        clampRunes(scope, 256),
					Description: nullableClampedText(rootString(scopes, scope), 4096),
				})
				if len(entries) >= 200 {
					break
				}
			}
			item.Flows = append(item.Flows, coreapi.ApiContractSecurityFlow{
				Name:             coreapi.ApiContractSecurityFlowName(flowName),
				AuthorizationUrl: nullableClampedText(rootString(flow, "authorizationUrl"), 1024),
				TokenUrl:         nullableClampedText(rootString(flow, "tokenUrl"), 1024),
				RefreshUrl:       nullableClampedText(rootString(flow, "refreshUrl"), 1024),
				Scopes:           entries,
			})
		}
		result = append(result, item)
		if len(result) >= 200 {
			break
		}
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
		if len(result) >= 50 {
			break
		}
	}
	return result
}

func contractServers(raw any) []coreapi.ApiContractServer {
	result := []coreapi.ApiContractServer{}
	for _, entry := range asSlice(raw) {
		server := asMap(entry)
		url := clampRunes(rootString(server, "url"), 1024)
		if url == "" {
			continue
		}
		result = append(result, coreapi.ApiContractServer{
			Url:         url,
			Description: nullableClampedText(rootString(server, "description"), 2048),
		})
		if len(result) >= 100 {
			break
		}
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
		allOfRefs := refList(raw["allOf"])
		oneOfRefs := refList(raw["oneOf"])
		anyOfRefs := refList(raw["anyOf"])

		resolved := resolveSchemaNode(doc, raw, []string{name}, 0, true, cyclic)

		requiredList := collectMergedRequired(doc, raw)
		props := collectObjectProperties(doc, raw, requiredList, []string{name}, 0, cyclic)

		schema := coreapi.ApiContractSchema{
			Name:                 clampRunes(name, 256),
			Type:                 resolved.Type,
			Format:               resolved.Format,
			Nullable:             resolved.Nullable,
			Description:          resolved.Description,
			Deprecated:           rootBool(raw, "deprecated"),
			Required:             requiredList,
			Properties:           props,
			AllOf:                allOfRefs,
			OneOf:                oneOfRefs,
			AnyOf:                anyOfRefs,
			Cycle:                cyclic[name],
			Constraints:          resolved.Constraints,
			Items:                resolved.Items,
			AdditionalProperties: resolved.AdditionalProperties,
			VariantKind:          resolved.VariantKind,
			Variants:             resolved.Variants,
			Example:              resolved.Example,
		}
		if resolved.Enum != nil {
			enumCopy := *resolved.Enum
			schema.Enum = &enumCopy
		}
		result = append(result, schema)
		if len(result) >= 2000 {
			break
		}
	}
	return result
}

func collectMergedRequired(doc *document, raw map[string]any) []string {
	seen := map[string]bool{}
	out := []string{}
	add := func(list []string) {
		for _, item := range list {
			clamped := clampRunes(item, 256)
			if clamped == "" || seen[clamped] {
				continue
			}
			seen[clamped] = true
			out = append(out, clamped)
			if len(out) >= 200 {
				return
			}
		}
	}
	// Inline allOf object branches contribute required fields too, while
	// direct required[] preserves declared precedence.
	for _, branch := range asSlice(raw["allOf"]) {
		bm := asMap(branch)
		if bm == nil || componentRef(bm) != "" {
			continue
		}
		add(stringSlice(bm["required"]))
	}
	add(stringSlice(raw["required"]))
	return out
}

func collectObjectProperties(
	doc *document,
	raw map[string]any,
	requiredList []string,
	seen []string,
	depth int,
	cyclic map[string]bool,
) []coreapi.ApiContractSchemaProperty {
	required := map[string]bool{}
	for _, value := range requiredList {
		required[value] = true
	}
	mergedProps := map[string]map[string]any{}
	// Merge inline allOf object branches first so direct properties override them.
	for _, branch := range asSlice(raw["allOf"]) {
		bm := asMap(branch)
		if bm == nil || componentRef(bm) != "" {
			continue
		}
		for propName, propVal := range asMap(bm["properties"]) {
			if propMap := asMap(propVal); propMap != nil {
				mergedProps[propName] = propMap
			}
		}
	}
	for propName, propVal := range asMap(raw["properties"]) {
		if propMap := asMap(propVal); propMap != nil {
			mergedProps[propName] = propMap
		} else {
			mergedProps[propName] = map[string]any{}
		}
	}

	propNames := make([]string, 0, len(mergedProps))
	for propName := range mergedProps {
		propNames = append(propNames, propName)
	}
	sort.Strings(propNames)

	result := make([]coreapi.ApiContractSchemaProperty, 0, len(propNames))
	for _, propName := range propNames {
		propMap := mergedProps[propName]
		result = append(result, buildSchemaProperty(doc, propName, propMap, required[propName], seen, depth, cyclic))
		if len(result) >= 500 {
			break
		}
	}
	return result
}

func buildSchemaProperty(
	doc *document,
	propName string,
	propMap map[string]any,
	isRequired bool,
	seen []string,
	depth int,
	cyclic map[string]bool,
) coreapi.ApiContractSchemaProperty {
	resolved := resolveSchemaNode(doc, propMap, seen, depth+1, false, cyclic)
	constraints := emptyConstraints()
	if resolved.Constraints != nil {
		constraints = *resolved.Constraints
	}
	enumVals := []string{}
	if resolved.Enum != nil {
		enumVals = *resolved.Enum
	}
	var refName string
	if v, err := resolved.Ref.Get(); err == nil {
		refName = v
	}
	isCycle := false
	if cyclic != nil && refName != "" {
		isCycle = cyclic[componentName(refName)]
	}
	prop := coreapi.ApiContractSchemaProperty{
		Name:                 clampRunes(propName, 256),
		Type:                 resolved.Type,
		Format:               resolved.Format,
		Nullable:             resolved.Nullable,
		Ref:                  resolved.Ref,
		Required:             isRequired,
		ReadOnly:             resolved.readOnly,
		Deprecated:           resolved.deprecated,
		Description:          resolved.Description,
		Enum:                 enumVals,
		Constraints:          constraints,
		Cycle:                isCycle,
		Items:                resolved.Items,
		AdditionalProperties: resolved.AdditionalProperties,
		Properties:           resolved.Properties,
		VariantKind:          resolved.VariantKind,
		Variants:             resolved.Variants,
		Example:              resolved.Example,
	}
	if resolved.writeOnly {
		w := true
		prop.WriteOnly = &w
	}
	return prop
}

type resolvedNode struct {
	coreapi.ApiContractTypeRef
	readOnly   bool
	writeOnly  bool
	deprecated bool
}

func unknownTypeRef() coreapi.ApiContractTypeRef {
	return coreapi.ApiContractTypeRef{
		Type:     "unknown",
		Format:   nullable.NewNullNullable[string](),
		Nullable: false,
		Ref:      nullable.NewNullNullable[string](),
		Items:    nullable.NewNullNullable[coreapi.ApiContractTypeRef](),
	}
}

func contractTypeRef(doc *document, raw any, seen []string) coreapi.ApiContractTypeRef {
	return resolveSchemaNode(doc, raw, seen, 0, true, nil).ApiContractTypeRef
}

// resolveSchemaNode normalizes any JSON Schema node (property, parameter schema,
// media schema, items, variant branch, or top-level schema) while penetrating
// local $refs, unwrapping 3.1 anyOf/oneOf + null into nullable=true, and
// preserving inline object properties, items, additionalProperties, enums,
// constraints, variants and native examples.
func resolveSchemaNode(
	doc *document,
	raw any,
	seen []string,
	depth int,
	allowInlineProps bool,
	cyclic map[string]bool,
) resolvedNode {
	if depth > maxSchemaDepth {
		return resolvedNode{ApiContractTypeRef: unknownTypeRef()}
	}
	m := asMap(raw)
	if m == nil {
		return resolvedNode{ApiContractTypeRef: unknownTypeRef()}
	}

	rawRef, _ := m["$ref"].(string)
	compRef := componentRef(m)
	if rawRef != "" {
		return resolveRefNode(doc, m, rawRef, compRef, seen, depth, allowInlineProps, cyclic)
	}

	explicitNullable := rootBool(m, "nullable")
	baseType, typeListParts, typeHasNull := parseTypeKeyword(m["type"])
	if typeHasNull {
		explicitNullable = true
	}

	// Unwrap or preserve oneOf / anyOf (filtering OpenAPI 3.1 {type: "null"}).
	for _, kind := range []string{"oneOf", "anyOf"} {
		if branches, exists := m[kind]; exists {
			nonNull, hasNull := partitionNullBranches(doc, asSlice(branches), seen)
			if hasNull {
				explicitNullable = true
			}
			if len(nonNull) == 0 {
				node := buildOverlayNode(doc, m, "unknown", explicitNullable, seen, depth, allowInlineProps, cyclic)
				return node
			}
			if len(nonNull) == 1 {
				inner := resolveSchemaNode(doc, nonNull[0], seen, depth+1, allowInlineProps, cyclic)
				return applyOuterOverlay(doc, m, inner, explicitNullable, allowInlineProps, seen, depth, cyclic)
			}
			// Multiple non-null branches: preserve union + variants.
			variants := make([]coreapi.ApiContractTypeRef, 0, len(nonNull))
			for _, branch := range nonNull {
				branchNode := resolveSchemaNode(doc, branch, seen, depth+1, true, cyclic)
				variants = append(variants, branchNode.ApiContractTypeRef)
				if len(variants) >= 100 {
					break
				}
			}
			nodeType := baseType
			if nodeType == "" {
				nodeType = "union"
			}
			node := buildOverlayNode(doc, m, nodeType, explicitNullable, seen, depth, allowInlineProps, cyclic)
			node.VariantKind = nullable.NewNullableWithValue(coreapi.ApiContractVariantKind(kind))
			node.Variants = &variants
			return node
		}
	}

	// Handle allOf (unwrap single-element wrapper when no sibling structure exists,
	// otherwise preserve allOf variants + merged inline properties).
	if allOfRaw, exists := m["allOf"]; exists {
		entries := asSlice(allOfRaw)
		hasSiblingStructure := m["properties"] != nil || m["items"] != nil || m["additionalProperties"] != nil
		if len(entries) == 1 && !hasSiblingStructure {
			inner := resolveSchemaNode(doc, entries[0], seen, depth+1, allowInlineProps, cyclic)
			return applyOuterOverlay(doc, m, inner, explicitNullable, allowInlineProps, seen, depth, cyclic)
		}
		variants := make([]coreapi.ApiContractTypeRef, 0, len(entries))
		for _, entry := range entries {
			branchNode := resolveSchemaNode(doc, entry, seen, depth+1, true, cyclic)
			variants = append(variants, branchNode.ApiContractTypeRef)
			if len(variants) >= 100 {
				break
			}
		}
		nodeType := baseType
		if nodeType == "" {
			nodeType = inferAllOfType(variants)
		}
		node := buildOverlayNode(doc, m, nodeType, explicitNullable, seen, depth, allowInlineProps, cyclic)
		node.VariantKind = nullable.NewNullableWithValue(coreapi.ApiContractVariantKindAllOf)
		if len(variants) > 0 {
			node.Variants = &variants
		}
		return node
	}

	nodeType := baseType
	if nodeType == "" {
		nodeType = inferScalarOrStructuralType(m)
	}
	node := buildOverlayNode(doc, m, nodeType, explicitNullable, seen, depth, allowInlineProps, cyclic)
	if len(typeListParts) > 1 && node.Variants == nil {
		variants := make([]coreapi.ApiContractTypeRef, 0, len(typeListParts))
		for _, part := range typeListParts {
			v := unknownTypeRef()
			v.Type = clampRunes(part, 64)
			variants = append(variants, v)
		}
		node.VariantKind = nullable.NewNullableWithValue(coreapi.ApiContractVariantKindAnyOf)
		node.Variants = &variants
	}
	return node
}

func resolveRefNode(
	doc *document,
	m map[string]any,
	rawRef string,
	compRef string,
	seen []string,
	depth int,
	allowInlineProps bool,
	cyclic map[string]bool,
) resolvedNode {
	// Stop structural recursion on cyclic component references while still
	// resolving shallow scalar metadata (type, format, constraints).
	isSeen := false
	if compRef != "" {
		for _, visited := range seen {
			if visited == compRef {
				isSeen = true
				break
			}
		}
	}

	target, resolved := resolveLocalRef(doc, rawRef)
	targetMap := asMap(target)
	if !resolved || targetMap == nil {
		node := buildOverlayNode(doc, m, "unknown", rootBool(m, "nullable"), seen, depth, false, cyclic)
		node.Ref = nullableClampedText(compRef, 1024)
		return node
	}

	_, _, typeHasNull := parseTypeKeyword(m["type"])
	outerNullable := rootBool(m, "nullable") || typeHasNull

	if isSeen {
		shallowType, shallowNullable := normalizedType(doc, targetMap)
		if outerNullable {
			shallowNullable = true
		}
		node := buildOverlayNode(doc, m, shallowType, shallowNullable, seen, depth, false, cyclic)
		if format, err := node.Format.Get(); err != nil || format == "" {
			node.Format = nullableClampedText(rootString(targetMap, "format"), 64)
		}
		if desc, err := node.Description.Get(); err != nil || desc == "" {
			node.Description = nullableClampedText(rootString(targetMap, "description"), 4096)
		}
		node.Ref = nullableClampedText(compRef, 1024)
		node.readOnly = node.readOnly || rootBool(targetMap, "readOnly")
		node.writeOnly = node.writeOnly || rootBool(targetMap, "writeOnly")
		node.deprecated = node.deprecated || rootBool(targetMap, "deprecated")
		return node
	}

	nextSeen := seen
	if compRef != "" {
		nextSeen = append(append([]string(nil), seen...), compRef)
	}
	// Do not duplicate a named object component's properties onto every property
	// or parameter referencing it; readers resolve properties via contract.Schemas.
	targetAllowProps := allowInlineProps && compRef == ""
	inner := resolveSchemaNode(doc, targetMap, nextSeen, depth+1, targetAllowProps, cyclic)
	out := applyOuterOverlay(doc, m, inner, outerNullable, allowInlineProps, seen, depth, cyclic)
	if compRef != "" {
		out.Ref = nullableClampedText(compRef, 1024)
		if out.Type == "object" {
			out.Properties = nil
			out.Required = nil
		}
	}
	return out
}

func buildOverlayNode(
	doc *document,
	m map[string]any,
	nodeType string,
	isNullable bool,
	seen []string,
	depth int,
	allowInlineProps bool,
	cyclic map[string]bool,
) resolvedNode {
	if nodeType == "" {
		nodeType = "unknown"
	}
	ref := coreapi.ApiContractTypeRef{
		Type:     clampRunes(nodeType, 64),
		Format:   nullableClampedText(rootString(m, "format"), 64),
		Nullable: isNullable,
		Ref:      nullable.NewNullNullable[string](),
		Items:    nullable.NewNullNullable[coreapi.ApiContractTypeRef](),
	}
	if desc := rootString(m, "description"); desc != "" {
		ref.Description = nullableClampedText(desc, 4096)
	}
	if vals := enumValues(m["enum"]); len(vals) > 0 {
		ref.Enum = &vals
	}
	if c, hasC := constraintsOfSchema(m); hasC {
		ref.Constraints = &c
	}
	if itemMap := asMap(m["items"]); itemMap != nil {
		itemNode := resolveSchemaNode(doc, itemMap, seen, depth+1, true, cyclic)
		ref.Items = nullable.NewNullableWithValue(itemNode.ApiContractTypeRef)
	}
	if ap := additionalPropertiesRef(doc, m["additionalProperties"], seen, depth, cyclic); ap != nil {
		ref.AdditionalProperties = nullable.NewNullableWithValue(*ap)
	}
	if ex := extractSchemaExample(m); ex != nil {
		ref.Example = ex
	}
	if allowInlineProps {
		reqList := collectMergedRequired(doc, m)
		props := collectObjectProperties(doc, m, reqList, seen, depth, cyclic)
		if len(reqList) > 0 {
			ref.Required = &reqList
		}
		if len(props) > 0 {
			ref.Properties = &props
		}
	}
	return resolvedNode{
		ApiContractTypeRef: ref,
		readOnly:           rootBool(m, "readOnly"),
		writeOnly:          rootBool(m, "writeOnly"),
		deprecated:         rootBool(m, "deprecated"),
	}
}

func applyOuterOverlay(
	doc *document,
	m map[string]any,
	inner resolvedNode,
	outerNullable bool,
	allowInlineProps bool,
	seen []string,
	depth int,
	cyclic map[string]bool,
) resolvedNode {
	out := inner
	if outerNullable {
		out.Nullable = true
	}
	if f := rootString(m, "format"); f != "" {
		out.Format = nullableClampedText(f, 64)
	}
	if desc := rootString(m, "description"); desc != "" {
		out.Description = nullableClampedText(desc, 4096)
	}
	if vals := enumValues(m["enum"]); len(vals) > 0 {
		out.Enum = &vals
	}
	if outerC, hasOuter := constraintsOfSchema(m); hasOuter {
		if out.Constraints != nil {
			merged := mergeConstraints(*out.Constraints, outerC)
			out.Constraints = &merged
		} else {
			out.Constraints = &outerC
		}
	}
	if ex := extractSchemaExample(m); ex != nil {
		out.Example = ex
	}
	if itemMap := asMap(m["items"]); itemMap != nil {
		itemNode := resolveSchemaNode(doc, itemMap, seen, depth+1, true, cyclic)
		out.Items = nullable.NewNullableWithValue(itemNode.ApiContractTypeRef)
	}
	if ap := additionalPropertiesRef(doc, m["additionalProperties"], seen, depth, cyclic); ap != nil {
		out.AdditionalProperties = nullable.NewNullableWithValue(*ap)
	}
	if allowInlineProps {
		if propsMap := asMap(m["properties"]); len(propsMap) > 0 {
			reqList := collectMergedRequired(doc, m)
			props := collectObjectProperties(doc, m, reqList, seen, depth, cyclic)
			if len(reqList) > 0 {
				out.Required = &reqList
			}
			if len(props) > 0 {
				out.Properties = &props
			}
		}
	}
	out.readOnly = out.readOnly || rootBool(m, "readOnly")
	out.writeOnly = out.writeOnly || rootBool(m, "writeOnly")
	out.deprecated = out.deprecated || rootBool(m, "deprecated")
	return out
}

func additionalPropertiesRef(
	doc *document,
	raw any,
	seen []string,
	depth int,
	cyclic map[string]bool,
) *coreapi.ApiContractTypeRef {
	if raw == nil {
		return nil
	}
	if allowed, ok := raw.(bool); ok {
		if !allowed {
			return nil
		}
		anyRef := unknownTypeRef()
		anyRef.Type = "any"
		return &anyRef
	}
	if apMap := asMap(raw); apMap != nil {
		node := resolveSchemaNode(doc, apMap, seen, depth+1, true, cyclic)
		return &node.ApiContractTypeRef
	}
	return nil
}

func parseTypeKeyword(raw any) (primary string, parts []string, hasNull bool) {
	switch value := raw.(type) {
	case string:
		if value == "null" {
			return "unknown", nil, true
		}
		return value, nil, false
	case []any:
		for _, entry := range value {
			if text, ok := entry.(string); ok {
				if text == "null" {
					hasNull = true
					continue
				}
				if text != "" {
					parts = append(parts, text)
				}
			}
		}
		if len(parts) == 1 {
			return parts[0], parts, hasNull
		}
		if len(parts) > 1 {
			return strings.Join(parts, " | "), parts, hasNull
		}
		if hasNull {
			return "unknown", nil, true
		}
	}
	return "", nil, false
}

func inferScalarOrStructuralType(m map[string]any) string {
	if len(stringSlice(m["enum"])) > 0 || len(asSlice(m["enum"])) > 0 {
		return "enum"
	}
	if c, exists := m["const"]; exists {
		switch c.(type) {
		case string:
			return "string"
		case bool:
			return "boolean"
		case int64:
			return "integer"
		case float64:
			return "number"
		}
	}
	if _, ok := m["properties"]; ok {
		return "object"
	}
	if _, ok := m["additionalProperties"]; ok {
		return "object"
	}
	if _, ok := m["items"]; ok {
		return "array"
	}
	return "unknown"
}

func inferAllOfType(variants []coreapi.ApiContractTypeRef) string {
	if len(variants) == 0 {
		return "object"
	}
	for _, v := range variants {
		if v.Type == "object" || (v.Properties != nil && len(*v.Properties) > 0) {
			return "object"
		}
	}
	first := variants[0].Type
	if first == "" {
		return "object"
	}
	for _, v := range variants[1:] {
		if v.Type != first {
			return "object"
		}
	}
	return first
}

func partitionNullBranches(doc *document, branches []any, seen []string) ([]any, bool) {
	nonNull := make([]any, 0, len(branches))
	hasNull := false
	for _, entry := range branches {
		if isNullBranch(doc, entry, seen) {
			hasNull = true
			continue
		}
		nonNull = append(nonNull, entry)
	}
	return nonNull, hasNull
}

func isNullBranch(doc *document, raw any, seen []string) bool {
	m := asMap(raw)
	if m == nil {
		return false
	}
	if t, ok := m["type"].(string); ok && t == "null" {
		return true
	}
	if list, ok := m["type"].([]any); ok && len(list) == 1 {
		if t, ok := list[0].(string); ok && t == "null" {
			return true
		}
	}
	if enumList := asSlice(m["enum"]); len(enumList) == 1 && enumList[0] == nil {
		return true
	}
	if c, exists := m["const"]; exists && c == nil {
		return true
	}
	if comp := componentRef(m); comp != "" {
		for _, v := range seen {
			if v == comp {
				return false
			}
		}
		if target, ok := resolveLocalRef(doc, "#/components/schemas/"+comp); ok {
			return isNullBranch(doc, target, append(append([]string(nil), seen...), comp))
		}
	}
	return false
}

func normalizedType(doc *document, schema map[string]any) (string, bool) {
	return normalizedTypeSeen(doc, schema, map[string]bool{})
}

func normalizedTypeSeen(doc *document, schema map[string]any, seen map[string]bool) (string, bool) {
	if schema == nil {
		return "unknown", false
	}
	nullableValue := rootBool(schema, "nullable")
	baseType, _, typeHasNull := parseTypeKeyword(schema["type"])
	if typeHasNull {
		nullableValue = true
	}
	if baseType != "" {
		return baseType, nullableValue
	}
	if ref := componentRef(schema); ref != "" {
		if seen[ref] {
			return "unknown", nullableValue
		}
		seen[ref] = true
		if target, ok := resolveLocalRef(doc, "#/components/schemas/"+ref); ok {
			t, n := normalizedTypeSeen(doc, asMap(target), seen)
			return t, n || nullableValue
		}
		return "unknown", nullableValue
	}
	for _, kind := range []string{"oneOf", "anyOf"} {
		if branches, ok := schema[kind]; ok {
			nonNull, hasNull := partitionNullBranches(doc, asSlice(branches), nil)
			if hasNull {
				nullableValue = true
			}
			if len(nonNull) == 0 {
				return "unknown", true
			}
			if len(nonNull) == 1 {
				t, n := normalizedTypeSeen(doc, asMap(nonNull[0]), seen)
				return t, n || nullableValue
			}
			return "union", nullableValue
		}
	}
	if _, ok := schema["allOf"]; ok {
		return "object", nullableValue
	}
	return inferScalarOrStructuralType(schema), nullableValue
}

func emptyConstraints() coreapi.ApiContractConstraints {
	return coreapi.ApiContractConstraints{
		MinLength: nullable.NewNullNullable[int](),
		MaxLength: nullable.NewNullNullable[int](),
		Minimum:   nullable.NewNullNullable[float32](),
		Maximum:   nullable.NewNullNullable[float32](),
		Pattern:   nullable.NewNullNullable[string](),
		Default:   nullable.NewNullNullable[string](),
	}
}

func constraintsOfSchema(schema map[string]any) (coreapi.ApiContractConstraints, bool) {
	result := emptyConstraints()
	hasAny := false
	if value, ok := integerValue(schema["minLength"]); ok && value >= 0 {
		result.MinLength = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value, ok := integerValue(schema["maxLength"]); ok && value >= 0 {
		result.MaxLength = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value, ok := numberValue(schema["minimum"]); ok {
		result.Minimum = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value, ok := numberValue(schema["maximum"]); ok {
		result.Maximum = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value := rootString(schema, "pattern"); value != "" {
		result.Pattern = nullable.NewNullableWithValue(clampRunes(value, 1024))
		hasAny = true
	}
	if value, exists := schema["default"]; exists && value != nil {
		result.Default = nullable.NewNullableWithValue(clampRunes(fmt.Sprint(value), 1024))
		hasAny = true
	}
	if value, ok := integerValue(schema["minItems"]); ok && value >= 0 {
		result.MinItems = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value, ok := integerValue(schema["maxItems"]); ok && value >= 0 {
		result.MaxItems = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value, ok := schema["uniqueItems"].(bool); ok {
		result.UniqueItems = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value, ok := numberValue(schema["exclusiveMinimum"]); ok {
		result.ExclusiveMinimum = nullable.NewNullableWithValue(value)
		hasAny = true
	} else if excl, ok := schema["exclusiveMinimum"].(bool); ok && excl {
		if minVal, err := result.Minimum.Get(); err == nil {
			result.ExclusiveMinimum = nullable.NewNullableWithValue(minVal)
			hasAny = true
		}
	}
	if value, ok := numberValue(schema["exclusiveMaximum"]); ok {
		result.ExclusiveMaximum = nullable.NewNullableWithValue(value)
		hasAny = true
	} else if excl, ok := schema["exclusiveMaximum"].(bool); ok && excl {
		if maxVal, err := result.Maximum.Get(); err == nil {
			result.ExclusiveMaximum = nullable.NewNullableWithValue(maxVal)
			hasAny = true
		}
	}
	if value, ok := numberValue(schema["multipleOf"]); ok {
		result.MultipleOf = nullable.NewNullableWithValue(value)
		hasAny = true
	}
	if value, exists := schema["const"]; exists {
		if value == nil {
			result.Const = nullable.NewNullableWithValue("null")
		} else {
			result.Const = nullable.NewNullableWithValue(clampRunes(fmt.Sprint(value), 1024))
		}
		hasAny = true
	}
	return result, hasAny
}

func mergeConstraints(base, override coreapi.ApiContractConstraints) coreapi.ApiContractConstraints {
	out := base
	if v, err := override.MinLength.Get(); err == nil {
		out.MinLength = nullable.NewNullableWithValue(v)
	}
	if v, err := override.MaxLength.Get(); err == nil {
		out.MaxLength = nullable.NewNullableWithValue(v)
	}
	if v, err := override.Minimum.Get(); err == nil {
		out.Minimum = nullable.NewNullableWithValue(v)
	}
	if v, err := override.Maximum.Get(); err == nil {
		out.Maximum = nullable.NewNullableWithValue(v)
	}
	if v, err := override.Pattern.Get(); err == nil {
		out.Pattern = nullable.NewNullableWithValue(v)
	}
	if v, err := override.Default.Get(); err == nil {
		out.Default = nullable.NewNullableWithValue(v)
	}
	if v, err := override.MinItems.Get(); err == nil {
		out.MinItems = nullable.NewNullableWithValue(v)
	}
	if v, err := override.MaxItems.Get(); err == nil {
		out.MaxItems = nullable.NewNullableWithValue(v)
	}
	if v, err := override.UniqueItems.Get(); err == nil {
		out.UniqueItems = nullable.NewNullableWithValue(v)
	}
	if v, err := override.ExclusiveMinimum.Get(); err == nil {
		out.ExclusiveMinimum = nullable.NewNullableWithValue(v)
	}
	if v, err := override.ExclusiveMaximum.Get(); err == nil {
		out.ExclusiveMaximum = nullable.NewNullableWithValue(v)
	}
	if v, err := override.MultipleOf.Get(); err == nil {
		out.MultipleOf = nullable.NewNullableWithValue(v)
	}
	if v, err := override.Const.Get(); err == nil {
		out.Const = nullable.NewNullableWithValue(v)
	}
	return out
}

func extractSchemaExample(schema map[string]any) *coreapi.ApiContractExampleValue {
	if schema == nil {
		return nil
	}
	if val, exists := schema["example"]; exists {
		ex := coreapi.ApiContractExampleValue(val)
		return &ex
	}
	if list := asSlice(schema["examples"]); len(list) > 0 {
		ex := coreapi.ApiContractExampleValue(list[0])
		return &ex
	}
	return nil
}

func extractMediaExample(doc *document, media map[string]any) *coreapi.ApiContractExampleValue {
	if media == nil {
		return nil
	}
	if val, exists := media["example"]; exists {
		ex := coreapi.ApiContractExampleValue(val)
		return &ex
	}
	return nil
}

func extractNamedExamples(doc *document, mapping map[string]any) []coreapi.ApiContractNamedExample {
	rawMap := asMap(mapping["examples"])
	if len(rawMap) == 0 {
		return nil
	}
	names := sortedKeys(rawMap)
	out := make([]coreapi.ApiContractNamedExample, 0, len(names))
	for _, name := range names {
		exMap := asMap(resolveMap(doc, rawMap[name], ""))
		if exMap == nil {
			continue
		}
		val, hasVal := exMap["value"]
		if !hasVal {
			continue
		}
		entry := coreapi.ApiContractNamedExample{
			Name:  clampRunes(name, 128),
			Value: coreapi.ApiContractExampleValue(val),
		}
		if summary := rootString(exMap, "summary"); summary != "" {
			entry.Summary = nullableClampedText(summary, 1024)
		}
		if desc := rootString(exMap, "description"); desc != "" {
			entry.Description = nullableClampedText(desc, 4096)
		}
		out = append(out, entry)
		if len(out) >= 50 {
			break
		}
	}
	return out
}

func extractPrimaryExample(doc *document, mapping map[string]any) *coreapi.ApiContractExampleValue {
	if mapping == nil {
		return nil
	}
	if val, exists := mapping["example"]; exists {
		ex := coreapi.ApiContractExampleValue(val)
		return &ex
	}
	if named := extractNamedExamples(doc, mapping); len(named) > 0 {
		val := named[0].Value
		return &val
	}
	return nil
}

func refList(raw any) []string {
	result := []string{}
	for _, entry := range asSlice(raw) {
		if ref := componentRef(asMap(entry)); ref != "" {
			result = append(result, clampRunes(ref, 1024))
		}
		if len(result) >= 100 {
			break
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
	if schema == nil {
		return nil
	}
	result := []string{}
	if ref := componentName(componentRef(schema)); ref != "" {
		result = append(result, ref)
	}
	for _, group := range [][]any{asSlice(schema["allOf"]), asSlice(schema["oneOf"]), asSlice(schema["anyOf"])} {
		for _, entry := range group {
			result = append(result, schemaRefs(asMap(entry))...)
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

func resolveMap(doc *document, raw any, _ string) any {
	current := raw
	for depth := 0; depth < maxSchemaDepth; depth++ {
		value := asMap(current)
		if value == nil {
			return current
		}
		ref, _ := value["$ref"].(string)
		if ref == "" {
			return value
		}
		target, ok := resolveLocalRef(doc, ref)
		if !ok {
			return value
		}
		current = target
	}
	return current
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
						result = append(result, coreapi.ApiContractUnresolvedReference{
							Path: clampRunes(path, 1024),
							Ref:  clampRunes(ref, 1024),
						})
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
		if len(result) >= 100 {
			break
		}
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

func nullableClampedText(value string, maxRunes int) nullable.Nullable[string] {
	if value == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(clampRunes(value, maxRunes))
}
