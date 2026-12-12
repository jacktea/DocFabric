package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// TestP8T025SiteBuildLatestTraversesEveryPage proves --publication latest no
// longer stops at the old silent 100-page ceiling: the maximum snapshotNo sits
// on the last page of a 150-page list.
func TestP8T025SiteBuildLatestTraversesEveryPage(t *testing.T) {
	const totalPages = 150
	const pageSize = 100
	var latestPublication string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/sites/sit_1/publications":
			page := 0
			if raw := r.URL.Query().Get("cursor"); raw != "" {
				value, err := strconv.Atoi(raw)
				if err != nil {
					t.Errorf("bad cursor %q", raw)
					http.Error(w, "bad cursor", http.StatusBadRequest)
					return
				}
				page = value
			}
			items := make([]map[string]any, 0, pageSize)
			for i := 0; i < pageSize; i++ {
				number := page*pageSize + i + 1
				id := fmt.Sprintf("pub_%05d", number)
				if number == totalPages*pageSize {
					latestPublication = id
				}
				items = append(items, map[string]any{
					"publicationId": id, "siteId": "sit_1", "projectId": "prj_1",
					"snapshotNo": number, "summary": map[string]any{},
				})
			}
			var next any
			if page+1 < totalPages {
				next = strconv.Itoa(page + 1)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"items": items, "nextCursor": next, "total": totalPages * pageSize,
			})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/builds"):
			writeJSON(w, http.StatusCreated, map[string]any{
				"buildId": "bld_1", "publicationId": latestPublication, "siteId": "sit_1", "projectId": "prj_1",
				"state": "queued", "warnings": []any{}, "error": nil, "artifact": nil, "history": []any{},
			})
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	server := httptest.NewServer(handler)
	defer server.Close()

	result := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"site", "build", "--site", "sit_1", "--publication", "latest", "--no-wait")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	if !strings.Contains(result.stdout, `"publicationId":"pub_15000"`) {
		t.Fatalf("latest publication was not resolved past page 100: %s", result.stdout)
	}
}

// TestP8T025FindAPIDefinitionTraversesEveryPage ensures --create cannot insert
// a duplicate identity because the slug sat beyond the former 100-page cutoff.
func TestP8T025FindAPIDefinitionTraversesEveryPage(t *testing.T) {
	const totalPages = 150
	const pageSize = 100
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/projects/prj_1/api-definitions" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		page := 0
		if raw := r.URL.Query().Get("cursor"); raw != "" {
			value, err := strconv.Atoi(raw)
			if err != nil {
				t.Errorf("bad cursor %q", raw)
				return
			}
			page = value
		}
		items := make([]map[string]any, 0, pageSize)
		for i := 0; i < pageSize; i++ {
			number := page*pageSize + i + 1
			slug := fmt.Sprintf("api-%05d", number)
			if number == totalPages*pageSize {
				slug = "target-slug"
			}
			items = append(items, map[string]any{
				"apiDefinitionId": fmt.Sprintf("apid_%05d", number), "slug": slug, "name": slug,
			})
		}
		var next any
		if page+1 < totalPages {
			next = strconv.Itoa(page + 1)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"items": items, "nextCursor": next, "total": totalPages * pageSize,
		})
	})
	server := httptest.NewServer(handler)
	defer server.Close()

	client := &Client{BaseURL: server.URL + "/api/v1", Token: "test", HTTP: server.Client()}
	found, err := findAPIDefinition(context.Background(), client, "prj_1", "target-slug")
	if err != nil {
		t.Fatal(err)
	}
	if found == nil || found.Slug != "target-slug" {
		t.Fatalf("findAPIDefinition = %#v, want the last-page identity", found)
	}
}

func TestP8T025WalkListPagesRejectsRepeatedCursor(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"items": []map[string]any{}, "nextCursor": "same", "total": 1000,
		})
	}))
	defer server.Close()
	client := &Client{BaseURL: server.URL + "/api/v1", Token: "test", HTTP: server.Client()}
	err := walkListPages(context.Background(), client, "/items?limit=100",
		func(body []byte) ([]map[string]any, *string, *int, error) {
			var list struct {
				Items      []map[string]any `json:"items"`
				NextCursor *string          `json:"nextCursor"`
				Total      *int             `json:"total"`
			}
			if err := json.Unmarshal(body, &list); err != nil {
				return nil, nil, nil, err
			}
			return list.Items, list.NextCursor, list.Total, nil
		},
		func([]map[string]any) (bool, error) { return false, nil })
	if err == nil || !strings.Contains(err.Error(), "repeated cursor") {
		t.Fatalf("err = %v, want repeated-cursor failure", err)
	}
}

func TestP8T025ConverterOutputIsBounded(t *testing.T) {
	buffer := &cappedBuffer{limit: 16}
	if n, err := buffer.Write([]byte(strings.Repeat("x", 24))); err != nil || n != 24 {
		t.Fatalf("Write = %d, %v", n, err)
	}
	if got := buffer.String(); !strings.Contains(got, "output truncated") || len(got) > 40 {
		t.Fatalf("bounded output = %q", got)
	}
}
