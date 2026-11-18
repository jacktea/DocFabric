package core

import (
	"encoding/json"
	"errors"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/oapi-codegen/nullable"
)

const publicationDiagnosticLimit = 100

// Reference diagnostics use the exact selected bodies. Only the explanation
// and locations are permission-filtered. Any broken occurrence blocks.
type publicationReferences struct {
	session *projectSession
	project string
	funnel  *pinnedFunnel
	read    map[string]documentRow
	items   []coreapi.PublicationReferenceDiagnostic
	blocked bool
	more    bool
}

func (r *publicationReferences) readableDocument(id string) (documentRow, error) {
	if row, ok := r.read[id]; ok {
		return row, nil
	}
	row, err := scanDocument(r.session.tx.QueryRow(r.session.ctx, selectDocument+" WHERE d.id=$1 AND d.project_id=$3", id, r.session.principal, r.project))
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return row, err
	}
	r.read[id] = row
	return row, nil
}

func (r *publicationReferences) sourceTitle(kind, id, actual string, revision int64) (string, error) {
	var title string
	var err error
	switch kind {
	case "document":
		err = r.session.tx.QueryRow(r.session.ctx, `SELECT title FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3`, id, actual, revision).Scan(&title)
		if errors.Is(err, pgx.ErrNoRows) {
			err = r.session.tx.QueryRow(r.session.ctx, `SELECT title FROM document_working_copies WHERE document_id=$1 AND locale=$2`, id, actual).Scan(&title)
		}
	case "faq":
		err = r.session.tx.QueryRow(r.session.ctx, `SELECT question FROM faq_revisions WHERE faq_id=$1 AND locale=$2 AND revision_no=$3`, id, actual, revision).Scan(&title)
	case "snippet":
		err = r.session.tx.QueryRow(r.session.ctx, `SELECT name FROM snippets WHERE id=$1 AND project_id=$2`, id, r.project).Scan(&title)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return title, err
}

func (r *publicationReferences) targetTitle(id, targetLocale, actualLocale string) (string, error) {
	var title string
	if targetLocale != "" {
		err := r.session.tx.QueryRow(r.session.ctx, `SELECT dr.title FROM document_variants dv JOIN document_revisions dr ON dr.document_id=dv.document_id AND dr.locale=dv.locale AND dr.revision_no=dv.approved_revision WHERE dv.document_id=$1 AND dv.locale=$2`, id, targetLocale).Scan(&title)
		if err == nil {
			return title, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
		err = r.session.tx.QueryRow(r.session.ctx, `SELECT title FROM document_working_copies WHERE document_id=$1 AND locale=$2`, id, targetLocale).Scan(&title)
		if err == nil {
			return title, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
	}
	if actualLocale != "" && actualLocale != targetLocale {
		err := r.session.tx.QueryRow(r.session.ctx, `SELECT title FROM document_working_copies WHERE document_id=$1 AND locale=$2`, id, actualLocale).Scan(&title)
		if err == nil {
			return title, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
	}
	err := r.session.tx.QueryRow(r.session.ctx, `SELECT title FROM document_working_copies WHERE document_id=$1 ORDER BY locale COLLATE "C" LIMIT 1`, id).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return title, err
}

func (r *publicationReferences) check(kind, id, actual, target string, revision int64, body map[string]any) error {
	key := normalizeLocale(target)
	sourceTitle := ""
	sourceTitleLoaded := false
	for _, ref := range kdocHealthRefs(body) {
		if ref.referenceType != coreapi.HealthReferenceTypeDocumentReference {
			continue
		}
		pin := r.funnel.pinned[key][ref.targetID]
		if pin != nil && (ref.anchor == "" || hasBlockId(pin.body, ref.anchor)) {
			if ref.occurrenceID == "" {
				continue
			}
			target, err := r.readableDocument(ref.targetID)
			if err != nil {
				return err
			}
			if target.role() != "" {
				continue
			}
		}
		r.blocked = true
		if kind == "document" {
			source, err := r.readableDocument(id)
			if err != nil {
				return err
			}
			if source.role() == "" {
				continue
			}
		}
		// FAQ and Snippet follow the same Project-level read admission
		// already required for this operation.
		if len(r.items) == publicationDiagnosticLimit {
			r.more = true
			continue
		}
		if !sourceTitleLoaded {
			var titleErr error
			sourceTitle, titleErr = r.sourceTitle(kind, id, actual, revision)
			if titleErr != nil {
				return titleErr
			}
			sourceTitleLoaded = true
		}
		row, err := r.readableDocument(ref.targetID)
		if err != nil {
			return err
		}
		item := coreapi.PublicationReferenceDiagnostic{
			SourceKind: coreapi.PublicationReferenceDiagnosticSourceKind(kind),
			SourceId:   id, Revision: int(revision), ActualLocale: actual, TargetLocale: target,
			BlockId: ref.blockID, Pointer: ref.pointer, Reason: "target_unavailable",
			SourceTitle:  nullableText(sourceTitle),
			TargetTitle:  nullable.NewNullNullable[string](),
			BlockExcerpt: nullable.NewNullNullable[string](),
		}
		if ref.occurrenceID != "" {
			item.OccurrenceId = &ref.occurrenceID
		}
		if row.role() != "" {
			item.TargetDocumentId = &row.id
			switch {
			case pin != nil:
				item.Reason = "anchor_missing"
			case row.spaceArchived:
				item.Reason = "target_archived"
			case r.funnel.excluded[key][ref.targetID] != "":
				item.Reason = r.funnel.excluded[key][ref.targetID]
			default:
				item.Reason = "source_excluded"
			}
			title, titleErr := r.targetTitle(row.id, target, actual)
			if titleErr != nil {
				return titleErr
			}
			item.TargetTitle = nullableText(title)
			item.BlockExcerpt = nullableText(extractBlockExcerpt(body, ref.blockID, ref.pointer))
		}
		r.items = append(r.items, item)
	}
	return nil
}

func (r *publicationReferences) rejection() *projectResponse {
	response := snapshotIssues([2]string{"/references", "inconsistent"})
	body := response.body.(map[string]any)
	body["referenceDiagnostics"] = r.items
	body["diagnosticsTruncated"] = r.more
	return response
}

// ValidPublicationDocumentReferences checks the actual immutable build inputs,
// including FAQ bytes already digest-checked by the Worker. It never looks
// up live targets or reuses a UI/preflight verdict.
func ValidPublicationDocumentReferences(raw []byte, files map[string][]byte) bool {
	var manifest map[string]any
	if json.Unmarshal(raw, &manifest) != nil {
		return false
	}
	closure := publicationHealthClosure(manifest)
	check := func(entry map[string]any, bodyKey, locale string) bool {
		body, _ := entry[bodyKey].(map[string]any)
		if verdict, _ := documentValidator.Validate(body); verdict != kdoc.VerdictValid {
			return false
		}
		bindings, _ := entry["bindings"].(map[string]any)
		return checkFrozenDocumentReferences(closure, body, bindings, locale, func(string, string, coreapi.PublicationHealthReason) {})
	}
	for _, doc := range manifestEntries(manifest["documents"]) {
		locale, _ := manifestLocale(doc)
		if !check(doc, "body", locale) {
			return false
		}
	}
	for _, snippet := range manifestEntries(manifest["snippets"]) {
		locale, _ := snippet["locale"].(string)
		if !check(snippet, "body", locale) {
			return false
		}
	}
	for _, faq := range manifestEntries(manifest["faqs"]) {
		locale, _ := manifestLocale(faq)
		resource, _ := faq["payload"].(map[string]any)
		path, _ := resource["path"].(string)
		var payload map[string]any
		if json.Unmarshal(files[path], &payload) != nil || !check(unwrapFAQPayload(payload), "answer", locale) {
			return false
		}
	}
	return true
}

// unwrapFAQPayload returns the V1 payload inside a Reader V2 FAQ wrapper. The
// wrapper is the distributed byte identity; all content and binding checks use
// the projected V1 body it carries.
func unwrapFAQPayload(payload map[string]any) map[string]any {
	if payload["schema"] == "faq-payload" && payload["version"] == float64(2) {
		if inner, ok := payload["payload"].(map[string]any); ok {
			return inner
		}
	}
	return payload
}

// The Worker and frozen audit use the same exact binding checks. Block
// references and inline occurrences have distinct identity spaces.
func checkFrozenDocumentReferences(closure *publicationClosure, body map[string]any, bindings map[string]any, locale string, issue func(string, string, coreapi.PublicationHealthReason)) bool {
	type identity struct{ block, occurrence string }
	keyFor := func(block, occurrence string) identity {
		if occurrence != "" {
			return identity{occurrence: occurrence}
		}
		return identity{block: block}
	}
	pins := map[identity]map[string]any{}
	valid := true
	report := func(pointer, target string, reason coreapi.PublicationHealthReason) {
		valid = false
		issue(pointer, target, reason)
	}
	for i, pin := range bindingEntries(bindings, "documents") {
		block, _ := pin["blockId"].(string)
		occurrence, _ := pin["occurrenceId"].(string)
		doc, _ := pin["documentId"].(string)
		key := keyFor(block, occurrence)
		_, hasOccurrence := pin["occurrenceId"]
		if block == "" || (hasOccurrence && occurrence == "") || pins[key] != nil {
			report("/bindings/documents/"+strconv.Itoa(i), doc, coreapi.InvalidDocumentBinding)
			continue
		}
		pins[key] = pin
	}
	for _, ref := range kdocHealthRefs(body) {
		if ref.referenceType != coreapi.HealthReferenceTypeDocumentReference {
			continue
		}
		key := keyFor(ref.blockID, ref.occurrenceID)
		pin := pins[key]
		delete(pins, key)
		pointer := ref.pointer
		if ref.occurrenceID == "" {
			pointer = "/blocks/" + ref.blockID
		}
		if pin == nil || pin["blockId"] != ref.blockID || pin["documentId"] != ref.targetID || pin["targetLocale"] != locale {
			report(pointer, ref.targetID, coreapi.InvalidDocumentBinding)
			continue
		}
		target := closure.documents[normalizeLocale(locale)][ref.targetID]
		switch {
		case target == nil:
			report(pointer, ref.targetID, coreapi.MissingManifestDocument)
		case ref.anchor != "" && !hasBlockId(target, ref.anchor):
			report(pointer, ref.targetID, coreapi.MissingAnchor)
		}
	}
	for _, pin := range pins {
		block, _ := pin["blockId"].(string)
		doc, _ := pin["documentId"].(string)
		report("/blocks/"+block, doc, coreapi.InvalidDocumentBinding)
	}
	return valid
}
