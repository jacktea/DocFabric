package search

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

// P5-T005: FAQ document types for the two existing projections (ADR-030
// Addendum). A FAQ is Project-owned and uses its own key family inside each
// index, so a coincident Document/FAQ identifier can never share a primary
// key. The admin side indexes the editable WorkingCopy truth in every
// editorial state; the reader side indexes only the frozen manifest entry plus
// its digest-verified payload of the exact serving Publication.

// AdminFaqDocument is one admin index FAQ document. Field order and names are
// the closed admin-faq-document.schema.json shape.
type AdminFaqDocument struct {
	Schema             string   `json:"schema"`
	Version            int      `json:"version"`
	Projection         string   `json:"projection"`
	DocumentKey        string   `json:"documentKey"`
	IndexID            string   `json:"indexId"`
	Kind               string   `json:"kind"`
	ProjectID          string   `json:"projectId"`
	FaqID              string   `json:"faqId"`
	Locale             string   `json:"locale"`
	EditorialState     string   `json:"editorialState"`
	WorkingCopyVersion string   `json:"workingCopyVersion"`
	ApprovedRevision   *int64   `json:"approvedRevision"`
	ReviewRevision     *int64   `json:"reviewRevision"`
	Title              string   `json:"title"`
	BodyText           string   `json:"bodyText"`
	Audience           string   `json:"audience"`
	OwnerUserID        *string  `json:"ownerUserId"`
	FaqCategoryIDs     []string `json:"faqCategoryIds"`
	UpdatedAt          string   `json:"updatedAt"`
}

// AdminFaqDocumentKeyFormat builds the admin FAQ logical key namespace, kept
// apart from the Document key family.
func AdminFaqDocumentKeyFormat(projectID, faqID, locale string) string {
	return "admf:" + projectID + ":" + faqID + ":" + locale
}

// AdminFaqIndexKeyFormat builds the engine primary key for one admin FAQ.
func AdminFaqIndexKeyFormat(projectID, faqID, locale string) string {
	return fmt.Sprintf("admf-%d-%s-%d-%s-%s", len(projectID), projectID, len(faqID), faqID, locale)
}

// AdminFaqIndexKeyFromLogical derives the engine key from a logical FAQ
// documentKey. Rebuild cleanup needs it because the index primary key is
// indexId while truth keys are logical.
func AdminFaqIndexKeyFromLogical(documentKey string) (string, bool) {
	parts := strings.Split(documentKey, ":")
	if len(parts) != 4 || parts[0] != "admf" {
		return "", false
	}
	return AdminFaqIndexKeyFormat(parts[1], parts[2], parts[3]), true
}

// AdminFaqTruthRow is the editable truth of one FAQ/Locale variant.
type AdminFaqTruthRow struct {
	FaqID       string
	ProjectID   string
	Locale      string
	State       string
	Approved    *int64
	Review      *int64
	WCVersion   string
	Title       string
	Audience    string
	Answer      []byte
	CategoryIDs []byte
	UpdatedAt   time.Time
}

// BuildAdminFaqDocument projects one FAQ truth row. The searchable text is the
// WorkingCopy question and answer, so an unsubmitted draft is findable by
// editors; the projection still carries no Space, route or publication binding.
func BuildAdminFaqDocument(row AdminFaqTruthRow) (AdminFaqDocument, error) {
	return BuildAdminFaqDocumentWithDrawings(row, nil)
}

// BuildAdminFaqDocumentWithDrawings projects one FAQ truth row while enriching
// drawingBlock nodes with preloaded drawing_revisions.extracted_text.
func BuildAdminFaqDocumentWithDrawings(row AdminFaqTruthRow, drawingTexts map[string]string) (AdminFaqDocument, error) {
	categories := []string{}
	if len(row.CategoryIDs) > 0 {
		if err := json.Unmarshal(row.CategoryIDs, &categories); err != nil {
			return AdminFaqDocument{}, fmt.Errorf("faq category ids: %w", err)
		}
	}
	if categories == nil {
		categories = []string{}
	}
	var answer any
	if len(row.Answer) > 0 {
		if err := json.Unmarshal(row.Answer, &answer); err != nil {
			return AdminFaqDocument{}, fmt.Errorf("faq working copy answer: %w", err)
		}
	}
	return AdminFaqDocument{
		Schema:             "search-projection",
		Version:            1,
		Projection:         "admin",
		DocumentKey:        AdminFaqDocumentKeyFormat(row.ProjectID, row.FaqID, row.Locale),
		IndexID:            AdminFaqIndexKeyFormat(row.ProjectID, row.FaqID, row.Locale),
		Kind:               "faq",
		ProjectID:          row.ProjectID,
		FaqID:              row.FaqID,
		Locale:             row.Locale,
		EditorialState:     row.State,
		WorkingCopyVersion: row.WCVersion,
		ApprovedRevision:   row.Approved,
		ReviewRevision:     row.Review,
		Title:              row.Title,
		BodyText:           PlainTextWithDrawings(answer, drawingTexts),
		Audience:           row.Audience,
		OwnerUserID:        nil,
		FaqCategoryIDs:     categories,
		UpdatedAt:          FormatTime(row.UpdatedAt),
	}, nil
}

const faqTruthSelect = `SELECT f.id,f.project_id,v.locale,v.editorial_state,v.approved_revision,v.review_revision,
 w.version,w.question,w.audience,w.answer,w.updated_at,
 COALESCE((SELECT jsonb_agg(a.category_id ORDER BY c.sort_order,c.name COLLATE "C",c.id COLLATE "C")
   FROM faq_category_assignments a JOIN faq_categories c ON c.id=a.category_id
   WHERE a.faq_id=f.id AND c.lifecycle='active'),'[]'::jsonb)
 FROM faqs f
 JOIN faq_variants v ON v.faq_id=f.id
 JOIN faq_working_copies w ON w.faq_id=v.faq_id AND w.locale=v.locale`

// FaqTarget is one (faq, locale) pair to re-project. An empty Locale means
// every variant of the FAQ.
type FaqTarget struct {
	FaqID  string
	Locale string
}

// IsFaqEventKind reports whether a Core event kind belongs to the FAQ family.
func IsFaqEventKind(kind string) bool {
	switch kind {
	case "faq", "faq_variant", "faq_working_copy", "faq_revision",
		"faq_editorial_decision", "faq_category", "faq_category_assignment":
		return true
	}
	return false
}

// ResolveFaqTargets maps one admitted admin FAQ trigger to the FAQ variants
// whose projections may change. The category event locates the assigned FAQs;
// all other FAQ events address the FAQ identity directly.
func ResolveFaqTargets(ctx context.Context, q Queryer, envelope ChangeEnvelope) ([]FaqTarget, error) {
	switch envelope.Target.Kind {
	case "faq", "faq_variant", "faq_working_copy", "faq_revision",
		"faq_editorial_decision", "faq_category_assignment":
		locale := ""
		if envelope.Target.Locale != nil {
			locale = *envelope.Target.Locale
		}
		return []FaqTarget{{FaqID: envelope.Target.ID, Locale: locale}}, nil
	case "faq_category":
		rows, err := q.Query(ctx, `SELECT DISTINCT a.faq_id
 FROM faq_category_assignments a
 JOIN faqs f ON f.id=a.faq_id
 WHERE a.category_id=$1 AND f.deleted_at IS NULL
 ORDER BY a.faq_id`, envelope.Target.ID)
		if err != nil {
			return nil, fmt.Errorf("resolve admin FAQ category targets: %w", err)
		}
		defer rows.Close()
		var targets []FaqTarget
		for rows.Next() {
			var faq string
			if err := rows.Scan(&faq); err != nil {
				return nil, fmt.Errorf("resolve admin FAQ category targets: %w", err)
			}
			targets = append(targets, FaqTarget{FaqID: faq})
		}
		return targets, rows.Err()
	default:
		return nil, fmt.Errorf("kind %q has no admin FAQ target resolution", envelope.Target.Kind)
	}
}

// LoadTargetFaqs projects the current truth of the resolved FAQ targets.
// When a specific (faq, locale) target is missing or trashed:
//   - If the owning FAQ still has active variants, those active variants are
//     re-projected and the missing locale target is returned in missingVariants so
//     only that stale index key is removed.
//   - If the owning FAQ is trashed/purged or has no active variants left, its
//     faqId is returned in missingFamilies for full family removal.
func LoadTargetFaqs(ctx context.Context, q Queryer, targets []FaqTarget) (documents []AdminFaqDocument, missingFamilies []string, missingVariants []FaqTarget, err error) {
	documents = []AdminFaqDocument{}
	missingFamilies = []string{}
	missingVariants = []FaqTarget{}
	seenDocs := map[string]bool{}
	seenFamilies := map[string]bool{}
	seenVariants := map[string]bool{}

	ids := make([]string, 0, len(targets))
	seenIDs := make(map[string]bool, len(targets))
	for _, target := range targets {
		if target.FaqID == "" || seenIDs[target.FaqID] {
			continue
		}
		seenIDs[target.FaqID] = true
		ids = append(ids, target.FaqID)
	}
	if len(ids) == 0 {
		return documents, missingFamilies, missingVariants, nil
	}

	rowsByFaq := map[string][]AdminFaqTruthRow{}
	rows, e := q.Query(ctx, faqTruthSelect+` WHERE f.id = ANY($1::text[]) AND f.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY f.id, v.locale`, ids)
	if e != nil {
		return nil, nil, nil, fmt.Errorf("load admin FAQ projection truth: %w", e)
	}
	for rows.Next() {
		var truth AdminFaqTruthRow
		if e := rows.Scan(&truth.FaqID, &truth.ProjectID,
			&truth.Locale, &truth.State, &truth.Approved, &truth.Review,
			&truth.WCVersion, &truth.Title, &truth.Audience,
			&truth.Answer, &truth.UpdatedAt, &truth.CategoryIDs); e != nil {
			rows.Close()
			return nil, nil, nil, fmt.Errorf("load admin FAQ projection truth: %w", e)
		}
		rowsByFaq[truth.FaqID] = append(rowsByFaq[truth.FaqID], truth)
	}
	if e := rows.Err(); e != nil {
		rows.Close()
		return nil, nil, nil, fmt.Errorf("load admin FAQ projection truth: %w", e)
	}
	rows.Close()

	var collected []AdminFaqTruthRow
	seenRows := map[string]bool{}
	appendOnce := func(truth AdminFaqTruthRow) {
		key := truth.FaqID + "\x00" + truth.Locale
		if seenRows[key] {
			return
		}
		seenRows[key] = true
		collected = append(collected, truth)
	}

	for _, target := range targets {
		variants := rowsByFaq[target.FaqID]
		matching := make([]AdminFaqTruthRow, 0, len(variants))
		for _, truth := range variants {
			if target.Locale != "" && truth.Locale != target.Locale {
				continue
			}
			matching = append(matching, truth)
		}
		if len(matching) > 0 {
			for _, truth := range matching {
				appendOnce(truth)
			}
			continue
		}
		if target.Locale == "" {
			if !seenFamilies[target.FaqID] {
				seenFamilies[target.FaqID] = true
				missingFamilies = append(missingFamilies, target.FaqID)
			}
			continue
		}
		if len(variants) > 0 {
			for _, truth := range variants {
				appendOnce(truth)
			}
			vk := target.FaqID + "\x00" + target.Locale
			if !seenVariants[vk] {
				seenVariants[vk] = true
				missingVariants = append(missingVariants, target)
			}
		} else if !seenFamilies[target.FaqID] {
			seenFamilies[target.FaqID] = true
			missingFamilies = append(missingFamilies, target.FaqID)
		}
	}

	drawingTextsByProject, e := loadDrawingTextsByProjectForFaqs(ctx, q, collected)
	if e != nil {
		return nil, nil, nil, e
	}
	for _, truth := range collected {
		document, e := BuildAdminFaqDocumentWithDrawings(truth, drawingTextsByProject[truth.ProjectID])
		if e != nil {
			return nil, nil, nil, fmt.Errorf("build admin FAQ projection: %w", e)
		}
		if !seenDocs[document.DocumentKey] {
			seenDocs[document.DocumentKey] = true
			documents = append(documents, document)
		}
	}
	return documents, missingFamilies, missingVariants, nil
}

func loadDrawingTextsByProjectForFaqs(ctx context.Context, q Queryer, rows []AdminFaqTruthRow) (map[string]map[string]string, error) {
	byProject := map[string][][]byte{}
	for _, r := range rows {
		if len(r.Answer) > 0 {
			byProject[r.ProjectID] = append(byProject[r.ProjectID], r.Answer)
		}
	}
	out := make(map[string]map[string]string, len(byProject))
	for projectID, answers := range byProject {
		refs := CollectDrawingRefsFromRaw(answers...)
		if len(refs) == 0 {
			continue
		}
		loaded, err := LoadDrawingTexts(ctx, q, projectID, refs)
		if err != nil {
			return nil, err
		}
		if len(loaded) > 0 {
			out[projectID] = loaded
		}
	}
	return out, nil
}

// LoadProjectFaqs is the rebuild path: every active variant of every active
// FAQ of one project, straight from the editable truth tables.
func LoadProjectFaqs(ctx context.Context, q Queryer, projectID string) ([]AdminFaqDocument, error) {
	rows, err := q.Query(ctx, faqTruthSelect+` WHERE f.project_id=$1 AND f.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY f.id,v.locale`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin FAQ projection project truth: %w", err)
	}
	defer rows.Close()
	var truthRows []AdminFaqTruthRow
	var rawAnswers [][]byte
	for rows.Next() {
		var truth AdminFaqTruthRow
		if err := rows.Scan(&truth.FaqID, &truth.ProjectID,
			&truth.Locale, &truth.State, &truth.Approved, &truth.Review,
			&truth.WCVersion, &truth.Title, &truth.Audience,
			&truth.Answer, &truth.UpdatedAt, &truth.CategoryIDs); err != nil {
			return nil, fmt.Errorf("load admin FAQ projection project truth: %w", err)
		}
		truthRows = append(truthRows, truth)
		rawAnswers = append(rawAnswers, truth.Answer)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	drawingTexts, err := LoadDrawingTexts(ctx, q, projectID, CollectDrawingRefsFromRaw(rawAnswers...))
	if err != nil {
		return nil, err
	}
	documents := make([]AdminFaqDocument, 0, len(truthRows))
	for _, truth := range truthRows {
		document, err := BuildAdminFaqDocumentWithDrawings(truth, drawingTexts)
		if err != nil {
			return nil, fmt.Errorf("build admin FAQ projection: %w", err)
		}
		documents = append(documents, document)
	}
	return documents, nil
}

// ReaderFaqDocument is one reader index FAQ document. Field names are the
// closed reader-faq-document.schema.json shape.
type ReaderFaqDocument struct {
	Schema          string   `json:"schema"`
	Version         int      `json:"version"`
	Projection      string   `json:"projection"`
	DocumentKey     string   `json:"documentKey"`
	IndexID         string   `json:"indexId"`
	Kind            string   `json:"kind"`
	SiteID          string   `json:"siteId"`
	PublicationID   string   `json:"publicationId"`
	FaqID           string   `json:"faqId"`
	Revision        int64    `json:"revision"`
	Locale          string   `json:"locale"`
	ActualLocale    string   `json:"actualLocale"`
	LocaleFallback  bool     `json:"localeFallback"`
	Title           string   `json:"title"`
	BodyText        string   `json:"bodyText"`
	Route           string   `json:"route"`
	Audience        string   `json:"audience"`
	FaqCategoryKeys []string `json:"faqCategoryKeys"`
}

// ReaderFaqDocumentKeyFormat builds the reader FAQ logical key family.
func ReaderFaqDocumentKeyFormat(siteID, publicationID, faqID, locale string) string {
	return "rdrf:" + siteID + ":" + publicationID + ":" + faqID + ":" + locale
}

// ReaderFaqIndexKeyFormat builds the reader FAQ engine primary key.
func ReaderFaqIndexKeyFormat(siteID, publicationID, faqID, locale string) string {
	return fmt.Sprintf("rdrf-%d-%s-%d-%s-%d-%s-%s",
		len(siteID), siteID, len(publicationID), publicationID, len(faqID), faqID, locale)
}

// ReaderFaqIndexKeyFromLogical derives the engine key from a logical reader
// FAQ documentKey.
func ReaderFaqIndexKeyFromLogical(documentKey string) (string, bool) {
	parts := strings.Split(documentKey, ":")
	if len(parts) != 5 || parts[0] != "rdrf" {
		return "", false
	}
	return ReaderFaqIndexKeyFormat(parts[1], parts[2], parts[3], parts[4]), true
}

// ManifestFaq is one Manifest V1 FAQ entry: identity, exact revision, Locale
// result, Audience, question, route and the frozen payload resource.
type ManifestFaq struct {
	Scope     string `json:"scope"`
	ProjectID string `json:"projectId"`
	FaqID     string `json:"faqId"`
	Revision  int64  `json:"revision"`
	Locale    struct {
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

// PublicationFaqPayload is the frozen FAQ payload (V1 for Publication V1/V2,
// V3 for Publication V3) written by the snapshot transaction. Only the fields
// the reader projection needs are decoded.
type PublicationFaqPayload struct {
	Schema    string `json:"schema"`
	Version   int    `json:"version"`
	ProjectID string `json:"projectId"`
	FaqID     string `json:"faqId"`
	Revision  int64  `json:"revision"`
	Question  string `json:"question"`
	Audience  string `json:"audience"`
	Locale    struct {
		Target   string `json:"target"`
		Actual   string `json:"actual"`
		Fallback bool   `json:"fallback"`
	} `json:"locale"`
	Answer     json.RawMessage `json:"answer"`
	Categories []struct {
		CategoryID string `json:"categoryId"`
		Name       string `json:"name"`
	} `json:"categories"`
}

// FaqPayloadKey is the storage key of one payload row: the target Locale is
// part of the identity so two targets falling back to the same revision
// cannot collide.
func FaqPayloadKey(faqID, targetLocale string) string {
	return faqID + "\x00" + targetLocale
}

// FaqCategoryFilterKeyPattern is the opaque reader category filter key shape.
var FaqCategoryFilterKeyPattern = regexp.MustCompile(`^cat-[0-9a-f]{12}$`)

// FaqCategoryFilterKey mirrors the reader's opaque category filter key:
// cat-<first 12 hex of sha256(categoryId)>. Internal category ids never reach
// the reader index.
func FaqCategoryFilterKey(categoryID string) string {
	digest := sha256.Sum256([]byte(categoryID))
	return "cat-" + hex.EncodeToString(digest[:])[:12]
}

// BuildReaderFaqDocuments projects every manifest FAQ entry of one exact
// serving Publication. Identity headers are cross-checked against the gate
// ids, every payload is digest-verified and identity-checked before parsing,
// and category ids are reduced to opaque filter keys.
func BuildReaderFaqDocuments(siteID, publicationID string, manifestBytes []byte, payloads map[string][]byte) ([]ReaderFaqDocument, error) {
	return BuildReaderFaqDocumentsWithDrawings(siteID, publicationID, manifestBytes, payloads, nil)
}

// BuildReaderFaqDocumentsWithDrawings projects manifest FAQ entries while
// enriching drawingBlock nodes with preloaded drawing_revisions.extracted_text.
func BuildReaderFaqDocumentsWithDrawings(siteID, publicationID string, manifestBytes []byte, payloads map[string][]byte, drawingTexts map[string]string) ([]ReaderFaqDocument, error) {
	manifest, err := parseReaderPublicationManifest(siteID, publicationID, manifestBytes)
	if err != nil {
		return nil, err
	}
	expectedPayloadVersion := 1
	if manifest.Version == 3 {
		expectedPayloadVersion = 3
	}
	documents := make([]ReaderFaqDocument, 0, len(manifest.Faqs))
	seen := make(map[string]bool, len(manifest.Faqs))
	for _, entry := range manifest.Faqs {
		if entry.Scope != "project" {
			return nil, fmt.Errorf("publication FAQ %q scope %q is not project", entry.FaqID, entry.Scope)
		}
		if entry.ProjectID != manifest.Site.ProjectID {
			return nil, fmt.Errorf("publication FAQ %q projectId %q does not match site project", entry.FaqID, entry.ProjectID)
		}
		content, ok := payloads[FaqPayloadKey(entry.FaqID, entry.Locale.Target)]
		if !ok {
			return nil, fmt.Errorf("publication FAQ %q has no frozen payload for locale %q", entry.FaqID, entry.Locale.Target)
		}
		digest := sha256.Sum256(content)
		if hex.EncodeToString(digest[:]) != entry.Payload.SHA256 {
			return nil, fmt.Errorf("publication FAQ %q payload digest mismatch", entry.FaqID)
		}
		var payload PublicationFaqPayload
		if err := json.Unmarshal(content, &payload); err != nil {
			return nil, fmt.Errorf("parse publication FAQ %q payload: %w", entry.FaqID, err)
		}
		if payload.Schema != "faq-payload" || payload.Version != expectedPayloadVersion ||
			payload.FaqID != entry.FaqID || payload.Revision != entry.Revision ||
			payload.Locale.Target != entry.Locale.Target ||
			payload.Question != entry.Title || payload.Audience != entry.Audience ||
			payload.ProjectID != entry.ProjectID {
			return nil, fmt.Errorf("publication FAQ %q payload identity mismatch", entry.FaqID)
		}
		var answer any
		if len(payload.Answer) > 0 {
			if err := json.Unmarshal(payload.Answer, &answer); err != nil {
				return nil, fmt.Errorf("parse publication FAQ %q answer: %w", entry.FaqID, err)
			}
		}
		categoryKeys := make([]string, 0, len(payload.Categories))
		seenCategory := map[string]bool{}
		for _, category := range payload.Categories {
			key := FaqCategoryFilterKey(category.CategoryID)
			if seenCategory[key] {
				continue
			}
			seenCategory[key] = true
			categoryKeys = append(categoryKeys, key)
		}
		sort.Strings(categoryKeys)
		document := ReaderFaqDocument{
			Schema:          "search-projection",
			Version:         1,
			Projection:      "reader",
			DocumentKey:     ReaderFaqDocumentKeyFormat(siteID, publicationID, entry.FaqID, entry.Locale.Target),
			IndexID:         ReaderFaqIndexKeyFormat(siteID, publicationID, entry.FaqID, entry.Locale.Target),
			Kind:            "faq",
			SiteID:          siteID,
			PublicationID:   publicationID,
			FaqID:           entry.FaqID,
			Revision:        entry.Revision,
			Locale:          entry.Locale.Target,
			ActualLocale:    entry.Locale.Actual,
			LocaleFallback:  entry.Locale.Fallback,
			Title:           entry.Title,
			BodyText:        PlainTextWithDrawings(answer, drawingTexts),
			Route:           entry.Route,
			Audience:        entry.Audience,
			FaqCategoryKeys: categoryKeys,
		}
		if seen[document.DocumentKey] {
			return nil, fmt.Errorf("publication manifest carries duplicate reader FAQ %q", document.DocumentKey)
		}
		seen[document.DocumentKey] = true
		documents = append(documents, document)
	}
	sort.Slice(documents, func(i, j int) bool { return documents[i].DocumentKey < documents[j].DocumentKey })
	return documents, nil
}

// LoadPublicationFaqPayloads reads the immutable payload bytes of one exact
// Publication. The reader projection never re-resolves Core editorial rows.
func LoadPublicationFaqPayloads(ctx context.Context, q Queryer, publicationID string) (map[string][]byte, error) {
	rows, err := q.Query(ctx, `SELECT faq_id,locale,content FROM publication_faq_payloads WHERE publication_id=$1 ORDER BY faq_id,locale`, publicationID)
	if err != nil {
		return nil, fmt.Errorf("load publication FAQ payloads: %w", err)
	}
	defer rows.Close()
	payloads := map[string][]byte{}
	for rows.Next() {
		var faq, locale string
		var content []byte
		if err := rows.Scan(&faq, &locale, &content); err != nil {
			return nil, fmt.Errorf("load publication FAQ payloads: %w", err)
		}
		payloads[FaqPayloadKey(faq, locale)] = content
	}
	return payloads, rows.Err()
}

// BuildReaderFaqsForServing is the shared worker/rebuild path: load the
// publication's frozen payloads and project the manifest FAQ entries.
func BuildReaderFaqsForServing(ctx context.Context, q Queryer, siteID, publicationID string, manifestBytes []byte) ([]ReaderFaqDocument, error) {
	manifest, err := parseReaderPublicationManifest(siteID, publicationID, manifestBytes)
	if err != nil {
		return nil, err
	}
	payloads, err := LoadPublicationFaqPayloads(ctx, q, publicationID)
	if err != nil {
		return nil, err
	}
	rawPayloads := make([][]byte, 0, len(payloads))
	for _, raw := range payloads {
		rawPayloads = append(rawPayloads, raw)
	}
	drawingTexts, err := LoadDrawingTexts(ctx, q, manifest.Site.ProjectID, CollectDrawingRefsFromRaw(rawPayloads...))
	if err != nil {
		return nil, err
	}
	return BuildReaderFaqDocumentsWithDrawings(siteID, publicationID, manifestBytes, payloads, drawingTexts)
}
