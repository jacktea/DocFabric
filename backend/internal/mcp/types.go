// Package mcp implements DocFabric's zero-external-dependency stateless
// Streamable HTTP + JSON-RPC 2.0 MCP protocol kernel (ADR-069).
package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

const (
	// ProtocolVersion20250618 is the preferred MCP Streamable HTTP version.
	ProtocolVersion20250618 = "2025-06-18"
	// ProtocolVersion20250326 is the supported fallback MCP version.
	ProtocolVersion20250326 = "2025-03-26"
	// PreferredProtocolVersion is returned when the client requests an unsupported version.
	PreferredProtocolVersion = ProtocolVersion20250618

	// DefaultAdminMaxBodyBytes is the 1 MiB body limit for /mcp/v1.
	DefaultAdminMaxBodyBytes int64 = 1 << 20
	// DefaultReaderMaxBodyBytes is the 128 KiB body limit for /_mcp.
	DefaultReaderMaxBodyBytes int64 = 128 << 10
	// DefaultToolTimeout bounds one tools/call handler independently of the
	// client connection so a stuck tool cannot hold the request forever.
	DefaultToolTimeout = 60 * time.Second

	// AccessScopeReadOnly restricts an API token to read-only operations.
	AccessScopeReadOnly = "read_only"
	// AccessScopeReadWrite grants read and controlled write operations.
	AccessScopeReadWrite = "read_write"
)

// JSON-RPC 2.0 standard error codes.
const (
	ErrCodeParseError     = -32700
	ErrCodeInvalidRequest = -32600
	ErrCodeMethodNotFound = -32601
	ErrCodeInvalidParams  = -32602
	ErrCodeInternalError  = -32603
)

// MCP structured tool error codes (ADR-069 §D3 / mcp-server-spec.md §1.3).
const (
	ToolErrNotFound           = "NOT_FOUND"
	ToolErrForbidden          = "FORBIDDEN"
	ToolErrTokenScopeReadOnly = "TOKEN_SCOPE_READ_ONLY"
	ToolErrArchived           = "ARCHIVED"
	ToolErrPreconditionFailed = "PRECONDITION_FAILED"
	ToolErrLossyOverwrite     = "LOSSY_OVERWRITE_REQUIRES_CONFIRMATION"
	ToolErrValidationFailed   = "VALIDATION_FAILED"
	ToolErrSearchUnavailable  = "SEARCH_UNAVAILABLE"
	ToolErrRateLimited        = "RATE_LIMITED"
)

// Surface identifies which MCP endpoint profile a Server implements.
type Surface string

const (
	SurfaceAdmin  Surface = "admin"
	SurfaceReader Surface = "reader"
)

// CallerContext carries the server-derived authenticated principal for an MCP request.
type CallerContext struct {
	UserID            string
	DisplayName       string
	CredentialID      string
	OrganizationScope *string
	AccessScope       string
}

// HTTPError represents a Layer 1 HTTP transport or authentication error.
type HTTPError struct {
	Status          int
	Code            string
	Title           string
	WWWAuthenticate string
}

// ToolError represents a Layer 3 MCP business/execution error returned as isError: true.
type ToolError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
	Details   any    `json:"details,omitempty"`
}

func (e *ToolError) Error() string {
	if e == nil {
		return ""
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

// TextContent is a single MCP text content item.
type TextContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

// ToolCallResult is the MCP tools/call result envelope.
type ToolCallResult struct {
	IsError           bool          `json:"isError,omitempty"`
	Content           []TextContent `json:"content"`
	StructuredContent any           `json:"structuredContent,omitempty"`
}

// ToolAnnotations describes MCP tool behavioral hints.
type ToolAnnotations struct {
	ReadOnlyHint    bool  `json:"readOnlyHint"`
	DestructiveHint bool  `json:"destructiveHint"`
	IdempotentHint  bool  `json:"idempotentHint"`
	OpenWorldHint   *bool `json:"openWorldHint,omitempty"`
}

// ToolDefinition is the metadata returned by tools/list.
type ToolDefinition struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema map[string]any  `json:"inputSchema"`
	Annotations ToolAnnotations `json:"annotations"`
}

// ToolHandler executes a registered MCP tool with validated JSON object arguments.
type ToolHandler func(ctx context.Context, caller CallerContext, args json.RawMessage) (any, error)

// Tool pairs a ToolDefinition with its access-scope classification and handler.
type Tool struct {
	Definition ToolDefinition
	ReadOnly   bool
	Handler    ToolHandler
}

// ServerInfo identifies the MCP server in initialize responses.
type ServerInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// ToolsCapability describes MCP tool list capabilities.
type ToolsCapability struct {
	ListChanged bool `json:"listChanged"`
}

// ResourcesCapability describes MCP resource capabilities.
type ResourcesCapability struct {
	Subscribe   bool `json:"subscribe"`
	ListChanged bool `json:"listChanged"`
}

// Capabilities describes the MCP server capabilities returned by initialize.
type Capabilities struct {
	Tools     *ToolsCapability     `json:"tools,omitempty"`
	Resources *ResourcesCapability `json:"resources,omitempty"`
}

// ServerConfig configures a stateless MCP Server instance.
type ServerConfig struct {
	Surface           Surface
	ServerInfo        ServerInfo
	Instructions      string
	MaxBodyBytes      int64
	SupportsResources bool
	// Authenticate validates the incoming POST request and returns the caller's
	// server-derived context. Nil disables authentication (unit testing only).
	Authenticate func(r *http.Request) (CallerContext, *HTTPError)
	// ToolTimeout bounds each tools/call handler; zero means DefaultToolTimeout.
	ToolTimeout time.Duration
}
