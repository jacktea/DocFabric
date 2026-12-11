package core

import (
	"strings"
	"testing"
)

func TestNormalizeAndValidateRobotsExtraRules(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"# comment line\r\nUser-agent: *\r\nAllow: /docs\r\nDisallow: /private/\r\nDisallow:\r\nCrawl-delay: 10\r\n", "# comment line\nUser-agent: *\nAllow: /docs\nDisallow: /private/\nDisallow:\nCrawl-delay: 10\n"},
		{"user-agent: Googlebot # bot\ndisallow: /tmp # scratch\ncrawl-delay: 2.5", "user-agent: Googlebot # bot\ndisallow: /tmp # scratch\ncrawl-delay: 2.5"},
	}
	for _, tc := range valid {
		got, ok := normalizeAndValidateRobotsExtraRules(tc.in)
		if !ok || got != tc.want {
			t.Errorf("normalizeAndValidateRobotsExtraRules(%q) = (%q, %v), want (%q, true)", tc.in, got, ok, tc.want)
		}
	}

	invalid := []string{
		"Sitemap: https://docs.example.test/sitemap.xml",
		"User-agent: *\nsitemap: /sitemap.xml",
		"Host: docs.example.test",
		"User-agent:",
		"User-agent:   # comment",
		"Crawl-delay: fast",
		"Crawl-delay:",
		"DisallowWithoutColon",
		"Allow: /\x00bad",
		strings.Repeat("#", maxRobotsExtraRulesLen+1),
	}
	for _, raw := range invalid {
		if got, ok := normalizeAndValidateRobotsExtraRules(raw); ok {
			t.Errorf("normalizeAndValidateRobotsExtraRules(%q) unexpectedly succeeded with %q", raw, got)
		}
	}
}

func TestNormalizeRedirectSourceAndTargetPaths(t *testing.T) {
	validSources := []struct {
		in   string
		want string
	}{
		{" /docs/old/ ", "/docs/old"},
		{"/legacy", "/legacy"},
		{"/v1/guide/intro", "/v1/guide/intro"},
	}
	for _, tc := range validSources {
		got, ok := normalizeRedirectSourcePath(tc.in)
		if !ok || got != tc.want {
			t.Errorf("normalizeRedirectSourcePath(%q) = (%q, %v), want (%q, true)", tc.in, got, ok, tc.want)
		}
	}

	invalidSources := []string{
		"",
		"/",
		"docs/old",
		"/docs//old",
		"/docs/../secret",
		"/docs/a..b",
		"/docs/old?x=1",
		"/docs/old#frag",
		"/docs\\old",
		"/docs/with space",
		"/search",
		"/SEARCH",
		"/search-index.json",
		"/robots.txt",
		"/sitemap.xml",
		"/llms.txt",
		"/llms-full.txt",
		"/docs/intro.md",
		"/docs/intro.MD",
		"/_auth",
		"/_auth/login",
		"/_gateway/search",
		"/_pub/b1",
		"/_internal/invalidate",
		"/_healthz",
		"/_docfabric/meta",
		"/_mcp",
		"/_mcp/tools",
		"/.well-known/docfabric-verify",
		"/" + strings.Repeat("a", maxSiteRedirectSourceLen),
	}
	for _, raw := range invalidSources {
		if got, ok := normalizeRedirectSourcePath(raw); ok {
			t.Errorf("normalizeRedirectSourcePath(%q) unexpectedly succeeded with %q", raw, got)
		}
	}

	validTargets := []struct {
		in   string
		want string
	}{
		{"/", "/"},
		{"/?utm=1", "/?utm=1"},
		{" /docs/new/ ", "/docs/new"},
		{"/docs/new/?from=old#top", "/docs/new?from=old#top"},
		{"https://example.com/docs", "https://example.com/docs"},
		{"http://docs.example.test:8080/guide?v=2#h", "http://docs.example.test:8080/guide?v=2#h"},
	}
	for _, tc := range validTargets {
		got, ok := normalizeRedirectTargetPath(tc.in)
		if !ok || got != tc.want {
			t.Errorf("normalizeRedirectTargetPath(%q) = (%q, %v), want (%q, true)", tc.in, got, ok, tc.want)
		}
	}

	invalidTargets := []string{
		"",
		"//evil.com/phish",
		"/docs//new",
		"/docs/../new",
		"/docs\\new",
		"javascript:alert(1)",
		"JAVASCRIPT:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"vbscript:msgbox(1)",
		"ftp://example.com/file",
		"https://",
		"https://evil.com\\@good.com",
		"/" + strings.Repeat("a", maxSiteRedirectTargetLen),
	}
	for _, raw := range invalidTargets {
		if got, ok := normalizeRedirectTargetPath(raw); ok {
			t.Errorf("normalizeRedirectTargetPath(%q) unexpectedly succeeded with %q", raw, got)
		}
	}
}

func TestDetectSiteRedirectCycle(t *testing.T) {
	edges := map[string]string{
		"/b": "/c",
		"/c": "/d",
		"/x": "https://external.example.test/end",
	}

	if !detectSiteRedirectCycle("/a", "/a", edges) {
		t.Error("expected direct self-loop to be detected")
	}
	if !detectSiteRedirectCycle("/a", "/a?utm=1#hash", edges) {
		t.Error("expected self-loop with query/hash to be detected")
	}
	if !detectSiteRedirectCycle("/d", "/b?from=d", edges) {
		t.Error("expected 3-hop cycle /d -> /b -> /c -> /d to be detected")
	}
	if detectSiteRedirectCycle("/a", "/b", edges) {
		t.Error("acyclic chain /a -> /b -> /c -> /d should be allowed")
	}
	if detectSiteRedirectCycle("/y", "/x", edges) {
		t.Error("chain terminating at external URL should be allowed")
	}
}

func TestResolveInnerPathAndRedirectLocation(t *testing.T) {
	if got := resolveInnerPath("", "/old/"); got != "/old" {
		t.Errorf("resolveInnerPath root = %q, want /old", got)
	}
	if got := resolveInnerPath("/s/docs", "/s/docs"); got != "/" {
		t.Errorf("resolveInnerPath mount root = %q, want /", got)
	}
	if got := resolveInnerPath("/s/docs", "/s/docs/guide/old/"); got != "/guide/old" {
		t.Errorf("resolveInnerPath subpath = %q, want /guide/old", got)
	}
	if got := resolveRuntimeRedirectLocation("/s/docs", "/guide/new?a=1#h"); got != "/s/docs/guide/new?a=1#h" {
		t.Errorf("resolveRuntimeRedirectLocation subpath = %q", got)
	}
	if got := resolveRuntimeRedirectLocation("/s/docs", "/"); got != "/s/docs" {
		t.Errorf("resolveRuntimeRedirectLocation root = %q, want /s/docs", got)
	}
	if got := resolveRuntimeRedirectLocation("/s/docs", "/?utm=1"); got != "/s/docs?utm=1" {
		t.Errorf("resolveRuntimeRedirectLocation root query = %q, want /s/docs?utm=1", got)
	}
	if got := resolveRuntimeRedirectLocation("/s/docs", "https://example.com/docs"); got != "https://example.com/docs" {
		t.Errorf("resolveRuntimeRedirectLocation external = %q", got)
	}
}
