package core

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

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

	if r.Params.ProductVersionId != nil && !idPattern.MatchString(*r.Params.ProductVersionId) {
		return invalid("/productVersionId"), nil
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

	s := &projectSession{ctx: ctx, tx: tx, principal: principal.UserID, auth: principal, wire: wire, storage: a.storage}
	p, _, reject, err := s.loadProject(r.ProjectId, false)
	if reject != nil || err != nil {
		return reject, err
	}

	// Check caller's project membership role
	userRole := string(p.Authorization.Role)
	if userRole == "" {
		return problem("NOT_FOUND"), nil
	}

	var allowedSpaces []string
	var targetSingleSpace string
	if r.Params.SpaceId != nil {
		targetSingleSpace = *r.Params.SpaceId
	}

	// A viewer with no accessible Space can still see Project FAQs, so an
	// empty document scope is only a provable empty answer when the Project
	// has no FAQ identity at all (or the caller explicitly asked for a
	// non-FAQ kind). This is a real authorized zero-result search and enters
	// the frozen rule-10 denominator (ADR-031).
	emptyAuthorizedSearch := func() (*projectResponse, error) {
		a.recordSearchMetric(ctx, search.SearchMetric{
			Surface:              search.MetricSurfaceAdmin,
			ProjectID:            r.ProjectId,
			QueryText:            qStr,
			LocaleFilter:         optionalMetricFilter(r.Params.Locale),
			KindFilter:           optionalMetricFilter(r.Params.Kind),
			EditorialStateFilter: optionalMetricFilter(r.Params.EditorialState),
			SpaceFilter:          targetSingleSpace,
			ProductVersionFilter: optionalMetricFilter(r.Params.ProductVersionId),
			ResultTotal:          0,
		})
		return &projectResponse{
			status: 200,
			body: coreapi.ProjectSearchResult{
				Items:  []coreapi.ProjectSearchHit{},
				Total:  0,
				Offset: offset,
				Limit:  limit,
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
	if userRole == "administrator" {
		if targetSingleSpace != "" {
			var exists bool
			err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM spaces WHERE id=$1 AND project_id=$2)`, targetSingleSpace, r.ProjectId).Scan(&exists)
			if err != nil {
				return nil, err
			}
			if !exists {
				return problem("NOT_FOUND"), nil
			}
			allowedSpaces = []string{targetSingleSpace}
		}
	} else {
		// Non-administrator: resolve accessible spaces
		rows, err := tx.Query(ctx, `SELECT s.id FROM spaces s WHERE s.project_id=$1
  AND (s.permission_mode = 'inherit'
    OR EXISTS(SELECT 1 FROM space_role_grants g WHERE g.space_id=s.id AND g.user_id=$2)
    OR EXISTS(SELECT 1 FROM space_team_role_grants g JOIN team_memberships tm ON tm.team_id=g.team_id
      WHERE g.space_id=s.id AND tm.user_id=$2))`,
			r.ProjectId, principal.UserID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		spaceSet := make(map[string]bool)
		for rows.Next() {
			var sid string
			if err := rows.Scan(&sid); err != nil {
				return nil, err
			}
			spaceSet[sid] = true
			allowedSpaces = append(allowedSpaces, sid)
		}
		if rows.Err() != nil {
			return nil, rows.Err()
		}

		if targetSingleSpace != "" {
			if !spaceSet[targetSingleSpace] {
				// Zero-leakage: unpermitted or non-existent space returns identical 404
				return problem("NOT_FOUND"), nil
			}
			allowedSpaces = []string{targetSingleSpace}
		} else if len(allowedSpaces) == 0 {
			// An explicit non-FAQ kind is only provably empty when it cannot be
			// visible through another Project-owned family. API definitions are
			// visible to every current Project member, so their path must reach
			// the engine whenever the Project has definitions.
			if r.Params.Kind != nil {
				switch string(*r.Params.Kind) {
				case "document", "snippet":
					return emptyAuthorizedSearch()
				case "faq":
					var hasFaq bool
					if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM faqs WHERE project_id=$1)`, r.ProjectId).Scan(&hasFaq); err != nil {
						return nil, err
					}
					if !hasFaq {
						return emptyAuthorizedSearch()
					}
				case "api_contract":
					var hasApi bool
					if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM api_definitions WHERE project_id=$1)`, r.ProjectId).Scan(&hasApi); err != nil {
						return nil, err
					}
					if !hasApi {
						return emptyAuthorizedSearch()
					}
				}
			} else {
				// The all-types path is only provably empty when neither FAQ nor
				// API identities exist.
				var hasProjectContent bool
				if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM faqs WHERE project_id=$1)
  OR EXISTS(SELECT 1 FROM api_definitions WHERE project_id=$1)`, r.ProjectId).Scan(&hasProjectContent); err != nil {
					return nil, err
				}
				if !hasProjectContent {
					return emptyAuthorizedSearch()
				}
			}
		}
	}

	// Document-level exceptions: custom permission documents without explicit grant to this user
	var forbiddenDocIDs []string
	if userRole != "administrator" {
		rows, err := tx.Query(ctx, `SELECT d.id FROM documents d WHERE d.project_id=$1 AND d.permission_mode='custom'
  AND NOT EXISTS(SELECT 1 FROM document_role_grants g WHERE g.document_id=d.id AND g.user_id=$2)`,
			r.ProjectId, principal.UserID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var docID string
			if err := rows.Scan(&docID); err != nil {
				return nil, err
			}
			forbiddenDocIDs = append(forbiddenDocIDs, docID)
		}
		if rows.Err() != nil {
			return nil, rows.Err()
		}
	}

	// 5. Verify search engine availability
	if a.search == nil {
		return problem("SEARCH_UNAVAILABLE"), nil
	}

	// 6. Build Meilisearch filter clauses. Documents and FAQs live in one
	// isolated admin index but obey different visibility rules: a Document is
	// scoped by its Space and custom Document exception, while a Project FAQ is
	// visible to every current Project member and has no Space. The clauses are
	// therefore combined explicitly instead of relying on one shared space
	// filter that would silently drop every FAQ.
	baseClause := fmt.Sprintf("projectId = %q", r.ProjectId)
	sharedClauses := []string{baseClause}
	if r.Params.Locale != nil {
		sharedClauses = append(sharedClauses, fmt.Sprintf("locale = %q", string(*r.Params.Locale)))
	}
	if r.Params.EditorialState != nil {
		sharedClauses = append(sharedClauses, fmt.Sprintf("editorialState = %q", string(*r.Params.EditorialState)))
	}
	if r.Params.ProductVersionId != nil {
		sharedClauses = append(sharedClauses, fmt.Sprintf("applicableProductVersionIds = %q", string(*r.Params.ProductVersionId)))
	}

	faqClause := "kind = \"faq\""
	if r.Params.CategoryId != nil {
		faqClause += fmt.Sprintf(" AND faqCategoryIds = %q", string(*r.Params.CategoryId))
	}
	// P6-T007: API definitions carry only Project identity and are visible to
	// every current Project member, so their clause needs no Space trimming.
	apiClause := "kind = \"api_contract\""

	documentClause := "kind = \"document\""
	visibleDocuments := userRole == "administrator" || len(allowedSpaces) > 0
	if targetSingleSpace != "" {
		documentClause += fmt.Sprintf(" AND spaceId = %q", targetSingleSpace)
	} else if userRole != "administrator" && len(allowedSpaces) > 0 {
		escaped := make([]string, len(allowedSpaces))
		for i, id := range allowedSpaces {
			escaped[i] = fmt.Sprintf("%q", id)
		}
		documentClause += fmt.Sprintf(" AND spaceId IN [%s]", strings.Join(escaped, ", "))
	}
	if len(forbiddenDocIDs) > 0 {
		escaped := make([]string, len(forbiddenDocIDs))
		for i, id := range forbiddenDocIDs {
			escaped[i] = fmt.Sprintf("%q", id)
		}
		documentClause += fmt.Sprintf(" AND documentId NOT IN [%s]", strings.Join(escaped, ", "))
	}

	var scopeClause string
	switch {
	case r.Params.Kind != nil && string(*r.Params.Kind) == "faq":
		scopeClause = faqClause
	case r.Params.Kind != nil && string(*r.Params.Kind) == "api_contract":
		scopeClause = apiClause
	case r.Params.Kind != nil && string(*r.Params.Kind) == "document":
		if visibleDocuments {
			scopeClause = documentClause
		}
	case r.Params.Kind != nil:
		// snippet is a contract-visible kind with no delivered content yet; it
		// answers zero without inventing a projection.
		scopeClause = fmt.Sprintf("kind = %q", string(*r.Params.Kind))
	case r.Params.SpaceId != nil || r.Params.CategoryId != nil:
		// A Space or FAQ category filter is a single-type scope.
		if r.Params.CategoryId != nil {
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
	// The scope carries OR branches. Meilisearch binds AND tighter than OR, so
	// the whole scope must be one parenthesized clause: otherwise the project
	// scope would apply to the FAQ branch only and a Document branch could
	// match documents of another Project.
	filterClauses := append(sharedClauses, "("+scopeClause+")")

	// 7. Query Meilisearch
	queryParams := search.SearchQueryParams{
		Q:                     qStr,
		Filter:                strings.Join(filterClauses, " AND "),
		Offset:                offset,
		Limit:                 limit,
		Facets:                []string{"kind", "editorialState", "locale", "spaceId"},
		AttributesToHighlight: []string{"title", "bodyText"},
		AttributesToCrop:      []string{"bodyText"},
		CropLength:            160,
	}

	searchResult, err := a.search.SearchAdmin(ctx, queryParams)
	if err != nil {
		return problem("SEARCH_UNAVAILABLE"), nil
	}

	// 8. Hydrate readable metadata (spaces, API definitions, FAQ categories,
	// product version keys) within the active Core transaction after
	// permission-scoped Meilisearch filtering, then assemble response.
	spaceNames := map[string]string{}
	apiNames := map[string]string{}
	categoryNames := map[string]string{}
	versionKeys := map[string]string{}
	spaceIDSet := map[string]bool{}
	apiIDSet := map[string]bool{}
	categoryIDSet := map[string]bool{}
	versionIDSet := map[string]bool{}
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
		for _, vid := range hit.ApplicableProductVersion {
			if vid != "" {
				versionIDSet[vid] = true
			}
		}
	}
	mapKeys := func(m map[string]bool) []string {
		out := make([]string, 0, len(m))
		for k := range m {
			out = append(out, k)
		}
		return out
	}
	loadPairs := func(query string, ids []string, target map[string]string) error {
		if len(ids) == 0 {
			return nil
		}
		rows, qErr := tx.Query(ctx, query, r.ProjectId, ids)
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
	if err = loadPairs(`SELECT id,name FROM spaces WHERE project_id=$1 AND id=ANY($2::text[])`, mapKeys(spaceIDSet), spaceNames); err != nil {
		return nil, err
	}
	if err = loadPairs(`SELECT id,name FROM api_definitions WHERE project_id=$1 AND id=ANY($2::text[])`, mapKeys(apiIDSet), apiNames); err != nil {
		return nil, err
	}
	if err = loadPairs(`SELECT id,name FROM faq_categories WHERE project_id=$1 AND id=ANY($2::text[])`, mapKeys(categoryIDSet), categoryNames); err != nil {
		return nil, err
	}
	if err = loadPairs(`SELECT id,key FROM project_versions WHERE project_id=$1 AND id=ANY($2::text[])`, mapKeys(versionIDSet), versionKeys); err != nil {
		return nil, err
	}

	items := make([]coreapi.ProjectSearchHit, 0, len(searchResult.Hits))
	for _, hit := range searchResult.Hits {
		highTitle := hit.Title
		highBody := ""
		bodySnippet := hit.BodyText
		if len(bodySnippet) > 160 {
			bodySnippet = bodySnippet[:160] + "..."
		}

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

		var updatedAt time.Time
		if hit.UpdatedAt != "" {
			if parsed, e := time.Parse(time.RFC3339Nano, hit.UpdatedAt); e == nil {
				updatedAt = parsed
			} else if parsed, e := time.Parse("2006-01-02T15:04:05.000000Z", hit.UpdatedAt); e == nil {
				updatedAt = parsed
			}
		}

		appVersions := make([]coreapi.Id, len(hit.ApplicableProductVersion))
		appVersionKeys := make([]string, len(hit.ApplicableProductVersion))
		for i, v := range hit.ApplicableProductVersion {
			appVersions[i] = coreapi.Id(v)
			if k, ok := versionKeys[v]; ok && k != "" {
				appVersionKeys[i] = k
			} else {
				appVersionKeys[i] = v
			}
		}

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

		// P6-T007: API hits are locale-neutral and carry revision metadata
		// instead of the Document/FAQ editorial fields.
		var locale *coreapi.Locale
		var editorialState *coreapi.ProjectSearchHitEditorialState
		var workingCopyVersion *string
		var audience *coreapi.Audience
		var definitionRevision nullable.Nullable[coreapi.NullableRevisionNumber]
		var apiVersion, openapiVersion *string
		var lifecycle *coreapi.ProjectSearchHitLifecycle
		var validationState *coreapi.ProjectSearchHitValidationState
		if hit.Kind == "api_contract" {
			// API definitions have no Document/FAQ editorial fields; leave the
			// nullable editorial values unspecified so they are omitted rather
			// than emitted as nulls.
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
			IndexId:                      hit.IndexID,
			DocumentKey:                  hit.DocumentKey,
			Kind:                         coreapi.ProjectSearchHitKind(hit.Kind),
			ProjectId:                    coreapi.Id(hit.ProjectID),
			SpaceId:                      spaceID,
			SpaceName:                    spaceName,
			DocumentId:                   documentID,
			FaqId:                        faqID,
			FaqCategoryIds:               faqCategoryIDs,
			FaqCategoryNames:             faqCategoryNames,
			ApiDefinitionId:              apiDefinitionID,
			ApiDefinitionName:            apiDefinitionName,
			DefinitionRevision:           definitionRevision,
			ApiVersion:                   apiVersion,
			OpenapiVersion:               openapiVersion,
			Lifecycle:                    lifecycle,
			ValidationState:              validationState,
			Locale:                       locale,
			EditorialState:               editorialState,
			WorkingCopyVersion:           workingCopyVersion,
			ApprovedRevision:             approvedRev,
			ReviewRevision:               reviewRev,
			Title:                        hit.Title,
			BodySnippet:                  bodySnippet,
			Audience:                     audience,
			ApplicableProductVersionIds:  appVersions,
			ApplicableProductVersionKeys: &appVersionKeys,
			OwnerUserId:                  ownerUser,
			UpdatedAt:                    updatedAt,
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

	result := coreapi.ProjectSearchResult{
		Items:  items,
		Total:  total,
		Offset: offset,
		Limit:  limit,
		Facets: coreapi.ProjectSearchFacets{
			Kinds:           kindsMap,
			EditorialStates: editorialStatesMap,
			Locales:         localesMap,
			Spaces:          spacesMap,
		},
	}

	// Record only the real answered search, after the response total is fixed.
	// The write is best-effort and never changes this response (ADR-031).
	a.recordSearchMetric(ctx, search.SearchMetric{
		Surface:              search.MetricSurfaceAdmin,
		ProjectID:            r.ProjectId,
		QueryText:            qStr,
		LocaleFilter:         optionalMetricFilter(r.Params.Locale),
		KindFilter:           optionalMetricFilter(r.Params.Kind),
		EditorialStateFilter: optionalMetricFilter(r.Params.EditorialState),
		SpaceFilter:          targetSingleSpace,
		ProductVersionFilter: optionalMetricFilter(r.Params.ProductVersionId),
		ResultTotal:          total,
	})

	return &projectResponse{
		status: 200,
		body:   result,
	}, nil
}
