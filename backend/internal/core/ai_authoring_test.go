package core

import (
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/ai"
)

func TestBuildAuthoringChatRequest_SeparatesTargetFromReferenceContext(t *testing.T) {
	for _, action := range []string{"polish", "rewrite", "expand", "shorten", "fix_grammar"} {
		prepared := preparedAuthoringStream{
			req: parsedAuthoringStreamRequest{
				targetType:   "document",
				locale:       "zh-CN",
				action:       action,
				selectedText: "领域是业务问题的边界，需要先划清范围再建模。",
			},
		}
		authCtx := ai.AuthoringContext{
			TargetTitle:     "领域模型设计",
			OutlineHeadings: []string{"领域介绍", "什么是领域", "什么是领域对象", "实体", "值对象", "聚合根"},
			LocalExcerpt:    "上下文中的其他段落。",
		}

		req := buildAuthoringChatRequest(prepared, authCtx)
		if len(req.Messages) != 2 {
			t.Fatalf("%s: expected 2 messages, got %d", action, len(req.Messages))
		}
		sys := req.Messages[0].Content
		usr := req.Messages[1].Content

		if !strings.Contains(sys, "Output ONLY the direct replacement for SelectedText") {
			t.Fatalf("%s: system prompt missing selection replacement boundary: %s", action, sys)
		}
		if !strings.Contains(usr, "<<<SELECTED_TEXT>>>") || !strings.Contains(usr, "<<<REFERENCE_CONTEXT>>>") {
			t.Fatalf("%s: user prompt missing target/reference delimiters: %s", action, usr)
		}
		if strings.Contains(usr, "Outline:") || strings.Contains(usr, "什么是领域对象") {
			t.Fatalf("%s: selection transform prompt must omit document Outline so model does not regenerate whole doc: %s", action, usr)
		}
		if strings.Contains(usr, "SurroundingContext:") || strings.Contains(usr, "上下文中的其他段落") {
			t.Fatalf("%s: selection transform prompt must omit SurroundingContext so model stays bounded to SelectedText: %s", action, usr)
		}
	}
}

func TestBuildAuthoringChatRequest_DraftAndContinueKeepContextAndInsertBoundary(t *testing.T) {
	for _, action := range []string{"draft", "continue"} {
		prepared := preparedAuthoringStream{
			req: parsedAuthoringStreamRequest{
				targetType:   "document",
				locale:       "zh-CN",
				action:       action,
				instruction:  "补充一段总结",
				selectedText: "前置段落",
			},
		}
		authCtx := ai.AuthoringContext{
			TargetTitle:     "领域模型设计",
			OutlineHeadings: []string{"领域介绍", "小结"},
			LocalExcerpt:    "前置上下文。",
		}
		req := buildAuthoringChatRequest(prepared, authCtx)
		sys := req.Messages[0].Content
		usr := req.Messages[1].Content
		if !strings.Contains(sys, "Output ONLY the new content to insert") {
			t.Fatalf("%s: system prompt missing insert boundary: %s", action, sys)
		}
		if !strings.Contains(usr, "Outline:") || !strings.Contains(usr, "SurroundingContext:") {
			t.Fatalf("%s: insert action should retain outline & surrounding context: %s", action, usr)
		}
	}
}

func TestBuildAuthoringChatRequest_DocumentScopeTargetsWholeDocument(t *testing.T) {
	prepared := preparedAuthoringStream{
		req: parsedAuthoringStreamRequest{
			targetType:   "document",
			locale:       "zh-CN",
			action:       "polish",
			scope:        "document",
			selectedText: "# 介绍\n\n这是整篇文档的正文。",
		},
	}
	authCtx := ai.AuthoringContext{
		TargetTitle:     "领域模型设计",
		OutlineHeadings: []string{"介绍", "核心概念"},
	}
	req := buildAuthoringChatRequest(prepared, authCtx)
	sys := req.Messages[0].Content
	usr := req.Messages[1].Content
	if !strings.Contains(sys, "Output ONLY the complete updated document body") {
		t.Fatalf("expected whole-document system prompt, got: %s", sys)
	}
	if !strings.Contains(usr, "Scope: document") || !strings.Contains(usr, "<<<DOCUMENT_BODY>>>") {
		t.Fatalf("expected document scope markers, got: %s", usr)
	}
	if !strings.Contains(usr, "Outline: 介绍 | 核心概念") {
		t.Fatalf("expected document outline in context, got: %s", usr)
	}
}

func TestBuildAuthoringChatRequest_InjectsProjectKnowledgeContext(t *testing.T) {
	chunks := []ai.AuthoringCitationSnippet{
		{
			Kind:        "document",
			ID:          "doc-auth-01",
			Title:       "Token Auth Guide",
			HeadingPath: []string{"API Security", "Bearer Tokens"},
			BlockID:     "blk-token-9",
			Snippet:     "Always exchange refresh tokens before expiration.",
		},
	}

	// Selection / insert scope
	selReq := buildAuthoringChatRequest(preparedAuthoringStream{
		req: parsedAuthoringStreamRequest{
			targetType:   "document",
			locale:       "en",
			action:       "draft",
			instruction:  "Add token rotation warning",
			selectedText: "Rotate tokens regularly.",
		},
	}, ai.AuthoringContext{
		TargetTitle:     "Auth Overview",
		OutlineHeadings: []string{"Overview"},
		KnowledgeChunks: chunks,
	})
	if !strings.Contains(selReq.Messages[1].Content, "<<<PROJECT_KNOWLEDGE>>>") ||
		!strings.Contains(selReq.Messages[1].Content, "#blk-token-9") ||
		!strings.Contains(selReq.Messages[1].Content, "Always exchange refresh tokens before expiration.") {
		t.Fatalf("expected project knowledge block in selection prompt, got: %s", selReq.Messages[1].Content)
	}

	// Document scope
	docReq := buildAuthoringChatRequest(preparedAuthoringStream{
		req: parsedAuthoringStreamRequest{
			targetType:   "document",
			locale:       "en",
			action:       "polish",
			scope:        "document",
			selectedText: "# Overview\n\nRotate tokens regularly.",
		},
	}, ai.AuthoringContext{
		TargetTitle:     "Auth Overview",
		OutlineHeadings: []string{"Overview"},
		KnowledgeChunks: chunks,
	})
	if !strings.Contains(docReq.Messages[1].Content, "<<<PROJECT_KNOWLEDGE>>>") ||
		!strings.Contains(docReq.Messages[1].Content, "Token Auth Guide | API Security > Bearer Tokens #blk-token-9") {
		t.Fatalf("expected project knowledge block in document prompt, got: %s", docReq.Messages[1].Content)
	}
}

func TestBuildAuthoringChatRequest_IncludesStepsContainerRules(t *testing.T) {
	for _, scope := range []string{"", "document"} {
		req := buildAuthoringChatRequest(preparedAuthoringStream{
			req: parsedAuthoringStreamRequest{
				targetType:   "document",
				locale:       "zh-CN",
				action:       "structurize",
				scope:        scope,
				selectedText: "1. 第一步\n2. 第二步",
			},
		}, ai.AuthoringContext{TargetTitle: "操作指南"})
		sys := req.Messages[0].Content
		if !strings.Contains(sys, ":::step[Title] ... :::") || !strings.Contains(sys, "never put a single ordered list inside :::steps") {
			t.Fatalf("scope=%q missing explicit :::steps/:::step format rules in system prompt: %s", scope, sys)
		}
	}
}
