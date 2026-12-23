package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

func (a *API) ListSpaceTrash(ctx context.Context, r coreapi.ListSpaceTrashRequestObject) (coreapi.ListSpaceTrashResponseObject, error) {
	return a.projectOperation(ctx, "space-trash-list", r.SpaceId, r)
}

func (a *API) EmptySpaceTrash(ctx context.Context, r coreapi.EmptySpaceTrashRequestObject) (coreapi.EmptySpaceTrashResponseObject, error) {
	return a.projectOperation(ctx, "space-trash-empty", r.SpaceId, r)
}

func (a *API) GetDocumentDeletePreflight(ctx context.Context, r coreapi.GetDocumentDeletePreflightRequestObject) (coreapi.GetDocumentDeletePreflightResponseObject, error) {
	return a.projectOperation(ctx, "document-delete-preflight", r.DocumentId, r)
}

func (a *API) DeleteDocument(ctx context.Context, r coreapi.DeleteDocumentRequestObject) (coreapi.DeleteDocumentResponseObject, error) {
	return a.projectOperation(ctx, "document-delete", r.DocumentId, r)
}

func (a *API) RestoreDocument(ctx context.Context, r coreapi.RestoreDocumentRequestObject) (coreapi.RestoreDocumentResponseObject, error) {
	return a.projectOperation(ctx, "document-restore", r.DocumentId, r)
}

func (a *API) PurgeDocument(ctx context.Context, r coreapi.PurgeDocumentRequestObject) (coreapi.PurgeDocumentResponseObject, error) {
	return a.projectOperation(ctx, "document-purge", r.DocumentId, r)
}

func (a *API) DeleteDocumentVariant(ctx context.Context, r coreapi.DeleteDocumentVariantRequestObject) (coreapi.DeleteDocumentVariantResponseObject, error) {
	return a.projectOperation(ctx, "document-variant-delete", r.DocumentId, string(r.Locale))
}

func (a *API) RestoreDocumentVariant(ctx context.Context, r coreapi.RestoreDocumentVariantRequestObject) (coreapi.RestoreDocumentVariantResponseObject, error) {
	return a.projectOperation(ctx, "document-variant-restore", r.DocumentId, string(r.Locale))
}

func (a *API) PurgeDocumentVariant(ctx context.Context, r coreapi.PurgeDocumentVariantRequestObject) (coreapi.PurgeDocumentVariantResponseObject, error) {
	return a.projectOperation(ctx, "document-variant-purge", r.DocumentId, string(r.Locale))
}

type docSubtreeNode struct {
	id         string
	parent     *string
	position   int
	documentID *string
	depth      int
}

func (s *projectSession) userDisplayName(organization, userID string) (nullable.Nullable[string], error) {
	var name *string
	err := s.tx.QueryRow(s.ctx, `SELECT NULLIF(btrim(u.display_name),'')
 FROM organization_memberships om
 JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND om.user_id=$2`, organization, userID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) || name == nil {
		return nullable.NewNullNullable[string](), nil
	}
	if err != nil {
		return nullable.NewNullNullable[string](), err
	}
	return nullable.NewNullableWithValue(*name), nil
}

// userDisplayNames is the batch form of userDisplayName: one statement resolves
// every requested User of the Organization; unknown Users are simply absent.
func (s *projectSession) userDisplayNames(organization string, userIDs []string) (map[string]nullable.Nullable[string], error) {
	out := make(map[string]nullable.Nullable[string], len(userIDs))
	if len(userIDs) == 0 {
		return out, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT om.user_id,NULLIF(btrim(u.display_name),'')
 FROM organization_memberships om
 JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND om.user_id = ANY($2)`, organization, userIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var userID string
		var name *string
		if err = rows.Scan(&userID, &name); err != nil {
			return nil, err
		}
		if name != nil {
			out[userID] = nullable.NewNullableWithValue(*name)
		}
	}
	return out, rows.Err()
}

func displayNameOf(names map[string]nullable.Nullable[string], userID string) nullable.Nullable[string] {
	if name, ok := names[userID]; ok {
		return name
	}
	return nullable.NewNullNullable[string]()
}

func trashedDocumentETagWithLocales(r documentRow, locales []string, organization, principal string) string {
	deletedAt := ""
	if r.deletedAt != nil {
		deletedAt = r.deletedAt.UTC().Format(time.RFC3339Nano)
	}
	raw := strings.Join([]string{
		r.id,
		r.project,
		r.space,
		r.version,
		stringOrEmpty(r.slug),
		parentKey(r.deletedFromParent),
		deletedAt,
		stringOrEmpty(r.deletedBy),
		strings.Join(locales, ","),
		organization,
		principal,
		r.role(),
	}, "|")
	return `"` + digest(raw) + `"`
}

func (s *projectSession) trashedDocumentETag(r documentRow, organization, principal string) (string, error) {
	rows, err := s.tx.Query(s.ctx, `SELECT locale FROM document_variants WHERE document_id=$1 ORDER BY locale COLLATE "C" ASC`, r.id)
	if err != nil {
		return "", err
	}
	locales, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	return trashedDocumentETagWithLocales(r, locales, organization, principal), nil
}

func (s *projectSession) authorizeDocumentMutation(docID string, allowTrashed bool, mode AccessMode) (coreapi.Project, spaceRow, documentRow, *projectResponse, error) {
	var p coreapi.Project
	var sp spaceRow
	var r documentRow
	scope, reject, err := s.openProjectThrough(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID,
		"/documentId",
		mode,
	)
	if reject != nil || err != nil {
		return p, sp, r, reject, err
	}
	p = scope.Project

	// Resolve space_id lock-free first so Space is always locked before Document
	// (Organization -> Project -> Space -> Document).
	spaceSQL := "SELECT space_id FROM documents WHERE id=$1"
	if !allowTrashed {
		spaceSQL += " AND deleted_at IS NULL"
	}
	var spaceID string
	err = s.tx.QueryRow(s.ctx, spaceSQL, docID).Scan(&spaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, sp, r, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return p, sp, r, nil, err
	}

	write := mode.projectWrite()
	sp, reject, err = scope.OpenSpace(spaceID, write)
	if reject != nil || err != nil {
		return p, sp, r, reject, err
	}
	if allowTrashed {
		r, reject, err = scope.OpenDocumentIncludingTrashed(docID, write)
	} else {
		r, reject, err = scope.OpenDocument(docID, write)
	}
	if reject != nil || err != nil {
		return p, sp, r, reject, err
	}
	if r.space != sp.id {
		return p, sp, r, problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) || !canManageSpaceTree(sp.role) {
		return p, sp, r, problem("FORBIDDEN"), nil
	}
	return p, sp, r, nil, nil
}

func parseChildrenStrategy(raw json.RawMessage) (coreapi.ChildrenDeletionStrategy, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "", invalid("/childrenStrategy")
	}
	var strategy string
	if json.Unmarshal(raw, &strategy) != nil || (strategy != "promote" && strategy != "cascade") {
		return "", invalid("/childrenStrategy")
	}
	return coreapi.ChildrenDeletionStrategy(strategy), nil
}

func parseConfirmBody(body map[string]json.RawMessage) *projectResponse {
	if len(body) != 1 {
		return invalid("")
	}
	raw, ok := body["confirm"]
	if !ok {
		return invalid("/confirm")
	}
	confirmed, reject := parseStrictBool(raw, "/confirm")
	if reject != nil {
		return reject
	}
	if !confirmed {
		return invalid("/confirm")
	}
	return nil
}

func (s *projectSession) collectDocumentSubtree(spaceID, rootNodeID string) ([]docSubtreeNode, error) {
	rows, err := s.tx.Query(s.ctx, `WITH RECURSIVE sub AS (
  SELECT id,parent_node_id,position,document_id,1 AS depth
    FROM space_nodes
   WHERE space_id=$1 AND id=$2
  UNION ALL
  SELECT c.id,c.parent_node_id,c.position,c.document_id,sub.depth+1
    FROM space_nodes c
    JOIN sub ON c.space_id=$1 AND c.parent_node_id=sub.id
   WHERE sub.depth < 32
)
SELECT id,parent_node_id,position,document_id,depth
  FROM sub
 ORDER BY depth ASC, position ASC, id COLLATE "C" ASC`, spaceID, rootNodeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []docSubtreeNode
	for rows.Next() {
		var n docSubtreeNode
		if err = rows.Scan(&n.id, &n.parent, &n.position, &n.documentID, &n.depth); err != nil {
			return nil, err
		}
		list = append(list, n)
	}
	return list, rows.Err()
}

// lockCascadeDescendantsEditable locks and checks each descendant Document of
// the subtree in order, stopping at the first one the principal may not edit.
// It runs inside the deleting transaction, so its per-Document FOR UPDATE and
// short-circuit stay as they are.
func (s *projectSession) lockCascadeDescendantsEditable(nodes []docSubtreeNode) (allEditable bool, err error) {
	for _, n := range nodes[1:] {
		if n.documentID == nil {
			continue
		}
		doc, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+" WHERE d.id=$1 FOR UPDATE OF d", *n.documentID, s.principal))
		if err != nil {
			return false, err
		}
		if doc.deletedAt != nil || !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit")) {
			return false, nil
		}
	}
	return true, nil
}

// cascadeDescendantsEditable is the preflight form of
// lockCascadeDescendantsEditable: one statement reads every descendant
// Document and no row is locked. The outcome follows the sequential form, so
// a missing Document reports pgx.ErrNoRows and an uneditable one false.
func (s *projectSession) cascadeDescendantsEditable(nodes []docSubtreeNode) (bool, error) {
	if len(nodes) == 0 {
		return true, nil
	}
	ids := make([]string, 0, len(nodes))
	for _, n := range nodes[1:] {
		if n.documentID != nil {
			ids = append(ids, *n.documentID)
		}
	}
	if len(ids) == 0 {
		return true, nil
	}
	rows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.id = ANY($1)`, ids, s.principal)
	if err != nil {
		return false, err
	}
	found := map[string]documentRow{}
	for rows.Next() {
		doc, e := scanDocument(rows)
		if e != nil {
			rows.Close()
			return false, e
		}
		found[doc.id] = doc
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return false, err
	}
	for _, id := range ids {
		doc, ok := found[id]
		if !ok {
			return false, pgx.ErrNoRows
		}
		if doc.deletedAt != nil || !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit")) {
			return false, nil
		}
	}
	return true, nil
}

// countReferencingWorkingCopies counts the Documents of the Project that the
// principal may read, other than the excluded ones, and whose current
// WorkingCopy holds a reference matched by match. Readability is pushed down
// as readableByPrincipalSQL, and only bodies that mention a target id as text
// reach Go: a reference always carries its target id as a string value, so
// the text test admits candidates and never drops a referencing body.
func (s *projectSession) countReferencingWorkingCopies(projectID string, targets, excluded []string, match func(healthRef) bool) (int, error) {
	if len(targets) == 0 {
		return 0, nil
	}
	if excluded == nil {
		excluded = []string{}
	}
	rows, err := s.tx.Query(s.ctx, principalProjectRoleCTE+`SELECT w.document_id, w.body
 FROM document_working_copies w
 JOIN document_variants v ON v.document_id=w.document_id AND v.locale=w.locale
 JOIN documents d ON d.id=w.document_id
 JOIN spaces s ON s.id=d.space_id
 WHERE `+readableByPrincipalSQL()+`
   AND d.deleted_at IS NULL AND v.deleted_at IS NULL
   AND NOT (d.id = ANY($4::text[]))
   AND EXISTS (SELECT 1 FROM unnest($3::text[]) AS t(id) WHERE position(t.id in w.body::text) > 0)
 ORDER BY w.document_id COLLATE "C" ASC`, projectID, s.principal, targets, excluded)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	referencing := map[string]bool{}
	for rows.Next() {
		var docID string
		var raw []byte
		if err = rows.Scan(&docID, &raw); err != nil {
			return 0, err
		}
		if referencing[docID] {
			continue
		}
		var body any
		if json.Unmarshal(raw, &body) != nil {
			continue
		}
		for _, ref := range kdocHealthRefs(body) {
			if match(ref) {
				referencing[docID] = true
				break
			}
		}
	}
	if err = rows.Err(); err != nil {
		return 0, err
	}
	return len(referencing), nil
}

func (s *projectSession) countReferencingDocuments(projectID string, targetDocIDSet map[string]bool) (int, error) {
	targets := make([]string, 0, len(targetDocIDSet))
	for id := range targetDocIDSet {
		targets = append(targets, id)
	}
	slices.Sort(targets)
	// The targets themselves never count as referencing Documents.
	return s.countReferencingWorkingCopies(projectID, targets, targets, func(ref healthRef) bool {
		return ref.referenceType == coreapi.HealthReferenceTypeDocumentReference && targetDocIDSet[ref.targetID]
	})
}

// sitePayloads reads the site_sources and site_navigation payloads of the
// given Sites in one statement each; a Site without a row is absent from the
// matching map.
func (s *projectSession) sitePayloads(siteIDs []string) (sources, navigation map[string][]byte, err error) {
	sources, navigation = map[string][]byte{}, map[string][]byte{}
	if len(siteIDs) == 0 {
		return sources, navigation, nil
	}
	for _, load := range []struct {
		table, column string
		into          map[string][]byte
	}{{"site_sources", "sources", sources}, {"site_navigation", "nodes", navigation}} {
		rows, e := s.tx.Query(s.ctx, `SELECT site_id, `+load.column+` FROM `+load.table+` WHERE site_id = ANY($1) ORDER BY site_id COLLATE "C" ASC`, siteIDs)
		if e != nil {
			return nil, nil, e
		}
		for rows.Next() {
			var siteID string
			var raw []byte
			if e = rows.Scan(&siteID, &raw); e != nil {
				rows.Close()
				return nil, nil, e
			}
			if _, seen := load.into[siteID]; !seen {
				load.into[siteID] = raw
			}
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return nil, nil, e
		}
	}
	return sources, navigation, nil
}

func (s *projectSession) activeSiteBindings(projectID, spaceID string, targetDocIDs []string, projectRole string) ([]coreapi.SiteDeletionBinding, bool, error) {
	targetSet := make(map[string]bool, len(targetDocIDs))
	for _, id := range targetDocIDs {
		targetSet[id] = true
	}

	type activeSite struct {
		id, owner, name string
	}
	srows, err := s.tx.Query(s.ctx, `SELECT id,owner_user_id,COALESCE(draft->>'name', id)
 FROM sites
 WHERE project_id=$1 AND lifecycle='active'
 ORDER BY id COLLATE "C" ASC`, projectID)
	if err != nil {
		return nil, true, err
	}
	var sites []activeSite
	for srows.Next() {
		var st activeSite
		if err = srows.Scan(&st.id, &st.owner, &st.name); err != nil {
			srows.Close()
			return nil, false, err
		}
		sites = append(sites, st)
	}
	if err = srows.Err(); err != nil {
		srows.Close()
		return nil, false, err
	}
	srows.Close()

	siteIDs := make([]string, len(sites))
	for i, st := range sites {
		siteIDs[i] = st.id
	}
	rawSourcesBySite, rawNavBySite, err := s.sitePayloads(siteIDs)
	if err != nil {
		return nil, false, err
	}

	bindings := []coreapi.SiteDeletionBinding{}
	canForce := true
	for _, st := range sites {
		canUnbind := projectRole == "administrator" || st.owner == s.principal

		if rawSources, ok := rawSourcesBySite[st.id]; ok {
			var sources []coreapi.SiteSource
			if err = json.Unmarshal(rawSources, &sources); err != nil {
				return nil, false, err
			}
			for _, src := range sources {
				if src.Kind != "subtree" {
					continue
				}
				srcSpace, hasSpace := src.SpaceId.Get()
				rootNode, hasRoot := src.RootNodeId.Get()
				if hasSpace == nil && hasRoot == nil && string(srcSpace) == spaceID && targetSet[string(rootNode)] {
					if !canUnbind {
						canForce = false
					}
					idStr := string(rootNode)
					bindings = append(bindings, coreapi.SiteDeletionBinding{
						SiteId:      st.id,
						SiteName:    st.name,
						BindingKind: coreapi.SiteDeletionBindingKind("site_source_subtree"),
						NodeId:      nullable.NewNullableWithValue(coreapi.NullableId(idStr)),
						DocumentId:  nullable.NewNullableWithValue(coreapi.NullableId(idStr)),
						Route:       nullable.NewNullNullable[string](),
						CanUnbind:   canUnbind,
					})
				}
			}
		}

		if rawNav, ok := rawNavBySite[st.id]; ok {
			var nav []coreapi.SiteNavigationNode
			if err = json.Unmarshal(rawNav, &nav); err != nil {
				return nil, false, err
			}
			var walkNav func([]coreapi.SiteNavigationNode)
			walkNav = func(nodes []coreapi.SiteNavigationNode) {
				for _, node := range nodes {
					switch node.Kind {
					case "page":
						if docID, err := node.DocumentId.Get(); err == nil && targetSet[string(docID)] {
							if !canUnbind {
								canForce = false
							}
							bindings = append(bindings, coreapi.SiteDeletionBinding{
								SiteId:      st.id,
								SiteName:    st.name,
								BindingKind: coreapi.SiteDeletionBindingKind("site_navigation_page"),
								NodeId:      nullable.NewNullNullable[coreapi.NullableId](),
								DocumentId:  nullable.NewNullableWithValue(docID),
								Route:       nullable.NewNullableWithValue(string(node.Route)),
								CanUnbind:   canUnbind,
							})
						}
					case "subtree":
						spID, errSp := node.SpaceId.Get()
						rootID, errRoot := node.RootNodeId.Get()
						if errSp == nil && errRoot == nil && string(spID) == spaceID && targetSet[string(rootID)] {
							if !canUnbind {
								canForce = false
							}
							bindings = append(bindings, coreapi.SiteDeletionBinding{
								SiteId:      st.id,
								SiteName:    st.name,
								BindingKind: coreapi.SiteDeletionBindingKind("site_navigation_subtree"),
								NodeId:      nullable.NewNullableWithValue(rootID),
								DocumentId:  nullable.NewNullableWithValue(rootID),
								Route:       nullable.NewNullableWithValue(string(node.Route)),
								CanUnbind:   canUnbind,
							})
						}
					}
					if !node.Children.IsNull() {
						if children, err := node.Children.Get(); err == nil {
							walkNav(children)
						}
					}
				}
			}
			walkNav(nav)
		}
	}
	return bindings, canForce, nil
}

// pruneNavigationForUnbind removes page/subtree nodes matching targetSet in spaceID,
// floating any non-target child pages/groups under a removed page node to its sibling position
// to preserve unrelated manual navigation while satisfying core_site_navigation_shape.
func pruneNavigationForUnbind(nodes []coreapi.SiteNavigationNode, spaceID string, targetSet map[string]bool) ([]coreapi.SiteNavigationNode, bool) {
	changed := false
	out := make([]coreapi.SiteNavigationNode, 0, len(nodes))
	for _, node := range nodes {
		var children []coreapi.SiteNavigationNode
		hasChildren := !node.Children.IsNull()
		if hasChildren {
			children, _ = node.Children.Get()
		}
		var prunedChildren []coreapi.SiteNavigationNode
		if len(children) > 0 {
			var childChanged bool
			prunedChildren, childChanged = pruneNavigationForUnbind(children, spaceID, targetSet)
			if childChanged {
				changed = true
			}
		} else if hasChildren {
			prunedChildren = []coreapi.SiteNavigationNode{}
		}

		removeSelf := false
		switch node.Kind {
		case "page":
			if docID, err := node.DocumentId.Get(); err == nil && targetSet[string(docID)] {
				removeSelf = true
			}
		case "subtree":
			spID, errSp := node.SpaceId.Get()
			rootID, errRoot := node.RootNodeId.Get()
			if errSp == nil && errRoot == nil && string(spID) == spaceID && targetSet[string(rootID)] {
				removeSelf = true
			}
		}

		if removeSelf {
			changed = true
			// Float surviving descendants of a removed page node up to the current level.
			out = append(out, prunedChildren...)
			continue
		}

		if node.Kind == "group" {
			if prunedChildren == nil {
				prunedChildren = []coreapi.SiteNavigationNode{}
			}
			node.Children = nullable.NewNullableWithValue(prunedChildren)
		} else if node.Kind == "page" && hasChildren {
			if prunedChildren == nil {
				prunedChildren = []coreapi.SiteNavigationNode{}
			}
			node.Children = nullable.NewNullableWithValue(prunedChildren)
		}
		out = append(out, node)
	}
	return out, changed
}

func (s *projectSession) forceUnbindDocumentSites(projectID, spaceID string, targetDocIDs []string) ([]coreapi.Id, error) {
	targetSet := make(map[string]bool, len(targetDocIDs))
	for _, id := range targetDocIDs {
		targetSet[id] = true
	}

	srows, err := s.tx.Query(s.ctx, `SELECT id FROM sites WHERE project_id=$1 AND lifecycle='active' ORDER BY id COLLATE "C" ASC FOR UPDATE`, projectID)
	if err != nil {
		return nil, err
	}
	siteIDs, err := pgx.CollectRows(srows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}

	unbound := []coreapi.Id{}
	for _, siteID := range siteIDs {
		siteChanged := false

		var rawSources []byte
		var srcMetaVer string
		if err = s.tx.QueryRow(s.ctx, `SELECT sources,metadata_version FROM site_sources WHERE site_id=$1 FOR UPDATE`, siteID).Scan(&rawSources, &srcMetaVer); err == nil {
			var sources []coreapi.SiteSource
			if err = json.Unmarshal(rawSources, &sources); err != nil {
				return nil, err
			}
			kept := make([]coreapi.SiteSource, 0, len(sources))
			srcChanged := false
			for _, src := range sources {
				if src.Kind == "subtree" {
					srcSpace, hasSpace := src.SpaceId.Get()
					rootNode, hasRoot := src.RootNodeId.Get()
					if hasSpace == nil && hasRoot == nil && string(srcSpace) == spaceID && targetSet[string(rootNode)] {
						srcChanged = true
						continue
					}
				}
				kept = append(kept, src)
			}
			if srcChanged {
				newSourcesBytes, err := json.Marshal(kept)
				if err != nil {
					return nil, err
				}
				if _, err = s.tx.Exec(s.ctx, `UPDATE site_sources SET sources=$2,metadata_version=$3 WHERE site_id=$1`,
					siteID, newSourcesBytes, randomSecretToken()); err != nil {
					return nil, err
				}
				siteChanged = true
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}

		var rawNav []byte
		var navMetaVer string
		if err = s.tx.QueryRow(s.ctx, `SELECT nodes,metadata_version FROM site_navigation WHERE site_id=$1 FOR UPDATE`, siteID).Scan(&rawNav, &navMetaVer); err == nil {
			var nav []coreapi.SiteNavigationNode
			if err = json.Unmarshal(rawNav, &nav); err != nil {
				return nil, err
			}
			prunedNav, navChanged := pruneNavigationForUnbind(nav, spaceID, targetSet)
			if navChanged {
				newNavBytes, err := json.Marshal(prunedNav)
				if err != nil {
					return nil, err
				}
				if _, err = s.tx.Exec(s.ctx, `UPDATE site_navigation SET nodes=$2,metadata_version=$3 WHERE site_id=$1`,
					siteID, newNavBytes, randomSecretToken()); err != nil {
					return nil, err
				}
				siteChanged = true
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}

		if siteChanged {
			if _, err = s.tx.Exec(s.ctx, `UPDATE sites SET metadata_version=$2 WHERE id=$1`, siteID, randomSecretToken()); err != nil {
				return nil, err
			}
			unbound = append(unbound, siteID)
		}
	}
	return unbound, nil
}

func (s *projectSession) getDocumentDeletePreflight(docID string, q url.Values) (*projectResponse, error) {
	strategy := coreapi.ChildrenDeletionStrategy("promote")
	if raw := q.Get("childrenStrategy"); q.Has("childrenStrategy") {
		if raw != "promote" && raw != "cascade" {
			return invalid("/childrenStrategy"), nil
		}
		strategy = coreapi.ChildrenDeletionStrategy(raw)
	}
	p, _, docRow, reject, err := s.authorizeDocumentMutation(docID, false, AccessRead)
	if reject != nil || err != nil {
		return reject, err
	}
	subtree, err := s.collectDocumentSubtree(docRow.space, docID)
	if err != nil {
		return nil, err
	}
	directCount := 0
	for _, n := range subtree {
		if n.depth == 2 {
			directCount++
		}
	}
	descCount := max(0, len(subtree)-1)
	editableDescendants, err := s.cascadeDescendantsEditable(subtree)
	if err != nil {
		return nil, err
	}
	hasHidden := !editableDescendants

	targetIDs := []string{docID}
	if strategy == "cascade" {
		targetIDs = make([]string, 0, len(subtree))
		for _, n := range subtree {
			targetIDs = append(targetIDs, n.id)
		}
	}
	targetSet := make(map[string]bool, len(targetIDs))
	for _, id := range targetIDs {
		targetSet[id] = true
	}

	refCount, err := s.countReferencingDocuments(docRow.project, targetSet)
	if err != nil {
		return nil, err
	}
	bindings, canForce, err := s.activeSiteBindings(docRow.project, docRow.space, targetIDs, string(p.Authorization.Role))
	if err != nil {
		return nil, err
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DocumentDeletePreflight{
			DocumentId:                         docID,
			ChildrenStrategy:                   strategy,
			DirectChildCount:                   directCount,
			DescendantCount:                    descCount,
			HasHiddenOrUnauthorizedDescendants: hasHidden,
			ReferencingDocumentCount:           refCount,
			ActiveSiteBindings:                 bindings,
			CanForceUnbindSites:                canForce,
		},
	}, nil
}

func (s *projectSession) promoteSpaceChildren(spaceID string, rootNode docSubtreeNode) (int, error) {
	directChildren, err := s.listSiblingNodes(spaceID, &rootNode.id, "")
	if err != nil {
		return 0, err
	}
	if len(directChildren) == 0 {
		return 0, nil
	}
	parentSiblings, err := s.listSiblingNodes(spaceID, rootNode.parent, rootNode.id)
	if err != nil {
		return 0, err
	}
	insertAt := len(parentSiblings)
	for i, sib := range parentSiblings {
		if sib.pos > rootNode.position {
			insertAt = i
			break
		}
	}
	// One statement moves every direct child under the deleted node's parent.
	moves := make([]spaceNodeMove, 0, len(directChildren))
	for _, child := range directChildren {
		moves = append(moves, spaceNodeMove{id: child.id, reparent: true, parent: rootNode.parent, position: child.pos, version: randomSecretToken()})
	}
	if err = s.reparentSpaceNodes(spaceID, moves); err != nil {
		return 0, err
	}
	merged := make([]treeSibling, 0, len(parentSiblings)+len(directChildren))
	merged = append(merged, parentSiblings[:insertAt]...)
	merged = append(merged, directChildren...)
	merged = append(merged, parentSiblings[insertAt:]...)
	if err = s.renumberSiblingGroup(spaceID, merged, ""); err != nil {
		return 0, err
	}
	return len(directChildren), nil
}

func (s *projectSession) cancelDocumentAIJobs(projectID string, docIDs []string) error {
	if len(docIDs) == 0 {
		return nil
	}
	_, err := s.tx.Exec(s.ctx, `UPDATE ai_jobs
 SET status='cancelled', error_code='CONTENT_DELETED', error_message='Target document deleted', updated_at=clock_timestamp()
 WHERE project_id=$1 AND target_kind IN ('document','document_variant') AND target_id = ANY($2) AND status IN ('queued','running')`,
		projectID, docIDs)
	return err
}

func (s *projectSession) cancelVariantAIJobs(projectID, docID, locale string) error {
	_, err := s.tx.Exec(s.ctx, `UPDATE ai_jobs
 SET status='cancelled', error_code='CONTENT_DELETED', error_message='Target locale variant deleted', updated_at=clock_timestamp()
 WHERE project_id=$1 AND target_kind IN ('document','document_variant') AND target_id=$2 AND status IN ('queued','running')
   AND (lower(coalesce(input_payload->>'targetLocale',''))=lower($3) OR lower(coalesce(input_payload->>'sourceLocale',''))=lower($3))`,
		projectID, docID, locale)
	return err
}

func (s *projectSession) deleteDocument(docID string) (*projectResponse, error) {
	p, sp, docRow, reject, err := s.authorizeDocumentMutation(docID, true, AccessWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if docRow.deletedAt != nil {
		currentETag, err = s.trashedDocumentETag(docRow, p.OrganizationId, s.principal)
		if err != nil {
			return nil, err
		}
	} else {
		rep, err := s.documentRepresentation(docRow, p.OrganizationId)
		if err != nil {
			return nil, err
		}
		currentETag = documentETag(rep, docRow.version)
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	for k := range body {
		if k != "childrenStrategy" && k != "force" {
			return invalid(""), nil
		}
	}
	strategy := coreapi.ChildrenDeletionStrategy("promote")
	if raw, has := body["childrenStrategy"]; has {
		strategy, reject = parseChildrenStrategy(raw)
		if reject != nil {
			return reject, nil
		}
	}
	force := false
	if raw, has := body["force"]; has {
		force, reject = parseStrictBool(raw, "/force")
		if reject != nil {
			return reject, nil
		}
	}

	if docRow.deletedAt != nil {
		return problem("ALREADY_IN_TRASH"), nil
	}

	subtree, err := s.collectDocumentSubtree(docRow.space, docID)
	if err != nil {
		return nil, err
	}
	if len(subtree) == 0 {
		return nil, errors.New("active document missing from space_nodes")
	}

	targetDocIDs := []string{docID}
	if strategy == "cascade" {
		editable, err := s.lockCascadeDescendantsEditable(subtree)
		if err != nil {
			return nil, err
		}
		if !editable {
			return problem("FORBIDDEN"), nil
		}
		targetDocIDs = make([]string, 0, len(subtree))
		for _, n := range subtree {
			targetDocIDs = append(targetDocIDs, n.id)
		}
	}

	bindings, canForce, err := s.activeSiteBindings(docRow.project, docRow.space, targetDocIDs, string(p.Authorization.Role))
	if err != nil {
		return nil, err
	}
	unboundSites := []coreapi.Id{}
	if len(bindings) > 0 {
		if !force {
			resp := problem("NODE_IN_USE")
			resp.body.(map[string]any)["bindings"] = bindings
			return resp, nil
		}
		if !canForce {
			return problem("FORBIDDEN"), nil
		}
		unboundSites, err = s.forceUnbindDocumentSites(docRow.project, docRow.space, targetDocIDs)
		if err != nil {
			return nil, err
		}
	}

	rootNode := subtree[0]
	promotedCount := 0
	if strategy == "promote" {
		promotedCount, err = s.promoteSpaceChildren(docRow.space, rootNode)
		if err != nil {
			return nil, err
		}
	}

	// Delete space_nodes bottom-up so self-FK parent_node_id is satisfied.
	deleteNodes := []docSubtreeNode{rootNode}
	if strategy == "cascade" {
		deleteNodes = make([]docSubtreeNode, len(subtree))
		for i, n := range subtree {
			deleteNodes[len(subtree)-1-i] = n
		}
	}
	for _, n := range deleteNodes {
		if _, err = s.tx.Exec(s.ctx, `DELETE FROM space_nodes WHERE id=$1 AND space_id=$2`, n.id, docRow.space); err != nil {
			return nil, err
		}
	}
	if strategy == "cascade" {
		remaining, err := s.listSiblingNodes(docRow.space, rootNode.parent, "")
		if err != nil {
			return nil, err
		}
		if err = s.renumberSiblingGroup(docRow.space, remaining, ""); err != nil {
			return nil, err
		}
	}

	var deletedAt time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&deletedAt); err != nil {
		return nil, err
	}
	for _, n := range subtree {
		if strategy == "promote" && n.id != docID {
			continue
		}
		if _, err = s.tx.Exec(s.ctx, `WITH cleared AS (
 UPDATE document_variants SET assigned_reviewer_user_id=NULL
 WHERE document_id=$1 AND assigned_reviewer_user_id IS NOT NULL
), cleared_files AS (
 UPDATE document_file_states SET assigned_reviewer_user_id=NULL, assigned_at=NULL
 WHERE document_id=$1 AND assigned_reviewer_user_id IS NOT NULL
), cleared_board AS (
 UPDATE document_board_states SET assigned_reviewer_user_id=NULL
 WHERE document_id=$1 AND assigned_reviewer_user_id IS NOT NULL
)
UPDATE documents
 SET deleted_at=$2, deleted_by=$3, deleted_from_parent_node_id=$4, metadata_version=$5
 WHERE id=$1`, n.id, deletedAt, s.principal, n.parent, randomSecretToken()); err != nil {
			return nil, err
		}
	}

	if err = s.cancelDocumentAIJobs(docRow.project, targetDocIDs); err != nil {
		return nil, err
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DeleteDocumentResult{
			DocumentId:         docID,
			TrashedCount:       len(targetDocIDs),
			PromotedChildCount: promotedCount,
			UnboundSiteIds:     unboundSites,
			DeletedAt:          deletedAt,
		},
	}, nil
}

func (s *projectSession) restoreDocument(docID string) (*projectResponse, error) {
	p, sp, docRow, reject, err := s.authorizeDocumentMutation(docID, true, AccessWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if docRow.deletedAt != nil {
		currentETag, err = s.trashedDocumentETag(docRow, p.OrganizationId, s.principal)
		if err != nil {
			return nil, err
		}
	} else {
		rep, err := s.documentRepresentation(docRow, p.OrganizationId)
		if err != nil {
			return nil, err
		}
		currentETag = documentETag(rep, docRow.version)
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	for k := range body {
		if k != "parentNodeId" {
			return invalid(""), nil
		}
	}
	var requestedParent *string
	hasParent := false
	if rawParent, ok := body["parentNodeId"]; ok {
		hasParent = true
		requestedParent, reject = parseOptionalParentNodeID(rawParent)
		if reject != nil {
			return reject, nil
		}
	}

	if docRow.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	var targetParent *string
	if hasParent {
		if reject, err = s.validateTargetParent(docRow.space, "", "document", requestedParent, 1); reject != nil || err != nil {
			return reject, err
		}
		targetParent = requestedParent
	} else if docRow.deletedFromParent != nil {
		rej, err := s.validateTargetParent(docRow.space, "", "document", docRow.deletedFromParent, 1)
		if err != nil {
			return nil, err
		}
		if rej == nil {
			targetParent = docRow.deletedFromParent
		}
	}

	// Lock sibling group / space slugs by virtue of loadSpace(... write=true) -> space FOR UPDATE.
	newSlug := docRow.slug
	slugReallocated := false
	if docRow.slug != nil {
		var taken bool
		if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM documents WHERE space_id=$1 AND slug=$2 AND deleted_at IS NULL AND id<>$3)`,
			docRow.space, *docRow.slug, docRow.id).Scan(&taken); err != nil {
			return nil, err
		}
		if taken {
			allocated, err := s.allocateContentSlug(docRow.space, *docRow.slug, "document", nil)
			if err != nil {
				return nil, err
			}
			newSlug = &allocated
			slugReallocated = true
		}
	}

	newVersion := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents
 SET deleted_at=NULL, deleted_by=NULL, deleted_from_parent_node_id=NULL, slug=$2, metadata_version=$3
 WHERE id=$1`, docRow.id, newSlug, newVersion); err != nil {
		return contentSlugWriteError(err)
	}

	siblings, err := s.listSiblingNodes(docRow.space, targetParent, "")
	if err != nil {
		return nil, err
	}
	pos := len(siblings) + 1
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, docRow.id, docRow.space, targetParent, pos, randomSecretToken()); err != nil {
		return nil, err
	}

	restoredRow, reject, err := s.loadDocument(docRow.id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	rep, err := s.documentRepresentation(restoredRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	etag := documentETag(rep, restoredRow.version)
	rep.RestoredParentNodeId = nullableIDOf(targetParent)
	rep.SlugReallocated = &slugReallocated
	return &projectResponse{status: http.StatusOK, body: rep, etag: etag}, nil
}

func (s *projectSession) purgeTrashedDocumentRows(docID string) error {
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE document_variants
 SET editorial_state='draft', review_revision=NULL, approved_revision=NULL, assigned_reviewer_user_id=NULL
 WHERE document_id=$1`, docID); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET editorial_state='draft', current_version=NULL, review_version=NULL, approved_version=NULL, assigned_reviewer_user_id=NULL
 WHERE document_id=$1`, docID); err != nil {
		return err
	}
	queries := []string{
		`DELETE FROM document_board_editorial_decisions WHERE document_id=$1`,
		`DELETE FROM document_board_versions WHERE document_id=$1`,
		`DELETE FROM document_board_states WHERE document_id=$1`,
		`DELETE FROM revision_action_requests WHERE document_id=$1`,
		`DELETE FROM document_variant_create_requests WHERE document_id=$1`,
		`DELETE FROM document_editorial_decisions WHERE document_id=$1`,
		`DELETE FROM document_working_copies WHERE document_id=$1`,
		`DELETE FROM document_revisions WHERE document_id=$1`,
		`DELETE FROM document_variants WHERE document_id=$1`,
		`DELETE FROM document_duplicate_requests WHERE document_id=$1 OR created_document_id=$1`,
		`DELETE FROM document_create_requests WHERE document_id=$1`,
		`DELETE FROM document_role_grants WHERE document_id=$1`,
		`DELETE FROM space_nodes WHERE id=$1`,
		`DELETE FROM documents WHERE id=$1`,
	}
	for _, q := range queries {
		if _, err := s.tx.Exec(s.ctx, q, docID); err != nil {
			return err
		}
	}
	return nil
}

func (s *projectSession) purgeDocument(docID string) (*projectResponse, error) {
	// Purging deletes the Document's role grants, which fires a generation trigger.
	p, sp, docRow, reject, err := s.authorizeDocumentMutation(docID, true, AccessACLProjectWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if docRow.deletedAt != nil {
		currentETag, err = s.trashedDocumentETag(docRow, p.OrganizationId, s.principal)
		if err != nil {
			return nil, err
		}
	} else {
		rep, err := s.documentRepresentation(docRow, p.OrganizationId)
		if err != nil {
			return nil, err
		}
		currentETag = documentETag(rep, docRow.version)
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}
	if docRow.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	if err = s.purgeTrashedDocumentRows(docID); err != nil {
		return nil, err
	}
	if err = s.cancelDocumentAIJobs(docRow.project, []string{docID}); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

type documentVariantTrashState struct {
	locale      string
	deletedAt   *time.Time
	deletedBy   *string
	activeCount int
}

func (s *projectSession) lookupDocumentVariant(docID, rawLocale string, write bool) (documentVariantTrashState, bool, error) {
	var state documentVariantTrashState
	if !localePattern.MatchString(rawLocale) {
		return state, false, nil
	}
	lock := ""
	if write {
		lock = " FOR UPDATE"
	}
	err := s.tx.QueryRow(s.ctx, `SELECT locale, deleted_at, deleted_by
 FROM document_variants
 WHERE document_id=$1 AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC
 LIMIT 1`+lock, docID, rawLocale).Scan(&state.locale, &state.deletedAt, &state.deletedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return state, false, nil
	}
	if err != nil {
		return state, false, err
	}
	if err = s.tx.QueryRow(s.ctx, `SELECT count(*) FROM document_variants WHERE document_id=$1 AND deleted_at IS NULL`, docID).Scan(&state.activeCount); err != nil {
		return state, false, err
	}
	return state, true, nil
}

func (s *projectSession) deleteDocumentVariant(docID, rawLocale string) (*projectResponse, error) {
	p, sp, docRow, reject, err := s.authorizeDocumentMutation(docID, false, AccessWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	if !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	v, found, err := s.lookupDocumentVariant(docID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	rep, err := s.documentRepresentation(docRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(documentETag(rep, docRow.version)); reject != nil {
		return reject, nil
	}

	if v.deletedAt != nil {
		return problem("ALREADY_IN_TRASH"), nil
	}
	if v.activeCount <= 1 {
		return problem("LAST_ACTIVE_VARIANT"), nil
	}

	newVersion := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants
 SET deleted_at=clock_timestamp(), deleted_by=$3, assigned_reviewer_user_id=NULL
 WHERE document_id=$1 AND locale=$2`, docID, v.locale, s.principal); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, docID, newVersion); err != nil {
		return nil, err
	}
	if err = s.cancelVariantAIJobs(docRow.project, docID, v.locale); err != nil {
		return nil, err
	}

	updatedRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	updatedRep, err := s.documentRepresentation(updatedRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: updatedRep, etag: documentETag(updatedRep, updatedRow.version)}, nil
}

func (s *projectSession) restoreDocumentVariant(docID, rawLocale string) (*projectResponse, error) {
	p, sp, docRow, reject, err := s.authorizeDocumentMutation(docID, false, AccessWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	if !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	v, found, err := s.lookupDocumentVariant(docID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	rep, err := s.documentRepresentation(docRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(documentETag(rep, docRow.version)); reject != nil {
		return reject, nil
	}

	if v.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	newVersion := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants
 SET deleted_at=NULL, deleted_by=NULL, editorial_state='draft', review_revision=NULL, approved_revision=NULL, assigned_reviewer_user_id=NULL
 WHERE document_id=$1 AND locale=$2`, docID, v.locale); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, docID, newVersion); err != nil {
		return nil, err
	}

	updatedRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	updatedRep, err := s.documentRepresentation(updatedRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: updatedRep, etag: documentETag(updatedRep, updatedRow.version)}, nil
}

func (s *projectSession) purgeTrashedDocumentVariantRows(docID, locale string) error {
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE document_variants
 SET editorial_state='draft', review_revision=NULL, approved_revision=NULL, assigned_reviewer_user_id=NULL
 WHERE document_id=$1 AND locale=$2`, docID, locale); err != nil {
		return err
	}
	queries := []string{
		`DELETE FROM revision_action_requests WHERE document_id=$1 AND locale=$2`,
		`DELETE FROM document_variant_create_requests WHERE document_id=$1 AND locale=$2`,
		`DELETE FROM document_editorial_decisions WHERE document_id=$1 AND locale=$2`,
		`DELETE FROM document_working_copies WHERE document_id=$1 AND locale=$2`,
		`DELETE FROM document_revisions WHERE document_id=$1 AND locale=$2`,
		`DELETE FROM document_variants WHERE document_id=$1 AND locale=$2`,
	}
	for _, q := range queries {
		if _, err := s.tx.Exec(s.ctx, q, docID, locale); err != nil {
			return err
		}
	}
	return nil
}

func (s *projectSession) purgeDocumentVariant(docID, rawLocale string) (*projectResponse, error) {
	p, sp, docRow, reject, err := s.authorizeDocumentMutation(docID, false, AccessWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	if !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	v, found, err := s.lookupDocumentVariant(docID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	rep, err := s.documentRepresentation(docRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(documentETag(rep, docRow.version)); reject != nil {
		return reject, nil
	}
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}
	if v.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	if err = s.purgeTrashedDocumentVariantRows(docID, v.locale); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, docID, randomSecretToken()); err != nil {
		return nil, err
	}
	if err = s.cancelVariantAIJobs(docRow.project, docID, v.locale); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

func (s *projectSession) listSpaceTrash(spaceID string) (*projectResponse, error) {
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	_, reject, err = s.loadSpace(spaceID, project, false)
	if reject != nil || err != nil {
		return reject, err
	}

	defaultLocale := normalizeLocale(p.DefaultLocale)
	if dl, err := s.spaceDefaultLocale(spaceID); err == nil && dl != "" {
		defaultLocale = dl
	}

	drows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.space_id=$1 AND d.deleted_at IS NOT NULL ORDER BY d.deleted_at DESC, d.id COLLATE "C" ASC`, spaceID, s.principal)
	if err != nil {
		return nil, err
	}
	var trashedDocs []documentRow
	for drows.Next() {
		r, e := scanDocument(drows)
		if e != nil {
			drows.Close()
			return nil, e
		}
		if slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
			trashedDocs = append(trashedDocs, r)
		}
	}
	if err = drows.Err(); err != nil {
		drows.Close()
		return nil, err
	}
	drows.Close()

	type locTitle struct{ locale, title string }
	variantsByDoc := make(map[string][]locTitle, len(trashedDocs))
	userNames := make(map[string]nullable.Nullable[string])
	if len(trashedDocs) > 0 {
		trashedIDs := make([]string, 0, len(trashedDocs))
		userSeen := make(map[string]struct{}, len(trashedDocs))
		userIDs := make([]string, 0, len(trashedDocs))
		for _, r := range trashedDocs {
			if r.deletedAt == nil || r.deletedBy == nil {
				continue
			}
			trashedIDs = append(trashedIDs, r.id)
			if _, ok := userSeen[*r.deletedBy]; !ok {
				userSeen[*r.deletedBy] = struct{}{}
				userIDs = append(userIDs, *r.deletedBy)
			}
		}
		if len(trashedIDs) > 0 {
			vrows, err := s.tx.Query(s.ctx, `SELECT v.document_id, v.locale, w.title
  FROM document_variants v
  JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id = ANY($1)
 ORDER BY v.document_id COLLATE "C", v.locale COLLATE "C" ASC`, trashedIDs)
			if err != nil {
				return nil, err
			}
			for vrows.Next() {
				var docID string
				var lt locTitle
				if e := vrows.Scan(&docID, &lt.locale, &lt.title); e != nil {
					vrows.Close()
					return nil, e
				}
				variantsByDoc[docID] = append(variantsByDoc[docID], lt)
			}
			if err = vrows.Err(); err != nil {
				vrows.Close()
				return nil, err
			}
			vrows.Close()
		}
		if len(userIDs) > 0 {
			urows, err := s.tx.Query(s.ctx, `SELECT om.user_id, u.display_name
  FROM organization_memberships om
  JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND om.user_id = ANY($2)`, p.OrganizationId, userIDs)
			if err != nil {
				return nil, err
			}
			for urows.Next() {
				var uid, name string
				if e := urows.Scan(&uid, &name); e != nil {
					urows.Close()
					return nil, e
				}
				userNames[uid] = nullable.NewNullableWithValue(name)
			}
			if err = urows.Err(); err != nil {
				urows.Close()
				return nil, err
			}
			urows.Close()
		}
	}

	var fileTrashIDs, boardTrashIDs []string
	for _, r := range trashedDocs {
		switch r.documentKind {
		case "file":
			fileTrashIDs = append(fileTrashIDs, r.id)
		case "board":
			boardTrashIDs = append(boardTrashIDs, r.id)
		}
	}
	nonKdocTrashMeta, err := loadNonKdocMetaMapTx(s.ctx, s.tx, fileTrashIDs, boardTrashIDs)
	if err != nil {
		return nil, err
	}

	docItems := make([]coreapi.TrashedDocumentItem, 0, len(trashedDocs))
	for _, r := range trashedDocs {
		if r.deletedAt == nil || r.deletedBy == nil {
			continue
		}
		pairs := variantsByDoc[r.id]
		locales := make([]coreapi.Locale, 0, len(pairs))
		localeStrs := make([]string, 0, len(pairs))
		for _, pair := range pairs {
			locales = append(locales, coreapi.Locale(pair.locale))
			localeStrs = append(localeStrs, pair.locale)
		}
		etag := trashedDocumentETagWithLocales(r, localeStrs, p.OrganizationId, s.principal)
		deletedByName, ok := userNames[*r.deletedBy]
		if !ok {
			deletedByName = nullable.NewNullNullable[string]()
		}

		title := r.id
		if nk, ok := nonKdocTrashMeta[r.id]; ok && strings.TrimSpace(nk.title) != "" {
			title = nk.title
		} else if len(pairs) > 0 {
			title = pairs[0].title
			for _, pair := range pairs {
				if strings.EqualFold(pair.locale, defaultLocale) {
					title = pair.title
					break
				}
			}
		}
		slugField := nullable.NewNullNullable[coreapi.ContentSlug]()
		if r.slug != nil {
			slugField = nullable.NewNullableWithValue(coreapi.ContentSlug(*r.slug))
		}
		docItems = append(docItems, coreapi.TrashedDocumentItem{
			DocumentId:              r.id,
			SpaceId:                 r.space,
			ProjectId:               r.project,
			Slug:                    slugField,
			Title:                   coreapi.Name(title),
			ParentNodeId:            nullable.NewNullNullable[coreapi.NullableId](),
			DeletedFromParentNodeId: nullableIDOf(r.deletedFromParent),
			VariantCount:            len(locales),
			Locales:                 locales,
			DeletedAt:               *r.deletedAt,
			DeletedBy:               *r.deletedBy,
			DeletedByName:           deletedByName,
			Etag:                    etag,
			Authorization: coreapi.AuthorizationContext{
				PrincipalId:    s.principal,
				OrganizationId: p.OrganizationId,
				ProjectId:      r.project,
				SpaceId:        nullable.NewNullableWithValue(r.space),
				Role:           coreapi.AuthorizationContextRole(r.role()),
			},
		})
	}

	arows, err := s.tx.Query(s.ctx, selectDocument+`
 WHERE d.space_id=$1 AND d.deleted_at IS NULL
   AND EXISTS(SELECT 1 FROM document_variants dv WHERE dv.document_id=d.id AND dv.deleted_at IS NOT NULL)
 ORDER BY d.id COLLATE "C" ASC`, spaceID, s.principal)
	if err != nil {
		return nil, err
	}
	var docsWithDeletedVariants []documentRow
	for arows.Next() {
		r, e := scanDocument(arows)
		if e != nil {
			arows.Close()
			return nil, e
		}
		if slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
			docsWithDeletedVariants = append(docsWithDeletedVariants, r)
		}
	}
	if err = arows.Err(); err != nil {
		arows.Close()
		return nil, err
	}
	arows.Close()

	placements, err := s.loadSpaceTreePlacements(spaceID, p.OrganizationId, defaultLocale)
	if err != nil {
		return nil, err
	}
	docCache := map[string]map[string]projectedTreePlacement{spaceID: placements}
	reps, err := s.documentRepresentationsWithPlacements(docsWithDeletedVariants, p.OrganizationId, docCache)
	if err != nil {
		return nil, err
	}

	variantItems := []coreapi.TrashedDocumentVariantItem{}
	for idx, r := range docsWithDeletedVariants {
		rep := reps[idx]
		docETag := documentETag(rep, r.version)
		docTitle := string(r.id)
		if len(rep.Variants) > 0 {
			title, _, _ := selectDocumentDisplayTitle(rep.Variants, defaultLocale, nil)
			docTitle = string(title)
		}
		if rep.DeletedVariants == nil {
			continue
		}
		for _, tv := range *rep.DeletedVariants {
			variantItems = append(variantItems, coreapi.TrashedDocumentVariantItem{
				DocumentId:    r.id,
				SpaceId:       r.space,
				ProjectId:     r.project,
				DocumentTitle: coreapi.Name(docTitle),
				Locale:        tv.Locale,
				Title:         tv.Title,
				DeletedAt:     tv.DeletedAt,
				DeletedBy:     tv.DeletedBy,
				DeletedByName: tv.DeletedByName,
				Etag:          docETag,
			})
		}
	}

	// Keep variantItems sorted by deletedAt DESC, documentId, locale for deterministic UI display.
	slices.SortStableFunc(variantItems, func(a, b coreapi.TrashedDocumentVariantItem) int {
		if !a.DeletedAt.Equal(b.DeletedAt) {
			if a.DeletedAt.After(b.DeletedAt) {
				return -1
			}
			return 1
		}
		if a.DocumentId != b.DocumentId {
			return strings.Compare(a.DocumentId, b.DocumentId)
		}
		return strings.Compare(string(a.Locale), string(b.Locale))
	})

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.SpaceTrashList{
			SpaceId:   spaceID,
			ProjectId: project,
			Documents: docItems,
			Variants:  variantItems,
		},
	}, nil
}

func (s *projectSession) emptySpaceTrash(spaceID string) (*projectResponse, error) {
	// Every purged Document deletes its role grants (generation trigger).
	scope, reject, err := s.openProjectThrough(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN spaces s ON s.project_id=p.id WHERE s.id=$1`,
		spaceID,
		"/spaceId",
		AccessACLProjectWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	p := scope.Project
	project := p.ProjectId
	sp, reject, err := scope.OpenSpace(spaceID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !canManageSpaceTree(sp.role) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}

	skippedCount := 0
	purgedDocs := []string{}
	drows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.space_id=$1 AND d.deleted_at IS NOT NULL ORDER BY d.id COLLATE "C" ASC FOR UPDATE OF d`, spaceID, s.principal)
	if err != nil {
		return nil, err
	}
	for drows.Next() {
		r, e := scanDocument(drows)
		if e != nil {
			drows.Close()
			return nil, e
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
			skippedCount++
			continue
		}
		purgedDocs = append(purgedDocs, r.id)
	}
	if err = drows.Err(); err != nil {
		drows.Close()
		return nil, err
	}
	drows.Close()

	if len(purgedDocs) > 0 {
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation', 'document-purge', true)`); err != nil {
			return nil, err
		}
		for _, docID := range purgedDocs {
			if err = s.purgeTrashedDocumentRows(docID); err != nil {
				return nil, err
			}
		}
		if err = s.cancelDocumentAIJobs(project, purgedDocs); err != nil {
			return nil, err
		}
	}

	type variantTarget struct {
		docID  string
		locale string
	}
	purgedVariants := []variantTarget{}
	arows, err := s.tx.Query(s.ctx, selectDocument+`
 WHERE d.space_id=$1 AND d.deleted_at IS NULL
   AND EXISTS(SELECT 1 FROM document_variants dv WHERE dv.document_id=d.id AND dv.deleted_at IS NOT NULL)
 ORDER BY d.id COLLATE "C" ASC FOR UPDATE OF d`, spaceID, s.principal)
	if err != nil {
		return nil, err
	}
	var candidateDocs []documentRow
	for arows.Next() {
		r, e := scanDocument(arows)
		if e != nil {
			arows.Close()
			return nil, e
		}
		candidateDocs = append(candidateDocs, r)
	}
	if err = arows.Err(); err != nil {
		arows.Close()
		return nil, err
	}
	arows.Close()

	for _, r := range candidateDocs {
		lrows, err := s.tx.Query(s.ctx, `SELECT locale FROM document_variants WHERE document_id=$1 AND deleted_at IS NOT NULL ORDER BY locale COLLATE "C" ASC FOR UPDATE`, r.id)
		if err != nil {
			return nil, err
		}
		locales, err := pgx.CollectRows(lrows, pgx.RowTo[string])
		if err != nil {
			return nil, err
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
			skippedCount += len(locales)
			continue
		}
		for _, loc := range locales {
			purgedVariants = append(purgedVariants, variantTarget{docID: r.id, locale: loc})
		}
	}

	if len(purgedVariants) > 0 {
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation', 'document-variant-purge', true)`); err != nil {
			return nil, err
		}
		touchedDocs := map[string]bool{}
		for _, tv := range purgedVariants {
			if err = s.purgeTrashedDocumentVariantRows(tv.docID, tv.locale); err != nil {
				return nil, err
			}
			touchedDocs[tv.docID] = true
			if err = s.cancelVariantAIJobs(project, tv.docID, tv.locale); err != nil {
				return nil, err
			}
		}
		for docID := range touchedDocs {
			if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, docID, randomSecretToken()); err != nil {
				return nil, err
			}
		}
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.EmptySpaceTrashResult{
			SpaceId:         spaceID,
			PurgedDocuments: len(purgedDocs),
			PurgedVariants:  len(purgedVariants),
			SkippedCount:    skippedCount,
		},
	}, nil
}
