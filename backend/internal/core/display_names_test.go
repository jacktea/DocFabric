package core

import (
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func TestExtractBlockExcerptAndMasking(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "b-heading-1",
				"attrs":   map[string]any{"level": float64(2)},
				"content": []any{map[string]any{"type": "text", "text": "部署前置条件"}},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "b-para-1",
				"content": []any{
					map[string]any{"type": "text", "text": "请先阅读  安全配置手册  完成密钥初始化。"},
				},
			},
			map[string]any{
				"type":  "snippetRef",
				"id":    "b-snip-1",
				"attrs": map[string]any{"snippetId": "sn_1", "revision": float64(1)},
			},
			map[string]any{
				"type":  "tab",
				"id":    "b-tab-1",
				"attrs": map[string]any{"label": "生产环境"},
				"content": []any{
					map[string]any{
						"type":  "documentRef",
						"id":    "b-docref-1",
						"attrs": map[string]any{"documentId": "d_target"},
					},
				},
			},
		},
	}

	if got := extractBlockExcerpt(body, "b-para-1", "/content/1"); got != "请先阅读 安全配置手册 完成密钥初始化。" {
		t.Fatalf("paragraph excerpt = %q", got)
	}
	if got := extractBlockExcerpt(body, "b-snip-1", "/content/2"); got != "章节「部署前置条件」" {
		t.Fatalf("void snippetRef excerpt = %q", got)
	}
	if got := extractBlockExcerpt(body, "b-docref-1", "/content/3/content/0"); got != "选项卡「生产环境」" {
		t.Fatalf("nested documentRef excerpt = %q", got)
	}

	longText := strings.Repeat("文档摘要内容", 20)
	longBody := map[string]any{
		"type": "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "b-long",
				"content": []any{map[string]any{"type": "text", "text": longText}},
			},
		},
	}
	truncated := extractBlockExcerpt(longBody, "b-long", "/content/0")
	if len([]rune(truncated)) != maxBlockExcerptRunes || !strings.HasSuffix(truncated, "…") {
		t.Fatalf("expected %d runes with ellipsis, got %q (%d runes)", maxBlockExcerptRunes, truncated, len([]rune(truncated)))
	}

	// Strict permission-mask invariant: target_unavailable must mask both
	// targetTitle and blockExcerpt to null even when sourceBody has text.
	masked := healthIssue(
		healthRef{
			referenceType: coreapi.HealthReferenceTypeDocumentReference,
			targetID:      "d_secret",
			blockID:       "b-para-1",
			pointer:       "/content/1/marks/0",
		},
		coreapi.HealthIssueReasonTargetUnavailable,
		coreapi.HealthIssueStatusBroken,
		"Source Title",
		"Secret Target Title Should Never Leak",
		body,
	)
	if !masked.TargetTitle.IsNull() {
		t.Fatalf("expected masked TargetTitle to be null, got %#v", masked.TargetTitle)
	}
	if !masked.BlockExcerpt.IsNull() {
		t.Fatalf("expected masked BlockExcerpt to be null, got %#v", masked.BlockExcerpt)
	}
	if v, err := masked.SourceTitle.Get(); err != nil || v != "Source Title" {
		t.Fatalf("expected SourceTitle preserved, got %q (%v)", v, err)
	}

	// Readable target (e.g. target_unapproved) keeps both targetTitle and blockExcerpt.
	unapproved := healthIssue(
		healthRef{
			referenceType: coreapi.HealthReferenceTypeDocumentReference,
			targetID:      "d_unapproved",
			blockID:       "b-para-1",
			pointer:       "/content/1/marks/0",
		},
		coreapi.HealthIssueReasonTargetUnapproved,
		coreapi.HealthIssueStatusBroken,
		"Source Title",
		"Unapproved Target Title",
		body,
	)
	if v, err := unapproved.TargetTitle.Get(); err != nil || v != "Unapproved Target Title" {
		t.Fatalf("expected TargetTitle, got %q (%v)", v, err)
	}
	if v, err := unapproved.BlockExcerpt.Get(); err != nil || v != "请先阅读 安全配置手册 完成密钥初始化。" {
		t.Fatalf("expected BlockExcerpt, got %q (%v)", v, err)
	}
}
