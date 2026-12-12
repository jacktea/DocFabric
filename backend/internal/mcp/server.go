package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// Server implements a stateless Streamable HTTP + JSON-RPC 2.0 MCP server.
type Server struct {
	cfg       ServerConfig
	tools     map[string]Tool
	toolOrder []string
}

// NewServer constructs a stateless MCP server with default limits for its surface.
func NewServer(cfg ServerConfig) *Server {
	if cfg.Surface == "" {
		cfg.Surface = SurfaceAdmin
	}
	if cfg.ServerInfo.Name == "" {
		if cfg.Surface == SurfaceReader {
			cfg.ServerInfo.Name = "docfabric-reader-mcp"
		} else {
			cfg.ServerInfo.Name = "docfabric-admin-mcp"
		}
	}
	if cfg.ServerInfo.Version == "" {
		// The MCP server version follows the OpenAPI contract version generated
		// by scripts/api-codegen.mjs, so it can never drift from the shipped API.
		cfg.ServerInfo.Version = coreapi.ContractVersion
	}
	if cfg.ToolTimeout <= 0 {
		cfg.ToolTimeout = DefaultToolTimeout
	}
	if cfg.MaxBodyBytes <= 0 {
		if cfg.Surface == SurfaceReader {
			cfg.MaxBodyBytes = DefaultReaderMaxBodyBytes
		} else {
			cfg.MaxBodyBytes = DefaultAdminMaxBodyBytes
		}
	}
	return &Server{
		cfg:   cfg,
		tools: make(map[string]Tool),
	}
}

// RegisterTool adds a tool to the server's deterministic registry.
func (s *Server) RegisterTool(tool Tool) error {
	name := strings.TrimSpace(tool.Definition.Name)
	if name == "" {
		return errors.New("mcp: tool name is required")
	}
	if tool.Handler == nil {
		return fmt.Errorf("mcp: tool %q handler is nil", name)
	}
	if _, exists := s.tools[name]; exists {
		return fmt.Errorf("mcp: duplicate tool %q", name)
	}
	if tool.Definition.InputSchema == nil {
		tool.Definition.InputSchema = map[string]any{
			"type":                 "object",
			"additionalProperties": false,
		}
	}
	s.tools[name] = tool
	s.toolOrder = append(s.toolOrder, name)
	return nil
}

// ToolsForScope returns the ordered tool definitions visible for accessScope.
func (s *Server) ToolsForScope(accessScope string) []ToolDefinition {
	out := make([]ToolDefinition, 0, len(s.toolOrder))
	readOnlyOnly := accessScope == AccessScopeReadOnly
	for _, name := range s.toolOrder {
		tool := s.tools[name]
		if readOnlyOnly && !tool.ReadOnly {
			continue
		}
		out = append(out, tool.Definition)
	}
	return out
}

// RegisteredToolNames returns all registered tool names in registration order.
func (s *Server) RegisteredToolNames() []string {
	return slices.Clone(s.toolOrder)
}

// WriteToolNames returns the names of every registered non-read-only tool in
// registration order. The admin registry test compares this set with
// AdminMCPWriteToolNames so the CLI bridge and the server cannot drift apart.
func (s *Server) WriteToolNames() []string {
	out := make([]string, 0, len(s.toolOrder))
	for _, name := range s.toolOrder {
		if !s.tools[name].ReadOnly {
			out = append(out, name)
		}
	}
	return out
}

type jsonRPCResponse struct {
	JSONRPC string        `json:"jsonrpc"`
	ID      any           `json:"id"`
	Result  any           `json:"result,omitempty"`
	Error   *jsonRPCError `json:"error,omitempty"`
}

type jsonRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

// ServeHTTP handles stateless Streamable HTTP MCP requests.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")

	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{
			"code":   "METHOD_NOT_ALLOWED",
			"status": http.StatusMethodNotAllowed,
			"title":  "Method not allowed",
		})
		return
	}

	var caller CallerContext
	if s.cfg.Authenticate != nil {
		var authErr *HTTPError
		caller, authErr = s.cfg.Authenticate(r)
		if authErr != nil {
			if authErr.WWWAuthenticate != "" {
				w.Header().Set("WWW-Authenticate", authErr.WWWAuthenticate)
			}
			status := authErr.Status
			if status == 0 {
				status = http.StatusUnauthorized
			}
			writeJSON(w, status, map[string]any{
				"code":   authErr.Code,
				"status": status,
				"title":  authErr.Title,
			})
			return
		}
	}

	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]any{
			"code":   "UNSUPPORTED_MEDIA_TYPE",
			"status": http.StatusUnsupportedMediaType,
			"title":  "Content-Type must be application/json",
		})
		return
	}

	raw, err := io.ReadAll(io.LimitReader(r.Body, s.cfg.MaxBodyBytes+1))
	if err != nil {
		writeRPCError(w, nil, ErrCodeParseError, "Parse error")
		return
	}
	if int64(len(raw)) > s.cfg.MaxBodyBytes {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
			"code":   "PAYLOAD_TOO_LARGE",
			"status": http.StatusRequestEntityTooLarge,
			"title":  "Payload too large",
		})
		return
	}

	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		writeRPCError(w, nil, ErrCodeParseError, "Parse error")
		return
	}

	// A single strict parse both validates the JSON syntax and enforces one
	// object with unique keys. The previous syntax probe unmarshaled the whole
	// body a second time before this parse.
	obj, parseStatus := parseStrictJSONObject(trimmed)
	switch parseStatus {
	case jsonObjectMalformed:
		writeRPCError(w, nil, ErrCodeParseError, "Parse error")
		return
	case jsonObjectNotObject:
		writeRPCError(w, nil, ErrCodeInvalidRequest, "Invalid Request")
		return
	}

	rawID, hasID := obj["id"]
	if !hasID {
		// A notification never receives a response body, even when its method or
		// params are unusable: JSON-RPC 2.0 forbids replying to a notification,
		// and MCP clients treat 202 Accepted as the delivered acknowledgement.
		w.WriteHeader(http.StatusAccepted)
		return
	}
	parsedID, validID := parseRequestID(rawID)
	if !validID {
		writeRPCError(w, nil, ErrCodeInvalidRequest, "Invalid Request")
		return
	}
	respID := parsedID

	var version string
	if rawVer, ok := obj["jsonrpc"]; !ok || json.Unmarshal(rawVer, &version) != nil || version != "2.0" {
		writeRPCError(w, respID, ErrCodeInvalidRequest, "Invalid Request")
		return
	}

	var method string
	if rawMethod, ok := obj["method"]; !ok || json.Unmarshal(rawMethod, &method) != nil || strings.TrimSpace(method) == "" {
		writeRPCError(w, respID, ErrCodeInvalidRequest, "Invalid Request")
		return
	}

	rawParams, hasParams := obj["params"]
	if hasParams && len(bytes.TrimSpace(rawParams)) > 0 && string(bytes.TrimSpace(rawParams)) != "null" {
		if bytes.TrimSpace(rawParams)[0] != '{' {
			writeRPCError(w, respID, ErrCodeInvalidParams, "Invalid params")
			return
		}
	}

	switch method {
	case "initialize":
		s.handleInitialize(w, respID, rawParams)
	case "ping":
		writeRPCResult(w, respID, map[string]any{})
	case "tools/list":
		writeRPCResult(w, respID, map[string]any{
			"tools": s.ToolsForScope(caller.AccessScope),
		})
	case "tools/call":
		s.handleToolsCall(w, r, caller, respID, rawParams)
	case "resources/list", "resources/read":
		// Management surface (/mcp/v1) does not expose resources.
		writeRPCError(w, respID, ErrCodeMethodNotFound, "Method not found")
	default:
		writeRPCError(w, respID, ErrCodeMethodNotFound, "Method not found")
	}
}

func (s *Server) handleInitialize(w http.ResponseWriter, id any, rawParams json.RawMessage) {
	var params struct {
		ProtocolVersion string `json:"protocolVersion"`
	}
	trimmed := bytes.TrimSpace(rawParams)
	if len(trimmed) > 0 && string(trimmed) != "null" {
		if err := json.Unmarshal(trimmed, &params); err != nil {
			writeRPCError(w, id, ErrCodeInvalidParams, "Invalid params")
			return
		}
	}
	negotiated := NegotiateProtocolVersion(params.ProtocolVersion)
	caps := Capabilities{
		Tools: &ToolsCapability{ListChanged: false},
	}
	if s.cfg.SupportsResources {
		caps.Resources = &ResourcesCapability{Subscribe: false, ListChanged: false}
	}
	res := map[string]any{
		"protocolVersion": negotiated,
		"capabilities":    caps,
		"serverInfo":      s.cfg.ServerInfo,
	}
	if strings.TrimSpace(s.cfg.Instructions) != "" {
		res["instructions"] = s.cfg.Instructions
	}
	writeRPCResult(w, id, res)
}

func (s *Server) handleToolsCall(w http.ResponseWriter, r *http.Request, caller CallerContext, id any, rawParams json.RawMessage) {
	trimmed := bytes.TrimSpace(rawParams)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		writeRPCError(w, id, ErrCodeInvalidParams, "Invalid params")
		return
	}
	paramObj, status := parseStrictJSONObject(trimmed)
	if status != jsonObjectValid {
		writeRPCError(w, id, ErrCodeInvalidParams, "Invalid params")
		return
	}
	var toolName string
	rawName, hasName := paramObj["name"]
	if !hasName || json.Unmarshal(rawName, &toolName) != nil || strings.TrimSpace(toolName) == "" {
		writeRPCError(w, id, ErrCodeInvalidParams, "Invalid params")
		return
	}

	args := json.RawMessage("{}")
	if rawArgs, hasArgs := paramObj["arguments"]; hasArgs {
		trimmedArgs := bytes.TrimSpace(rawArgs)
		if len(trimmedArgs) > 0 && string(trimmedArgs) != "null" {
			if trimmedArgs[0] != '{' {
				writeRPCError(w, id, ErrCodeInvalidParams, "Invalid params")
				return
			}
			args = trimmedArgs
		}
	}

	tool, exists := s.tools[toolName]
	if !exists {
		writeRPCError(w, id, ErrCodeInvalidParams, "Unknown tool")
		return
	}

	if !tool.ReadOnly && caller.AccessScope == AccessScopeReadOnly {
		writeRPCResult(w, id, ToolErrorResult(&ToolError{
			Code:      ToolErrTokenScopeReadOnly,
			Message:   "API token accessScope is read_only; write tools are forbidden",
			Retryable: false,
		}))
		return
	}

	handlerCtx := r.Context()
	if s.cfg.ToolTimeout > 0 {
		var cancel context.CancelFunc
		handlerCtx, cancel = context.WithTimeout(handlerCtx, s.cfg.ToolTimeout)
		defer cancel()
	}
	res, err := tool.Handler(handlerCtx, caller, args)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			slog.Error("mcp tool timed out", "tool", toolName, "error", err)
			writeRPCError(w, id, ErrCodeInternalError, "Tool execution timed out")
			return
		}
		var toolErr *ToolError
		if errors.As(err, &toolErr) {
			writeRPCResult(w, id, ToolErrorResult(toolErr))
			return
		}
		slog.Error("mcp tool internal error", "tool", toolName, "error", err)
		writeRPCError(w, id, ErrCodeInternalError, "Internal error")
		return
	}

	encoded, err := ToolSuccessResult(res)
	if err != nil {
		writeRPCError(w, id, ErrCodeInternalError, "Internal error")
		return
	}
	writeRPCResult(w, id, encoded)
}

// NegotiateProtocolVersion returns the requested protocol version if supported,
// or falls back to PreferredProtocolVersion ("2025-06-18").
func NegotiateProtocolVersion(requested string) string {
	switch requested {
	case ProtocolVersion20250618, ProtocolVersion20250326:
		return requested
	default:
		return PreferredProtocolVersion
	}
}

// ToolErrorResult builds the standard MCP isError: true envelope for a ToolError.
func ToolErrorResult(err *ToolError) ToolCallResult {
	if err == nil {
		err = &ToolError{
			Code:      "INTERNAL_ERROR",
			Message:   "Internal error",
			Retryable: false,
		}
	}
	encoded, _ := json.Marshal(err)
	return ToolCallResult{
		IsError: true,
		Content: []TextContent{{
			Type: "text",
			Text: string(encoded),
		}},
		StructuredContent: err,
	}
}

// ToolSuccessResult builds the standard MCP tool success envelope.
func ToolSuccessResult(result any) (ToolCallResult, error) {
	if result == nil {
		result = map[string]any{}
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return ToolCallResult{}, err
	}
	return ToolCallResult{
		IsError: false,
		Content: []TextContent{{
			Type: "text",
			Text: string(encoded),
		}},
		StructuredContent: result,
	}, nil
}

type jsonObjectStatus int

const (
	// jsonObjectMalformed means the body is not valid JSON (-32700).
	jsonObjectMalformed jsonObjectStatus = iota
	// jsonObjectNotObject means valid JSON whose top-level value is not an
	// object, which JSON-RPC rejects as Invalid Request (-32600).
	jsonObjectNotObject
	jsonObjectValid
)

// parseStrictJSONObject parses one unique-key JSON object with a single
// decoder pass. It reports whether the body was malformed JSON, valid JSON of
// another top-level shape, or a usable object.
func parseStrictJSONObject(raw []byte) (map[string]json.RawMessage, jsonObjectStatus) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil {
		return nil, jsonObjectMalformed
	}
	if tok != json.Delim('{') {
		// This is an invalid-request path, never the normal object path; one
		// full parse distinguishes -32700 (malformed) from -32600 (wrong shape).
		var discard any
		if err := json.Unmarshal(raw, &discard); err != nil {
			return nil, jsonObjectMalformed
		}
		return nil, jsonObjectNotObject
	}
	out := map[string]json.RawMessage{}
	for dec.More() {
		kTok, err := dec.Token()
		if err != nil {
			return nil, jsonObjectMalformed
		}
		key, ok := kTok.(string)
		if !ok {
			return nil, jsonObjectMalformed
		}
		if _, dup := out[key]; dup {
			return nil, jsonObjectMalformed
		}
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			return nil, jsonObjectMalformed
		}
		out[key] = val
	}
	endTok, err := dec.Token()
	if err != nil || endTok != json.Delim('}') {
		return nil, jsonObjectMalformed
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return nil, jsonObjectMalformed
	}
	return out, jsonObjectValid
}

func parseRequestID(raw json.RawMessage) (any, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, false
	}
	if string(trimmed) == "null" {
		return nil, true
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, false
	}
	switch v.(type) {
	case string, json.Number:
		return raw, true
	default:
		return nil, false
	}
}

func writeRPCResult(w http.ResponseWriter, id any, result any) {
	writeJSON(w, http.StatusOK, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result:  result,
	})
}

func writeRPCError(w http.ResponseWriter, id any, code int, message string) {
	writeJSON(w, http.StatusOK, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error: &jsonRPCError{
			Code:    code,
			Message: message,
		},
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
