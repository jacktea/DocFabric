package core

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// truncateSnippetRunes truncates search snippets on UTF-8 rune boundaries so
// multibyte characters (e.g. Chinese) are never split into invalid sequences.
func truncateSnippetRunes(text string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if len(text) <= maxRunes {
		return text
	}
	runes := []rune(text)
	if len(runes) <= maxRunes {
		return text
	}
	return string(runes[:maxRunes]) + "..."
}

type adminSearchScope struct {
	allowedSpaces     []string
	targetSingleSpace string
	forbiddenDocIDs   []string
	// postFilterDocIDs carries the unreadable custom documents omitted from
	// the Meilisearch expression when the inline NOT IN list would grow past
	// maxInlineNotInIDs. Hits are dropped locally so no permission leaks.
	postFilterDocIDs []string
	provablyEmpty    bool
	filter           string
}

// maxInlineNotInIDs bounds the Meilisearch filter expression. Beyond it the
// remaining unreadable IDs are enforced by post-filtering returned hits.
const maxInlineNotInIDs = 200

func resolveAdminSearchScope(
	ctx context.Context,
	tx pgx.Tx,
	projectID, userID, userRole, targetSingleSpace string,
	categoryID *coreapi.Id,
	kind *coreapi.SearchProjectParamsKind,
	locale, editorialState string,
) (adminSearchScope, *projectResponse, error) {
	scope := adminSearchScope{targetSingleSpace: targetSingleSpace}

	if userRole == "administrator" {
		if targetSingleSpace != "" {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM spaces WHERE id=$1 AND project_id=$2)`, targetSingleSpace, projectID).Scan(&exists); err != nil {
				return scope, nil, err
			}
			if !exists {
				return scope, problem("NOT_FOUND"), nil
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
				return scope, problem("NOT_FOUND"), nil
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

func (a *API) searchProject(ctx context.Context, r coreapi.SearchProjectRequestObject) (coreapi.SearchProjectResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}

	// 1. Validate project ID shape
	if !idPattern.MatchString(r.ProjectId) {
		return problem("MALFORMED_REQUEST"), nil
	}

	// 2. Validate query parameters
	offset := 0
	if r.Params.Offset != nil {
		offset = *r.Params.Offset
		if offset < 0 {
			return invalid("/offset"), nil
		}
	}

	limit := 20
	if r.Params.Limit != nil {
		limit = *r.Params.Limit
		if limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}

	if r.Params.Kind != nil && !r.Params.Kind.Valid() {
		return invalid("/kind"), nil
	}

	// P5-T005: categoryId is a FAQ-only filter. An explicit Document/API/Snippet
	// kind can never be combined with it; an omitted kind restricts the answered
	// results to FAQs.
	if r.Params.CategoryId != nil {
		if !idPattern.MatchString(string(*r.Params.CategoryId)) {
			return invalid("/categoryId"), nil
		}
		if r.Params.Kind != nil && string(*r.Params.Kind) != "faq" {
			return invalid("/categoryId"), nil
		}
		if r.Params.SpaceId != nil && r.Params.Kind == nil {
			return invalid("/categoryId"), nil
		}
	}

	// P6-T007: an API definition is Project-owned and locale-neutral. It has
	// no Space, no FAQ category, no Locale and no editorial state machine, so
	// those filters are invalid combinations rather than silent zero answers.
	if r.Params.Kind != nil && string(*r.Params.Kind) == "api_contract" {
		if r.Params.SpaceId != nil {
			return invalid("/spaceId"), nil
		}
		if r.Params.CategoryId != nil {
			return invalid("/categoryId"), nil
		}
		if r.Params.Locale != nil {
			return invalid("/locale"), nil
		}
		if r.Params.EditorialState != nil {
			return invalid("/editorialState"), nil
		}
	}

	if r.Params.SpaceId != nil && !idPattern.MatchString(*r.Params.SpaceId) {
		return invalid("/spaceId"), nil
	}
	// P5-T005: a Project FAQ has no Space, so an explicit FAQ kind can never be
	// narrowed by a Space filter.
	if r.Params.Kind != nil && string(*r.Params.Kind) == "faq" && r.Params.SpaceId != nil {
		return invalid("/spaceId"), nil
	}

	if r.Params.Locale != nil && !localePattern.MatchString(*r.Params.Locale) {
		return invalid("/locale"), nil
	}

	if r.Params.EditorialState != nil && !r.Params.EditorialState.Valid() {
		return invalid("/editorialState"), nil
	}

	// The frozen rule-10 unit is a non-empty search term. A filter-only
	// browse is answered honestly but is not a search, so it is not recorded
	// and does not enter the zero-result-rate denominator (ADR-031).
	qStr := ""
	if r.Params.Q != nil {
		qStr = strings.TrimSpace(*r.Params.Q)
	}

	// 3. Extract transport context & resolve the shared credential principal.
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok || wire.request == nil {
		return problem("UNAUTHENTICATED"), nil
	}

	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	principal, reject, err := authenticateRequest(ctx, tx, wire.request)
	if reject != nil || err != nil {
		return reject, err
	}
	if principal.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}

	s := &projectSession{ctx: ctx, tx: tx, principal: principal.UserID, auth: principal, wire: wire, storage: a.storage, api: a}
	p, _, reject, err := s.loadProject(r.ProjectId, false)
	if reject != nil || err != nil {
		return reject, err
	}

	userRole := string(p.Authorization.Role)
	if userRole == "" {
		return problem("NOT_FOUND"), nil
	}

	var targetSingleSpace string
	if r.Params.SpaceId != nil {
		targetSingleSpace = *r.Params.SpaceId
	}
	var localeStr string
	if r.Params.Locale != nil {
		localeStr = string(*r.Params.Locale)
	}
	var editorialStateStr string
	if r.Params.EditorialState != nil {
		editorialStateStr = string(*r.Params.EditorialState)
	}

	modeKeywordFallback := coreapi.KeywordFallback
	emptyAuthorizedSearch := func() (*projectResponse, error) {
		a.recordSearchMetric(ctx, search.SearchMetric{
			Surface:              search.MetricSurfaceAdmin,
			ProjectID:            r.ProjectId,
			QueryText:            qStr,
			LocaleFilter:         optionalMetricFilter(r.Params.Locale),
			KindFilter:           optionalMetricFilter(r.Params.Kind),
			EditorialStateFilter: optionalMetricFilter(r.Params.EditorialState),
			SpaceFilter:          targetSingleSpace,
			ResultTotal:          0,
		})
		return &projectResponse{
			status: 200,
			body: coreapi.ProjectSearchResult{
				Items:      []coreapi.ProjectSearchHit{},
				Total:      0,
				Offset:     offset,
				Limit:      limit,
				SearchMode: &modeKeywordFallback,
				Facets: coreapi.ProjectSearchFacets{
					Kinds:           map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0},
					EditorialStates: map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0},
					Locales:         map[string]int{},
					Spaces:          map[string]int{},
				},
			},
		}, nil
	}

	// 4. Real-time permission trimming (ADR-030)
	scope, scopeReject, err := resolveAdminSearchScope(ctx, tx, r.ProjectId, principal.UserID, userRole, targetSingleSpace, r.Params.CategoryId, r.Params.Kind, localeStr, editorialStateStr)
	if err != nil {
		return nil, err
	}
	if scopeReject != nil {
		return scopeReject, nil
	}

	var orgRow orgAISettingsRow
	var projRow projectAISettingsRow
	var orgErr, projErr error
	if !scope.provablyEmpty && qStr != "" && (r.Params.Kind == nil || string(*r.Params.Kind) != "snippet") {
		orgRow, orgErr = s.loadOrgAISettings(p.OrganizationId, false)
		projRow, projErr = s.loadProjectAISettings(r.ProjectId, p.OrganizationId, false)
	}
	// Release read-only transaction (and the organizations row lock from s.organization)
	// before performing external Meilisearch / Embedding HTTP calls or inserting usage telemetry.
	_ = tx.Rollback(ctx)

	if scope.provablyEmpty {
		return emptyAuthorizedSearch()
	}

	// 5. Verify search engine availability
	if a.search == nil {
		return problem("SEARCH_UNAVAILABLE"), nil
	}

	// 6. Attempt Hybrid Search on docfabric_admin_chunks_v1 when enabled and ready.
	if qStr != "" && (r.Params.Kind == nil || string(*r.Params.Kind) != "snippet") {
		if chunkClient, ok := a.search.(ChunkSearchClient); ok {
			if orgErr == nil && projErr == nil && orgRow.enabled && projRow.knowledgeAssistantEnabled {
				if embCfg, embOK := a.resolveOrgEmbeddingFromRow(orgRow); embOK {
					projCopy := r.ProjectId
					actorCopy := principal.UserID
					if vec, vecOK := a.embedQueryVector(ctx, p.OrganizationId, &projCopy, nil, &actorCopy, nil, "search_embedding", embCfg, qStr); vecOK {
						hybridResult, handled, hErr := a.tryHybridSearchProject(ctx, a.db, chunkClient, r, p.OrganizationId, scope.filter, scope.postFilterDocIDs, qStr, embCfg, vec, offset, limit, targetSingleSpace)
						if hErr != nil {
							return nil, hErr
						}
						if handled {
							return hybridResult, nil
						}
					}
				}
			}
		}
	}

	// 7. Fallback / standard BM25 Meilisearch query on docfabric_admin_v1.
	var searchResult *search.AdminSearchResult
	if len(scope.postFilterDocIDs) > 0 {
		searchResult, err = collectFilteredAdminBM25(ctx, a.search, qStr, scope.filter, scope.postFilterDocIDs, offset, limit)
		if err != nil {
			return problem("SEARCH_UNAVAILABLE"), nil
		}
	} else {
		queryParams := search.SearchQueryParams{
			Q:                     qStr,
			Filter:                scope.filter,
			Offset:                offset,
			Limit:                 limit,
			Facets:                []string{"kind", "editorialState", "locale", "spaceId"},
			AttributesToHighlight: []string{"title", "bodyText"},
			AttributesToCrop:      []string{"bodyText"},
			CropLength:            160,
		}
		searchResult, err = a.search.SearchAdmin(ctx, queryParams)
		if err != nil {
			return problem("SEARCH_UNAVAILABLE"), nil
		}
	}

	// 8. Hydrate readable metadata (spaces, API definitions, FAQ categories)
	spaceNames := map[string]string{}
	apiNames := map[string]string{}
	categoryNames := map[string]string{}
	spaceIDSet := map[string]bool{}
	apiIDSet := map[string]bool{}
	categoryIDSet := map[string]bool{}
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
	if err = loadAdminSearchMetadataNames(ctx, a.db, r.ProjectId, spaceIDSet, apiIDSet, categoryIDSet, spaceNames, apiNames, categoryNames); err != nil {
		return nil, err
	}

	items := make([]coreapi.ProjectSearchHit, 0, len(searchResult.Hits))
	for _, hit := range searchResult.Hits {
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

		item := coreapi.ProjectSearchHit{
			IndexId:            hit.IndexID,
			DocumentKey:        hit.DocumentKey,
			Kind:               coreapi.ProjectSearchHitKind(hit.Kind),
			ProjectId:          coreapi.Id(hit.ProjectID),
			SpaceId:            spaceID,
			SpaceName:          spaceName,
			DocumentId:         documentID,
			FaqId:              faqID,
			FaqCategoryIds:     faqCategoryIDs,
			FaqCategoryNames:   faqCategoryNames,
			ApiDefinitionId:    apiDefinitionID,
			ApiDefinitionName:  apiDefinitionName,
			DefinitionRevision: definitionRevision,
			ApiVersion:         apiVersion,
			OpenapiVersion:     openapiVersion,
			Lifecycle:          lifecycle,
			ValidationState:    validationState,
			Locale:             locale,
			EditorialState:     editorialState,
			WorkingCopyVersion: workingCopyVersion,
			ApprovedRevision:   approvedRev,
			ReviewRevision:     reviewRev,
			Title:              hit.Title,
			BodySnippet:        bodySnippet,
			Audience:           audience,
			OwnerUserId:        ownerUser,
			UpdatedAt:          updatedAt,
			Highlights: coreapi.ProjectSearchHighlights{
				Title:    highTitle,
				BodyText: highBody,
			},
		}
		items = append(items, item)
	}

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
	if len(scope.postFilterDocIDs) > 0 && searchResult.TotalHits > 0 {
		// Filtered BM25 recall already recomputed exact filtered TotalHits and
		// FacetDistribution over all collected accessible items.
		total = searchResult.TotalHits
	} else if len(scope.postFilterDocIDs) > 0 {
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
		Offset:     offset,
		Limit:      limit,
		SearchMode: &modeKeywordFallback,
		Facets: coreapi.ProjectSearchFacets{
			Kinds:           kindsMap,
			EditorialStates: editorialStatesMap,
			Locales:         localesMap,
			Spaces:          spacesMap,
		},
	}

	a.recordSearchMetric(ctx, search.SearchMetric{
		Surface:              search.MetricSurfaceAdmin,
		ProjectID:            r.ProjectId,
		QueryText:            qStr,
		LocaleFilter:         optionalMetricFilter(r.Params.Locale),
		KindFilter:           optionalMetricFilter(r.Params.Kind),
		EditorialStateFilter: optionalMetricFilter(r.Params.EditorialState),
		SpaceFilter:          targetSingleSpace,
		ResultTotal:          total,
	})

	return &projectResponse{
		status: 200,
		body:   result,
	}, nil
}

type searchQueryRunner interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

const (
	// hybridRecallPageSize is the largest chunk page requested from Meilisearch.
	hybridRecallPageSize = 400
	// hybridMaxRecallChunks bounds staged recall so a pathological document
	// cannot make one search unbounded. 500-document pages 2..5 fit easily.
	hybridMaxRecallChunks = 4000
)

type chunkFetcher func(context.Context, search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error)

func collectFilteredAdminBM25(
	ctx context.Context,
	client SearchClient,
	qStr, filter string,
	postFilterDocIDs []string,
	offset, limit int,
) (*search.AdminSearchResult, error) {
	want := hybridRecallWindow(offset, limit)
	pageSize := max(limit, 100)
	if pageSize > hybridRecallPageSize {
		pageSize = hybridRecallPageSize
	}
	var allFiltered []search.AdminSearchResultHit
	fetched := 0
	rawOffset := 0
	exhausted := false
	for fetched < hybridMaxRecallChunks {
		res, err := client.SearchAdmin(ctx, search.SearchQueryParams{
			Q:                     qStr,
			Filter:                filter,
			Offset:                rawOffset,
			Limit:                 pageSize,
			AttributesToHighlight: []string{"title", "bodyText"},
			AttributesToCrop:      []string{"bodyText"},
			CropLength:            160,
		})
		if err != nil {
			return nil, err
		}
		if res == nil || len(res.Hits) == 0 {
			exhausted = true
			break
		}
		allFiltered = append(allFiltered, filterForbiddenDocumentHits(res.Hits, postFilterDocIDs)...)
		fetched += len(res.Hits)
		rawOffset += len(res.Hits)
		if len(res.Hits) < pageSize {
			exhausted = true
			break
		}
		if len(allFiltered) >= want {
			break
		}
	}
	kindsMap := map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0}
	statesMap := map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0}
	localesMap := map[string]int{}
	spacesMap := map[string]int{}
	for _, hit := range allFiltered {
		kindsMap[hit.Kind]++
		if hit.EditorialState != "" {
			statesMap[hit.EditorialState]++
		}
		if hit.Locale != "" {
			localesMap[hit.Locale]++
		}
		if hit.SpaceID != "" {
			spacesMap[hit.SpaceID]++
		}
	}
	total := len(allFiltered)
	if !exhausted && total == offset+limit {
		total = offset + limit + 1
	}
	paged := []search.AdminSearchResultHit{}
	if offset < len(allFiltered) {
		end := min(offset+limit, len(allFiltered))
		paged = allFiltered[offset:end]
	}
	return &search.AdminSearchResult{
		Hits:      paged,
		TotalHits: total,
		FacetDistribution: map[string]map[string]int{
			"kind":           kindsMap,
			"editorialState": statesMap,
			"locale":         localesMap,
			"spaceId":        spacesMap,
		},
	}, nil
}

func hybridRecallWindow(offset, limit int) int {
	if offset < 0 {
		offset = 0
	}
	if limit < 0 {
		limit = 0
	}
	return offset + limit + 1
}

// collectHybridRecall pages through chunk results until the requested number
// of unique (kind, entity, locale) hits is reached or the staged budget is
// exhausted. The previous single 400-chunk request truncated pages 2..5 when
// long documents produced many chunks per entity.
func collectHybridRecall(ctx context.Context, fetch chunkFetcher, params search.HybridChunkQueryParams, want int) ([]search.HybridChunkHit, error) {
	hits, _, err := collectHybridRecallFiltered(ctx, fetch, params, want, nil)
	return hits, err
}

// collectHybridRecallFiltered extends collectHybridRecall by filtering excluded
// entities (such as unreadable documents beyond the inline NOT IN limit)
// before counting unique items toward want, and reports whether more chunk
// pages remain unconsumed in the index.
func collectHybridRecallFiltered(
	ctx context.Context,
	fetch chunkFetcher,
	params search.HybridChunkQueryParams,
	want int,
	exclude func(search.HybridChunkHit) bool,
) ([]search.HybridChunkHit, bool, error) {
	if want < 0 {
		want = 0
	}
	seen := map[string]bool{}
	hits := make([]search.HybridChunkHit, 0, min(want, hybridRecallPageSize))
	fetched := 0
	offset := params.Offset
	exhausted := false
	for fetched < hybridMaxRecallChunks {
		pageParams := params
		pageParams.Offset = offset
		pageParams.Limit = hybridRecallPageSize
		page, err := fetch(ctx, pageParams)
		if err != nil {
			return nil, false, err
		}
		if page == nil || len(page.Hits) == 0 {
			exhausted = true
			break
		}
		for _, hit := range page.Hits {
			if exclude != nil && exclude(hit) {
				continue
			}
			key := hit.Kind + "\x00" + hit.EntityID + "\x00" + hit.Locale
			if seen[key] {
				continue
			}
			seen[key] = true
			hits = append(hits, hit)
		}
		fetched += len(page.Hits)
		offset += len(page.Hits)
		if len(page.Hits) < hybridRecallPageSize {
			exhausted = true
			break
		}
		if len(hits) >= want {
			break
		}
	}
	return hits, !exhausted, nil
}

// filterForbiddenDocumentHits removes unreadable custom documents that were
// omitted from the Meilisearch expression because the NOT IN list was too
// long. It never changes order or other entities.
func filterForbiddenDocumentHits(hits []search.AdminSearchResultHit, forbidden []string) []search.AdminSearchResultHit {
	if len(forbidden) == 0 || len(hits) == 0 {
		return hits
	}
	blocked := make(map[string]bool, len(forbidden))
	for _, id := range forbidden {
		blocked[id] = true
	}
	out := hits[:0]
	for _, hit := range hits {
		if hit.Kind == "document" && blocked[hit.DocumentID] {
			continue
		}
		out = append(out, hit)
	}
	return out
}

func (a *API) tryHybridSearchProject(
	ctx context.Context,
	tx searchQueryRunner,
	chunkClient ChunkSearchClient,
	r coreapi.SearchProjectRequestObject,
	orgID, filter string,
	postFilterDocIDs []string,
	qStr string,
	embCfg resolvedOrgEmbedding,
	vec []float32,
	offset, limit int,
	targetSingleSpace string,
) (*projectResponse, bool, error) {
	_ = orgID
	forbiddenDocSet := make(map[string]bool, len(postFilterDocIDs))
	for _, id := range postFilterDocIDs {
		forbiddenDocSet[id] = true
	}
	chunkFilter := filter + fmt.Sprintf(" AND embeddingModelKey = %q", embCfg.ModelKey)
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
	}, hybridRecallWindow(offset, limit), excludeForbidden)
	if err != nil {
		return nil, false, nil
	}
	if len(hits) == 0 {
		hasChunks, hcErr := chunkClient.HasAdminChunks(ctx, r.ProjectId, embCfg.ModelKey)
		if hcErr != nil || !hasChunks {
			return nil, false, nil
		}
		modeHybrid := coreapi.Hybrid
		a.recordSearchMetric(ctx, search.SearchMetric{
			Surface:              search.MetricSurfaceAdmin,
			ProjectID:            r.ProjectId,
			QueryText:            qStr,
			LocaleFilter:         optionalMetricFilter(r.Params.Locale),
			KindFilter:           optionalMetricFilter(r.Params.Kind),
			EditorialStateFilter: optionalMetricFilter(r.Params.EditorialState),
			SpaceFilter:          targetSingleSpace,
			ResultTotal:          0,
		})
		return &projectResponse{
			status: 200,
			body: coreapi.ProjectSearchResult{
				Items:      []coreapi.ProjectSearchHit{},
				Total:      0,
				Offset:     offset,
				Limit:      limit,
				SearchMode: &modeHybrid,
				Facets: coreapi.ProjectSearchFacets{
					Kinds:           map[string]int{"api_contract": 0, "document": 0, "faq": 0, "snippet": 0},
					EditorialStates: map[string]int{"draft": 0, "in_review": 0, "approved": 0, "archived": 0},
					Locales:         map[string]int{},
					Spaces:          map[string]int{},
				},
			},
		}, true, nil
	}

	type dedupKey struct{ kind, entityID, locale string }
	seen := make(map[dedupKey]bool, len(hits))
	dedupHits := make([]search.HybridChunkHit, 0, len(hits))
	docIDs := map[string]bool{}
	faqIDs := map[string]bool{}
	apiIDSet := map[string]bool{}
	spaceIDSet := map[string]bool{}
	categoryIDSet := map[string]bool{}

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
		rows, qErr := tx.Query(ctx, `
			SELECT d.id, v.locale, w.version, v.approved_revision, v.review_revision, d.owner_user_id
			FROM documents d
			JOIN document_variants v ON v.document_id = d.id
			JOIN document_working_copies w ON w.document_id = v.document_id AND w.locale = v.locale
			WHERE d.project_id = $1 AND d.deleted_at IS NULL AND v.deleted_at IS NULL AND d.id = ANY($2::text[])`,
			r.ProjectId, ids,
		)
		if qErr != nil {
			return nil, false, qErr
		}
		for rows.Next() {
			var did, loc, wc string
			var appRev, revRev *int64
			var owner *string
			if sErr := rows.Scan(&did, &loc, &wc, &appRev, &revRev, &owner); sErr != nil {
				rows.Close()
				return nil, false, sErr
			}
			docMetas[dedupKey{"document", did, loc}] = docMeta{wc, appRev, revRev, owner}
		}
		if rows.Err() != nil {
			rows.Close()
			return nil, false, rows.Err()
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
		rows, qErr := tx.Query(ctx, `
			SELECT f.id, v.locale, w.version, v.approved_revision, v.review_revision
			FROM faqs f
			JOIN faq_variants v ON v.faq_id = f.id
			JOIN faq_working_copies w ON w.faq_id = v.faq_id AND w.locale = v.locale
			WHERE f.project_id = $1 AND f.deleted_at IS NULL AND v.deleted_at IS NULL AND f.id = ANY($2::text[])`,
			r.ProjectId, ids,
		)
		if qErr != nil {
			return nil, false, qErr
		}
		for rows.Next() {
			var fid, loc, wc string
			var appRev, revRev *int64
			if sErr := rows.Scan(&fid, &loc, &wc, &appRev, &revRev); sErr != nil {
				rows.Close()
				return nil, false, sErr
			}
			faqMetas[dedupKey{"faq", fid, loc}] = faqMeta{wc, appRev, revRev}
		}
		if rows.Err() != nil {
			rows.Close()
			return nil, false, rows.Err()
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
		rows, qErr := tx.Query(ctx, `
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
			r.ProjectId, ids,
		)
		if qErr != nil {
			return nil, false, qErr
		}
		for rows.Next() {
			var aid string
			var m apiMeta
			if sErr := rows.Scan(&aid, &m.rev, &m.apiVersion, &m.openapiVersion, &m.validationState); sErr != nil {
				rows.Close()
				return nil, false, sErr
			}
			apiMetas[aid] = m
		}
		if rows.Err() != nil {
			rows.Close()
			return nil, false, rows.Err()
		}
		rows.Close()
	}

	spaceNames := map[string]string{}
	apiNames := map[string]string{}
	categoryNames := map[string]string{}
	if err := loadAdminSearchMetadataNames(ctx, tx, r.ProjectId, spaceIDSet, apiIDSet, categoryIDSet, spaceNames, apiNames, categoryNames); err != nil {
		return nil, false, err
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
			hp := make([]string, len(h.HeadingPath))
			copy(hp, h.HeadingPath)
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
				DocumentKey:        search.DocumentKeyFormat(r.ProjectId, h.EntityID, h.Locale),
				IndexId:            search.IndexKeyFormat(r.ProjectId, h.EntityID, h.Locale),
				Kind:               coreapi.ProjectSearchHitKind("document"),
				ProjectId:          coreapi.Id(r.ProjectId),
				SpaceId:            spaceID,
				SpaceName:          spaceName,
				DocumentId:         &docID,
				Locale:             &loc,
				EditorialState:     edState,
				WorkingCopyVersion: &wcVer,
				ApprovedRevision:   appRev,
				ReviewRevision:     revRev,
				Audience:           aud,
				OwnerUserId:        owner,
				Title:              h.Title,
				BodySnippet:        bodySnippet,
				Highlights:         coreapi.ProjectSearchHighlights{Title: highTitle, BodyText: highBody},
				UpdatedAt:          updatedAt,
				BlockId:            blockID,
				HeadingPath:        headingPath,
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
				DocumentKey:        search.AdminFaqDocumentKeyFormat(r.ProjectId, h.EntityID, h.Locale),
				IndexId:            search.AdminFaqIndexKeyFormat(r.ProjectId, h.EntityID, h.Locale),
				Kind:               coreapi.ProjectSearchHitKind("faq"),
				ProjectId:          coreapi.Id(r.ProjectId),
				FaqId:              &fid,
				FaqCategoryIds:     &ids,
				FaqCategoryNames:   &names,
				Locale:             &loc,
				EditorialState:     edState,
				WorkingCopyVersion: &wcVer,
				ApprovedRevision:   appRev,
				ReviewRevision:     revRev,
				Audience:           aud,
				OwnerUserId:        owner,
				Title:              h.Title,
				BodySnippet:        bodySnippet,
				Highlights:         coreapi.ProjectSearchHighlights{Title: highTitle, BodyText: highBody},
				UpdatedAt:          updatedAt,
				BlockId:            blockID,
				HeadingPath:        headingPath,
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
				DocumentKey:        search.AdminAPIDocumentKeyFormat(r.ProjectId, h.EntityID),
				IndexId:            search.AdminAPIIndexKeyFormat(r.ProjectId, h.EntityID),
				Kind:               coreapi.ProjectSearchHitKind("api_contract"),
				ProjectId:          coreapi.Id(r.ProjectId),
				ApiDefinitionId:    &aid,
				ApiDefinitionName:  apiDefName,
				DefinitionRevision: defRev,
				ApiVersion:         am.apiVersion,
				OpenapiVersion:     am.openapiVersion,
				Lifecycle:          lifecycle,
				ValidationState:    valState,
				Title:              h.Title,
				BodySnippet:        bodySnippet,
				Highlights:         coreapi.ProjectSearchHighlights{Title: highTitle, BodyText: highBody},
				UpdatedAt:          updatedAt,
				BlockId:            blockID,
				HeadingPath:        headingPath,
			})
		}
	}

	total := len(allItems)
	if hasMoreChunks && total == offset+limit {
		total = offset + limit + 1
	}
	paged := []coreapi.ProjectSearchHit{}
	if offset < len(allItems) {
		end := min(offset+limit, len(allItems))
		paged = allItems[offset:end]
	}

	modeHybrid := coreapi.Hybrid
	a.recordSearchMetric(ctx, search.SearchMetric{
		Surface:              search.MetricSurfaceAdmin,
		ProjectID:            r.ProjectId,
		QueryText:            qStr,
		LocaleFilter:         optionalMetricFilter(r.Params.Locale),
		KindFilter:           optionalMetricFilter(r.Params.Kind),
		EditorialStateFilter: optionalMetricFilter(r.Params.EditorialState),
		SpaceFilter:          targetSingleSpace,
		ResultTotal:          total,
	})

	return &projectResponse{
		status: 200,
		body: coreapi.ProjectSearchResult{
			Items:      paged,
			Total:      total,
			Offset:     offset,
			Limit:      limit,
			SearchMode: &modeHybrid,
			Facets: coreapi.ProjectSearchFacets{
				Kinds:           kindsMap,
				EditorialStates: editorialStatesMap,
				Locales:         localesMap,
				Spaces:          spacesMap,
			},
		},
	}, true, nil
}

func mapKeysSet(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func loadAdminSearchMetadataNames(
	ctx context.Context,
	tx searchQueryRunner,
	projectID string,
	spaceIDSet, apiIDSet, categoryIDSet map[string]bool,
	spaceNames, apiNames, categoryNames map[string]string,
) error {
	loadPairs := func(query string, ids []string, target map[string]string) error {
		if len(ids) == 0 {
			return nil
		}
		rows, qErr := tx.Query(ctx, query, projectID, ids)
		if qErr != nil {
			return qErr
		}
		defer rows.Close()
		for rows.Next() {
			var id, label string
			if qErr = rows.Scan(&id, &label); qErr != nil {
				return qErr
			}
			target[id] = label
		}
		return rows.Err()
	}
	if err := loadPairs(`SELECT id,name FROM spaces WHERE project_id=$1 AND id=ANY($2::text[])`, mapKeysSet(spaceIDSet), spaceNames); err != nil {
		return err
	}
	if err := loadPairs(`SELECT id,name FROM api_definitions WHERE project_id=$1 AND deleted_at IS NULL AND id=ANY($2::text[])`, mapKeysSet(apiIDSet), apiNames); err != nil {
		return err
	}
	if err := loadPairs(`SELECT id,name FROM faq_categories WHERE project_id=$1 AND id=ANY($2::text[])`, mapKeysSet(categoryIDSet), categoryNames); err != nil {
		return err
	}
	return nil
}

func parseSearchUpdatedAt(raw string) time.Time {
	if raw == "" {
		return time.Time{}
	}
	if parsed, e := time.Parse(time.RFC3339Nano, raw); e == nil {
		return parsed
	}
	if parsed, e := time.Parse("2006-01-02T15:04:05.000000Z", raw); e == nil {
		return parsed
	}
	return time.Time{}
}
