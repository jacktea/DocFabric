package ai

import (
	"context"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/search"
)

const (
	// DefaultRAGMaxHistoryTurns bounds retained user/assistant turn pairs (5 turns = 10 messages).
	DefaultRAGMaxHistoryTurns = 5
	// DefaultRAGMaxHistoryRunes bounds total history characters injected into RAG prompts.
	DefaultRAGMaxHistoryRunes = 6000
	// DefaultRAGTopK bounds the number of deduplicated chunks sent to the LLM.
	DefaultRAGTopK = 6
	// DefaultRAGMinHybridScore filters out low-relevance nearest neighbors when hybrid vector scoring is used.
	// Meilisearch maps cosine similarity 0.0 (orthogonal vectors) to a 0.50 normalized semantic score
	// when no keyword hit ranks alongside it; 0.55 rejects orthogonal/unrelated neighbors (<= 0.50)
	// while admitting positive semantic matches (cosine >= 0.1) and keyword+vector hits.
	DefaultRAGMinHybridScore = 0.55
	// DefaultRAGMinKeywordScore filters out zero-score hits in keyword fallback mode.
	DefaultRAGMinKeywordScore = 0.01
	// DefaultRAGCitationSnippetRunes bounds citation preview snippets.
	DefaultRAGCitationSnippetRunes = 240
	// DefaultRAGChunkRunes bounds one referenced chunk body. The admin BM25
	// fallback can return whole document bodies; truncating per chunk prevents
	// an upstream 400 for exceeding the model context.
	DefaultRAGChunkRunes = 4000
	// DefaultRAGContextRunes bounds all referenced chunk bodies together.
	DefaultRAGContextRunes = 24000
	// GroundedRefusalPrefix is the sentinel prefix the LLM emits when evidence is insufficient.
	GroundedRefusalPrefix = "INSUFFICIENT_EVIDENCE:"
)

// AskHistoryTurn represents one bounded conversational turn submitted by a client.
type AskHistoryTurn struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// RAGCitation represents one deduplicated source citation emitted in an SSE citations frame.
type RAGCitation struct {
	Index       int      `json:"index"`
	Kind        string   `json:"kind"`
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	HeadingPath []string `json:"headingPath"`
	BlockID     *string  `json:"blockId,omitempty"`
	Route       *string  `json:"route,omitempty"`
	Snippet     string   `json:"snippet"`
}

// TrimHistory keeps at most maxTurns*2 recent non-empty messages within maxRunes total runes.
func TrimHistory(history []AskHistoryTurn, maxTurns, maxRunes int) []AskHistoryTurn {
	if len(history) == 0 {
		return nil
	}
	if maxTurns <= 0 {
		maxTurns = DefaultRAGMaxHistoryTurns
	}
	if maxRunes <= 0 {
		maxRunes = DefaultRAGMaxHistoryRunes
	}
	maxMessages := maxTurns * 2
	cleaned := make([]AskHistoryTurn, 0, len(history))
	for _, turn := range history {
		role := strings.ToLower(strings.TrimSpace(turn.Role))
		if role != "user" && role != "assistant" {
			continue
		}
		content := strings.TrimSpace(turn.Content)
		if content == "" {
			continue
		}
		cleaned = append(cleaned, AskHistoryTurn{
			Role:    role,
			Content: content,
		})
	}
	if len(cleaned) > maxMessages {
		cleaned = cleaned[len(cleaned)-maxMessages:]
	}
	total := 0
	startIdx := len(cleaned)
	for i := len(cleaned) - 1; i >= 0; i-- {
		r := utf8.RuneCountInString(cleaned[i].Content)
		if total+r > maxRunes {
			if i == len(cleaned)-1 {
				// Keep the single newest turn truncated cleanly if it exceeds maxRunes alone.
				cleaned[i].Content = truncateRunes(cleaned[i].Content, maxRunes)
				startIdx = i
			}
			break
		}
		total += r
		startIdx = i
	}
	if startIdx >= len(cleaned) {
		return nil
	}
	out := make([]AskHistoryTurn, len(cleaned)-startIdx)
	copy(out, cleaned[startIdx:])
	return out
}

// ContextualizeQuery rewrites a follow-up question into a standalone search query
// using recent history. If history is empty, it returns the trimmed query directly
// without an upstream LLM call. If the rewrite call fails, it degrades gracefully
// to the raw query without breaking retrieval.
func ContextualizeQuery(ctx context.Context, client *Client, ep ResolvedEndpoint, query string, history []AskHistoryTurn) (string, TokenUsage, error) {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" || len(history) == 0 || client == nil {
		return trimmed, TokenUsage{}, nil
	}
	var conv strings.Builder
	for _, turn := range history {
		fmt.Fprintf(&conv, "%s: %s\n", turn.Role, turn.Content)
	}
	temp := float32(0)
	maxTokens := 160
	req := ChatRequest{
		Messages: []ChatMessage{
			{
				Role: "system",
				Content: "Rewrite the latest user question into a concise standalone search query in the same language, " +
					"resolving pronouns or ellipsis from the conversation history. Output ONLY the standalone search query.",
			},
			{
				Role:    "user",
				Content: fmt.Sprintf("History:\n%s\nLatest question: %s", conv.String(), trimmed),
			},
		},
		Temperature:     &temp,
		MaxOutputTokens: &maxTokens,
	}
	resp, err := client.ChatCompletion(ctx, ep, req)
	if err != nil {
		return trimmed, TokenUsage{}, err
	}
	rewritten := strings.TrimSpace(resp.Content)
	rewritten = strings.Trim(rewritten, `"'`)
	if rewritten == "" || utf8.RuneCountInString(rewritten) > 400 {
		return trimmed, resp.Usage, nil
	}
	return rewritten, resp.Usage, nil
}

// SelectTopChunks filters hits by relevance threshold (when scores are present)
// and deduplicates by (kind, entityId, startBlockId) while preserving hit rank order.
func SelectTopChunks(hits []search.HybridChunkHit, maxChunks int, minScore float64) ([]search.HybridChunkHit, bool) {
	if len(hits) == 0 {
		return nil, false
	}
	if maxChunks <= 0 {
		maxChunks = DefaultRAGTopK
	}
	topScore := 0.0
	anyPositiveScore := false
	for _, h := range hits {
		if h.RankingScore > 0 {
			anyPositiveScore = true
		}
		if h.RankingScore > topScore {
			topScore = h.RankingScore
		}
	}
	if minScore > 0 && anyPositiveScore && topScore < minScore {
		return nil, false
	}

	selected := make([]search.HybridChunkHit, 0, min(maxChunks, len(hits)))
	seen := make(map[string]bool, len(hits))
	for _, h := range hits {
		if minScore > 0 && anyPositiveScore && h.RankingScore < minScore {
			continue
		}
		if strings.TrimSpace(h.Title) == "" && strings.TrimSpace(h.BodyText) == "" {
			continue
		}
		block := ""
		if h.StartBlockID != nil {
			block = *h.StartBlockID
		}
		dedupKey := h.Kind + "\x00" + h.EntityID + "\x00" + block
		if seen[dedupKey] {
			continue
		}
		seen[dedupKey] = true
		selected = append(selected, h)
		if len(selected) >= maxChunks {
			break
		}
	}
	return selected, len(selected) > 0
}

// BuildCitations builds deduplicated 1-based citation records from selected RAG chunks.
func BuildCitations(chunks []search.HybridChunkHit, includeRoute bool) []RAGCitation {
	if len(chunks) == 0 {
		return nil
	}
	citations := make([]RAGCitation, 0, len(chunks))
	seen := make(map[string]bool, len(chunks))
	for _, h := range chunks {
		blockKey := ""
		var blockPtr *string
		if h.StartBlockID != nil && strings.TrimSpace(*h.StartBlockID) != "" {
			b := strings.TrimSpace(*h.StartBlockID)
			blockKey = b
			blockPtr = &b
		}
		dedupKey := h.Kind + "\x00" + h.EntityID + "\x00" + blockKey
		if seen[dedupKey] {
			continue
		}
		seen[dedupKey] = true

		headingPath := make([]string, len(h.HeadingPath))
		copy(headingPath, h.HeadingPath)

		var routePtr *string
		if includeRoute && strings.TrimSpace(h.Route) != "" {
			r := strings.TrimSpace(h.Route)
			routePtr = &r
		}

		snippet := strings.TrimSpace(h.BodyText)
		if snippet == "" {
			snippet = strings.TrimSpace(h.Title)
		}
		snippet = truncateRunes(snippet, DefaultRAGCitationSnippetRunes)

		citations = append(citations, RAGCitation{
			Index:       len(citations) + 1,
			Kind:        h.Kind,
			ID:          h.EntityID,
			Title:       h.Title,
			HeadingPath: headingPath,
			BlockID:     blockPtr,
			Route:       routePtr,
			Snippet:     snippet,
		})
	}
	return citations
}

// BuildRAGChatRequest constructs a strictly grounded ChatRequest from trimmed history
// and retrieved Top-K documentation chunks.
func BuildRAGChatRequest(query string, history []AskHistoryTurn, chunks []search.HybridChunkHit, ep ResolvedEndpoint, locale string) ChatRequest {
	sysPrompt := "You are DocFabric's grounded documentation assistant. " +
		"Answer the user's question using ONLY the numbered Reference Chunks provided below. " +
		"Do not invent facts, APIs, parameters, URLs, or behaviors outside those chunks. " +
		"Cite supporting chunks inline using bracketed numbers like [1] or [2]. " +
		"If the provided chunks do NOT contain sufficient information to answer the question, respond starting with the exact prefix " +
		"`" + GroundedRefusalPrefix + " ` followed by a brief honest statement in the user's language that the documentation does not cover this question."
	if strings.TrimSpace(locale) != "" {
		sysPrompt += fmt.Sprintf(" Preferred response language locale: %s (unless the user explicitly wrote in another language).", strings.TrimSpace(locale))
	}

	var contextBlock strings.Builder
	contextBlock.WriteString("Reference Chunks (authoritative grounded evidence):\n")
	remaining := DefaultRAGContextRunes
	for i, c := range chunks {
		heading := strings.Join(c.HeadingPath, " > ")
		if heading == "" {
			heading = "(root)"
		}
		blockAnchor := ""
		if c.StartBlockID != nil && *c.StartBlockID != "" {
			blockAnchor = " #" + *c.StartBlockID
		}
		body := strings.TrimSpace(c.BodyText)
		if remaining <= 0 {
			body = ""
		} else {
			body = truncateRunes(body, min(DefaultRAGChunkRunes, remaining))
			remaining -= utf8.RuneCountInString(body)
		}
		fmt.Fprintf(&contextBlock, "\n[%d] (%s) %s | Section: %s%s\n%s\n",
			i+1, c.Kind, strings.TrimSpace(c.Title), heading, blockAnchor, body)
	}

	messages := make([]ChatMessage, 0, 2+len(history))
	messages = append(messages, ChatMessage{Role: "system", Content: sysPrompt})
	for _, turn := range history {
		messages = append(messages, ChatMessage{Role: turn.Role, Content: turn.Content})
	}
	messages = append(messages, ChatMessage{
		Role:    "user",
		Content: fmt.Sprintf("%s\nUser Question: %s", contextBlock.String(), strings.TrimSpace(query)),
	})

	return ChatRequest{
		Messages:        messages,
		Temperature:     ep.Temperature,
		MaxOutputTokens: ep.MaxOutputTokens,
	}
}

// ParseRAGRefusalPrefix checks whether the assistant output began with GroundedRefusalPrefix.
func ParseRAGRefusalPrefix(content string) (bool, string) {
	trimmed := strings.TrimSpace(content)
	if strings.HasPrefix(trimmed, GroundedRefusalPrefix) {
		cleaned := strings.TrimSpace(strings.TrimPrefix(trimmed, GroundedRefusalPrefix))
		return true, cleaned
	}
	return false, content
}

// DefaultGroundedRefusalMessage returns an honest zero-evidence refusal message.
func DefaultGroundedRefusalMessage(locale string, query string) string {
	lower := strings.ToLower(strings.TrimSpace(locale))
	if strings.HasPrefix(lower, "zh") || containsCJK(query) {
		return "当前文档未覆盖该问题，未找到可靠依据。"
	}
	return "No reliable supporting evidence was found in the available documentation for this question."
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(strings.TrimSpace(s))
	if len(runes) <= maxRunes {
		return string(runes)
	}
	if maxRunes <= 3 {
		return string(runes[:maxRunes])
	}
	return strings.TrimSpace(string(runes[:maxRunes-3])) + "..."
}

func containsCJK(s string) bool {
	for _, r := range s {
		if (r >= 0x4E00 && r <= 0x9FFF) || (r >= 0x3400 && r <= 0x4DBF) {
			return true
		}
	}
	return false
}
