package search

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// AdminDocument is one admin index document. Field order and names are the
// closed admin-document.schema.json shape; documents are validated before
// every index write, so an unknown field can never reach the index.
type AdminDocument struct {
	Schema                   string   `json:"schema"`
	Version                  int      `json:"version"`
	Projection               string   `json:"projection"`
	DocumentKey              string   `json:"documentKey"`
	IndexID                  string   `json:"indexId"`
	Kind                     string   `json:"kind"`
	ProjectID                string   `json:"projectId"`
	SpaceID                  string   `json:"spaceId"`
	DocumentID               string   `json:"documentId"`
	Locale                   string   `json:"locale"`
	EditorialState           string   `json:"editorialState"`
	WorkingCopyVersion       string   `json:"workingCopyVersion"`
	ApprovedRevision         *int64   `json:"approvedRevision"`
	ReviewRevision           *int64   `json:"reviewRevision"`
	Title                    string   `json:"title"`
	BodyText                 string   `json:"bodyText"`
	Audience                 string   `json:"audience"`
	ApplicableProductVersion []string `json:"applicableProductVersionIds"`
	OwnerUserID              *string  `json:"ownerUserId"`
	UpdatedAt                string   `json:"updatedAt"`
}

// DocumentKeyFormat builds the admin logical key: the manifest fixes the
// namespace and segment order, and the validator pins key parts to the body
// identity.
func DocumentKeyFormat(projectID, documentID, locale string) string {
	return "adm:" + projectID + ":" + documentID + ":" + locale
}

// IndexKeyFormat builds the engine key: a bijective length-prefixed encoding
// of the logical key, because a Meilisearch primary-key value may not contain
// ':'. The validator enforces the canonical derivation on both ends.
func IndexKeyFormat(projectID, documentID, locale string) string {
	return fmt.Sprintf("adm-%d-%s-%d-%s-%s", len(projectID), projectID, len(documentID), documentID, locale)
}

// IndexKeyFromLogical derives the engine key from a logical admin documentKey
// (adm:<projectId>:<documentId>:<locale>). Rebuild cleanup needs it because
// the index primary key is indexId while truth keys are logical.
func IndexKeyFromLogical(documentKey string) (string, bool) {
	parts := strings.Split(documentKey, ":")
	switch parts[0] {
	case "adma":
		if len(parts) != 3 {
			return "", false
		}
		return AdminAPIIndexKeyFormat(parts[1], parts[2]), true
	case "adm", "admf":
		if len(parts) != 4 {
			return "", false
		}
		if parts[0] == "adm" {
			return IndexKeyFormat(parts[1], parts[2], parts[3]), true
		}
		return AdminFaqIndexKeyFormat(parts[1], parts[2], parts[3]), true
	}
	return "", false
}

// FormatTime renders the contract timestamp shape: microseconds, UTC, Z.
func FormatTime(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000000") + "Z"
}

// TruthRow is the editable truth of one (document, locale) variant, joined
// from documents, document_variants and document_working_copies — the three
// tables that contribute fields to the admin projection. Collection
// membership, Collection names and product-version names carry no projection
// field; their events only locate which documents to re-project.
type TruthRow struct {
	DocumentID     string
	ProjectID      string
	SpaceID        string
	OwnerUserID    *string
	Locale         string
	EditorialState string
	Approved       *int64
	Review         *int64
	WCVersion      string
	Title          string
	Audience       string
	VersionIDs     []byte
	Body           []byte
	UpdatedAt      time.Time
}

// BuildAdminDocument projects one truth row. The body text is extracted from
// the WorkingCopy body (never from an approved revision); workingCopyVersion
// is the stored nonce, not the principal-bound ETag digest, so the index
// never bakes a per-user token into shared content.
func BuildAdminDocument(row TruthRow) (AdminDocument, error) {
	var versions []string
	if len(row.VersionIDs) > 0 {
		if err := json.Unmarshal(row.VersionIDs, &versions); err != nil {
			return AdminDocument{}, fmt.Errorf("working copy applicable_product_version_ids: %w", err)
		}
	}
	if versions == nil {
		versions = []string{}
	}
	var body any
	if len(row.Body) > 0 {
		if err := json.Unmarshal(row.Body, &body); err != nil {
			return AdminDocument{}, fmt.Errorf("working copy body: %w", err)
		}
	}
	return AdminDocument{
		Schema:                   "search-projection",
		Version:                  1,
		Projection:               "admin",
		DocumentKey:              DocumentKeyFormat(row.ProjectID, row.DocumentID, row.Locale),
		IndexID:                  IndexKeyFormat(row.ProjectID, row.DocumentID, row.Locale),
		Kind:                     "document",
		ProjectID:                row.ProjectID,
		SpaceID:                  row.SpaceID,
		DocumentID:               row.DocumentID,
		Locale:                   row.Locale,
		EditorialState:           row.EditorialState,
		WorkingCopyVersion:       row.WCVersion,
		ApprovedRevision:         row.Approved,
		ReviewRevision:           row.Review,
		Title:                    row.Title,
		BodyText:                 PlainText(body),
		Audience:                 row.Audience,
		ApplicableProductVersion: versions,
		OwnerUserID:              row.OwnerUserID,
		UpdatedAt:                FormatTime(row.UpdatedAt),
	}, nil
}
