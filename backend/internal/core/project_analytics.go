package core

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

const projectAnalyticsOperation = "getProjectAnalytics"

func (a *API) GetProjectAnalytics(ctx context.Context, r coreapi.GetProjectAnalyticsRequestObject) (coreapi.GetProjectAnalyticsResponseObject, error) {
	result, err := a.projectOperation(ctx, projectAnalyticsOperation, r.ProjectId, r)
	if err != nil && !errors.Is(err, ErrNotImplemented) {
		// Some database errors include query values. Log this failure without
		// returning or logging any query text or route.
		slog.WarnContext(ctx, "project analytics read failed")
		return &projectResponse{status: http.StatusServiceUnavailable, body: analyticsUnavailableProblem()}, nil
	}
	return result, err
}

func analyticsWindow(q url.Values, now time.Time) (analytics.Window, bool) {
	now = now.UTC()
	today := now.Truncate(24 * time.Hour)
	w := analytics.Window{Start: today.AddDate(0, 0, -29), End: today, Today: today, Now: now}
	if !q.Has("startDate") && !q.Has("endDate") {
		return w, true
	}
	start, startErr := time.Parse(time.DateOnly, q.Get("startDate"))
	end, endErr := time.Parse(time.DateOnly, q.Get("endDate"))
	w.Start, w.End = start, end
	return w, startErr == nil && endErr == nil &&
		start.Year() >= 1 && !start.After(end) && !end.After(today) &&
		!end.After(start.AddDate(0, 0, 365))
}

func analyticsRate(numerator, denominator int64) nullable.Nullable[coreapi.AnalyticsRate] {
	if value, ok := (analytics.Tally{Helpful: numerator, Total: denominator}).Rate(); ok {
		return nullable.NewNullableWithValue(value)
	}
	return nullable.NewNullNullable[coreapi.AnalyticsRate]()
}

func (s *projectSession) projectAnalytics(project string, q url.Values) (*projectResponse, error) {
	_, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	// Project analytics stays restricted to direct Project administrators, because
	// Team-derived administrators follow ADR-039 visibility while the stored
	// Site-day UV cannot be sliced by Document visibility.
	var allowed bool
	err = s.tx.QueryRow(s.ctx, `SELECT EXISTS (
		SELECT 1 FROM project_memberships WHERE project_id=$1 AND user_id=$2 AND role='administrator'
	)`, project, s.principal).Scan(&allowed)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return problem("NOT_FOUND"), nil
	}
	selected := q.Get("siteId")
	if q.Has("siteId") && !idPattern.MatchString(selected) {
		return problem("MALFORMED_REQUEST"), nil
	}
	window, valid := analyticsWindow(q, time.Now())
	if !valid {
		return problem("MALFORMED_REQUEST"), nil
	}
	rows, err := s.tx.Query(s.ctx, `
		SELECT id, draft->>'name' FROM sites WHERE project_id=$1
		ORDER BY (draft->>'name') COLLATE "C", id COLLATE "C"`, project)
	if err != nil {
		return nil, err
	}
	sites, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (coreapi.AnalyticsSiteOption, error) {
		var option coreapi.AnalyticsSiteOption
		err := row.Scan(&option.SiteId, &option.Name)
		return option, err
	})
	if err != nil {
		return nil, err
	}
	value := coreapi.ProjectAnalytics{Sites: sites, Report: nullable.NewNullNullable[coreapi.AnalyticsSiteReport]()}
	if selected == "" && len(sites) > 0 {
		selected = sites[0].SiteId
	}
	if selected == "" {
		return &projectResponse{status: http.StatusOK, body: value}, nil
	}
	for _, site := range sites {
		if site.SiteId == selected {
			report, err := s.analyticsSiteReport(selected, window)
			if err != nil {
				return nil, err
			}
			value.Report = nullable.NewNullableWithValue(report)
			return &projectResponse{status: http.StatusOK, body: value}, nil
		}
	}
	return problem("NOT_FOUND"), nil
}

func (s *projectSession) analyticsSiteReport(site string, window analytics.Window) (coreapi.AnalyticsSiteReport, error) {
	cutoff := window.Now.AddDate(0, 0, -90)
	report := coreapi.AnalyticsSiteReport{
		SiteId:            site,
		StartDate:         openapi_types.Date{Time: window.Start},
		EndDate:           openapi_types.Date{Time: window.End},
		TimeZone:          "UTC",
		QueryDetailsSince: cutoff,
		TopContent:        []coreapi.AnalyticsTopContent{},
		FailedQueries:     []coreapi.AnalyticsFailedQuery{},
	}
	days, err := analytics.ReadDaily(s.ctx, s.tx, site, window)
	if err != nil {
		return report, err
	}
	report.Daily = make([]coreapi.AnalyticsDay, 0, len(days))
	total := &report.Totals
	for _, d := range days {
		report.Daily = append(report.Daily, coreapi.AnalyticsDay{
			Date: openapi_types.Date{Time: d.Date}, PageViews: d.PageViews, UniqueVisitors: d.UniqueVisitors,
			Searches: d.Searches, ZeroResults: d.ZeroResults, HelpfulVotes: d.HelpfulVotes, TotalVotes: d.TotalVotes,
		})
		total.PageViews += d.PageViews
		total.VisitorDays += d.UniqueVisitors
		total.Searches += d.Searches
		total.ZeroResults += d.ZeroResults
		total.HelpfulVotes += d.HelpfulVotes
		total.TotalVotes += d.TotalVotes
	}
	total.HelpfulRate = analyticsRate(total.HelpfulVotes, total.TotalVotes)
	total.ZeroResultRate = analyticsRate(total.ZeroResults, total.Searches)

	report.TopContent, err = s.analyticsTopContent(site, window)
	if err != nil {
		return report, err
	}
	queries, err := analytics.ReadFailedQueries(s.ctx, s.tx, site, window, cutoff)
	if err != nil {
		return report, err
	}
	for _, item := range queries {
		report.FailedQueries = append(report.FailedQueries, coreapi.AnalyticsFailedQuery{
			Query: item.Query, Searches: item.Searches, ZeroResults: item.ZeroResults,
			ZeroResultRate: analyticsRate(item.ZeroResults, item.Searches),
		})
	}
	return report, nil
}

func (s *projectSession) analyticsTopContent(site string, window analytics.Window) ([]coreapi.AnalyticsTopContent, error) {
	top := []coreapi.AnalyticsTopContent{}
	// Only the routes and titles of the serving manifest are read here; the
	// projected index keeps its bodies and payloads in the database.
	head, err := search.LoadServingPublicationIndex(s.ctx, s.tx, site)
	if err != nil || head == nil {
		return top, err
	}
	var manifest search.PublicationManifest
	if err := json.Unmarshal(head.Manifest, &manifest); err != nil {
		return nil, err
	}
	if manifest.Schema != "publication" || (manifest.Version != 1 && manifest.Version != 2 && manifest.Version != 3) ||
		manifest.PublicationID != head.PublicationID || manifest.Site.SiteID != site ||
		manifest.Site.ProjectID != head.ProjectID {
		return nil, errors.New("analytics publication manifest identity mismatch")
	}
	content := make(map[string]coreapi.AnalyticsTopContent)
	add := func(route, title string, kind coreapi.AnalyticsTopContentKind) {
		if analytics.ValidRoute(route) && title != "" {
			content[route] = coreapi.AnalyticsTopContent{Route: route, Title: title, Kind: kind}
		}
	}
	for _, entry := range manifest.Documents {
		add(entry.Route, entry.Title, "document")
	}
	for _, entry := range manifest.Faqs {
		if entry.ProjectID == head.ProjectID {
			add(entry.Route, entry.Title, "faq")
		}
	}
	for _, entry := range manifest.Apis {
		if entry.ProjectID == head.ProjectID {
			add(entry.Route, entry.Title, "api")
		}
	}
	if len(content) == 0 {
		return top, nil
	}
	routes := make([]string, 0, len(content))
	for route := range content {
		routes = append(routes, route)
	}
	ranked, err := analytics.ReadTopRoutes(s.ctx, s.tx, site, window, routes)
	if err != nil {
		return nil, err
	}
	for _, row := range ranked {
		item := content[row.Route]
		item.PageViews, item.HelpfulVotes, item.TotalVotes = row.PageViews, row.HelpfulVotes, row.TotalVotes
		item.HelpfulRate = analyticsRate(row.HelpfulVotes, row.TotalVotes)
		top = append(top, item)
	}
	return top, nil
}
