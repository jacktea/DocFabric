// Package source loads permission-trimmed export inputs from PostgreSQL.
//
// It is the single storage-to-domain adapter shared by Core (synchronous
// single-Document export) and the Worker (asynchronous PDF / ZIP jobs):
// both resolve the caller's live effective permission with the same SQL role
// functions, so an artifact can never contain a Document the operator may not
// read (ADR-061 D3/D6). Neither runtime re-implements the role matrix.
package source

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/pkg/transfer"
)

// ErrNotReadable reports a Document outside the operator's live read scope. It
// is deliberately indistinguishable from "absent": callers mask it as 404 so an
// unauthorized caller cannot probe existence.
var ErrNotReadable = errors.New("transfer/source: document is not readable")

// ErrNoVariant reports a missing Locale variant. Locales are never merged or
// silently substituted (ADR-061 D3).
var ErrNoVariant = errors.New("transfer/source: locale variant missing")

// ErrNoApproved reports a Locale variant without an approved Revision.
var ErrNoApproved = errors.New("transfer/source: locale has no approved revision")

// ErrNoRevision reports a missing exact Revision in the requested Locale.
var ErrNoRevision = errors.New("transfer/source: exact revision missing")

// ErrNoSpace reports a Space identity outside the operator's Project scope.
var ErrNoSpace = errors.New("transfer/source: space not found")

// ErrNoRoot reports a root node that is not part of the Space.
var ErrNoRoot = errors.New("transfer/source: root node is not part of the space")

// ErrNoOperator reports a missing or inactive job operator. Without a live
// principal no Document is readable, so the job cannot produce an artifact.
var ErrNoOperator = errors.New("transfer/source: operator is not an active project member")

// ErrUnsupportedDocumentKind reports a single-document export requested on a
// non-KDoc document (file/board) with a cross-format exporter.
var ErrUnsupportedDocumentKind = errors.New("transfer/source: document kind is not supported for this export format")

// Querier is the read surface loader needs; *pgxpool.Pool, pgx.Tx and pgx.Conn
// all satisfy it.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// Loader resolves exportable content for one operator, Project and Locale.
type Loader struct {
	Q            Querier
	Store        storage.ObjectStore
	ProjectID    string
	PrincipalID  string
	Locale       string
	Mode         transfer.ContentMode
	MaxDocuments int
	MaxFiles     int
	// MetadataOnly resolves Assets and drawings from PostgreSQL metadata and
	// never reads Store. Built by NewMetadataOnly.
	MetadataOnly bool
	// LazyAssets defers downloading Asset bytes from Store until an exporter
	// opens the asset stream (still verifying existence and committed byte_size
	// via StatMeta up front).
	LazyAssets bool
	// OnProgress optionally reports document-loading progress (loaded, total)
	// during SpaceBundle and WriteNativeSpacePackage.
	OnProgress func(current, total int)
	// apiMu guards the per-Loader API document/operation cache, so one export
	// parses each stored OpenAPI YAML once instead of once per apiRef block.
	apiMu   sync.Mutex
	apiDocs map[string]*apiDocumentCache
	apiRefs map[string]*transfer.APIRefInfo
}

// New builds a Loader.
func New(q Querier, store storage.ObjectStore, projectID, principalID, locale string, mode transfer.ContentMode) *Loader {
	return &Loader{Q: q, Store: store, ProjectID: projectID, PrincipalID: principalID, Locale: locale, Mode: mode}
}

// NewMetadataOnly builds a Loader for a consumer that references content
// instead of embedding it, the read-only MCP Markdown export: images,
// attachments and drawings are named by their committed metadata and no
// object is ever downloaded inside the request. Object bytes are not verified
// on this path; the export jobs keep the byte-verified Loader from New.
func NewMetadataOnly(q Querier, projectID, principalID, locale string, mode transfer.ContentMode) *Loader {
	return &Loader{Q: q, ProjectID: projectID, PrincipalID: principalID, Locale: locale, Mode: mode, MetadataOnly: true}
}

// roleRank mirrors the frozen four-role order used by the SQL helpers.
var roleRank = map[string]int{"viewer": 1, "editor": 2, "reviewer": 3, "administrator": 4}

func highestRole(roles ...string) string {
	best := ""
	for _, role := range roles {
		if roleRank[role] > roleRank[best] {
			best = role
		}
	}
	return best
}

// effectiveRole applies the ADR-010/ADR-039 composition: Project membership
// gates everything, the Project role applies for administrators or inherit
// chains, direct/Team Space grants supplement unless the Document is custom,
// and direct Document grants always apply.
func effectiveRole(member, spaceGrant, docGrant, docMode, spaceMode string) string {
	applicable := ""
	if member == "administrator" || (spaceMode == "inherit" && docMode != "custom") {
		applicable = member
	}
	space := ""
	if docMode != "custom" {
		space = spaceGrant
	}
	return highestRole(applicable, space, docGrant)
}

const selectDocumentRole = `SELECT d.project_id,d.space_id,COALESCE(d.slug,''),d.document_kind,d.permission_mode,s.permission_mode,
 COALESCE(core_project_role(d.project_id,$2),''),
 COALESCE((SELECT CASE max(core_role_rank(role_name))
   WHEN 4 THEN 'administrator'
   WHEN 3 THEN 'reviewer'
   WHEN 2 THEN 'editor'
   WHEN 1 THEN 'viewer'
 END FROM (
   SELECT g.role::text AS role_name FROM space_role_grants g
    WHERE g.space_id=d.space_id AND g.user_id=$2
   UNION ALL
   SELECT tg.role::text AS role_name FROM space_team_role_grants tg
     JOIN team_memberships tm ON tm.team_id=tg.team_id
    WHERE tg.space_id=d.space_id AND tm.user_id=$2
 ) sg),''),
 COALESCE(dg.role::text,'')
 FROM documents d
 JOIN spaces s ON s.id=d.space_id
 LEFT JOIN document_role_grants dg ON dg.document_id=d.id AND dg.user_id=$2
 WHERE d.id=$1 AND d.project_id=$3 AND d.deleted_at IS NULL`

// DocumentMeta is the permission-trimmed identity of one Document.
type DocumentMeta struct {
	DocumentID   string
	ProjectID    string
	SpaceID      string
	Slug         string
	DocumentKind string
	Role         string
}

// Document returns the Document identity with the operator's live role, or
// ErrNotReadable when absent, cross-Project or unreadable.
func (l *Loader) Document(ctx context.Context, documentID string) (DocumentMeta, error) {
	var (
		meta                         DocumentMeta
		docMode, spaceMode           string
		member, spaceGrant, docGrant string
	)
	err := l.Q.QueryRow(ctx, selectDocumentRole, documentID, l.PrincipalID, l.ProjectID).
		Scan(&meta.ProjectID, &meta.SpaceID, &meta.Slug, &meta.DocumentKind, &docMode, &spaceMode,
			&member, &spaceGrant, &docGrant)
	if errors.Is(err, pgx.ErrNoRows) {
		return meta, ErrNotReadable
	}
	if err != nil {
		return meta, err
	}
	meta.DocumentID = documentID
	meta.Role = effectiveRole(member, spaceGrant, docGrant, docMode, spaceMode)
	if meta.Role == "" || member == "" {
		return DocumentMeta{}, ErrNotReadable
	}
	return meta, nil
}

// snapshot is one Locale projection with both the working copy and the
// approved Revision body. A variant may exist without either body.
type snapshot struct {
	locale     string
	approved   *int64
	draftTitle string
	draftBody  map[string]any
	hasDraft   bool
	apprTitle  string
	apprBody   map[string]any
	hasApprov  bool
}

const selectVariantSnapshot = `SELECT v.locale,v.approved_revision,
 w.title,w.body,dr.title,dr.body
 FROM document_variants v
 LEFT JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 LEFT JOIN document_revisions dr ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
 WHERE v.document_id=$1 AND v.locale=$2 AND v.deleted_at IS NULL`

func (l *Loader) snapshot(ctx context.Context, documentID string) (snapshot, error) {
	var (
		snapshot                snapshot
		draftTitle, apprTitle   *string
		draftBody, approvedBody []byte
	)
	err := l.Q.QueryRow(ctx, selectVariantSnapshot, documentID, l.Locale).
		Scan(&snapshot.locale, &snapshot.approved, &draftTitle, &draftBody, &apprTitle, &approvedBody)
	if errors.Is(err, pgx.ErrNoRows) {
		return snapshot, ErrNoVariant
	}
	if err != nil {
		return snapshot, err
	}
	if draftTitle != nil {
		snapshot.hasDraft = true
		snapshot.draftTitle = *draftTitle
		if snapshot.draftBody, err = decodeBody(draftBody); err != nil {
			return snapshot, err
		}
	}
	if apprTitle != nil {
		snapshot.hasApprov = true
		snapshot.apprTitle = *apprTitle
		if snapshot.apprBody, err = decodeBody(approvedBody); err != nil {
			return snapshot, err
		}
	}
	return snapshot, nil
}

func decodeBody(raw []byte) (map[string]any, error) {
	body := map[string]any{}
	if len(raw) == 0 {
		return body, nil
	}
	if err := jsonUnmarshal(raw, &body); err != nil {
		return nil, fmt.Errorf("transfer/source: decode KDoc body: %w", err)
	}
	return body, nil
}

// Revision loads one exact immutable Revision body in the loader Locale.
func (l *Loader) Revision(ctx context.Context, documentID string, revision int64) (title string, body map[string]any, err error) {
	var raw []byte
	var titleText string
	err = l.Q.QueryRow(ctx, `SELECT title,body FROM document_revisions
 WHERE document_id=$1 AND locale=$2 AND revision_no=$3`, documentID, l.Locale, revision).
		Scan(&titleText, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNoRevision
	}
	if err != nil {
		return "", nil, err
	}
	body, err = decodeBody(raw)
	return titleText, body, err
}

// Exportable reports whether the requested basis has content to export. It
// answers with the error SingleBundle would and reads no object storage, so a
// caller can refuse inside its transaction and build the bundle afterwards.
func (l *Loader) Exportable(ctx context.Context, meta DocumentMeta, basis string, revision int64) error {
	if meta.DocumentKind != "" && meta.DocumentKind != "kdoc" {
		return ErrUnsupportedDocumentKind
	}
	_, body, _, err := l.content(ctx, meta.DocumentID, basis, revision)
	if err != nil {
		return err
	}
	if !transfer.HasExportableBody(body) {
		return transfer.ErrEmptyScope
	}
	return nil
}

// SingleBundle builds the one-document ExportBundle for the requested basis.
func (l *Loader) SingleBundle(ctx context.Context, meta DocumentMeta, basis string, revision int64) (*transfer.ExportBundle, error) {
	if meta.DocumentKind != "" && meta.DocumentKind != "kdoc" {
		return nil, ErrUnsupportedDocumentKind
	}
	title, body, revisionP, err := l.content(ctx, meta.DocumentID, basis, revision)
	if err != nil {
		return nil, err
	}
	doc := &transfer.DocumentContent{
		DocumentID: meta.DocumentID,
		Locale:     l.Locale,
		Title:      title,
		Slug:       meta.Slug,
		Revision:   revisionP,
		Body:       body,
	}
	return transfer.BuildSingleDocumentBundle(ctx, doc, l)
}

// content loads the title and body of the requested basis in the loader
// Locale, with the Revision number when the basis names one.
func (l *Loader) content(ctx context.Context, documentID, basis string, revision int64) (string, map[string]any, *int64, error) {
	snap, err := l.snapshot(ctx, documentID)
	switch basis {
	case "working_copy":
		if err != nil || !snap.hasDraft {
			return "", nil, nil, ErrNoVariant
		}
		return snap.draftTitle, snap.draftBody, nil, nil
	case "approved":
		if err != nil || !snap.hasApprov || snap.approved == nil {
			return "", nil, nil, ErrNoApproved
		}
		return snap.apprTitle, snap.apprBody, snap.approved, nil
	case "revision":
		title, body, err := l.Revision(ctx, documentID, revision)
		if err != nil {
			return "", nil, nil, err
		}
		return title, body, &revision, nil
	default:
		return "", nil, nil, fmt.Errorf("transfer/source: unknown basis %q", basis)
	}
}

type spaceNode struct {
	id, kind   string
	parent     *string
	position   int
	name, slug *string
	labels     map[string]string
	documentID *string
}

const selectSpaceNodes = `SELECT n.id,n.kind,n.parent_node_id,n.position,n.name,n.labels,n.slug,n.document_id
 FROM space_nodes n WHERE n.space_id=$1 ORDER BY n.position ASC,n.id COLLATE "C" ASC`

type spaceInfo struct {
	projectID, name, coverImageAssetID string
}

func (l *Loader) space(ctx context.Context, spaceID string) (spaceInfo, string, error) {
	var info spaceInfo
	var spaceRole string
	err := l.Q.QueryRow(ctx, `SELECT s.project_id,s.name,COALESCE(s.cover_image_asset_id,''),
 CASE WHEN core_project_role(s.project_id,$2) IS NULL THEN ''
      ELSE COALESCE(core_space_role(s.id,$2),'') END
 FROM spaces s WHERE s.id=$1 AND s.project_id=$3`, spaceID, l.PrincipalID, l.ProjectID).
		Scan(&info.projectID, &info.name, &info.coverImageAssetID, &spaceRole)
	if errors.Is(err, pgx.ErrNoRows) {
		return info, "", ErrNoSpace
	}
	if err != nil {
		return info, "", err
	}
	return info, spaceRole, nil
}

// ValidateOperator confirms the initiator is still admitted to the Project.
// A removed member reads nothing, so an export job enqueued before the removal
// fails with EXPORT_SCOPE_UNAVAILABLE instead of producing a stale artifact.
func (l *Loader) ValidateOperator(ctx context.Context) error {
	var admitted bool
	if err := l.Q.QueryRow(ctx, `SELECT core_project_role($1,$2) IS NOT NULL`, l.ProjectID, l.PrincipalID).Scan(&admitted); err != nil {
		return err
	}
	if !admitted {
		return ErrNoOperator
	}
	return nil
}

// SpaceRole returns the operator's live Space role ("" when no Project access).
func (l *Loader) SpaceRole(ctx context.Context, spaceID string) (string, error) {
	_, role, err := l.space(ctx, spaceID)
	return role, err
}

// ScopeStats is the admission-time view of a Space/subtree scope. It never
// loads KDoc bodies, so admission stays cheap.
type ScopeStats struct {
	Documents      int
	Readable       int
	Exportable     int
	SkippedNonKdoc int
}

// selectScopeStats judges every document node of a Space, or of the subtree at
// $2, in one statement. readable reproduces effectiveRole over the same three
// role inputs as selectDocumentRole; exportable asks for the body the loader
// mode exports without reading it. Non-KDoc documents (file/board) are excluded
// from exportable and counted in SkippedNonKdoc when readable. $1 Space,
// $2 root node ("" for the whole Space), $3 operator, $4 approved mode,
// $5 Locale, $6 Project.
const selectScopeStats = `WITH RECURSIVE sub AS (
 SELECT n.id,n.parent_node_id,n.document_id FROM space_nodes n
 WHERE n.space_id=$1 AND ($2='' OR n.id=$2)
 UNION ALL
 SELECT c.id,c.parent_node_id,c.document_id FROM space_nodes c
 JOIN sub ON c.space_id=$1 AND c.parent_node_id=sub.id
 WHERE $2<>''
), judged AS (
 SELECT sub.document_id,
  COALESCE(d.document_kind,'kdoc') AS document_kind,
  COALESCE(core_project_role(d.project_id,$3),'')<>'' AND (
    core_project_role(d.project_id,$3)='administrator'
    OR (sp.permission_mode='inherit' AND d.permission_mode<>'custom')
    OR (d.permission_mode<>'custom' AND COALESCE((SELECT CASE max(core_role_rank(role_name))
       WHEN 4 THEN 'administrator' WHEN 3 THEN 'reviewer' WHEN 2 THEN 'editor' WHEN 1 THEN 'viewer' END FROM (
       SELECT g.role::text AS role_name FROM space_role_grants g WHERE g.space_id=d.space_id AND g.user_id=$3
       UNION ALL
       SELECT tg.role::text AS role_name FROM space_team_role_grants tg
        JOIN team_memberships tm ON tm.team_id=tg.team_id
       WHERE tg.space_id=d.space_id AND tm.user_id=$3
      ) sg),'')<>'')
    OR COALESCE(dg.role::text,'')<>'') AS readable,
  CASE WHEN d.document_kind <> 'kdoc' THEN false
  WHEN $4 THEN EXISTS (
    SELECT 1 FROM document_variants v JOIN document_revisions dr
     ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
    WHERE v.document_id=sub.document_id AND v.locale=$5 AND v.deleted_at IS NULL)
  ELSE EXISTS (
    SELECT 1 FROM document_variants v JOIN document_working_copies w
     ON w.document_id=v.document_id AND w.locale=v.locale
    WHERE v.document_id=sub.document_id AND v.locale=$5 AND v.deleted_at IS NULL) END AS exportable
 FROM sub
 LEFT JOIN documents d ON d.id=sub.document_id AND d.project_id=$6 AND d.deleted_at IS NULL
 LEFT JOIN spaces sp ON sp.id=d.space_id
 LEFT JOIN document_role_grants dg ON dg.document_id=sub.document_id AND dg.user_id=$3
 WHERE sub.document_id IS NOT NULL
)
SELECT (SELECT count(*) FROM space_nodes WHERE space_id=$1 AND id=$2)>0 OR $2='',
 (SELECT count(*) FROM judged),
 (SELECT count(*) FROM judged WHERE readable),
 (SELECT count(*) FROM judged WHERE readable AND exportable),
 (SELECT count(*) FROM judged WHERE readable AND document_kind IN ('file','board'))`

// Stats counts documents in the whole Space or the subtree at rootNodeID in
// one statement. Only committed pointers and role inputs are read: no KDoc
// body is loaded, so admission stays cheap whatever the Space holds.
func (l *Loader) Stats(ctx context.Context, spaceID, rootNodeID string) (ScopeStats, error) {
	if strings.TrimSpace(rootNodeID) == "" {
		rootNodeID = ""
	}
	var stats ScopeStats
	var rootExists bool
	err := l.Q.QueryRow(ctx, selectScopeStats, spaceID, rootNodeID, l.PrincipalID,
		l.Mode == transfer.ContentModeApproved, l.Locale, l.ProjectID).
		Scan(&rootExists, &stats.Documents, &stats.Readable, &stats.Exportable, &stats.SkippedNonKdoc)
	if err != nil {
		return ScopeStats{}, err
	}
	if !rootExists {
		return ScopeStats{}, ErrNoRoot
	}
	return stats, nil
}

func (l *Loader) nodes(ctx context.Context, spaceID string) ([]spaceNode, error) {
	rows, err := l.Q.Query(ctx, selectSpaceNodes, spaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var nodes []spaceNode
	for rows.Next() {
		var node spaceNode
		var rawLabels []byte
		if err := rows.Scan(&node.id, &node.kind, &node.parent, &node.position,
			&node.name, &rawLabels, &node.slug, &node.documentID); err != nil {
			return nil, err
		}
		if len(rawLabels) > 0 {
			var parsed map[string]string
			if err := json.Unmarshal(rawLabels, &parsed); err != nil {
				return nil, err
			}
			if len(parsed) > 0 {
				node.labels = parsed
			}
		}
		nodes = append(nodes, node)
	}
	return nodes, rows.Err()
}

// selectSubtree returns the whole tree for an empty root or the root subtree.
func selectSubtree(nodes []spaceNode, rootNodeID string) ([]spaceNode, error) {
	if strings.TrimSpace(rootNodeID) == "" {
		return nodes, nil
	}
	byID := make(map[string]spaceNode, len(nodes))
	for _, node := range nodes {
		byID[node.id] = node
	}
	if _, ok := byID[rootNodeID]; !ok {
		return nil, ErrNoRoot
	}
	children := make(map[string][]spaceNode, len(nodes))
	for _, node := range nodes {
		if node.parent != nil {
			children[*node.parent] = append(children[*node.parent], node)
		}
	}
	var out []spaceNode
	var visit func(id string)
	visit = func(id string) {
		node, ok := byID[id]
		if !ok {
			return
		}
		out = append(out, node)
		for _, child := range children[id] {
			visit(child.id)
		}
	}
	visit(rootNodeID)
	return out, nil
}

// SpaceBundle collects, trims and resolves the whole Space or subtree.
func (l *Loader) SpaceBundle(ctx context.Context, spaceID, rootNodeID string) (*transfer.ExportBundle, error) {
	info, _, err := l.space(ctx, spaceID)
	if err != nil {
		return nil, err
	}
	nodes, err := l.nodes(ctx, spaceID)
	if err != nil {
		return nil, err
	}
	selected, err := selectSubtree(nodes, rootNodeID)
	if err != nil {
		return nil, err
	}
	// Children are indexed by their parent identity; the Space-root level uses
	// the empty key, so a subtree root without a parent is never lost.
	inScope := make(map[string][]spaceNode, len(selected))
	totalDocs := 0
	for _, node := range selected {
		inScope[parentKey(node.parent)] = append(inScope[parentKey(node.parent)], node)
		if node.kind == string(transfer.NodeKindDocument) && node.documentID != nil {
			totalDocs++
		}
	}
	loadedDocs := 0
	reportDocProgress := func() {
		loadedDocs++
		if l.OnProgress != nil && totalDocs > 0 {
			l.OnProgress(loadedDocs, totalDocs)
		}
	}
	var build func(parent *string) ([]*transfer.TreeNodeInput, error)
	build = func(parent *string) ([]*transfer.TreeNodeInput, error) {
		var out []*transfer.TreeNodeInput
		for _, node := range inScope[parentKey(parent)] {
			input := &transfer.TreeNodeInput{ID: node.id, Kind: transfer.NodeKind(node.kind), Position: node.position}
			if node.name != nil {
				input.Title = *node.name
			}
			if node.kind == string(transfer.NodeKindFolder) && len(node.labels) > 0 && l.Locale != "" {
				if localized, ok := node.labels[l.Locale]; ok && strings.TrimSpace(localized) != "" {
					input.Title = localized
				} else {
					for loc, val := range node.labels {
						if strings.EqualFold(loc, l.Locale) && strings.TrimSpace(val) != "" {
							input.Title = val
							break
						}
					}
				}
			}
			if node.slug != nil {
				input.Slug = *node.slug
			}
			if node.kind == string(transfer.NodeKindFolder) {
				children, err := build(&node.id)
				if err != nil {
					return nil, err
				}
				input.Children = children
				if len(input.Children) == 0 {
					continue
				}
				out = append(out, input)
				continue
			}
			if node.documentID == nil {
				continue
			}
			input.DocumentID = *node.documentID
			meta, err := l.Document(ctx, *node.documentID)
			if err != nil {
				if errors.Is(err, ErrNotReadable) {
					reportDocProgress()
					// Unreadable documents are dropped without warnings or counts,
					// while readable descendants lift to the nearest visible parent.
					children, childErr := build(&node.id)
					if childErr != nil {
						return nil, childErr
					}
					input.Children = children
					out = append(out, input.Children...)
					continue
				}
				return nil, err
			}
			input.Readable = true
			input.Slug = meta.Slug
			input.DocumentKind = meta.DocumentKind
			if meta.DocumentKind != "" && meta.DocumentKind != "kdoc" {
				reportDocProgress()
				children, err := build(&node.id)
				if err != nil {
					return nil, err
				}
				input.Children = children
				out = append(out, input)
				continue
			}
			snap, snapErr := l.snapshot(ctx, meta.DocumentID)
			switch {
			case snapErr == nil:
				input.HasLocale = true
				input.HasApprovedRevision = snap.hasApprov
				if l.Mode == transfer.ContentModeApproved {
					if snap.hasApprov {
						value := *snap.approved
						input.Content = &transfer.DocumentContent{
							DocumentID: meta.DocumentID, Locale: snap.locale,
							Title: snap.apprTitle, Slug: meta.Slug,
							Revision: &value, Body: snap.apprBody,
						}
					}
				} else if snap.hasDraft {
					input.Content = &transfer.DocumentContent{
						DocumentID: meta.DocumentID, Locale: snap.locale,
						Title: snap.draftTitle, Slug: meta.Slug, Body: snap.draftBody,
					}
				}
			case errors.Is(snapErr, ErrNoVariant):
				input.HasLocale = false
			default:
				return nil, snapErr
			}
			reportDocProgress()
			children, err := build(&node.id)
			if err != nil {
				return nil, err
			}
			input.Children = children
			out = append(out, input)
		}
		return out, nil
	}
	roots, err := build(nil)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(roots, func(i, j int) bool {
		if roots[i].Position != roots[j].Position {
			return roots[i].Position < roots[j].Position
		}
		return roots[i].ID < roots[j].ID
	})
	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:                spaceID,
		SpaceName:              info.name,
		SpaceCoverImageAssetID: info.coverImageAssetID,
		ProjectName:            l.projectName(ctx),
		RootNodeID:             rootNodeID,
		Locale:                 l.Locale,
		ContentMode:            l.Mode,
		Roots:                  roots,
	}, l)
	return bundle, err
}

func (l *Loader) projectName(ctx context.Context) string {
	var name string
	if err := l.Q.QueryRow(ctx, `SELECT name FROM projects WHERE id=$1`, l.ProjectID).Scan(&name); err != nil {
		return ""
	}
	return name
}

func parentKey(parent *string) string {
	if parent == nil {
		return ""
	}
	return *parent
}
