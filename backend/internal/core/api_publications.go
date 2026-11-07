package core

import (
	"encoding/json"
	"errors"
	"sort"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
	"github.com/oapi-codegen/nullable"
)

// P6-T005: API Definitions are Project-owned independent Site sources (ADR-021,
// ADR-038). A source contributes exactly one identity; the only publishable
// content is an exact immutable api_definition_revisions row. The newest
// revision decides usability: an invalid newest revision is never replaced by
// an older valid one, and product-version applicability filters the definition
// without making apiVersion a product version. Snapshots freeze the exact
// revision (raw bytes plus a normalized contract) per target locale so a later
// revision never rewrites an activated Publication.

type apiDefinitionRef struct {
	id, slug, name, description, lifecycle string
	applicable                             []string
	hasRevision                            bool
	revision                               int64
	apiVersion, openapiVersion             string
	sourceFormat                           string
	validationState                        string
	document                               string
	byteSize                               int64
	sha256                                 string
}

type apiExclusion string

const (
	apiExcludedArchived      apiExclusion = "archived_definition"
	apiExcludedMissing       apiExclusion = "missing_revision"
	apiExcludedInvalid       apiExclusion = "invalid_revision"
	apiExcludedVersionMismat apiExclusion = "version_mismatch"
)

// apiSourceSet is the stored-state-free candidate view of one Site's
// api_definition sources. Every selected definition stays observable with its
// exclusion reason; only eligible definitions reach the manifest.
type apiSourceSet struct {
	present       bool
	order         []string
	refs          map[string]*apiDefinitionRef
	exclusions    map[string]apiExclusion
	perEntry      map[int]int
	eligible      []*apiDefinitionRef
	archivedIDs   []string
	missing       int
	invalid       int
	versionMismat int
}

func sourceApiDefinitionID(e *coreapi.SiteSource) (string, bool) {
	if e.ApiDefinitionId.IsNull() {
		return "", false
	}
	value, err := e.ApiDefinitionId.Get()
	if err != nil || value == "" {
		return "", false
	}
	return string(value), true
}

const selectApiDefinitionSource = `SELECT d.id,d.slug,d.name,d.description,d.lifecycle,d.applicable_product_version_ids,
  r.revision_no,r.api_version,r.openapi_version,r.source_format,r.document,r.byte_size,r.sha256,r.validation->>'state'
  FROM api_definitions d
  LEFT JOIN LATERAL (
    SELECT revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,validation
    FROM api_definition_revisions WHERE api_definition_id=d.id ORDER BY revision_no DESC LIMIT 1
  ) r ON true
  WHERE d.id=$1 AND d.project_id=$2`

// apiSourceCandidates loads every selected definition once. Existence is
// Project-scoped; archived definitions and definitions without a usable
// newest revision resolve to nothing and surface through counters.
func (s *projectSession) apiSourceCandidates(project string, entries []coreapi.SiteSource, productVersion string) (apiSourceSet, error) {
	set := apiSourceSet{
		refs:        map[string]*apiDefinitionRef{},
		exclusions:  map[string]apiExclusion{},
		perEntry:    map[int]int{},
		archivedIDs: []string{},
	}
	for i := range entries {
		e := &entries[i]
		if e.Kind != "api_definition" {
			continue
		}
		set.present = true
		id, ok := sourceApiDefinitionID(e)
		if !ok {
			continue
		}
		ref, exists := set.refs[id]
		if !exists {
			loaded, err := s.loadApiDefinitionSource(id, project)
			if errors.Is(err, pgx.ErrNoRows) {
				// Validation rejects foreign or vanished definitions at write
				// time; a stored row that disappeared cannot resolve anything.
				continue
			}
			if err != nil {
				return set, err
			}
			ref = loaded
			set.refs[id] = ref
			set.order = append(set.order, id)
		}
		exclusion := apiExclusion("")
		switch {
		case ref.lifecycle == "archived":
			exclusion = apiExcludedArchived
		case !ref.hasRevision:
			exclusion = apiExcludedMissing
		case ref.validationState == "invalid":
			exclusion = apiExcludedInvalid
		case productVersion != "" && !apiCoversVersion(ref.applicable, productVersion):
			exclusion = apiExcludedVersionMismat
		}
		set.exclusions[id] = exclusion
		if exclusion == "" {
			set.perEntry[i] = 1
		} else {
			set.perEntry[i] = 0
		}
	}
	for _, id := range set.order {
		switch set.exclusions[id] {
		case apiExcludedArchived:
			set.archivedIDs = append(set.archivedIDs, id)
		case apiExcludedMissing:
			set.missing++
		case apiExcludedInvalid:
			set.invalid++
		case apiExcludedVersionMismat:
			set.versionMismat++
		default:
			set.eligible = append(set.eligible, set.refs[id])
		}
	}
	sort.Slice(set.eligible, func(a, b int) bool { return set.eligible[a].id < set.eligible[b].id })
	sort.Strings(set.order)
	sort.Strings(set.archivedIDs)
	return set, nil
}

func apiCoversVersion(applicable []string, productVersion string) bool {
	for _, candidate := range applicable {
		if candidate == productVersion {
			return true
		}
	}
	return false
}

func (s *projectSession) loadApiDefinitionSource(id, project string) (*apiDefinitionRef, error) {
	var ref apiDefinitionRef
	var applicable []byte
	var revision *int64
	var apiVersion, openapiVersion, sourceFormat, document, sha, state *string
	var byteSize *int64
	err := s.tx.QueryRow(s.ctx, selectApiDefinitionSource, id, project).Scan(
		&ref.id, &ref.slug, &ref.name, &ref.description, &ref.lifecycle, &applicable,
		&revision, &apiVersion, &openapiVersion, &sourceFormat, &document, &byteSize, &sha, &state)
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal(applicable, &ref.applicable)
	if revision != nil {
		ref.hasRevision = true
		ref.revision = *revision
		if apiVersion != nil {
			ref.apiVersion = *apiVersion
		}
		if openapiVersion != nil {
			ref.openapiVersion = *openapiVersion
		}
		if sourceFormat != nil {
			ref.sourceFormat = *sourceFormat
		}
		if document != nil {
			ref.document = *document
		}
		if byteSize != nil {
			ref.byteSize = *byteSize
		}
		if sha != nil {
			ref.sha256 = *sha
		}
		if state != nil {
			ref.validationState = *state
		}
	}
	return &ref, nil
}

// apiFunnel expands eligible definitions over the enabled target locales. API
// Definitions have no per-locale variants, so every target pins the same exact
// revision and never claims a fallback; locale is snapshot metadata only.
type apiFunnel struct {
	entries map[string][]*apiDefinitionRef
	set     apiSourceSet
	summary coreapi.PublicationSnapshotApiSummary
}

func (s *projectSession) resolveApiFunnel(set apiSourceSet, draft coreapi.SiteDraft) *apiFunnel {
	f := &apiFunnel{entries: map[string][]*apiDefinitionRef{}, set: set}
	archived := []coreapi.Id{}
	for _, id := range set.archivedIDs {
		archived = append(archived, coreapi.Id(id))
	}
	f.summary = coreapi.PublicationSnapshotApiSummary{
		Definitions:             len(set.eligible),
		Published:               len(set.eligible),
		Entries:                 len(set.eligible) * len(draft.EnabledLocales),
		NoUsableRevision:        set.missing + set.invalid + set.versionMismat,
		ExcludedInvalidRevision: set.invalid,
		ExcludedVersionMismatch: set.versionMismat,
		ExcludedMissingRevision: set.missing,
		ArchivedDefinitions:     archived,
	}
	if len(set.eligible) == 0 {
		return f
	}
	for _, target := range draft.EnabledLocales {
		key := normalizeLocale(target)
		f.entries[key] = set.eligible
	}
	return f
}

func (s *projectSession) apiSourceResolution(set apiSourceSet, targets int) coreapi.SiteSourceApiResolution {
	archived := []coreapi.Id{}
	for _, id := range set.archivedIDs {
		archived = append(archived, coreapi.Id(id))
	}
	return coreapi.SiteSourceApiResolution{
		Definitions:             len(set.order),
		Candidates:              len(set.eligible),
		NoUsableRevision:        set.missing + set.invalid + set.versionMismat,
		ExcludedInvalidRevision: set.invalid,
		ExcludedVersionMismatch: set.versionMismat,
		ExcludedMissingRevision: set.missing,
		ArchivedDefinitions:     archived,
		PublishedRevisions:      len(set.eligible) * targets,
	}
}

// apiEntry renders one resolution entry. Revision facts stay visible even when
// excluded so operators can see which revision was rejected; noUsableRevision
// distinguishes "nothing publishable" from "archived definition".
func (s *projectSession) apiEntry(ref *apiDefinitionRef, exclusion apiExclusion) nullable.Nullable[coreapi.SiteSourceApiEntry] {
	// Required nullable fields must say "null" explicitly: the generated
	// Nullable zero value marshals as "", 0 or false without omitempty.
	entry := coreapi.SiteSourceApiEntry{
		ArchivedDefinition: exclusion == apiExcludedArchived,
		NoUsableRevision:   exclusion != "" && exclusion != apiExcludedArchived,
		DefinitionRevision: nullable.NewNullNullable[int](),
		ApiVersion:         nullable.NewNullNullable[string](),
		ValidationState:    nullable.NewNullNullable[coreapi.SiteSourceApiEntryValidationState](),
		ExcludedReason:     nullable.NewNullNullable[coreapi.SiteSourceApiEntryExcludedReason](),
	}
	if ref.hasRevision {
		entry.DefinitionRevision = nullable.NewNullableWithValue(int(ref.revision))
		entry.ApiVersion = nullable.NewNullableWithValue(ref.apiVersion)
		entry.ValidationState = nullable.NewNullableWithValue(coreapi.SiteSourceApiEntryValidationState(ref.validationState))
	}
	if exclusion != "" {
		entry.ExcludedReason = nullable.NewNullableWithValue(coreapi.SiteSourceApiEntryExcludedReason(exclusion))
	}
	return nullable.NewNullableWithValue(entry)
}

// apiPayloadDocument is the frozen resource referenced by manifest apis[].payload.
// It carries the revision's raw source bytes verbatim (recoverable from the
// JSON string) plus the parsed contract, so readers never re-resolve the live
// definition.
type apiPayloadDocument struct {
	Schema             string                         `json:"schema"`
	Version            int                            `json:"version"`
	ProjectId          string                         `json:"projectId"`
	ApiDefinitionId    string                         `json:"apiDefinitionId"`
	DefinitionRevision int64                          `json:"definitionRevision"`
	ApiVersion         string                         `json:"apiVersion"`
	OpenapiVersion     string                         `json:"openapiVersion"`
	SourceFormat       string                         `json:"sourceFormat"`
	Title              string                         `json:"title"`
	Description        string                         `json:"description"`
	Locale             apiPayloadLocale               `json:"locale"`
	ValidationState    string                         `json:"validationState"`
	Document           string                         `json:"document"`
	DocumentSha256     string                         `json:"documentSha256"`
	DocumentByteSize   int64                          `json:"documentByteSize"`
	Contract           *coreapi.ApiDefinitionContract `json:"contract"`
}

type apiPayloadLocale struct {
	Target   string `json:"target"`
	Actual   string `json:"actual"`
	Fallback bool   `json:"fallback"`
}

type apiPayloadRow struct {
	definitionID string
	revision     int64
	locale       string
	path         string
	sha256       string
	byteSize     int
	content      []byte
}

// apiPayloadRow builds one immutable resource for one (definition, locale).
// The contract is computed once per definition by the caller.
func apiPayloadRowFor(project string, ref *apiDefinitionRef, contract *coreapi.ApiDefinitionContract, target string) (apiPayloadRow, error) {
	payload := apiPayloadDocument{
		Schema: "api-payload", Version: 1,
		ProjectId: project, ApiDefinitionId: ref.id,
		DefinitionRevision: ref.revision, ApiVersion: ref.apiVersion,
		OpenapiVersion: ref.openapiVersion, SourceFormat: ref.sourceFormat,
		Title: ref.name, Description: ref.description,
		Locale:          apiPayloadLocale{Target: target, Actual: target, Fallback: false},
		ValidationState: ref.validationState,
		Document:        ref.document, DocumentSha256: ref.sha256,
		DocumentByteSize: ref.byteSize, Contract: contract,
	}
	content, err := json.Marshal(payload)
	if err != nil {
		return apiPayloadRow{}, err
	}
	path := "apis/" + ref.id + "/r" + strconv.FormatInt(ref.revision, 10) + "-" + target + ".json"
	return apiPayloadRow{
		definitionID: ref.id, revision: ref.revision, locale: target,
		path: path, sha256: digest(string(content)), byteSize: len(content), content: content,
	}, nil
}

// apiContract memoizes the parsed contract per definition. A definition that
// reached this point has a valid or warning validation state, so a parse
// failure is a snapshot inconsistency rather than something to hide.
func apiContract(ref *apiDefinitionRef) (*coreapi.ApiDefinitionContract, error) {
	if ref.document == "" {
		return nil, errors.New("API definition revision has no document")
	}
	return openapiimport.Contract(ref.document)
}
