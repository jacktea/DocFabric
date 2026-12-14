package core

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/ai"
)

func TestParseTryItRequestValidation(t *testing.T) {
	validBody := map[string]json.RawMessage{
		"method":  json.RawMessage(`"POST"`),
		"url":     json.RawMessage(`"https://api.example.com/v1/pets?limit=10"`),
		"headers": json.RawMessage(`[{"name":"Authorization","value":"Bearer abc"},{"name":"Content-Type","value":"application/json"}]`),
		"body":    json.RawMessage(`"{\"name\":\"Milo\"}"`),
	}
	parsed, reject := parseTryItRequest(validBody)
	if reject != nil {
		t.Fatalf("expected valid try-it request, got reject %d %v", reject.status, reject.body)
	}
	if parsed.method != "POST" || parsed.rawURL != "https://api.example.com/v1/pets?limit=10" || len(parsed.headers) != 2 || parsed.body == nil {
		t.Fatalf("unexpected parsed request: %+v", parsed)
	}

	// Reject unknown key, invalid method, forbidden hop-by-hop header, CRLF injection, GET with body.
	invalidCases := []struct {
		name string
		body map[string]json.RawMessage
	}{
		{
			name: "unknown field",
			body: map[string]json.RawMessage{
				"method": json.RawMessage(`"GET"`),
				"url":    json.RawMessage(`"https://api.example.com"`),
				"extra":  json.RawMessage(`true`),
			},
		},
		{
			name: "unsupported method",
			body: map[string]json.RawMessage{
				"method": json.RawMessage(`"TRACE"`),
				"url":    json.RawMessage(`"https://api.example.com"`),
			},
		},
		{
			name: "forbidden Host header",
			body: map[string]json.RawMessage{
				"method":  json.RawMessage(`"GET"`),
				"url":     json.RawMessage(`"https://api.example.com"`),
				"headers": json.RawMessage(`[{"name":"Host","value":"evil.internal"}]`),
			},
		},
		{
			name: "forbidden X-Forwarded-For header",
			body: map[string]json.RawMessage{
				"method":  json.RawMessage(`"GET"`),
				"url":     json.RawMessage(`"https://api.example.com"`),
				"headers": json.RawMessage(`[{"name":"X-Forwarded-For","value":"127.0.0.1"}]`),
			},
		},
		{
			name: "CRLF in header value",
			body: map[string]json.RawMessage{
				"method":  json.RawMessage(`"GET"`),
				"url":     json.RawMessage(`"https://api.example.com"`),
				"headers": json.RawMessage(`[{"name":"X-Custom","value":"a\r\nb"}]`),
			},
		},
		{
			name: "GET with non-empty body",
			body: map[string]json.RawMessage{
				"method": json.RawMessage(`"GET"`),
				"url":    json.RawMessage(`"https://api.example.com"`),
				"body":   json.RawMessage(`"hello"`),
			},
		},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, rej := parseTryItRequest(tc.body); rej == nil || rej.status != http.StatusUnprocessableEntity {
				t.Fatalf("expected 422 reject, got %+v", rej)
			}
		})
	}
}

func TestValidateTryItURLSSRFPolicy(t *testing.T) {
	if _, err := validateTryItURL("https://api.example.com/v1/items?page=1", false, false); err != nil {
		t.Fatalf("public https URL should pass: %v", err)
	}
	for _, blocked := range []string{
		"http://127.0.0.1:8080/health",
		"http://localhost:3000/api",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5:8000/v1",
		"http://192.168.1.1/admin",
		"http://[::1]:8080/",
	} {
		if _, err := validateTryItURL(blocked, false, false); !errors.Is(err, ai.ErrSSRFBlocked) {
			t.Fatalf("URL %q should be blocked with ErrSSRFBlocked, got %v", blocked, err)
		}
	}
	// Loopback override allows localhost/127.0.0.1 while still blocking metadata & private LAN.
	if _, err := validateTryItURL("http://127.0.0.1:8080/v1/pets", true, false); err != nil {
		t.Fatalf("loopback should pass when allowLoopback=true: %v", err)
	}
	if _, err := validateTryItURL("http://169.254.169.254/latest/meta-data/", true, true); !errors.Is(err, ai.ErrSSRFBlocked) {
		t.Fatalf("IMDS must remain blocked even when overrides are true, got %v", err)
	}
	if _, err := validateTryItURL("ftp://example.com/file", false, false); err == nil || errors.Is(err, ai.ErrSSRFBlocked) {
		t.Fatalf("non-http scheme should return syntax error, got %v", err)
	}

	api := New(nil).WithApiTryIt(ApiTryItConfig{AllowLoopback: false, Timeout: 2 * time.Minute})
	if api.apiTryIt.Timeout != maxApiTryItTimeout {
		t.Fatalf("expected timeout clamped to %s, got %s", maxApiTryItTimeout, api.apiTryIt.Timeout)
	}
}
