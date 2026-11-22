package search

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

// P6-T007: API document types for the two existing projections (ADR-030
// Addendum). An API definition is Project-owned and locale-neutral, so the
// admin family has no locale segment and indexes only definition-level truth.
// The reader family indexes only the exact frozen `apis[]` entries of the
// current serving Publication; the derived ApiDefinitionContract is never
// written to either index (ADR-037).

// AdminAPIDocument is one admin index API definition document. Field order and
// names are the closed admin-api-document.schema.json shape.
type AdminAPIDocument struct {
	Schema                   string   `json:"schema"`
	Version                  int      `json:"version"`
	Projection               string   `json:"projection"`
	DocumentKey              string   `json:"documentKey"`
	IndexID                  string   `json:"indexId"`
	Kind                     string   `json:"kind"`
	ProjectID                string   `json:"projectId"`
	APIDefinitionID          string   `json:"apiDefinitionId"`
	DefinitionRevision       *int64   `json:"definitionRevision"`
	APIVersion               *string  `json:"apiVersion"`
	OpenapiVersion           *string  `json:"openapiVersion"`
	Lifecycle                string   `json:"lifecycle"`
	ValidationState          *string  `json:"validationState"`
	Title                    string   `json:"title"`
	BodyText                 string   `json:"bodyText"`
	ApplicableProductVersion []string `json:"applicableProductVersionIds"`
	OwnerUserID              *string  `json:"ownerUserId"`
	OwnerTeamID              *string  `json:"ownerTeamId"`
	UpdatedAt                string   `json:"updatedAt"`
}

// AdminAPIDocumentKeyFormat builds the admin API logical key family. It is a
// three-segment key because the definition is locale-neutral, kept apart from
// the four-segment Document (`adm`) and FAQ (`admf`) families.
func AdminAPIDocumentKeyFormat(projectID, apiDefinitionID string) string {
	return "adma:" + projectID + ":" + apiDefinitionID
}

// AdminAPIIndexKeyFormat builds the engine primary key for one admin API
// definition.
func AdminAPIIndexKeyFormat(projectID, apiDefinitionID string) string {
	return fmt.Sprintf("adma-%d-%s-%d-%s", len(projectID), projectID, len(apiDefinitionID), apiDefinitionID)
}

// AdminAPIIndexKeyFromLogical derives the engine key from a logical admin API
// documentKey.
func AdminAPIIndexKeyFromLogical(documentKey string) (string, bool) {
	parts := strings.Split(documentKey, ":")
	if len(parts) != 3 || parts[0] != "adma" {
		return "", false
	}
	return AdminAPIIndexKeyFormat(parts[1], parts[2]), true
}

// AdminAPITruthRow is the definition-level truth plus the latest immutable
// revision summary. Revision pointers stay nil before the first import.
type AdminAPITruthRow struct {
	APIDefinitionID string
	ProjectID       string
	Name            string
	Description     string
	Lifecycle       string
	VersionIDs      []byte
	OwnerUserID     *string
	OwnerTeamID     *string
	UpdatedAt       time.Time
	Revision        *int64
	APIVersion      *string
	OpenapiVersion  *string
	ValidationState *string
}

// BuildAdminAPIDocument projects one API definition truth row. The searchable
// text is only the definition name and description: the derived contract is
// never indexed, so operations and schemas cannot be searched.
func BuildAdminAPIDocument(row AdminAPITruthRow) (AdminAPIDocument, error) {
	var versions []string
	if len(row.VersionIDs) > 0 {
		if err := json.Unmarshal(row.VersionIDs, &versions); err != nil {
			return AdminAPIDocument{}, fmt.Errorf("api definition applicable_product_version_ids: %w", err)
		}
	}
	if versions == nil {
		versions = []string{}
	}
	return AdminAPIDocument{
		Schema:                   "search-projection",
		Version:                  1,
		Projection:               "admin",
		DocumentKey:              AdminAPIDocumentKeyFormat(row.ProjectID, row.APIDefinitionID),
		IndexID:                  AdminAPIIndexKeyFormat(row.ProjectID, row.APIDefinitionID),
		Kind:                     "api_contract",
		ProjectID:                row.ProjectID,
		APIDefinitionID:          row.APIDefinitionID,
		DefinitionRevision:       row.Revision,
		APIVersion:               row.APIVersion,
		OpenapiVersion:           row.OpenapiVersion,
		Lifecycle:                row.Lifecycle,
		ValidationState:          row.ValidationState,
		Title:                    row.Name,
		BodyText:                 row.Description,
		ApplicableProductVersion: versions,
		OwnerUserID:              row.OwnerUserID,
		OwnerTeamID:              row.OwnerTeamID,
		UpdatedAt:                FormatTime(row.UpdatedAt),
	}, nil
}

const apiTruthSelect = `SELECT d.id,d.project_id,d.name,d.description,d.lifecycle,
 d.applicable_product_version_ids,d.owner_user_id,d.owner_team_id,d.updated_at,
 r.revision_no, r.api_version, r.openapi_version, r.validation->>'state'
 FROM api_definitions d
 LEFT JOIN LATERAL (
   SELECT revision_no,api_version,openapi_version,validation
   FROM api_definition_revisions
   WHERE api_definition_id=d.id
   ORDER BY revision_no DESC LIMIT 1
 ) r ON true`

// ApiTarget is one API definition whose admin projection may change.
type ApiTarget struct {
	ApiDefinitionID string
}

// IsApiEventKind reports whether a Core event kind belongs to the API family.
func IsApiEventKind(kind string) bool {
	switch kind {
	case "api_definition", "api_definition_revision":
		return true
	}
	return false
}

// ResolveApiTargets maps one admitted admin API trigger to the definition it
// addresses. Both revision imports and definition metadata/archive events
// carry the api_definition_id as their target id.
func ResolveApiTargets(envelope ChangeEnvelope) []ApiTarget {
	return []ApiTarget{{ApiDefinitionID: envelope.Target.ID}}
}

// LoadTargetApis projects the current truth of the resolved API definitions.
// A definition that disappeared (never in the current contract because archive
// is terminal) is reported as missing so its key family cannot linger.
func LoadTargetApis(ctx context.Context, q Queryer, targets []ApiTarget) ([]AdminAPIDocument, []string, error) {
	documents := []AdminAPIDocument{}
	missing := []string{}
	seen := map[string]bool{}
	for _, target := range targets {
		rows, err := q.Query(ctx, apiTruthSelect+` WHERE d.id=$1`, target.ApiDefinitionID)
		if err != nil {
			return nil, nil, fmt.Errorf("load admin API projection truth: %w", err)
		}
		found := false
		for rows.Next() {
			var truth AdminAPITruthRow
			if err := rows.Scan(&truth.APIDefinitionID, &truth.ProjectID, &truth.Name,
				&truth.Description, &truth.Lifecycle, &truth.VersionIDs, &truth.OwnerUserID, &truth.OwnerTeamID, &truth.UpdatedAt,
				&truth.Revision, &truth.APIVersion, &truth.OpenapiVersion, &truth.ValidationState); err != nil {
				rows.Close()
				return nil, nil, fmt.Errorf("load admin API projection truth: %w", err)
			}
			document, err := BuildAdminAPIDocument(truth)
			if err != nil {
				rows.Close()
				return nil, nil, fmt.Errorf("build admin API projection: %w", err)
			}
			if !seen[document.DocumentKey] {
				seen[document.DocumentKey] = true
				documents = append(documents, document)
			}
			found = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, nil, fmt.Errorf("load admin API projection truth: %w", err)
		}
		rows.Close()
		if !found {
			missing = append(missing, target.ApiDefinitionID)
		}
	}
	return documents, missing, nil
}

// LoadProjectApis is the rebuild path: every API definition of one project,
// archived definitions included, straight from the truth tables.
func LoadProjectApis(ctx context.Context, q Queryer, projectID string) ([]AdminAPIDocument, error) {
	rows, err := q.Query(ctx, apiTruthSelect+` WHERE d.project_id=$1 ORDER BY d.id`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin API projection project truth: %w", err)
	}
	defer rows.Close()
	documents := []AdminAPIDocument{}
	for rows.Next() {
		var truth AdminAPITruthRow
		if err := rows.Scan(&truth.APIDefinitionID, &truth.ProjectID, &truth.Name,
			&truth.Description, &truth.Lifecycle, &truth.VersionIDs, &truth.OwnerUserID, &truth.OwnerTeamID, &truth.UpdatedAt,
			&truth.Revision, &truth.APIVersion, &truth.OpenapiVersion, &truth.ValidationState); err != nil {
			return nil, fmt.Errorf("load admin API projection project truth: %w", err)
		}
		document, err := BuildAdminAPIDocument(truth)
		if err != nil {
			return nil, fmt.Errorf("build admin API projection: %w", err)
		}
		documents = append(documents, document)
	}
	return documents, rows.Err()
}

// ReaderAPIDocument is one reader index API document. Field names are the
// closed reader-api-document.schema.json shape.
type ReaderAPIDocument struct {
	Schema          string `json:"schema"`
	Version         int    `json:"version"`
	Projection      string `json:"projection"`
	DocumentKey     string `json:"documentKey"`
	IndexID         string `json:"indexId"`
	Kind            string `json:"kind"`
	SiteID          string `json:"siteId"`
	PublicationID   string `json:"publicationId"`
	APIDefinitionID string `json:"apiDefinitionId"`
	Revision        int64  `json:"revision"`
	Locale          string `json:"locale"`
	ActualLocale    string `json:"actualLocale"`
	LocaleFallback  bool   `json:"localeFallback"`
	Title           string `json:"title"`
	BodyText        string `json:"bodyText"`
	Route           string `json:"route"`
	Audience        string `json:"audience"`
}

// ReaderAPIDocumentKeyFormat builds the reader API logical key family, kept
// apart from the document (`rdr`) and FAQ (`rdrf`) families.
func ReaderAPIDocumentKeyFormat(siteID, publicationID, apiDefinitionID, locale string) string {
	return "rdra:" + siteID + ":" + publicationID + ":" + apiDefinitionID + ":" + locale
}

// ReaderAPIIndexKeyFormat builds the reader API engine primary key.
func ReaderAPIIndexKeyFormat(siteID, publicationID, apiDefinitionID, locale string) string {
	return fmt.Sprintf("rdra-%d-%s-%d-%s-%d-%s-%s",
		len(siteID), siteID, len(publicationID), publicationID, len(apiDefinitionID), apiDefinitionID, locale)
}

// ReaderAPIIndexKeyFromLogical derives the engine key from a logical reader
// API documentKey.
func ReaderAPIIndexKeyFromLogical(documentKey string) (string, bool) {
	parts := strings.Split(documentKey, ":")
	if len(parts) != 5 || parts[0] != "rdra" {
		return "", false
	}
	return ReaderAPIIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]), true
}

// ManifestApi is one Manifest V1 API entry: definition identity, exact
// DefinitionRevision, independent API version, Locale result, Audience, title,
// route and the frozen payload resource.
type ManifestApi struct {
	Scope              string `json:"scope"`
	ProjectID          string `json:"projectId"`
	APIDefinitionID    string `json:"apiDefinitionId"`
	DefinitionRevision int64  `json:"definitionRevision"`
	APIVersion         string `json:"apiVersion"`
	Locale             struct {
		Target   string `json:"target"`
		Actual   string `json:"actual"`
		Fallback bool   `json:"fallback"`
	} `json:"locale"`
	Audience string `json:"audience"`
	Title    string `json:"title"`
	Route    string `json:"route"`
	Payload  struct {
		Path      string `json:"path"`
		SHA256    string `json:"sha256"`
		MediaType string `json:"mediaType"`
	} `json:"payload"`
}

// PublicationAPIPayload is the frozen API payload V1 written by the snapshot
// transaction. Only the fields the reader projection needs are decoded.
type PublicationAPIPayload struct {
	Schema             string `json:"schema"`
	Version            int    `json:"version"`
	ProjectID          string `json:"projectId"`
	APIDefinitionID    string `json:"apiDefinitionId"`
	DefinitionRevision int64  `json:"definitionRevision"`
	APIVersion         string `json:"apiVersion"`
	Title              string `json:"title"`
	Description        string `json:"description"`
	Locale             struct {
		Target   string `json:"target"`
		Actual   string `json:"actual"`
		Fallback bool   `json:"fallback"`
	} `json:"locale"`
}

// APIPayloadKey is the storage key of one payload row: the target Locale is
// part of the identity.
func APIPayloadKey(apiDefinitionID, targetLocale string) string {
	return apiDefinitionID + "\x00" + targetLocale
}

// BuildReaderAPIDocuments projects every manifest API entry of one exact
// serving Publication. Payloads are digest-verified and identity-checked before
// parsing; only the payload title and description become searchable text.
func BuildReaderAPIDocuments(siteID, publicationID string, manifestBytes []byte, payloads map[string][]byte) ([]ReaderAPIDocument, error) {
	var manifest PublicationManifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return nil, fmt.Errorf("parse publication manifest: %w", err)
	}
	if manifest.Schema != "publication" || (manifest.Version != 1 && manifest.Version != 2) {
		return nil, fmt.Errorf("publication manifest schema %q version %d is not publication v1 or v2", manifest.Schema, manifest.Version)
	}
	if manifest.PublicationID != publicationID {
		return nil, fmt.Errorf("publication manifest publicationId %q does not match serving publication %q", manifest.PublicationID, publicationID)
	}
	if manifest.Site.SiteID != siteID {
		return nil, fmt.Errorf("publication manifest siteId %q does not match serving site %q", manifest.Site.SiteID, siteID)
	}
	documents := make([]ReaderAPIDocument, 0, len(manifest.Apis))
	seen := make(map[string]bool, len(manifest.Apis))
	for _, entry := range manifest.Apis {
		if entry.Scope != "project" {
			return nil, fmt.Errorf("publication API %q scope %q is not project", entry.APIDefinitionID, entry.Scope)
		}
		if entry.ProjectID != manifest.Site.ProjectID {
			return nil, fmt.Errorf("publication API %q projectId %q does not match site project", entry.APIDefinitionID, entry.ProjectID)
		}
		content, ok := payloads[APIPayloadKey(entry.APIDefinitionID, entry.Locale.Target)]
		if !ok {
			return nil, fmt.Errorf("publication API %q has no frozen payload for locale %q", entry.APIDefinitionID, entry.Locale.Target)
		}
		digest := sha256.Sum256(content)
		if hex.EncodeToString(digest[:]) != entry.Payload.SHA256 {
			return nil, fmt.Errorf("publication API %q payload digest mismatch", entry.APIDefinitionID)
		}
		var payload PublicationAPIPayload
		if err := json.Unmarshal(content, &payload); err != nil {
			return nil, fmt.Errorf("parse publication API %q payload: %w", entry.APIDefinitionID, err)
		}
		if payload.Schema != "api-payload" || payload.Version != 1 ||
			payload.ProjectID != entry.ProjectID ||
			payload.APIDefinitionID != entry.APIDefinitionID ||
			payload.DefinitionRevision != entry.DefinitionRevision ||
			payload.APIVersion != entry.APIVersion ||
			payload.Locale.Target != entry.Locale.Target ||
			payload.Title != entry.Title {
			return nil, fmt.Errorf("publication API %q payload identity mismatch", entry.APIDefinitionID)
		}
		document := ReaderAPIDocument{
			Schema:          "search-projection",
			Version:         1,
			Projection:      "reader",
			DocumentKey:     ReaderAPIDocumentKeyFormat(siteID, publicationID, entry.APIDefinitionID, entry.Locale.Target),
			IndexID:         ReaderAPIIndexKeyFormat(siteID, publicationID, entry.APIDefinitionID, entry.Locale.Target),
			Kind:            "api_contract",
			SiteID:          siteID,
			PublicationID:   publicationID,
			APIDefinitionID: entry.APIDefinitionID,
			Revision:        entry.DefinitionRevision,
			Locale:          entry.Locale.Target,
			ActualLocale:    entry.Locale.Actual,
			LocaleFallback:  entry.Locale.Fallback,
			Title:           entry.Title,
			BodyText:        payload.Description,
			Route:           entry.Route,
			Audience:        entry.Audience,
		}
		if seen[document.DocumentKey] {
			return nil, fmt.Errorf("publication manifest carries duplicate reader API %q", document.DocumentKey)
		}
		seen[document.DocumentKey] = true
		documents = append(documents, document)
	}
	sort.Slice(documents, func(i, j int) bool { return documents[i].DocumentKey < documents[j].DocumentKey })
	return documents, nil
}

// LoadPublicationAPIPayloads reads the immutable payload bytes of one exact
// Publication. The reader projection never re-resolves Core editorial rows.
func LoadPublicationAPIPayloads(ctx context.Context, q Queryer, publicationID string) (map[string][]byte, error) {
	rows, err := q.Query(ctx, `SELECT api_definition_id,locale,content FROM publication_api_payloads WHERE publication_id=$1 ORDER BY api_definition_id,locale`, publicationID)
	if err != nil {
		return nil, fmt.Errorf("load publication API payloads: %w", err)
	}
	defer rows.Close()
	payloads := map[string][]byte{}
	for rows.Next() {
		var apiDefinition, locale string
		var content []byte
		if err := rows.Scan(&apiDefinition, &locale, &content); err != nil {
			return nil, fmt.Errorf("load publication API payloads: %w", err)
		}
		payloads[APIPayloadKey(apiDefinition, locale)] = content
	}
	return payloads, rows.Err()
}

// BuildReaderAPIsForServing is the shared worker/rebuild path: load the
// publication's frozen payloads and project the manifest API entries.
func BuildReaderAPIsForServing(ctx context.Context, q Queryer, siteID, publicationID string, manifestBytes []byte) ([]ReaderAPIDocument, error) {
	payloads, err := LoadPublicationAPIPayloads(ctx, q, publicationID)
	if err != nil {
		return nil, err
	}
	return BuildReaderAPIDocuments(siteID, publicationID, manifestBytes, payloads)
}
