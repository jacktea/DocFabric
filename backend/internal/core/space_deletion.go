package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

func (a *API) GetSpaceDeletePreflight(ctx context.Context, r coreapi.GetSpaceDeletePreflightRequestObject) (coreapi.GetSpaceDeletePreflightResponseObject, error) {
	return a.projectOperation(ctx, "space-delete-preflight", r.SpaceId, r)
}

func (a *API) DeleteSpace(ctx context.Context, r coreapi.DeleteSpaceRequestObject) (coreapi.DeleteSpaceResponseObject, error) {
	return a.projectOperation(ctx, "space-delete", r.SpaceId, r)
}

func parseDeleteSpaceBody(body map[string]json.RawMessage) (force bool, reject *projectResponse) {
	if len(body) == 0 {
		return false, invalid("/confirm")
	}
	hasConfirm := false
	for key, raw := range body {
		switch key {
		case "confirm":
			hasConfirm = true
			confirmed, rej := parseStrictBool(raw, "/confirm")
			if rej != nil {
				return false, rej
			}
			if !confirmed {
				return false, invalid("/confirm")
			}
		case "force":
			var rej *projectResponse
			force, rej = parseStrictBool(raw, "/force")
			if rej != nil {
				return false, rej
			}
		default:
			return false, invalid("/" + key)
		}
	}
	if !hasConfirm {
		return false, invalid("/confirm")
	}
	return force, nil
}

func (s *projectSession) activeSpaceSiteBindings(projectID, spaceID string, spaceDocSet map[string]bool, projectRole string) ([]coreapi.SiteDeletionBinding, bool, error) {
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
				srcSpace, hasSpace := src.SpaceId.Get()
				if hasSpace != nil || string(srcSpace) != spaceID {
					continue
				}
				switch src.Kind {
				case "space":
					if !canUnbind {
						canForce = false
					}
					bindings = append(bindings, coreapi.SiteDeletionBinding{
						SiteId:      st.id,
						SiteName:    st.name,
						BindingKind: coreapi.SiteDeletionBindingKind("site_source_space"),
						NodeId:      nullable.NewNullNullable[coreapi.NullableId](),
						DocumentId:  nullable.NewNullNullable[coreapi.NullableId](),
						Route:       nullable.NewNullNullable[string](),
						CanUnbind:   canUnbind,
					})
				case "subtree":
					rootNode, hasRoot := src.RootNodeId.Get()
					if hasRoot != nil {
						continue
					}
					if !canUnbind {
						canForce = false
					}
					bindings = append(bindings, coreapi.SiteDeletionBinding{
						SiteId:      st.id,
						SiteName:    st.name,
						BindingKind: coreapi.SiteDeletionBindingKind("site_source_subtree"),
						NodeId:      nullable.NewNullableWithValue(rootNode),
						DocumentId:  nullable.NewNullNullable[coreapi.NullableId](),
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
						if docID, err := node.DocumentId.Get(); err == nil && spaceDocSet[string(docID)] {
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
						if errSp == nil && errRoot == nil && string(spID) == spaceID {
							if !canUnbind {
								canForce = false
							}
							bindings = append(bindings, coreapi.SiteDeletionBinding{
								SiteId:      st.id,
								SiteName:    st.name,
								BindingKind: coreapi.SiteDeletionBindingKind("site_navigation_subtree"),
								NodeId:      nullable.NewNullableWithValue(rootID),
								DocumentId:  nullable.NewNullNullable[coreapi.NullableId](),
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

// pruneNavigationForSpaceUnbind removes every subtree node referencing spaceID
// and every page node pointing to any Document in spaceDocSet, floating any
// surviving child nodes to the removed node's level.
func pruneNavigationForSpaceUnbind(nodes []coreapi.SiteNavigationNode, spaceID string, spaceDocSet map[string]bool) ([]coreapi.SiteNavigationNode, bool) {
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
			prunedChildren, childChanged = pruneNavigationForSpaceUnbind(children, spaceID, spaceDocSet)
			if childChanged {
				changed = true
			}
		} else if hasChildren {
			prunedChildren = []coreapi.SiteNavigationNode{}
		}

		removeSelf := false
		switch node.Kind {
		case "page":
			if docID, err := node.DocumentId.Get(); err == nil && spaceDocSet[string(docID)] {
				removeSelf = true
			}
		case "subtree":
			if spID, errSp := node.SpaceId.Get(); errSp == nil && string(spID) == spaceID {
				removeSelf = true
			}
		}

		if removeSelf {
			changed = true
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

func (s *projectSession) forceUnbindSpaceSites(projectID, spaceID string, spaceDocSet map[string]bool) ([]coreapi.Id, error) {
	srows, err := s.tx.Query(s.ctx, `SELECT id FROM sites WHERE project_id=$1 AND lifecycle='active' ORDER BY id COLLATE "C" ASC FOR UPDATE`, projectID)
	if err != nil {
		return nil, err
	}
	var siteIDs []string
	for srows.Next() {
		var id string
		if err = srows.Scan(&id); err != nil {
			srows.Close()
			return nil, err
		}
		siteIDs = append(siteIDs, id)
	}
	if err = srows.Err(); err != nil {
		srows.Close()
		return nil, err
	}
	srows.Close()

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
				if src.Kind == "space" || src.Kind == "subtree" {
					srcSpace, hasSpace := src.SpaceId.Get()
					if hasSpace == nil && string(srcSpace) == spaceID {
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
			prunedNav, navChanged := pruneNavigationForSpaceUnbind(nav, spaceID, spaceDocSet)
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

func (s *projectSession) collectSpaceDocumentIDs(spaceID string, lockForUpdate bool) (allIDs []string, activeCount, trashedCount int, err error) {
	query := `SELECT id, deleted_at IS NOT NULL FROM documents WHERE space_id=$1 ORDER BY id COLLATE "C" ASC`
	if lockForUpdate {
		query += ` FOR UPDATE`
	}
	rows, err := s.tx.Query(s.ctx, query, spaceID)
	if err != nil {
		return nil, 0, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var trashed bool
		if err = rows.Scan(&id, &trashed); err != nil {
			return nil, 0, 0, err
		}
		allIDs = append(allIDs, id)
		if trashed {
			trashedCount++
		} else {
			activeCount++
		}
	}
	return allIDs, activeCount, trashedCount, rows.Err()
}

func (s *projectSession) getSpaceDeletePreflight(spaceID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThrough(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN spaces s ON s.project_id=p.id WHERE s.id=$1`,
		spaceID,
		"/spaceId",
		AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	p := scope.Project
	if _, reject, err = scope.OpenSpace(spaceID, false); reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}

	allDocIDs, activeCount, trashedCount, err := s.collectSpaceDocumentIDs(spaceID, false)
	if err != nil {
		return nil, err
	}
	var folderCount int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM space_nodes WHERE space_id=$1 AND kind='folder'`, spaceID).Scan(&folderCount); err != nil {
		return nil, err
	}

	spaceDocSet := make(map[string]bool, len(allDocIDs))
	for _, id := range allDocIDs {
		spaceDocSet[id] = true
	}
	refCount, err := s.countReferencingDocuments(p.ProjectId, spaceDocSet)
	if err != nil {
		return nil, err
	}
	bindings, canForce, err := s.activeSpaceSiteBindings(p.ProjectId, spaceID, spaceDocSet, string(p.Authorization.Role))
	if err != nil {
		return nil, err
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.SpaceDeletePreflight{
			SpaceId:                  spaceID,
			DocumentCount:            activeCount,
			TrashedDocumentCount:     trashedCount,
			FolderCount:              folderCount,
			ReferencingDocumentCount: refCount,
			ActiveSiteBindings:       bindings,
			CanForceUnbindSites:      canForce,
		},
	}, nil
}

func (s *projectSession) deleteSpace(spaceID string) (*projectResponse, error) {
	// Deleting space_role_grants, space_team_role_grants and document_role_grants
	// fires permission_generation triggers, so acquire Organization FOR UPDATE
	// and Project FOR UPDATE upfront (AccessACLProjectWrite).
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
	sp, reject, err := scope.OpenSpace(spaceID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	// Deleting an archived Space is allowed; only an archived parent Project blocks.
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	currentETag := spaceETag(spaceOf(sp, p.OrganizationId, s.principal), sp.version)
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	force, reject := parseDeleteSpaceBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}

	allDocIDs, _, _, err := s.collectSpaceDocumentIDs(spaceID, true)
	if err != nil {
		return nil, err
	}
	var folderCount int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM space_nodes WHERE space_id=$1 AND kind='folder'`, spaceID).Scan(&folderCount); err != nil {
		return nil, err
	}
	spaceDocSet := make(map[string]bool, len(allDocIDs))
	for _, id := range allDocIDs {
		spaceDocSet[id] = true
	}

	bindings, canForce, err := s.activeSpaceSiteBindings(p.ProjectId, spaceID, spaceDocSet, string(p.Authorization.Role))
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
		unboundSites, err = s.forceUnbindSpaceSites(p.ProjectId, spaceID, spaceDocSet)
		if err != nil {
			return nil, err
		}
	}

	// 1. Cancel queued/running AI jobs for documents in this Space.
	cancelledAiJobs := 0
	if len(allDocIDs) > 0 {
		tag, err := s.tx.Exec(s.ctx, `UPDATE ai_jobs
 SET status='cancelled', error_code='CONTENT_DELETED', error_message='Target space deleted', updated_at=clock_timestamp()
 WHERE project_id=$1 AND target_kind IN ('document','document_variant') AND target_id = ANY($2) AND status IN ('queued','running')`,
			p.ProjectId, allDocIDs)
		if err != nil {
			return nil, err
		}
		cancelledAiJobs = int(tag.RowsAffected())
	}

	// 2. Stage object cleanup tombstones for Space transfer artifacts and remove transfer job rows.
	type transferRow struct {
		id, status, key string
	}
	trows, err := s.tx.Query(s.ctx, `SELECT id, status, COALESCE(artifact_storage_key,'')
 FROM document_transfer_jobs
 WHERE space_id=$1
 ORDER BY id COLLATE "C" ASC
 FOR UPDATE`, spaceID)
	if err != nil {
		return nil, err
	}
	var transfers []transferRow
	for trows.Next() {
		var tr transferRow
		if err = trows.Scan(&tr.id, &tr.status, &tr.key); err != nil {
			trows.Close()
			return nil, err
		}
		transfers = append(transfers, tr)
	}
	if err = trows.Err(); err != nil {
		trows.Close()
		return nil, err
	}
	trows.Close()

	cancelledTransferJobs := 0
	for _, tr := range transfers {
		if tr.status == "queued" || tr.status == "running" {
			cancelledTransferJobs++
		}
		if tr.key != "" {
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO public.object_cleanup_tombstones (object_key, source_kind, source_id, available_at)
 VALUES ($1, 'transfer', $2, clock_timestamp())
 ON CONFLICT (object_key) DO NOTHING`, tr.key, tr.id); err != nil {
				return nil, err
			}
		}
	}
	if len(transfers) > 0 {
		if _, err = s.tx.Exec(s.ctx, `DELETE FROM document_transfer_jobs WHERE space_id=$1`, spaceID); err != nil {
			return nil, err
		}
	}

	// 3. Permit immutability triggers to physically delete revisions and editorial decisions.
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`); err != nil {
		return nil, err
	}
	var deletedAt time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&deletedAt); err != nil {
		return nil, err
	}
	if len(allDocIDs) > 0 {
		if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET deleted_at=$2, deleted_by=$3 WHERE space_id=$1 AND deleted_at IS NULL`,
			spaceID, deletedAt, s.principal); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants SET editorial_state='draft', review_revision=NULL, approved_revision=NULL WHERE document_id = ANY($1)`,
			allDocIDs); err != nil {
			return nil, err
		}
		docQueries := []string{
			`DELETE FROM revision_list_snapshots WHERE document_id = ANY($1)`,
			`DELETE FROM revision_action_requests WHERE document_id = ANY($1)`,
			`DELETE FROM document_variant_create_requests WHERE document_id = ANY($1)`,
			`DELETE FROM document_editorial_decisions WHERE document_id = ANY($1)`,
			`DELETE FROM document_working_copies WHERE document_id = ANY($1)`,
			`DELETE FROM document_revisions WHERE document_id = ANY($1)`,
			`DELETE FROM document_variants WHERE document_id = ANY($1)`,
			`DELETE FROM document_duplicate_requests WHERE document_id = ANY($1) OR created_document_id = ANY($1)`,
			`DELETE FROM document_role_grants WHERE document_id = ANY($1)`,
		}
		for _, q := range docQueries {
			if _, err = s.tx.Exec(s.ctx, q, allDocIDs); err != nil {
				return nil, err
			}
		}
		if _, err = s.tx.Exec(s.ctx, `DELETE FROM admin_chunk_projection_queue WHERE project_id=$1 AND entity_kind='document' AND entity_id = ANY($2)`,
			p.ProjectId, allDocIDs); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `DELETE FROM document_create_requests WHERE space_id=$1 OR document_id = ANY($2)`,
			spaceID, allDocIDs); err != nil {
			return nil, err
		}
	} else {
		if _, err = s.tx.Exec(s.ctx, `DELETE FROM document_create_requests WHERE space_id=$1`, spaceID); err != nil {
			return nil, err
		}
	}

	// 4. Delete space_nodes bottom-up so self-FK (space_id, parent_node_id) is satisfied.
	for {
		tag, err := s.tx.Exec(s.ctx, `DELETE FROM space_nodes
 WHERE space_id=$1
   AND id NOT IN (
     SELECT parent_node_id FROM space_nodes WHERE space_id=$1 AND parent_node_id IS NOT NULL
   )`, spaceID)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			break
		}
	}

	// 5. Delete documents while spaces row still exists so z_core_change resolves project_id.
	if len(allDocIDs) > 0 {
		if _, err = s.tx.Exec(s.ctx, `DELETE FROM documents WHERE space_id=$1`, spaceID); err != nil {
			return nil, err
		}
	}

	// 6. Delete remaining space-owned rows while spaces row still exists for z_core_change.
	spaceQueries := []string{
		`DELETE FROM space_folder_create_requests WHERE space_id=$1`,
		`DELETE FROM space_create_requests WHERE space_id=$1`,
		`DELETE FROM space_role_grants WHERE space_id=$1`,
		`DELETE FROM space_team_role_grants WHERE space_id=$1`,
		`DELETE FROM spaces WHERE id=$1`,
	}
	for _, q := range spaceQueries {
		if _, err = s.tx.Exec(s.ctx, q, spaceID); err != nil {
			return nil, err
		}
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DeleteSpaceResult{
			SpaceId:                   spaceID,
			DeletedDocumentCount:      len(allDocIDs),
			DeletedFolderCount:        folderCount,
			UnboundSiteIds:            unboundSites,
			CancelledTransferJobCount: cancelledTransferJobs,
			CancelledAiJobCount:       cancelledAiJobs,
			DeletedAt:                 deletedAt,
		},
	}, nil
}
