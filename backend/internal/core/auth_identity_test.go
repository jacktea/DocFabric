package core

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func csrfRequest(method, host, origin, fetchSite string) *http.Request {
	request := httptest.NewRequest(method, "http://"+host+"/api/v1/auth/password", nil)
	request.Host = host
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	if fetchSite != "" {
		request.Header.Set("Sec-Fetch-Site", fetchSite)
	}
	return request
}

// TestCSRFOriginPolicy pins the cookie CSRF origin rules after P3-T028: the
// embedded same-origin /admin console must keep working even when
// DOCFABRIC_CONSOLE_ORIGINS names an external console (the Vite dev server),
// while the allowlist stays the only door for every other origin.
func TestCSRFOriginPolicy(t *testing.T) {
	api := New().WithIdentity(IdentityConfig{ConsoleOrigins: []string{"http://127.0.0.1:5173/"}})

	cases := []struct {
		name       string
		request    *http.Request
		wantReject bool
	}{
		{
			name:    "same host is accepted even with an allowlist configured",
			request: csrfRequest(http.MethodPost, "127.0.0.1:8080", "http://127.0.0.1:8080", "same-origin"),
		},
		{
			name:    "allowlisted external console is accepted",
			request: csrfRequest(http.MethodPost, "127.0.0.1:8080", "http://127.0.0.1:5173", "same-site"),
		},
		{
			name:       "origin outside the allowlist is rejected",
			request:    csrfRequest(http.MethodPost, "127.0.0.1:8080", "https://evil.example", ""),
			wantReject: true,
		},
		{
			name:       "malformed origin is rejected",
			request:    csrfRequest(http.MethodPost, "127.0.0.1:8080", "not-a-url", ""),
			wantReject: true,
		},
		{
			name:       "cross-site fetch metadata is rejected before the origin check",
			request:    csrfRequest(http.MethodPost, "127.0.0.1:8080", "http://127.0.0.1:8080", "cross-site"),
			wantReject: true,
		},
		{
			name:    "safe methods skip the check",
			request: csrfRequest(http.MethodGet, "127.0.0.1:8080", "https://evil.example", "cross-site"),
		},
		{
			name:    "requests without an origin header are not origin-checked",
			request: csrfRequest(http.MethodPost, "127.0.0.1:8080", "", ""),
		},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			rejected := api.csrfReject(test.request) != nil
			if rejected != test.wantReject {
				t.Fatalf("rejected = %v, want %v", rejected, test.wantReject)
			}
		})
	}
}

func TestCSRFSameHostWithoutAllowlist(t *testing.T) {
	api := New()
	if reject := api.csrfReject(csrfRequest(http.MethodPost, "127.0.0.1:8080", "http://127.0.0.1:8080", "same-origin")); reject != nil {
		t.Fatalf("same-host origin rejected without an allowlist: %+v", reject)
	}
	if reject := api.csrfReject(csrfRequest(http.MethodPost, "127.0.0.1:8080", "http://127.0.0.1:8081", "")); reject == nil {
		t.Fatal("cross-host origin accepted without an allowlist")
	}
}
