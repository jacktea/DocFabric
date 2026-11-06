package search

import (
	"strings"
	"testing"
	"time"
)

func TestZeroResultRate(t *testing.T) {
	cases := []struct {
		name        string
		zeroResults int64
		total       int64
		wantRate    float64
		wantOK      bool
	}{
		{"no searches at all is undefined", 0, 0, 0, false},
		{"no zero-result searches", 0, 10, 0, true},
		{"all zero-result searches", 10, 10, 1, true},
		{"half zero-result searches", 5, 10, 0.5, true},
		{"impossible count pair is undefined", 11, 10, 0, false},
		{"negative numerator is undefined", -1, 10, 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rate, ok := ZeroResultRate(tc.zeroResults, tc.total)
			if rate != tc.wantRate || ok != tc.wantOK {
				t.Fatalf("ZeroResultRate(%d,%d) = (%v,%v), want (%v,%v)",
					tc.zeroResults, tc.total, rate, ok, tc.wantRate, tc.wantOK)
			}
		})
	}
}

func TestSearchMetricValidate(t *testing.T) {
	admin := SearchMetric{
		Surface:              MetricSurfaceAdmin,
		ProjectID:            "project",
		QueryText:            "guide",
		KindFilter:           "document",
		EditorialStateFilter: "draft",
		SpaceFilter:          "space",
		ProductVersionFilter: "version",
		LocaleFilter:         "zh-CN",
		ResultTotal:          3,
	}
	reader := SearchMetric{
		Surface:       MetricSurfaceReader,
		SiteID:        "site",
		PublicationID: "publication",
		QueryText:     "guide",
		LocaleFilter:  "zh-CN",
		ResultTotal:   0,
	}
	cases := []struct {
		name    string
		metric  SearchMetric
		wantErr bool
	}{
		{"valid admin", admin, false},
		{"valid zero-result reader", reader, false},
		{"admin must not carry a site", SearchMetric{
			Surface: MetricSurfaceAdmin, ProjectID: "p", QueryText: "q", SiteID: "s",
		}, true},
		{"admin must not carry a publication", SearchMetric{
			Surface: MetricSurfaceAdmin, ProjectID: "p", QueryText: "q", PublicationID: "pub",
		}, true},
		{"admin requires a project", SearchMetric{
			Surface: MetricSurfaceAdmin, QueryText: "q",
		}, true},
		{"reader must not carry a project", SearchMetric{
			Surface: MetricSurfaceReader, SiteID: "s", PublicationID: "pub", QueryText: "q", ProjectID: "p",
		}, true},
		{"reader must not carry editorial filters", SearchMetric{
			Surface: MetricSurfaceReader, SiteID: "s", PublicationID: "pub", QueryText: "q", KindFilter: "document",
		}, true},
		{"reader requires a site", SearchMetric{
			Surface: MetricSurfaceReader, PublicationID: "pub", QueryText: "q",
		}, true},
		{"reader requires the serving publication", SearchMetric{
			Surface: MetricSurfaceReader, SiteID: "s", QueryText: "q",
		}, true},
		{"empty query is not a search", SearchMetric{
			Surface: MetricSurfaceAdmin, ProjectID: "p", QueryText: "   ",
		}, true},
		{"negative total is impossible", SearchMetric{
			Surface: MetricSurfaceAdmin, ProjectID: "p", QueryText: "q", ResultTotal: -1,
		}, true},
		{"unknown surface", SearchMetric{
			Surface: "both", ProjectID: "p", QueryText: "q",
		}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.metric.Validate()
			if (err != nil) != tc.wantErr {
				t.Fatalf("Validate() err = %v, wantErr %v", err, tc.wantErr)
			}
		})
	}
}

func TestSearchMetricNormalizedQueryText(t *testing.T) {
	if got := (SearchMetric{QueryText: "  guide  "}).NormalizedQueryText(); got != "guide" {
		t.Fatalf("trim = %q", got)
	}
	long := strings.Repeat("中", metricQueryTextLimit+10)
	got := (SearchMetric{QueryText: long}).NormalizedQueryText()
	if len([]rune(got)) != metricQueryTextLimit {
		t.Fatalf("truncated runes = %d, want %d", len([]rune(got)), metricQueryTextLimit)
	}
	if got != strings.Repeat("中", metricQueryTextLimit) {
		t.Fatalf("truncated value = %q", got)
	}
}

func TestMetricCutoffIsNinetyDays(t *testing.T) {
	now := time.Date(2026, 11, 6, 12, 0, 0, 0, time.FixedZone("CST", 8*3600))
	cutoff := MetricCutoff(now)
	// The window is computed in UTC and is exactly 90 days wide.
	if cutoff.Location() != time.UTC {
		t.Fatalf("cutoff location = %v, want UTC", cutoff.Location())
	}
	if got := now.UTC().Sub(cutoff); got != 90*24*time.Hour {
		t.Fatalf("cutoff distance = %v, want 90 days", got)
	}
}
