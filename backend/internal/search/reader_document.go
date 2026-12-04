package search

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// ReaderDocument is one reader index document. Field names are the closed
// reader-document.schema.json shape; every document is validated before an
// index write, so an unknown field or a projection leak can never reach the
// reader index.
type ReaderDocument struct {
	Schema         string `json:"schema"`
	Version        int    `json:"version"`
	Projection     string `json:"projection"`
	DocumentKey    string `json:"documentKey"`
	IndexID        string `json:"indexId"`
	Kind           string `json:"kind"`
	SiteID         string `json:"siteId"`
	PublicationID  string `json:"publicationId"`
	DocumentID     string `json:"documentId"`
	Revision       int64  `json:"revision"`
	Locale         string `json:"locale"`
	ActualLocale   string `json:"actualLocale"`
	LocaleFallback bool   `json:"localeFallback"`
	Title          string `json:"title"`
	BodyText       string `json:"bodyText"`
	Route          string `json:"route"`
	Audience       string `json:"audience"`
}

// ReaderDocumentKeyFormat builds the reader logical key. The manifest fixes the
// namespace and segment order; the validator pins every part to the body.
func ReaderDocumentKeyFormat(siteID, publicationID, documentID, locale string) string {
	return "rdr:" + siteID + ":" + publicationID + ":" + documentID + ":" + locale
}

// ReaderIndexKeyFormat builds the reader engine key: a bijective
// length-prefixed encoding of the logical key, because a Meilisearch
// primary-key value may not contain ':'. The validator enforces the canonical
// derivation on both ends.
func ReaderIndexKeyFormat(siteID, publicationID, documentID, locale string) string {
	return fmt.Sprintf("rdr-%d-%s-%d-%s-%d-%s-%s",
		len(siteID), siteID, len(publicationID), publicationID, len(documentID), documentID, locale)
}

// ReaderIndexKeyFromLogical derives the engine key from a logical reader
// documentKey. It covers both key families of the reader index: documents
// (rdr:<siteId>:<publicationId>:<documentId>:<locale>) and FAQs
// (rdrf:<siteId>:<publicationId>:<faqId>:<locale>). Rebuild cleanup needs it
// because the index primary key is indexId while truth keys are logical.
func ReaderIndexKeyFromLogical(documentKey string) (string, bool) {
	parts := strings.Split(documentKey, ":")
	if len(parts) != 5 {
		return "", false
	}
	switch parts[0] {
	case "rdr":
		return ReaderIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]), true
	case "rdrf":
		return ReaderFaqIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]), true
	case "rdra":
		return ReaderAPIIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]), true
	}
	return "", false
}

// PublicationManifest is the subset of Publication Manifest (V1, V2, or V3)
// the reader projection reads. Entries outside this subset are not projected:
// the reader index carries no Space/Project ownership, editorial state or bindings.
type PublicationManifest struct {
	Schema        string `json:"schema"`
	Version       int    `json:"version"`
	PublicationID string `json:"publicationId"`
	Site          struct {
		SiteID    string `json:"siteId"`
		ProjectID string `json:"projectId"`
	} `json:"site"`
	Documents []ManifestDocument `json:"documents"`
	Faqs      []ManifestFaq      `json:"faqs"`
	Apis      []ManifestApi      `json:"apis"`
}

// parseReaderPublicationManifest decodes one Publication Manifest (V1/V2/V3)
// and verifies its schema/version envelope and Site/Publication identity.
func parseReaderPublicationManifest(siteID, publicationID string, manifestBytes []byte) (PublicationManifest, error) {
	var manifest PublicationManifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return PublicationManifest{}, fmt.Errorf("parse publication manifest: %w", err)
	}
	if manifest.Schema != "publication" || (manifest.Version != 1 && manifest.Version != 2 && manifest.Version != 3) {
		return PublicationManifest{}, fmt.Errorf("publication manifest schema %q version %d is not publication v1, v2, or v3", manifest.Schema, manifest.Version)
	}
	if manifest.PublicationID != publicationID {
		return PublicationManifest{}, fmt.Errorf("publication manifest publicationId %q does not match serving publication %q", manifest.PublicationID, publicationID)
	}
	if manifest.Site.SiteID != siteID {
		return PublicationManifest{}, fmt.Errorf("publication manifest siteId %q does not match serving site %q", manifest.Site.SiteID, siteID)
	}
	return manifest, nil
}

// ManifestDocument is one exact resolved (document, target locale) entry.
type ManifestDocument struct {
	DocumentID string `json:"documentId"`
	SpaceID    string `json:"spaceId"`
	Revision   int64  `json:"revision"`
	Locale     struct {
		Target   string `json:"target"`
		Actual   string `json:"actual"`
		Fallback bool   `json:"fallback"`
	} `json:"locale"`
	Audience string          `json:"audience"`
	Title    string          `json:"title"`
	Route    string          `json:"route"`
	Body     json.RawMessage `json:"body"`
}

// BuildReaderDocuments projects every Manifest (V1/V2/V3) document entry of one exact
// active Publication. The publication and site identities are cross-checked
// against the manifest header and the gate row, so a manifest from another
// snapshot can never be written under the serving publication id. Output is
// sorted by logical key for deterministic writes and evidence.
func BuildReaderDocuments(siteID, publicationID string, manifestBytes []byte) ([]ReaderDocument, error) {
	return BuildReaderDocumentsWithDrawings(siteID, publicationID, manifestBytes, nil)
}

// BuildReaderDocumentsWithDrawings projects Manifest documents while enriching
// drawingBlock nodes with preloaded drawing_revisions.extracted_text.
func BuildReaderDocumentsWithDrawings(siteID, publicationID string, manifestBytes []byte, drawingTexts map[string]string) ([]ReaderDocument, error) {
	manifest, err := parseReaderPublicationManifest(siteID, publicationID, manifestBytes)
	if err != nil {
		return nil, err
	}
	documents := make([]ReaderDocument, 0, len(manifest.Documents))
	seen := make(map[string]bool, len(manifest.Documents))
	for _, entry := range manifest.Documents {
		var body any
		if len(entry.Body) > 0 {
			if err := json.Unmarshal(entry.Body, &body); err != nil {
				return nil, fmt.Errorf("parse manifest document %q body: %w", entry.DocumentID, err)
			}
		}
		document := ReaderDocument{
			Schema:         "search-projection",
			Version:        1,
			Projection:     "reader",
			DocumentKey:    ReaderDocumentKeyFormat(siteID, publicationID, entry.DocumentID, entry.Locale.Target),
			IndexID:        ReaderIndexKeyFormat(siteID, publicationID, entry.DocumentID, entry.Locale.Target),
			Kind:           "document",
			SiteID:         siteID,
			PublicationID:  publicationID,
			DocumentID:     entry.DocumentID,
			Revision:       entry.Revision,
			Locale:         entry.Locale.Target,
			ActualLocale:   entry.Locale.Actual,
			LocaleFallback: entry.Locale.Fallback,
			Title:          entry.Title,
			BodyText:       PlainTextWithDrawings(body, drawingTexts),
			Route:          entry.Route,
			Audience:       entry.Audience,
		}
		if seen[document.DocumentKey] {
			return nil, fmt.Errorf("publication manifest carries duplicate reader document %q", document.DocumentKey)
		}
		seen[document.DocumentKey] = true
		documents = append(documents, document)
	}
	sort.Slice(documents, func(i, j int) bool { return documents[i].DocumentKey < documents[j].DocumentKey })
	return documents, nil
}
