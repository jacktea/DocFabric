package core

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestTruncateSnippetRunes_PreservesValidUTF8(t *testing.T) {
	// 200 Chinese characters (~600 UTF-8 bytes)
	chinese := strings.Repeat("文档系统安全加固", 25)
	got := truncateSnippetRunes(chinese, 160)
	if !utf8.ValidString(got) {
		t.Fatalf("truncated Chinese snippet is not valid UTF-8: %q", got)
	}
	if !strings.HasSuffix(got, "...") {
		t.Fatalf("expected ellipsis suffix on truncated snippet, got %q", got)
	}
	if len([]rune(strings.TrimSuffix(got, "..."))) != 160 {
		t.Fatalf("expected 160 runes before ellipsis, got %d", len([]rune(strings.TrimSuffix(got, "..."))))
	}

	// Short multi-byte string below rune cap must remain untouched even if byte length > maxRunes.
	shortMixed := strings.Repeat("中", 100) // 300 bytes, 100 runes
	if untouched := truncateSnippetRunes(shortMixed, 160); untouched != shortMixed {
		t.Fatalf("expected short multibyte text untouched, got len=%d", len(untouched))
	}
}

func TestPublicHeadLRUBoundsAndETag304Responses(t *testing.T) {
	lru := newPublicHeadLRU(2)
	for _, id := range []string{"b1:sha1", "b2:sha2", "b3:sha3"} {
		lru.put(cachedPublicHead{
			key:        id,
			objectETag: `"etag-` + id + `"`,
			objectSize: 128,
			head:       &publicHead{build: id},
		})
		// Touch b1:sha1 right after adding b2 so b2 becomes oldest.
		if id == "b2:sha2" {
			_, _ = lru.get("b1:sha1")
		}
	}
	if _, ok := lru.get("b2:sha2"); ok {
		t.Fatal("expected least-recently-used key b2:sha2 to be evicted")
	}
	if _, ok := lru.get("b1:sha1"); !ok {
		t.Fatal("expected recently touched key b1:sha1 to remain cached")
	}
	if _, ok := lru.get("b3:sha3"); !ok {
		t.Fatal("expected newest key b3:sha3 to remain cached")
	}

	etag := `"deadbeef"`
	if !ifNoneMatchMatchesPublic(etag, etag) || !ifNoneMatchMatchesPublic(`W/"other", *`, etag) {
		t.Fatal("expected matching If-None-Match header to validate")
	}
	if ifNoneMatchMatchesPublic(`"different"`, etag) || ifNoneMatchMatchesPublic("", etag) {
		t.Fatal("unexpected If-None-Match match")
	}

	rec304 := httptest.NewRecorder()
	if err := (publicResource304Response{
		ETag:         etag,
		CacheControl: "public, max-age=60",
	}).VisitGetPublicSitePublicationResourceResponse(rec304); err != nil {
		t.Fatal(err)
	}
	if rec304.Code != http.StatusNotModified || rec304.Header().Get("ETag") != etag || rec304.Body.Len() != 0 {
		t.Fatalf("unexpected 304 response: code=%d headers=%v bodyLen=%d", rec304.Code, rec304.Header(), rec304.Body.Len())
	}
}
