package core

// P4-T005 anonymous reader search (ADR-030). The serving gate is re-read from
// the database on every request and the engine query is pinned to the Site and
// the exact current publication id, so a stale index family is never
// authorized and never served, no matter what a failed delete left behind.
// Unknown Site, deactivated Site and absent head share the public reader's 404
// body without existence disclosure. P7-T005 extends restricted-mode Sites to
// the live reader authorization gate: missing/invalid credentials answer 401
// and a credential without access answers the generic 403, with no titles,
// snippets, highlights, facets, counts or suggestions in either body. Engine
// and gate integrity failures are the honest 503 SEARCH_UNAVAILABLE.
// P9-T008 adds Hybrid Search over docfabric_reader_chunks_v1 (routed to the
// organization's vec_d<N> embedder) with transparent fallback to BM25
// (searchMode: "keyword_fallback") when Embedding is unconfigured/unavailable.
import (
	"context"
	"fmt"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// searchSiteCropLength mirrors the admin query: a bounded snippet keeps the
// response small and the highlight window predictable.
const searchSiteCropLength = 160

func searchSiteNotFound() coreapi.SearchSite404ApplicationProblemPlusJSONResponse {
	return coreapi.SearchSite404ApplicationProblemPlusJSONResponse{
		NotFoundApplicationProblemPlusJSONResponse: coreapi.NotFoundApplicationProblemPlusJSONResponse{
			Body:    *publicNotFoundProblem(),
			Headers: coreapi.NotFoundResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func searchSiteUnauthenticated() coreapi.SearchSite401ApplicationProblemPlusJSONResponse {
	return coreapi.SearchSite401ApplicationProblemPlusJSONResponse{
		UnauthenticatedApplicationProblemPlusJSONResponse: coreapi.UnauthenticatedApplicationProblemPlusJSONResponse{
			Body:    publicUnauthenticatedProblem(),
			Headers: coreapi.UnauthenticatedResponseHeaders{CacheControl: "no-store", WWWAuthenticate: "Bearer"},
		},
	}
}

func searchSiteForbidden() coreapi.SearchSite403ApplicationProblemPlusJSONResponse {
	return coreapi.SearchSite403ApplicationProblemPlusJSONResponse{
		ForbiddenApplicationProblemPlusJSONResponse: coreapi.ForbiddenApplicationProblemPlusJSONResponse{
			Body:    publicForbiddenProblem(),
			Headers: coreapi.ForbiddenResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func searchSiteUnavailable() coreapi.SearchSite503ApplicationProblemPlusJSONResponse {
	return coreapi.SearchSite503ApplicationProblemPlusJSONResponse{
		Body: coreapi.SearchUnavailableProblem{
			Code:    "SEARCH_UNAVAILABLE",
			Status:  503,
			Title:   "Search service unavailable",
			TraceId: newTraceID(),
			Type:    coreapi.UrnDocfabricProblemSearchUnavailable,
		},
		Headers: coreapi.SearchSite503ResponseHeaders{CacheControl: "no-store"},
	}
}

func searchSiteInvalid() coreapi.SearchSite400ApplicationProblemPlusJSONResponse {
	// The public reader family answers malformed input with the shared
	// MALFORMED_REQUEST 400 (never a 401/403 and no field-level detail that
	// could hint at existence).
	return coreapi.SearchSite400ApplicationProblemPlusJSONResponse{
		BadRequestApplicationProblemPlusJSONResponse: coreapi.BadRequestApplicationProblemPlusJSONResponse{
			Body:    publicMalformedProblem(),
			Headers: coreapi.BadRequestResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func (a *API) SearchSite(ctx context.Context, r coreapi.SearchSiteRequestObject) (coreapi.SearchSiteResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	site := string(r.SiteId)
	// A malformed id is exactly as invisible as an unknown Site (the public
	// reader answers both with the same 404 and no existence disclosure).
	if !idPattern.MatchString(site) {
		return searchSiteNotFound(), nil
	}

	offset := 0
	if r.Params.Offset != nil {
		offset = *r.Params.Offset
		if offset < 0 {
			return searchSiteInvalid(), nil
		}
	}
	limit := 20
	if r.Params.Limit != nil {
		limit = *r.Params.Limit
		if limit < 1 || limit > 100 {
			return searchSiteInvalid(), nil
		}
	}
	if r.Params.Locale != nil && !localePattern.MatchString(string(*r.Params.Locale)) {
		return searchSiteInvalid(), nil
	}
	if r.Params.Kind != nil && !r.Params.Kind.Valid() {
		return searchSiteInvalid(), nil
	}
	// P5-T005: the opaque category key is FAQ-only and carries no internal id.
	if r.Params.Category != nil {
		if !search.FaqCategoryFilterKeyPattern.MatchString(*r.Params.Category) {
			return searchSiteInvalid(), nil
		}
		if r.Params.Kind != nil && string(*r.Params.Kind) != "faq" {
			return searchSiteInvalid(), nil
		}
	}
	q := strings.TrimSpace(r.Params.Q)
	if q == "" || len(q) > 200 {
		return searchSiteInvalid(), nil
	}

	// The query-time gate: the exact same activation gate the projection
	// writer uses, re-read from the database right now. A half-set gate is an
	// integrity failure and answers 503; a silent Site (deactivated, never
	// activated, unknown) answers 404.
	serving, err := search.LoadServingPublicationMeta(ctx, a.db, site)
	if err != nil {
		return searchSiteUnavailable(), nil
	}
	if serving == nil {
		return searchSiteNotFound(), nil
	}
	switch serving.AccessMode {
	case "public":
		// Public mode ignores any supplied credential, so anonymous behavior and
		// the existing 400/404/503 set stay untouched.
	case "restricted":
		// P7-T005: the same live gate as the restricted reader reads. Membership
		// and the effective Project role are re-read per request; no result is
		// cached across identities. Missing/invalid credentials answer 401 and a
		// live credential without access answers the generic 403. Neither body
		// carries titles, snippets, facets, counts or suggestions.
		if err := a.authorizePublicReader(ctx, serving.ProjectID); err != nil {
			if err == errPublicUnauthenticated {
				return searchSiteUnauthenticated(), nil
			}
			if err == errPublicForbidden {
				return searchSiteForbidden(), nil
			}
			return searchSiteUnavailable(), nil
		}
	default:
		return searchSiteNotFound(), nil
	}

	if a.search == nil {
		return searchSiteUnavailable(), nil
	}

	// The engine filter pins the database's current head; the index's own
	// publicationId field is never trusted. A failed delete-others task may
	// leave an old family behind, but it can never match this filter.
	filter := fmt.Sprintf("siteId = %q AND publicationId = %q", site, serving.PublicationID)
	if r.Params.Locale != nil {
		filter += fmt.Sprintf(" AND locale = %q", string(*r.Params.Locale))
	}
	if r.Params.Kind != nil {
		filter += fmt.Sprintf(" AND kind = %q", string(*r.Params.Kind))
	}
	if r.Params.Category != nil {
		filter += fmt.Sprintf(" AND faqCategoryKeys = %q", *r.Params.Category)
	}

	// P9-T008: Attempt hybrid search on docfabric_reader_chunks_v1 when site
	// hybrid search is enabled and Embedding is configured & healthy.
	if chunkClient, ok := a.search.(ChunkSearchClient); ok {
		if resp, handled := a.tryHybridSearchSite(ctx, chunkClient, site, serving, r, filter, q, offset, limit); handled {
			return resp, nil
		}
	}

	result, err := a.search.SearchReader(ctx, search.SearchQueryParams{
		Q:                     q,
		Filter:                filter,
		Offset:                offset,
		Limit:                 limit,
		Facets:                []string{"kind", "locale", "faqCategoryKeys"},
		AttributesToHighlight: []string{"title", "bodyText"},
		AttributesToCrop:      []string{"bodyText"},
		CropLength:            searchSiteCropLength,
	})
	if err != nil {
		return searchSiteUnavailable(), nil
	}

	items := make([]coreapi.SiteSearchHit, 0, len(result.Hits))
	for _, hit := range result.Hits {
		highTitle := hit.Title
		highBody := ""
		bodySnippet := truncateSnippetRunes(hit.BodyText, searchSiteCropLength)
		if hit.Formatted != nil {
			if hit.Formatted.Title != "" {
				highTitle = hit.Formatted.Title
			}
			if hit.Formatted.BodyText != "" {
				highBody = hit.Formatted.BodyText
				bodySnippet = hit.Formatted.BodyText
			}
		}
		var documentID, faqID, apiDefinitionID *coreapi.Id
		if hit.DocumentID != "" {
			id := coreapi.Id(hit.DocumentID)
			documentID = &id
		}
		if hit.FaqID != "" {
			id := coreapi.Id(hit.FaqID)
			faqID = &id
		}
		if hit.APIDefinitionID != "" {
			id := coreapi.Id(hit.APIDefinitionID)
			apiDefinitionID = &id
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
		items = append(items, coreapi.SiteSearchHit{
			DocumentId:       documentID,
			DocumentKind:     documentKind,
			FileExtension:    fileExtension,
			OriginalFilename: originalFilename,
			MediaType:        mediaType,
			FaqId:            faqID,
			ApiDefinitionId:  apiDefinitionID,
			Revision:         coreapi.RevisionNumber(hit.Revision),
			Kind:             coreapi.SiteSearchHitKind(hit.Kind),
			Locale:           coreapi.Locale(hit.Locale),
			ActualLocale:     coreapi.Locale(hit.ActualLocale),
			LocaleFallback:   hit.LocaleFallback,
			Title:            hit.Title,
			BodySnippet:      bodySnippet,
			Highlights: coreapi.SiteSearchHighlights{
				Title:    highTitle,
				BodyText: highBody,
			},
			Route:    coreapi.NavigationRoute(hit.Route),
			Audience: coreapi.Audience(hit.Audience),
		})
	}

	kindsMap := map[string]int{"document": 0, "faq": 0, "api_contract": 0}
	if m, ok := result.FacetDistribution["kind"]; ok {
		for k, v := range m {
			kindsMap[k] = v
		}
	}
	localesMap := map[string]int{}
	if m, ok := result.FacetDistribution["locale"]; ok {
		for k, v := range m {
			localesMap[k] = v
		}
	}
	faqCategoriesMap := map[string]int{}
	if m, ok := result.FacetDistribution["faqCategoryKeys"]; ok {
		for k, v := range m {
			faqCategoriesMap[k] = v
		}
	}

	total := result.TotalHits
	if total == 0 && result.EstimatedTotalHits > 0 {
		total = result.EstimatedTotalHits
	}
	if total < len(items) {
		total = len(items)
	}

	a.recordSearchMetric(ctx, search.SearchMetric{
		Surface:       search.MetricSurfaceReader,
		SiteID:        site,
		PublicationID: serving.PublicationID,
		QueryText:     q,
		LocaleFilter:  optionalMetricFilter(r.Params.Locale),
		ResultTotal:   total,
	})

	modeFallback := coreapi.KeywordFallback
	return &coreapi.SearchSite200JSONResponse{
		Headers: coreapi.SearchSite200ResponseHeaders{CacheControl: "no-store"},
		Body: coreapi.SiteSearchResult{
			Items:      items,
			Total:      total,
			Offset:     offset,
			Limit:      limit,
			SearchMode: &modeFallback,
			Facets: coreapi.SiteSearchFacets{
				Kinds:         kindsMap,
				Locales:       localesMap,
				FaqCategories: &faqCategoriesMap,
			},
		},
	}, nil
}

func (a *API) tryHybridSearchSite(
	ctx context.Context,
	chunkClient ChunkSearchClient,
	site string,
	serving *search.ReaderServingMeta,
	r coreapi.SearchSiteRequestObject,
	filter, q string,
	offset, limit int,
) (coreapi.SearchSiteResponseObject, bool) {
	var orgID string
	var orgEnabled, hybridEnabled bool
	err := a.db.QueryRow(ctx, `
		SELECT p.organization_id,
		       COALESCE((SELECT enabled FROM organization_ai_settings WHERE organization_id = p.organization_id), false),
		       COALESCE((SELECT hybrid_search_enabled FROM site_ai_settings WHERE site_id = $2), false)
		FROM projects p
		WHERE p.id = $1`,
		serving.ProjectID, site,
	).Scan(&orgID, &orgEnabled, &hybridEnabled)
	if err != nil || !orgEnabled || !hybridEnabled {
		return nil, false
	}

	embCfg, embOK := a.resolveOrgEmbeddingQuery(ctx, a.db, orgID)
	if !embOK {
		return nil, false
	}

	projCopy := serving.ProjectID
	siteCopy := site
	var actorCopy *string
	if principal, ok := publicReaderPrincipalFrom(ctx); ok {
		uid := principal.UserID
		actorCopy = &uid
	}
	vec, vecOK := a.embedQueryVector(ctx, orgID, &projCopy, &siteCopy, actorCopy, nil, "search_embedding", embCfg, q)
	if !vecOK {
		return nil, false
	}

	chunkFilter := filter + fmt.Sprintf(" AND embeddingModelKey = %q", embCfg.ModelKey)
	hits, hasMoreChunks, err := collectHybridRecallFiltered(ctx, chunkClient.SearchReaderChunks, search.HybridChunkQueryParams{
		Q:                     q,
		Filter:                chunkFilter,
		Embedder:              embCfg.Embedder,
		Vector:                vec,
		SemanticRatio:         0.7,
		AttributesToHighlight: []string{"title", "bodyText"},
		AttributesToCrop:      []string{"bodyText"},
		CropLength:            searchSiteCropLength,
	}, hybridRecallWindow(offset, limit), nil)
	if err != nil {
		return nil, false
	}

	modeHybrid := coreapi.Hybrid
	if len(hits) == 0 {
		hasChunks, hcErr := chunkClient.HasReaderChunks(ctx, site, serving.PublicationID, embCfg.ModelKey)
		if hcErr != nil || !hasChunks {
			return nil, false
		}
		a.recordSearchMetric(ctx, search.SearchMetric{
			Surface:       search.MetricSurfaceReader,
			SiteID:        site,
			PublicationID: serving.PublicationID,
			QueryText:     q,
			LocaleFilter:  optionalMetricFilter(r.Params.Locale),
			ResultTotal:   0,
		})
		emptyCats := map[string]int{}
		return &coreapi.SearchSite200JSONResponse{
			Headers: coreapi.SearchSite200ResponseHeaders{CacheControl: "no-store"},
			Body: coreapi.SiteSearchResult{
				Items:      []coreapi.SiteSearchHit{},
				Total:      0,
				Offset:     offset,
				Limit:      limit,
				SearchMode: &modeHybrid,
				Facets: coreapi.SiteSearchFacets{
					Kinds:         map[string]int{"document": 0, "faq": 0, "api_contract": 0},
					Locales:       map[string]int{},
					FaqCategories: &emptyCats,
				},
			},
		}, true
	}

	type dedupKey struct{ kind, entityID, locale string }
	seen := make(map[dedupKey]bool, len(hits))
	allItems := make([]coreapi.SiteSearchHit, 0, len(hits))
	kindsMap := map[string]int{"document": 0, "faq": 0, "api_contract": 0}
	localesMap := map[string]int{}
	faqCategoriesMap := map[string]int{}

	for _, hit := range hits {
		dk := dedupKey{hit.Kind, hit.EntityID, hit.Locale}
		if seen[dk] {
			continue
		}
		seen[dk] = true

		highTitle := hit.Title
		highBody := ""
		bodySnippet := truncateSnippetRunes(hit.BodyText, searchSiteCropLength)
		if hit.Formatted != nil {
			if hit.Formatted.Title != "" {
				highTitle = hit.Formatted.Title
			}
			if hit.Formatted.BodyText != "" {
				highBody = hit.Formatted.BodyText
				bodySnippet = hit.Formatted.BodyText
			}
		}

		var documentID, faqID, apiDefinitionID *coreapi.Id
		switch hit.Kind {
		case "document":
			id := coreapi.Id(hit.EntityID)
			documentID = &id
		case "faq":
			id := coreapi.Id(hit.EntityID)
			faqID = &id
		case "api_contract":
			id := coreapi.Id(hit.EntityID)
			apiDefinitionID = &id
		}

		var blockID *coreapi.Id
		if hit.StartBlockID != nil && *hit.StartBlockID != "" {
			bid := coreapi.Id(*hit.StartBlockID)
			blockID = &bid
		}
		var headingPath *[]string
		if len(hit.HeadingPath) > 0 {
			hp := make([]string, len(hit.HeadingPath))
			copy(hp, hit.HeadingPath)
			headingPath = &hp
		}

		aud := coreapi.Audience("Public")
		if hit.Audience != nil && *hit.Audience != "" {
			aud = coreapi.Audience(*hit.Audience)
		}
		actualLoc := hit.ActualLocale
		if actualLoc == "" {
			actualLoc = hit.Locale
		}

		kindsMap[hit.Kind]++
		localesMap[hit.Locale]++
		for _, ck := range hit.FaqCategoryKeys {
			if ck != "" {
				faqCategoriesMap[ck]++
			}
		}

		allItems = append(allItems, coreapi.SiteSearchHit{
			DocumentId:      documentID,
			FaqId:           faqID,
			ApiDefinitionId: apiDefinitionID,
			Revision:        coreapi.RevisionNumber(hit.Revision),
			Kind:            coreapi.SiteSearchHitKind(hit.Kind),
			Locale:          coreapi.Locale(hit.Locale),
			ActualLocale:    coreapi.Locale(actualLoc),
			LocaleFallback:  hit.LocaleFallback,
			Title:           hit.Title,
			BodySnippet:     bodySnippet,
			Highlights: coreapi.SiteSearchHighlights{
				Title:    highTitle,
				BodyText: highBody,
			},
			Route:       coreapi.NavigationRoute(hit.Route),
			Audience:    aud,
			BlockId:     blockID,
			HeadingPath: headingPath,
		})
	}

	total := len(allItems)
	if hasMoreChunks && total == offset+limit {
		total = offset + limit + 1
	}
	paged := []coreapi.SiteSearchHit{}
	if offset < len(allItems) {
		end := min(offset+limit, len(allItems))
		paged = allItems[offset:end]
	}

	a.recordSearchMetric(ctx, search.SearchMetric{
		Surface:       search.MetricSurfaceReader,
		SiteID:        site,
		PublicationID: serving.PublicationID,
		QueryText:     q,
		LocaleFilter:  optionalMetricFilter(r.Params.Locale),
		ResultTotal:   total,
	})

	return &coreapi.SearchSite200JSONResponse{
		Headers: coreapi.SearchSite200ResponseHeaders{CacheControl: "no-store"},
		Body: coreapi.SiteSearchResult{
			Items:      paged,
			Total:      total,
			Offset:     offset,
			Limit:      limit,
			SearchMode: &modeHybrid,
			Facets: coreapi.SiteSearchFacets{
				Kinds:         kindsMap,
				Locales:       localesMap,
				FaqCategories: &faqCategoriesMap,
			},
		},
	}, true
}
