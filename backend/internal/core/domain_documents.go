package core

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/oapi-codegen/nullable"
)

// DocumentResult holds a Document representation + ETag (+ initial WorkingCopy ETag).
type DocumentResult struct {
	Document        coreapi.Document
	ETag            string
	WorkingCopyETag string
	Locale          string
	Title           string
	Audience        coreapi.Audience
}

// CreateDocumentDraftInput creates a Document + initial WorkingCopy + SpaceNode.
type CreateDocumentDraftInput struct {
	SpaceID            string
	Locale             *string
	DefaultAudience    *string
	Title              string
	Audience           string
	OwnerUserID        *string
	ParentNodeID       *string
	Position           *int
	Slug               *string
	Body               any
	BodyPointer        string // "/body" (REST) or "/markdown" (MCP)
	ReferencedAssetIDs []string
	IdempotencyKey     string
	HasIdempotency     bool
	Fingerprint        string
	Operation          string
	ValidateBody       func(d *DomainTx, project, space string) (*parsedDocCreateInput, error)
}

type parsedDocCreateInput struct {
	locale       string
	title        string
	audience     string
	owner        *string
	parentNodeID *string
	position     *int
	explicitSlug *string
	body         any
}

// DocumentWorkingCopyResult holds a WorkingCopy + strong ETag + optional active
// variant editorial state.
type DocumentWorkingCopyResult struct {
	WorkingCopy    coreapi.WorkingCopy
	ETag           string
	EditorialState string
	SpaceID        string
	ProjectID      string
}

// SaveDocumentWorkingCopyInput updates a WorkingCopy using either strict REST
// If-Match + approvedRevision comparison or MCP expectedETag + lossy guard.
type SaveDocumentWorkingCopyInput struct {
	DocumentID              string
	Locale                  *string // optional when DefaultLocaleFallback is true
	IfMatch                 string  // required when REST mode
	HasIfMatch              bool
	IfMatchCount            int
	HasAuthCredentials      bool
	HasBodyField            bool
	UseETagPreconditionOnly bool // true for MCP, false for REST
	ExpectedETag            string
	ConfirmLossyOverwrite   bool
	Title                   *string
	Audience                *string
	Body                    any
	BodyPointer             string
	ExpectedApprovedRev     nullable.Nullable[coreapi.NullableRevisionNumber]
	ReferencedAssetIDs      []string
	Operation               string
	PrepareRESTBody         func() (*preparedSaveWorkingCopy, *DomainError)
	ParseRESTBody           func() (coreapi.SaveWorkingCopy, *DomainError)
	ResolveMCPContent       func(currentTitle string) (resolvedTitle string, body any, assetIDs []string, err error)
}

// SaveDocumentWorkingCopyResult holds the updated WorkingCopy, synchronized
// Document/governance strong ETags, and overwritten rich block kinds (if any,
// when MCP confirmLossyOverwrite is true).
type SaveDocumentWorkingCopyResult struct {
	WorkingCopy           coreapi.WorkingCopy
	ETag                  string
	DocumentETag          string
	GovernanceETag        string
	ProjectID             string
	SpaceID               string
	EditorialState        string
	OverwrittenRichBlocks []string
}

// FreezeDocumentRevisionInput snapshots WorkingCopy into document_revisions.
type FreezeDocumentRevisionInput struct {
	DocumentID                 string
	Locale                     string
	ExpectedApprovedRevision   nullable.Nullable[coreapi.NullableRevisionNumber]
	ExpectedWorkingCopyVersion string
	IdempotencyKey             string
	Fingerprint                string
	Operation                  string
	ParseRESTBody              func() (nullable.Nullable[coreapi.NullableRevisionNumber], string, *DomainError)
}

// ActOnDocumentRevisionInput executes submit/approve/return/archive transitions.
type ActOnDocumentRevisionInput struct {
	DocumentID               string
	Locale                   string
	IfMatch                  string
	HasIfMatch               bool
	IfMatchCount             int
	Action                   string
	HintAction               string
	Revision                 nullable.Nullable[int]
	ExpectedApprovedRevision nullable.Nullable[coreapi.NullableRevisionNumber]
	Reason                   *string
	ReviewerUserID           *string
	IdempotencyKey           string
	Fingerprint              string
	Operation                string
	ParseRESTBody            func() (parsedEditorialActionInput, *DomainError)
}

type parsedEditorialActionInput struct {
	action   string
	revision nullable.Nullable[int]
	expected nullable.Nullable[coreapi.NullableRevisionNumber]
	reason   *string
	reviewer *string
}

// FreezeAndSubmitDocumentInput performs atomic single-transaction MCP freeze + submit.
type FreezeAndSubmitDocumentInput struct {
	DocumentID string
	Locale     *string
	ETag       string
	Note       *string
	Operation  string
}

// SubmitDocumentResult returns submitted revision and state.
type SubmitDocumentResult struct {
	DocumentID     string `json:"documentId"`
	Locale         string `json:"locale"`
	Revision       int    `json:"revision"`
	EditorialState string `json:"editorialState"`
}

func validKDocForWriteTx(inlineLinks bool, body any) bool {
	body = normalizeKDoc(body)
	if verdict, _ := documentValidator.Validate(body); verdict != kdoc.VerdictValid {
		return false
	}
	if inlineLinks {
		return true
	}
	links, _ := kdoc.InspectDocumentLinks(body)
	return len(links) == 0
}

func validateInlineDocumentTargetsTx(ctx context.Context, tx pgx.Tx, principal, project string, body any, pointer string) error {
	body = normalizeKDoc(body)
	okRefKind, err := validateDocumentRefKindsTx(ctx, tx, project, body, pointer)
	if err != nil {
		return err
	}
	if !okRefKind {
		return domainValidation(pointer, "document_kind_not_supported", "")
	}
	links, _ := kdoc.InspectDocumentLinks(body)
	if len(links) == 0 {
		return nil
	}
	ids := make([]string, 0, len(links))
	for _, link := range links {
		ids = append(ids, link.DocumentID)
	}
	return validateInlineDocumentTargetIDsTx(ctx, tx, principal, project, ids, pointer)
}

func validateSnippetRefsTx(ctx context.Context, tx pgx.Tx, project, locale string, body any, pointer string) error {
	return validateSnippetRefsListTx(ctx, tx, project, locale, snippetOccurrences(body), pointer)
}

func validateProjectAssetsTx(ctx context.Context, tx pgx.Tx, projectID string, assetIDs []string) error {
	if len(assetIDs) == 0 {
		return nil
	}
	for _, assetID := range assetIDs {
		if !idPattern.MatchString(assetID) {
			return domainProblem("NOT_FOUND")
		}
	}
	rows, err := tx.Query(ctx, `SELECT a.id
  FROM assets a
  WHERE a.id = ANY($1) AND a.project_id = $2
    AND NOT EXISTS (
      SELECT 1 FROM asset_cleanup_candidates c
      WHERE c.asset_id = a.id AND c.retired_at IS NOT NULL
    )
  ORDER BY a.id COLLATE "C"
  FOR SHARE OF a`, assetIDs, projectID)
	if err != nil {
		return err
	}
	defer rows.Close()
	found := make(map[string]struct{}, len(assetIDs))
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		found[id] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, assetID := range assetIDs {
		if _, ok := found[assetID]; !ok {
			return domainProblem("NOT_FOUND")
		}
	}
	return nil
}

func resolveActiveDocumentVariantLocaleTx(ctx context.Context, tx pgx.Tx, docID, rawLocale string, lock, write bool) (string, bool, error) {
	clause := ""
	if write {
		clause = " FOR UPDATE"
	} else if lock {
		clause = " FOR SHARE"
	}
	var canonical string
	err := tx.QueryRow(ctx, `SELECT locale FROM document_variants
 WHERE document_id=$1 AND deleted_at IS NULL AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC
 LIMIT 1`+clause, docID, rawLocale).Scan(&canonical)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return canonical, true, nil
}

func resolveMCPDocumentLocaleTx(ctx context.Context, tx pgx.Tx, docID, spaceID, projectDefault string, requested *string, write bool) (string, bool, error) {
	if requested != nil {
		return resolveActiveDocumentVariantLocaleTx(ctx, tx, docID, *requested, true, write)
	}
	preferred := normalizeLocale(projectDefault)
	var spaceDefault *string
	if err := tx.QueryRow(ctx, `SELECT default_locale FROM spaces WHERE id=$1`, spaceID).Scan(&spaceDefault); err == nil && spaceDefault != nil && *spaceDefault != "" {
		preferred = normalizeLocale(*spaceDefault)
	}
	rows, err := tx.Query(ctx, `SELECT locale FROM document_variants WHERE document_id=$1 AND deleted_at IS NULL ORDER BY locale COLLATE "C"`, docID)
	if err != nil {
		return "", false, err
	}
	defer rows.Close()
	var locales []string
	for rows.Next() {
		var loc string
		if err := rows.Scan(&loc); err != nil {
			return "", false, err
		}
		locales = append(locales, loc)
	}
	if err := rows.Err(); err != nil {
		return "", false, err
	}
	if len(locales) == 0 {
		return "", false, nil
	}
	for _, loc := range locales {
		if strings.EqualFold(loc, preferred) {
			return loc, true, nil
		}
	}
	return locales[0], true, nil
}

func documentPlacementInputTx(ctx context.Context, tx pgx.Tx, principal string, r documentRow) (*documentPlacementInput, error) {
	readable := readableDocumentPredicateSQL(r.memberRole == "administrator", "$2")
	rows, err := tx.Query(ctx, `WITH RECURSIVE
chain AS (
  SELECT n.id,n.parent_node_id,n.position,0 AS depth FROM space_nodes n
  WHERE n.space_id=$1 AND n.kind='document' AND n.document_id=$3
  UNION ALL
  SELECT p.id,p.parent_node_id,p.position,c.depth+1 FROM space_nodes p JOIN chain c ON p.space_id=$1 AND p.id=c.parent_node_id
  WHERE c.depth<32),
seeds AS (
  SELECT sib.id FROM space_nodes sib JOIN chain c ON sib.space_id=$1 AND sib.parent_node_id IS NOT DISTINCT FROM c.parent_node_id
  WHERE (sib.position,sib.id COLLATE "C") < (c.position,c.id COLLATE "C")),
walk AS (
  SELECT n.id,n.parent_node_id,n.kind,n.document_id FROM space_nodes n WHERE n.space_id=$1 AND n.id IN (SELECT id FROM seeds)
  UNION ALL
  SELECT ch.id,ch.parent_node_id,ch.kind,ch.document_id FROM space_nodes ch JOIN walk w ON ch.space_id=$1 AND ch.parent_node_id=w.id
  WHERE w.kind='document' AND NOT EXISTS (
    SELECT 1 FROM documents d JOIN spaces s ON s.id=d.space_id
    WHERE d.id=w.document_id AND d.deleted_at IS NULL AND d.project_id=$4 AND `+readable+`)),
members AS (
  SELECT c.id,TRUE AS in_chain FROM chain c
  UNION
  SELECT w.id,FALSE FROM walk w)
SELECT n.id,n.space_id,s.project_id,n.kind,n.parent_node_id,n.position,n.name,n.labels,n.slug,n.document_id,n.metadata_version,
 x.in_chain,d.slug,
 CASE WHEN n.kind<>'document' THEN NULL WHEN d.id IS NULL THEN FALSE ELSE (d.project_id=$4 AND `+readable+`) END,
 (SELECT CASE WHEN core_project_role(sp.project_id,$2) IS NULL THEN '' ELSE COALESCE(core_space_role(sp.id,$2),'') END
  FROM spaces sp WHERE sp.id=$1),
 (SELECT COALESCE(NULLIF(sp.default_locale,''),pr.default_locale) FROM spaces sp JOIN projects pr ON pr.id=sp.project_id WHERE sp.id=$1)
FROM members x
JOIN space_nodes n ON n.space_id=$1 AND n.id=x.id
JOIN spaces s ON s.id=n.space_id
LEFT JOIN documents d ON n.kind='document' AND d.id=n.document_id AND d.deleted_at IS NULL
ORDER BY n.position,n.id COLLATE "C"`, r.space, principal, r.id, r.project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	in := &documentPlacementInput{visibleDocs: map[string]rawTreeDocumentMeta{}}
	for rows.Next() {
		var n spaceNodeRow
		var rawLabels []byte
		var inChain, isReadable *bool
		var documentSlug, locale *string
		if err = rows.Scan(&n.id, &n.space, &n.project, &n.kind, &n.parent, &n.position, &n.name, &rawLabels, &n.slug, &n.documentID, &n.version,
			&inChain, &documentSlug, &isReadable, &in.spaceRole, &locale); err != nil {
			return nil, err
		}
		if n.labels, err = decodeFolderLabels(rawLabels); err != nil {
			return nil, err
		}
		in.nodes = append(in.nodes, n)
		in.defaultLocale = *locale
		if n.documentID != nil && isReadable != nil && *isReadable {
			docID := *n.documentID
			meta := rawTreeDocumentMeta{}
			if *inChain {
				meta.slug = documentSlug
				in.trailDocs = append(in.trailDocs, docID)
			}
			in.visibleDocs[docID] = meta
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(in.nodes) == 0 || !slices.Contains(actionsFor(in.spaceRole), coreapi.PermissionAction("read")) {
		return nil, nil
	}
	return in, nil
}

func documentDetailVariantsTx(ctx context.Context, tx pgx.Tx, id string, trailDocs []string, organization string) ([]coreapi.VariantSummary, map[string][]coreapi.VariantSummary, []coreapi.DeletedDocumentVariantSummary, error) {
	ids := make([]string, 0, len(trailDocs)+1)
	ids = append(ids, trailDocs...)
	if !slices.Contains(ids, id) {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	rows, err := tx.Query(ctx, `SELECT kind,document_id,locale,editorial_state,approved_revision,review_revision,title,audience,has_unapproved_changes,deleted_at,deleted_by,deleted_by_name,
 assigned_reviewer_user_id,assigned_at,reviewer_display_name,unresolved_annotation_count
 FROM (
  SELECT 'active' AS kind, v.document_id, v.locale, v.editorial_state::text, v.approved_revision, v.review_revision, w.title, w.audience::text, w.has_unapproved_changes,
   NULL::timestamptz AS deleted_at, NULL::public.core_id AS deleted_by, NULL::text AS deleted_by_name,
   v.assigned_reviewer_user_id, v.assigned_at,
   (SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=v.assigned_reviewer_user_id) AS reviewer_display_name,
   (SELECT count(*)::int FROM document_annotation_threads t
    WHERE t.document_id=v.document_id AND t.locale=v.locale AND t.status='open' AND t.deleted_at IS NULL) AS unresolved_annotation_count
  FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
  WHERE v.document_id = ANY($1) AND v.deleted_at IS NULL
  UNION ALL
  SELECT 'deleted', v.document_id, v.locale, NULL, NULL, NULL, w.title, NULL, NULL, v.deleted_at, v.deleted_by,
   (SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=v.deleted_by),
   NULL::text, NULL::timestamptz, NULL::text, 0::int
  FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
  WHERE v.document_id = $3 AND v.deleted_at IS NOT NULL
 ) u ORDER BY kind, document_id COLLATE "C", deleted_at DESC NULLS LAST, locale`, ids, organization, id)
	if err != nil {
		return nil, nil, nil, err
	}
	defer rows.Close()
	variantsByDoc := make(map[string][]coreapi.VariantSummary, len(ids))
	var deleted []coreapi.DeletedDocumentVariantSummary
	for rows.Next() {
		var kind, docID string
		var v coreapi.VariantSummary
		var state, audience, deletedByName *string
		var approved, review *int
		var hasUnapproved *bool
		var deletedAt *time.Time
		var deletedBy *string
		var assignedID *string
		var assignedAt *time.Time
		var reviewerDisplay *string
		var unresolved int
		if err = rows.Scan(&kind, &docID, &v.Locale, &state, &approved, &review, &v.Title, &audience, &hasUnapproved, &deletedAt, &deletedBy, &deletedByName,
			&assignedID, &assignedAt, &reviewerDisplay, &unresolved); err != nil {
			return nil, nil, nil, err
		}
		if kind == "deleted" {
			var dv coreapi.DeletedDocumentVariantSummary
			dv.Locale = v.Locale
			dv.Title = v.Title
			if deletedAt != nil && deletedBy != nil {
				dv.DeletedAt = *deletedAt
				dv.DeletedBy = coreapi.Id(*deletedBy)
			}
			if deletedByName != nil {
				dv.DeletedByName = nullable.NewNullableWithValue(*deletedByName)
			} else {
				dv.DeletedByName = nullable.NewNullNullable[string]()
			}
			deleted = append(deleted, dv)
			continue
		}
		v.EditorialState = coreapi.VariantSummaryEditorialState(*state)
		v.Audience = (*coreapi.Audience)(audience)
		v.HasUnapprovedChanges = hasUnapproved
		v.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if approved != nil {
			v.ApprovedRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approved))
		}
		v.ReviewRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if review != nil {
			v.ReviewRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*review))
		}
		applyVariantReviewSummary(&v, assignedID, assignedAt, reviewerDisplay, unresolved)
		variantsByDoc[docID] = append(variantsByDoc[docID], v)
	}
	if err = rows.Err(); err != nil {
		return nil, nil, nil, err
	}
	return variantsByDoc[id], variantsByDoc, deleted, nil
}

func documentRepresentationTx(ctx context.Context, tx pgx.Tx, principal string, r documentRow, organization string) (coreapi.Document, error) {
	input, err := documentPlacementInputTx(ctx, tx, principal, r)
	if err != nil {
		return coreapi.Document{}, err
	}
	var trailDocs []string
	if input != nil {
		trailDocs = input.trailDocs
	}
	variants, variantsByDoc, deleted, err := documentDetailVariantsTx(ctx, tx, r.id, trailDocs, organization)
	if err != nil {
		return coreapi.Document{}, err
	}
	if variants == nil {
		variants = []coreapi.VariantSummary{}
	}
	parentNodeID := nullable.NewNullNullable[coreapi.NullableId]()
	position := 1
	ancestors := []coreapi.SpaceNodeAncestor{}
	if input != nil {
		for docID, trailVariants := range variantsByDoc {
			if meta, ok := input.visibleDocs[docID]; ok {
				meta.variants = trailVariants
				input.visibleDocs[docID] = meta
			}
		}
		_, placements := projectVisibleSpaceTree(input.nodes, input.visibleDocs, "", principal, input.spaceRole, normalizeLocale(input.defaultLocale), nil)
		if placement, found := placements[r.id]; found {
			parentNodeID = nullableIDOf(placement.visibleParent)
			position = placement.position
			if placement.ancestors != nil {
				ancestors = placement.ancestors
			}
		}
	}
	doc := documentOf(r, organization, principal, parentNodeID, position, ancestors, variants)
	if err = applyNonKdocMetaTx(ctx, tx, []documentRow{r}, []*coreapi.Document{&doc}); err != nil {
		return coreapi.Document{}, err
	}
	if r.documentKind == "board" {
		summaries, bErr := loadBoardSummariesQueryTx(ctx, tx, []string{r.id}, organization)
		if bErr != nil {
			return coreapi.Document{}, bErr
		}
		if summary, ok := summaries[r.id]; ok {
			doc.Board = summary
		}
	}
	if len(deleted) > 0 {
		deletedCopy := append([]coreapi.DeletedDocumentVariantSummary(nil), deleted...)
		doc.DeletedVariants = &deletedCopy
	}
	return doc, nil
}

func draftRepresentationTx(ctx context.Context, tx pgx.Tx, id, locale, principal, role string, write bool) (coreapi.WorkingCopy, error) {
	var w coreapi.WorkingCopy
	var nonce string
	var approved *int
	var body []byte
	lock := " FOR SHARE OF w,v"
	if write {
		lock = " FOR UPDATE OF w,v"
	}
	err := tx.QueryRow(ctx, `SELECT w.version,w.title,w.audience,w.body,v.approved_revision
 FROM document_working_copies w JOIN document_variants v USING(document_id,locale)
 WHERE w.document_id=$1 AND w.locale=$2 AND v.deleted_at IS NULL`+lock, id, locale).
		Scan(&nonce, &w.Title, &w.Audience, &body, &approved)
	if err != nil {
		return w, err
	}
	w.DocumentId, w.Locale = id, locale
	w.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if approved != nil {
		w.ApprovedRevision = nullable.NewNullableWithValue(*approved)
	}
	if err = json.Unmarshal(body, &w.Body); err != nil {
		return w, err
	}
	b, err := json.Marshal(w)
	if err != nil {
		return w, err
	}
	w.WorkingCopyVersion = digest(nonce + "|" + principal + "|" + role + "|" + string(b))
	return w, nil
}

func documentConflictErr(ctx context.Context, tx pgx.Tx, w coreapi.WorkingCopy, expected nullable.Nullable[coreapi.NullableRevisionNumber], comparable bool, status int) (*DomainError, error) {
	base := nullable.NewNullNullable[coreapi.Revision]()
	if !w.ApprovedRevision.IsNull() {
		approved, _ := w.ApprovedRevision.Get()
		var revision coreapi.Revision
		var body []byte
		err := tx.QueryRow(ctx, `SELECT document_id,locale,revision_no,source_working_copy_version,title,audience,body
 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3`, w.DocumentId, w.Locale, approved).
			Scan(&revision.DocumentId, &revision.Locale, &revision.Revision, &revision.SourceWorkingCopyVersion, &revision.Title, &revision.Audience, &body)
		if err != nil {
			return nil, err
		}
		if err = json.Unmarshal(body, &revision.Body); err != nil {
			return nil, err
		}
		base = nullable.NewNullableWithValue(revision)
	}
	return &DomainError{
		Code:   "DOCUMENT_CONFLICT",
		Title:  string(coreapi.DocumentConflictTitleDocumentChanged),
		Status: status,
		DocumentConflict: &DocumentConflictDetail{
			Status:                   status,
			Comparable:               comparable,
			ExpectedApprovedRevision: expected,
			LatestWorkingCopy:        w,
			ApprovedBase:             base,
		},
	}, nil
}

func editorialRepresentationTx(ctx context.Context, tx pgx.Tx, id, locale, principal, role string) (coreapi.Editorial, string, error) {
	return editorialRepresentationWithTx(ctx, tx, id, locale, principal, role)
}

// GetDocument reads a Document representation + ETag (for REST getDocument & MCP get_document).
func (rt *DomainRuntime) GetDocument(ctx context.Context, auth CallerAuth, documentID, expectedProject, operation string) (DocumentResult, error) {
	if operation == "" {
		operation = "document-get"
	}
	return runDomainRead(ctx, rt, auth, TxSpec{Operation: operation}, func(d *DomainTx) (DocumentResult, error) {
		var zero DocumentResult
		doc, err := d.OpenDocument(documentID, expectedProject, false)
		if err != nil {
			return zero, err
		}
		if err := doc.RequireRead(); err != nil {
			return zero, err
		}
		rep, err := documentRepresentationTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Document, doc.Project.OrganizationId)
		if err != nil {
			return zero, err
		}
		return DocumentResult{Document: rep, ETag: documentETag(rep, doc.Document.version)}, nil
	})
}

// CreateDocumentDraft creates a new Document, locale variant, initial WorkingCopy,
// and SpaceNode placement atomically inside a Space.
func (rt *DomainRuntime) CreateDocumentDraft(ctx context.Context, auth CallerAuth, in CreateDocumentDraftInput) (DocumentResult, error) {
	op := in.Operation
	if op == "" {
		op = "document-create"
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (DocumentResult, error) {
		var zero DocumentResult
		sp, err := d.OpenSpace(in.SpaceID, "", true)
		if err != nil {
			return zero, err
		}
		if err := sp.RequireEdit(); err != nil {
			return zero, err
		}

		var key string
		if in.HasIdempotency {
			if !keyPattern.MatchString(in.IdempotencyKey) {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			key = in.IdempotencyKey
			var acquired bool
			if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+key).Scan(&acquired); err != nil {
				return zero, err
			}
			if !acquired {
				return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
			}
			var storedFingerprint, id, storedETag string
			var data []byte
			err = d.Tx().QueryRow(d.Context(), `SELECT fingerprint,document_id,response_body,response_etag FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
				d.Principal().UserID, in.SpaceID, key).Scan(&storedFingerprint, &id, &data, &storedETag)
			if err == nil {
				if err := d.advanceLock(lockLevelResource); err != nil {
					return zero, err
				}
				r, scanErr := scanDocument(d.Tx().QueryRow(d.Context(), selectDocument+" WHERE d.id=$1 AND d.deleted_at IS NULL FOR SHARE OF d", id, d.Principal().UserID))
				if errors.Is(scanErr, pgx.ErrNoRows) {
					return zero, domainProblem("NOT_FOUND")
				}
				if scanErr != nil {
					return zero, scanErr
				}
				if r.role() == "" {
					return zero, domainProblem("NOT_FOUND")
				}
				if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
					return zero, domainProblem("FORBIDDEN")
				}
				if storedFingerprint != in.Fingerprint {
					return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
				}
				var original coreapi.Document
				if uErr := json.Unmarshal(data, &original); uErr != nil {
					return zero, uErr
				}
				now := documentOf(r, sp.Project.OrganizationId, d.Principal().UserID, original.ParentNodeId, original.Position, original.AncestorPath, original.Variants)
				if !reflect.DeepEqual(original.Authorization, now.Authorization) {
					original.Authorization = now.Authorization
					storedETag = documentETag(original, r.version)
				}
				return DocumentResult{Document: original, ETag: storedETag}, nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return zero, err
			}
		}

		var parsed *parsedDocCreateInput
		if in.ValidateBody != nil {
			var vErr error
			parsed, vErr = in.ValidateBody(d, sp.Project.ProjectId, in.SpaceID)
			if vErr != nil {
				return zero, vErr
			}
		} else {
			loc := normalizeLocale(sp.Project.DefaultLocale)
			if sp.Space.locale != nil && *sp.Space.locale != "" {
				loc = normalizeLocale(*sp.Space.locale)
			}
			if in.Locale != nil {
				loc = normalizeLocale(*in.Locale)
			}
			aud := in.Audience
			if aud == "" {
				aud = sp.Space.audience
				if aud == "" {
					aud = "Customer"
				}
			}
			ptr := in.BodyPointer
			if ptr == "" {
				ptr = "/body"
			}
			if err := validateTargetParentTx(d, in.SpaceID, "", "document", in.ParentNodeID, 1); err != nil {
				return zero, err
			}
			if err := validateProjectAssetsTx(d.Context(), d.Tx(), sp.Project.ProjectId, in.ReferencedAssetIDs); err != nil {
				return zero, err
			}
			if !validKDocForWriteTx(rt.inlineDocumentLinks, in.Body) {
				return zero, domainInvalid(ptr)
			}
			if err := validateInlineDocumentTargetsTx(d.Context(), d.Tx(), d.Principal().UserID, sp.Project.ProjectId, in.Body, ptr); err != nil {
				return zero, err
			}
			if err := validateSnippetRefsTx(d.Context(), d.Tx(), sp.Project.ProjectId, loc, in.Body, ptr); err != nil {
				return zero, err
			}
			parsed = &parsedDocCreateInput{
				locale:       loc,
				title:        in.Title,
				audience:     aud,
				owner:        in.OwnerUserID,
				parentNodeID: in.ParentNodeID,
				position:     in.Position,
				explicitSlug: in.Slug,
				body:         in.Body,
			}
		}

		siblings, err := listSiblingNodesTx(d.Context(), d.Tx(), in.SpaceID, parsed.parentNodeID, "")
		if err != nil {
			return zero, err
		}
		pos := len(siblings) + 1
		if parsed.position != nil {
			if *parsed.position > len(siblings)+1 {
				return zero, domainInvalid("/position")
			}
			pos = *parsed.position
		}
		if in.HasIdempotency {
			if _, err = d.Tx().Exec(d.Context(), "DELETE FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3",
				d.Principal().UserID, in.SpaceID, key); err != nil {
				return zero, err
			}
		}
		slug, err := allocateContentSlugTx(d.Context(), d.Tx(), in.SpaceID, parsed.title, "document", parsed.explicitSlug)
		if err != nil {
			return zero, err
		}
		id := newEntityID("d")
		version := randomSecretToken()
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug) VALUES($1,$2,$3,$4,$5,$6)`,
			id, sp.Project.ProjectId, in.SpaceID, parsed.owner, version, slug); err != nil {
			return zero, mapContentSlugWriteError(err)
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, id, parsed.locale); err != nil {
			return zero, err
		}
		bodyBytes, err := json.Marshal(parsed.body)
		if err != nil {
			return zero, err
		}
		wcVersion := randomSecretToken()
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,$2,$3,$4,$5,$6)`,
			id, parsed.locale, wcVersion, parsed.title, parsed.audience, bodyBytes); err != nil {
			return zero, err
		}
		if pos <= len(siblings) {
			if err = insertAndRenumberSiblingsTx(d.Context(), d.Tx(), in.SpaceID, parsed.parentNodeID, pos); err != nil {
				return zero, err
			}
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES($1,$2,'document',$3,$4,$1,$5)`,
			id, in.SpaceID, parsed.parentNodeID, pos, randomSecretToken()); err != nil {
			return zero, err
		}
		if err := d.advanceLock(lockLevelResource); err != nil {
			return zero, err
		}
		r, err := scanDocument(d.Tx().QueryRow(d.Context(), selectDocument+" WHERE d.id=$1 AND d.deleted_at IS NULL FOR SHARE OF d", id, d.Principal().UserID))
		if err != nil {
			return zero, err
		}
		created, err := documentRepresentationTx(d.Context(), d.Tx(), d.Principal().UserID, r, sp.Project.OrganizationId)
		if err != nil {
			return zero, err
		}
		tag := documentETag(created, version)
		if in.HasIdempotency {
			data, mErr := json.Marshal(created)
			if mErr != nil {
				return zero, mErr
			}
			if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_create_requests(principal_id,space_id,request_key,fingerprint,document_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`,
				d.Principal().UserID, in.SpaceID, key, in.Fingerprint, id, data, tag); err != nil {
				return zero, err
			}
		}
		wc, err := draftRepresentationTx(d.Context(), d.Tx(), id, parsed.locale, d.Principal().UserID, r.role(), true)
		if err != nil {
			return zero, err
		}
		return DocumentResult{
			Document:        created,
			ETag:            tag,
			WorkingCopyETag: strconv.Quote(wc.WorkingCopyVersion),
			Locale:          parsed.locale,
			Title:           parsed.title,
			Audience:        coreapi.Audience(parsed.audience),
		}, nil
	})
}

// GetDocumentWorkingCopy reads a Document WorkingCopy + strong ETag.
func (rt *DomainRuntime) GetDocumentWorkingCopy(ctx context.Context, auth CallerAuth, docID, locale, operation string) (DocumentWorkingCopyResult, error) {
	if operation == "" {
		operation = "draft-get"
	}
	return runDomainRead(ctx, rt, auth, TxSpec{Operation: operation}, func(d *DomainTx) (DocumentWorkingCopyResult, error) {
		var zero DocumentWorkingCopyResult
		doc, err := d.OpenDocument(docID, "", false)
		if err != nil {
			return zero, err
		}
		if err := doc.RequireRead(); err != nil {
			return zero, err
		}
		if !localePattern.MatchString(locale) {
			return zero, domainInvalid("/locale")
		}
		if _, err := doc.OpenVariant(locale, false); err != nil {
			return zero, err
		}
		current, err := draftRepresentationTx(d.Context(), d.Tx(), docID, locale, d.Principal().UserID, doc.Document.role(), false)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		return DocumentWorkingCopyResult{
			WorkingCopy: current,
			ETag:        strconv.Quote(current.WorkingCopyVersion),
			SpaceID:     doc.Document.space,
			ProjectID:   doc.Project.ProjectId,
		}, nil
	})
}

// SaveDocumentWorkingCopy updates an existing Document WorkingCopy draft.
func (rt *DomainRuntime) SaveDocumentWorkingCopy(ctx context.Context, auth CallerAuth, in SaveDocumentWorkingCopyInput) (SaveDocumentWorkingCopyResult, error) {
	op := in.Operation
	if op == "" {
		op = "draft-save"
	}

	// Execute all DB-independent CPU work (body parsing, KDoc V1 + duplicate block ID
	// validation, canonical SHA-256 digesting, wire-ready encoding, and single-pass
	// reference extraction) before opening a database transaction or taking any locks.
	// Only trigger eager out-of-tx work when auth/If-Match/target syntax are plausible
	// and a "body" field is present, avoiding wasted CPU on 401/428/400/{} requests.
	var prepped *preparedSaveWorkingCopy
	var prepErr *DomainError
	prepareREST := func() (*preparedSaveWorkingCopy, *DomainError) {
		if in.PrepareRESTBody != nil {
			return in.PrepareRESTBody()
		}
		if in.ParseRESTBody != nil {
			parsed, pErr := in.ParseRESTBody()
			if pErr != nil {
				return nil, pErr
			}
			pb, kErr := prepareKDocBody(parsed.Body, rt != nil && rt.inlineDocumentLinks, "/body")
			if kErr != nil {
				return nil, kErr
			}
			return &preparedSaveWorkingCopy{
				Title:                    parsed.Title,
				Audience:                 parsed.Audience,
				ExpectedApprovedRevision: parsed.ExpectedApprovedRevision,
				Body:                     *pb,
			}, nil
		}
		return nil, domainProblem("MALFORMED_REQUEST")
	}
	hasAuth := in.HasAuthCredentials || auth.Principal != nil || auth.BearerToken != ""
	validIfMatchShape := in.HasIfMatch && in.IfMatchCount == 1 && etagPattern.MatchString(in.IfMatch)
	validTargetSyntax := idPattern.MatchString(in.DocumentID) && (in.Locale == nil || localePattern.MatchString(*in.Locale))
	if !in.UseETagPreconditionOnly && hasAuth && validIfMatchShape && validTargetSyntax && in.HasBodyField {
		prepped, prepErr = prepareREST()
		if prepErr != nil && isBodyValidationError(prepErr) {
			return SaveDocumentWorkingCopyResult{}, prepErr
		}
	}

	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (SaveDocumentWorkingCopyResult, error) {
		var zero SaveDocumentWorkingCopyResult
		doc, err := d.OpenDocument(in.DocumentID, "", true)
		if err != nil {
			return zero, err
		}
		if err := doc.RequireAction("edit", true); err != nil {
			return zero, err
		}
		var targetLocale string
		if in.Locale != nil && !in.UseETagPreconditionOnly {
			if !localePattern.MatchString(*in.Locale) {
				return zero, domainInvalid("/locale")
			}
			targetLocale = *in.Locale
		} else {
			var found bool
			targetLocale, found, err = resolveMCPDocumentLocaleTx(d.Context(), d.Tx(), in.DocumentID, doc.Document.space, doc.Project.DefaultLocale, in.Locale, true)
			if err != nil {
				return zero, err
			}
			if !found {
				return zero, domainProblem("NOT_FOUND")
			}
		}

		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		var (
			state            string
			approved         *int
			nonce            string
			currentTitle     string
			currentAudience  string
			pgBody           []byte
			oldHasUnapproved bool
		)
		err = d.Tx().QueryRow(d.Context(), `SELECT v.editorial_state, v.approved_revision, w.version, w.title, w.audience, w.body, w.has_unapproved_changes
 FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.locale=$2 AND v.deleted_at IS NULL FOR UPDATE OF v,w`,
			in.DocumentID, targetLocale).Scan(&state, &approved, &nonce, &currentTitle, &currentAudience, &pgBody, &oldHasUnapproved)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if state == "archived" {
			return zero, domainProblem("ARCHIVED")
		}

		approvedNullable := nullableApprovedRevision(approved)
		role := doc.Document.role()
		currentVersion, err := workingCopyVersionFromPGBytes(
			nonce, d.Principal().UserID, role,
			approvedNullable, coreapi.Audience(currentAudience),
			pgBody, in.DocumentID, targetLocale, currentTitle,
		)
		if err != nil {
			return zero, err
		}
		currentETag := strconv.Quote(currentVersion)

		var title, audience string
		var preparedBody *preparedKDocBody
		var lossy []string
		ptr := in.BodyPointer
		if ptr == "" {
			ptr = "/body"
		}

		if in.UseETagPreconditionOnly {
			if in.ExpectedETag != currentETag {
				return zero, domainPreconditionFailed("WorkingCopy etag does not match; re-read get_document before retrying", currentETag)
			}
			var currentBodyAny any
			if uErr := json.Unmarshal(pgBody, &currentBodyAny); uErr != nil {
				return zero, uErr
			}
			lossy = ScanLossyKDocBlocks(currentBodyAny)
			if len(lossy) > 0 && !in.ConfirmLossyOverwrite {
				return zero, domainLossyOverwrite(lossy)
			}
			title = currentTitle
			if in.Title != nil {
				title = *in.Title
			}
			audience = currentAudience
			if in.Audience != nil {
				audience = *in.Audience
			}
			saveBody := in.Body
			refAssetIDs := in.ReferencedAssetIDs
			if in.ResolveMCPContent != nil {
				var rErr error
				title, saveBody, refAssetIDs, rErr = in.ResolveMCPContent(title)
				if rErr != nil {
					return zero, rErr
				}
			}
			if err := validateProjectAssetsTx(d.Context(), d.Tx(), doc.Project.ProjectId, refAssetIDs); err != nil {
				return zero, err
			}
			var kErr *DomainError
			preparedBody, kErr = prepareKDocBody(saveBody, rt.inlineDocumentLinks, ptr)
			if kErr != nil {
				return zero, kErr
			}
		} else {
			if !in.HasIfMatch {
				return zero, domainProblem("PRECONDITION_REQUIRED")
			}
			if in.IfMatchCount != 1 || !etagPattern.MatchString(in.IfMatch) {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			if prepped == nil && prepErr == nil {
				prepped, prepErr = prepareREST()
			}
			if prepErr != nil {
				return zero, prepErr
			}
			comparable := prepped.ExpectedApprovedRevision.IsNull() == approvedNullable.IsNull()
			if comparable && !prepped.ExpectedApprovedRevision.IsNull() {
				exp, _ := prepped.ExpectedApprovedRevision.Get()
				app, _ := approvedNullable.Get()
				comparable = exp == app
			}
			if in.IfMatch != currentETag || !comparable {
				status := 409
				if in.IfMatch != currentETag {
					status = 412
				}
				var currentBody coreapi.EditorialKDoc
				if uErr := json.Unmarshal(pgBody, &currentBody); uErr != nil {
					return zero, uErr
				}
				currentWC := coreapi.WorkingCopy{
					DocumentId:         in.DocumentID,
					Locale:             targetLocale,
					Title:              currentTitle,
					Audience:           coreapi.Audience(currentAudience),
					ApprovedRevision:   approvedNullable,
					Body:               currentBody,
					WorkingCopyVersion: currentVersion,
				}
				cErr, err := documentConflictErr(d.Context(), d.Tx(), currentWC, prepped.ExpectedApprovedRevision, comparable, status)
				if err != nil {
					return zero, err
				}
				return zero, cErr
			}
			title = prepped.Title
			audience = string(prepped.Audience)
			preparedBody = &prepped.Body
		}

		if err := validateInlineDocumentTargetIDsTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Project.ProjectId, preparedBody.InlineDocIDs, ptr); err != nil {
			return zero, err
		}
		if okRefKind, refErr := validateDocumentRefIDKindsTx(d.Context(), d.Tx(), doc.Project.ProjectId, preparedBody.DocumentRefIDs); refErr != nil {
			return zero, refErr
		} else if !okRefKind {
			return zero, domainValidation(ptr, "document_kind_not_supported", "")
		}
		if err := validateSnippetRefsListTx(d.Context(), d.Tx(), doc.Project.ProjectId, targetLocale, preparedBody.SnippetRefs, ptr); err != nil {
			return zero, err
		}
		updated, docETag, govETag, err := persistWorkingCopyAndETagsTx(d.Context(), d.Tx(), workingCopyPersistParams{
			DocumentID:       in.DocumentID,
			Locale:           targetLocale,
			Principal:        d.Principal().UserID,
			Role:             role,
			OrganizationID:   doc.Project.OrganizationId,
			Document:         doc.Document,
			CurrentTitle:     currentTitle,
			CurrentAudience:  currentAudience,
			OldHasUnapproved: oldHasUnapproved,
			Approved:         approvedNullable,
			NewTitle:         title,
			NewAudience:      coreapi.Audience(audience),
			PreparedBody:     preparedBody,
		})
		if err != nil {
			return zero, err
		}
		return SaveDocumentWorkingCopyResult{
			WorkingCopy:           updated,
			ETag:                  strconv.Quote(updated.WorkingCopyVersion),
			DocumentETag:          docETag,
			GovernanceETag:        govETag,
			ProjectID:             doc.Project.ProjectId,
			SpaceID:               doc.Document.space,
			EditorialState:        state,
			OverwrittenRichBlocks: lossy,
		}, nil
	})
}

// rotateDocumentMetadataETagsTx rotates documents.metadata_version inside the
// active write transaction and computes both the Document and governance strong
// ETags from the committed trigger timestamp so clients can skip a second GET.
func rotateDocumentMetadataETagsTx(ctx context.Context, tx pgx.Tx, principal, organizationID string, doc documentRow) (string, string, error) {
	newMetaVersion := randomSecretToken()
	var updatedAt time.Time
	if err := tx.QueryRow(ctx, "UPDATE documents SET metadata_version=$2 WHERE id=$1 RETURNING updated_at", doc.id, newMetaVersion).Scan(&updatedAt); err != nil {
		return "", "", err
	}
	updatedDocRow := doc
	updatedDocRow.version = newMetaVersion
	updatedDocRow.updatedAt = updatedAt
	updatedDocRep, err := documentRepresentationTx(ctx, tx, principal, updatedDocRow, organizationID)
	if err != nil {
		return "", "", err
	}
	return documentETag(updatedDocRep, newMetaVersion), governanceETag(updatedDocRow), nil
}

func checkRevisionReplayTx(ctx context.Context, tx pgx.Tx, principal, id, locale, op, key, basis string, body any) (replayed bool, status int, result any, tag string, fingerprint string, err error) {
	if !keyPattern.MatchString(key) {
		return false, 0, nil, "", "", domainProblem("MALFORMED_REQUEST")
	}
	var locked bool
	if err = tx.QueryRow(ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", principal+"|"+id+"|"+locale+"|"+op+"|"+key).Scan(&locked); err != nil {
		return false, 0, nil, "", "", err
	}
	if !locked {
		return false, 0, nil, "", "", domainProblem("IDEMPOTENCY_IN_PROGRESS")
	}
	canonical, err := canonicalJSONBytes(body)
	if err != nil {
		return false, 0, nil, "", "", err
	}
	fingerprint = digest(string(canonical) + "|" + basis)
	var stored string
	var storedTag string
	var rawBody []byte
	err = tx.QueryRow(ctx, `SELECT fingerprint,response_body,response_etag FROM revision_action_requests
 WHERE principal_id=$1 AND document_id=$2 AND locale=$3 AND operation=$4 AND request_key=$5
 AND completed_at>clock_timestamp()-interval '24 hours'`, principal, id, locale, op, key).Scan(&stored, &rawBody, &storedTag)
	if err == nil {
		if stored != fingerprint {
			return false, 0, nil, "", "", domainProblem("IDEMPOTENCY_KEY_REUSED")
		}
		if uErr := json.Unmarshal(rawBody, &result); uErr != nil {
			return false, 0, nil, "", "", uErr
		}
		st := 200
		if op == "revision-create" {
			st = 201
		}
		return true, st, result, storedTag, fingerprint, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return false, 0, nil, "", "", err
	}
	if _, err = tx.Exec(ctx, `DELETE FROM revision_action_requests WHERE principal_id=$1 AND document_id=$2 AND locale=$3 AND operation=$4 AND request_key=$5`,
		principal, id, locale, op, key); err != nil {
		return false, 0, nil, "", "", err
	}
	return false, 0, nil, "", fingerprint, nil
}

// FreezeDocumentRevision creates an immutable document_revisions snapshot from WorkingCopy.
func (rt *DomainRuntime) FreezeDocumentRevision(ctx context.Context, auth CallerAuth, in FreezeDocumentRevisionInput, rawBody any) (any, int, error) {
	op := in.Operation
	if op == "" {
		op = "revision-create"
	}
	type out struct {
		status int
		body   any
	}
	res, err := runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (out, error) {
		var zero out
		doc, err := d.OpenDocument(in.DocumentID, "", false)
		if err != nil {
			return zero, err
		}
		if err := doc.RequireAction("submit_review", true); err != nil {
			return zero, err
		}
		if !localePattern.MatchString(in.Locale) {
			return zero, domainInvalid("/locale")
		}
		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		editorial, _, err := editorialRepresentationTx(d.Context(), d.Tx(), in.DocumentID, in.Locale, d.Principal().UserID, doc.Document.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if editorial.EditorialState == "archived" {
			return zero, domainProblem("ARCHIVED")
		}
		if in.ParseRESTBody != nil {
			exp, tok, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			in.ExpectedApprovedRevision = exp
			in.ExpectedWorkingCopyVersion = tok
		}
		replayed, st, repBody, _, fp, err := checkRevisionReplayTx(d.Context(), d.Tx(), d.Principal().UserID, in.DocumentID, in.Locale, "revision-create", in.IdempotencyKey, "", rawBody)
		if err != nil {
			return zero, err
		}
		if replayed {
			return out{status: st, body: repBody}, nil
		}
		w, err := draftRepresentationTx(d.Context(), d.Tx(), in.DocumentID, in.Locale, d.Principal().UserID, doc.Document.role(), true)
		if err != nil {
			return zero, err
		}
		comparable := sameRevision(in.ExpectedApprovedRevision, w.ApprovedRevision)
		if in.ExpectedWorkingCopyVersion != w.WorkingCopyVersion || !comparable {
			cErr, cLoadErr := documentConflictErr(d.Context(), d.Tx(), w, in.ExpectedApprovedRevision, comparable, 409)
			if cLoadErr != nil {
				return zero, cLoadErr
			}
			return zero, cErr
		}
		if err := validateInlineDocumentTargetsTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Project.ProjectId, w.Body, "/body"); err != nil {
			return zero, err
		}
		if err := validateSnippetRefsTx(d.Context(), d.Tx(), doc.Project.ProjectId, in.Locale, w.Body, "/body"); err != nil {
			return zero, err
		}
		var n int
		if err = d.Tx().QueryRow(d.Context(), "SELECT coalesce(max(revision_no),0)+1 FROM document_revisions WHERE document_id=$1 AND locale=$2", in.DocumentID, in.Locale).Scan(&n); err != nil {
			return zero, err
		}
		b, err := json.Marshal(w.Body)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, in.DocumentID, in.Locale, n, in.ExpectedWorkingCopyVersion, w.Title, w.Audience, b); err != nil {
			return zero, err
		}
		revision := coreapi.Revision{DocumentId: in.DocumentID, Locale: in.Locale, Revision: n, SourceWorkingCopyVersion: in.ExpectedWorkingCopyVersion, Title: w.Title, Audience: w.Audience, Body: w.Body}
		bResp, err := json.Marshal(revision)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO revision_action_requests(principal_id,document_id,locale,operation,request_key,fingerprint,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7,'')`, d.Principal().UserID, in.DocumentID, in.Locale, "revision-create", in.IdempotencyKey, fp, bResp); err != nil {
			return zero, err
		}
		return out{status: 201, body: revision}, nil
	})
	return res.body, res.status, err
}

// ActOnDocumentRevision applies an editorial transition (submit, approve, return, archive).
func (rt *DomainRuntime) ActOnDocumentRevision(ctx context.Context, auth CallerAuth, in ActOnDocumentRevisionInput, rawBody any) (any, string, error) {
	op := in.Operation
	if op == "" {
		op = "editorial-action"
	}
	type out struct {
		body any
		etag string
	}
	res, err := runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (out, error) {
		var zero out
		doc, err := d.OpenDocument(in.DocumentID, "", true)
		if err != nil {
			return zero, err
		}
		requiredAction := "submit_review"
		actionHint := in.Action
		if in.ParseRESTBody != nil {
			actionHint = in.HintAction
		}
		switch actionHint {
		case "approve", "return":
			requiredAction = "approve"
		case "archive":
			requiredAction = "edit"
		}
		if err := doc.RequireAction(requiredAction, true); err != nil {
			return zero, err
		}
		if !localePattern.MatchString(in.Locale) {
			return zero, domainInvalid("/locale")
		}
		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		e, tag, err := editorialRepresentationTx(d.Context(), d.Tx(), in.DocumentID, in.Locale, d.Principal().UserID, doc.Document.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if e.EditorialState == "archived" {
			return zero, domainProblem("ARCHIVED")
		}
		if !in.HasIfMatch {
			return zero, domainProblem("PRECONDITION_REQUIRED")
		}
		if in.IfMatchCount != 1 || !etagPattern.MatchString(in.IfMatch) {
			return zero, domainProblem("MALFORMED_REQUEST")
		}
		if in.ParseRESTBody != nil {
			parsed, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			in.Action, in.Revision, in.ExpectedApprovedRevision, in.Reason = parsed.action, parsed.revision, parsed.expected, parsed.reason
			in.ReviewerUserID = parsed.reviewer
			permAction := "submit_review"
			switch in.Action {
			case "approve", "return":
				permAction = "approve"
			case "archive":
				permAction = "edit"
			}
			if err := doc.RequireAction(permAction, true); err != nil {
				return zero, err
			}
		}
		replayed, _, repBody, repTag, fp, err := checkRevisionReplayTx(d.Context(), d.Tx(), d.Principal().UserID, in.DocumentID, in.Locale, "editorial-action", in.IdempotencyKey, in.IfMatch, rawBody)
		if err != nil {
			return zero, err
		}
		if replayed {
			return out{body: repBody, etag: repTag}, nil
		}
		if in.IfMatch != tag {
			return zero, domainProblem("RESOURCE_CONFLICT")
		}
		if !sameRevision(in.ExpectedApprovedRevision, e.ApprovedRevision) {
			return zero, domainProblem("EDITORIAL_CONFLICT")
		}

		var revision *int
		if !in.Revision.IsNull() {
			n, _ := in.Revision.Get()
			revision = &n
			var exists bool
			if err = d.Tx().QueryRow(d.Context(), "SELECT EXISTS(SELECT 1 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3)", e.DocumentId, e.Locale, n).Scan(&exists); err != nil {
				return zero, err
			}
			if !exists {
				return zero, domainProblem("NOT_FOUND")
			}
		}
		if (in.Action == "submit" || in.Action == "approve") && revision != nil {
			var raw []byte
			if err := d.Tx().QueryRow(d.Context(), "SELECT body FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3", e.DocumentId, e.Locale, *revision).Scan(&raw); err != nil {
				return zero, err
			}
			var body any
			if err := json.Unmarshal(raw, &body); err != nil {
				return zero, err
			}
			if err := validateInlineDocumentTargetsTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Project.ProjectId, body, "/body"); err != nil {
				return zero, err
			}
			if err := validateSnippetRefsTx(d.Context(), d.Tx(), doc.Project.ProjectId, e.Locale, body, "/body"); err != nil {
				return zero, err
			}
		}
		if in.Action == "submit" && in.ReviewerUserID != nil {
			eligible, err := reviewerEligibleTx(d.Context(), d.Tx(), doc.Document, *in.ReviewerUserID)
			if err != nil {
				return zero, err
			}
			if !eligible {
				return zero, domainInvalid("/reviewerUserId")
			}
		}
		state := string(e.EditorialState)
		var review, approved *int
		if !e.ApprovedRevision.IsNull() {
			n, _ := e.ApprovedRevision.Get()
			approved = &n
		}
		switch in.Action {
		case "submit":
			if state != "draft" && state != "approved" {
				return zero, domainProblem("EDITORIAL_CONFLICT")
			}
			state = "in_review"
			review = revision
		case "approve", "return":
			if state != "in_review" || !sameRevision(in.Revision, e.ReviewRevision) {
				return zero, domainProblem("EDITORIAL_CONFLICT")
			}
			state = "draft"
			if in.Action == "approve" {
				state = "approved"
				approved = revision
			}
		case "archive":
			state = "archived"
		}
		if in.Action == "approve" {
			policy, err := projectEditorialPolicyTx(d.Context(), d.Tx(), doc.Project.ProjectId)
			if err != nil {
				return zero, err
			}
			if policy == coreapi.UnresolvedAnnotationPolicyBlock {
				count, err := unresolvedAnnotationCountTx(d.Context(), d.Tx(), e.DocumentId, e.Locale)
				if err != nil {
					return zero, err
				}
				if count > 0 {
					block := domainProblem("UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL")
					block.UnresolvedCount = &count
					return zero, block
				}
			}
		}
		var decisionReviewer *string
		if in.Action == "submit" {
			decisionReviewer = in.ReviewerUserID
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reviewer_user_id,reason)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, newEntityID("ed"), e.DocumentId, e.Locale, len(e.Decisions)+1, in.Action, revision, d.Principal().UserID, decisionReviewer, in.Reason); err != nil {
			return zero, err
		}
		var assignedReviewer *string
		if in.Action == "submit" {
			assignedReviewer = in.ReviewerUserID
		}
		if _, err = d.Tx().Exec(d.Context(), `UPDATE document_variants
 SET editorial_state=$3,review_revision=$4,approved_revision=$5,
     assigned_reviewer_user_id=$6,
     assigned_at=CASE WHEN $6::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1 AND locale=$2`, e.DocumentId, e.Locale, state, review, approved, assignedReviewer); err != nil {
			return zero, err
		}
		updated, newTag, err := editorialRepresentationTx(d.Context(), d.Tx(), e.DocumentId, e.Locale, d.Principal().UserID, doc.Document.role())
		if err != nil {
			return zero, err
		}
		bResp, err := json.Marshal(updated)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO revision_action_requests(principal_id,document_id,locale,operation,request_key,fingerprint,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, d.Principal().UserID, e.DocumentId, e.Locale, "editorial-action", in.IdempotencyKey, fp, bResp, newTag); err != nil {
			return zero, err
		}
		return out{body: updated, etag: newTag}, nil
	})
	return res.body, res.etag, err
}

// FreezeAndSubmitDocumentForReview snapshots an immutable Revision from the
// current WorkingCopy and submits it for human review in a single transaction
// (MCP submit_document_for_review).
func (rt *DomainRuntime) FreezeAndSubmitDocumentForReview(ctx context.Context, auth CallerAuth, in FreezeAndSubmitDocumentInput) (SubmitDocumentResult, error) {
	op := in.Operation
	if op == "" {
		op = "mcp.submit_document_for_review"
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (SubmitDocumentResult, error) {
		var zero SubmitDocumentResult
		doc, err := d.OpenDocument(in.DocumentID, "", true)
		if err != nil {
			return zero, err
		}
		if !slices.Contains(actionsFor(doc.Document.role()), coreapi.PermissionAction("submit_review")) {
			return zero, domainProblem("FORBIDDEN")
		}
		if doc.Project.Lifecycle == "archived" || doc.Document.projectArchived || doc.Document.spaceArchived {
			return zero, domainProblem("ARCHIVED")
		}
		targetLocale, found, err := resolveMCPDocumentLocaleTx(d.Context(), d.Tx(), in.DocumentID, doc.Document.space, doc.Project.DefaultLocale, in.Locale, true)
		if err != nil {
			return zero, err
		}
		if !found {
			return zero, domainProblem("NOT_FOUND")
		}
		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		editorial, _, err := editorialRepresentationTx(d.Context(), d.Tx(), in.DocumentID, targetLocale, d.Principal().UserID, doc.Document.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if editorial.EditorialState == "archived" {
			return zero, domainProblem("ARCHIVED")
		}
		if editorial.EditorialState != "draft" && editorial.EditorialState != "approved" {
			return zero, domainProblem("EDITORIAL_CONFLICT")
		}
		w, err := draftRepresentationTx(d.Context(), d.Tx(), in.DocumentID, targetLocale, d.Principal().UserID, doc.Document.role(), true)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		currentETag := strconv.Quote(w.WorkingCopyVersion)
		if in.ETag != currentETag {
			return zero, domainPreconditionFailed("WorkingCopy etag does not match; re-read get_document before retrying", currentETag)
		}
		if err := validateInlineDocumentTargetsTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Project.ProjectId, w.Body, "/body"); err != nil {
			return zero, err
		}
		if err := validateSnippetRefsTx(d.Context(), d.Tx(), doc.Project.ProjectId, targetLocale, w.Body, "/body"); err != nil {
			return zero, err
		}
		var revNo int
		if err = d.Tx().QueryRow(d.Context(), `SELECT coalesce(max(revision_no),0)+1 FROM document_revisions WHERE document_id=$1 AND locale=$2`,
			in.DocumentID, targetLocale).Scan(&revNo); err != nil {
			return zero, err
		}
		bodyJSON, err := json.Marshal(w.Body)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, in.DocumentID, targetLocale, revNo, w.WorkingCopyVersion, w.Title, w.Audience, bodyJSON); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reason)
 VALUES($1,$2,$3,$4,'submit',$5,$6,$7)`, newEntityID("ed"), in.DocumentID, targetLocale, len(editorial.Decisions)+1, revNo, d.Principal().UserID, in.Note); err != nil {
			return zero, err
		}
		var approved *int
		if !editorial.ApprovedRevision.IsNull() {
			n, _ := editorial.ApprovedRevision.Get()
			approved = &n
		}
		if _, err = d.Tx().Exec(d.Context(), `UPDATE document_variants SET editorial_state='in_review',review_revision=$3,approved_revision=$4
 WHERE document_id=$1 AND locale=$2`, in.DocumentID, targetLocale, revNo, approved); err != nil {
			return zero, err
		}
		return SubmitDocumentResult{
			DocumentID:     in.DocumentID,
			Locale:         targetLocale,
			Revision:       revNo,
			EditorialState: "in_review",
		}, nil
	})
}

var lossyRichBlockOrder = []string{
	"drawingBlock",
	"snippetRef",
	"documentRef",
	"apiRef",
}

func normalizeKDocMap(body any) (map[string]any, error) {
	if body == nil {
		return nil, nil
	}
	if m, ok := body.(map[string]any); ok {
		return m, nil
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ScanLossyKDocBlocks recursively scans a KDoc V1 document tree and returns a
// deterministic, deduplicated slice of rich block types that cannot round-trip
// losslessly through pure Markdown.
func ScanLossyKDocBlocks(body any) []string {
	if _, ok := body.(map[string]any); !ok {
		if normalized, err := normalizeKDocMap(body); err == nil && normalized != nil {
			body = normalized
		}
	}
	found := map[string]bool{}
	var walk func(node any)
	walk = func(node any) {
		switch typed := node.(type) {
		case map[string]any:
			if typ, _ := typed["type"].(string); typ != "" {
				for _, rich := range lossyRichBlockOrder {
					if typ == rich {
						found[typ] = true
						break
					}
				}
			}
			if children, ok := typed["content"]; ok {
				walk(children)
			}
		case []any:
			for _, item := range typed {
				walk(item)
			}
		case []map[string]any:
			for _, item := range typed {
				walk(item)
			}
		}
	}
	walk(body)
	out := make([]string, 0, len(found))
	for _, rich := range lossyRichBlockOrder {
		if found[rich] {
			out = append(out, rich)
		}
	}
	return out
}

func findBlockTypeInKDoc(body any, blockID string) string {
	normalized, err := normalizeKDocMap(body)
	if err != nil || normalized == nil {
		return ""
	}
	var walk func(node any) string
	walk = func(node any) string {
		switch typed := node.(type) {
		case map[string]any:
			if id, _ := typed["id"].(string); id == blockID {
				if typ, _ := typed["type"].(string); typ != "" {
					return typ
				}
			}
			if children, ok := typed["content"]; ok {
				if found := walk(children); found != "" {
					return found
				}
			}
		case []any:
			for _, item := range typed {
				if found := walk(item); found != "" {
					return found
				}
			}
		}
		return ""
	}
	return walk(normalized)
}
