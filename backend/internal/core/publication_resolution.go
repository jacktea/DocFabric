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
	// variants, bodies and titles cache the per-(document, locale) lookups
	// that prefetch loads in batches and the on-demand reads fill in.
	variants map[string]*excerptVariant
	bodies   map[string]*approvedExcerptBody
	titles   map[string]string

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
		variants: map[string]*excerptVariant{}, bodies: map[string]*approvedExcerptBody{}, titles: map[string]string{},
		entries: []map[string]any{}, seenSources: map[string]bool{},
		diagnostics: []coreapi.PublicationReferenceDiagnostic{}, exposures: []audienceExposure{},
	}
}

// loadPinnedBodies reads every visible (document, target locale) exact
// approved body in one statement over UNNEST. Revisions are immutable, so a
// concurrent approval can never change what this snapshot freezes; a pinned
// revision that has no row fails the snapshot like the per-pin read did.
func (s *projectSession) loadPinnedBodies(funnel *pinnedFunnel, targets []string) error {
	var keys, documents, locales []string
	var revisions []int64
	for _, key := range targetKeys(targets) {
		for document, pin := range funnel.pinned[key] {
			keys = append(keys, key)
			documents = append(documents, document)
			locales = append(locales, pin.actual)
			revisions = append(revisions, pin.revision)
		}
	}
	if len(keys) == 0 {
		return nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT k.key,k.document,r.body
 FROM unnest($1::text[],$2::text[],$3::text[],$4::bigint[]) AS k(key,document,locale,revision)
 JOIN document_revisions r ON r.document_id=k.document AND r.locale=k.locale AND r.revision_no=k.revision`,
		keys, documents, locales, revisions)
	if err != nil {
		return err
	}
	defer rows.Close()
	loaded := make(map[string]bool, len(keys))
	for rows.Next() {
		var key, document string
		var raw []byte
		if err = rows.Scan(&key, &document, &raw); err != nil {
			return err
		}
		pin := funnel.pinned[key][document]
		pin.body = map[string]any{}
		if err = json.Unmarshal(raw, &pin.body); err != nil {
			return err
		}
		loaded[key+"\x00"+document] = true
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for i := range keys {
		if !loaded[keys[i]+"\x00"+documents[i]] {
			return pgx.ErrNoRows
		}
	}
	return nil
}

// approvedExcerptBody is one exact approved Revision the excerpt rules read.
// present is false when the Revision row does not exist; broken marks a body
// that is not a JSON object, which masks exactly like a missing row.
type approvedExcerptBody struct {
	present  bool
	broken   bool
	title    string
	audience string
	body     map[string]any
}

// excerptVariant is the editorial state and approved Revision pointer of one
// (document, locale) Locale; found is false for a hidden Locale.
type excerptVariant struct {
	found    bool
	state    string
	approved *int64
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

// targetKey is the cache key of one (document, target locale) pair.
func targetKey(documentID, locale string) string {
	return documentID + "\x00" + normalizeLocale(locale)
}

// variantState returns the editorial state and approved Revision pointer of
// one (document, locale); found is false when the Locale is hidden.
func (r *publicationResolver) variantState(documentID, locale string) (string, *int64, bool, error) {
	key := targetKey(documentID, locale)
	if cached, ok := r.variants[key]; ok {
		return cached.state, cached.approved, cached.found, nil
	}
	cached := &excerptVariant{}
	err := r.session.tx.QueryRow(r.session.ctx, "SELECT editorial_state,approved_revision FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL", documentID, locale).Scan(&cached.state, &cached.approved)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return "", nil, false, err
	default:
		cached.found = true
	}
	r.variants[key] = cached
	return cached.state, cached.approved, cached.found, nil
}

// approvedBody returns the exact approved Revision of a (document, locale).
// A body the prefetch left out, because it belongs to a source it never saw,
// is read here on demand and cached.
func (r *publicationResolver) approvedBody(documentID, locale string, revision int64) (approvedExcerptBody, error) {
	key := targetKey(documentID, locale)
	if cached, ok := r.bodies[key]; ok {
		return *cached, nil
	}
	body := approvedExcerptBody{}
	var raw []byte
	err := r.session.tx.QueryRow(r.session.ctx, "SELECT title,audience,body FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3", documentID, locale, revision).Scan(&body.title, &body.audience, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		r.bodies[key] = &body
		return body, nil
	}
	if err != nil {
		return body, err
	}
	body.present = true
	body.body = map[string]any{}
	if json.Unmarshal(raw, &body.body) != nil {
		body.broken = true
	}
	r.bodies[key] = &body
	return body, nil
}

// targetTitle is the diagnostic-only display title: the approved target title,
// then the current draft, then any locale. It never enters the manifest.
func (r *publicationResolver) targetTitle(id, locale string) (string, error) {
	key := targetKey(id, locale)
	if cached, ok := r.titles[key]; ok {
		return cached, nil
	}
	var title string
	err := r.session.tx.QueryRow(r.session.ctx, `SELECT dr.title FROM document_variants dv JOIN document_revisions dr ON dr.document_id=dv.document_id AND dr.locale=dv.locale AND dr.revision_no=dv.approved_revision WHERE dv.document_id=$1 AND dv.locale=$2 AND dv.deleted_at IS NULL`, id, locale).Scan(&title)
	if err == nil {
		r.titles[key] = title
		return title, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	err = r.session.tx.QueryRow(r.session.ctx, `SELECT w.title FROM document_working_copies w JOIN document_variants dv USING(document_id,locale) WHERE w.document_id=$1 AND w.locale=$2 AND dv.deleted_at IS NULL`, id, locale).Scan(&title)
	if err == nil {
		r.titles[key] = title
		return title, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	err = r.session.tx.QueryRow(r.session.ctx, `SELECT w.title FROM document_working_copies w JOIN document_variants dv USING(document_id,locale) WHERE w.document_id=$1 AND dv.deleted_at IS NULL ORDER BY w.locale COLLATE "C" LIMIT 1`, id).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		r.titles[key] = ""
		return "", nil
	}
	r.titles[key] = title
	return title, err
}

// excerptTargetState is the part of one (document, locale) target decision
// that precedes its approved body. final means the reason is settled and no
// body is ever read; otherwise approved names the Revision the body comes
// from. The order is deliberate: a caller-unreadable target is masked before
// any archive or permission reason can leak whether the target exists.
type excerptTargetState struct {
	final      bool
	included   bool
	restricted bool
	approved   int64
	res        excerptResolution
}

// excerptTargetState decides one documentRef target up to the point where its
// approved body matters.
func (r *publicationResolver) excerptTargetState(documentID, locale string) (excerptTargetState, error) {
	state := excerptTargetState{res: excerptResolution{documentID: documentID}}
	row, err := r.readableDocument(documentID)
	if err != nil {
		return state, err
	}
	if row.id == "" || row.role() == "" {
		state.res.reason = coreapi.PublicationReferenceTargetUnavailable
		state.res.masked = true
		state.final = true
		return state, nil
	}
	state.included = r.funnel.sourceSpaces[row.space] || r.funnel.sourceDocuments[documentID]
	state.restricted = row.spaceMode != "inherit" || row.docMode != "inherit"
	switch {
	case row.projectArchived || row.spaceArchived:
		state.res.reason = coreapi.PublicationReferenceTargetArchived
	case state.restricted && !state.included:
		state.res.reason = coreapi.PublicationReferenceExcerptScopeRestricted
	default:
		editorial, approved, found, e := r.variantState(documentID, locale)
		if e != nil {
			return state, e
		}
		switch {
		case !found:
			state.res.reason = coreapi.PublicationReferenceLocaleHidden
		case editorial == "archived":
			state.res.reason = coreapi.PublicationReferenceTargetArchived
		case approved == nil || *approved == 0:
			state.res.reason = coreapi.PublicationReferenceTargetUnapproved
		default:
			state.approved = *approved
			return state, nil
		}
	}
	// Every settled reason other than the masked one still names the target.
	state.final = true
	state.res.title, err = r.targetTitle(documentID, locale)
	return state, err
}

// excerptTarget resolves one documentRef target. The state decides whether
// the approved body is read at all.
func (r *publicationResolver) excerptTarget(documentID, locale, blockID string) (excerptResolution, error) {
	key := documentID + "\x00" + locale + "\x00" + blockID
	if cached, ok := r.targets[key]; ok {
		return *cached, nil
	}
	store := func(res excerptResolution) (excerptResolution, error) {
		r.targets[key] = &res
		return res, nil
	}
	state, err := r.excerptTargetState(documentID, locale)
	if err != nil {
		return state.res, err
	}
	if state.final {
		return store(state.res)
	}
	body, err := r.approvedBody(documentID, locale, state.approved)
	if err != nil {
		return state.res, err
	}
	res := state.res
	if !body.present || body.broken {
		res.reason = coreapi.PublicationReferenceTargetUnavailable
		res.masked = true
		return store(res)
	}
	res.title, res.revision, res.audience = body.title, state.approved, body.audience
	located := findBlockByID(body.body, blockID)
	if located == nil {
		res.reason = coreapi.PublicationReferenceAnchorMissing
		return store(res)
	}
	if !excerptSubtreeSupported(located.node) {
		res.reason = coreapi.PublicationReferenceExcerptBindingUnsupported
		return store(res)
	}
	res.available = true
	res.outsideSources = !state.included && !state.restricted
	res.content = []map[string]any{normalizeExcerptBlock(located.node)}
	return store(res)
}

// publicationSource is one body the resolver scans, with the target locale
// label its references are resolved for.
type publicationSource struct {
	body   map[string]any
	target string
}

// publicationDocumentTargets lists the distinct documents referenced by the
// sources and the distinct (document, target locale) pairs, in first-seen
// order.
func publicationDocumentTargets(sources []publicationSource) (documents, pairDocuments, pairLocales []string) {
	seenDocument, seenPair := map[string]bool{}, map[string]bool{}
	for _, source := range sources {
		for _, ref := range kdocHealthRefs(source.body) {
			if ref.referenceType != coreapi.HealthReferenceTypeDocumentReference || ref.targetID == "" {
				continue
			}
			if !seenDocument[ref.targetID] {
				seenDocument[ref.targetID] = true
				documents = append(documents, ref.targetID)
			}
			key := targetKey(ref.targetID, source.target)
			if !seenPair[key] {
				seenPair[key] = true
				pairDocuments = append(pairDocuments, ref.targetID)
				pairLocales = append(pairLocales, normalizeLocale(source.target))
			}
		}
	}
	return documents, pairDocuments, pairLocales
}

// prefetch resolves what the given sources refer to in a fixed number of
// statements, whatever the number of references: the readable target rows,
// the Locale state and the display title of every referenced (document,
// locale) pair, and the approved bodies of exactly the targets whose excerpt
// rules read one. Nothing is decompressed that the per-target reads would not
// have read.
func (r *publicationResolver) prefetch(sources []publicationSource) error {
	documents, pairDocuments, pairLocales := publicationDocumentTargets(sources)
	if len(documents) == 0 {
		return nil
	}
	var unread []string
	for _, document := range documents {
		if _, ok := r.readable[document]; !ok {
			unread = append(unread, document)
		}
	}
	if len(unread) > 0 {
		rows, err := r.session.tx.Query(r.session.ctx, selectDocument+` WHERE d.id = ANY($1) AND d.project_id=$3 AND d.deleted_at IS NULL`, unread, r.session.principal, r.project)
		if err != nil {
			return err
		}
		found := map[string]bool{}
		for rows.Next() {
			row, e := scanDocument(rows)
			if e != nil {
				rows.Close()
				return e
			}
			r.readable[row.id] = row
			found[row.id] = true
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
		// A referenced Document outside the readable set is masked as absent.
		for _, document := range unread {
			if !found[document] {
				r.readable[document] = documentRow{}
			}
		}
	}

	// Locale state of every referenced pair, hidden Locales included.
	var stateDocuments, stateLocales []string
	for i, document := range pairDocuments {
		if _, ok := r.variants[targetKey(document, pairLocales[i])]; !ok {
			stateDocuments = append(stateDocuments, document)
			stateLocales = append(stateLocales, pairLocales[i])
		}
	}
	if len(stateDocuments) > 0 {
		rows, err := r.session.tx.Query(r.session.ctx, `SELECT v.document_id,v.locale,v.editorial_state,v.approved_revision
 FROM unnest($1::text[],$2::text[]) AS k(document_id,locale)
 JOIN document_variants v ON v.document_id=k.document_id AND v.locale=k.locale AND v.deleted_at IS NULL`, stateDocuments, stateLocales)
		if err != nil {
			return err
		}
		for rows.Next() {
			cached := &excerptVariant{found: true}
			var document, locale string
			if err = rows.Scan(&document, &locale, &cached.state, &cached.approved); err != nil {
				rows.Close()
				return err
			}
			r.variants[targetKey(document, locale)] = cached
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
		for i, document := range stateDocuments {
			if _, ok := r.variants[targetKey(document, stateLocales[i])]; !ok {
				r.variants[targetKey(document, stateLocales[i])] = &excerptVariant{}
			}
		}
	}

	// Display titles come next: the state below needs them for every settled
	// reason, so they are loaded before any target is judged.
	var titleDocuments, titleLocales []string
	for i, document := range pairDocuments {
		if _, ok := r.titles[targetKey(document, pairLocales[i])]; !ok {
			titleDocuments = append(titleDocuments, document)
			titleLocales = append(titleLocales, pairLocales[i])
		}
	}
	if len(titleDocuments) > 0 {
		// One statement applies the three-step fallback of targetTitle per
		// pair: the approved title, then the Locale's draft, then any Locale.
		rows, err := r.session.tx.Query(r.session.ctx, `SELECT k.document_id,k.locale,COALESCE(
 (SELECT dr.title FROM document_variants dv JOIN document_revisions dr ON dr.document_id=dv.document_id AND dr.locale=dv.locale AND dr.revision_no=dv.approved_revision
  WHERE dv.document_id=k.document_id AND dv.locale=k.locale AND dv.deleted_at IS NULL LIMIT 1),
 (SELECT w.title FROM document_working_copies w JOIN document_variants dv USING(document_id,locale)
  WHERE w.document_id=k.document_id AND dv.locale=k.locale AND dv.deleted_at IS NULL LIMIT 1),
 (SELECT w.title FROM document_working_copies w JOIN document_variants dv USING(document_id,locale)
  WHERE w.document_id=k.document_id AND dv.deleted_at IS NULL ORDER BY w.locale COLLATE "C" LIMIT 1))
 FROM unnest($1::text[],$2::text[]) AS k(document_id,locale)`, titleDocuments, titleLocales)
		if err != nil {
			return err
		}
		for rows.Next() {
			var document, locale string
			var title *string
			if err = rows.Scan(&document, &locale, &title); err != nil {
				rows.Close()
				return err
			}
			r.titles[targetKey(document, locale)] = stringOrEmpty(title)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
	}

	// Approved bodies last, and only for the targets whose excerpt rules get
	// past the archive, scope and approval gates.
	var bodyDocuments, bodyLocales []string
	var bodyRevisions []int64
	for i, document := range pairDocuments {
		state, err := r.excerptTargetState(document, pairLocales[i])
		if err != nil {
			return err
		}
		if !state.final {
			bodyDocuments = append(bodyDocuments, document)
			bodyLocales = append(bodyLocales, pairLocales[i])
			bodyRevisions = append(bodyRevisions, state.approved)
		}
	}
	if len(bodyDocuments) == 0 {
		return nil
	}
	rows, err := r.session.tx.Query(r.session.ctx, `SELECT r.document_id,r.locale,r.title,r.audience,r.body
 FROM unnest($1::text[],$2::text[],$3::bigint[]) AS k(document_id,locale,revision)
 JOIN document_revisions r ON r.document_id=k.document_id AND r.locale=k.locale AND r.revision_no=k.revision`,
		bodyDocuments, bodyLocales, bodyRevisions)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		body := &approvedExcerptBody{present: true}
		var document, locale string
		var raw []byte
		if err = rows.Scan(&document, &locale, &body.title, &body.audience, &raw); err != nil {
			return err
		}
		body.body = map[string]any{}
		if json.Unmarshal(raw, &body.body) != nil {
			body.broken = true
		}
		r.bodies[targetKey(document, locale)] = body
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for i, document := range bodyDocuments {
		if _, ok := r.bodies[targetKey(document, bodyLocales[i])]; !ok {
			// The approved pointer names a Revision that has no row.
			r.bodies[targetKey(document, bodyLocales[i])] = &approvedExcerptBody{}
		}
	}
	return nil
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
// in this Publication's visible set (KDoc, or approved file/board when enabled)
// and, for KDoc targets, its anchor exists. Everything else degrades to the
// author text.
func (r *publicationResolver) resolveDocumentLink(key, target string, ref healthRef) (map[string]any, bool, coreapi.PublicationReferenceDiagnosticReason, documentRow, error) {
	pin := r.funnel.pinned[key][ref.targetID]
	if pin != nil && (ref.anchor == "" || hasBlockId(pin.body, ref.anchor)) {
		return map[string]any{
			"blockId": ref.blockID, "occurrenceId": ref.occurrenceID,
			"documentId": ref.targetID, "targetLocale": target,
		}, true, "", documentRow{}, nil
	}
	if pin == nil && (r.funnel.files[key][ref.targetID] != nil || r.funnel.boards[key][ref.targetID] != nil) {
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
	sources := make([]publicationSource, 0)
	for _, key := range targetKeys(draft.EnabledLocales) {
		for _, pin := range funnel.pinned[key] {
			sources = append(sources, publicationSource{body: pin.body, target: pin.target})
		}
	}
	if err := resolver.prefetch(sources); err != nil {
		return nil, err
	}
	for _, key := range targetKeys(draft.EnabledLocales) {
		for document, pin := range funnel.pinned[key] {
			if _, err := resolver.resolveSource(sourceDocumentMode, "document", document, pin.actual, pin.target, pin.revision, pin.body, pin.title); err != nil {
				return nil, err
			}
		}
	}
	return resolver.exposures, nil
}
