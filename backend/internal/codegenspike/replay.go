// Package codegenspike is a fixture-only transport probe, not a Core service.
package codegenspike

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"reflect"
	"sort"
	"strconv"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type Input struct {
	// Path values are strings or numbers: Asset version numbers are integer
	// path parameters, compared through their decimal text on the wire.
	Path    map[string]interface{} `json:"path"`
	Query   map[string]interface{} `json:"query"`
	Headers map[string]string      `json:"headers"`
	Body    json.RawMessage        `json:"body"`
}
type Exchange struct {
	ID          string `json:"id"`
	OperationID string `json:"operationId"`
	Method      string `json:"method"`
	Route       string `json:"route"`
	Request     Input  `json:"request"`
	Response    struct {
		Status int   `json:"status"`
		Input  Input `json:"input"`
	} `json:"response"`
}
type Server struct{}
type key struct{}
type captured struct {
	exchange Exchange
	// multipart marks a fixture whose request body is multipart/form-data. The
	// typed request only carries the part stream, so the probe compares the
	// parsed parts instead of a JSON body.
	multipart bool
}

func equalJSON(a, b []byte) bool {
	var left, right interface{}
	if json.Unmarshal(a, &left) != nil || json.Unmarshal(b, &right) != nil {
		return false
	}
	return reflect.DeepEqual(left, right)
}

// responseContentType is the recorded fixture media type of the response. A
// status may declare alternative representations (a Markdown export is
// `text/markdown` or `application/zip` depending on embedded Assets, and the
// whole-Space job downloads PDF, Word ZIP or Markdown ZIP), so the strict
// adapter dispatches on the recorded content type, exactly as the generator
// named the envelopes.
func responseContentType(e Exchange) string {
	return e.Response.Input.Headers["content-type"]
}

// pathText renders a fixture or typed path value exactly as it appears on
// the wire; JSON numbers are decoded as float64 and must not print as 1e+06.
func pathText(value interface{}) string {
	switch v := value.(type) {
	case string:
		return v
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	return fmt.Sprint(value)
}

// Verify complete typed request round trips before allowing any fixture response.
func prepare(ctx context.Context, operation string, typed interface{}) (Exchange, error) {
	c := ctx.Value(key{}).(captured)
	e := c.exchange
	if e.OperationID != operation {
		return e, fmt.Errorf("operation mismatch: %s", operation)
	}
	v := reflect.ValueOf(typed)
	body := v.FieldByName("Body")
	if len(e.Request.Body) != 0 && !c.multipart {
		encoded, err := json.Marshal(body.Interface())
		if err != nil || !equalJSON(e.Request.Body, encoded) {
			return e, fmt.Errorf("typed request body drift for %s: %s", e.ID, encoded)
		}
	}
	var values map[string]interface{}
	encoded, err := json.Marshal(typed)
	if err != nil {
		return e, err
	}
	if err = json.Unmarshal(encoded, &values); err != nil {
		return e, err
	}
	for name, want := range e.Request.Path {
		if pathText(values[name]) != pathText(want) {
			return e, fmt.Errorf("typed path drift: %s", name)
		}
	}
	params, _ := values["Params"].(map[string]interface{})
	for name, want := range e.Request.Query {
		if !reflect.DeepEqual(params[name], want) {
			return e, fmt.Errorf("typed query drift %s: %v != %v", name, params[name], want)
		}
	}
	for name, want := range e.Request.Headers {
		if name == "content-type" {
			continue
		}
		found := false
		for field, got := range params {
			if strings.EqualFold(field, name) && got == want {
				found = true
			}
		}
		if !found {
			return e, fmt.Errorf("typed header drift: %s", name)
		}
	}
	return e, nil
}

// Every generated status uses its generated response model and HTTP visitor.
// Responses without declared headers generate a bare body alias instead of an
// envelope struct, so populate decodes into the response value itself there.
func populate(response interface{}, e Exchange) error {
	v := reflect.ValueOf(response).Elem()
	body := v.FieldByName("Body")
	headers := v.FieldByName("Headers")
	contentLength := v.FieldByName("ContentLength")
	if body.IsValid() {
		if body.Type() == reflect.TypeOf((*io.Reader)(nil)).Elem() {
			// A binary fixture body is base64 text of the exact bytes, so the probe
			// streams real bytes with their real length. Text bodies (Markdown,
			// SSE) stay verbatim.
			if isBinaryFixtureContentType(responseContentType(e)) {
				var encoded string
				if err := json.Unmarshal(e.Response.Input.Body, &encoded); err != nil {
					return err
				}
				decoded, err := base64.StdEncoding.DecodeString(encoded)
				if err != nil {
					return err
				}
				body.Set(reflect.ValueOf(bytes.NewReader(decoded)))
				contentLength.SetInt(int64(len(decoded)))
			} else {
				var text string
				if err := json.Unmarshal(e.Response.Input.Body, &text); err != nil {
					return err
				}
				body.Set(reflect.ValueOf(strings.NewReader(text)))
			}
		} else if err := json.Unmarshal(e.Response.Input.Body, body.Addr().Interface()); err != nil {
			return err
		}
	} else if !headers.IsValid() {
		return json.Unmarshal(e.Response.Input.Body, response)
	}
	if !headers.IsValid() {
		return nil
	}
	fillResponseHeaders(headers, e)
	return nil
}

// isBinaryFixtureContentType separates exact-byte fixtures (PDF, ZIP, OOXML)
// from textual ones; only the former are base64 encoded in a fixture.
func isBinaryFixtureContentType(contentType string) bool {
	return !strings.HasPrefix(contentType, "text/") &&
		!strings.HasPrefix(contentType, "application/json") &&
		!strings.HasPrefix(contentType, "application/problem+json")
}

// fillResponseHeaders copies recorded response headers into the generated
// envelope struct; a header the fixture leaves out keeps its zero value, which
// is what an optional header means.
func fillResponseHeaders(headers reflect.Value, e Exchange) {
	for i := 0; i < headers.NumField(); i++ {
		field := headers.Type().Field(i).Name
		for name, value := range e.Response.Input.Headers {
			if strings.EqualFold(field, strings.ReplaceAll(name, "-", "")) {
				f := headers.Field(i)
				if f.Kind() == reflect.Pointer {
					ptr := reflect.New(f.Type().Elem())
					ptr.Elem().SetString(value)
					f.Set(ptr)
				} else {
					f.SetString(value)
				}
			}
		}
	}
}

// multipartUpload is one parsed fixture part set: every declared text part plus
// the exact bytes of the binary "file" part, both keyed by part name.
type multipartUpload struct {
	parts map[string]string
}

// parseMultipartParts validates the declared multipart body against the fixture
// object. The fixture records a binary part as its exact UTF-8 text, so a part
// value and a fixture value compare as the same string.
func parseMultipartParts(contentType string, raw []byte, expected json.RawMessage) (bool, string) {
	media, params, err := mime.ParseMediaType(contentType)
	if err != nil || media != "multipart/form-data" || params["boundary"] == "" {
		return false, "not multipart/form-data"
	}
	// A nullable part (the archive commit shape) is recorded as null and means
	// "this part is absent for this shape", so only non-null values are required.
	var declared map[string]json.RawMessage
	if err := json.Unmarshal(expected, &declared); err != nil {
		return false, "fixture body is not a part object"
	}
	want := map[string]string{}
	for name, raw := range declared {
		if string(raw) == "null" {
			continue
		}
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			// Non-string parts (a numeric position, a boolean switch) travel as
			// their decimal/JSON text on the wire.
			value = string(raw)
		}
		want[name] = value
	}
	reader := multipart.NewReader(bytes.NewReader(raw), params["boundary"])
	got := map[string]string{}
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return false, "unreadable multipart part"
		}
		data, err := io.ReadAll(part)
		_ = part.Close()
		if err != nil {
			return false, "unreadable multipart part body"
		}
		if _, duplicate := got[part.FormName()]; duplicate {
			return false, "duplicate multipart part " + part.FormName()
		}
		got[part.FormName()] = string(data)
	}
	names := make([]string, 0, len(want))
	for name := range want {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		value, ok := got[name]
		if !ok {
			return false, "missing multipart part " + name
		}
		if value != want[name] {
			return false, "multipart part drift " + name
		}
	}
	if len(got) != len(want) {
		return false, "undeclared multipart part"
	}
	return true, ""
}

// Handler only replays a named fixture after verifying its complete HTTP input.
func Handler(exchanges []Exchange) http.Handler {
	index := map[string]Exchange{}
	for _, e := range exchanges {
		index[e.ID] = e
	}
	strict := coreapi.NewStrictHandler(&Server{}, nil)
	router := coreapi.HandlerWithOptions(strict, coreapi.StdHTTPServerOptions{
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			// Generator defaults use text/plain 400. This fixture adapter explicitly maps
			// missing If-Match to the contract's 428 model; real auth ordering is Phase 1.
			c := r.Context().Value(key{}).(captured)
			e := c.exchange
			var missing *coreapi.RequiredHeaderError
			if !errors.As(err, &missing) {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			if e.Response.Status == 428 && missing.ParamName == "If-Match" && r.Header.Get("If-Match") == "" {
				var response coreapi.SaveWorkingCopy428ApplicationProblemPlusJSONResponse
				if populate(&response, e) == nil {
					_ = response.VisitSaveWorkingCopyResponse(w)
					return
				}
			}
			if e.Response.Status == 400 && missing.ParamName == "Idempotency-Key" && r.Method == "POST" && r.Header.Get("Idempotency-Key") == "" {
				var response coreapi.CreateProject400ApplicationProblemPlusJSONResponse
				if populate(&response, e) == nil {
					_ = response.VisitCreateProjectResponse(w)
					return
				}
			}
			http.Error(w, err.Error(), http.StatusInternalServerError)
		},
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e, ok := index[r.Header.Get("X-Spike-Case")]
		if !ok {
			http.Error(w, "unknown fixture", 400)
			return
		}
		route := e.Route
		for name, value := range e.Request.Path {
			route = strings.ReplaceAll(route, "{"+name+"}", url.PathEscape(pathText(value)))
		}
		if r.Method != e.Method || r.URL.EscapedPath() != route {
			http.Error(w, "wire route drift", 500)
			return
		}
		if len(r.URL.Query()) != len(e.Request.Query) {
			http.Error(w, "wire query size drift", 500)
			return
		}
		for name, want := range e.Request.Query {
			if r.URL.Query().Get(name) != fmt.Sprint(want) {
				http.Error(w, "wire query drift", 500)
				return
			}
		}
		for name, want := range e.Request.Headers {
			if r.Header.Get(name) != want {
				http.Error(w, "wire header drift", 500)
				return
			}
		}
		for _, name := range []string{"If-Match", "Idempotency-Key"} {
			want := ""
			for expected, value := range e.Request.Headers {
				if strings.EqualFold(expected, name) {
					want = value
				}
			}
			if r.Header.Get(name) != want {
				http.Error(w, "unexpected version or intent header", 500)
				return
			}
		}
		wire, _ := io.ReadAll(r.Body)
		multipart := strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data")
		if multipart {
			ok, reason := parseMultipartParts(r.Header.Get("Content-Type"), wire, e.Request.Body)
			if !ok {
				http.Error(w, "wire body drift: "+reason, 500)
				return
			}
		} else if len(e.Request.Body) != 0 && !equalJSON(wire, e.Request.Body) {
			http.Error(w, "wire body drift", 500)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(wire))
		router.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), key{}, captured{exchange: e, multipart: multipart})))
	})
}
