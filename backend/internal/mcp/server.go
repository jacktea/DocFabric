package mcp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strings"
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
		cfg.ServerInfo.Version = "0.97.0"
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

	// Validate general JSON syntax first so malformed arrays return -32700,
	// while valid batch arrays return -32600.
	var syntaxCheck any
	if err := json.Unmarshal(trimmed, &syntaxCheck); err != nil {
		writeRPCError(w, nil, ErrCodeParseError, "Parse error")
		return
	}
	if trimmed[0] != '{' {
		writeRPCError(w, nil, ErrCodeInvalidRequest, "Invalid Request")
		return
	}

	obj, ok := parseStrictJSONObject(trimmed)
	if !ok {
		writeRPCError(w, nil, ErrCodeParseError, "Parse error")
		return
	}

	rawID, hasID := obj["id"]
	var respID any
	if hasID {
		parsedID, validID := parseRequestID(rawID)
		if !validID {
			writeRPCError(w, nil, ErrCodeInvalidRequest, "Invalid Request")
			return
		}
		respID = parsedID
	}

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
			if !hasID {
				writeRPCError(w, nil, ErrCodeInvalidParams, "Invalid params")
				return
			}
			writeRPCError(w, respID, ErrCodeInvalidParams, "Invalid params")
			return
		}
	}

	// Notification (no "id" field): validate and return 202 Accepted with empty body.
	if !hasID {
		w.WriteHeader(http.StatusAccepted)
		return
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
	paramObj, ok := parseStrictJSONObject(trimmed)
	if !ok {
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

	res, err := tool.Handler(r.Context(), caller, args)
	if err != nil {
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

func parseStrictJSONObject(raw []byte) (map[string]json.RawMessage, bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return nil, false
	}
	out := map[string]json.RawMessage{}
	for dec.More() {
		kTok, err := dec.Token()
		if err != nil {
			return nil, false
		}
		key, ok := kTok.(string)
		if !ok {
			return nil, false
		}
		if _, dup := out[key]; dup {
			return nil, false
		}
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			return nil, false
		}
		out[key] = val
	}
	endTok, err := dec.Token()
	if err != nil || endTok != json.Delim('}') {
		return nil, false
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return nil, false
	}
	return out, true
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
