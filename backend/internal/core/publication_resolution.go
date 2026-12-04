package core

// P3-T033 build-time resolution for author-centric document links and frozen
// excerpts (ADR-055). Nothing here re-resolves at read time: the resolved
// bindings and excerpts are frozen into Publication V2, while the diagnostics
// are stored once per snapshot for the authenticated publisher read model.
//
// Document links degrade to the author's text when the target is outside this
// Publication's visible set; they never block generation. documentRef blocks
// freeze the exact approved target block into excerpts[]; an unavailable
// target writes a target-less available:false entry and a masked diagnostic.

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// excerptBindingBlockTypes can never be frozen into a text excerpt: they carry
// their own immutable dependency, a nested reference or arbitrary provider
// content. Their presence anywhere in the target subtree fails the excerpt.
var excerptBindingBlockTypes = map[string]bool{
	"image": true, "attachment": true, "snippetRef": true,
	"documentRef": true, "apiRef": true, "embed": true, "drawingBlock": true,
}

type sourceMode int

const (
	sourceDocumentMode sourceMode = iota
	sourceSnippetMode
	sourceFAQMode
)

type publicationLinkCounts struct {
	resolved, textOnly, anchorMissing int
}

type publicationExcerptCounts struct {
	total, available, unavailable, bindingUnsupported, scopeRestricted int
	outsideSources, audienceRisk                                       int
}

// excerptResolution is one (document, locale, block) target result. A masked
// result never carries a title, revision, audience or content.
type excerptResolution struct {
	available bool
	reason    coreapi.PublicationReferenceDiagnosticReason
	masked    bool
	// outsideSources marks an available excerpt whose target is not listed in
	// this Site's sources although both the Space and the Document are
	// ordinary inherit scopes.
	outsideSources bool
	documentID     string
	title          string
	revision       int64
	audience       string
	content        []map[string]any
}

type sourceResolution struct {
	bindings []map[string]any
}

var errDuplicateExcerptSource = errors.New("duplicate excerpt source block")

const publicationDiagnosticLimit = 100

type publicationResolver struct {
	session  *projectSession
	project  string
	site     string
	public   bool
	funnel   *pinnedFunnel
	readable map[string]documentRow
	targets  map[string]*excerptResolution

	links       publicationLinkCounts
	excerpts    publicationExcerptCounts
	entries     []map[string]any
	seenSources map[string]bool
	diagnostics []coreapi.PublicationReferenceDiagnostic
	exposures   []audienceExposure
}

func newPublicationResolver(s *projectSession, project, site string, draft coreapi.SiteDraft, funnel *pinnedFunnel) *publicationResolver {
	return &publicationResolver{
		session: s, project: project, site: site, public: draft.AccessMode == "public", funnel: funnel,
		readable: map[string]documentRow{}, targets: map[string]*excerptResolution{},
		entries: []map[string]any{}, seenSources: map[string]bool{},
		diagnostics: []coreapi.PublicationReferenceDiagnostic{}, exposures: []audienceExposure{},
	}
}

// loadPinnedBodies reads every visible (document, target locale) exact
// approved body once. Revisions are immutable, so a concurrent approval can
// never change what this snapshot freezes.
func (s *projectSession) loadPinnedBodies(funnel *pinnedFunnel, targets []string) error {
	for _, key := range targetKeys(targets) {
		for document, pin := range funnel.pinned[key] {
			var body []byte
			if err := s.tx.QueryRow(s.ctx, "SELECT body FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3", document, pin.actual, pin.revision).Scan(&body); err != nil {
				return err
			}
			pin.body = map[string]any{}
			if err := json.Unmarshal(body, &pin.body); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *publicationResolver) readableDocument(id string) (documentRow, error) {
	if row, ok := r.readable[id]; ok {
		return row, nil
	}
	row, err := scanDocument(r.session.tx.QueryRow(r.session.ctx, selectDocument+" WHERE d.id=$1 AND d.project_id=$3 AND d.deleted_at IS NULL", id, r.session.principal, r.project))
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return row, err
	}
	if errors.Is(err, pgx.ErrNoRows) {
		row = documentRow{}
	}
	r.readable[id] = row
	return row, nil
}

// targetTitle is the diagnostic-only display title: the approved target title,
// then the current draft, then any locale. It never enters the manifest.
func (r *publicationResolver) targetTitle(id, locale string) (string, error) {
	var title string
	err := r.session.tx.QueryRow(r.session.ctx, `SELECT dr.title FROM document_variants dv JOIN document_revisions dr ON dr.document_id=dv.document_id AND dr.locale=dv.locale AND dr.revision_no=dv.approved_revision WHERE dv.document_id=$1 AND dv.locale=$2 AND dv.deleted_at IS NULL`, id, locale).Scan(&title)
	if err == nil {
		return title, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	err = r.session.tx.QueryRow(r.session.ctx, `SELECT w.title FROM document_working_copies w JOIN document_variants dv USING(document_id,locale) WHERE w.document_id=$1 AND w.locale=$2 AND dv.deleted_at IS NULL`, id, locale).Scan(&title)
	if err == nil {
		return title, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	err = r.session.tx.QueryRow(r.session.ctx, `SELECT w.title FROM document_working_copies w JOIN document_variants dv USING(document_id,locale) WHERE w.document_id=$1 AND dv.deleted_at IS NULL ORDER BY w.locale COLLATE "C" LIMIT 1`, id).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return title, err
}

// excerptTarget resolves one documentRef target. The order is deliberate: a
// caller-unreadable target is masked before any archive or permission reason
// can leak whether the target exists.
func (r *publicationResolver) excerptTarget(documentID, locale, blockID string) (excerptResolution, error) {
	key := documentID + "\x00" + locale + "\x00" + blockID
	if cached, ok := r.targets[key]; ok {
		return *cached, nil
	}
	res := excerptResolution{documentID: documentID}
	store := func() (excerptResolution, error) {
		r.targets[key] = &res
		return res, nil
	}
	row, err := r.readableDocument(documentID)
	if err != nil {
		return res, err
	}
	if row.id == "" || row.role() == "" {
		res.reason = coreapi.PublicationReferenceTargetUnavailable
		res.masked = true
		return store()
	}
	if row.projectArchived || row.spaceArchived {
		res.reason = coreapi.PublicationReferenceTargetArchived
		res.title, err = r.targetTitle(documentID, locale)
		if err != nil {
			return res, err
		}
		return store()
	}
	included := r.funnel.sourceSpaces[row.space] || r.funnel.sourceDocuments[documentID]
	restricted := row.spaceMode != "inherit" || row.docMode != "inherit"
	if restricted && !included {
		res.reason = coreapi.PublicationReferenceExcerptScopeRestricted
		res.title, err = r.targetTitle(documentID, locale)
		if err != nil {
			return res, err
		}
		return store()
	}
	var state string
	var approved *int64
	err = r.session.tx.QueryRow(r.session.ctx, "SELECT editorial_state,approved_revision FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL", documentID, locale).Scan(&state, &approved)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		res.reason = coreapi.PublicationReferenceLocaleHidden
		res.title, err = r.targetTitle(documentID, locale)
		if err != nil {
			return res, err
		}
		return store()
	case err != nil:
		return res, err
	case state == "archived":
		res.reason = coreapi.PublicationReferenceTargetArchived
		res.title, err = r.targetTitle(documentID, locale)
		if err != nil {
			return res, err
		}
		return store()
	case approved == nil || *approved == 0:
		res.reason = coreapi.PublicationReferenceTargetUnapproved
		res.title, err = r.targetTitle(documentID, locale)
		if err != nil {
			return res, err
		}
		return store()
	}
	var title, audience string
	var raw []byte
	err = r.session.tx.QueryRow(r.session.ctx, "SELECT title,audience,body FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3", documentID, locale, *approved).Scan(&title, &audience, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		res.reason = coreapi.PublicationReferenceTargetUnavailable
		res.masked = true
		return store()
	}
	if err != nil {
		return res, err
	}
	body := map[string]any{}
	if json.Unmarshal(raw, &body) != nil {
		res.reason = coreapi.PublicationReferenceTargetUnavailable
		res.masked = true
		return store()
	}
	res.title, res.revision, res.audience = title, *approved, audience
	located := findBlockByID(body, blockID)
	if located == nil {
		res.reason = coreapi.PublicationReferenceAnchorMissing
		return store()
	}
	if !excerptSubtreeSupported(located.node) {
		res.reason = coreapi.PublicationReferenceExcerptBindingUnsupported
		return store()
	}
	res.available = true
	res.outsideSources = !included && !restricted
	res.content = []map[string]any{normalizeExcerptBlock(located.node)}
	return store()
}

// excerptSubtreeSupported rejects any binding-type block in the excerpt
// subtree. Recursion is never attempted: the first binding block fails the
// whole excerpt (ADR-055 §5).
func excerptSubtreeSupported(node map[string]any) bool {
	nodeType, _ := node["type"].(string)
	if excerptBindingBlockTypes[nodeType] {
		return false
	}
	children, _ := node["content"].([]any)
	for _, child := range children {
		nested, ok := child.(map[string]any)
		if !ok {
			continue
		}
		if !excerptSubtreeSupported(nested) {
			return false
		}
	}
	return true
}

// normalizeExcerptBlock deep-copies the frozen subtree and lowers link and
// documentLink marks to their author text. Every other format is preserved.
func normalizeExcerptBlock(node map[string]any) map[string]any {
	out := make(map[string]any, len(node))
	for key, value := range node {
		if key == "marks" {
			marks, _ := value.([]any)
			kept := []any{}
			for _, raw := range marks {
				mark, _ := raw.(map[string]any)
				switch mark["type"] {
				case "link", "documentLink":
					continue
				}
				kept = append(kept, normalizeExcerptValue(mark))
			}
			if len(kept) > 0 {
				out[key] = kept
			}
			continue
		}
		out[key] = normalizeExcerptValue(value)
	}
	return out
}

func normalizeExcerptValue(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		return normalizeExcerptBlock(typed)
	case []any:
		out := make([]any, 0, len(typed))
		for _, item := range typed {
			out = append(out, normalizeExcerptValue(item))
		}
		return out
	default:
		return value
	}
}

func referenceDiagnosticKind(value coreapi.PublicationReferenceDiagnosticReferenceKind) *coreapi.PublicationReferenceDiagnosticReferenceKind {
	return &value
}

// resolveSource scans one exact source body. Document sources freeze excerpts;
// snippet sources keep a target-less unavailable entry so the V2 closure stays
// complete while FAQ/Snippet excerpting stays out of the first version. FAQ
// payloads keep V1 bindings only and produce no excerpt entry.
func (r *publicationResolver) resolveSource(mode sourceMode, kind, id, actual, target string, revision int64, body map[string]any, sourceTitle string) (sourceResolution, error) {
	key := normalizeLocale(target)
	out := sourceResolution{}
	for _, ref := range kdocHealthRefs(body) {
		switch ref.referenceType {
		case coreapi.HealthReferenceTypeBlockLink:
			if ref.targetID == "" || !hasBlockId(body, ref.targetID) {
				r.links.anchorMissing++
			}
		case coreapi.HealthReferenceTypeDocumentReference:
			if ref.occurrenceID != "" {
				binding, resolved, reason, row, err := r.resolveDocumentLink(key, target, ref)
				if err != nil {
					return out, err
				}
				if resolved {
					out.bindings = append(out.bindings, binding)
					r.links.resolved++
					continue
				}
				r.links.textOnly++
				if reason == coreapi.PublicationReferenceAnchorMissing {
					r.links.anchorMissing++
				}
				r.diagnostics = append(r.diagnostics, r.documentLinkDiagnostic(kind, id, actual, target, revision, body, sourceTitle, ref, reason, row))
				continue
			}
			switch mode {
			case sourceSnippetMode:
				excerptKey := ref.blockID + "\x00" + key
				if r.seenSources[excerptKey] {
					return out, errDuplicateExcerptSource
				}
				r.seenSources[excerptKey] = true
				// Snippet excerpting is out of the first version. The entry
				// still exists so the V2 closure stays complete for every
				// manifest documentRef, and it never carries target identity.
				// It counts as unavailable so the publisher sees the warning.
				r.excerpts.total++
				r.excerpts.unavailable++
				r.entries = append(r.entries, map[string]any{"sourceBlockId": ref.blockID, "sourceLocale": target, "available": false})
			case sourceFAQMode:
				if binding, ok := r.visibleDocumentBinding(key, target, ref); ok {
					out.bindings = append(out.bindings, binding)
				}
			default:
				binding, err := r.resolveExcerptSource(id, actual, target, revision, body, sourceTitle, ref)
				if err != nil {
					return out, err
				}
				if binding != nil {
					out.bindings = append(out.bindings, binding)
				}
			}
		}
	}
	return out, nil
}

// resolveDocumentLink binds an inline occurrence only when the exact target is
// in this Publication's visible set and its anchor exists. Everything else
// degrades to the author text.
func (r *publicationResolver) resolveDocumentLink(key, target string, ref healthRef) (map[string]any, bool, coreapi.PublicationReferenceDiagnosticReason, documentRow, error) {
	pin := r.funnel.pinned[key][ref.targetID]
	if pin != nil && (ref.anchor == "" || hasBlockId(pin.body, ref.anchor)) {
		return map[string]any{
			"blockId": ref.blockID, "occurrenceId": ref.occurrenceID,
			"documentId": ref.targetID, "targetLocale": target,
		}, true, "", documentRow{}, nil
	}
	row, err := r.readableDocument(ref.targetID)
	if err != nil {
		return nil, false, "", documentRow{}, err
	}
	switch {
	case row.id == "" || row.role() == "":
		return nil, false, coreapi.PublicationReferenceTargetUnavailable, documentRow{}, nil
	case pin != nil:
		return nil, false, coreapi.PublicationReferenceAnchorMissing, row, nil
	case row.projectArchived || row.spaceArchived:
		return nil, false, coreapi.PublicationReferenceTargetArchived, row, nil
	case r.funnel.excluded[key][ref.targetID] != "":
		return nil, false, r.funnel.excluded[key][ref.targetID], row, nil
	default:
		return nil, false, coreapi.PublicationReferenceSourceExcluded, row, nil
	}
}

// visibleDocumentBinding is the V1-compatible binding retained for documentRef
// blocks inside FAQ payloads, which never produce excerpts in this version.
func (r *publicationResolver) visibleDocumentBinding(key, target string, ref healthRef) (map[string]any, bool) {
	pin := r.funnel.pinned[key][ref.targetID]
	if pin == nil || (ref.anchor != "" && !hasBlockId(pin.body, ref.anchor)) {
		return nil, false
	}
	return map[string]any{"blockId": ref.blockID, "documentId": ref.targetID, "targetLocale": target}, true
}

func (r *publicationResolver) resolveExcerptSource(id, actual, target string, revision int64, body map[string]any, sourceTitle string, ref healthRef) (map[string]any, error) {
	res, err := r.excerptTarget(ref.targetID, normalizeLocale(target), ref.anchor)
	if err != nil {
		return nil, err
	}
	key := normalizeLocale(target)
	excerptKey := ref.blockID + "\x00" + key
	if r.seenSources[excerptKey] {
		return nil, errDuplicateExcerptSource
	}
	r.seenSources[excerptKey] = true
	r.excerpts.total++
	entry := map[string]any{"sourceBlockId": ref.blockID, "sourceLocale": target}
	if !res.available {
		entry["available"] = false
		switch res.reason {
		case coreapi.PublicationReferenceExcerptBindingUnsupported:
			r.excerpts.bindingUnsupported++
		case coreapi.PublicationReferenceExcerptScopeRestricted:
			r.excerpts.scopeRestricted++
		default:
			r.excerpts.unavailable++
		}
		r.entries = append(r.entries, entry)
		r.diagnostics = append(r.diagnostics, r.excerptDiagnostic(id, actual, target, revision, body, sourceTitle, ref, res, res.reason))
		return nil, nil
	}
	r.excerpts.available++
	entry["available"] = true
	entry["target"] = map[string]any{
		"documentId": res.documentID,
		"revision":   res.revision,
		"locale":     map[string]any{"target": target, "actual": target, "fallback": false},
		"title":      res.title,
		"blockId":    ref.anchor,
		"content":    res.content,
	}
	r.entries = append(r.entries, entry)
	if res.outsideSources {
		r.excerpts.outsideSources++
	}
	reason := coreapi.PublicationReferenceDiagnosticReason("")
	if r.public && res.audience != "Public" {
		r.excerpts.audienceRisk++
		r.exposures = append(r.exposures, audienceExposure{kind: "document", id: res.documentID, audience: res.audience, title: res.title})
		reason = coreapi.PublicationReferenceExcerptAudienceRisk
	} else if res.outsideSources {
		reason = coreapi.PublicationReferenceExcerptOutsideSources
	}
	if reason != "" {
		r.diagnostics = append(r.diagnostics, r.excerptDiagnostic(id, actual, target, revision, body, sourceTitle, ref, res, reason))
	}
	// "Open the original" is bound only when the same target is visible in
	// this exact snapshot; content outside the sources has no route here.
	if pin := r.funnel.pinned[key][ref.targetID]; pin != nil && hasBlockId(pin.body, ref.anchor) {
		return map[string]any{"blockId": ref.blockID, "documentId": ref.targetID, "targetLocale": target}, nil
	}
	return nil, nil
}

func (r *publicationResolver) documentLinkDiagnostic(kind, id, actual, target string, revision int64, body map[string]any, sourceTitle string, ref healthRef, reason coreapi.PublicationReferenceDiagnosticReason, row documentRow) coreapi.PublicationReferenceDiagnostic {
	item := coreapi.PublicationReferenceDiagnostic{
		SourceKind:    coreapi.PublicationReferenceDiagnosticSourceKind(kind),
		SourceId:      id,
		Revision:      int(revision),
		ActualLocale:  actual,
		TargetLocale:  target,
		BlockId:       ref.blockID,
		Pointer:       ref.pointer,
		Reason:        reason,
		ReferenceKind: referenceDiagnosticKind(coreapi.PublicationReferenceDocumentLink),
		SourceTitle:   nullableText(sourceTitle),
		TargetTitle:   nullable.NewNullNullable[string](),
		BlockExcerpt:  nullable.NewNullNullable[string](),
	}
	if ref.occurrenceID != "" {
		occurrence := ref.occurrenceID
		item.OccurrenceId = &occurrence
	}
	if row.id != "" && row.role() != "" {
		targetID := row.id
		item.TargetDocumentId = &targetID
		title, err := r.targetTitle(row.id, normalizeLocale(target))
		if err == nil {
			item.TargetTitle = nullableText(title)
		}
		item.BlockExcerpt = nullableText(extractBlockExcerpt(body, ref.blockID, ref.pointer))
	}
	return item
}

func (r *publicationResolver) excerptDiagnostic(id, actual, target string, revision int64, body map[string]any, sourceTitle string, ref healthRef, res excerptResolution, reason coreapi.PublicationReferenceDiagnosticReason) coreapi.PublicationReferenceDiagnostic {
	item := coreapi.PublicationReferenceDiagnostic{
		SourceKind:    "document",
		SourceId:      id,
		Revision:      int(revision),
		ActualLocale:  actual,
		TargetLocale:  target,
		BlockId:       ref.blockID,
		Pointer:       ref.pointer,
		Reason:        reason,
		ReferenceKind: referenceDiagnosticKind(coreapi.PublicationReferenceExcerpt),
		SourceTitle:   nullableText(sourceTitle),
		TargetTitle:   nullable.NewNullNullable[string](),
		BlockExcerpt:  nullable.NewNullNullable[string](),
	}
	if !res.masked {
		targetID := res.documentID
		item.TargetDocumentId = &targetID
		item.TargetTitle = nullableText(res.title)
		item.BlockExcerpt = nullableText(extractBlockExcerpt(body, ref.blockID, ref.pointer))
	}
	return item
}

// finalize sorts the frozen excerpt list and the diagnostic page. The
// manifest is the reader input and must be deterministic; the diagnostic list
// is capped at the same 100 visible entries the reference problem always used.
func (r *publicationResolver) finalize() ([]map[string]any, []coreapi.PublicationReferenceDiagnostic, bool) {
	sort.SliceStable(r.entries, func(i, j int) bool {
		left := r.entries[i]["sourceBlockId"].(string) + "\x00" + fmt.Sprint(r.entries[i]["sourceLocale"])
		right := r.entries[j]["sourceBlockId"].(string) + "\x00" + fmt.Sprint(r.entries[j]["sourceLocale"])
		return left < right
	})
	sort.SliceStable(r.diagnostics, func(i, j int) bool {
		left, right := r.diagnostics[i], r.diagnostics[j]
		if left.SourceKind != right.SourceKind {
			return left.SourceKind < right.SourceKind
		}
		if left.SourceId != right.SourceId {
			return left.SourceId < right.SourceId
		}
		if left.ActualLocale != right.ActualLocale {
			return left.ActualLocale < right.ActualLocale
		}
		if left.TargetLocale != right.TargetLocale {
			return left.TargetLocale < right.TargetLocale
		}
		if left.Pointer != right.Pointer {
			return left.Pointer < right.Pointer
		}
		return left.Reason < right.Reason
	})
	truncated := len(r.diagnostics) > publicationDiagnosticLimit
	if truncated {
		r.diagnostics = r.diagnostics[:publicationDiagnosticLimit]
	}
	return r.entries, r.diagnostics, truncated
}

// excerptAudienceExposures derives the public-site exposure pairs contributed
// by frozen excerpts. It is the same resolver the snapshot gate uses, so the
// advisory confirmation dialog and the enforced gate cannot disagree.
func (s *projectSession) excerptAudienceExposures(site, project string, draft coreapi.SiteDraft, funnel *pinnedFunnel) ([]audienceExposure, error) {
	if draft.AccessMode != "public" {
		return nil, nil
	}
	if err := s.loadPinnedBodies(funnel, draft.EnabledLocales); err != nil {
		return nil, err
	}
	resolver := newPublicationResolver(s, project, site, draft, funnel)
	for _, key := range targetKeys(draft.EnabledLocales) {
		for document, pin := range funnel.pinned[key] {
			if _, err := resolver.resolveSource(sourceDocumentMode, "document", document, pin.actual, pin.target, pin.revision, pin.body, pin.title); err != nil {
				return nil, err
			}
		}
	}
	return resolver.exposures, nil
}
