package ai

import (
	"strings"
	"testing"
)

// ValidateWebhookTargetURL is the write-time half of the webhook SSRF policy
// (ADR-071 D6.3). It must never resolve DNS, so it only sees what the URL
// literally says: scheme, userinfo, fragment, metadata and loopback hostnames
// and IP literals. Names are judged again at dial time.
func TestValidateWebhookTargetURLAcceptsEndpointWithoutLookup(t *testing.T) {
	for _, accepted := range []struct {
		raw           string
		allowLoopback bool
	}{
		{"https://hooks.example.test/docfabric", false},
		// IM bot URLs carry their credential in the query string.
		{"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc123", false},
		{"http://127.0.0.1:8080/hook", true},
		{"http://[::1]:8080/hook", true},
		// The loopback override also covers the localhost hostnames.
		{"http://localhost:8080/hook", true},
	} {
		parsed, err := ValidateWebhookTargetURL(accepted.raw, accepted.allowLoopback)
		if err != nil {
			t.Fatalf("ValidateWebhookTargetURL(%q, %v) error = %v, want none", accepted.raw, accepted.allowLoopback, err)
		}
		if parsed.Hostname() == "" {
			t.Fatalf("ValidateWebhookTargetURL(%q) lost the host", accepted.raw)
		}
	}
	parsed, err := ValidateWebhookTargetURL("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc123", false)
	if err != nil || parsed.RawQuery != "key=abc123" {
		t.Fatalf("query string = %q, error = %v, want the IM credential preserved", parsed.RawQuery, err)
	}
	if parsed.Scheme != "https" {
		t.Fatalf("scheme = %q, want https", parsed.Scheme)
	}
}

func TestValidateWebhookTargetURLRejectsBlockedClasses(t *testing.T) {
	long := "https://example.test/" + strings.Repeat("a", 2048)
	for _, rejected := range []struct {
		label         string
		raw           string
		allowLoopback bool
	}{
		{"empty", "", false},
		{"longer than 2048 bytes", long, false},
		{"space", "https://example.test/a b", false},
		{"control character", "https://example.test/a\nb", false},
		{"relative", "hooks.example.test/docfabric", false},
		{"scheme", "ftp://example.test/hook", false},
		{"javascript scheme", "javascript:alert(1)", false},
		{"missing host", "https:///hook", false},
		{"userinfo", "https://user:pass@example.test/hook", false},
		{"userinfo without password", "https://user@example.test/hook", false},
		{"fragment", "https://example.test/hook#section", false},
		{"IPv4 metadata", "http://169.254.169.254/latest/meta-data", false},
		{"IPv6 metadata", "http://[fd00:ec2::254]/latest/meta-data", false},
		{"metadata hostname", "http://metadata.google.internal/computeMetadata/v1/", false},
		{"bare metadata hostname", "http://metadata/computeMetadata/v1/", false},
		{"private IPv4", "http://10.0.0.1/hook", false},
		{"private IPv4 with port", "http://192.168.1.8:8443/hook", false},
		{"carrier-grade NAT", "http://100.64.0.1/hook", false},
		{"unspecified", "http://0.0.0.0/hook", false},
		{"link-local IPv6", "http://[fe80::1]/hook", false},
		{"loopback hostname", "http://localhost:8080/hook", false},
		{"loopback subdomain", "http://api.localhost/hook", false},
		{"loopback IPv4 without override", "http://127.0.0.1/hook", false},
		{"loopback IPv6 without override", "http://[::1]/hook", false},
		{"mapped loopback IPv4", "http://[::ffff:127.0.0.1]/hook", false},
		// Loopback is the only class an override relaxes.
		{"private IPv4 with loopback override", "http://10.0.0.1/hook", true},
		{"metadata with loopback override", "http://169.254.169.254/latest/meta-data", true},
	} {
		if parsed, err := ValidateWebhookTargetURL(rejected.raw, rejected.allowLoopback); err == nil {
			t.Fatalf("%s: ValidateWebhookTargetURL(%q, %v) = %v, want a rejection", rejected.label, rejected.raw, rejected.allowLoopback, parsed)
		}
	}
}

func TestValidateWebhookTargetURLIsCaseInsensitiveOnSchemeAndHost(t *testing.T) {
	if _, err := ValidateWebhookTargetURL("HTTPS://HOOKS.EXAMPLE.TEST/hook", false); err != nil {
		t.Fatalf("uppercase scheme and host rejected: %v", err)
	}
	if _, err := ValidateWebhookTargetURL("http://METADATA.GOOGLE.INTERNAL/computeMetadata/v1/", false); err == nil {
		t.Fatal("uppercase metadata hostname was accepted")
	}
	if _, err := ValidateWebhookTargetURL("http://metadata.google.internal./computeMetadata/v1/", false); err == nil {
		t.Fatal("trailing-dot metadata hostname was accepted")
	}
}
