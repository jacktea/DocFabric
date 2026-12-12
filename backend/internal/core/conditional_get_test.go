package core

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestConditionalGETOperations keeps the operations the server answers
// conditionally in step with testdata/conditional_get.json, which the contract
// test holds against the OpenAPI document, and checks that every operation it
// names is really dispatched by the Core router.
func TestConditionalGETOperations(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "conditional_get.json"))
	if err != nil {
		t.Fatal(err)
	}
	type entry struct {
		OperationID string `json:"operationId"`
		Operation   string `json:"operation"`
	}
	var table struct {
		Document []entry `json:"document"`
		Bytes    []entry `json:"bytes"`
	}
	if err = json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	seen := map[string]entry{}
	for _, list := range [][]entry{table.Document, table.Bytes} {
		for _, e := range list {
			if e.OperationID == "" || e.Operation == "" {
				t.Fatalf("incomplete entry %+v", e)
			}
			if other, dup := seen[e.OperationID]; dup && other.Operation != e.Operation {
				t.Fatalf("%s named twice with different operations", e.OperationID)
			}
			seen[e.OperationID] = e
		}
	}
	document := map[string]bool{}
	for _, e := range table.Document {
		document[e.Operation] = true
	}
	if len(document) != len(conditionalGET) {
		t.Fatalf("testdata names %d document operations, the server answers %d", len(document), len(conditionalGET))
	}
	for operation := range conditionalGET {
		if !document[operation] {
			t.Errorf("server answers %s conditionally, testdata does not name it", operation)
		}
	}
	// Every operation is dispatched: a router literal or a constant of this
	// package, whose definition carries the same quoted literal.
	var source strings.Builder
	files, _ := filepath.Glob("*.go")
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		data, readErr := os.ReadFile(file)
		if readErr != nil {
			t.Fatal(readErr)
		}
		source.Write(data)
	}
	for _, e := range table.Bytes {
		if !strings.Contains(source.String(), `"`+e.Operation+`"`) {
			t.Errorf("%s: no router operation %q", e.OperationID, e.Operation)
		}
	}
}

func TestNotModifiedMatchesExactlyOneStrongETag(t *testing.T) {
	cases := []struct {
		name, header, etag string
		want               bool
	}{
		{"the same tag", `"abc"`, `"abc"`, true},
		{"another tag", `"abd"`, `"abc"`, false},
		{"a list", `"abc", "abd"`, `"abc"`, false},
		{"a weak tag", `W/"abc"`, `"abc"`, false},
		{"the wildcard", `*`, `"abc"`, false},
		{"absent", ``, `"abc"`, false},
		{"an untagged representation", `"abc"`, ``, false},
	}
	for _, tc := range cases {
		request := &http.Request{Header: http.Header{}}
		if tc.header != "" {
			request.Header.Set("If-None-Match", tc.header)
		}
		session := &projectSession{wire: &projectWire{request: request}}
		if got := session.notModified(tc.etag); got != tc.want {
			t.Errorf("%s: notModified = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestNotModifiedResponseWritesValidatorsOnly(t *testing.T) {
	for _, cacheControl := range []string{"", immutableCacheControl} {
		recorder := httptest.NewRecorder()
		if err := notModifiedResponse(`"abc"`, cacheControl).write(recorder); err != nil {
			t.Fatal(err)
		}
		want := cacheControl
		if want == "" {
			want = "no-store"
		}
		if recorder.Code != http.StatusNotModified || recorder.Body.Len() != 0 ||
			recorder.Header().Get("ETag") != `"abc"` || recorder.Header().Get("Cache-Control") != want ||
			recorder.Header().Get("Content-Type") != "" {
			t.Errorf("304 with cache-control %q: status %d, headers %v, body %q",
				cacheControl, recorder.Code, recorder.Header(), recorder.Body.String())
		}
	}
}

func TestImmutableObjectResponseCarriesItsDigestAndCaching(t *testing.T) {
	// A caller holding the bytes is answered before object storage is read.
	request := &http.Request{Header: http.Header{"If-None-Match": {objectETag("ffa")}}}
	session := &projectSession{wire: &projectWire{request: request}}
	response, done := session.notModifiedObject("ffa")
	if !done || response.status != http.StatusNotModified || response.etag != `"ffa"` || response.cacheControl != immutableCacheControl {
		t.Fatalf("conditional object answer = %+v, done %v", response, done)
	}
	if _, done = session.notModifiedObject("ffb"); done {
		t.Fatal("another object's tag was answered 304")
	}
	recorder := httptest.NewRecorder()
	if err := (&projectResponse{status: http.StatusOK, body: map[string]string{"a": "b"}, etag: objectETag("ffa"), cacheControl: immutableCacheControl}).write(recorder); err != nil {
		t.Fatal(err)
	}
	if recorder.Header().Get("Cache-Control") != immutableCacheControl || recorder.Header().Get("ETag") != `"ffa"` ||
		recorder.Header().Get("Content-Type") != "application/json" || recorder.Body.String() != `{"a":"b"}`+"\n" {
		t.Fatalf("immutable answer: status %d, headers %v, body %q", recorder.Code, recorder.Header(), recorder.Body.String())
	}
}

func TestRawObjectResponseCarriesItsTag(t *testing.T) {
	// A drawing revision's SVG is answered as raw bytes; its tag must be
	// written on that path too, or a client could never revalidate it.
	recorder := httptest.NewRecorder()
	response := &projectResponse{status: http.StatusOK, etag: objectETag("ffc"), raw: []byte("<svg/>"), contentType: "image/svg+xml",
		headers: map[string]string{"Cache-Control": immutableCacheControl}}
	if err := response.write(recorder); err != nil {
		t.Fatal(err)
	}
	if recorder.Header().Get("ETag") != `"ffc"` || recorder.Header().Get("Content-Type") != "image/svg+xml" ||
		recorder.Header().Get("Cache-Control") != immutableCacheControl || recorder.Body.String() != "<svg/>" {
		t.Fatalf("raw object answer: status %d, headers %v, body %q", recorder.Code, recorder.Header(), recorder.Body.String())
	}
}
