package ai

import (
	"context"
	"strings"
)

// AuthoringContextRequest describes the authoring entity and scope passed to
// an AuthoringContextProvider implementation.
type AuthoringContextRequest struct {
	OrganizationID      string
	ProjectID           string
	TargetType          string // "document" or "faq"
	EntityID            string
	Locale              string
	Title               string
	Body                map[string]any
	Action              string
	Instruction         string
	SelectedText        string
	SurroundingContext  string
	TargetLocale        string
	Tone                string
	UseProjectKnowledge bool
	ActorUserID         string
}

// AuthoringKnowledgeMeta describes whether optional project knowledge
// retrieval was requested, succeeded, or gracefully degraded.
type AuthoringKnowledgeMeta struct {
	KnowledgeRequested bool    `json:"knowledgeRequested"`
	KnowledgeAvailable bool    `json:"knowledgeAvailable"`
	DegradedReason     *string `json:"degradedReason"`
}

// AuthoringContext holds bounded, sanitized context injected into the LLM
// prompt without crossing Space/Project authorization boundaries.
type AuthoringContext struct {
	TargetTitle     string
	OutlineHeadings []string
	LocalExcerpt    string
	KnowledgeChunks []AuthoringCitationSnippet
	Meta            AuthoringKnowledgeMeta
}

// AuthoringCitationSnippet holds a compact retrieved snippet returned by future
// RAG context providers (Phase B, P9-T008).
type AuthoringCitationSnippet struct {
	Kind        string
	ID          string
	Title       string
	HeadingPath []string
	BlockID     string
	Snippet     string
}

// AuthoringContextProvider resolves authoring context for a Document or FAQ
// target. Phase A (P9-T003) uses DefaultAuthoringContextProvider reading only
// the current entity's title, heading outline, and local context; Phase B
// (P9-T008) swaps in a RAG-backed provider with caller-scoped ACL filtering.
type AuthoringContextProvider interface {
	ResolveAuthoringContext(ctx context.Context, req AuthoringContextRequest) (AuthoringContext, error)
}

// DefaultAuthoringContextProvider is the Phase A authoring context slot
// implementation. It relies solely on the target Document/FAQ and safely
// degrades when useProjectKnowledge=true without failing or requiring embeddings.
type DefaultAuthoringContextProvider struct{}

// ResolveAuthoringContext extracts bounded current-entity headings and local text,
// degrading gracefully when project-level RAG knowledge is requested in Phase A.
func (DefaultAuthoringContextProvider) ResolveAuthoringContext(_ context.Context, req AuthoringContextRequest) (AuthoringContext, error) {
	headings := ExtractKDocHeadings(req.Body, 24)
	local := strings.TrimSpace(req.SurroundingContext)
	if local == "" {
		local = ExtractKDocPlainExcerpt(req.Body, 2000)
	}
	meta := AuthoringKnowledgeMeta{
		KnowledgeRequested: req.UseProjectKnowledge,
		KnowledgeAvailable: false,
	}
	if req.UseProjectKnowledge {
		reason := "project_knowledge_not_enabled"
		meta.DegradedReason = &reason
	}
	return AuthoringContext{
		TargetTitle:     strings.TrimSpace(req.Title),
		OutlineHeadings: headings,
		LocalExcerpt:    local,
		Meta:            meta,
	}, nil
}

// ExtractKDocHeadings returns up to maxItems heading strings from a KDoc V1 body.
func ExtractKDocHeadings(body map[string]any, maxItems int) []string {
	if len(body) == 0 || maxItems <= 0 {
		return nil
	}
	var out []string
	var walk func(nodes any)
	walk = func(nodes any) {
		slice, ok := nodes.([]any)
		if !ok {
			return
		}
		for _, item := range slice {
			if len(out) >= maxItems {
				return
			}
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if stringValue(m["type"]) == "heading" {
				if txt := strings.TrimSpace(collectInlineText(m["content"])); txt != "" {
					out = append(out, txt)
				}
			}
			if child, ok := m["content"]; ok {
				walk(child)
			}
		}
	}
	walk(body["content"])
	return out
}

// ExtractKDocPlainExcerpt extracts bounded plain text from a KDoc V1 body for
// authoring context windows.
func ExtractKDocPlainExcerpt(body map[string]any, maxRunes int) string {
	if len(body) == 0 || maxRunes <= 0 {
		return ""
	}
	var parts []string
	total := 0
	var walk func(nodes any)
	walk = func(nodes any) {
		slice, ok := nodes.([]any)
		if !ok {
			return
		}
		for _, item := range slice {
			if total >= maxRunes {
				return
			}
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			t := stringValue(m["type"])
			if t == "paragraph" || t == "heading" {
				if txt := strings.TrimSpace(collectInlineText(m["content"])); txt != "" {
					parts = append(parts, txt)
					total += len([]rune(txt))
				}
				continue
			}
			if child, ok := m["content"]; ok {
				walk(child)
			}
		}
	}
	walk(body["content"])
	joined := strings.Join(parts, "\n")
	runes := []rune(joined)
	if len(runes) > maxRunes {
		return strings.TrimSpace(string(runes[:maxRunes]))
	}
	return joined
}

func collectInlineText(nodes any) string {
	slice, ok := nodes.([]any)
	if !ok {
		return ""
	}
	var b strings.Builder
	for _, item := range slice {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		switch stringValue(m["type"]) {
		case "text":
			b.WriteString(stringValue(m["text"]))
		case "hardBreak":
			b.WriteByte(' ')
		}
	}
	return b.String()
}
