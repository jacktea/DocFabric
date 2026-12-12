package mcp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
)

type protocolFixture struct {
	Version                  string   `json:"version"`
	SupportedProtocolVersion []string `json:"supportedProtocolVersions"`
	PreferredProtocolVersion string   `json:"preferredProtocolVersion"`
	Limits                   struct {
		AdminMaxBodyBytes  int64 `json:"adminMaxBodyBytes"`
		ReaderMaxBodyBytes int64 `json:"readerMaxBodyBytes"`
	} `json:"limits"`
	Surfaces map[string]struct {
		Endpoint          string         `json:"endpoint"`
		ServerInfo        mcp.ServerInfo `json:"serverInfo"`
		Capabilities      map[string]any `json:"capabilities"`
		SupportsResources bool           `json:"supportsResources"`
	} `json:"surfaces"`
	Cases []struct {
		ID      string `json:"id"`
		Surface string `json:"surface"`
		Request struct {
			Method  string            `json:"method"`
			Headers map[string]string `json:"headers"`
			RawBody string            `json:"rawBody"`
		} `json:"request"`
		Expect struct {
			Status  int `json:"status"`
			Headers struct {
				Allow                string `json:"allow"`
				CacheControlIncludes string `json:"cache-control-includes"`
			} `json:"headers"`
			EmptyBody bool `json:"emptyBody"`
			JSONRPC   *struct {
				ID              any            `json:"id"`
				ErrorCode       *int           `json:"errorCode"`
				ProtocolVersion string         `json:"protocolVersion"`
				Result          map[string]any `json:"result"`
			} `json:"jsonrpc"`
		} `json:"expect"`
	} `json:"cases"`
	ToolErrorEnvelopes []struct {
		ID      string `json:"id"`
		Surface string `json:"surface"`
		Result  struct {
			IsError bool `json:"isError"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
			StructuredContent map[string]any `json:"structuredContent"`
		} `json:"result"`
	} `json:"toolErrorEnvelopes"`
}

func loadProtocolFixture(t *testing.T) protocolFixture {
	t.Helper()
	path := filepath.Join("..", "..", "..", "api", "fixtures", "mcp-protocol.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var fix protocolFixture
	if err := json.Unmarshal(raw, &fix); err != nil {
		t.Fatalf("decode %s: %v", path, err)
	}
	return fix
}

func newAdminTestServer(t *testing.T) *mcp.Server {
	t.Helper()
	srv := mcp.NewServer(mcp.ServerConfig{
		Surface: mcp.SurfaceAdmin,
		ServerInfo: mcp.ServerInfo{
			Name:    "docfabric-admin-mcp",
			Version: coreapi.ContractVersion,
		},
		MaxBodyBytes:      mcp.DefaultAdminMaxBodyBytes,
		SupportsResources: false,
	})
	if err := srv.RegisterTool(mcp.Tool{
		Definition: mcp.ToolDefinition{
			Name:        "get_site_info",
			Description: "dummy read tool for fixture",
			InputSchema: map[string]any{"type": "object", "additionalProperties": false},
			Annotations: mcp.ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true},
		},
		ReadOnly: true,
		Handler: func(context.Context, mcp.CallerContext, json.RawMessage) (any, error) {
			return map[string]any{"ok": true}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := srv.RegisterTool(mcp.Tool{
		Definition: mcp.ToolDefinition{
			Name:        "update_document_draft",
			Description: "dummy write tool for scope guard check",
			InputSchema: map[string]any{"type": "object", "additionalProperties": false},
			Annotations: mcp.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: false, IdempotentHint: false},
		},
		ReadOnly: false,
		Handler: func(context.Context, mcp.CallerContext, json.RawMessage) (any, error) {
			return map[string]any{"updated": true}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	return srv
}

func TestMCPProtocolFixtureCases(t *testing.T) {
	fix := loadProtocolFixture(t)
	if fix.Limits.AdminMaxBodyBytes != mcp.DefaultAdminMaxBodyBytes {
		t.Fatalf("fixture adminMaxBodyBytes = %d, want %d", fix.Limits.AdminMaxBodyBytes, mcp.DefaultAdminMaxBodyBytes)
	}
	adminSurface, ok := fix.Surfaces["admin"]
	if !ok {
		t.Fatal("fixture missing admin surface")
	}

	srv := newAdminTestServer(t)

	for _, tc := range fix.Cases {
		if tc.Surface != "both" && tc.Surface != "admin" {
			continue
		}
		t.Run(tc.ID, func(t *testing.T) {
			var bodyReader *bytes.Reader
			if tc.Request.RawBody != "" {
				bodyReader = bytes.NewReader([]byte(tc.Request.RawBody))
			} else {
				bodyReader = bytes.NewReader(nil)
			}
			req := httptest.NewRequest(tc.Request.Method, "/mcp/v1", bodyReader)
			for k, v := range tc.Request.Headers {
				req.Header.Set(k, v)
			}
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)

			if rec.Code != tc.Expect.Status {
				t.Fatalf("status = %d, want %d; body=%s", rec.Code, tc.Expect.Status, rec.Body.String())
			}
			if tc.Expect.Headers.Allow != "" {
				if got := rec.Header().Get("Allow"); got != tc.Expect.Headers.Allow {
					t.Fatalf("Allow = %q, want %q", got, tc.Expect.Headers.Allow)
				}
			}
			if tc.Expect.Headers.CacheControlIncludes != "" {
				if got := rec.Header().Get("Cache-Control"); !strings.Contains(got, tc.Expect.Headers.CacheControlIncludes) {
					t.Fatalf("Cache-Control = %q, want substring %q", got, tc.Expect.Headers.CacheControlIncludes)
				}
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
			}
			if tc.Expect.EmptyBody {
				if rec.Body.Len() != 0 {
					t.Fatalf("expected empty body, got %q", rec.Body.String())
				}
				return
			}
			if tc.Expect.JSONRPC == nil {
				return
			}
			if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
				t.Fatalf("Content-Type = %q, want application/json", ct)
			}
			var decoded map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &decoded); err != nil {
				t.Fatalf("decode response JSON %q: %v", rec.Body.String(), err)
			}
			if decoded["jsonrpc"] != "2.0" {
				t.Fatalf("jsonrpc = %v, want 2.0", decoded["jsonrpc"])
			}
			if !reflect.DeepEqual(decoded["id"], tc.Expect.JSONRPC.ID) {
				t.Fatalf("id = %#v (%T), want %#v (%T)", decoded["id"], decoded["id"], tc.Expect.JSONRPC.ID, tc.Expect.JSONRPC.ID)
			}
			if tc.Expect.JSONRPC.ErrorCode != nil {
				errObj, ok := decoded["error"].(map[string]any)
				if !ok {
					t.Fatalf("expected jsonrpc error object, got %#v", decoded)
				}
				if gotCode, ok := errObj["code"].(float64); !ok || int(gotCode) != *tc.Expect.JSONRPC.ErrorCode {
					t.Fatalf("error.code = %v, want %d", errObj["code"], *tc.Expect.JSONRPC.ErrorCode)
				}
			}
			if tc.Expect.JSONRPC.ProtocolVersion != "" {
				resObj, ok := decoded["result"].(map[string]any)
				if !ok {
					t.Fatalf("expected jsonrpc result object, got %#v", decoded)
				}
				if resObj["protocolVersion"] != tc.Expect.JSONRPC.ProtocolVersion {
					t.Fatalf("protocolVersion = %v, want %q", resObj["protocolVersion"], tc.Expect.JSONRPC.ProtocolVersion)
				}
				info, _ := resObj["serverInfo"].(map[string]any)
				if info["name"] != adminSurface.ServerInfo.Name || info["version"] != adminSurface.ServerInfo.Version {
					t.Fatalf("serverInfo = %#v, want %+v", info, adminSurface.ServerInfo)
				}
				if !reflect.DeepEqual(resObj["capabilities"], adminSurface.Capabilities) {
					t.Fatalf("capabilities = %#v, want %#v", resObj["capabilities"], adminSurface.Capabilities)
				}
			}
			if tc.Expect.JSONRPC.Result != nil {
				resObj, ok := decoded["result"].(map[string]any)
				if !ok {
					t.Fatalf("expected jsonrpc result object, got %#v", decoded)
				}
				if !reflect.DeepEqual(resObj, tc.Expect.JSONRPC.Result) {
					t.Fatalf("result = %#v, want %#v", resObj, tc.Expect.JSONRPC.Result)
				}
			}
		})
	}
}

func TestMCPToolErrorEnvelopesMatchFixture(t *testing.T) {
	fix := loadProtocolFixture(t)
	cases := map[string]*mcp.ToolError{
		"tool-error-token-scope-read-only": {
			Code:      mcp.ToolErrTokenScopeReadOnly,
			Message:   "API token accessScope is read_only; write tools are forbidden",
			Retryable: false,
		},
		"tool-error-precondition-failed": {
			Code:      mcp.ToolErrPreconditionFailed,
			Message:   "WorkingCopy etag does not match; re-read get_document before retrying",
			Retryable: true,
			Details:   map[string]any{"currentEtag": "\"wc-v2\""},
		},
		"tool-error-lossy-overwrite": {
			Code:      mcp.ToolErrLossyOverwrite,
			Message:   "Existing draft contains rich blocks that cannot round-trip through Markdown; pass confirmLossyOverwrite=true to overwrite",
			Retryable: true,
			Details:   map[string]any{"lossyBlocks": []string{"drawingBlock", "snippetRef"}},
		},
		"tool-error-not-found": {
			Code:      mcp.ToolErrNotFound,
			Message:   "Requested resource was not found",
			Retryable: false,
		},
	}

	for _, env := range fix.ToolErrorEnvelopes {
		t.Run(env.ID, func(t *testing.T) {
			toolErr, ok := cases[env.ID]
			if !ok {
				t.Fatalf("missing test case mapping for fixture envelope %q", env.ID)
			}
			got := mcp.ToolErrorResult(toolErr)
			rawGot, err := json.Marshal(got)
			if err != nil {
				t.Fatal(err)
			}
			var gotMap, wantMap map[string]any
			if err := json.Unmarshal(rawGot, &gotMap); err != nil {
				t.Fatal(err)
			}
			rawWant, err := json.Marshal(env.Result)
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(rawWant, &wantMap); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(gotMap, wantMap) {
				t.Fatalf("envelope mismatch:\n got: %s\nwant: %s", string(rawGot), string(rawWant))
			}
		})
	}
}

func TestMCPBodyLimitAndReadOnlyScope(t *testing.T) {
	srv := mcp.NewServer(mcp.ServerConfig{
		Surface:      mcp.SurfaceAdmin,
		MaxBodyBytes: mcp.DefaultAdminMaxBodyBytes,
		Authenticate: func(r *http.Request) (mcp.CallerContext, *mcp.HTTPError) {
			scope := mcp.AccessScopeReadWrite
			if r.Header.Get("X-Test-Scope") == mcp.AccessScopeReadOnly {
				scope = mcp.AccessScopeReadOnly
			}
			return mcp.CallerContext{
				UserID:      "u1",
				AccessScope: scope,
			}, nil
		},
	})
	_ = srv.RegisterTool(mcp.Tool{
		Definition: mcp.ToolDefinition{
			Name:        "list_projects",
			Description: "read tool",
			Annotations: mcp.ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true},
		},
		ReadOnly: true,
		Handler: func(context.Context, mcp.CallerContext, json.RawMessage) (any, error) {
			return map[string]any{"items": []any{}}, nil
		},
	})
	_ = srv.RegisterTool(mcp.Tool{
		Definition: mcp.ToolDefinition{
			Name:        "update_document_draft",
			Description: "write tool",
			Annotations: mcp.ToolAnnotations{ReadOnlyHint: false},
		},
		ReadOnly: false,
		Handler: func(context.Context, mcp.CallerContext, json.RawMessage) (any, error) {
			return map[string]any{"ok": true}, nil
		},
	})

	// 1 MiB exact boundary succeeds (valid JSON payload padded with spaces to 1 MiB).
	prefix := `{"jsonrpc":"2.0","id":1,"method":"ping"}`
	exactBody := prefix + strings.Repeat(" ", int(mcp.DefaultAdminMaxBodyBytes)-len(prefix))
	reqExact := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(exactBody))
	reqExact.Header.Set("Content-Type", "application/json")
	recExact := httptest.NewRecorder()
	srv.ServeHTTP(recExact, reqExact)
	if recExact.Code != http.StatusOK {
		t.Fatalf("1 MiB exact body status = %d, want 200", recExact.Code)
	}

	// 1 MiB + 1 byte returns 413.
	overBody := exactBody + " "
	reqOver := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(overBody))
	reqOver.Header.Set("Content-Type", "application/json")
	recOver := httptest.NewRecorder()
	srv.ServeHTTP(recOver, reqOver)
	if recOver.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("1 MiB + 1 body status = %d, want 413", recOver.Code)
	}

	// read_only hides write tool from tools/list.
	reqList := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(`{"jsonrpc":"2.0","id":"l1","method":"tools/list"}`))
	reqList.Header.Set("Content-Type", "application/json")
	reqList.Header.Set("X-Test-Scope", mcp.AccessScopeReadOnly)
	recList := httptest.NewRecorder()
	srv.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK {
		t.Fatalf("tools/list status = %d", recList.Code)
	}
	var listResp struct {
		Result struct {
			Tools []mcp.ToolDefinition `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(recList.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Result.Tools) != 1 || listResp.Result.Tools[0].Name != "list_projects" {
		t.Fatalf("read_only tools/list = %+v, want only list_projects", listResp.Result.Tools)
	}

	// read_only calling write tool directly yields isError: true + TOKEN_SCOPE_READ_ONLY.
	reqCall := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(`{"jsonrpc":"2.0","id":"c1","method":"tools/call","params":{"name":"update_document_draft","arguments":{}}}`))
	reqCall.Header.Set("Content-Type", "application/json")
	reqCall.Header.Set("X-Test-Scope", mcp.AccessScopeReadOnly)
	recCall := httptest.NewRecorder()
	srv.ServeHTTP(recCall, reqCall)
	if recCall.Code != http.StatusOK {
		t.Fatalf("tools/call status = %d", recCall.Code)
	}
	var callResp struct {
		Result mcp.ToolCallResult `json:"result"`
	}
	if err := json.Unmarshal(recCall.Body.Bytes(), &callResp); err != nil {
		t.Fatal(err)
	}
	if !callResp.Result.IsError {
		t.Fatalf("expected isError=true, got %+v", callResp.Result)
	}
	var sc mcp.ToolError
	scBytes, _ := json.Marshal(callResp.Result.StructuredContent)
	_ = json.Unmarshal(scBytes, &sc)
	if sc.Code != mcp.ToolErrTokenScopeReadOnly {
		t.Fatalf("code = %q, want %q", sc.Code, mcp.ToolErrTokenScopeReadOnly)
	}
}

func TestMCPInitializeInstructions(t *testing.T) {
	runInit := func(instructions string) map[string]any {
		t.Helper()
		srv := mcp.NewServer(mcp.ServerConfig{
			Surface:      mcp.SurfaceAdmin,
			Instructions: instructions,
		})
		req := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(`{"jsonrpc":"2.0","id":"init-instr","method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("initialize status = %d, want 200", rec.Code)
		}
		var decoded struct {
			Result map[string]any `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &decoded); err != nil {
			t.Fatal(err)
		}
		return decoded.Result
	}

	withInstr := runInit("Tree rule: max depth 10.")
	if got, ok := withInstr["instructions"].(string); !ok || got != "Tree rule: max depth 10." {
		t.Fatalf("expected instructions in initialize result, got %#v", withInstr["instructions"])
	}

	withoutInstr := runInit("   \n\t ")
	if _, exists := withoutInstr["instructions"]; exists {
		t.Fatalf("expected empty/whitespace instructions to be omitted, got %#v", withoutInstr["instructions"])
	}
}
