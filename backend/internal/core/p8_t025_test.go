package core

import (
	"bytes"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestP8T025OversizedJSONBodyClassificationAndDrawings413(t *testing.T) {
	body := `{"name":"` + strings.Repeat("x", 1<<20) + `"}`
	req := httptest.NewRequest("POST", "/api/v1/projects/prj_1", bytes.NewReader([]byte(body)))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	_, status := readJSONObject(rec, req, 1<<20)
	if status != readBodyTooLarge {
		t.Fatalf("status = %v, want readBodyTooLarge", status)
	}
	// Undeclared generic endpoints keep the published 400 caliber.
	generic := httptest.NewRecorder()
	writeReadBodyProblem(generic, status, false)
	if generic.Code != 400 {
		t.Fatalf("generic status code = %d, want 400", generic.Code)
	}
	// Drawing create/revision do declare 413 DRAWING_PAYLOAD_TOO_LARGE.
	drawing := httptest.NewRecorder()
	writeReadBodyProblem(drawing, status, true)
	if drawing.Code != 413 {
		t.Fatalf("drawing status code = %d, want 413", drawing.Code)
	}
	if !strings.Contains(drawing.Body.String(), "DRAWING_PAYLOAD_TOO_LARGE") {
		t.Fatalf("body = %s", drawing.Body.String())
	}
}

func TestP8T025MalformedJSONBodyStays400(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/v1/projects/prj_1", strings.NewReader(`{"name":`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	_, status := readJSONObject(rec, req, 1<<20)
	if status != readBodyMalformed {
		t.Fatalf("status = %v, want readBodyMalformed", status)
	}
	out := httptest.NewRecorder()
	writeReadBodyProblem(out, status, false)
	if out.Code != 400 {
		t.Fatalf("status code = %d, want 400", out.Code)
	}
}
