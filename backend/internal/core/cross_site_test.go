package core

import "testing"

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
