package core

import (
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/oapi-codegen/nullable"
)

// P8-T002: read-time broken-link and dependency health for current content.
// Nothing here writes editorial state, a Revision, the Site Draft, a
// Publication, the search projection or a Core change event. The report is
// derived per request from the current KDoc bodies and current target state.
const healthIssueLimit = 200

type healthRef struct {
	referenceType coreapi.HealthReferenceType
	targetID      string
	anchor        string
	operationID   string
	revision      int
	blockID       string
	pointer       string
	occurrenceID  string
}

func jsonPointerKey(key string) string {
	return strings.ReplaceAll(strings.ReplaceAll(key, "~", "~0"), "/", "~1")
}

// kdocHealthRefs walks one KDoc body in deterministic pointer order. It reads
// only the formal KDoc V1 node/mark surface: documentRef, snippetRef, image,
// attachment, apiRef and link marks. Embed providers are schema-validated and
// are not link-health items.
func kdocHealthRefs(body any) []healthRef {
	normalized := normalizeKDoc(body)
	refs := []healthRef{}
	var walk func(value any, path, blockID string)
	walk = func(value any, path, blockID string) {
		switch node := value.(type) {
		case map[string]any:
			nodeType, _ := node["type"].(string)
			if id, ok := node["id"].(string); ok && id != "" && nodeType != "text" {
				blockID = id
			}
			switch nodeType {
			case "image", "attachment":
				attrs, _ := node["attrs"].(map[string]any)
				assetID, _ := attrs["assetId"].(string)
				if assetID != "" {
					refs = append(refs, healthRef{
						referenceType: coreapi.HealthReferenceTypeAssetReference,
						targetID:      assetID, blockID: blockID, pointer: path,
					})
				}
			case "snippetRef":
				attrs, _ := node["attrs"].(map[string]any)
				snippetID, _ := attrs["snippetId"].(string)
				revision, _ := attrs["revision"].(float64)
				if snippetID != "" {
					refs = append(refs, healthRef{
						referenceType: coreapi.HealthReferenceTypeSnippetReference,
						targetID:      snippetID, revision: int(revision), blockID: blockID, pointer: path,
					})
				}
			case "documentRef":
				attrs, _ := node["attrs"].(map[string]any)
				documentID, _ := attrs["documentId"].(string)
				anchor, _ := attrs["blockId"].(string)
				if documentID != "" {
					refs = append(refs, healthRef{
						referenceType: coreapi.HealthReferenceTypeDocumentReference,
						targetID:      documentID, anchor: anchor, blockID: blockID, pointer: path,
					})
				}
			case "apiRef":
				attrs, _ := node["attrs"].(map[string]any)
				apiID, _ := attrs["apiDefinitionId"].(string)
				operationID, _ := attrs["operationId"].(string)
				if apiID != "" {
					refs = append(refs, healthRef{
						referenceType: coreapi.HealthReferenceTypeApiReference,
						targetID:      apiID, operationID: operationID, blockID: blockID, pointer: path,
					})
				}
			}
			if marks, ok := node["marks"].([]any); ok {
				for index, rawMark := range marks {
					mark, _ := rawMark.(map[string]any)
					if mark["type"] != "link" {
						continue
					}
					attrs, _ := mark["attrs"].(map[string]any)
					href, _ := attrs["href"].(string)
					if href == "" {
						continue
					}
					ref := healthRef{blockID: blockID, pointer: path + "/marks/" + strconv.Itoa(index)}
					if strings.HasPrefix(href, "#") {
						ref.referenceType = coreapi.HealthReferenceTypeBlockLink
						ref.targetID = strings.TrimPrefix(href, "#")
					} else {
						ref.referenceType = coreapi.HealthReferenceTypeExternalLink
						ref.targetID = href
					}
					refs = append(refs, ref)
				}
			}
			if content, ok := node["content"].([]any); ok {
				for index, child := range content {
					walk(child, path+"/content/"+strconv.Itoa(index), blockID)
				}
			}
		case []any:
			for index, child := range node {
				walk(child, path+"/"+strconv.Itoa(index), blockID)
			}
		}
	}
	walk(normalized, "", "")
	links, _ := kdoc.InspectDocumentLinks(normalized)
	for _, link := range links {
		refs = append(refs, healthRef{referenceType: coreapi.HealthReferenceTypeDocumentReference, targetID: link.DocumentID, anchor: link.BlockID, blockID: link.SourceBlockID, pointer: link.Pointer, occurrenceID: link.OccurrenceID})
	}
	sort.Slice(refs, func(i, j int) bool { return refs[i].pointer < refs[j].pointer })
	return refs
}

type documentResolution struct {
	reason coreapi.HealthIssueReason
	title  string
	body   map[string]any
}

type apiResolution struct {
	reason   coreapi.HealthIssueReason
	name     string
	document *string
}

type snippetResolution struct {
	reason coreapi.HealthIssueReason
	title  string
}

type assetResolution struct {
	reason coreapi.HealthIssueReason
	title  string
}

type healthResolver struct {
	s             *projectSession
	project       string
	documents     map[string]documentResolution
	snippets      map[string]snippetResolution
	assets        map[string]assetResolution
	apis          map[string]apiResolution
	contractCache map[string]map[string]bool
}

func newHealthResolver(s *projectSession, project string) *healthResolver {
	return &healthResolver{
		s: s, project: project,
		documents: map[string]documentResolution{}, snippets: map[string]snippetResolution{},
		assets: map[string]assetResolution{}, apis: map[string]apiResolution{},
		contractCache: map[string]map[string]bool{},
	}
}

// healthDocumentTarget is a documentRef target resolved under the Locale of
// the source context; healthSnippetTarget is one exact Snippet revision.
type healthDocumentTarget struct{ target, locale string }

type healthSnippetTarget struct {
	id       string
	revision int64
	locale   string
}

func (t healthDocumentTarget) key() string { return documentKey(t.target, t.locale) }

func (t healthSnippetTarget) key() string {
	return t.id + "\x00" + strconv.FormatInt(t.revision, 10) + "\x00" + t.locale
}

func documentKey(target, locale string) string { return target + "\x00" + locale }

type healthRevisionTarget struct {
	target, locale string
	revision       int64
}

type healthVariantState struct {
	editorial string
	approved  *int64
}

type healthRevision struct {
	title string
	body  []byte
}

// healthDocumentLookup holds the rows a batch of documentRef targets needs:
// the Document rows, the Locale states, the approved Revision bodies and the
// WorkingCopy titles per target in "C" Locale order.
type healthDocumentLookup struct {
	documents map[string]documentRow
	variants  map[healthDocumentTarget]healthVariantState
	revisions map[healthRevisionTarget]healthRevision
	titles    map[string][]healthTitle
}

type healthTitle struct {
	locale, title string
}

// titleOf mirrors readableDocumentTitle: the title of the requested Locale
// when that Locale is given and exists, else the title of the first active
// Locale in "C" order, else the empty string.
func (l *healthDocumentLookup) titleOf(target, locale string) string {
	titles := l.titles[target]
	if locale != "" {
		for _, entry := range titles {
			if entry.locale == locale {
				return entry.title
			}
		}
	}
	if len(titles) > 0 {
		return titles[0].title
	}
	return ""
}

// lookupDocuments resolves a batch of documentRef targets with one statement
// per kind of row (Document, Locale state, approved Revision, WorkingCopy
// titles) instead of up to four statements per target. resolveDocument is the
// one decision for a target, so a single-target lookup reaches the same
// result as a page-sized one.
func (r *healthResolver) lookupDocuments(targets []healthDocumentTarget) (map[string]documentResolution, error) {
	out := make(map[string]documentResolution, len(targets))
	if len(targets) == 0 {
		return out, nil
	}
	lookup := &healthDocumentLookup{
		documents: map[string]documentRow{},
		variants:  map[healthDocumentTarget]healthVariantState{},
		revisions: map[healthRevisionTarget]healthRevision{},
		titles:    map[string][]healthTitle{},
	}
	ids := make([]string, 0, len(targets))
	seen := map[string]bool{}
	for _, t := range targets {
		if !seen[t.target] {
			seen[t.target] = true
			ids = append(ids, t.target)
		}
	}
	rows, err := r.s.tx.Query(r.s.ctx, selectDocument+` WHERE d.id = ANY($1) AND d.deleted_at IS NULL`, ids, r.s.principal)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		row, e := scanDocument(rows)
		if e != nil {
			rows.Close()
			return nil, e
		}
		lookup.documents[row.id] = row
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}

	// Only targets that pass admission need further rows: archived Documents
	// need a title, the others their Locale state.
	unique := map[healthDocumentTarget]bool{}
	states, revisions, titleIDs := []healthDocumentTarget{}, []healthRevisionTarget{}, []string{}
	needTitle := func(target string) {
		if len(lookup.titles[target]) == 0 && !slices.Contains(titleIDs, target) {
			titleIDs = append(titleIDs, target)
		}
	}
	for _, t := range targets {
		if unique[t] {
			continue
		}
		unique[t] = true
		row, ok := lookup.documents[t.target]
		if !ok || row.role() == "" || row.project != r.project {
			continue
		}
		if row.projectArchived || row.spaceArchived {
			needTitle(t.target)
			continue
		}
		states = append(states, t)
	}
	if len(states) > 0 {
		stateIDs, stateLocales := make([]string, len(states)), make([]string, len(states))
		for i, t := range states {
			stateIDs[i], stateLocales[i] = t.target, t.locale
		}
		vrows, e := r.s.tx.Query(r.s.ctx, `SELECT v.document_id,v.locale,v.editorial_state,v.approved_revision
 FROM document_variants v
 JOIN unnest($1::text[],$2::text[]) AS k(document_id,locale) ON v.document_id=k.document_id AND v.locale=k.locale
 WHERE v.deleted_at IS NULL`, stateIDs, stateLocales)
		if e != nil {
			return nil, e
		}
		for vrows.Next() {
			var t healthDocumentTarget
			var state healthVariantState
			if e = vrows.Scan(&t.target, &t.locale, &state.editorial, &state.approved); e != nil {
				vrows.Close()
				return nil, e
			}
			lookup.variants[t] = state
		}
		e = vrows.Err()
		vrows.Close()
		if e != nil {
			return nil, e
		}
		pending := map[healthRevisionTarget]bool{}
		for _, t := range states {
			state, found := lookup.variants[t]
			switch {
			case !found:
				needTitle(t.target)
			case state.editorial == "archived" || state.approved == nil:
				needTitle(t.target)
			default:
				revision := healthRevisionTarget{t.target, t.locale, *state.approved}
				if !pending[revision] {
					pending[revision] = true
					revisions = append(revisions, revision)
				}
			}
		}
		if len(revisions) > 0 {
			revisionIDs, revisionLocales, revisionNumbers := make([]string, len(revisions)), make([]string, len(revisions)), make([]int64, len(revisions))
			for i, revision := range revisions {
				revisionIDs[i], revisionLocales[i], revisionNumbers[i] = revision.target, revision.locale, revision.revision
			}
			rrows, e := r.s.tx.Query(r.s.ctx, `SELECT r.document_id,r.locale,r.revision_no,r.title,r.body
 FROM document_revisions r
 JOIN unnest($1::text[],$2::text[],$3::bigint[]) AS k(document_id,locale,revision_no)
   ON r.document_id=k.document_id AND r.locale=k.locale AND r.revision_no=k.revision_no`, revisionIDs, revisionLocales, revisionNumbers)
			if e != nil {
				return nil, e
			}
			for rrows.Next() {
				var revision healthRevisionTarget
				var row healthRevision
				if e = rrows.Scan(&revision.target, &revision.locale, &revision.revision, &row.title, &row.body); e != nil {
					rrows.Close()
					return nil, e
				}
				lookup.revisions[revision] = row
			}
			e = rrows.Err()
			rrows.Close()
			if e != nil {
				return nil, e
			}
		}
	}
	if len(titleIDs) > 0 {
		trows, e := r.s.tx.Query(r.s.ctx, `SELECT w.document_id,w.locale,w.title
 FROM document_working_copies w JOIN document_variants v ON v.document_id=w.document_id AND v.locale=w.locale
 WHERE w.document_id = ANY($1) AND v.deleted_at IS NULL
 ORDER BY w.document_id COLLATE "C", w.locale COLLATE "C"`, titleIDs)
		if e != nil {
			return nil, e
		}
		for trows.Next() {
			var target string
			var entry healthTitle
			if e = trows.Scan(&target, &entry.locale, &entry.title); e != nil {
				trows.Close()
				return nil, e
			}
			lookup.titles[target] = append(lookup.titles[target], entry)
		}
		e = trows.Err()
		trows.Close()
		if e != nil {
			return nil, e
		}
	}
	for _, t := range targets {
		if _, done := out[t.key()]; done {
			continue
		}
		resolution, e := r.resolveDocument(t, lookup)
		if e != nil {
			return nil, e
		}
		out[t.key()] = resolution
	}
	return out, nil
}

// resolveDocument is the admission and state decision for one documentRef
// target. Absent, cross-Project and invisible targets are one
// target_unavailable reason; no title or existence is returned for them.
func (r *healthResolver) resolveDocument(t healthDocumentTarget, lookup *healthDocumentLookup) (documentResolution, error) {
	resolution := documentResolution{}
	row, ok := lookup.documents[t.target]
	switch {
	case !ok || row.role() == "" || row.project != r.project || (row.documentKind != "" && row.documentKind != "kdoc"):
		resolution.reason = coreapi.HealthIssueReasonTargetUnavailable
	case row.projectArchived || row.spaceArchived:
		resolution.reason = coreapi.HealthIssueReasonTargetArchived
		resolution.title = lookup.titleOf(t.target, t.locale)
	default:
		state, found := lookup.variants[t]
		switch {
		case !found:
			resolution.reason = coreapi.HealthIssueReasonTargetLocaleMissing
			resolution.title = lookup.titleOf(t.target, "")
		case state.editorial == "archived":
			resolution.reason = coreapi.HealthIssueReasonTargetArchived
			resolution.title = lookup.titleOf(t.target, t.locale)
		case state.approved == nil:
			resolution.reason = coreapi.HealthIssueReasonTargetUnapproved
			resolution.title = lookup.titleOf(t.target, t.locale)
		default:
			revision, found := lookup.revisions[healthRevisionTarget{t.target, t.locale, *state.approved}]
			if !found {
				// An approved pointer without its Revision is corrupt state.
				return resolution, pgx.ErrNoRows
			}
			body := map[string]any{}
			if err := json.Unmarshal(revision.body, &body); err != nil {
				return resolution, err
			}
			resolution.title = revision.title
			resolution.body = body
		}
	}
	return resolution, nil
}

// document resolves a documentRef target under the current principal's
// authorization and the source context Locale.
func (r *healthResolver) document(target, locale string) (documentResolution, error) {
	key := documentKey(target, locale)
	if cached, ok := r.documents[key]; ok {
		return cached, nil
	}
	resolved, err := r.lookupDocuments([]healthDocumentTarget{{target, locale}})
	if err != nil {
		return documentResolution{}, err
	}
	for k, resolution := range resolved {
		r.documents[k] = resolution
	}
	return r.documents[key], nil
}

func (r *healthResolver) lookupSnippets(targets []healthSnippetTarget) (map[string]snippetResolution, error) {
	out := make(map[string]snippetResolution, len(targets))
	if len(targets) == 0 {
		return out, nil
	}
	ids, revisions, locales := make([]string, len(targets)), make([]int64, len(targets)), make([]string, len(targets))
	for i, t := range targets {
		ids[i], revisions[i], locales[i] = t.id, t.revision, t.locale
	}
	rows, err := r.s.tx.Query(r.s.ctx, `SELECT k.snippet_id,k.revision,k.locale,n.name,r.revision_no,r.approved_at
 FROM unnest($1::text[],$2::bigint[],$3::text[]) AS k(snippet_id,revision,locale)
 LEFT JOIN snippets n ON n.id=k.snippet_id AND n.project_id=$4
 LEFT JOIN snippet_revisions r ON r.snippet_id=n.id AND r.revision_no=k.revision AND r.locale=k.locale`, ids, revisions, locales, r.project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t healthSnippetTarget
		var name *string
		var revision *int64
		var approved *time.Time
		if err = rows.Scan(&t.id, &t.revision, &t.locale, &name, &revision, &approved); err != nil {
			return nil, err
		}
		res := snippetResolution{}
		switch {
		case name == nil:
			res.reason = coreapi.HealthIssueReasonRevisionMissing
		case revision == nil:
			res.reason = coreapi.HealthIssueReasonRevisionMissing
			res.title = *name
		case approved == nil:
			res.reason = coreapi.HealthIssueReasonRevisionUnapproved
			res.title = *name
		default:
			res.title = *name
		}
		out[t.key()] = res
	}
	return out, rows.Err()
}

func (r *healthResolver) snippet(id string, revision int, locale string) (snippetResolution, error) {
	key := healthSnippetTarget{id, int64(revision), locale}.key()
	if res, ok := r.snippets[key]; ok {
		return res, nil
	}
	resolved, err := r.lookupSnippets([]healthSnippetTarget{{id, int64(revision), locale}})
	if err != nil {
		return snippetResolution{}, err
	}
	for k, res := range resolved {
		r.snippets[k] = res
	}
	return r.snippets[key], nil
}

func (r *healthResolver) lookupAssets(ids []string) (map[string]assetResolution, error) {
	out := make(map[string]assetResolution, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := r.s.tx.Query(r.s.ctx, `SELECT a.id, a.name, EXISTS(SELECT 1 FROM asset_versions v WHERE v.asset_id=a.id)
 FROM assets a
 WHERE a.id = ANY($1) AND a.project_id=$2`, ids, r.project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var res assetResolution
		var hasVersion bool
		if err = rows.Scan(&id, &res.title, &hasVersion); err != nil {
			return nil, err
		}
		if !hasVersion {
			res.reason = coreapi.HealthIssueReasonAssetMissing
		}
		out[id] = res
	}
	return out, rows.Err()
}

func (r *healthResolver) asset(id string) (assetResolution, error) {
	if res, ok := r.assets[id]; ok {
		return res, nil
	}
	resolved, err := r.lookupAssets([]string{id})
	if err != nil {
		return assetResolution{}, err
	}
	for k, res := range resolved {
		r.assets[k] = res
	}
	if _, found := r.assets[id]; !found {
		r.assets[id] = assetResolution{reason: coreapi.HealthIssueReasonAssetMissing}
	}
	return r.assets[id], nil
}

// lookupApis resolves the API definitions behind a batch of apiRef targets in
// one statement; an id absent from the Project resolves to target_unavailable.
func (r *healthResolver) lookupApis(ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	rows, err := r.s.tx.Query(r.s.ctx, `SELECT d.id,d.name,d.lifecycle,r.revision_no,r.validation->>'state',r.document
 FROM api_definitions d
 LEFT JOIN LATERAL (
   SELECT revision_no,validation,document FROM api_definition_revisions
   WHERE api_definition_id=d.id ORDER BY revision_no DESC LIMIT 1
 ) r ON true
 WHERE d.id = ANY($1) AND d.project_id=$2 AND d.deleted_at IS NULL`, ids, r.project)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, lifecycle string
		resolution := apiResolution{}
		var revision *int64
		var validation, document *string
		if err = rows.Scan(&id, &resolution.name, &lifecycle, &revision, &validation, &document); err != nil {
			return err
		}
		switch {
		case lifecycle == "archived":
			resolution.reason = coreapi.HealthIssueReasonTargetArchived
		case revision == nil:
			resolution.reason = coreapi.HealthIssueReasonRevisionMissing
		case validation != nil && *validation == "invalid":
			resolution.reason = coreapi.HealthIssueReasonRevisionInvalid
		default:
			resolution.document = document
		}
		r.apis[id] = resolution
	}
	return rows.Err()
}

func (r *healthResolver) api(id, operationID string) (coreapi.HealthIssueReason, string, error) {
	resolution, ok := r.apis[id]
	if !ok {
		if err := r.lookupApis([]string{id}); err != nil {
			return "", "", err
		}
		resolution, ok = r.apis[id]
		if !ok {
			resolution = apiResolution{reason: coreapi.HealthIssueReasonTargetUnavailable}
			r.apis[id] = resolution
		}
	}
	if resolution.reason != "" || operationID == "" {
		return resolution.reason, resolution.name, nil
	}
	operations, cached := r.contractCache[id]
	if !cached {
		operations = map[string]bool{}
		if resolution.document == nil {
			return coreapi.HealthIssueReasonRevisionInvalid, resolution.name, nil
		}
		contract, err := openapiimport.Contract(*resolution.document)
		if err != nil {
			return coreapi.HealthIssueReasonRevisionInvalid, resolution.name, nil
		}
		for _, operation := range contract.Operations {
			if !operation.OperationId.IsNull() {
				name, _ := operation.OperationId.Get()
				operations[name] = true
			}
		}
		r.contractCache[id] = operations
	}
	if !operations[operationID] {
		return coreapi.HealthIssueReasonOperationMissing, resolution.name, nil
	}
	return "", resolution.name, nil
}

// prefetch resolves every target the sources reference with one statement per
// kind of row, so the per-reference checks then run on warm caches instead of
// issuing up to four statements per distinct target.
func (r *healthResolver) prefetch(sources []healthContextSource) error {
	documents, snippets, assets, apis := []healthDocumentTarget{}, []healthSnippetTarget{}, []string{}, []string{}
	seenDocuments, seenSnippets, seenAssets, seenApis := map[string]bool{}, map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, source := range sources {
		for _, ref := range source.refs {
			switch ref.referenceType {
			case coreapi.HealthReferenceTypeDocumentReference:
				t := healthDocumentTarget{ref.targetID, source.locale}
				if _, done := r.documents[t.key()]; !done && !seenDocuments[t.key()] {
					seenDocuments[t.key()] = true
					documents = append(documents, t)
				}
			case coreapi.HealthReferenceTypeSnippetReference:
				t := healthSnippetTarget{ref.targetID, int64(ref.revision), source.locale}
				if _, done := r.snippets[t.key()]; !done && !seenSnippets[t.key()] {
					seenSnippets[t.key()] = true
					snippets = append(snippets, t)
				}
			case coreapi.HealthReferenceTypeAssetReference:
				if _, done := r.assets[ref.targetID]; !done && !seenAssets[ref.targetID] {
					seenAssets[ref.targetID] = true
					assets = append(assets, ref.targetID)
				}
			case coreapi.HealthReferenceTypeApiReference:
				if _, done := r.apis[ref.targetID]; !done && !seenApis[ref.targetID] {
					seenApis[ref.targetID] = true
					apis = append(apis, ref.targetID)
				}
			}
		}
	}
	resolved, err := r.lookupDocuments(documents)
	if err != nil {
		return err
	}
	for k, resolution := range resolved {
		r.documents[k] = resolution
	}
	snippetResolutions, err := r.lookupSnippets(snippets)
	if err != nil {
		return err
	}
	for k, res := range snippetResolutions {
		r.snippets[k] = res
	}
	assetResolutions, err := r.lookupAssets(assets)
	if err != nil {
		return err
	}
	for k, res := range assetResolutions {
		r.assets[k] = res
	}
	// An id the batch did not return does not exist in the Project; resolve it
	// here so the check never falls back to one statement per missing target.
	for _, id := range assets {
		if _, found := r.assets[id]; !found {
			r.assets[id] = assetResolution{reason: coreapi.HealthIssueReasonAssetMissing}
		}
	}
	if err := r.lookupApis(apis); err != nil {
		return err
	}
	for _, id := range apis {
		if _, found := r.apis[id]; !found {
			r.apis[id] = apiResolution{reason: coreapi.HealthIssueReasonTargetUnavailable}
		}
	}
	return nil
}

func healthIssue(ref healthRef, reason coreapi.HealthIssueReason, status coreapi.HealthIssueStatus, sourceTitle, targetTitle string, sourceBody any) coreapi.HealthIssue {
	anchor := nullable.NewNullNullable[string]()
	if ref.anchor != "" {
		anchor = nullable.NewNullableWithValue(ref.anchor)
	}
	operation := nullable.NewNullNullable[string]()
	if ref.operationID != "" {
		operation = nullable.NewNullableWithValue(ref.operationID)
	}
	// Strict permission-mask invariant: absent, cross-Project, and
	// caller-unreadable targets must stay indistinguishable, with both
	// targetTitle and blockExcerpt masked to null.
	maskedTargetTitle := nullable.NewNullNullable[string]()
	maskedExcerpt := nullable.NewNullNullable[string]()
	if reason != coreapi.HealthIssueReasonTargetUnavailable {
		maskedTargetTitle = nullableText(targetTitle)
		maskedExcerpt = nullableText(extractBlockExcerpt(sourceBody, ref.blockID, ref.pointer))
	}
	return coreapi.HealthIssue{
		Pointer: ref.pointer, BlockId: ref.blockID,
		ReferenceType: ref.referenceType, TargetId: ref.targetID,
		Anchor: anchor, OperationId: operation, Status: status, Reason: reason,
		SourceTitle: nullableText(sourceTitle), TargetTitle: maskedTargetTitle, BlockExcerpt: maskedExcerpt,
	}
}

// checkContext emits only problem references and returns the complete counts.
func (r *healthResolver) checkContext(sourceDocID string, body any, locale, sourceTitle string) ([]coreapi.HealthIssue, coreapi.HealthIssueSummary, bool, error) {
	return r.checkRefs(sourceDocID, body, kdocHealthRefs(body), locale, sourceTitle)
}

// checkRefs is checkContext over references that were already collected from
// the body, so a context is parsed once per report.
func (r *healthResolver) checkRefs(sourceDocID string, body any, refs []healthRef, locale, sourceTitle string) ([]coreapi.HealthIssue, coreapi.HealthIssueSummary, bool, error) {
	selfBody := bodyMap(body)
	issues := []coreapi.HealthIssue{}
	summary := coreapi.HealthIssueSummary{}
	for _, ref := range refs {
		summary.References++
		switch ref.referenceType {
		case coreapi.HealthReferenceTypeDocumentReference:
			if sourceDocID != "" && ref.targetID == sourceDocID {
				// Self-references inside a working copy or revision resolve
				// against that exact context body instead of requiring a prior
				// approved revision.
				if ref.anchor != "" && !hasBlockId(selfBody, ref.anchor) {
					issues = append(issues, healthIssue(ref, coreapi.HealthIssueReasonAnchorMissing, coreapi.HealthIssueStatusBroken, sourceTitle, sourceTitle, body))
				} else if reason := excerptHealthReason(ref, selfBody); reason != "" {
					issues = append(issues, healthIssue(ref, reason, coreapi.HealthIssueStatusBroken, sourceTitle, sourceTitle, body))
				}
				continue
			}
			resolution, err := r.document(ref.targetID, locale)
			if err != nil {
				return nil, summary, false, err
			}
			reason := resolution.reason
			if reason == "" && ref.anchor != "" && !hasBlockId(resolution.body, ref.anchor) {
				reason = coreapi.HealthIssueReasonAnchorMissing
			}
			if reason == "" {
				reason = excerptHealthReason(ref, resolution.body)
			}
			if reason != "" {
				issues = append(issues, healthIssue(ref, reason, coreapi.HealthIssueStatusBroken, sourceTitle, resolution.title, body))
			}
		case coreapi.HealthReferenceTypeSnippetReference:
			res, err := r.snippet(ref.targetID, ref.revision, locale)
			if err != nil {
				return nil, summary, false, err
			}
			if res.reason != "" {
				issues = append(issues, healthIssue(ref, res.reason, coreapi.HealthIssueStatusBroken, sourceTitle, res.title, body))
			}
		case coreapi.HealthReferenceTypeAssetReference:
			res, err := r.asset(ref.targetID)
			if err != nil {
				return nil, summary, false, err
			}
			if res.reason != "" {
				issues = append(issues, healthIssue(ref, res.reason, coreapi.HealthIssueStatusBroken, sourceTitle, res.title, body))
			}
		case coreapi.HealthReferenceTypeApiReference:
			reason, title, err := r.api(ref.targetID, ref.operationID)
			if err != nil {
				return nil, summary, false, err
			}
			if reason != "" {
				issues = append(issues, healthIssue(ref, reason, coreapi.HealthIssueStatusBroken, sourceTitle, title, body))
			}
		case coreapi.HealthReferenceTypeBlockLink:
			if ref.targetID == "" || !hasBlockId(selfBody, ref.targetID) {
				issues = append(issues, healthIssue(ref, coreapi.HealthIssueReasonAnchorMissing, coreapi.HealthIssueStatusBroken, sourceTitle, sourceTitle, body))
			}
		case coreapi.HealthReferenceTypeExternalLink:
			issues = append(issues, healthIssue(ref, coreapi.HealthIssueReasonExternalNotChecked, coreapi.HealthIssueStatusUnverified, sourceTitle, "", body))
		}
	}
	for _, issue := range issues {
		if issue.Status == coreapi.HealthIssueStatusBroken {
			summary.Broken++
		} else {
			summary.Unverified++
		}
	}
	truncated := len(issues) > healthIssueLimit
	if truncated {
		issues = issues[:healthIssueLimit]
	}
	return issues, summary, truncated, nil
}

func bodyMap(body any) map[string]any {
	// A decoded body is already a map; the round trip below is only for other
	// shapes, and it would re-parse every context of a health report.
	if value, ok := body.(map[string]any); ok {
		return value
	}
	raw, err := json.Marshal(body)
	if err != nil {
		slog.Error("normalize health body", "error", err)
		return map[string]any{}
	}
	value := map[string]any{}
	if err := json.Unmarshal(raw, &value); err != nil {
		slog.Error("normalize health body", "error", err)
	}
	return value
}

// excerptHealthReason reports a documentRef block whose target subtree would
// contain a binding-type block and therefore cannot be frozen as a paragraph
// excerpt. Inline documentLink occurrences are navigation, not excerpts, and
// are never checked here.
func excerptHealthReason(ref healthRef, target map[string]any) coreapi.HealthIssueReason {
	if ref.occurrenceID != "" || ref.anchor == "" || target == nil {
		return ""
	}
	located := findBlockByID(target, ref.anchor)
	if located == nil || excerptSubtreeSupported(located.node) {
		return ""
	}
	return coreapi.HealthIssueReasonExcerptBindingUnsupported
}

type healthContextSource struct {
	kind     coreapi.HealthContextKind
	locale   string
	revision *int
	title    string
	body     any
	// refs are the health references of body, collected once when the source
	// is built so prefetch and the check share one parse.
	refs []healthRef
}

// documentHealth is the P8-T002 current-context report. It requires Document
// read and masks invisible Documents exactly like getDocumentGovernance.
func (s *projectSession) documentHealth(id string) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/documentId"), nil
	}
	var project string
	if err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadDocument(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	sources, err := s.healthSources(id)
	if err != nil {
		return nil, err
	}
	resolver := newHealthResolver(s, p.ProjectId)
	if err = resolver.prefetch(sources); err != nil {
		return nil, err
	}
	contexts := make([]coreapi.HealthContext, 0, len(sources))
	total := coreapi.HealthIssueSummary{}
	for _, source := range sources {
		issues, summary, truncated, err := resolver.checkRefs(id, source.body, source.refs, source.locale, source.title)
		if err != nil {
			return nil, err
		}
		total.References += summary.References
		total.Broken += summary.Broken
		total.Unverified += summary.Unverified
		revision := nullable.NewNullNullable[int]()
		if source.revision != nil {
			revision = nullable.NewNullableWithValue(*source.revision)
		}
		contexts = append(contexts, coreapi.HealthContext{
			Kind: source.kind, Locale: source.locale, Revision: revision,
			Issues: issues, IssuesTruncated: truncated, Summary: summary,
		})
	}
	report := coreapi.DocumentHealth{
		DocumentId: coreapi.Id(id), EvaluatedOn: coreapi.BusinessDate{Time: time.Now().UTC()},
		Contexts: contexts, Summary: total,
	}
	return &projectResponse{status: 200, body: report}, nil
}

// healthSources returns every WorkingCopy plus each current review/approved
// Revision once, ordered by kind, Locale and Revision. Historical Revisions
// that are no longer current are not scanned.
func (s *projectSession) healthSources(id string) ([]healthContextSource, error) {
	rows, err := s.tx.Query(s.ctx, `SELECT w.locale,w.title,w.body,v.review_revision,v.approved_revision
 FROM document_working_copies w JOIN document_variants v USING(document_id,locale)
 WHERE w.document_id=$1 AND v.deleted_at IS NULL ORDER BY w.locale COLLATE "C"`, id)
	if err != nil {
		return nil, err
	}
	type variantRow struct {
		locale, title    string
		body             []byte
		review, approved *int
	}
	variants := []variantRow{}
	for rows.Next() {
		var row variantRow
		if err = rows.Scan(&row.locale, &row.title, &row.body, &row.review, &row.approved); err != nil {
			rows.Close()
			return nil, err
		}
		variants = append(variants, row)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	// The current review/approved Revisions of every Locale come in one
	// statement instead of one per Locale pointer.
	type revisionPointer struct {
		locale string
		number int
	}
	pointers := []revisionPointer{}
	locales, numbers := []string{}, []int64{}
	for _, row := range variants {
		seen := map[int64]bool{}
		for _, pointer := range []*int{row.review, row.approved} {
			if pointer == nil || seen[int64(*pointer)] {
				continue
			}
			seen[int64(*pointer)] = true
			pointers = append(pointers, revisionPointer{row.locale, *pointer})
			locales = append(locales, row.locale)
			numbers = append(numbers, int64(*pointer))
		}
	}
	revisions := map[revisionPointer]healthRevision{}
	if len(pointers) > 0 {
		rrows, e := s.tx.Query(s.ctx, `SELECT r.locale,r.revision_no,r.title,r.body
 FROM document_revisions r
 JOIN unnest($1::text[],$2::bigint[]) AS k(locale,revision_no) ON r.locale=k.locale AND r.revision_no=k.revision_no
 WHERE r.document_id=$3`, locales, numbers, id)
		if e != nil {
			return nil, e
		}
		for rrows.Next() {
			var pointer revisionPointer
			var revision healthRevision
			if e = rrows.Scan(&pointer.locale, &pointer.number, &revision.title, &revision.body); e != nil {
				rrows.Close()
				return nil, e
			}
			revisions[pointer] = revision
		}
		e = rrows.Err()
		rrows.Close()
		if e != nil {
			return nil, e
		}
	}
	decode := func(raw []byte) (any, error) {
		var body any
		if e := json.Unmarshal(raw, &body); e != nil {
			return nil, e
		}
		return body, nil
	}
	sources := []healthContextSource{}
	for _, row := range variants {
		body, e := decode(row.body)
		if e != nil {
			return nil, e
		}
		sources = append(sources, healthContextSource{kind: coreapi.HealthContextKindWorkingCopy, locale: row.locale, title: row.title, body: body, refs: kdocHealthRefs(body)})
		seen := map[int64]bool{}
		for _, pointer := range []*int{row.review, row.approved} {
			if pointer == nil || seen[int64(*pointer)] {
				continue
			}
			seen[int64(*pointer)] = true
			key := revisionPointer{row.locale, *pointer}
			revision, found := revisions[key]
			if !found {
				// A Locale pointer without its Revision row, as before.
				return nil, pgx.ErrNoRows
			}
			revisionBody, e := decode(revision.body)
			if e != nil {
				return nil, e
			}
			number := key.number
			sources = append(sources, healthContextSource{kind: coreapi.HealthContextKindRevision, locale: row.locale, revision: &number, title: revision.title, body: revisionBody, refs: kdocHealthRefs(revisionBody)})
		}
	}
	sort.SliceStable(sources, func(i, j int) bool {
		left, right := sources[i], sources[j]
		if left.kind != right.kind {
			return left.kind == coreapi.HealthContextKindWorkingCopy
		}
		if left.locale != right.locale {
			return left.locale < right.locale
		}
		leftRevision, rightRevision := 0, 0
		if left.revision != nil {
			leftRevision = *left.revision
		}
		if right.revision != nil {
			rightRevision = *right.revision
		}
		return leftRevision < rightRevision
	})
	return sources, nil
}
