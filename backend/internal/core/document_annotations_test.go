package core

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestParseAnnotationAnchorAndContext(t *testing.T) {
	kind, payload, reject := parseAnnotationAnchor(json.RawMessage(`{
		"kind":"text_range",
		"startBlockId":"b1",
		"endBlockId":"b2",
		"exactText":"hello world",
		"prefix":"pre ",
		"suffix":" suf",
		"startOffset":0,
		"endOffset":11
	}`))
	if reject != nil || kind != "text_range" || len(payload) == 0 {
		t.Fatalf("unexpected text_range parse result: kind=%q reject=%+v", kind, reject)
	}

	kind, payload, reject = parseAnnotationAnchor(json.RawMessage(`{
		"kind":"block",
		"blockId":"b3",
		"blockType":"mermaidBlock",
		"excerpt":"flowchart LR"
	}`))
	if reject != nil || kind != "block" || len(payload) == 0 {
		t.Fatalf("unexpected block parse result: kind=%q reject=%+v", kind, reject)
	}

	// Reject unknown extra field on text_range anchor (additionalProperties: false).
	_, _, reject = parseAnnotationAnchor(json.RawMessage(`{
		"kind":"text_range",
		"startBlockId":"b1",
		"endBlockId":"b1",
		"exactText":"hello",
		"prefix":"",
		"suffix":"",
		"startOffset":0,
		"endOffset":5,
		"extra":"bad"
	}`))
	if reject == nil || reject.status != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for extra anchor property, got %+v", reject)
	}

	// Reject exactText > 1000 runes.
	longText := strings.Repeat("字", 1001)
	rawLong, _ := json.Marshal(map[string]any{
		"kind":         "text_range",
		"startBlockId": "b1",
		"endBlockId":   "b1",
		"exactText":    longText,
		"prefix":       "",
		"suffix":       "",
		"startOffset":  0,
		"endOffset":    1001,
	})
	if _, _, reject = parseAnnotationAnchor(rawLong); reject == nil || reject.status != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for exactText > 1000 runes, got %+v", reject)
	}

	// Reject negative offset.
	if _, _, reject = parseAnnotationAnchor(json.RawMessage(`{
		"kind":"text_range",
		"startBlockId":"b1",
		"endBlockId":"b1",
		"exactText":"hi",
		"prefix":"",
		"suffix":"",
		"startOffset":-1,
		"endOffset":2
	}`)); reject == nil || reject.status != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for negative offset, got %+v", reject)
	}

	// AnchorContext null -> empty JSON object -> decodes as null.
	ctxBytes, reject := parseAnnotationAnchorContext(map[string]json.RawMessage{"anchorContext": json.RawMessage(`null`)})
	if reject != nil || string(ctxBytes) != "{}" {
		t.Fatalf("unexpected null anchorContext: %s reject=%+v", ctxBytes, reject)
	}
	decoded, err := decodeAnnotationAnchorContext(ctxBytes)
	if err != nil || !decoded.IsNull() {
		t.Fatalf("expected null decoded anchorContext, got %+v err=%v", decoded, err)
	}
}

func TestAnnotationInboxCursorRoundTrip(t *testing.T) {
	in := annotationInboxCursor{
		LastActivityAtUnixMicro: 1796112345678901,
		ThreadID:                "at_01jf00000000000001",
		ProjectID:               "p_01",
		Limit:                   20,
		Scope:                   "mentioned",
		Status:                  "open",
		UnreadOnly:              true,
		Principal:               "u_1",
		PermissionGeneration:    42,
	}
	token := encodeAnnotationInboxCursor(in)
	out, ok := decodeAnnotationInboxCursor(token)
	if !ok || out != in {
		t.Fatalf("cursor round-trip mismatch: ok=%v got=%+v want=%+v", ok, out, in)
	}
	if _, ok := decodeAnnotationInboxCursor("!!!bad!!!"); ok {
		t.Fatal("expected invalid cursor decode failure")
	}
}
