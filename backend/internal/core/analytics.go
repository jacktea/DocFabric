package core

// P8-T004 reader analytics events (ADR-047). These are the only three
// operations that write observational reader telemetry. They reuse the exact
// serving gate used by the public reader and reader search: the publication is
// resolved from the database on every request, restricted Sites apply the live
// P7 reader authorization, and a failure is an honest problem response rather
// than a fabricated success. Analytics never changes editorial state,
// Revisions, Site Draft, an Active Publication, search results or governance
// markers, and it never writes a Core change event.
import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// isAnalyticsPath matches the two reader analytics write/read paths. It is
// used by PublicReaderHandler to resolve optional reader credentials for the
// POSTs, which the generated public-reader middleware otherwise skips.
func isAnalyticsPath(path string) bool {
	return strings.HasSuffix(path, "/analytics/page-views") ||
		strings.HasSuffix(path, "/analytics/feedback")
}

type analyticsDenial int

const (
	analyticsAllowed analyticsDenial = iota
	analyticsNotFound
	analyticsUnauthenticated
	analyticsForbidden
	analyticsUnavailable
)

// analyticsGate resolves the current serving head and applies the same access
// rules as the public reader. It returns no content from the Site on denial.
func (a *API) analyticsGate(ctx context.Context, site string) (*search.ReaderServing, analyticsDenial, error) {
	if !idPattern.MatchString(site) {
		return nil, analyticsNotFound, nil
	}
	serving, err := search.LoadServingPublication(ctx, a.db, site)
	if err != nil {
		slog.Default().Warn("analytics serving gate failed", "site", site, "error", err.Error())
		return nil, analyticsUnavailable, nil
	}
	if serving == nil {
		return nil, analyticsNotFound, nil
	}
	var manifest struct {
		Site struct {
			Access struct {
				Mode string `json:"mode"`
			} `json:"access"`
		} `json:"site"`
	}
	if json.Unmarshal(serving.Manifest, &manifest) != nil {
		return nil, analyticsNotFound, nil
	}
	switch manifest.Site.Access.Mode {
	case "public":
		// Anonymous public mode ignores credentials, exactly like the reader.
	case "restricted":
		if err := a.authorizePublicReader(ctx, serving.ProjectID); err != nil {
			switch err {
			case errPublicUnauthenticated:
				return nil, analyticsUnauthenticated, nil
			case errPublicForbidden:
				return nil, analyticsForbidden, nil
			default:
				return nil, analyticsUnavailable, nil
			}
		}
	default:
		return nil, analyticsNotFound, nil
	}
	return serving, analyticsAllowed, nil
}

func analyticsUnavailableProblem() coreapi.AnalyticsUnavailableProblem {
	return coreapi.AnalyticsUnavailableProblem{
		Code:    "ANALYTICS_UNAVAILABLE",
		Status:  503,
		Title:   "Analytics service unavailable",
		TraceId: "t_" + randomToken(),
		Type:    "urn:docfabric:problem:analytics-unavailable",
	}
}

func feedbackTallyValue(route string, tally analytics.Tally) coreapi.ReaderFeedbackTally {
	value := coreapi.ReaderFeedbackTally{
		Route:        coreapi.ReaderAnalyticsRoute(route),
		HelpfulVotes: int(tally.Helpful),
		TotalVotes:   int(tally.Total),
		HelpfulRate:  nullable.NewNullNullable[float32](),
	}
	if rate, ok := tally.Rate(); ok {
		value.HelpfulRate = nullable.NewNullableWithValue(float32(rate))
	}
	return value
}

// --- recordSitePageView -----------------------------------------------------

func pageViewBadRequest() coreapi.RecordSitePageView400ApplicationProblemPlusJSONResponse {
	return coreapi.RecordSitePageView400ApplicationProblemPlusJSONResponse{
		BadRequestApplicationProblemPlusJSONResponse: coreapi.BadRequestApplicationProblemPlusJSONResponse{
			Body:    publicMalformedProblem(),
			Headers: coreapi.BadRequestResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func pageViewUnauthenticated() coreapi.RecordSitePageView401ApplicationProblemPlusJSONResponse {
	return coreapi.RecordSitePageView401ApplicationProblemPlusJSONResponse{
		UnauthenticatedApplicationProblemPlusJSONResponse: coreapi.UnauthenticatedApplicationProblemPlusJSONResponse{
			Body:    publicUnauthenticatedProblem(),
			Headers: coreapi.UnauthenticatedResponseHeaders{CacheControl: "no-store", WWWAuthenticate: "Bearer"},
		},
	}
}

func pageViewForbidden() coreapi.RecordSitePageView403ApplicationProblemPlusJSONResponse {
	return coreapi.RecordSitePageView403ApplicationProblemPlusJSONResponse{
		ForbiddenApplicationProblemPlusJSONResponse: coreapi.ForbiddenApplicationProblemPlusJSONResponse{
			Body:    publicForbiddenProblem(),
			Headers: coreapi.ForbiddenResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func pageViewNotFound() coreapi.RecordSitePageView404ApplicationProblemPlusJSONResponse {
	return coreapi.RecordSitePageView404ApplicationProblemPlusJSONResponse{
		NotFoundApplicationProblemPlusJSONResponse: coreapi.NotFoundApplicationProblemPlusJSONResponse{
			Body:    *publicNotFoundProblem(),
			Headers: coreapi.NotFoundResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func pageViewUnavailable() coreapi.RecordSitePageView503ApplicationProblemPlusJSONResponse {
	return coreapi.RecordSitePageView503ApplicationProblemPlusJSONResponse{
		AnalyticsUnavailableApplicationProblemPlusJSONResponse: coreapi.AnalyticsUnavailableApplicationProblemPlusJSONResponse{
			Body:    analyticsUnavailableProblem(),
			Headers: coreapi.AnalyticsUnavailableResponseHeaders{CacheControl: "no-store"},
		},
	}
}

// RecordSitePageView records one accepted reader page load against the exact
// serving head. A malformed body on an authorized Site is 400; the gate runs
// first so a restricted Site never leaks a body-validation difference to an
// unauthenticated caller.
func (a *API) RecordSitePageView(ctx context.Context, r coreapi.RecordSitePageViewRequestObject) (coreapi.RecordSitePageViewResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	serving, denial, err := a.analyticsGate(ctx, string(r.SiteId))
	if err != nil {
		return nil, err
	}
	switch denial {
	case analyticsNotFound:
		return pageViewNotFound(), nil
	case analyticsUnauthenticated:
		return pageViewUnauthenticated(), nil
	case analyticsForbidden:
		return pageViewForbidden(), nil
	case analyticsUnavailable:
		return pageViewUnavailable(), nil
	}
	if r.Body == nil {
		return pageViewBadRequest(), nil
	}
	route := string(r.Body.Route)
	session := string(r.Body.AnonymousSessionId)
	if !analytics.ValidRoute(route) || !analytics.ValidAnonymousSession(session) {
		return pageViewBadRequest(), nil
	}
	if a.events == nil {
		return pageViewUnavailable(), nil
	}
	occurredAt := time.Now().UTC()
	if err := a.events.InsertPageView(ctx, analytics.PageView{
		SiteID:             string(r.SiteId),
		PublicationID:      serving.PublicationID,
		Route:              route,
		AnonymousSessionID: session,
	}, occurredAt); err != nil {
		// No route/session value in the log: telemetry is not an audit record.
		slog.Default().Warn("reader page view not recorded", "site", r.SiteId, "error", err.Error())
		return pageViewUnavailable(), nil
	}
	return coreapi.RecordSitePageView204Response{
		Headers: coreapi.RecordSitePageView204ResponseHeaders{CacheControl: "no-store"},
	}, nil
}

// --- getSiteFeedback --------------------------------------------------------

func feedbackBadRequest() coreapi.GetSiteFeedback400ApplicationProblemPlusJSONResponse {
	return coreapi.GetSiteFeedback400ApplicationProblemPlusJSONResponse{
		BadRequestApplicationProblemPlusJSONResponse: coreapi.BadRequestApplicationProblemPlusJSONResponse{
			Body:    publicMalformedProblem(),
			Headers: coreapi.BadRequestResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func feedbackUnauthenticated() coreapi.GetSiteFeedback401ApplicationProblemPlusJSONResponse {
	return coreapi.GetSiteFeedback401ApplicationProblemPlusJSONResponse{
		UnauthenticatedApplicationProblemPlusJSONResponse: coreapi.UnauthenticatedApplicationProblemPlusJSONResponse{
			Body:    publicUnauthenticatedProblem(),
			Headers: coreapi.UnauthenticatedResponseHeaders{CacheControl: "no-store", WWWAuthenticate: "Bearer"},
		},
	}
}

func feedbackForbidden() coreapi.GetSiteFeedback403ApplicationProblemPlusJSONResponse {
	return coreapi.GetSiteFeedback403ApplicationProblemPlusJSONResponse{
		ForbiddenApplicationProblemPlusJSONResponse: coreapi.ForbiddenApplicationProblemPlusJSONResponse{
			Body:    publicForbiddenProblem(),
			Headers: coreapi.ForbiddenResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func feedbackNotFound() coreapi.GetSiteFeedback404ApplicationProblemPlusJSONResponse {
	return coreapi.GetSiteFeedback404ApplicationProblemPlusJSONResponse{
		NotFoundApplicationProblemPlusJSONResponse: coreapi.NotFoundApplicationProblemPlusJSONResponse{
			Body:    *publicNotFoundProblem(),
			Headers: coreapi.NotFoundResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func feedbackUnavailable() coreapi.GetSiteFeedback503ApplicationProblemPlusJSONResponse {
	return coreapi.GetSiteFeedback503ApplicationProblemPlusJSONResponse{
		AnalyticsUnavailableApplicationProblemPlusJSONResponse: coreapi.AnalyticsUnavailableApplicationProblemPlusJSONResponse{
			Body:    analyticsUnavailableProblem(),
			Headers: coreapi.AnalyticsUnavailableResponseHeaders{CacheControl: "no-store"},
		},
	}
}

// GetSiteFeedback returns the completed-day aggregate plus the current day's
// raw votes. A zero denominator is an explicit null rate, never 0%.
func (a *API) GetSiteFeedback(ctx context.Context, r coreapi.GetSiteFeedbackRequestObject) (coreapi.GetSiteFeedbackResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	_, denial, err := a.analyticsGate(ctx, string(r.SiteId))
	if err != nil {
		return nil, err
	}
	switch denial {
	case analyticsNotFound:
		return feedbackNotFound(), nil
	case analyticsUnauthenticated:
		return feedbackUnauthenticated(), nil
	case analyticsForbidden:
		return feedbackForbidden(), nil
	case analyticsUnavailable:
		return feedbackUnavailable(), nil
	}
	route := string(r.Params.Route)
	if !analytics.ValidRoute(route) {
		return feedbackBadRequest(), nil
	}
	tally, err := analytics.FeedbackTally(ctx, a.db, string(r.SiteId), route, time.Now().UTC())
	if err != nil {
		slog.Default().Warn("reader feedback tally failed", "site", r.SiteId, "error", err.Error())
		return feedbackUnavailable(), nil
	}
	return coreapi.GetSiteFeedback200JSONResponse{
		Body:    feedbackTallyValue(route, tally),
		Headers: coreapi.GetSiteFeedback200ResponseHeaders{CacheControl: "no-store"},
	}, nil
}

// --- submitSiteFeedback -----------------------------------------------------

func submitFeedbackBadRequest() coreapi.SubmitSiteFeedback400ApplicationProblemPlusJSONResponse {
	return coreapi.SubmitSiteFeedback400ApplicationProblemPlusJSONResponse{
		BadRequestApplicationProblemPlusJSONResponse: coreapi.BadRequestApplicationProblemPlusJSONResponse{
			Body:    publicMalformedProblem(),
			Headers: coreapi.BadRequestResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func submitFeedbackUnauthenticated() coreapi.SubmitSiteFeedback401ApplicationProblemPlusJSONResponse {
	return coreapi.SubmitSiteFeedback401ApplicationProblemPlusJSONResponse{
		UnauthenticatedApplicationProblemPlusJSONResponse: coreapi.UnauthenticatedApplicationProblemPlusJSONResponse{
			Body:    publicUnauthenticatedProblem(),
			Headers: coreapi.UnauthenticatedResponseHeaders{CacheControl: "no-store", WWWAuthenticate: "Bearer"},
		},
	}
}

func submitFeedbackForbidden() coreapi.SubmitSiteFeedback403ApplicationProblemPlusJSONResponse {
	return coreapi.SubmitSiteFeedback403ApplicationProblemPlusJSONResponse{
		ForbiddenApplicationProblemPlusJSONResponse: coreapi.ForbiddenApplicationProblemPlusJSONResponse{
			Body:    publicForbiddenProblem(),
			Headers: coreapi.ForbiddenResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func submitFeedbackNotFound() coreapi.SubmitSiteFeedback404ApplicationProblemPlusJSONResponse {
	return coreapi.SubmitSiteFeedback404ApplicationProblemPlusJSONResponse{
		NotFoundApplicationProblemPlusJSONResponse: coreapi.NotFoundApplicationProblemPlusJSONResponse{
			Body:    *publicNotFoundProblem(),
			Headers: coreapi.NotFoundResponseHeaders{CacheControl: "no-store"},
		},
	}
}

func submitFeedbackUnavailable() coreapi.SubmitSiteFeedback503ApplicationProblemPlusJSONResponse {
	return coreapi.SubmitSiteFeedback503ApplicationProblemPlusJSONResponse{
		AnalyticsUnavailableApplicationProblemPlusJSONResponse: coreapi.AnalyticsUnavailableApplicationProblemPlusJSONResponse{
			Body:    analyticsUnavailableProblem(),
			Headers: coreapi.AnalyticsUnavailableResponseHeaders{CacheControl: "no-store"},
		},
	}
}

// SubmitSiteFeedback upserts the current voter-day vote and returns the same
// tally the GET operation would return.
func (a *API) SubmitSiteFeedback(ctx context.Context, r coreapi.SubmitSiteFeedbackRequestObject) (coreapi.SubmitSiteFeedbackResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	serving, denial, err := a.analyticsGate(ctx, string(r.SiteId))
	if err != nil {
		return nil, err
	}
	switch denial {
	case analyticsNotFound:
		return submitFeedbackNotFound(), nil
	case analyticsUnauthenticated:
		return submitFeedbackUnauthenticated(), nil
	case analyticsForbidden:
		return submitFeedbackForbidden(), nil
	case analyticsUnavailable:
		return submitFeedbackUnavailable(), nil
	}
	if r.Body == nil {
		return submitFeedbackBadRequest(), nil
	}
	route := string(r.Body.Route)
	session := string(r.Body.AnonymousSessionId)
	if !analytics.ValidRoute(route) || !analytics.ValidAnonymousSession(session) {
		return submitFeedbackBadRequest(), nil
	}
	if !r.Body.Vote.Valid() {
		return submitFeedbackBadRequest(), nil
	}
	if a.events == nil {
		return submitFeedbackUnavailable(), nil
	}
	now := time.Now().UTC()
	if err := a.events.UpsertFeedback(ctx, analytics.FeedbackVote{
		SiteID:             string(r.SiteId),
		PublicationID:      serving.PublicationID,
		Route:              route,
		AnonymousSessionID: session,
		Helpful:            r.Body.Vote == coreapi.Helpful,
	}, now); err != nil {
		slog.Default().Warn("reader feedback vote not recorded", "site", r.SiteId, "error", err.Error())
		return submitFeedbackUnavailable(), nil
	}
	tally, err := analytics.FeedbackTally(ctx, a.db, string(r.SiteId), route, now)
	if err != nil {
		slog.Default().Warn("reader feedback tally failed after vote", "site", r.SiteId, "error", err.Error())
		return submitFeedbackUnavailable(), nil
	}
	return coreapi.SubmitSiteFeedback200JSONResponse{
		Body:    feedbackTallyValue(route, tally),
		Headers: coreapi.SubmitSiteFeedback200ResponseHeaders{CacheControl: "no-store"},
	}, nil
}
