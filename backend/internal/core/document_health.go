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
	body   map[string]any
}

type apiResolution struct {
	reason   coreapi.HealthIssueReason
	document *string
}

type healthResolver struct {
	s             *projectSession
	project       string
	documents     map[string]documentResolution
	snippets      map[string]coreapi.HealthIssueReason
	assets        map[string]coreapi.HealthIssueReason
	apis          map[string]apiResolution
	contractCache map[string]map[string]bool
}

func newHealthResolver(s *projectSession, project string) *healthResolver {
	return &healthResolver{
		s: s, project: project,
		documents: map[string]documentResolution{}, snippets: map[string]coreapi.HealthIssueReason{},
		assets: map[string]coreapi.HealthIssueReason{}, apis: map[string]apiResolution{},
		contractCache: map[string]map[string]bool{},
	}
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
	row, err := scanDocument(r.s.tx.QueryRow(r.s.ctx, selectDocument+" WHERE d.id=$1", target, r.s.principal))
	if errors.Is(err, pgx.ErrNoRows) {
		resolution.reason = coreapi.TargetUnavailable
		r.documents[key] = resolution
		return resolution, nil
	}
	if err != nil {
		return resolution, err
	}
	switch {
	case row.role() == "" || row.project != r.project:
		resolution.reason = coreapi.TargetUnavailable
	case row.projectArchived || row.spaceArchived:
		resolution.reason = coreapi.TargetArchived
	default:
		var state string
		var approved *int
		err = r.s.tx.QueryRow(r.s.ctx, "SELECT editorial_state,approved_revision FROM document_variants WHERE document_id=$1 AND locale=$2", target, locale).
			Scan(&state, &approved)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			resolution.reason = coreapi.TargetLocaleMissing
		case err != nil:
			return resolution, err
		case state == "archived":
			resolution.reason = coreapi.TargetArchived
		case approved == nil:
			resolution.reason = coreapi.TargetUnapproved
		default:
			var raw []byte
			err = r.s.tx.QueryRow(r.s.ctx, "SELECT body FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3", target, locale, *approved).Scan(&raw)
			if err != nil {
				return resolution, err
			}
			body := map[string]any{}
			if err = json.Unmarshal(raw, &body); err != nil {
				return resolution, err
			}
			resolution.body = body
		}
	}
	r.documents[key] = resolution
	return resolution, nil
}

func (r *healthResolver) snippet(id string, revision int, locale string) (coreapi.HealthIssueReason, error) {
	key := id + "\x00" + strconv.Itoa(revision) + "\x00" + locale
	if reason, ok := r.snippets[key]; ok {
		return reason, nil
	}
	var approved *time.Time
	err := r.s.tx.QueryRow(r.s.ctx, `SELECT r.approved_at FROM snippets n
 JOIN snippet_revisions r ON r.snippet_id=n.id
 WHERE n.id=$1 AND n.project_id=$2 AND r.revision_no=$3 AND r.locale=$4`, id, r.project, revision, locale).Scan(&approved)
	reason := coreapi.HealthIssueReason("")
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		reason = coreapi.RevisionMissing
	case err != nil:
		return reason, err
	case approved == nil:
		reason = coreapi.RevisionUnapproved
	}
	r.snippets[key] = reason
	return reason, nil
}

func (r *healthResolver) asset(id string) (coreapi.HealthIssueReason, error) {
	if reason, ok := r.assets[id]; ok {
		return reason, nil
	}
	var exists bool
	err := r.s.tx.QueryRow(r.s.ctx, `SELECT EXISTS(SELECT 1 FROM assets a JOIN asset_versions v ON v.asset_id=a.id
 WHERE a.id=$1 AND a.project_id=$2)`, id, r.project).Scan(&exists)
	if err != nil {
		return "", err
	}
	reason := coreapi.HealthIssueReason("")
	if !exists {
		reason = coreapi.AssetMissing
	}
	r.assets[id] = reason
	return reason, nil
}

func (r *healthResolver) api(id, operationID string) (coreapi.HealthIssueReason, error) {
	resolution, ok := r.apis[id]
	if !ok {
		var lifecycle string
		var revision *int
		var validation, document *string
		err := r.s.tx.QueryRow(r.s.ctx, `SELECT d.lifecycle,r.revision_no,r.validation->>'state',r.document
 FROM api_definitions d
 LEFT JOIN LATERAL (
   SELECT revision_no,validation,document FROM api_definition_revisions
   WHERE api_definition_id=d.id ORDER BY revision_no DESC LIMIT 1
 ) r ON true
 WHERE d.id=$1 AND d.project_id=$2`, id, r.project).Scan(&lifecycle, &revision, &validation, &document)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			resolution.reason = coreapi.TargetUnavailable
		case err != nil:
			return "", err
		case lifecycle == "archived":
			resolution.reason = coreapi.TargetArchived
		case revision == nil:
			resolution.reason = coreapi.RevisionMissing
		case validation != nil && *validation == "invalid":
			resolution.reason = coreapi.RevisionInvalid
		default:
			resolution.document = document
		}
		r.apis[id] = resolution
	}
	if resolution.reason != "" || operationID == "" {
		return resolution.reason, nil
	}
	operations, cached := r.contractCache[id]
	if !cached {
		operations = map[string]bool{}
		if resolution.document == nil {
			return coreapi.RevisionInvalid, nil
		}
		contract, err := openapiimport.Contract(*resolution.document)
		if err != nil {
			return coreapi.RevisionInvalid, nil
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
		return coreapi.OperationMissing, nil
	}
	return "", nil
}

func healthIssue(ref healthRef, reason coreapi.HealthIssueReason, status coreapi.HealthIssueStatus) coreapi.HealthIssue {
	anchor := nullable.NewNullNullable[string]()
	if ref.anchor != "" {
		anchor = nullable.NewNullableWithValue(ref.anchor)
	}
	operation := nullable.NewNullNullable[string]()
	if ref.operationID != "" {
		operation = nullable.NewNullableWithValue(ref.operationID)
	}
	return coreapi.HealthIssue{
		Pointer: ref.pointer, BlockId: ref.blockID,
		ReferenceType: ref.referenceType, TargetId: ref.targetID,
		Anchor: anchor, OperationId: operation, Status: status, Reason: reason,
	}
}

// checkContext emits only problem references and returns the complete counts.
func (r *healthResolver) checkContext(body any, locale string) ([]coreapi.HealthIssue, coreapi.HealthIssueSummary, bool, error) {
	refs := kdocHealthRefs(body)
	issues := []coreapi.HealthIssue{}
	summary := coreapi.HealthIssueSummary{}
	for _, ref := range refs {
		summary.References++
		switch ref.referenceType {
		case coreapi.HealthReferenceTypeDocumentReference:
			resolution, err := r.document(ref.targetID, locale)
			if err != nil {
				return nil, summary, false, err
			}
			reason := resolution.reason
			if reason == "" && ref.anchor != "" && !hasBlockId(resolution.body, ref.anchor) {
				reason = coreapi.AnchorMissing
			}
			if reason != "" {
				issues = append(issues, healthIssue(ref, reason, coreapi.HealthIssueStatusBroken))
			}
		case coreapi.HealthReferenceTypeSnippetReference:
			reason, err := r.snippet(ref.targetID, ref.revision, locale)
			if err != nil {
				return nil, summary, false, err
			}
			if reason != "" {
				issues = append(issues, healthIssue(ref, reason, coreapi.HealthIssueStatusBroken))
			}
		case coreapi.HealthReferenceTypeAssetReference:
			reason, err := r.asset(ref.targetID)
			if err != nil {
				return nil, summary, false, err
			}
			if reason != "" {
				issues = append(issues, healthIssue(ref, reason, coreapi.HealthIssueStatusBroken))
			}
		case coreapi.HealthReferenceTypeApiReference:
			reason, err := r.api(ref.targetID, ref.operationID)
			if err != nil {
				return nil, summary, false, err
			}
			if reason != "" {
				issues = append(issues, healthIssue(ref, reason, coreapi.HealthIssueStatusBroken))
			}
		case coreapi.HealthReferenceTypeBlockLink:
			if ref.targetID == "" || !hasBlockId(bodyMap(body), ref.targetID) {
				issues = append(issues, healthIssue(ref, coreapi.AnchorMissing, coreapi.HealthIssueStatusBroken))
			}
		case coreapi.HealthReferenceTypeExternalLink:
			issues = append(issues, healthIssue(ref, coreapi.ExternalNotChecked, coreapi.HealthIssueStatusUnverified))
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

type healthContextSource struct {
	kind     coreapi.HealthContextKind
	locale   string
	revision *int
	body     any
}

// documentHealth is the P8-T002 current-context report. It requires Document
// read and masks invisible Documents exactly like getDocumentGovernance.
func (s *projectSession) documentHealth(id string) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/documentId"), nil
	}
	var project string
	if err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1", id).Scan(&project); err != nil {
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
		issues, summary, truncated, err := resolver.checkContext(source.body, source.locale)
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
	rows, err := s.tx.Query(s.ctx, `SELECT w.locale,w.body,v.review_revision,v.approved_revision
 FROM document_working_copies w JOIN document_variants v USING(document_id,locale)
 WHERE w.document_id=$1 ORDER BY w.locale COLLATE "C"`, id)
	if err != nil {
		return nil, err
	}
	type variantRow struct {
		locale           string
		body             []byte
		review, approved *int
	}
	variants := []variantRow{}
	for rows.Next() {
		var row variantRow
		if err = rows.Scan(&row.locale, &row.body, &row.review, &row.approved); err != nil {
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
		sources = append(sources, healthContextSource{kind: coreapi.HealthContextKindWorkingCopy, locale: row.locale, body: body})
		seen := map[int]bool{}
		for _, pointer := range []*int{row.review, row.approved} {
			if pointer == nil || seen[*pointer] {
				continue
			}
			seen[*pointer] = true
			var raw []byte
			if err = s.tx.QueryRow(s.ctx, `SELECT body FROM document_revisions
 WHERE document_id=$1 AND locale=$2 AND revision_no=$3`, id, row.locale, *pointer).Scan(&raw); err != nil {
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
			sources = append(sources, healthContextSource{kind: coreapi.HealthContextKindRevision, locale: row.locale, revision: &number, body: revisionBody})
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
