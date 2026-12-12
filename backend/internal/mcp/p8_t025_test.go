package mcp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
)

func newP8T025Server(t *testing.T, cfg mcp.ServerConfig) *mcp.Server {
	t.Helper()
	if cfg.Surface == "" {
		cfg.Surface = mcp.SurfaceAdmin
	}
	srv := mcp.NewServer(cfg)
	if err := srv.RegisterTool(mcp.Tool{
		Definition: mcp.ToolDefinition{
			Name:        "slow_tool",
			InputSchema: map[string]any{"type": "object", "additionalProperties": false},
		},
		ReadOnly: false,
		Handler: func(ctx context.Context, _ mcp.CallerContext, _ json.RawMessage) (any, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		},
	}); err != nil {
		t.Fatal(err)
	}
	return srv
}

func postMCP(t *testing.T, srv *mcp.Server, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/mcp/v1", bytes.NewReader([]byte(body)))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	return rec
}

func TestP8T025InitializeAdvertisesContractVersion(t *testing.T) {
	srv := newP8T025Server(t, mcp.ServerConfig{})
	rec := postMCP(t, srv, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
	}
	var envelope struct {
		Result struct {
			ServerInfo mcp.ServerInfo `json:"serverInfo"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Result.ServerInfo.Version != coreapi.ContractVersion {
		t.Fatalf("serverInfo.version = %q, want contract version %q", envelope.Result.ServerInfo.Version, coreapi.ContractVersion)
	}
}

func TestP8T025NotificationsNeverReceiveAResponse(t *testing.T) {
	srv := newP8T025Server(t, mcp.ServerConfig{})
	cases := []string{
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","method":"tools/call","params":"not-an-object"}`,
		`{"jsonrpc":"1.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0"}`,
	}
	for _, body := range cases {
		rec := postMCP(t, srv, body)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("body %s: status = %d, want 202", body, rec.Code)
		}
		if rec.Body.Len() != 0 {
			t.Fatalf("body %s: notification answered with %q", body, rec.Body.String())
		}
	}
}

func TestP8T025ToolTimeoutIsIndependent(t *testing.T) {
	srv := newP8T025Server(t, mcp.ServerConfig{ToolTimeout: 20 * time.Millisecond})
	rec := postMCP(t, srv, `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"slow_tool","arguments":{}}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var envelope struct {
		Error struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.Error.Code != mcp.ErrCodeInternalError || envelope.Error.Message != "Tool execution timed out" {
		t.Fatalf("unexpected timeout envelope: %s", rec.Body.String())
	}
}

func TestP8T025SingleParseKeepsJSONRPCErrorCaliber(t *testing.T) {
	srv := newP8T025Server(t, mcp.ServerConfig{})
	for _, tc := range []struct {
		body string
		code int
	}{
		{`{"jsonrpc":"2.0",`, -32700},
		{`[{"jsonrpc":"2.0","id":1}]`, -32600},
		{`"just a string"`, -32600},
		{`{"jsonrpc":"2.0","id":1,"jsonrpc":"2.0","method":"ping"}`, -32700},
	} {
		rec := postMCP(t, srv, tc.body)
		var envelope struct {
			Error struct {
				Code int `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
			t.Fatalf("body %s: %v (%s)", tc.body, err, rec.Body.String())
		}
		if envelope.Error.Code != tc.code {
			t.Fatalf("body %s: code = %d, want %d (%s)", tc.body, envelope.Error.Code, tc.code, rec.Body.String())
		}
	}
}
