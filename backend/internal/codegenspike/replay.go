// Package codegenspike is a fixture-only transport probe, not a Core service.
package codegenspike

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"reflect"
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
}

func equalJSON(a, b []byte) bool {
	var left, right interface{}
	if json.Unmarshal(a, &left) != nil || json.Unmarshal(b, &right) != nil {
		return false
	}
	return reflect.DeepEqual(left, right)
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
	if len(e.Request.Body) != 0 {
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
	if body.IsValid() {
		if body.Type() == reflect.TypeOf((*io.Reader)(nil)).Elem() {
			var text string
			if err := json.Unmarshal(e.Response.Input.Body, &text); err != nil {
				return err
			}
			body.Set(reflect.ValueOf(strings.NewReader(text)))
		} else if err := json.Unmarshal(e.Response.Input.Body, body.Addr().Interface()); err != nil {
			return err
		}
	} else if !headers.IsValid() {
		return json.Unmarshal(e.Response.Input.Body, response)
	}
	if !headers.IsValid() {
		return nil
	}
	for i := 0; i < headers.NumField(); i++ {
		field := headers.Type().Field(i).Name
		for name, value := range e.Response.Input.Headers {
			if strings.EqualFold(field, strings.ReplaceAll(name, "-", "")) {
				headers.Field(i).SetString(value)
			}
		}
	}
	return nil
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
		if len(e.Request.Body) != 0 && !equalJSON(wire, e.Request.Body) {
			http.Error(w, "wire body drift", 500)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(wire))
		router.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), key{}, captured{e})))
	})
}
