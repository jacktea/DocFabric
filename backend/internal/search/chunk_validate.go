package search

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

const (
	// AdminChunkConsumer identifies the admin chunk projection consumer in ai_chunk_projection_inbox.
	AdminChunkConsumer = "admin-chunk-projection-v1"
	// ReaderChunkConsumer identifies the reader chunk projection consumer in ai_chunk_projection_inbox.
	ReaderChunkConsumer = "reader-chunk-projection-v1"
	// AdminChunkIndexUID is the isolated admin chunk index fixed by manifest.json.
	AdminChunkIndexUID = "docfabric_admin_chunks_v1"
	// ReaderChunkIndexUID is the isolated reader chunk index fixed by manifest.json.
	ReaderChunkIndexUID = "docfabric_reader_chunks_v1"
)

// SupportedChunkDimensions lists the contracted userProvided vector dimensions.
var SupportedChunkDimensions = []int{384, 512, 768, 1024, 1536, 3072}

var supportedChunkDimSet = map[int]bool{
	384:  true,
	512:  true,
	768:  true,
	1024: true,
	1536: true,
	3072: true,
}

// AdminChunkFilterableAttributes lists filterable fields on docfabric_admin_chunks_v1.
var AdminChunkFilterableAttributes = []string{
	"projectId", "spaceId", "documentId", "faqId", "apiDefinitionId",
	"entityId", "kind", "locale", "editorialState", "faqCategoryIds",
	"lifecycle", "embeddingModelKey", "chunkKey",
}

// ReaderChunkFilterableAttributes lists filterable fields on docfabric_reader_chunks_v1.
var ReaderChunkFilterableAttributes = []string{
	"siteId", "publicationId", "documentId", "faqId", "apiDefinitionId",
	"entityId", "kind", "locale", "audience", "faqCategoryKeys",
	"embeddingModelKey", "chunkKey",
}

// ChunkSearchableAttributes restricts full-text matching on both chunk indexes.
var ChunkSearchableAttributes = []string{
	"title", "headingPath", "bodyText",
}

var (
	adminChunkKeyShape        = regexp.MustCompile(`^admc:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:(document|faq|api_contract):[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*:[0-9]+$`)
	adminChunkEngineKeyShape  = regexp.MustCompile(`^admc-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-(document|faq|api_contract)-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*-[0-9]+$`)
	readerChunkKeyShape       = regexp.MustCompile(`^rdrc:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z0-9][A-Za-z0-9_-]{0,127}:(document|faq|api_contract):[A-Za-z0-9][A-Za-z0-9_-]{0,127}:[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*:[0-9]+$`)
	readerChunkEngineKeyShape = regexp.MustCompile(`^rdrc-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-(document|faq|api_contract)-[0-9]{1,3}-[A-Za-z0-9][A-Za-z0-9_-]{0,127}-[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*-[0-9]+$`)
	chunkHashPattern          = regexp.MustCompile(`^[0-9a-f]{64}$`)
	embedderNamePattern       = regexp.MustCompile(`^vec_d(384|512|768|1024|1536|3072)$`)
	chunkKinds                = map[string]bool{"document": true, "faq": true, "api_contract": true}
	apiLifecycleValues        = map[string]bool{"active": true, "archived": true}
)

var adminChunkSchemaFields = []string{
	"schema", "version", "projection", "chunkKey", "indexId", "kind",
	"projectId", "spaceId", "documentId", "faqId", "apiDefinitionId",
	"entityId", "locale", "editorialState", "audience", "faqCategoryIds",
	"lifecycle", "title", "headingPath", "bodyText", "startBlockId",
	"blockIds", "chunkIndex", "contentHash", "embeddingModelKey",
	"updatedAt", "_vectors",
}

var adminChunkRequiredFields = map[string]bool{
	"schema": true, "version": true, "projection": true, "chunkKey": true,
	"kind": true, "projectId": true, "entityId": true, "locale": true,
	"title": true, "headingPath": true, "bodyText": true, "startBlockId": true,
	"blockIds": true, "chunkIndex": true, "contentHash": true,
	"embeddingModelKey": true, "updatedAt": true,
}

var readerChunkSchemaFields = []string{
	"schema", "version", "projection", "chunkKey", "indexId", "kind",
	"siteId", "publicationId", "documentId", "faqId", "apiDefinitionId",
	"entityId", "revision", "locale", "actualLocale", "localeFallback",
	"title", "headingPath", "bodyText", "route", "audience",
	"faqCategoryKeys", "startBlockId", "blockIds", "chunkIndex",
	"contentHash", "embeddingModelKey", "_vectors",
}

var readerChunkRequiredFields = map[string]bool{
	"schema": true, "version": true, "projection": true, "chunkKey": true,
	"kind": true, "siteId": true, "publicationId": true, "entityId": true,
	"revision": true, "locale": true, "actualLocale": true, "localeFallback": true,
	"title": true, "headingPath": true, "bodyText": true, "route": true,
	"audience": true, "startBlockId": true, "blockIds": true, "chunkIndex": true,
	"contentHash": true, "embeddingModelKey": true,
}

// ChunkEmbedderName returns the Meilisearch v1.55 userProvided embedder name for dimensions.
func ChunkEmbedderName(dimensions int) (string, error) {
	if !supportedChunkDimSet[dimensions] {
		return "", fmt.Errorf("unsupported chunk embedding dimensions %d (supported: %v)", dimensions, SupportedChunkDimensions)
	}
	return fmt.Sprintf("vec_d%d", dimensions), nil
}

// AdminChunkDocument represents one closed admin-chunk.schema.json record.
type AdminChunkDocument struct {
	Schema            string               `json:"schema"`
	Version           int                  `json:"version"`
	Projection        string               `json:"projection"`
	ChunkKey          string               `json:"chunkKey"`
	IndexID           string               `json:"indexId"`
	Kind              string               `json:"kind"`
	ProjectID         string               `json:"projectId"`
	SpaceID           *string              `json:"spaceId"`
	DocumentID        *string              `json:"documentId"`
	FaqID             *string              `json:"faqId"`
	APIDefinitionID   *string              `json:"apiDefinitionId"`
	EntityID          string               `json:"entityId"`
	Locale            string               `json:"locale"`
	EditorialState    *string              `json:"editorialState"`
	Audience          *string              `json:"audience"`
	FaqCategoryIDs    []string             `json:"faqCategoryIds,omitempty"`
	Lifecycle         *string              `json:"lifecycle,omitempty"`
	Title             string               `json:"title"`
	HeadingPath       []string             `json:"headingPath"`
	BodyText          string               `json:"bodyText"`
	StartBlockID      *string              `json:"startBlockId"`
	BlockIDs          []string             `json:"blockIds"`
	ChunkIndex        int                  `json:"chunkIndex"`
	ContentHash       string               `json:"contentHash"`
	EmbeddingModelKey string               `json:"embeddingModelKey"`
	UpdatedAt         string               `json:"updatedAt"`
	Vectors           map[string][]float32 `json:"_vectors,omitempty"`
}

// ReaderChunkDocument represents one closed reader-chunk.schema.json record.
type ReaderChunkDocument struct {
	Schema            string               `json:"schema"`
	Version           int                  `json:"version"`
	Projection        string               `json:"projection"`
	ChunkKey          string               `json:"chunkKey"`
	IndexID           string               `json:"indexId"`
	Kind              string               `json:"kind"`
	SiteID            string               `json:"siteId"`
	PublicationID     string               `json:"publicationId"`
	DocumentID        *string              `json:"documentId"`
	FaqID             *string              `json:"faqId"`
	APIDefinitionID   *string              `json:"apiDefinitionId"`
	EntityID          string               `json:"entityId"`
	Revision          int64                `json:"revision"`
	Locale            string               `json:"locale"`
	ActualLocale      string               `json:"actualLocale"`
	LocaleFallback    bool                 `json:"localeFallback"`
	Title             string               `json:"title"`
	HeadingPath       []string             `json:"headingPath"`
	BodyText          string               `json:"bodyText"`
	Route             string               `json:"route"`
	Audience          string               `json:"audience"`
	FaqCategoryKeys   []string             `json:"faqCategoryKeys,omitempty"`
	StartBlockID      *string              `json:"startBlockId"`
	BlockIDs          []string             `json:"blockIds"`
	ChunkIndex        int                  `json:"chunkIndex"`
	ContentHash       string               `json:"contentHash"`
	EmbeddingModelKey string               `json:"embeddingModelKey"`
	Vectors           map[string][]float32 `json:"_vectors,omitempty"`
}

// AdminChunkKeyFormat builds admc:<projectId>:<kind>:<entityId>:<locale>:<chunkIndex>.
func AdminChunkKeyFormat(projectID, kind, entityID, locale string, chunkIndex int) string {
	return fmt.Sprintf("admc:%s:%s:%s:%s:%d", projectID, kind, entityID, locale, chunkIndex)
}

// AdminChunkIndexKeyFormat builds the bijective Meilisearch primaryKey for an admin chunk.
func AdminChunkIndexKeyFormat(projectID, kind, entityID, locale string, chunkIndex int) string {
	return fmt.Sprintf("admc-%d-%s-%s-%d-%s-%s-%d", len(projectID), projectID, kind, len(entityID), entityID, locale, chunkIndex)
}

// AdminChunkIndexKeyFromLogical derives indexId from an admc:... chunkKey.
func AdminChunkIndexKeyFromLogical(chunkKey string) (string, bool) {
	parts := strings.Split(chunkKey, ":")
	if len(parts) != 6 || parts[0] != "admc" {
		return "", false
	}
	idx, err := strconv.Atoi(parts[5])
	if err != nil || idx < 0 {
		return "", false
	}
	return AdminChunkIndexKeyFormat(parts[1], parts[2], parts[3], parts[4], idx), true
}

// ReaderChunkKeyFormat builds rdrc:<siteId>:<publicationId>:<kind>:<entityId>:<locale>:<chunkIndex>.
func ReaderChunkKeyFormat(siteID, publicationID, kind, entityID, locale string, chunkIndex int) string {
	return fmt.Sprintf("rdrc:%s:%s:%s:%s:%s:%d", siteID, publicationID, kind, entityID, locale, chunkIndex)
}

// ReaderChunkIndexKeyFormat builds the bijective Meilisearch primaryKey for a reader chunk.
func ReaderChunkIndexKeyFormat(siteID, publicationID, kind, entityID, locale string, chunkIndex int) string {
	return fmt.Sprintf("rdrc-%d-%s-%d-%s-%s-%d-%s-%s-%d",
		len(siteID), siteID, len(publicationID), publicationID, kind, len(entityID), entityID, locale, chunkIndex)
}

// ReaderChunkIndexKeyFromLogical derives indexId from an rdrc:... chunkKey.
func ReaderChunkIndexKeyFromLogical(chunkKey string) (string, bool) {
	parts := strings.Split(chunkKey, ":")
	if len(parts) != 7 || parts[0] != "rdrc" {
		return "", false
	}
	idx, err := strconv.Atoi(parts[6])
	if err != nil || idx < 0 {
		return "", false
	}
	return ReaderChunkIndexKeyFormat(parts[1], parts[2], parts[3], parts[4], parts[5], idx), true
}

// ValidateAdminChunk validates an untyped JSON object against admin-chunk.schema.json and isolation rules.
func ValidateAdminChunk(input any) (string, []Issue) {
	issues := validateAdminChunkIssues(input)
	if len(issues) > 0 {
		return VerdictInvalid, sortIssues(issues)
	}
	return VerdictValid, []Issue{}
}

// ValidateAdminChunkDocument validates a typed AdminChunkDocument via JSON round-trip.
func ValidateAdminChunkDocument(doc AdminChunkDocument) (string, []Issue, error) {
	encoded, err := json.Marshal(doc)
	if err != nil {
		return "", nil, err
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		return "", nil, err
	}
	verdict, issues := ValidateAdminChunk(decoded)
	return verdict, issues, nil
}

// ValidateReaderChunk validates an untyped JSON object against reader-chunk.schema.json and isolation rules.
func ValidateReaderChunk(input any) (string, []Issue) {
	issues := validateReaderChunkIssues(input)
	if len(issues) > 0 {
		return VerdictInvalid, sortIssues(issues)
	}
	return VerdictValid, []Issue{}
}

// ValidateReaderChunkDocument validates a typed ReaderChunkDocument via JSON round-trip.
func ValidateReaderChunkDocument(doc ReaderChunkDocument) (string, []Issue, error) {
	encoded, err := json.Marshal(doc)
	if err != nil {
		return "", nil, err
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		return "", nil, err
	}
	verdict, issues := ValidateReaderChunk(decoded)
	return verdict, issues, nil
}

func validateAdminChunkIssues(input any) []Issue {
	object, ok := input.(map[string]any)
	if !ok {
		return []Issue{{Path: "", Code: "schema", Message: "must be object"}}
	}
	if declared, ok := object["projection"].(string); ok && declared != "admin_chunk" {
		return []Issue{{
			Path:    "/projection",
			Code:    "isolation",
			Message: fmt.Sprintf("document declares projection '%s' but is validated as 'admin_chunk'", declared),
		}}
	}
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	allowed := make(map[string]bool, len(adminChunkSchemaFields))
	for _, field := range adminChunkSchemaFields {
		allowed[field] = true
		if adminChunkRequiredFields[field] {
			if _, present := object[field]; !present {
				add("", fmt.Sprintf("must have required property '%s'", field))
			}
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
	nullableID := func(field string) {
		value, present := object[field]
		if !present || value == nil {
			return
		}
		s, ok := value.(string)
		if !ok || !idPattern.MatchString(s) {
			add("/"+field, "must match pattern or be null")
		}
	}
	if value, ok := object["schema"].(string); !ok || value != "search-projection" {
		add("/schema", "must be equal to constant")
	}
	if value, ok := object["version"].(float64); !ok || value != 1 {
		add("/version", "must be equal to constant")
	}
	if value, ok := object["projection"].(string); !ok || value != "admin_chunk" {
		add("/projection", "must be equal to constant")
	}
	if value, ok := object["kind"].(string); !ok || !chunkKinds[value] {
		add("/kind", "must be equal to one of the allowed values")
	}
	pattern("chunkKey", adminChunkKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", adminChunkEngineKeyShape)
	}
	pattern("projectId", idPattern)
	nullableID("spaceId")
	nullableID("documentId")
	nullableID("faqId")
	nullableID("apiDefinitionId")
	pattern("entityId", idPattern)
	pattern("locale", localePattern)
	if value, present := object["editorialState"]; present && value != nil {
		state, ok := value.(string)
		if !ok || !stateValues[state] {
			add("/editorialState", "must be equal to one of the allowed values")
		}
	}
	if value, present := object["audience"]; present && value != nil {
		aud, ok := value.(string)
		if !ok || !audienceValues[aud] {
			add("/audience", "must be equal to one of the allowed values")
		}
	}
	if value, present := object["lifecycle"]; present && value != nil {
		lc, ok := value.(string)
		if !ok || !apiLifecycleValues[lc] {
			add("/lifecycle", "must be equal to one of the allowed values")
		}
	}
	if value, present := object["faqCategoryIds"]; present {
		validateUniqueIDArray(value, "/faqCategoryIds", idPattern, add)
	}
	if value, ok := text("title"); ok && utf16Length(value) < 1 {
		add("/title", "must have at least 1 characters")
	}
	validateHeadingPath(object["headingPath"], add)
	text("bodyText")
	nullableID("startBlockId")
	validateUniqueIDArray(object["blockIds"], "/blockIds", idPattern, add)
	if value, ok := object["chunkIndex"].(float64); !ok || value != float64(int64(value)) || value < 0 || value > 9007199254740991 {
		add("/chunkIndex", "must be integer >= 0")
	}
	pattern("contentHash", chunkHashPattern)
	if value, ok := text("embeddingModelKey"); ok {
		l := utf16Length(value)
		if l < 1 || l > 256 {
			add("/embeddingModelKey", "must be 1..256 characters")
		}
	}
	pattern("updatedAt", timePattern)
	if value, present := object["_vectors"]; present {
		validateVectorsObject(value, add)
	}
	if len(issues) > 0 {
		return issues
	}

	var isolation []Issue
	parts := strings.Split(object["chunkKey"].(string), ":")
	if parts[1] != object["projectId"] {
		isolation = append(isolation, Issue{Path: "/chunkKey/projectId", Code: "isolation", Message: "key projectId differs from the body"})
	}
	kind := object["kind"].(string)
	if parts[2] != kind {
		isolation = append(isolation, Issue{Path: "/chunkKey/kind", Code: "isolation", Message: "key kind differs from the body"})
	}
	entityID := object["entityId"].(string)
	if parts[3] != entityID {
		isolation = append(isolation, Issue{Path: "/chunkKey/entityId", Code: "isolation", Message: "key entityId differs from the body"})
	}
	locale := object["locale"].(string)
	if parts[4] != locale {
		isolation = append(isolation, Issue{Path: "/chunkKey/locale", Code: "isolation", Message: "key locale differs from the body"})
	}
	chunkIndex := int64(object["chunkIndex"].(float64))
	if parts[5] != strconv.FormatInt(chunkIndex, 10) {
		isolation = append(isolation, Issue{Path: "/chunkKey/chunkIndex", Code: "isolation", Message: "key chunkIndex differs from the body"})
	}

	switch kind {
	case "document":
		if strVal, ok := object["spaceId"].(string); !ok || strVal == "" {
			isolation = append(isolation, Issue{Path: "/spaceId", Code: "isolation", Message: "document chunk requires spaceId"})
		}
		if strVal, ok := object["documentId"].(string); !ok || strVal != entityID {
			isolation = append(isolation, Issue{Path: "/documentId", Code: "isolation", Message: "document chunk requires documentId matching entityId"})
		}
		if strVal, ok := object["editorialState"].(string); !ok || strVal == "" {
			isolation = append(isolation, Issue{Path: "/editorialState", Code: "isolation", Message: "document chunk requires editorialState"})
		}
		if strVal, ok := object["audience"].(string); !ok || strVal == "" {
			isolation = append(isolation, Issue{Path: "/audience", Code: "isolation", Message: "document chunk requires audience"})
		}
	case "faq":
		if strVal, ok := object["faqId"].(string); !ok || strVal != entityID {
			isolation = append(isolation, Issue{Path: "/faqId", Code: "isolation", Message: "faq chunk requires faqId matching entityId"})
		}
		if strVal, ok := object["editorialState"].(string); !ok || strVal == "" {
			isolation = append(isolation, Issue{Path: "/editorialState", Code: "isolation", Message: "faq chunk requires editorialState"})
		}
		if strVal, ok := object["audience"].(string); !ok || strVal == "" {
			isolation = append(isolation, Issue{Path: "/audience", Code: "isolation", Message: "faq chunk requires audience"})
		}
		if object["spaceId"] != nil {
			isolation = append(isolation, Issue{Path: "/spaceId", Code: "isolation", Message: "faq chunk must not carry spaceId"})
		}
	case "api_contract":
		if strVal, ok := object["apiDefinitionId"].(string); !ok || strVal != entityID {
			isolation = append(isolation, Issue{Path: "/apiDefinitionId", Code: "isolation", Message: "api_contract chunk requires apiDefinitionId matching entityId"})
		}
		if locale != "und" {
			isolation = append(isolation, Issue{Path: "/locale", Code: "isolation", Message: "api_contract admin chunk must use locale 'und'"})
		}
		if strVal, ok := object["lifecycle"].(string); !ok || strVal == "" {
			isolation = append(isolation, Issue{Path: "/lifecycle", Code: "isolation", Message: "api_contract chunk requires lifecycle"})
		}
		if object["spaceId"] != nil {
			isolation = append(isolation, Issue{Path: "/spaceId", Code: "isolation", Message: "api_contract chunk must not carry spaceId"})
		}
		if object["editorialState"] != nil {
			isolation = append(isolation, Issue{Path: "/editorialState", Code: "isolation", Message: "api_contract chunk must not carry editorialState"})
		}
	}

	isolation = append(isolation, validateChunkBlockConsistency(object)...)
	if indexID, present := object["indexId"]; present {
		if indexID != AdminChunkIndexKeyFormat(parts[1], parts[2], parts[3], parts[4], int(chunkIndex)) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of chunkKey"})
		}
	}
	isolation = append(isolation, validateVectorDimensions(object)...)
	return isolation
}

func validateReaderChunkIssues(input any) []Issue {
	object, ok := input.(map[string]any)
	if !ok {
		return []Issue{{Path: "", Code: "schema", Message: "must be object"}}
	}
	if declared, ok := object["projection"].(string); ok && declared != "reader_chunk" {
		return []Issue{{
			Path:    "/projection",
			Code:    "isolation",
			Message: fmt.Sprintf("document declares projection '%s' but is validated as 'reader_chunk'", declared),
		}}
	}
	var issues []Issue
	add := func(path, message string) {
		issues = append(issues, Issue{Path: path, Code: "schema", Message: message})
	}
	allowed := make(map[string]bool, len(readerChunkSchemaFields))
	for _, field := range readerChunkSchemaFields {
		allowed[field] = true
		if readerChunkRequiredFields[field] {
			if _, present := object[field]; !present {
				add("", fmt.Sprintf("must have required property '%s'", field))
			}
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
	nullableID := func(field string) {
		value, present := object[field]
		if !present || value == nil {
			return
		}
		s, ok := value.(string)
		if !ok || !idPattern.MatchString(s) {
			add("/"+field, "must match pattern or be null")
		}
	}
	if value, ok := object["schema"].(string); !ok || value != "search-projection" {
		add("/schema", "must be equal to constant")
	}
	if value, ok := object["version"].(float64); !ok || value != 1 {
		add("/version", "must be equal to constant")
	}
	if value, ok := object["projection"].(string); !ok || value != "reader_chunk" {
		add("/projection", "must be equal to constant")
	}
	if value, ok := object["kind"].(string); !ok || !chunkKinds[value] {
		add("/kind", "must be equal to one of the allowed values")
	}
	pattern("chunkKey", readerChunkKeyShape)
	if _, present := object["indexId"]; present {
		pattern("indexId", readerChunkEngineKeyShape)
	}
	pattern("siteId", idPattern)
	pattern("publicationId", idPattern)
	nullableID("documentId")
	nullableID("faqId")
	nullableID("apiDefinitionId")
	pattern("entityId", idPattern)
	if value, ok := object["revision"].(float64); !ok || value != float64(int64(value)) || value < 1 || value > 9007199254740991 {
		add("/revision", "must be integer between 1 and 9007199254740991")
	}
	pattern("locale", localePattern)
	pattern("actualLocale", localePattern)
	if _, ok := object["localeFallback"].(bool); !ok {
		add("/localeFallback", "must be boolean")
	}
	if value, ok := text("title"); ok && utf16Length(value) < 1 {
		add("/title", "must have at least 1 characters")
	}
	validateHeadingPath(object["headingPath"], add)
	text("bodyText")
	pattern("route", routePattern)
	if value, ok := object["audience"].(string); !ok || !audienceValues[value] {
		add("/audience", "must be equal to one of the allowed values")
	}
	if value, present := object["faqCategoryKeys"]; present {
		validateUniqueIDArray(value, "/faqCategoryKeys", faqCategoryKeyPattern, add)
	}
	nullableID("startBlockId")
	validateUniqueIDArray(object["blockIds"], "/blockIds", idPattern, add)
	if value, ok := object["chunkIndex"].(float64); !ok || value != float64(int64(value)) || value < 0 || value > 9007199254740991 {
		add("/chunkIndex", "must be integer >= 0")
	}
	pattern("contentHash", chunkHashPattern)
	if value, ok := text("embeddingModelKey"); ok {
		l := utf16Length(value)
		if l < 1 || l > 256 {
			add("/embeddingModelKey", "must be 1..256 characters")
		}
	}
	if value, present := object["_vectors"]; present {
		validateVectorsObject(value, add)
	}
	if len(issues) > 0 {
		return issues
	}

	var isolation []Issue
	parts := strings.Split(object["chunkKey"].(string), ":")
	if parts[1] != object["siteId"] {
		isolation = append(isolation, Issue{Path: "/chunkKey/siteId", Code: "isolation", Message: "key siteId differs from the body"})
	}
	if parts[2] != object["publicationId"] {
		isolation = append(isolation, Issue{Path: "/chunkKey/publicationId", Code: "isolation", Message: "key publicationId differs from the body"})
	}
	kind := object["kind"].(string)
	if parts[3] != kind {
		isolation = append(isolation, Issue{Path: "/chunkKey/kind", Code: "isolation", Message: "key kind differs from the body"})
	}
	entityID := object["entityId"].(string)
	if parts[4] != entityID {
		isolation = append(isolation, Issue{Path: "/chunkKey/entityId", Code: "isolation", Message: "key entityId differs from the body"})
	}
	locale := object["locale"].(string)
	if parts[5] != locale {
		isolation = append(isolation, Issue{Path: "/chunkKey/locale", Code: "isolation", Message: "key locale differs from the body"})
	}
	chunkIndex := int64(object["chunkIndex"].(float64))
	if parts[6] != strconv.FormatInt(chunkIndex, 10) {
		isolation = append(isolation, Issue{Path: "/chunkKey/chunkIndex", Code: "isolation", Message: "key chunkIndex differs from the body"})
	}
	if object["localeFallback"].(bool) != (object["actualLocale"].(string) != locale) {
		isolation = append(isolation, Issue{Path: "/localeFallback", Code: "isolation", Message: "localeFallback must match whether the actual locale differs"})
	}
	switch kind {
	case "document":
		if strVal, ok := object["documentId"].(string); !ok || strVal != entityID {
			isolation = append(isolation, Issue{Path: "/documentId", Code: "isolation", Message: "document chunk requires documentId matching entityId"})
		}
	case "faq":
		if strVal, ok := object["faqId"].(string); !ok || strVal != entityID {
			isolation = append(isolation, Issue{Path: "/faqId", Code: "isolation", Message: "faq chunk requires faqId matching entityId"})
		}
	case "api_contract":
		if strVal, ok := object["apiDefinitionId"].(string); !ok || strVal != entityID {
			isolation = append(isolation, Issue{Path: "/apiDefinitionId", Code: "isolation", Message: "api_contract chunk requires apiDefinitionId matching entityId"})
		}
	}

	isolation = append(isolation, validateChunkBlockConsistency(object)...)
	if indexID, present := object["indexId"]; present {
		if indexID != ReaderChunkIndexKeyFormat(parts[1], parts[2], parts[3], parts[4], parts[5], int(chunkIndex)) {
			isolation = append(isolation, Issue{Path: "/indexId", Code: "isolation", Message: "indexId must be the canonical engine key of chunkKey"})
		}
	}
	isolation = append(isolation, validateVectorDimensions(object)...)
	return isolation
}

func validateUniqueIDArray(value any, path string, re *regexp.Regexp, add func(string, string)) {
	items, ok := value.([]any)
	if !ok {
		add(path, "must be array")
		return
	}
	seen := map[string]bool{}
	for _, item := range items {
		s, isStr := item.(string)
		if !isStr || !re.MatchString(s) {
			add(path, fmt.Sprintf("must match pattern %q", re.String()))
			continue
		}
		if seen[s] {
			add(path, "must NOT have duplicate items")
		}
		seen[s] = true
	}
}

func validateHeadingPath(value any, add func(string, string)) {
	items, ok := value.([]any)
	if !ok {
		add("/headingPath", "must be array")
		return
	}
	for _, item := range items {
		s, isStr := item.(string)
		if !isStr || utf16Length(s) < 1 {
			add("/headingPath", "headingPath items must be non-empty strings")
		}
	}
}

func validateVectorsObject(value any, add func(string, string)) {
	m, ok := value.(map[string]any)
	if !ok {
		add("/_vectors", "must be object")
		return
	}
	if len(m) == 0 {
		add("/_vectors", "must NOT have fewer than 1 properties")
		return
	}
	for k, v := range m {
		if !embedderNamePattern.MatchString(k) {
			add("/_vectors/"+k, "must NOT have additional properties")
			continue
		}
		arr, isArr := v.([]any)
		if !isArr || len(arr) < 384 || len(arr) > 3072 {
			add("/_vectors/"+k, "must be numeric array of length 384..3072")
			continue
		}
		for _, num := range arr {
			if _, ok := num.(float64); !ok {
				add("/_vectors/"+k, "must contain only numbers")
				break
			}
		}
	}
}

func validateChunkBlockConsistency(object map[string]any) []Issue {
	var issues []Issue
	blockIDs, _ := object["blockIds"].([]any)
	startBlockID := object["startBlockId"]
	if len(blockIDs) == 0 {
		if startBlockID != nil {
			issues = append(issues, Issue{Path: "/startBlockId", Code: "isolation", Message: "startBlockId must be null when blockIds is empty"})
		}
	} else {
		first, _ := blockIDs[0].(string)
		if startStr, ok := startBlockID.(string); !ok || startStr != first {
			issues = append(issues, Issue{Path: "/startBlockId", Code: "isolation", Message: "startBlockId must equal blockIds[0]"})
		}
	}
	return issues
}

func validateVectorDimensions(object map[string]any) []Issue {
	var issues []Issue
	vectors, ok := object["_vectors"].(map[string]any)
	if !ok {
		return nil
	}
	for embedder, raw := range vectors {
		expectedDim, err := strconv.Atoi(strings.TrimPrefix(embedder, "vec_d"))
		if err != nil {
			continue
		}
		if arr, ok := raw.([]any); ok && len(arr) != expectedDim {
			issues = append(issues, Issue{
				Path:    "/_vectors/" + embedder,
				Code:    "isolation",
				Message: fmt.Sprintf("vector length must match embedder dimension %d", expectedDim),
			})
		}
	}
	return issues
}
