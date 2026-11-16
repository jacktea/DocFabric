package core

import (
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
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

func (r *publicationReferences) check(kind, id, actual, target string, revision int64, body map[string]any) error {
	key := normalizeLocale(target)
	// The snapshot producer will build these bindings in P2-T049. Refuse
	// inline content here even if it entered storage through another version.
	if links, _ := kdoc.InspectDocumentLinks(body); len(links) > 0 {
		r.blocked = true
	}
	for _, ref := range kdocHealthRefs(body) {
		if ref.referenceType != coreapi.HealthReferenceTypeDocumentReference {
			continue
		}
		pin := r.funnel.pinned[key][ref.targetID]
		if pin != nil && (ref.anchor == "" || hasBlockId(pin.body, ref.anchor)) {
			continue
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
		row, err := r.readableDocument(ref.targetID)
		if err != nil {
			return err
		}
		item := coreapi.PublicationReferenceDiagnostic{
			SourceKind: coreapi.PublicationReferenceDiagnosticSourceKind(kind),
			SourceId:   id, Revision: int(revision), ActualLocale: actual, TargetLocale: target,
			BlockId: ref.blockID, Pointer: ref.pointer, Reason: "target_unavailable",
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
		byBlock := map[string]map[string]any{}
		byOccurrence := map[string]map[string]any{}
		for _, b := range bindingEntries(bindings, "documents") {
			if id, present := b["occurrenceId"]; present {
				occurrenceID, _ := id.(string)
				if occurrenceID == "" || byOccurrence[occurrenceID] != nil {
					return false
				}
				byOccurrence[occurrenceID] = b
				continue
			}
			block, _ := b["blockId"].(string)
			if block == "" || byBlock[block] != nil {
				return false
			}
			byBlock[block] = b
		}
		links, _ := kdoc.InspectDocumentLinks(body)
		if len(links) != len(byOccurrence) {
			return false
		}
		matches := func(binding map[string]any, documentID, anchor string) bool {
			if binding == nil || binding["documentId"] != documentID || binding["targetLocale"] != locale {
				return false
			}
			target := closure.documents[normalizeLocale(locale)][documentID]
			return target != nil && (anchor == "" || hasBlockId(target, anchor))
		}
		for id, link := range links {
			b := byOccurrence[id]
			if b["blockId"] != link.SourceBlockID || !matches(b, link.DocumentID, link.BlockID) {
				return false
			}
		}
		for _, ref := range kdocHealthRefs(body) {
			if ref.referenceType != coreapi.HealthReferenceTypeDocumentReference {
				continue
			}
			if !matches(byBlock[ref.blockID], ref.targetID, ref.anchor) {
				return false
			}
			delete(byBlock, ref.blockID)
		}
		return len(byBlock) == 0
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
		if json.Unmarshal(files[path], &payload) != nil || !check(payload, "answer", locale) {
			return false
		}
	}
	return true
}
