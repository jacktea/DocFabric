package core

import (
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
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

func (r *healthResolver) readableDocumentTitle(target, locale string) (string, error) {
	var title string
	if locale != "" {
		err := r.s.tx.QueryRow(r.s.ctx, `SELECT w.title FROM document_working_copies w JOIN document_variants v USING(document_id,locale) WHERE w.document_id=$1 AND w.locale=$2 AND v.deleted_at IS NULL`, target, locale).Scan(&title)
		if err == nil {
			return title, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
	}
	err := r.s.tx.QueryRow(r.s.ctx, `SELECT w.title FROM document_working_copies w JOIN document_variants v USING(document_id,locale) WHERE w.document_id=$1 AND v.deleted_at IS NULL ORDER BY w.locale COLLATE "C" LIMIT 1`, target).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return title, err
}

// document resolves a documentRef target under the current principal's
// authorization and the source context Locale. Absent, cross-Project and
// invisible targets are one target_unavailable reason; no title or existence
// is returned.
func (r *healthResolver) document(target, locale string) (documentResolution, error) {
	key := target + "\x00" + locale
	if cached, ok := r.documents[key]; ok {
		return cached, nil
	}
	resolution := documentResolution{}
	row, err := scanDocument(r.s.tx.QueryRow(r.s.ctx, selectDocument+" WHERE d.id=$1 AND d.deleted_at IS NULL", target, r.s.principal))
	if errors.Is(err, pgx.ErrNoRows) {
		resolution.reason = coreapi.HealthIssueReasonTargetUnavailable
		r.documents[key] = resolution
		return resolution, nil
	}
	if err != nil {
		return resolution, err
	}
	switch {
	case row.role() == "" || row.project != r.project:
		resolution.reason = coreapi.HealthIssueReasonTargetUnavailable
	case row.projectArchived || row.spaceArchived:
		resolution.reason = coreapi.HealthIssueReasonTargetArchived
		title, titleErr := r.readableDocumentTitle(target, locale)
		if titleErr != nil {
			return resolution, titleErr
		}
		resolution.title = title
	default:
		var state string
		var approved *int
		err = r.s.tx.QueryRow(r.s.ctx, "SELECT editorial_state,approved_revision FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL", target, locale).
			Scan(&state, &approved)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			resolution.reason = coreapi.HealthIssueReasonTargetLocaleMissing
			title, titleErr := r.readableDocumentTitle(target, "")
			if titleErr != nil {
				return resolution, titleErr
			}
			resolution.title = title
		case err != nil:
			return resolution, err
		case state == "archived":
			resolution.reason = coreapi.HealthIssueReasonTargetArchived
			title, titleErr := r.readableDocumentTitle(target, locale)
			if titleErr != nil {
				return resolution, titleErr
			}
			resolution.title = title
		case approved == nil:
			resolution.reason = coreapi.HealthIssueReasonTargetUnapproved
			title, titleErr := r.readableDocumentTitle(target, locale)
			if titleErr != nil {
				return resolution, titleErr
			}
			resolution.title = title
		default:
			var title string
			var raw []byte
			err = r.s.tx.QueryRow(r.s.ctx, "SELECT title,body FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3", target, locale, *approved).Scan(&title, &raw)
			if err != nil {
				return resolution, err
			}
			body := map[string]any{}
			if err = json.Unmarshal(raw, &body); err != nil {
				return resolution, err
			}
			resolution.title = title
			resolution.body = body
		}
	}
	r.documents[key] = resolution
	return resolution, nil
}

func (r *healthResolver) snippet(id string, revision int, locale string) (snippetResolution, error) {
	key := id + "\x00" + strconv.Itoa(revision) + "\x00" + locale
	if res, ok := r.snippets[key]; ok {
		return res, nil
	}
	var name string
	var rev *int
	var approved *time.Time
	err := r.s.tx.QueryRow(r.s.ctx, `SELECT n.name,r.revision_no,r.approved_at FROM snippets n
 LEFT JOIN snippet_revisions r ON r.snippet_id=n.id AND r.revision_no=$3 AND r.locale=$4
 WHERE n.id=$1 AND n.project_id=$2`, id, r.project, revision, locale).Scan(&name, &rev, &approved)
	res := snippetResolution{}
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		res.reason = coreapi.HealthIssueReasonRevisionMissing
	case err != nil:
		return res, err
	case rev == nil:
		res.reason = coreapi.HealthIssueReasonRevisionMissing
		res.title = name
	case approved == nil:
		res.reason = coreapi.HealthIssueReasonRevisionUnapproved
		res.title = name
	default:
		res.title = name
	}
	r.snippets[key] = res
	return res, nil
}

func (r *healthResolver) asset(id string) (assetResolution, error) {
	if res, ok := r.assets[id]; ok {
		return res, nil
	}
	var name string
	var exists bool
	err := r.s.tx.QueryRow(r.s.ctx, `SELECT a.name, EXISTS(SELECT 1 FROM asset_versions v WHERE v.asset_id=a.id) FROM assets a
 WHERE a.id=$1 AND a.project_id=$2`, id, r.project).Scan(&name, &exists)
	res := assetResolution{}
	if errors.Is(err, pgx.ErrNoRows) {
		res.reason = coreapi.HealthIssueReasonAssetMissing
		r.assets[id] = res
		return res, nil
	}
	if err != nil {
		return res, err
	}
	res.title = name
	if !exists {
		res.reason = coreapi.HealthIssueReasonAssetMissing
	}
	r.assets[id] = res
	return res, nil
}

func (r *healthResolver) api(id, operationID string) (coreapi.HealthIssueReason, string, error) {
	resolution, ok := r.apis[id]
	if !ok {
		var name, lifecycle string
		var revision *int
		var validation, document *string
		err := r.s.tx.QueryRow(r.s.ctx, `SELECT d.name,d.lifecycle,r.revision_no,r.validation->>'state',r.document
 FROM api_definitions d
 LEFT JOIN LATERAL (
   SELECT revision_no,validation,document FROM api_definition_revisions
   WHERE api_definition_id=d.id ORDER BY revision_no DESC LIMIT 1
 ) r ON true
 WHERE d.id=$1 AND d.project_id=$2 AND d.deleted_at IS NULL`, id, r.project).Scan(&name, &lifecycle, &revision, &validation, &document)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			resolution.reason = coreapi.HealthIssueReasonTargetUnavailable
		case err != nil:
			return "", "", err
		case lifecycle == "archived":
			resolution.reason = coreapi.HealthIssueReasonTargetArchived
			resolution.name = name
		case revision == nil:
			resolution.reason = coreapi.HealthIssueReasonRevisionMissing
			resolution.name = name
		case validation != nil && *validation == "invalid":
			resolution.reason = coreapi.HealthIssueReasonRevisionInvalid
			resolution.name = name
		default:
			resolution.name = name
			resolution.document = document
		}
		r.apis[id] = resolution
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
	refs := kdocHealthRefs(body)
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
	raw, _ := json.Marshal(body)
	value := map[string]any{}
	_ = json.Unmarshal(raw, &value)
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
	contexts := make([]coreapi.HealthContext, 0, len(sources))
	total := coreapi.HealthIssueSummary{}
	for _, source := range sources {
		issues, summary, truncated, err := resolver.checkContext(id, source.body, source.locale, source.title)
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
	sources := []healthContextSource{}
	for _, row := range variants {
		var body any
		if err = json.Unmarshal(row.body, &body); err != nil {
			return nil, err
		}
		sources = append(sources, healthContextSource{kind: coreapi.HealthContextKindWorkingCopy, locale: row.locale, title: row.title, body: body})
		seen := map[int]bool{}
		for _, pointer := range []*int{row.review, row.approved} {
			if pointer == nil || seen[*pointer] {
				continue
			}
			seen[*pointer] = true
			var revTitle string
			var raw []byte
			if err = s.tx.QueryRow(s.ctx, `SELECT title,body FROM document_revisions
 WHERE document_id=$1 AND locale=$2 AND revision_no=$3`, id, row.locale, *pointer).Scan(&revTitle, &raw); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return nil, err
				}
				return nil, err
			}
			var revisionBody any
			if err = json.Unmarshal(raw, &revisionBody); err != nil {
				return nil, err
			}
			number := *pointer
			sources = append(sources, healthContextSource{kind: coreapi.HealthContextKindRevision, locale: row.locale, revision: &number, title: revTitle, body: revisionBody})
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
