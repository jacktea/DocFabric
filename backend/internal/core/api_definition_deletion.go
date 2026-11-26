package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const maxApiDefinitionSlug = 63

func (a *API) ListProjectApiDefinitionTrash(ctx context.Context, r coreapi.ListProjectApiDefinitionTrashRequestObject) (coreapi.ListProjectApiDefinitionTrashResponseObject, error) {
	return a.projectOperation(ctx, "project-api-definition-trash-list", r.ProjectId, 0)
}

func (a *API) EmptyProjectApiDefinitionTrash(ctx context.Context, r coreapi.EmptyProjectApiDefinitionTrashRequestObject) (coreapi.EmptyProjectApiDefinitionTrashResponseObject, error) {
	return a.projectOperation(ctx, "project-api-definition-trash-empty", r.ProjectId, 0)
}

func (a *API) GetApiDefinitionDeletePreflight(ctx context.Context, r coreapi.GetApiDefinitionDeletePreflightRequestObject) (coreapi.GetApiDefinitionDeletePreflightResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-delete-preflight", r.ApiDefinitionId, 0)
}

func (a *API) RestoreApiDefinition(ctx context.Context, r coreapi.RestoreApiDefinitionRequestObject) (coreapi.RestoreApiDefinitionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-restore", r.ApiDefinitionId, 0)
}

func (a *API) PurgeApiDefinition(ctx context.Context, r coreapi.PurgeApiDefinitionRequestObject) (coreapi.PurgeApiDefinitionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-purge", r.ApiDefinitionId, 0)
}

type apiDefinitionRow struct {
	id, project, slug, name, lifecycle, version string
	revisionCount                               int
	deletedAt                                   *time.Time
	deletedBy                                   *string
}

func (s *projectSession) loadApiDefinitionRowIncludingTrashed(id string, lock bool) (apiDefinitionRow, error) {
	q := `SELECT d.id, d.project_id, d.slug, d.name, d.lifecycle, d.metadata_version,
 (SELECT count(*) FROM api_definition_revisions r WHERE r.api_definition_id=d.id),
 d.deleted_at, d.deleted_by
 FROM api_definitions d WHERE d.id=$1`
	if lock {
		q += ` FOR UPDATE OF d`
	}
	var row apiDefinitionRow
	err := s.tx.QueryRow(s.ctx, q, id).Scan(
		&row.id, &row.project, &row.slug, &row.name, &row.lifecycle, &row.version,
		&row.revisionCount, &row.deletedAt, &row.deletedBy,
	)
	return row, err
}

func (s *projectSession) authorizeApiDefinitionIncludingTrashed(id string, allowTrashed, write bool) (coreapi.Project, apiDefinitionRow, *projectResponse, error) {
	var p coreapi.Project
	var row apiDefinitionRow
	if !idPattern.MatchString(id) {
		return p, row, invalid("/apiDefinitionId"), nil
	}
	row, err := s.loadApiDefinitionRowIncludingTrashed(id, write)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return p, row, nil, err
	}
	if !allowTrashed && row.deletedAt != nil {
		return p, row, problem("NOT_FOUND"), nil
	}
	p, _, reject, err := s.loadProject(row.project, write)
	if reject != nil || err != nil {
		return p, row, reject, err
	}
	if !apiDefinitionAction(string(p.Authorization.Role), "edit") {
		return p, row, problem("FORBIDDEN"), nil
	}
	return p, row, nil, nil
}

func trashedApiDefinitionETag(row apiDefinitionRow, organization, principal, role string) string {
	deletedAt := ""
	if row.deletedAt != nil {
		deletedAt = row.deletedAt.UTC().Format(time.RFC3339Nano)
	}
	raw := strings.Join([]string{
		row.id,
		row.project,
		row.slug,
		row.lifecycle,
		row.version,
		deletedAt,
		stringOrEmpty(row.deletedBy),
		strconv.Itoa(row.revisionCount),
		organization,
		principal,
		role,
	}, "|")
	return `"` + digest(raw) + `"`
}

func (s *projectSession) countReferencingApiDocuments(projectID, apiID string) (int, error) {
	rows, err := s.tx.Query(s.ctx, selectDocument+" WHERE d.project_id=$1 AND d.deleted_at IS NULL ORDER BY d.id COLLATE \"C\" ASC", projectID, s.principal)
	if err != nil {
		return 0, err
	}
	readable := map[string]bool{}
	for rows.Next() {
		doc, e := scanDocument(rows)
		if e != nil {
			rows.Close()
			return 0, e
		}
		if slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("read")) {
			readable[doc.id] = true
		}
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()
	if len(readable) == 0 {
		return 0, nil
	}

	brows, err := s.tx.Query(s.ctx, `SELECT w.document_id, w.body
  FROM document_working_copies w
  JOIN document_variants v USING(document_id,locale)
  JOIN documents d ON d.id=v.document_id
 WHERE d.project_id=$1 AND d.deleted_at IS NULL AND v.deleted_at IS NULL`, projectID)
	if err != nil {
		return 0, err
	}
	defer brows.Close()
	referencing := map[string]bool{}
	for brows.Next() {
		var docID string
		var raw []byte
		if err = brows.Scan(&docID, &raw); err != nil {
			return 0, err
		}
		if !readable[docID] || referencing[docID] {
			continue
		}
		var body any
		if json.Unmarshal(raw, &body) != nil {
			continue
		}
		for _, ref := range kdocHealthRefs(body) {
			if ref.referenceType == coreapi.HealthReferenceTypeApiReference && ref.targetID == apiID {
				referencing[docID] = true
				break
			}
		}
	}
	if err = brows.Err(); err != nil {
		return 0, err
	}
	return len(referencing), nil
}

func (s *projectSession) activeApiSiteBindings(projectID, apiID, projectRole string) ([]coreapi.SiteDeletionBinding, bool, error) {
	type activeSite struct {
		id, owner, name string
	}
	srows, err := s.tx.Query(s.ctx, `SELECT id, owner_user_id, COALESCE(draft->>'name', id)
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

	bindings := []coreapi.SiteDeletionBinding{}
	canForce := true
	for _, st := range sites {
		var rawSources []byte
		if err = s.tx.QueryRow(s.ctx, `SELECT sources FROM site_sources WHERE site_id=$1`, st.id).Scan(&rawSources); err == nil {
			var sources []coreapi.SiteSource
			if err = json.Unmarshal(rawSources, &sources); err != nil {
				return nil, false, err
			}
			for _, src := range sources {
				if src.Kind != "api_definition" {
					continue
				}
				srcApiID, hasApi := sourceApiDefinitionID(&src)
				if !hasApi || srcApiID != apiID {
					continue
				}
				canUnbind := projectRole == "administrator" || st.owner == s.principal
				if !canUnbind {
					canForce = false
				}
				bindings = append(bindings, coreapi.SiteDeletionBinding{
					SiteId:      st.id,
					SiteName:    st.name,
					BindingKind: coreapi.SiteDeletionBindingKind("site_source_api_definition"),
					NodeId:      nullable.NewNullNullable[coreapi.NullableId](),
					DocumentId:  nullable.NewNullNullable[coreapi.NullableId](),
					Route:       nullable.NewNullNullable[string](),
					CanUnbind:   canUnbind,
				})
				break
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, false, err
		}
	}
	return bindings, canForce, nil
}

func (s *projectSession) forceUnbindApiSites(projectID, apiID string) ([]coreapi.Id, error) {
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
		var rawSources []byte
		var metaVer string
		if err = s.tx.QueryRow(s.ctx, `SELECT sources, metadata_version FROM site_sources WHERE site_id=$1 FOR UPDATE`, siteID).Scan(&rawSources, &metaVer); err == nil {
			var sources []coreapi.SiteSource
			if err = json.Unmarshal(rawSources, &sources); err != nil {
				return nil, err
			}
			kept := make([]coreapi.SiteSource, 0, len(sources))
			changed := false
			for _, src := range sources {
				if src.Kind == "api_definition" {
					if srcApiID, hasApi := sourceApiDefinitionID(&src); hasApi && srcApiID == apiID {
						changed = true
						continue
					}
				}
				kept = append(kept, src)
			}
			if changed {
				newSourcesBytes, err := json.Marshal(kept)
				if err != nil {
					return nil, err
				}
				if _, err = s.tx.Exec(s.ctx, `UPDATE site_sources SET sources=$2, metadata_version=$3 WHERE site_id=$1`,
					siteID, newSourcesBytes, randomSecretToken()); err != nil {
					return nil, err
				}
				if _, err = s.tx.Exec(s.ctx, `UPDATE sites SET metadata_version=$2 WHERE id=$1`, siteID, randomSecretToken()); err != nil {
					return nil, err
				}
				unbound = append(unbound, siteID)
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	return unbound, nil
}

func (s *projectSession) getApiDefinitionDeletePreflight(id string) (*projectResponse, error) {
	p, row, reject, err := s.authorizeApiDefinitionIncludingTrashed(id, false, false)
	if reject != nil || err != nil {
		return reject, err
	}
	refCount, err := s.countReferencingApiDocuments(p.ProjectId, id)
	if err != nil {
		return nil, err
	}
	bindings, canForce, err := s.activeApiSiteBindings(p.ProjectId, id, string(p.Authorization.Role))
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.ApiDefinitionDeletePreflight{
			ApiDefinitionId:          id,
			RevisionCount:            row.revisionCount,
			ReferencingDocumentCount: refCount,
			ActiveSiteBindings:       bindings,
			CanForceUnbindSites:      canForce,
		},
	}, nil
}

func (s *projectSession) deleteApiDefinition(id string, _ coreapi.Project) (*projectResponse, error) {
	p, row, reject, err := s.authorizeApiDefinitionIncludingTrashed(id, true, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if row.deletedAt != nil {
		currentETag = trashedApiDefinitionETag(row, p.OrganizationId, s.principal, string(p.Authorization.Role))
	} else {
		rep, ver, err := s.apiDefinitionRepresentation(id, p)
		if err != nil {
			return nil, err
		}
		currentETag = apiDefinitionETag(rep, ver)
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	for k := range body {
		if k != "force" {
			return invalid(""), nil
		}
	}
	force := false
	if raw, has := body["force"]; has {
		force, reject = parseStrictBool(raw, "/force")
		if reject != nil {
			return reject, nil
		}
	}
	if row.deletedAt != nil {
		return problem("ALREADY_IN_TRASH"), nil
	}

	bindings, canForce, err := s.activeApiSiteBindings(p.ProjectId, id, string(p.Authorization.Role))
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
		unboundSites, err = s.forceUnbindApiSites(p.ProjectId, id)
		if err != nil {
			return nil, err
		}
	}

	var deletedAt time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&deletedAt); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE api_definitions
 SET deleted_at=$2, deleted_by=$3, metadata_version=$4, updated_at=now()
 WHERE id=$1`, id, deletedAt, s.principal, randomSecretToken()); err != nil {
		return nil, err
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DeleteApiDefinitionResult{
			ApiDefinitionId: id,
			UnboundSiteIds:  unboundSites,
			DeletedAt:       deletedAt,
		},
	}, nil
}

func (s *projectSession) allocateRestoredApiSlug(projectID, oldSlug string) (string, error) {
	rows, err := s.tx.Query(s.ctx, `SELECT slug FROM api_definitions WHERE project_id=$1 AND deleted_at IS NULL`, projectID)
	if err != nil {
		return "", err
	}
	values, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	used := make(map[string]bool, len(values))
	for _, v := range values {
		used[v] = true
	}
	if !used[oldSlug] && apiDefinitionSlugPattern.MatchString(oldSlug) {
		return oldSlug, nil
	}
	for i := 1; ; i++ {
		suffix := "-restored"
		if i > 1 {
			suffix = fmt.Sprintf("-restored-%d", i)
		}
		base := truncateSlug(oldSlug, maxApiDefinitionSlug-len(suffix))
		if base == "" {
			base = "api"
		}
		candidate := base + suffix
		if !used[candidate] && apiDefinitionSlugPattern.MatchString(candidate) {
			return candidate, nil
		}
	}
}

func (s *projectSession) restoreApiDefinition(id string) (*projectResponse, error) {
	p, row, reject, err := s.authorizeApiDefinitionIncludingTrashed(id, true, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if row.deletedAt != nil {
		currentETag = trashedApiDefinitionETag(row, p.OrganizationId, s.principal, string(p.Authorization.Role))
	} else {
		rep, ver, err := s.apiDefinitionRepresentation(id, p)
		if err != nil {
			return nil, err
		}
		currentETag = apiDefinitionETag(rep, ver)
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if row.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	var slugTaken bool
	if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM api_definitions WHERE project_id=$1 AND slug=$2 AND deleted_at IS NULL)`,
		p.ProjectId, row.slug).Scan(&slugTaken); err != nil {
		return nil, err
	}
	restoredSlug := row.slug
	slugReallocated := false
	if slugTaken {
		restoredSlug, err = s.allocateRestoredApiSlug(p.ProjectId, row.slug)
		if err != nil {
			return nil, err
		}
		slugReallocated = true
	}

	if _, err = s.tx.Exec(s.ctx, `UPDATE api_definitions
 SET deleted_at=NULL, deleted_by=NULL, slug=$2, metadata_version=$3, updated_at=now()
 WHERE id=$1`, id, restoredSlug, randomSecretToken()); err != nil {
		return nil, err
	}

	n, ver, err := s.apiDefinitionRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	etag := apiDefinitionETag(n, ver)
	n.SlugReallocated = &slugReallocated
	return &projectResponse{status: http.StatusOK, body: n, etag: etag}, nil
}

func (s *projectSession) purgeTrashedApiDefinitionRows(projectID, id string) error {
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM api_definition_revision_list_snapshots WHERE api_definition_id=$1`, id); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM api_definition_list_snapshots
 WHERE split_part(api_definition_scope,'|',2)=$1
   AND items @> jsonb_build_array(jsonb_build_object('apiDefinitionId',$2::text))`, projectID, id); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM api_definition_requests WHERE project_id=$1 AND scope=$2`, projectID, id); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM api_definition_revisions WHERE api_definition_id=$1`, id); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM api_definitions WHERE id=$1`, id); err != nil {
		return err
	}
	return nil
}

func (s *projectSession) purgeApiDefinition(id string) (*projectResponse, error) {
	p, row, reject, err := s.authorizeApiDefinitionIncludingTrashed(id, true, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if row.deletedAt != nil {
		currentETag = trashedApiDefinitionETag(row, p.OrganizationId, s.principal, string(p.Authorization.Role))
	} else {
		rep, ver, err := s.apiDefinitionRepresentation(id, p)
		if err != nil {
			return nil, err
		}
		currentETag = apiDefinitionETag(rep, ver)
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}
	if row.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	if err = s.purgeTrashedApiDefinitionRows(p.ProjectId, id); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

func (s *projectSession) listProjectApiDefinitionTrash(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	role := string(p.Authorization.Role)
	if !apiDefinitionAction(role, "read") {
		return problem("FORBIDDEN"), nil
	}

	rows, err := s.tx.Query(s.ctx, `SELECT d.id, d.project_id, d.slug, d.name, d.lifecycle, d.metadata_version,
 (SELECT count(*) FROM api_definition_revisions r WHERE r.api_definition_id=d.id),
 d.deleted_at, d.deleted_by
 FROM api_definitions d
 WHERE d.project_id=$1 AND d.deleted_at IS NOT NULL
 ORDER BY d.deleted_at DESC, d.id COLLATE "C" ASC`, projectID)
	if err != nil {
		return nil, err
	}
	var trashedRows []apiDefinitionRow
	for rows.Next() {
		var row apiDefinitionRow
		if e := rows.Scan(
			&row.id, &row.project, &row.slug, &row.name, &row.lifecycle, &row.version,
			&row.revisionCount, &row.deletedAt, &row.deletedBy,
		); e != nil {
			rows.Close()
			return nil, e
		}
		trashedRows = append(trashedRows, row)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	items := make([]coreapi.TrashedApiDefinitionItem, 0, len(trashedRows))
	for _, row := range trashedRows {
		deletedBy := stringOrEmpty(row.deletedBy)
		deletedByName, err := s.userDisplayName(p.OrganizationId, deletedBy)
		if err != nil {
			return nil, err
		}
		slugNullable := nullable.NewNullNullable[coreapi.ApiDefinitionSlug]()
		if row.slug != "" {
			slugNullable = nullable.NewNullableWithValue(coreapi.ApiDefinitionSlug(row.slug))
		}
		items = append(items, coreapi.TrashedApiDefinitionItem{
			ApiDefinitionId: row.id,
			ProjectId:       row.project,
			Name:            coreapi.Name(row.name),
			Slug:            slugNullable,
			Lifecycle:       coreapi.ApiDefinitionLifecycle(row.lifecycle),
			RevisionCount:   row.revisionCount,
			DeletedAt:       *row.deletedAt,
			DeletedBy:       deletedBy,
			DeletedByName:   deletedByName,
			Etag:            trashedApiDefinitionETag(row, p.OrganizationId, s.principal, role),
			Authorization:   p.Authorization,
		})
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.ProjectApiDefinitionTrashList{
			ProjectId: projectID,
			Items:     items,
		},
	}, nil
}

func (s *projectSession) emptyProjectApiDefinitionTrash(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !apiDefinitionAction(string(p.Authorization.Role), "edit") {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}

	rows, err := s.tx.Query(s.ctx, `SELECT id FROM api_definitions WHERE project_id=$1 AND deleted_at IS NOT NULL ORDER BY id COLLATE "C" ASC FOR UPDATE`, projectID)
	if err != nil {
		return nil, err
	}
	purgedIDs, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}

	if len(purgedIDs) > 0 {
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation', 'api-definition-purge', true)`); err != nil {
			return nil, err
		}
		for _, id := range purgedIDs {
			if err = s.purgeTrashedApiDefinitionRows(projectID, id); err != nil {
				return nil, err
			}
		}
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.EmptyProjectApiDefinitionTrashResult{
			ProjectId:   projectID,
			PurgedCount: len(purgedIDs),
		},
	}, nil
}
