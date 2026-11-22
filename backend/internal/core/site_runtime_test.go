package core

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func TestSiteRuntimeSSRFValidation(t *testing.T) {
	blockedLiterals := []string{
		"0.0.0.0",
		"::",
		"169.254.169.254",
		"169.254.0.1",
		"fe80::1",
		"fd00:ec2::254",
		"224.0.0.1",
		"ff02::1",
		"::ffff:169.254.169.254",
	}
	for _, rawIP := range blockedLiterals {
		addr, err := netip.ParseAddr(rawIP)
		if err != nil {
			t.Fatalf("parse %q: %v", rawIP, err)
		}
		if err := validateResolvedIP(addr, true, true); !errors.Is(err, errSSRFBlocked) {
			t.Errorf("IP %q should be blocked even with allowLoopback=true, got %v", rawIP, err)
		}
	}

	for _, loopback := range []string{"127.0.0.1", "127.0.0.53", "::1", "::ffff:127.0.0.1"} {
		addr := netip.MustParseAddr(loopback)
		if err := validateResolvedIP(addr, false, true); !errors.Is(err, errSSRFBlocked) {
			t.Errorf("loopback %q should be blocked when allowLoopback=false, got %v", loopback, err)
		}
		if err := validateResolvedIP(addr, true, true); err != nil {
			t.Errorf("loopback %q should be allowed when allowLoopback=true, got %v", loopback, err)
		}
	}

	// Private RFC1918 and CGNAT are allowed for configured internal renderer URLs
	// (allowPrivate=true) but blocked for public HTTP domain challenges (allowPrivate=false).
	for _, priv := range []string{"10.1.2.3", "172.16.5.4", "192.168.1.10", "100.64.1.1", "fd12:3456:789a::1"} {
		addr := netip.MustParseAddr(priv)
		if err := validateResolvedIP(addr, false, true); err != nil {
			t.Errorf("private IP %q should be allowed for internal renderer topology: %v", priv, err)
		}
		if err := validateResolvedIP(addr, false, false); !errors.Is(err, errSSRFBlocked) {
			t.Errorf("private IP %q should be blocked for public domain challenges: %v", priv, err)
		}
	}

	for _, badURL := range []string{
		"http://169.254.169.254/latest/meta-data",
		"http://[fd00:ec2::254]/latest/meta-data",
		"http://metadata.google.internal/computeMetadata/v1",
		"http://sub.metadata.google.internal",
		"http://0.0.0.0:4321",
		"http://127.0.0.1:4321",
		"http://localhost:4321",
	} {
		if _, err := validateRuntimeURLSSRF(badURL, false); err == nil {
			t.Errorf("URL %q should be rejected when allowLoopback=false", badURL)
		}
	}
	if _, err := validateRuntimeURLSSRF("http://127.0.0.1:4321", true); err != nil {
		t.Errorf("loopback URL should be accepted when allowLoopback=true: %v", err)
	}
	if _, err := validateRuntimeURLSSRF("http://169.254.169.254", true); !errors.Is(err, errSSRFBlocked) {
		t.Errorf("IMDS URL must still be rejected when allowLoopback=true: %v", err)
	}
}

func TestSiteRuntimeSSRFSafeClientBlocksRedirectsAndDisallowedLoopback(t *testing.T) {
	redirectSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/_healthz", http.StatusFound)
	}))
	defer redirectSrv.Close()

	// When allowLoopback=false, dialing the loopback httptest server is blocked before connecting.
	strictClient := newSSRFSafeHTTPClient(false, true, 2*time.Second)
	if _, err := strictClient.Get(redirectSrv.URL); !errors.Is(err, errSSRFBlocked) {
		t.Fatalf("expected errSSRFBlocked when allowLoopback=false, got %v", err)
	}

	// When allowLoopback=true, dialing loopback succeeds, but the 302 redirect is refused.
	loopbackClient := newSSRFSafeHTTPClient(true, true, 2*time.Second)
	if _, err := loopbackClient.Get(redirectSrv.URL); !errors.Is(err, errRedirectRejected) {
		t.Fatalf("expected errRedirectRejected on 302 redirect, got %v", err)
	}
}

func TestSiteEntrypointDerivationAndRuntimeResolveMatching(t *testing.T) {
	pathRT := siteRuntimeRow{
		dto: coreapi.SiteRuntime{
			PublicBaseUrl: "https://docs.example.test:8443/portal",
			RoutingMode:   coreapi.SiteRuntimeRoutingModePath,
		},
	}
	scheme, host, basePath, err := deriveManagedEntrypoint(pathRT, "airplm-help")
	if err != nil || scheme != "https" || host != "docs.example.test:8443" || basePath != "/portal/s/airplm-help" {
		t.Fatalf("path derivation = (%q, %q, %q, %v)", scheme, host, basePath, err)
	}

	subRT := siteRuntimeRow{
		dto: coreapi.SiteRuntime{
			PublicBaseUrl: "https://docs.example.test",
			RoutingMode:   coreapi.SiteRuntimeRoutingModeSubdomain,
		},
	}
	scheme, host, basePath, err = deriveManagedEntrypoint(subRT, "airplm-help")
	if err != nil || scheme != "https" || host != "airplm-help.docs.example.test" || basePath != "" {
		t.Fatalf("subdomain derivation = (%q, %q, %q, %v)", scheme, host, basePath, err)
	}

	if !matchEntrypointPrefix("/s/help", "/s/help") || !matchEntrypointPrefix("/s/help", "/s/help/getting-started") {
		t.Errorf("expected segment-aligned prefix match on /s/help")
	}
	if matchEntrypointPrefix("/s/help", "/s/help-center") {
		t.Errorf("/s/help must not prefix-match sibling /s/help-center")
	}
	if !matchEntrypointPrefix("", "/") || !matchEntrypointPrefix("", "/docs/intro") {
		t.Errorf("empty basePath must match root and subpaths")
	}

	for _, badPath := range []string{"", "relative", "/s/%2e%2e/secret", "/s/../secret", "/s/help?x=1", "/s/help#frag", "/s/help\x00"} {
		if validateRuntimeResolvePath(badPath) {
			t.Errorf("invalid resolve path %q was accepted", badPath)
		}
	}
	for _, goodPath := range []string{"/", "/s/airplm-help", "/s/airplm-help/docs/overview"} {
		if !validateRuntimeResolvePath(goodPath) {
			t.Errorf("valid resolve path %q was rejected", goodPath)
		}
	}
}
