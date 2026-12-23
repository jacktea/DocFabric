package core

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/oapi-codegen/nullable"
)

// AdminSearchInput carries transport-free query parameters for Admin project
// search shared by REST searchProject and MCP search_admin.
type AdminSearchInput struct {
	ProjectID      string
	Q              string
	SpaceID        *string
	Kind           *coreapi.SearchProjectParamsKind
	CategoryID     *coreapi.Id
	EditorialState *coreapi.SearchProjectParamsEditorialState
	Locale         *coreapi.Locale
	Offset         int
	Limit          int
	Operation      string
}

func validateAdminSearchInput(in AdminSearchInput) *DomainError {
	if !idPattern.MatchString(in.ProjectID) {
		return domainInvalid("/projectId")
	}
	if in.Offset < 0 {
		return domainInvalid("/offset")
	}
	if in.Limit < 1 || in.Limit > 100 {
		return domainInvalid("/limit")
	}
	if in.Kind != nil && !in.Kind.Valid() {
		return domainInvalid("/kind")
	}
	if in.CategoryID != nil {
		if !idPattern.MatchString(string(*in.CategoryID)) {
			return domainInvalid("/categoryId")
		}
		if in.Kind != nil && string(*in.Kind) != "faq" {
			return domainInvalid("/categoryId")
		}
		if in.SpaceID != nil && in.Kind == nil {
			return domainInvalid("/categoryId")
		}
	}
	if in.Kind != nil && string(*in.Kind) == "api_contract" {
		if in.SpaceID != nil {
			return domainInvalid("/spaceId")
		}
		if in.CategoryID != nil {
			return domainInvalid("/categoryId")
		}
		if in.Locale != nil {
			return domainInvalid("/locale")
		}
		if in.EditorialState != nil {
			return domainInvalid("/editorialState")
		}
	}
	if in.SpaceID != nil && !idPattern.MatchString(*in.SpaceID) {
		return domainInvalid("/spaceId")
	}
	if in.Kind != nil && string(*in.Kind) == "faq" && in.SpaceID != nil {
		return domainInvalid("/spaceId")
	}
	if in.EditorialState != nil && !in.EditorialState.Valid() {
		return domainInvalid("/editorialState")
	}
	if in.Locale != nil && !localePattern.MatchString(string(*in.Locale)) {
		return domainInvalid("/locale")
	}
	return nil
}

func loadOrgAISettingsTx(ctx context.Context, tx pgx.Tx, orgID string, write bool) (orgAISettingsRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var r orgAISettingsRow
	var updatedAt time.Time
	err := tx.QueryRow(ctx, `
		SELECT enabled, chat_config, chat_api_key_encrypted,
		       embedding_config, embedding_api_key_encrypted,
		       vision_config, vision_api_key_encrypted,
		       metadata_version, updated_at
		FROM organization_ai_settings
		WHERE organization_id = $1`+lock, orgID).Scan(
		&r.enabled, &r.chatRaw, &r.chatKeyEnc,
		&r.embedRaw, &r.embedKeyEnc,
		&r.visionRaw, &r.visionKeyEnc,
		&r.version, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return orgAISettingsRow{
			chatRaw:   []byte("{}"),
			embedRaw:  []byte("{}"),
			visionRaw: []byte("{}"),
			version:   "empty",
		}, nil
	}
	if err != nil {
		return r, err
	}
	r.exists = true
	return r, nil
}

func loadProjectAISettingsTx(ctx context.Context, tx pgx.Tx, projectID, orgID string, write bool) (projectAISettingsRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var row projectAISettingsRow
	err := tx.QueryRow(ctx, `SELECT COALESCE((SELECT enabled FROM organization_ai_settings WHERE organization_id = $1), false)`, orgID).Scan(&row.orgAiEnabled)
	if err != nil {
		return row, err
	}
	var updatedAt time.Time
	err = tx.QueryRow(ctx, `
		SELECT authoring_enabled, knowledge_assistant_enabled, metadata_version, updated_at
		FROM project_ai_settings
		WHERE project_id = $1`+lock, projectID).Scan(
		&row.authoringEnabled, &row.knowledgeAssistantEnabled, &row.version, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		row.version = "empty"
		return row, nil
	}
	if err != nil {
		return row, err
	}
	return row, nil
}

func recordSearchMetricWith(ctx context.Context, metrics search.MetricWriter, metric search.SearchMetric) {
	if metrics == nil || strings.TrimSpace(metric.QueryText) == "" {
		return
	}
	writeCtx, cancel := context.WithTimeout(ctx, searchMetricWriteTimeout)
	defer cancel()
	if err := metrics.InsertSearchMetric(writeCtx, metric); err != nil {
		slog.Default().Warn("search metric not recorded; search response unaffected",
			"surface", metric.Surface, "error", err.Error())
	}
}

func resolveAdminSearchScopeDomain(
	ctx context.Context,
	tx pgx.Tx,
	projectID, userID, userRole, targetSingleSpace string,
	categoryID *coreapi.Id,
	kind *coreapi.SearchProjectParamsKind,
	locale, editorialState string,
) (adminSearchScope, *DomainError, error) {
	scope := adminSearchScope{targetSingleSpace: targetSingleSpace}

	if userRole == "administrator" {
		if targetSingleSpace != "" {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM spaces WHERE id=$1 AND project_id=$2)`, targetSingleSpace, projectID).Scan(&exists); err != nil {
				return scope, nil, err
			}
			if !exists {
				return scope, domainProblem("NOT_FOUND"), nil
			}
			scope.allowedSpaces = []string{targetSingleSpace}
		}
	} else {
		rows, err := tx.Query(ctx, `SELECT s.id FROM spaces s WHERE s.project_id=$1
  AND (s.permission_mode = 'inherit'
    OR EXISTS(SELECT 1 FROM space_role_grants g WHERE g.space_id=s.id AND g.user_id=$2)
    OR EXISTS(SELECT 1 FROM space_team_role_grants g JOIN team_memberships tm ON tm.team_id=g.team_id
      WHERE g.space_id=s.id AND tm.user_id=$2))`,
			projectID, userID)
		if err != nil {
			return scope, nil, err
		}
		defer rows.Close()

		spaceSet := make(map[string]bool)
		for rows.Next() {
			var sid string
			if err := rows.Scan(&sid); err != nil {
				return scope, nil, err
			}
			spaceSet[sid] = true
			scope.allowedSpaces = append(scope.allowedSpaces, sid)
		}
		if rows.Err() != nil {
			return scope, nil, rows.Err()
		}

		if targetSingleSpace != "" {
			if !spaceSet[targetSingleSpace] {
				return scope, domainProblem("NOT_FOUND"), nil
			}
			scope.allowedSpaces = []string{targetSingleSpace}
		} else if len(scope.allowedSpaces) == 0 {
			if kind != nil {
				switch string(*kind) {
				case "document", "snippet":
					scope.provablyEmpty = true
					return scope, nil, nil
				case "faq":
					var hasFaq bool
					if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM faqs WHERE project_id=$1 AND deleted_at IS NULL)`, projectID).Scan(&hasFaq); err != nil {
						return scope, nil, err
					}
					if !hasFaq {
						scope.provablyEmpty = true
						return scope, nil, nil
					}
				case "api_contract":
					var hasApi bool
					if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM api_definitions WHERE project_id=$1 AND deleted_at IS NULL)`, projectID).Scan(&hasApi); err != nil {
						return scope, nil, err
					}
					if !hasApi {
						scope.provablyEmpty = true
						return scope, nil, nil
					}
				}
			} else {
				var hasProjectContent bool
				if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM faqs WHERE project_id=$1 AND deleted_at IS NULL)
  OR EXISTS(SELECT 1 FROM api_definitions WHERE project_id=$1 AND deleted_at IS NULL)`, projectID).Scan(&hasProjectContent); err != nil {
					return scope, nil, err
				}
				if !hasProjectContent {
					scope.provablyEmpty = true
					return scope, nil, nil
				}
			}
		}
	}

	if userRole != "administrator" {
		rows, err := tx.Query(ctx, `SELECT d.id FROM documents d WHERE d.project_id=$1 AND d.deleted_at IS NULL AND d.permission_mode='custom'
  AND NOT EXISTS(SELECT 1 FROM document_role_grants g WHERE g.document_id=d.id AND g.user_id=$2)`,
			projectID, userID)
		if err != nil {
			return scope, nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var docID string
			if err := rows.Scan(&docID); err != nil {
				return scope, nil, err
			}
			scope.forbiddenDocIDs = append(scope.forbiddenDocIDs, docID)
		}
		if rows.Err() != nil {
			return scope, nil, rows.Err()
		}
	}

	baseClause := fmt.Sprintf("projectId = %q", projectID)
	sharedClauses := []string{baseClause}
	if locale != "" {
		sharedClauses = append(sharedClauses, fmt.Sprintf("locale = %q", locale))
	}
	if editorialState != "" {
		sharedClauses = append(sharedClauses, fmt.Sprintf("editorialState = %q", editorialState))
	}

	faqClause := "kind = \"faq\""
	if categoryID != nil {
		faqClause += fmt.Sprintf(" AND faqCategoryIds = %q", string(*categoryID))
	}
	apiClause := "kind = \"api_contract\""

	documentClause := "kind = \"document\""
	visibleDocuments := userRole == "administrator" || len(scope.allowedSpaces) > 0
	if targetSingleSpace != "" {
		documentClause += fmt.Sprintf(" AND spaceId = %q", targetSingleSpace)
	} else if userRole != "administrator" && len(scope.allowedSpaces) > 0 {
		escaped := make([]string, len(scope.allowedSpaces))
		for i, id := range scope.allowedSpaces {
			escaped[i] = fmt.Sprintf("%q", id)
		}
		documentClause += fmt.Sprintf(" AND spaceId IN [%s]", strings.Join(escaped, ", "))
	}
	if len(scope.forbiddenDocIDs) > 0 {
		inline := scope.forbiddenDocIDs
		if len(inline) > maxInlineNotInIDs {
			inline = inline[:maxInlineNotInIDs]
			scope.postFilterDocIDs = scope.forbiddenDocIDs[maxInlineNotInIDs:]
		}
		escaped := make([]string, len(inline))
		for i, id := range inline {
			escaped[i] = fmt.Sprintf("%q", id)
		}
		documentClause += fmt.Sprintf(" AND documentId NOT IN [%s]", strings.Join(escaped, ", "))
	}

	var scopeClause string
	switch {
	case kind != nil && string(*kind) == "faq":
		scopeClause = faqClause
	case kind != nil && string(*kind) == "api_contract":
		scopeClause = apiClause
	case kind != nil && string(*kind) == "document":
		if visibleDocuments {
			scopeClause = documentClause
		}
	case kind != nil:
		scopeClause = fmt.Sprintf("kind = %q", string(*kind))
	case targetSingleSpace != "" || categoryID != nil:
		if categoryID != nil {
			scopeClause = faqClause
		} else {
			scopeClause = documentClause
		}
	default:
		parts := []string{faqClause, apiClause}
		if visibleDocuments {
			parts = append(parts, documentClause)
		}
		scopeClause = "(" + strings.Join(parts, ") OR (") + ")"
	}
	filterClauses := append(sharedClauses, "("+scopeClause+")")
	scope.filter = strings.Join(filterClauses, " AND ")
	return scope, nil, nil
}

// SearchAdmin runs two-phase admin project search:
// Phase 1 (short read tx): authenticates caller, locks Project FOR SHARE,
// trims permission scope, reads AI embedding settings, then commits the read tx cleanly.
// Phase 2 (off-tx): runs hybrid chunk search or BM25 Meilisearch + metadata hydration.
func (rt *DomainRuntime) SearchAdmin(ctx context.Context, auth CallerAuth, in AdminSearchInput) (coreapi.ProjectSearchResult, error) {
	var zero coreapi.ProjectSearchResult
	if rt == nil || rt.db == nil {
		return zero, ErrNotImplemented
	}
	if dErr := validateAdminSearchInput(in); dErr != nil {
		return zero, dErr
	}
	op := in.Operation
	if op == "" {
		op = "project-search"
	}

	var targetSingleSpace, localeStr, editorialStateStr string
	if in.SpaceID != nil {
		targetSingleSpace = *in.SpaceID
	}
	if in.Locale != nil {
		localeStr = string(*in.Locale)
	}
	if in.EditorialState != nil {
		editorialStateStr = string(*in.EditorialState)
	}
	qStr := strings.TrimSpace(in.Q)

	type readPlan struct {
		orgID     string
		userID    string
		scope     adminSearchScope
		orgRow    orgAISettingsRow
		projRow   projectAISettingsRow
		hasAIConf bool
	}

	plan, err := runDomainRead(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (readPlan, error) {
		var out readPlan
		proj, err := d.OpenProject(in.ProjectID, false)
		if err != nil {
			return out, err
		}
		userRole := string(proj.Project.Authorization.Role)
		if userRole == "" {
			return out, domainProblem("NOT_FOUND")
		}
		out.orgID = proj.Project.OrganizationId
		out.userID = d.Principal().UserID

		scope, dErr, err := resolveAdminSearchScopeDomain(d.Context(), d.Tx(), in.ProjectID, out.userID, userRole, targetSingleSpace, in.CategoryID, in.Kind, localeStr, editorialStateStr)
		if err != nil {
			return out, err
		}
		if dErr != nil {
			return out, dErr
		}
		out.scope = scope
		if !scope.provablyEmpty && qStr != "" && (in.Kind == nil || string(*in.Kind) != "snippet") {
			if _, spErr := d.Tx().Exec(d.Context(), "SAVEPOINT search_ai_conf"); spErr == nil {
				orgRow, orgErr := loadOrgAISettingsTx(d.Context(), d.Tx(), out.orgID, false)
				projRow, projErr := loadProjectAISettingsTx(d.Context(), d.Tx(), in.ProjectID, out.orgID, false)
				if orgErr == nil && projErr == nil {
					_, _ = d.Tx().Exec(d.Context(), "RELEASE SAVEPOINT search_ai_conf")
					out.orgRow = orgRow
					out.projRow = projRow
					out.hasAIConf = true
				} else {
					_, _ = d.Tx().Exec(d.Context(), "ROLLBACK TO SAVEPOINT search_ai_conf")
				}
			}
		}
		return out, nil
	})
	if err != nil {
		return zero, err
	}

	modeKeywordFallback := coreapi.KeywordFallback
	if plan.scope.provablyEmpty {
		recordSearchMetricWith(ctx, rt.metrics, search.SearchMetric{
			Surface:              search.MetricSurfaceAdmin,
			ProjectID:            in.ProjectID,
			QueryText:            qStr,
			LocaleFilter:         optionalMetricFilter(in.Locale),
			KindFilter:           optionalMetricFilter(in.Kind),
			EditorialStateFilter: optionalMetricFilter(in.EditorialState),
			SpaceFilter:          targetSingleSpace,
			ResultTotal:          0,
		})
		return coreapi.ProjectSearchResult{
			Items:      []coreapi.ProjectSearchHit{},
			Total:      0,
			Offset:     in.Offset,
			Limit:      in.Limit,
			SearchMode: &modeKeywordFallback,
			Facets: coreapi.ProjectSearchFacets{
				Kinds:           map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0},
				EditorialStates: map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0},
				Locales:         map[string]int{},
				Spaces:          map[string]int{},
			},
		}, nil
	}

	if rt.search == nil {
		return zero, domainProblem("SEARCH_UNAVAILABLE")
	}

	if qStr != "" && (in.Kind == nil || string(*in.Kind) != "snippet") {
		if chunkClient, ok := rt.search.(ChunkSearchClient); ok && plan.hasAIConf && plan.orgRow.enabled && plan.projRow.knowledgeAssistantEnabled && rt.resolveOrgEmbedding != nil && rt.embedQuery != nil {
			if embCfg, embOK := rt.resolveOrgEmbedding(plan.orgRow); embOK {
				projCopy := in.ProjectID
				actorCopy := plan.userID
				if vec, vecOK := rt.embedQuery(ctx, plan.orgID, &projCopy, nil, &actorCopy, nil, "search_embedding", embCfg, qStr); vecOK {
					hybridRes, handled, hErr := rt.runHybridSearchAdmin(ctx, chunkClient, in, plan.scope, qStr, embCfg, vec, targetSingleSpace)
					if hErr != nil {
						return zero, hErr
					}
					if handled {
						return hybridRes, nil
					}
				}
			}
		}
	}

	var searchResult *search.AdminSearchResult
	if len(plan.scope.postFilterDocIDs) > 0 {
		searchResult, err = collectFilteredAdminBM25(ctx, rt.search, qStr, plan.scope.filter, plan.scope.postFilterDocIDs, in.Offset, in.Limit)
		if err != nil {
			return zero, domainProblem("SEARCH_UNAVAILABLE")
		}
	} else {
		queryParams := search.SearchQueryParams{
			Q:                     qStr,
			Filter:                plan.scope.filter,
			Offset:                in.Offset,
			Limit:                 in.Limit,
			Facets:                []string{"kind", "editorialState", "locale", "spaceId"},
			AttributesToHighlight: []string{"title", "bodyText"},
			AttributesToCrop:      []string{"bodyText"},
			CropLength:            160,
		}
		searchResult, err = rt.search.SearchAdmin(ctx, queryParams)
		if err != nil {
			return zero, domainProblem("SEARCH_UNAVAILABLE")
		}
	}

	spaceNames, apiNames, categoryNames := map[string]string{}, map[string]string{}, map[string]string{}
	spaceIDSet, apiIDSet, categoryIDSet := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, hit := range searchResult.Hits {
		if hit.SpaceID != "" {
			spaceIDSet[hit.SpaceID] = true
		}
		if hit.APIDefinitionID != "" {
			apiIDSet[hit.APIDefinitionID] = true
		}
		for _, cid := range hit.FaqCategoryIDs {
			if cid != "" {
				categoryIDSet[cid] = true
			}
		}
	}
	if err = loadAdminSearchMetadataNames(ctx, rt.db, in.ProjectID, spaceIDSet, apiIDSet, categoryIDSet, spaceNames, apiNames, categoryNames); err != nil {
		return zero, err
	}

	items := buildAdminBM25SearchHits(searchResult.Hits, spaceNames, apiNames, categoryNames)
	kindsMap := map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0}
	if m, ok := searchResult.FacetDistribution["kind"]; ok {
		for k, v := range m {
			kindsMap[k] = v
		}
	}
	editorialStatesMap := map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0}
	if m, ok := searchResult.FacetDistribution["editorialState"]; ok {
		for k, v := range m {
			editorialStatesMap[k] = v
		}
	}
	localesMap := map[string]int{}
	if m, ok := searchResult.FacetDistribution["locale"]; ok {
		for k, v := range m {
			localesMap[k] = v
		}
	}
	spacesMap := map[string]int{}
	if m, ok := searchResult.FacetDistribution["spaceId"]; ok {
		for k, v := range m {
			spacesMap[k] = v
		}
	}

	total := searchResult.TotalHits
	if total == 0 && searchResult.EstimatedTotalHits > 0 {
		total = searchResult.EstimatedTotalHits
	}
	if total < len(items) {
		total = len(items)
	}
	if len(plan.scope.postFilterDocIDs) > 0 && searchResult.TotalHits > 0 {
		total = searchResult.TotalHits
	} else if len(plan.scope.postFilterDocIDs) > 0 {
		total = len(items)
		kindsMap = map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0}
		editorialStatesMap = map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0}
		localesMap = map[string]int{}
		spacesMap = map[string]int{}
		for _, hit := range items {
			kindsMap[string(hit.Kind)]++
			if hit.EditorialState != nil {
				editorialStatesMap[string(*hit.EditorialState)]++
			}
			if hit.Locale != nil {
				localesMap[string(*hit.Locale)]++
			}
			if hit.SpaceId != nil {
				spacesMap[string(*hit.SpaceId)]++
			}
		}
	}

	result := coreapi.ProjectSearchResult{
		Items:      items,
		Total:      total,
		Offset:     in.Offset,
		Limit:      in.Limit,
		SearchMode: &modeKeywordFallback,
		Facets: coreapi.ProjectSearchFacets{
			Kinds:           kindsMap,
			EditorialStates: editorialStatesMap,
			Locales:         localesMap,
			Spaces:          spacesMap,
		},
	}
	recordSearchMetricWith(ctx, rt.metrics, search.SearchMetric{
		Surface:              search.MetricSurfaceAdmin,
		ProjectID:            in.ProjectID,
		QueryText:            qStr,
		LocaleFilter:         optionalMetricFilter(in.Locale),
		KindFilter:           optionalMetricFilter(in.Kind),
		EditorialStateFilter: optionalMetricFilter(in.EditorialState),
		SpaceFilter:          targetSingleSpace,
		ResultTotal:          total,
	})
	return result, nil
}

func (rt *DomainRuntime) runHybridSearchAdmin(
	ctx context.Context,
	chunkClient ChunkSearchClient,
	in AdminSearchInput,
	scope adminSearchScope,
	qStr string,
	embCfg resolvedOrgEmbedding,
	vec []float32,
	targetSingleSpace string,
) (coreapi.ProjectSearchResult, bool, error) {
	var zero coreapi.ProjectSearchResult
	forbiddenDocSet := make(map[string]bool, len(scope.postFilterDocIDs))
	for _, id := range scope.postFilterDocIDs {
		forbiddenDocSet[id] = true
	}
	chunkFilter := scope.filter + fmt.Sprintf(" AND embeddingModelKey = %q", embCfg.ModelKey)
	excludeForbidden := func(h search.HybridChunkHit) bool {
		if h.Kind != "document" || len(forbiddenDocSet) == 0 {
			return false
		}
		if forbiddenDocSet[h.EntityID] {
			return true
		}
		return h.DocumentID != nil && forbiddenDocSet[*h.DocumentID]
	}
	hits, hasMoreChunks, err := collectHybridRecallFiltered(ctx, chunkClient.SearchAdminChunks, search.HybridChunkQueryParams{
		Q:                     qStr,
		Filter:                chunkFilter,
		Embedder:              embCfg.Embedder,
		Vector:                vec,
		SemanticRatio:         0.7,
		AttributesToHighlight: []string{"title", "bodyText"},
		AttributesToCrop:      []string{"bodyText"},
		CropLength:            160,
	}, hybridRecallWindow(in.Offset, in.Limit), excludeForbidden)
	if err != nil {
		return zero, false, nil
	}
	modeHybrid := coreapi.Hybrid
	if len(hits) == 0 {
		hasChunks, hcErr := chunkClient.HasAdminChunks(ctx, in.ProjectID, embCfg.ModelKey)
		if hcErr != nil || !hasChunks {
			return zero, false, nil
		}
		recordSearchMetricWith(ctx, rt.metrics, search.SearchMetric{
			Surface:              search.MetricSurfaceAdmin,
			ProjectID:            in.ProjectID,
			QueryText:            qStr,
			LocaleFilter:         optionalMetricFilter(in.Locale),
			KindFilter:           optionalMetricFilter(in.Kind),
			EditorialStateFilter: optionalMetricFilter(in.EditorialState),
			SpaceFilter:          targetSingleSpace,
			ResultTotal:          0,
		})
		return coreapi.ProjectSearchResult{
			Items:      []coreapi.ProjectSearchHit{},
			Total:      0,
			Offset:     in.Offset,
			Limit:      in.Limit,
			SearchMode: &modeHybrid,
			Facets: coreapi.ProjectSearchFacets{
				Kinds:           map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0},
				EditorialStates: map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0},
				Locales:         map[string]int{},
				Spaces:          map[string]int{},
			},
		}, true, nil
	}

	type dedupKey struct{ kind, entityID, locale string }
	seen := make(map[dedupKey]bool, len(hits))
	dedupHits := make([]search.HybridChunkHit, 0, len(hits))
	docIDs, faqIDs, apiIDSet, spaceIDSet, categoryIDSet := map[string]bool{}, map[string]bool{}, map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, h := range hits {
		if h.Kind == "document" && h.DocumentID != nil && forbiddenDocSet[h.EntityID] {
			continue
		}
		k := dedupKey{h.Kind, h.EntityID, h.Locale}
		if seen[k] {
			continue
		}
		seen[k] = true
		dedupHits = append(dedupHits, h)
		switch h.Kind {
		case "document":
			docIDs[h.EntityID] = true
			if h.SpaceID != nil && *h.SpaceID != "" {
				spaceIDSet[*h.SpaceID] = true
			}
		case "faq":
			faqIDs[h.EntityID] = true
			for _, cid := range h.FaqCategoryIDs {
				if cid != "" {
					categoryIDSet[cid] = true
				}
			}
		case "api_contract":
			apiIDSet[h.EntityID] = true
		}
	}

	type docMeta struct {
		wcVersion   string
		approvedRev *int64
		reviewRev   *int64
		ownerUserID *string
	}
	docMetas := map[dedupKey]docMeta{}
	if len(docIDs) > 0 {
		ids := mapKeysSet(docIDs)
		rows, qErr := rt.db.Query(ctx, `
			SELECT d.id, v.locale, w.version, v.approved_revision, v.review_revision, d.owner_user_id
			FROM documents d
			JOIN document_variants v ON v.document_id = d.id
			JOIN document_working_copies w ON w.document_id = v.document_id AND w.locale = v.locale
			WHERE d.project_id = $1 AND d.deleted_at IS NULL AND v.deleted_at IS NULL AND d.id = ANY($2::text[])`,
			in.ProjectID, ids)
		if qErr != nil {
			return zero, false, qErr
		}
		for rows.Next() {
			var did, loc, wc string
			var appRev, revRev *int64
			var owner *string
			if sErr := rows.Scan(&did, &loc, &wc, &appRev, &revRev, &owner); sErr != nil {
				rows.Close()
				return zero, false, sErr
			}
			docMetas[dedupKey{"document", did, loc}] = docMeta{wc, appRev, revRev, owner}
		}
		if rows.Err() != nil {
			rows.Close()
			return zero, false, rows.Err()
		}
		rows.Close()
	}

	type faqMeta struct {
		wcVersion   string
		approvedRev *int64
		reviewRev   *int64
	}
	faqMetas := map[dedupKey]faqMeta{}
	if len(faqIDs) > 0 {
		ids := mapKeysSet(faqIDs)
		rows, qErr := rt.db.Query(ctx, `
			SELECT f.id, v.locale, w.version, v.approved_revision, v.review_revision
			FROM faqs f
			JOIN faq_variants v ON v.faq_id = f.id
			JOIN faq_working_copies w ON w.faq_id = v.faq_id AND w.locale = v.locale
			WHERE f.project_id = $1 AND f.deleted_at IS NULL AND v.deleted_at IS NULL AND f.id = ANY($2::text[])`,
			in.ProjectID, ids)
		if qErr != nil {
			return zero, false, qErr
		}
		for rows.Next() {
			var fid, loc, wc string
			var appRev, revRev *int64
			if sErr := rows.Scan(&fid, &loc, &wc, &appRev, &revRev); sErr != nil {
				rows.Close()
				return zero, false, sErr
			}
			faqMetas[dedupKey{"faq", fid, loc}] = faqMeta{wc, appRev, revRev}
		}
		if rows.Err() != nil {
			rows.Close()
			return zero, false, rows.Err()
		}
		rows.Close()
	}

	type apiMeta struct {
		rev             *int64
		apiVersion      *string
		openapiVersion  *string
		validationState *string
	}
	apiMetas := map[string]apiMeta{}
	if len(apiIDSet) > 0 {
		ids := mapKeysSet(apiIDSet)
		rows, qErr := rt.db.Query(ctx, `
			SELECT d.id, r.revision_no, r.api_version, r.openapi_version, (r.validation->>'state')
			FROM api_definitions d
			LEFT JOIN LATERAL (
				SELECT revision_no, api_version, openapi_version, validation
				FROM api_definition_revisions
				WHERE api_definition_id = d.id
				ORDER BY revision_no DESC
				LIMIT 1
			) r ON true
			WHERE d.project_id = $1 AND d.deleted_at IS NULL AND d.id = ANY($2::text[])`,
			in.ProjectID, ids)
		if qErr != nil {
			return zero, false, qErr
		}
		for rows.Next() {
			var aid string
			var m apiMeta
			if sErr := rows.Scan(&aid, &m.rev, &m.apiVersion, &m.openapiVersion, &m.validationState); sErr != nil {
				rows.Close()
				return zero, false, sErr
			}
			apiMetas[aid] = m
		}
		if rows.Err() != nil {
			rows.Close()
			return zero, false, rows.Err()
		}
		rows.Close()
	}

	spaceNames, apiNames, categoryNames := map[string]string{}, map[string]string{}, map[string]string{}
	if err := loadAdminSearchMetadataNames(ctx, rt.db, in.ProjectID, spaceIDSet, apiIDSet, categoryIDSet, spaceNames, apiNames, categoryNames); err != nil {
		return zero, false, err
	}

	kindsMap := map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0}
	editorialStatesMap := map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0}
	localesMap := map[string]int{}
	spacesMap := map[string]int{}
	allItems := make([]coreapi.ProjectSearchHit, 0, len(dedupHits))

	for _, h := range dedupHits {
		highTitle := h.Title
		highBody := ""
		bodySnippet := truncateSnippetRunes(h.BodyText, 160)
		if h.Formatted != nil {
			if h.Formatted.Title != "" {
				highTitle = h.Formatted.Title
			}
			if h.Formatted.BodyText != "" {
				highBody = h.Formatted.BodyText
				bodySnippet = h.Formatted.BodyText
			}
		}
		var blockID *coreapi.Id
		if h.StartBlockID != nil && *h.StartBlockID != "" {
			bid := coreapi.Id(*h.StartBlockID)
			blockID = &bid
		}
		var headingPath *[]string
		if len(h.HeadingPath) > 0 {
			hp := append([]string(nil), h.HeadingPath...)
			headingPath = &hp
		}
		updatedAt := parseSearchUpdatedAt(h.UpdatedAt)
		dk := dedupKey{h.Kind, h.EntityID, h.Locale}
		switch h.Kind {
		case "document":
			dm, exists := docMetas[dk]
			if !exists {
				continue
			}
			var spaceID *coreapi.Id
			var spaceName nullable.Nullable[string]
			if h.SpaceID != nil && *h.SpaceID != "" {
				sid := coreapi.Id(*h.SpaceID)
				spaceID = &sid
				if name, ok := spaceNames[*h.SpaceID]; ok && name != "" {
					spaceName = nullable.NewNullableWithValue(name)
				}
				spacesMap[*h.SpaceID]++
			}
			docID := coreapi.Id(h.EntityID)
			loc := coreapi.Locale(h.Locale)
			localesMap[h.Locale]++
			var edState *coreapi.ProjectSearchHitEditorialState
			if h.EditorialState != nil && *h.EditorialState != "" {
				v := coreapi.ProjectSearchHitEditorialState(*h.EditorialState)
				edState = &v
				editorialStatesMap[*h.EditorialState]++
			}
			var aud *coreapi.Audience
			if h.Audience != nil && *h.Audience != "" {
				v := coreapi.Audience(*h.Audience)
				aud = &v
			}
			appRev := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if dm.approvedRev != nil {
				appRev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*dm.approvedRev)))
			}
			revRev := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if dm.reviewRev != nil {
				revRev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*dm.reviewRev)))
			}
			owner := nullable.NewNullNullable[coreapi.NullableId]()
			if dm.ownerUserID != nil {
				owner = nullable.NewNullableWithValue(coreapi.NullableId(*dm.ownerUserID))
			}
			wcVer := dm.wcVersion
			kindsMap["document"]++
			allItems = append(allItems, coreapi.ProjectSearchHit{
				DocumentKey: search.DocumentKeyFormat(in.ProjectID, h.EntityID, h.Locale),
				IndexId:     search.IndexKeyFormat(in.ProjectID, h.EntityID, h.Locale),
				Kind:        coreapi.ProjectSearchHitKind("document"),
				ProjectId:   coreapi.Id(in.ProjectID),
				SpaceId:     spaceID, SpaceName: spaceName, DocumentId: &docID, Locale: &loc,
				EditorialState: edState, WorkingCopyVersion: &wcVer, ApprovedRevision: appRev, ReviewRevision: revRev,
				Audience: aud, OwnerUserId: owner, Title: h.Title, BodySnippet: bodySnippet,
				Highlights: coreapi.ProjectSearchHighlights{Title: highTitle, BodyText: highBody}, UpdatedAt: updatedAt,
				BlockId: blockID, HeadingPath: headingPath,
			})
		case "faq":
			fm, exists := faqMetas[dk]
			if !exists {
				continue
			}
			fid := coreapi.Id(h.EntityID)
			loc := coreapi.Locale(h.Locale)
			localesMap[h.Locale]++
			var edState *coreapi.ProjectSearchHitEditorialState
			if h.EditorialState != nil && *h.EditorialState != "" {
				v := coreapi.ProjectSearchHitEditorialState(*h.EditorialState)
				edState = &v
				editorialStatesMap[*h.EditorialState]++
			}
			var aud *coreapi.Audience
			if h.Audience != nil && *h.Audience != "" {
				v := coreapi.Audience(*h.Audience)
				aud = &v
			}
			ids := make([]coreapi.Id, len(h.FaqCategoryIDs))
			names := make([]string, len(h.FaqCategoryIDs))
			for i, category := range h.FaqCategoryIDs {
				ids[i] = coreapi.Id(category)
				if name, ok := categoryNames[category]; ok && name != "" {
					names[i] = name
				} else {
					names[i] = category
				}
			}
			appRev := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if fm.approvedRev != nil {
				appRev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*fm.approvedRev)))
			}
			revRev := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if fm.reviewRev != nil {
				revRev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*fm.reviewRev)))
			}
			owner := nullable.NewNullNullable[coreapi.NullableId]()
			wcVer := fm.wcVersion
			kindsMap["faq"]++
			allItems = append(allItems, coreapi.ProjectSearchHit{
				DocumentKey: search.AdminFaqDocumentKeyFormat(in.ProjectID, h.EntityID, h.Locale),
				IndexId:     search.AdminFaqIndexKeyFormat(in.ProjectID, h.EntityID, h.Locale),
				Kind:        coreapi.ProjectSearchHitKind("faq"),
				ProjectId:   coreapi.Id(in.ProjectID),
				FaqId:       &fid, FaqCategoryIds: &ids, FaqCategoryNames: &names, Locale: &loc,
				EditorialState: edState, WorkingCopyVersion: &wcVer, ApprovedRevision: appRev, ReviewRevision: revRev,
				Audience: aud, OwnerUserId: owner, Title: h.Title, BodySnippet: bodySnippet,
				Highlights: coreapi.ProjectSearchHighlights{Title: highTitle, BodyText: highBody}, UpdatedAt: updatedAt,
				BlockId: blockID, HeadingPath: headingPath,
			})
		case "api_contract":
			am, exists := apiMetas[h.EntityID]
			if !exists {
				continue
			}
			aid := coreapi.Id(h.EntityID)
			var apiDefName nullable.Nullable[string]
			if name, ok := apiNames[h.EntityID]; ok && name != "" {
				apiDefName = nullable.NewNullableWithValue(name)
			} else if h.Title != "" {
				apiDefName = nullable.NewNullableWithValue(h.Title)
			}
			defRev := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if am.rev != nil {
				defRev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*am.rev)))
			}
			var lifecycle *coreapi.ProjectSearchHitLifecycle
			if h.Lifecycle != nil && *h.Lifecycle != "" {
				v := coreapi.ProjectSearchHitLifecycle(*h.Lifecycle)
				lifecycle = &v
			}
			var valState *coreapi.ProjectSearchHitValidationState
			if am.validationState != nil && *am.validationState != "" {
				v := coreapi.ProjectSearchHitValidationState(*am.validationState)
				valState = &v
			}
			kindsMap["api_contract"]++
			allItems = append(allItems, coreapi.ProjectSearchHit{
				DocumentKey:     search.AdminAPIDocumentKeyFormat(in.ProjectID, h.EntityID),
				IndexId:         search.AdminAPIIndexKeyFormat(in.ProjectID, h.EntityID),
				Kind:            coreapi.ProjectSearchHitKind("api_contract"),
				ProjectId:       coreapi.Id(in.ProjectID),
				ApiDefinitionId: &aid, ApiDefinitionName: apiDefName, DefinitionRevision: defRev,
				ApiVersion: am.apiVersion, OpenapiVersion: am.openapiVersion, Lifecycle: lifecycle, ValidationState: valState,
				Title: h.Title, BodySnippet: bodySnippet,
				Highlights: coreapi.ProjectSearchHighlights{Title: highTitle, BodyText: highBody}, UpdatedAt: updatedAt,
				BlockId: blockID, HeadingPath: headingPath,
			})
		}
	}

	total := len(allItems)
	if hasMoreChunks && total == in.Offset+in.Limit {
		total = in.Offset + in.Limit + 1
	}
	paged := []coreapi.ProjectSearchHit{}
	if in.Offset < len(allItems) {
		end := min(in.Offset+in.Limit, len(allItems))
		paged = allItems[in.Offset:end]
	}

	recordSearchMetricWith(ctx, rt.metrics, search.SearchMetric{
		Surface:              search.MetricSurfaceAdmin,
		ProjectID:            in.ProjectID,
		QueryText:            qStr,
		LocaleFilter:         optionalMetricFilter(in.Locale),
		KindFilter:           optionalMetricFilter(in.Kind),
		EditorialStateFilter: optionalMetricFilter(in.EditorialState),
		SpaceFilter:          targetSingleSpace,
		ResultTotal:          total,
	})
	return coreapi.ProjectSearchResult{
		Items:      paged,
		Total:      total,
		Offset:     in.Offset,
		Limit:      in.Limit,
		SearchMode: &modeHybrid,
		Facets: coreapi.ProjectSearchFacets{
			Kinds:           kindsMap,
			EditorialStates: editorialStatesMap,
			Locales:         localesMap,
			Spaces:          spacesMap,
		},
	}, true, nil
}

func buildAdminBM25SearchHits(hits []search.AdminSearchResultHit, spaceNames, apiNames, categoryNames map[string]string) []coreapi.ProjectSearchHit {
	items := make([]coreapi.ProjectSearchHit, 0, len(hits))
	for _, hit := range hits {
		highTitle := hit.Title
		highBody := ""
		bodySnippet := truncateSnippetRunes(hit.BodyText, 160)
		if hit.Formatted != nil {
			if hit.Formatted.Title != "" {
				highTitle = hit.Formatted.Title
			}
			if hit.Formatted.BodyText != "" {
				highBody = hit.Formatted.BodyText
				bodySnippet = hit.Formatted.BodyText
			}
		}
		var approvedRev nullable.Nullable[coreapi.NullableRevisionNumber]
		if hit.ApprovedRevision != nil {
			approvedRev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*hit.ApprovedRevision)))
		} else {
			approvedRev = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		}
		var reviewRev nullable.Nullable[coreapi.NullableRevisionNumber]
		if hit.ReviewRevision != nil {
			reviewRev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*hit.ReviewRevision)))
		} else {
			reviewRev = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		}
		var ownerUser nullable.Nullable[coreapi.NullableId]
		if hit.OwnerUserID != nil {
			ownerUser = nullable.NewNullableWithValue(coreapi.NullableId(*hit.OwnerUserID))
		} else {
			ownerUser = nullable.NewNullNullable[coreapi.NullableId]()
		}
		updatedAt := parseSearchUpdatedAt(hit.UpdatedAt)
		var spaceID, documentID, faqID, apiDefinitionID *coreapi.Id
		var spaceName, apiDefinitionName nullable.Nullable[string]
		if hit.SpaceID != "" {
			id := coreapi.Id(hit.SpaceID)
			spaceID = &id
			if name, ok := spaceNames[hit.SpaceID]; ok && name != "" {
				spaceName = nullable.NewNullableWithValue(name)
			}
		}
		if hit.DocumentID != "" {
			id := coreapi.Id(hit.DocumentID)
			documentID = &id
		}
		if hit.APIDefinitionID != "" {
			id := coreapi.Id(hit.APIDefinitionID)
			apiDefinitionID = &id
			if name, ok := apiNames[hit.APIDefinitionID]; ok && name != "" {
				apiDefinitionName = nullable.NewNullableWithValue(name)
			} else if hit.Title != "" {
				apiDefinitionName = nullable.NewNullableWithValue(hit.Title)
			}
		}
		var faqCategoryIDs *[]coreapi.Id
		var faqCategoryNames *[]string
		if hit.Kind == "faq" {
			if hit.FaqID != "" {
				id := coreapi.Id(hit.FaqID)
				faqID = &id
			}
			ids := make([]coreapi.Id, len(hit.FaqCategoryIDs))
			names := make([]string, len(hit.FaqCategoryIDs))
			for i, category := range hit.FaqCategoryIDs {
				ids[i] = coreapi.Id(category)
				if name, ok := categoryNames[category]; ok && name != "" {
					names[i] = name
				} else {
					names[i] = category
				}
			}
			faqCategoryIDs = &ids
			faqCategoryNames = &names
		}
		var locale *coreapi.Locale
		var editorialState *coreapi.ProjectSearchHitEditorialState
		var workingCopyVersion *string
		var audience *coreapi.Audience
		var definitionRevision nullable.Nullable[coreapi.NullableRevisionNumber]
		var apiVersion, openapiVersion *string
		var lifecycle *coreapi.ProjectSearchHitLifecycle
		var validationState *coreapi.ProjectSearchHitValidationState
		if hit.Kind == "api_contract" {
			approvedRev = nullable.Nullable[coreapi.NullableRevisionNumber]{}
			reviewRev = nullable.Nullable[coreapi.NullableRevisionNumber]{}
			ownerUser = nullable.Nullable[coreapi.NullableId]{}
			definitionRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if hit.DefinitionRev != nil {
				definitionRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(int(*hit.DefinitionRev)))
			}
			apiVersion = hit.APIVersion
			openapiVersion = hit.OpenapiVersion
			if hit.APILifecycle != "" {
				value := coreapi.ProjectSearchHitLifecycle(hit.APILifecycle)
				lifecycle = &value
			}
			if hit.APIValidation != nil {
				value := coreapi.ProjectSearchHitValidationState(*hit.APIValidation)
				validationState = &value
			}
		} else {
			if hit.Locale != "" {
				value := coreapi.Locale(hit.Locale)
				locale = &value
			}
			if hit.EditorialState != "" {
				value := coreapi.ProjectSearchHitEditorialState(hit.EditorialState)
				editorialState = &value
			}
			if hit.WorkingCopyVersion != "" {
				value := hit.WorkingCopyVersion
				workingCopyVersion = &value
			}
			if hit.Audience != "" {
				value := coreapi.Audience(hit.Audience)
				audience = &value
			}
		}
		var documentKind *coreapi.DocumentKind
		var fileExtension, originalFilename, mediaType *string
		if hit.Kind == "document" && hit.DocumentKind != "" {
			dk := coreapi.DocumentKind(hit.DocumentKind)
			documentKind = &dk
			if hit.FileExtension != "" {
				v := hit.FileExtension
				fileExtension = &v
			}
			if hit.OriginalFilename != "" {
				v := hit.OriginalFilename
				originalFilename = &v
			}
			if hit.MediaType != "" {
				v := hit.MediaType
				mediaType = &v
			}
		}
		items = append(items, coreapi.ProjectSearchHit{
			IndexId: hit.IndexID, DocumentKey: hit.DocumentKey, Kind: coreapi.ProjectSearchHitKind(hit.Kind),
			DocumentKind: documentKind, FileExtension: fileExtension, OriginalFilename: originalFilename, MediaType: mediaType,
			ProjectId: coreapi.Id(hit.ProjectID), SpaceId: spaceID, SpaceName: spaceName,
			DocumentId: documentID, FaqId: faqID, FaqCategoryIds: faqCategoryIDs, FaqCategoryNames: faqCategoryNames,
			ApiDefinitionId: apiDefinitionID, ApiDefinitionName: apiDefinitionName, DefinitionRevision: definitionRevision,
			ApiVersion: apiVersion, OpenapiVersion: openapiVersion, Lifecycle: lifecycle, ValidationState: validationState,
			Locale: locale, EditorialState: editorialState, WorkingCopyVersion: workingCopyVersion,
			ApprovedRevision: approvedRev, ReviewRevision: reviewRev, Title: hit.Title, BodySnippet: bodySnippet,
			Audience: audience, OwnerUserId: ownerUser, UpdatedAt: updatedAt,
			Highlights: coreapi.ProjectSearchHighlights{Title: highTitle, BodyText: highBody},
		})
	}
	return items
}
