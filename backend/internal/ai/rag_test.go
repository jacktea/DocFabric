package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/search"
)

func TestTrimHistoryBoundsTurnsAndRunes(t *testing.T) {
	turns := make([]AskHistoryTurn, 0, 14)
	for i := 0; i < 7; i++ {
		turns = append(turns,
			AskHistoryTurn{Role: "user", Content: strings.Repeat("u", 20)},
			AskHistoryTurn{Role: "assistant", Content: strings.Repeat("a", 20)},
		)
	}
	trimmed := TrimHistory(turns, 5, 6000)
	if len(trimmed) != 10 {
		t.Fatalf("len(trimmed) = %d, want 10 (5 turns)", len(trimmed))
	}

	runeTrimmed := TrimHistory([]AskHistoryTurn{
		{Role: "user", Content: strings.Repeat("x", 100)},
		{Role: "assistant", Content: strings.Repeat("y", 100)},
		{Role: "user", Content: strings.Repeat("z", 100)},
	}, 5, 220)
	if len(runeTrimmed) != 2 {
		t.Fatalf("len(runeTrimmed) = %d, want 2", len(runeTrimmed))
	}
	if runeTrimmed[0].Role != "assistant" || runeTrimmed[1].Role != "user" {
		t.Fatalf("unexpected remaining roles: %+v", runeTrimmed)
	}
}

func TestContextualizeQuery_SkipsEmptyHistoryAndFallsBackOnError(t *testing.T) {
	client := NewClient(EnvConfig{AllowLoopback: true, RequestTimeout: 2 * time.Second})
	ep := ResolvedEndpoint{BaseURL: "http://127.0.0.1:1/v1", Model: "gpt-test"}

	q, _, err := ContextualizeQuery(context.Background(), client, ep, "  How to rotate?  ", nil)
	if err != nil || q != "How to rotate?" {
		t.Fatalf("empty history rewrite = (%q, %v), want trimmed query with nil error", q, err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-test",
			"choices": []map[string]any{{
				"message":       map[string]any{"content": "How to rotate organization bearer tokens?"},
				"finish_reason": "stop",
			}},
			"usage": map[string]any{"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20},
		})
	}))
	defer srv.Close()

	ep.BaseURL = srv.URL + "/v1"
	rewritten, usage, err := ContextualizeQuery(context.Background(), client, ep, "How to rotate it?", []AskHistoryTurn{
		{Role: "user", Content: "Where are bearer tokens?"},
	})
	if err != nil || rewritten != "How to rotate organization bearer tokens?" || usage.PromptTokens != 12 {
		t.Fatalf("rewrite got (%q, %+v, %v)", rewritten, usage, err)
	}
}

func TestSelectTopChunksAndBuildCitations_DeduplicatesAndEnforcesThreshold(t *testing.T) {
	if selected, ok := SelectTopChunks(nil, 6, 0.25); ok || len(selected) != 0 {
		t.Fatalf("empty hits must not be grounded: (%+v, %v)", selected, ok)
	}
	if selected, ok := SelectTopChunks([]search.HybridChunkHit{
		{Kind: "document", EntityID: "d1", Title: "Doc", BodyText: "Text", RankingScore: 0.1},
	}, 6, 0.25); ok || len(selected) != 0 {
		t.Fatalf("low score hits must trigger grounded_refusal: (%+v, %v)", selected, ok)
	}

	b1 := "blk-1"
	b2 := "blk-2"
	hits := []search.HybridChunkHit{
		{Kind: "document", EntityID: "d1", Title: "Auth", HeadingPath: []string{"Intro"}, BodyText: "Bearer tokens authenticate API calls.", StartBlockID: &b1, Route: "/en/auth", RankingScore: 0.9},
		{Kind: "document", EntityID: "d1", Title: "Auth", HeadingPath: []string{"Intro"}, BodyText: "Duplicate block chunk", StartBlockID: &b1, Route: "/en/auth", RankingScore: 0.85},
		{Kind: "document", EntityID: "d1", Title: "Auth", HeadingPath: []string{"Rotate"}, BodyText: "Rotate tokens every 90 days.", StartBlockID: &b2, Route: "/en/auth", RankingScore: 0.8},
	}
	selected, ok := SelectTopChunks(hits, 6, 0.25)
	if !ok || len(selected) != 2 {
		t.Fatalf("expected 2 deduplicated chunks, got %d (ok=%v)", len(selected), ok)
	}

	readerCites := BuildCitations(selected, true)
	if len(readerCites) != 2 || readerCites[0].Index != 1 || readerCites[1].Index != 2 {
		t.Fatalf("unexpected reader citations: %+v", readerCites)
	}
	if readerCites[0].BlockID == nil || *readerCites[0].BlockID != "blk-1" || readerCites[0].Route == nil || *readerCites[0].Route != "/en/auth" {
		t.Fatalf("expected #blockId and route on reader citation: %+v", readerCites[0])
	}

	adminCites := BuildCitations(selected, false)
	if adminCites[0].Route != nil {
		t.Fatalf("admin citation must not carry public route: %+v", adminCites[0])
	}
}
