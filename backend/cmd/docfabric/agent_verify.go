package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sort"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/mcp"
)

// agentVerifyResult is the outcome of probing <origin>/mcp/v1 with the token
// that was just configured. It proves three things an agent needs before its
// first call: the endpoint is reachable, the token is accepted, and the tools
// the bundled skill documents are the tools this deployment actually serves.
type agentVerifyResult struct {
	OK            bool     `json:"ok"`
	HTTPStatus    int      `json:"httpStatus,omitempty"`
	ServerName    string   `json:"serverName,omitempty"`
	ServerVersion string   `json:"serverVersion,omitempty"`
	Scope         string   `json:"scope"` // read_only | read_write
	ToolCount     int      `json:"toolCount"`
	Tools         []string `json:"tools"`
	MissingTools  []string `json:"missingTools"` // documented by the skill, absent on the server
	UnknownTools  []string `json:"unknownTools"` // served, not documented by the skill
	Error         string   `json:"error,omitempty"`
}

func (r *agentVerifyResult) exitCode() int {
	if r.HTTPStatus == http.StatusUnauthorized || r.HTTPStatus == http.StatusForbidden {
		return exitAuth
	}
	return exitRuntime
}

// warnings are version-drift notices that do not fail the install.
func (r *agentVerifyResult) warnings() []string {
	var out []string
	if len(r.MissingTools) > 0 {
		out = append(out, fmt.Sprintf("the deployment is missing tools the bundled skill documents (%s); it may be older than this CLI", strings.Join(r.MissingTools, ", ")))
	}
	if len(r.UnknownTools) > 0 {
		out = append(out, fmt.Sprintf("the deployment advertises tools the bundled skill does not document (%s); upgrade docfabric to refresh the skill", strings.Join(r.UnknownTools, ", ")))
	}
	return out
}

// agentHTTPError carries the HTTP status of a failed probe so the caller can
// map 401/403 to the auth exit code instead of guessing from the message.
type agentHTTPError struct {
	status int
	err    error
}

func (e *agentHTTPError) Error() string {
	if e.err != nil {
		return e.err.Error()
	}
	return fmt.Sprintf("HTTP %d", e.status)
}

func (e *agentHTTPError) Unwrap() error { return e.err }

// verifyAgentMCP runs initialize + tools/list against the admin MCP endpoint.
// It reuses the bridge's HTTP/SSE handling so the probe sees exactly what the
// registered stdio bridge will see.
func verifyAgentMCP(endpoint, token string) *agentVerifyResult {
	result := &agentVerifyResult{Tools: []string{}, MissingTools: []string{}, UnknownTools: []string{}}
	fail := func(err error) *agentVerifyResult {
		result.Error = err.Error()
		var httpErr *agentHTTPError
		if errors.As(err, &httpErr) {
			result.HTTPStatus = httpErr.status
		}
		return result
	}
	ctx, cancel := context.WithTimeout(context.Background(), agentVerifyTimeout)
	defer cancel()
	bridge := &mcpBridge{
		endpoint:  endpoint,
		client:    &http.Client{Timeout: agentVerifyTimeout},
		userAgent: "docfabric-cli/" + version,
		stdout:    bufio.NewWriter(io.Discard),
		stderr:    io.Discard,
	}
	bridge.token = token

	call := func(id, method string, params map[string]any) (map[string]any, error) {
		request := struct {
			JSONRPC string         `json:"jsonrpc"`
			ID      string         `json:"id"`
			Method  string         `json:"method"`
			Params  map[string]any `json:"params,omitempty"`
		}{JSONRPC: "2.0", ID: id, Method: method, Params: params}
		payload, err := json.Marshal(request)
		if err != nil {
			return nil, err
		}
		var events [][]byte
		status, _, body, err := bridge.postToUpstream(ctx, payload, func(event []byte) error {
			events = append(events, append([]byte(nil), event...))
			return nil
		})
		if err != nil {
			return nil, &agentHTTPError{err: err}
		}
		if status < 200 || status >= 300 {
			return nil, &agentHTTPError{status: status, err: describeAgentHTTPStatus(status, endpoint, body)}
		}
		candidates := events
		if trimmed := bytes.TrimSpace(body); len(trimmed) > 0 {
			candidates = append([][]byte{trimmed}, candidates...)
		}
		for _, candidate := range candidates {
			var envelope struct {
				Result map[string]any `json:"result"`
				Error  *struct {
					Code    int    `json:"code"`
					Message string `json:"message"`
					Data    struct {
						Status int `json:"status"`
					} `json:"data"`
				} `json:"error"`
			}
			if json.Unmarshal(candidate, &envelope) != nil {
				continue
			}
			if envelope.Error != nil {
				return nil, &agentHTTPError{
					status: envelope.Error.Data.Status,
					err:    fmt.Errorf("MCP error %d: %s", envelope.Error.Code, envelope.Error.Message),
				}
			}
			if envelope.Result != nil {
				return envelope.Result, nil
			}
		}
		return nil, fmt.Errorf("no JSON-RPC response from %s", endpoint)
	}

	initialize, err := call("docfabric-agent-verify-init", "initialize", map[string]any{
		"protocolVersion": agentMCPProtocol,
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "docfabric-cli", "version": version},
	})
	if err != nil {
		return fail(err)
	}
	if info, ok := initialize["serverInfo"].(map[string]any); ok {
		result.ServerName, _ = info["name"].(string)
		result.ServerVersion, _ = info["version"].(string)
	}
	list, err := call("docfabric-agent-verify-list", "tools/list", nil)
	if err != nil {
		return fail(err)
	}
	tools, _ := list["tools"].([]any)
	for _, item := range tools {
		if tool, ok := item.(map[string]any); ok {
			if name, _ := tool["name"].(string); name != "" {
				result.Tools = append(result.Tools, name)
			}
		}
	}
	sort.Strings(result.Tools)
	result.ToolCount = len(result.Tools)

	// A read_only token only ever sees the read tools, so only those are
	// expected of it; upload_local_asset is injected by the bridge and is
	// therefore not required of the server.
	result.Scope = "read_only"
	for _, name := range mcp.AdminMCPWriteToolNames {
		if slices.Contains(result.Tools, name) {
			result.Scope = "read_write"
			break
		}
	}
	expected := append([]string{}, mcp.AdminMCPReadToolNames...)
	if result.Scope == "read_write" {
		expected = append(expected, mcp.AdminMCPWriteToolNames...)
	}
	for _, name := range expected {
		if !slices.Contains(result.Tools, name) {
			result.MissingTools = append(result.MissingTools, name)
		}
	}
	for _, name := range result.Tools {
		if !slices.Contains(expected, name) && name != "upload_local_asset" {
			result.UnknownTools = append(result.UnknownTools, name)
		}
	}
	result.OK = true
	return result
}

func describeAgentHTTPStatus(status int, endpoint string, body []byte) error {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return fmt.Errorf("HTTP %d from %s: the token is missing, invalid or not allowed", status, endpoint)
	case http.StatusNotFound:
		return fmt.Errorf("HTTP 404 from %s: no MCP endpoint there; check the base URL", endpoint)
	default:
		return fmt.Errorf("HTTP %d from %s: %s", status, endpoint, sanitizeBody(body))
	}
}
