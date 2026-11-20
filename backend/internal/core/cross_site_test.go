package core

import (
	"strings"
	"testing"
)

func TestCrossSiteFAQReaderV2UnwrapPreservesProjectedV1(t *testing.T) {
	inner := map[string]any{
		"schema": "faq-payload", "version": float64(1),
		"answer":   map[string]any{"schema": "kdoc", "version": float64(1)},
		"bindings": map[string]any{"documents": []any{}},
	}
	wrapper := map[string]any{
		"schema": "faq-payload", "version": float64(2),
		"payload": inner, "links": []any{},
	}
	unwrapped := unwrapFAQPayload(wrapper)
	if unwrapped["version"] != float64(1) {
		t.Fatalf("wrapper was not unwrapped: %v", unwrapped)
	}
	if unwrapped["answer"].(map[string]any)["version"] != float64(1) {
		t.Fatal("projected answer was not preserved")
	}
	if inner["version"] != float64(1) {
		t.Fatal("unwrap mutated the V1 payload")
	}
	legacy := map[string]any{"schema": "faq-payload", "version": float64(1), "answer": map[string]any{}}
	if unwrapFAQPayload(legacy)["version"] != float64(1) {
		t.Fatal("legacy payload changed")
	}
}

func TestCrossSiteTargetPageURLIncludesMountPrefix(t *testing.T) {
	cases := []struct {
		name, renderer, basePath, route, want string
		valid                                 bool
	}{
		{"managed default", "http://127.0.0.1:4321/", "/s/help-center", "/en/install", "http://127.0.0.1:4321/s/help-center/en/install", true},
		{"legacy empty base", "http://127.0.0.1:4321", "", "/en/install", "http://127.0.0.1:4321/en/install", true},
		{"absolute route rejected", "http://127.0.0.1:4321", "/s/x", "//evil.test/x", "", false},
		{"query rejected", "http://127.0.0.1:4321", "/s/x", "/en/install?x=1", "", false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			got, valid := targetPageURL(test.renderer, test.basePath, test.route)
			if valid != test.valid || got != test.want {
				t.Fatalf("targetPageURL() = %q,%v; want %q,%v", got, valid, test.want, test.valid)
			}
		})
	}
}

func TestCrossSiteArrivalPublicHistoryCarriesMountPrefix(t *testing.T) {
	body := []byte("<html><body><p>target</p></body></html>")
	rewritten := string(rewriteTargetURL(body, "/s/help-center/en/install", "overview"))
	if !strings.Contains(rewritten, `history.replaceState(null,"","/s/help-center/en/install#overview")`) {
		t.Fatalf("arrival history URL is not mount-prefixed: %s", rewritten)
	}
}
