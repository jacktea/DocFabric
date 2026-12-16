package core

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/oapi-codegen/nullable"
)

type faqDocumentRef struct {
	referenceID, documentID string
	targetBlockID           *string
}

// documentRef is a typed relation already defined by KDoc V1. FAQ never stores
// a second copy and never moves the referenced Document out of its Space.
// AI-generated FAQ source associations use the inline documentLink mark
// (ADR-063 D2), so both shapes resolve to one occurrence list.
func faqDocumentRefsIn(body any) []faqDocumentRef {
	// Normalize formal KDoc types (and nested named maps) into plain JSON maps,
	// exactly as the Snippet reference walker does.
	raw, err := json.Marshal(body)
	if err != nil {
		slog.Error("normalize FAQ document refs", "error", err)
		return nil
	}
	var normalized any
	if err := json.Unmarshal(raw, &normalized); err != nil {
		slog.Error("normalize FAQ document refs", "error", err)
		return nil
	}
	items := []faqDocumentRef{}
	var walk func(any)
	walk = func(value any) {
		node, ok := value.(map[string]any)
		if !ok {
			return
		}
		if node["type"] == "text" {
			marks, _ := node["marks"].([]any)
			for _, item := range marks {
				mark, _ := item.(map[string]any)
				if mark["type"] != "documentLink" {
					continue
				}
				attrs, _ := mark["attrs"].(map[string]any)
				reference, _ := attrs["occurrenceId"].(string)
				document, _ := attrs["documentId"].(string)
				if reference == "" || document == "" {
					continue
				}
				ref := faqDocumentRef{referenceID: reference, documentID: document}
				if block, ok := attrs["blockId"].(string); ok && block != "" {
					ref.targetBlockID = &block
				}
				items = append(items, ref)
			}
			return
		}
		if node["type"] == "documentRef" {
			reference, _ := node["id"].(string)
			attrs, _ := node["attrs"].(map[string]any)
			document, _ := attrs["documentId"].(string)
			if reference == "" || document == "" {
				return
			}
			ref := faqDocumentRef{referenceID: reference, documentID: document}
			if block, ok := attrs["blockId"].(string); ok && block != "" {
				ref.targetBlockID = &block
			}
			items = append(items, ref)
			return
		}
		content, _ := node["content"].([]any)
		for _, child := range content {
			walk(child)
		}
	}
	walk(normalized)
	return items
}

// A reference may only name a Document of the same Project that the acting
// principal can read. Missing, cross-Project and invisible targets share one
// 422 pointer and reveal neither title nor existence.
func (s *projectSession) validateFaqDocumentRefs(project string, body any) (*projectResponse, error) {
	refs := faqDocumentRefsIn(body)
	if len(refs) == 0 {
		return nil, nil
	}
	seen := make(map[string]struct{}, len(refs))
	ids := make([]string, 0, len(refs))
	for _, ref := range refs {
		if !idPattern.MatchString(ref.documentID) {
			return invalid("/answer"), nil
		}
		if _, dup := seen[ref.documentID]; !dup {
			seen[ref.documentID] = struct{}{}
			ids = append(ids, ref.documentID)
		}
	}
	// Same selectDocument projection, but one round-trip per distinct reference
	// set instead of one heavyweight query per ref inside the freeze/submit path.
	rows, err := s.tx.Query(s.ctx, selectDocument+" WHERE d.id = ANY($1) AND d.project_id=$3 AND d.deleted_at IS NULL", ids, s.principal, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := make(map[string]struct{}, len(ids))
	for rows.Next() {
		r, scanErr := scanDocument(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		found[r.id] = struct{}{}
		if r.role() == "" {
			return invalid("/answer"), nil
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, ok := found[id]; !ok {
			return invalid("/answer"), nil
		}
	}
	return nil, nil
}

// Snippet and Document references are revalidated together at every point that
// freezes or submits FAQ content, so an exact Revision never pins an invisible
// or cross-Project relation.
func (s *projectSession) validateFaqAnswerRefs(project, locale string, body any) (*projectResponse, error) {
	if reject, err := s.validateSnippetRefs(project, locale, body); reject != nil || err != nil {
		return reject, err
	}
	if reject, err := s.validateInlineDocumentTargets(project, body, "/answer"); reject != nil || err != nil {
		return reject, err
	}
	return s.validateFaqDocumentRefs(project, body)
}

func (s *projectSession) validateFaqAnswerRefsByID(id, locale string, body any) (*projectResponse, error) {
	var project string
	if err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM faqs WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project); err != nil {
		return nil, err
	}
	return s.validateFaqAnswerRefs(project, locale, body)
}

func faqSummary(body any) string {
	text := strings.TrimSpace(search.PlainText(body))
	runes := []rune(text)
	if len(runes) > 200 {
		return string(runes[:200])
	}
	return text
}

func faqRelatedDocumentState(r documentRow) coreapi.FaqRelatedDocumentState {
	switch {
	case r.spaceArchived || r.projectArchived:
		return coreapi.FaqRelatedDocumentState("archived")
	default:
		return coreapi.FaqRelatedDocumentState("available")
	}
}

// Display metadata uses the FAQ Locale when the target Document has that
// variant and otherwise the first Locale in byte order. This is admin display
// resolution only; it never becomes a publication locale-fallback decision.
func faqRelatedDocumentMetadataTx(ctx context.Context, tx pgx.Tx, documentID, locale string) (string, string, error) {
	var title string
	var body []byte
	err := tx.QueryRow(ctx, `SELECT w.title,w.body FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.locale=$2 AND v.deleted_at IS NULL`, documentID, locale).Scan(&title, &body)
	if errors.Is(err, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `SELECT w.title,w.body FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.deleted_at IS NULL ORDER BY v.locale COLLATE "C" LIMIT 1`, documentID).Scan(&title, &body)
	}
	if err != nil {
		return "", "", err
	}
	var parsed any
	if json.Unmarshal(body, &parsed) != nil {
		return title, "", nil
	}
	return title, faqSummary(parsed), nil
}

func resolveFaqDocumentTx(ctx context.Context, tx pgx.Tx, principal, project, locale string, ref faqDocumentRef) (coreapi.FaqRelatedDocument, error) {
	item := coreapi.FaqRelatedDocument{
		ReferenceId:   coreapi.Id(ref.referenceID),
		DocumentId:    coreapi.Id(ref.documentID),
		Title:         nullable.NewNullNullable[coreapi.Name](),
		SpaceId:       nullable.NewNullNullable[coreapi.Id](),
		TargetBlockId: nullable.NewNullNullable[coreapi.Id](),
	}
	if ref.targetBlockID != nil {
		item.TargetBlockId = nullable.NewNullableWithValue(coreapi.Id(*ref.targetBlockID))
	}
	r, err := scanDocument(tx.QueryRow(ctx, selectDocument+" WHERE d.id=$1 AND d.project_id=$3 AND d.deleted_at IS NULL", ref.documentID, principal, project))
	if errors.Is(err, pgx.ErrNoRows) {
		item.State = coreapi.FaqRelatedDocumentState("missing")
		return item, nil
	}
	if err != nil {
		return item, err
	}
	if r.role() == "" {
		item.State = coreapi.FaqRelatedDocumentState("unavailable")
		return item, nil
	}
	item.State = faqRelatedDocumentState(r)
	title, summary, err := faqRelatedDocumentMetadataTx(ctx, tx, r.id, locale)
	if err != nil {
		return item, err
	}
	item.Title = nullable.NewNullableWithValue(coreapi.Name(title))
	item.SpaceId = nullable.NewNullableWithValue(coreapi.Id(r.space))
	if summary != "" {
		item.Summary = &summary
	}
	return item, nil
}

func (s *projectSession) faqRelatedDocumentMetadata(documentID, locale string) (string, string, error) {
	return faqRelatedDocumentMetadataTx(s.ctx, s.tx, documentID, locale)
}

func (s *projectSession) resolveFaqDocument(project, locale string, ref faqDocumentRef) (coreapi.FaqRelatedDocument, error) {
	return resolveFaqDocumentTx(s.ctx, s.tx, s.principal, project, locale, ref)
}

func (s *projectSession) faqRelatedDocuments(id string, q url.Values) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/faqId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM faqs WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	_, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	locale := q.Get("locale")
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	var activeVariant bool
	if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL)", id, locale).Scan(&activeVariant); err != nil {
		return nil, err
	}
	if !activeVariant {
		return problem("NOT_FOUND"), nil
	}
	var revision *int
	if raw, ok := q["revision"]; ok {
		n, e := strconv.ParseInt(raw[0], 10, 64)
		if e != nil || n < 1 || n > 9007199254740991 {
			return invalid("/revision"), nil
		}
		value := int(n)
		revision = &value
	}
	result := coreapi.FaqRelatedDocuments{
		FaqId:    coreapi.Id(id),
		Locale:   coreapi.Locale(locale),
		Revision: nullable.NewNullNullable[coreapi.NullableRevisionNumber](),
		Items:    []coreapi.FaqRelatedDocument{},
	}
	var body []byte
	if revision != nil {
		err = s.tx.QueryRow(s.ctx, "SELECT answer FROM faq_revisions WHERE faq_id=$1 AND locale=$2 AND revision_no=$3", id, locale, *revision).Scan(&body)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		result.Source = coreapi.FaqRelatedDocumentsSource("revision")
		result.Revision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*revision))
	} else {
		err = s.tx.QueryRow(s.ctx, "SELECT answer FROM faq_working_copies WHERE faq_id=$1 AND locale=$2", id, locale).Scan(&body)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		result.Source = coreapi.FaqRelatedDocumentsSource("working_copy")
	}
	var answer any
	if err = json.Unmarshal(body, &answer); err != nil {
		return nil, err
	}
	for _, ref := range faqDocumentRefsIn(answer) {
		item, e := s.resolveFaqDocument(project, locale, ref)
		if e != nil {
			return nil, e
		}
		result.Items = append(result.Items, item)
	}
	return &projectResponse{status: 200, body: result}, nil
}

func (p *projectResponse) VisitGetFaqRelatedDocumentsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (a *API) GetFaqRelatedDocuments(ctx context.Context, r coreapi.GetFaqRelatedDocumentsRequestObject) (coreapi.GetFaqRelatedDocumentsResponseObject, error) {
	return a.projectOperation(ctx, "faq-related-documents", r.FaqId, r)
}
