package core

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
)

type mcpTokenContextKey struct{}

var lossyRichBlockOrder = []string{
	"drawingBlock",
	"snippetRef",
	"documentRef",
	"apiRef",
}

func normalizeKDocMap(body any) (map[string]any, error) {
	if body == nil {
		return nil, nil
	}
	if m, ok := body.(map[string]any); ok {
		return m, nil
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ScanLossyKDocBlocks recursively scans a KDoc V1 document tree and returns a
// deterministic, deduplicated slice of rich block types that cannot round-trip
// losslessly through pure Markdown.
func ScanLossyKDocBlocks(body any) []string {
	if _, ok := body.(map[string]any); !ok {
		if normalized, err := normalizeKDocMap(body); err == nil && normalized != nil {
			body = normalized
		}
	}
	found := map[string]bool{}
	var walk func(node any)
	walk = func(node any) {
		switch typed := node.(type) {
		case map[string]any:
			if typ, _ := typed["type"].(string); typ != "" {
				for _, rich := range lossyRichBlockOrder {
					if typ == rich {
						found[typ] = true
						break
					}
				}
			}
			if children, ok := typed["content"]; ok {
				walk(children)
			}
		case []any:
			for _, item := range typed {
				walk(item)
			}
		case []map[string]any:
			for _, item := range typed {
				walk(item)
			}
		}
	}
	walk(body)
	out := make([]string, 0, len(found))
	for _, rich := range lossyRichBlockOrder {
		if found[rich] {
			out = append(out, rich)
		}
	}
	return out
}

// AdminMCPHandler returns the stateless Streamable HTTP MCP handler mounted at
// /mcp/v1. It strictly enforces Bearer-only authentication (explicitly
// rejecting docfabric_session cookies) and registers the admin MCP tools.
func (a *API) AdminMCPHandler() http.Handler {
	srv := a.newAdminMCPServer()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if token, ok := extractBearerToken(r); ok {
			r = r.WithContext(context.WithValue(r.Context(), mcpTokenContextKey{}, token))
		}
		srv.ServeHTTP(w, r)
	})
}

func (a *API) newAdminMCPServer() *mcp.Server {
	srv := mcp.NewServer(mcp.ServerConfig{
		Surface: mcp.SurfaceAdmin,
		ServerInfo: mcp.ServerInfo{
			Name:    "docfabric-admin-mcp",
			Version: "0.97.0",
		},
		MaxBodyBytes:      mcp.DefaultAdminMaxBodyBytes,
		SupportsResources: false,
		Authenticate: func(r *http.Request) (mcp.CallerContext, *mcp.HTTPError) {
			return a.authenticateAdminMCPRequest(r)
		},
	})

	readOnlyAnnotations := mcp.ToolAnnotations{
		ReadOnlyHint:    true,
		DestructiveHint: false,
		IdempotentHint:  true,
	}

	tools := []mcp.Tool{
		{
			Definition: mcp.ToolDefinition{
				Name:        "list_projects",
				Description: "List Projects readable by the authenticated API token within its Organization scope.",
				InputSchema: mcpObjectSchema(map[string]any{
					"organizationId": mcpStringSchema("Optional Organization ID filter (must match token OrganizationScope when scoped)."),
					"limit":          mcpIntSchema(1, 100, "Page size (1..100, default 50)."),
					"cursor":         mcpStringSchema("Opaque pagination cursor."),
				}, nil),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpListProjects,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "list_spaces",
				Description: "List Spaces readable by the caller inside a Project.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId": mcpStringSchema("Target Project ID."),
					"limit":     mcpIntSchema(1, 100, "Page size (1..100, default 50)."),
					"cursor":    mcpStringSchema("Opaque pagination cursor."),
				}, []string{"projectId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpListSpaces,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "get_space_tree",
				Description: "Read the permission-projected single-parent tree of folders and documents in a Space.",
				InputSchema: mcpObjectSchema(map[string]any{
					"spaceId": mcpStringSchema("Target Space ID."),
					"locale":  mcpStringSchema("Optional BCP-47 locale for localized document display titles."),
				}, []string{"spaceId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpGetSpaceTree,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "search_admin",
				Description: "Search across all editorial states in a Project using the physically isolated admin search index with live Space/Document RBAC trimming.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId":      mcpStringSchema("Target Project ID."),
					"query":          mcpStringSchema("Search query string (non-empty)."),
					"spaceId":        mcpStringSchema("Optional Space ID filter."),
					"kind":           mcpEnumSchema([]string{"document", "faq", "api_contract", "snippet"}, "Optional entity kind filter."),
					"categoryId":     mcpStringSchema("Optional FAQ category ID filter (only valid for FAQ queries)."),
					"editorialState": mcpEnumSchema([]string{"draft", "in_review", "approved", "archived"}, "Optional editorial state filter."),
					"locale":         mcpStringSchema("Optional locale filter."),
					"limit":          mcpIntSchema(1, 50, "Maximum results to return (1..50, default 20)."),
					"offset":         mcpIntSchema(0, 10000, "Pagination offset (>=0, default 0)."),
				}, []string{"projectId", "query"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpSearchAdmin,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "get_document",
				Description: "Read a Document's metadata, current WorkingCopy strong ETag, editorial state, Markdown export, and rich block summary (lossyBlocks).",
				InputSchema: mcpObjectSchema(map[string]any{
					"documentId":  mcpStringSchema("Target Document ID."),
					"locale":      mcpStringSchema("Optional BCP-47 locale; defaults to the Space/Project default or first active variant."),
					"includeKdoc": map[string]any{"type": "boolean", "description": "Include raw KDoc V1 body JSON when true."},
				}, []string{"documentId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpGetDocument,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "list_document_annotations",
				Description: "List inline annotation threads and comments anchored on a Document variant.",
				InputSchema: mcpObjectSchema(map[string]any{
					"documentId": mcpStringSchema("Target Document ID."),
					"locale":     mcpStringSchema("Optional BCP-47 locale; defaults to the Space/Project default or first active variant."),
					"status":     mcpEnumSchema([]string{"open", "resolved", "all"}, "Filter thread status (default all)."),
				}, []string{"documentId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpListDocumentAnnotations,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "list_faqs",
				Description: "List FAQs in a Project with category and variant summaries.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId":     mcpStringSchema("Target Project ID."),
					"categoryId":    mcpStringSchema("Optional active FAQ category ID filter."),
					"uncategorized": map[string]any{"type": "boolean", "description": "When true, return only uncategorized FAQs."},
					"limit":         mcpIntSchema(1, 100, "Page size (1..100, default 50)."),
					"cursor":        mcpStringSchema("Opaque pagination cursor."),
				}, []string{"projectId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpListFaqs,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "get_faq",
				Description: "Read an FAQ's question, Markdown-exported WorkingCopy answer, strong ETag, editorial state, lossyBlocks, categories, and permission-masked related documents.",
				InputSchema: mcpObjectSchema(map[string]any{
					"faqId":  mcpStringSchema("Target FAQ ID."),
					"locale": mcpStringSchema("Optional BCP-47 locale; defaults to Project default or first active variant."),
				}, []string{"faqId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpGetFaq,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "get_project_governance",
				Description: "Read the Project governance dashboard summary and permission-masked document governance list.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId":      mcpStringSchema("Target Project ID."),
					"spaceId":        mcpStringSchema("Optional Space ID filter."),
					"issueType":      mcpStringSchema("Optional comma-separated issue markers (needs_review,expired,broken,unassigned)."),
					"ownerUserId":    mcpStringSchema("Optional owner user ID or 'unassigned'."),
					"editorialState": mcpEnumSchema([]string{"draft", "in_review", "approved", "archived"}, "Optional editorial state filter."),
					"sort":           mcpEnumSchema([]string{"urgency", "broken_desc", "review_date_asc", "expiration_date_asc"}, "Sort order (default urgency)."),
					"limit":          mcpIntSchema(1, 50, "Page size (1..50, default 50)."),
					"cursor":         mcpStringSchema("Opaque pagination cursor."),
				}, []string{"projectId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpGetProjectGovernance,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "list_api_definitions",
				Description: "List API definitions and latest revision summaries inside a Project.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId": mcpStringSchema("Target Project ID."),
					"lifecycle": mcpEnumSchema([]string{"active", "archived", "all"}, "Lifecycle filter (default active)."),
					"limit":     mcpIntSchema(1, 100, "Page size (1..100, default 50)."),
					"cursor":    mcpStringSchema("Opaque pagination cursor."),
				}, []string{"projectId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpListApiDefinitions,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "get_api_contract",
				Description: "Read the normalized read-only API contract for an API definition revision.",
				InputSchema: mcpObjectSchema(map[string]any{
					"apiDefinitionId": mcpStringSchema("Target API definition ID."),
					"revision":        mcpIntSchema(1, 9007199254740991, "Optional revision number; defaults to the latest revision."),
				}, []string{"apiDefinitionId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpGetApiContract,
		},
	}

	for _, tool := range tools {
		if err := srv.RegisterTool(tool); err != nil {
			panic(err)
		}
	}
	return srv
}

func extractBearerToken(r *http.Request) (string, bool) {
	values := r.Header.Values("Authorization")
	if len(values) != 1 {
		return "", false
	}
	parts := strings.Fields(values[0])
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || len(parts[1]) < 32 {
		return "", false
	}
	return parts[1], true
}

func (a *API) authenticateAdminMCPRequest(r *http.Request) (mcp.CallerContext, *mcp.HTTPError) {
	// Strictly Bearer-only: docfabric_session Cookie is explicitly ignored/rejected
	// so browser requests cannot trigger CSRF against /mcp/v1.
	token, ok := extractBearerToken(r)
	if !ok {
		return mcp.CallerContext{}, &mcp.HTTPError{
			Status:          http.StatusUnauthorized,
			Code:            "UNAUTHENTICATED",
			Title:           "Bearer API token required",
			WWWAuthenticate: "Bearer",
		}
	}
	if a.db == nil {
		return mcp.CallerContext{}, &mcp.HTTPError{
			Status: http.StatusNotImplemented,
			Code:   "NOT_IMPLEMENTED",
			Title:  "DocFabric Core database pool not configured",
		}
	}
	caller, httpErr, err := a.lookupBearerCaller(r.Context(), a.db, token, false)
	if err != nil {
		return mcp.CallerContext{}, &mcp.HTTPError{
			Status: http.StatusInternalServerError,
			Code:   "INTERNAL_ERROR",
			Title:  "Internal error",
		}
	}
	if httpErr != nil {
		return mcp.CallerContext{}, httpErr
	}
	return caller, nil
}

func (a *API) lookupBearerCaller(ctx context.Context, q rowQuerier, rawToken string, lockCredential bool) (mcp.CallerContext, *mcp.HTTPError, error) {
	lockClause := ""
	if lockCredential {
		lockClause = " FOR SHARE OF c"
	}
	var (
		userID             string
		displayName        string
		status             string
		mustChangePassword bool
		credID             string
		orgScope           *string
		accessScope        string
	)
	err := q.QueryRow(ctx, `SELECT u.id,u.display_name,u.status,u.must_change_password,c.id,c.organization_id,c.access_scope
  FROM identity_credentials c JOIN users u ON u.id=c.user_id
  WHERE c.token_hash=$1 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()`+lockClause, digest(rawToken)).
		Scan(&userID, &displayName, &status, &mustChangePassword, &credID, &orgScope, &accessScope)
	if errors.Is(err, pgx.ErrNoRows) {
		return mcp.CallerContext{}, &mcp.HTTPError{
			Status:          http.StatusUnauthorized,
			Code:            "UNAUTHENTICATED",
			Title:           "Authentication required",
			WWWAuthenticate: "Bearer",
		}, nil
	}
	if err != nil {
		return mcp.CallerContext{}, nil, err
	}
	if status != "active" {
		return mcp.CallerContext{}, &mcp.HTTPError{
			Status:          http.StatusUnauthorized,
			Code:            "UNAUTHENTICATED",
			Title:           "Authentication required",
			WWWAuthenticate: "Bearer",
		}, nil
	}
	if mustChangePassword {
		return mcp.CallerContext{}, &mcp.HTTPError{
			Status: http.StatusForbidden,
			Code:   "PASSWORD_CHANGE_REQUIRED",
			Title:  "Password change required",
		}, nil
	}
	if accessScope == "" {
		accessScope = apiTokenScopeReadWrite
	}
	return mcp.CallerContext{
		UserID:            userID,
		DisplayName:       displayName,
		CredentialID:      credID,
		OrganizationScope: orgScope,
		AccessScope:       accessScope,
	}, nil, nil
}

func (a *API) runMCPReadTx(
	ctx context.Context,
	caller mcp.CallerContext,
	operation string,
	query url.Values,
	fn func(s *projectSession) (*projectResponse, error),
) (any, error) {
	if a.db == nil {
		return nil, errors.New("core database unavailable")
	}
	tx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Re-verify credential inside the transaction with FOR SHARE OF c so concurrent
	// revocation or user disablement cannot leak past the HTTP auth gate.
	token, _ := ctx.Value(mcpTokenContextKey{}).(string)
	if token == "" {
		return nil, &mcp.ToolError{
			Code:      mcp.ToolErrForbidden,
			Message:   "Bearer credential missing",
			Retryable: false,
		}
	}
	freshCaller, httpErr, err := a.lookupBearerCaller(ctx, tx, token, true)
	if err != nil {
		return nil, err
	}
	if httpErr != nil {
		if httpErr.Status == http.StatusForbidden {
			return nil, &mcp.ToolError{
				Code:      mcp.ToolErrForbidden,
				Message:   httpErr.Title,
				Retryable: false,
			}
		}
		return nil, &mcp.ToolError{
			Code:      mcp.ToolErrNotFound,
			Message:   "Requested resource was not found",
			Retryable: false,
		}
	}

	principal := &authPrincipal{
		UserID:            freshCaller.UserID,
		DisplayName:       freshCaller.DisplayName,
		OrganizationScope: freshCaller.OrganizationScope,
		Method:            "bearer",
		AccessScope:       freshCaller.AccessScope,
		CredentialID:      freshCaller.CredentialID,
	}
	reqURL := &url.URL{Path: "/mcp/v1"}
	if query != nil {
		reqURL.RawQuery = query.Encode()
	}
	dummyReq := &http.Request{
		Method: http.MethodGet,
		URL:    reqURL,
		Header: http.Header{"Authorization": []string{"Bearer " + token}},
	}
	wire := &projectWire{request: dummyReq}
	if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation',$2,true),set_config('docfabric.mutation_id',$3,true)`,
		principal.UserID, "mcp."+operation, randomSecretToken()); err != nil {
		return nil, err
	}
	s := &projectSession{
		ctx:       ctx,
		tx:        tx,
		principal: principal.UserID,
		auth:      principal,
		wire:      wire,
		api:       a,
		storage:   a.storage,
	}
	resp, err := fn(s)
	if err != nil {
		return nil, err
	}
	if resp == nil {
		return nil, errors.New("empty response from core session")
	}
	if resp.status >= 400 {
		return nil, mapProjectResponseToToolError(resp)
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	for _, fn := range s.afterCommit {
		fn()
	}
	return resp.body, nil
}

func mapProjectResponseToToolError(resp *projectResponse) *mcp.ToolError {
	code := ""
	title := ""
	var errorsField any
	if m, ok := resp.body.(map[string]any); ok {
		code, _ = m["code"].(string)
		title, _ = m["title"].(string)
		errorsField = m["errors"]
	}
	switch resp.status {
	case http.StatusNotFound:
		return &mcp.ToolError{
			Code:      mcp.ToolErrNotFound,
			Message:   "Requested resource was not found",
			Retryable: false,
		}
	case http.StatusForbidden:
		if code == "PASSWORD_CHANGE_REQUIRED" {
			return &mcp.ToolError{
				Code:      mcp.ToolErrForbidden,
				Message:   "Password change required",
				Retryable: false,
			}
		}
		return &mcp.ToolError{
			Code:      mcp.ToolErrForbidden,
			Message:   "Action denied",
			Retryable: false,
		}
	case http.StatusConflict:
		if code == "ARCHIVED" {
			return &mcp.ToolError{
				Code:      mcp.ToolErrArchived,
				Message:   "Resource is archived",
				Retryable: false,
			}
		}
		return &mcp.ToolError{
			Code:      mcp.ToolErrValidationFailed,
			Message:   nonEmpty(title, "Conflict"),
			Retryable: false,
		}
	case http.StatusServiceUnavailable:
		return &mcp.ToolError{
			Code:      mcp.ToolErrSearchUnavailable,
			Message:   nonEmpty(title, "Service unavailable"),
			Retryable: true,
		}
	default:
		var details any
		if errorsField != nil {
			details = map[string]any{"errors": errorsField}
		}
		if code == "INVALID_CURSOR" {
			return &mcp.ToolError{
				Code:      mcp.ToolErrValidationFailed,
				Message:   "Cursor unavailable or expired",
				Retryable: false,
				Details:   map[string]any{"reason": "INVALID_CURSOR"},
			}
		}
		return &mcp.ToolError{
			Code:      mcp.ToolErrValidationFailed,
			Message:   nonEmpty(title, "Invalid input"),
			Retryable: false,
			Details:   details,
		}
	}
}

func nonEmpty(v, fallback string) string {
	if strings.TrimSpace(v) != "" {
		return v
	}
	return fallback
}

func decodeStrictToolArgs(raw json.RawMessage, target any) *mcp.ToolError {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		trimmed = []byte("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(target); err != nil {
		return &mcp.ToolError{
			Code:      mcp.ToolErrValidationFailed,
			Message:   "Invalid tool arguments",
			Retryable: false,
		}
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return &mcp.ToolError{
			Code:      mcp.ToolErrValidationFailed,
			Message:   "Invalid tool arguments",
			Retryable: false,
		}
	}
	return nil
}

func toolValidationError(pointer, message string) *mcp.ToolError {
	return &mcp.ToolError{
		Code:      mcp.ToolErrValidationFailed,
		Message:   message,
		Retryable: false,
		Details:   map[string]any{"errors": []map[string]string{{"pointer": pointer, "code": "invalid"}}},
	}
}

func toolNotFoundError() *mcp.ToolError {
	return &mcp.ToolError{
		Code:      mcp.ToolErrNotFound,
		Message:   "Requested resource was not found",
		Retryable: false,
	}
}

// ---- Tool 1: list_projects ----

func (a *API) mcpListProjects(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		OrganizationID *string `json:"organizationId"`
		Limit          *int    `json:"limit"`
		Cursor         *string `json:"cursor"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if args.Limit != nil && (*args.Limit < 1 || *args.Limit > 100) {
		return nil, toolValidationError("/limit", "limit must be between 1 and 100")
	}
	if args.OrganizationID != nil && !idPattern.MatchString(*args.OrganizationID) {
		return nil, toolValidationError("/organizationId", "invalid organizationId")
	}
	if caller.OrganizationScope != nil && args.OrganizationID != nil && *args.OrganizationID != *caller.OrganizationScope {
		return nil, toolNotFoundError()
	}

	targetOrg := ""
	if caller.OrganizationScope != nil {
		targetOrg = *caller.OrganizationScope
	} else if args.OrganizationID != nil {
		targetOrg = *args.OrganizationID
	}

	q := url.Values{}
	if args.Limit != nil {
		q.Set("limit", strconv.Itoa(*args.Limit))
	}
	if args.Cursor != nil {
		q.Set("cursor", *args.Cursor)
	}

	if targetOrg != "" {
		q.Set("organizationId", targetOrg)
		return a.runMCPReadTx(ctx, caller, "list_projects", q, func(s *projectSession) (*projectResponse, error) {
			return s.list(q)
		})
	}

	// Bootstrap credentials have nil OrganizationScope; if organizationId was omitted,
	// collect visible projects across all organizations where the principal is a member.
	return a.runMCPReadTx(ctx, caller, "list_projects", q, func(s *projectSession) (*projectResponse, error) {
		limit := 50
		if args.Limit != nil {
			limit = *args.Limit
		}
		if args.Cursor != nil {
			return problem("INVALID_CURSOR"), nil
		}
		rows, err := s.tx.Query(s.ctx, selectProject+` WHERE core_project_role(p.id,$1) IS NOT NULL ORDER BY p.organization_id COLLATE "C", p.id COLLATE "C" FOR SHARE OF p`, s.principal)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		items := []coreapi.Project{}
		for rows.Next() {
			p, _, scanErr := scanProject(rows, s.principal)
			if scanErr != nil {
				return nil, scanErr
			}
			items = append(items, p)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		end := min(limit, len(items))
		return &projectResponse{
			status: http.StatusOK,
			body: map[string]any{
				"items":      items[:end],
				"nextCursor": nil,
			},
		}, nil
	})
}

// ---- Tool 2: list_spaces ----

func (a *API) mcpListSpaces(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID string  `json:"projectId"`
		Limit     *int    `json:"limit"`
		Cursor    *string `json:"cursor"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	if args.Limit != nil && (*args.Limit < 1 || *args.Limit > 100) {
		return nil, toolValidationError("/limit", "limit must be between 1 and 100")
	}
	q := url.Values{}
	if args.Limit != nil {
		q.Set("limit", strconv.Itoa(*args.Limit))
	}
	if args.Cursor != nil {
		q.Set("cursor", *args.Cursor)
	}
	return a.runMCPReadTx(ctx, caller, "list_spaces", q, func(s *projectSession) (*projectResponse, error) {
		return s.listSpaces(args.ProjectID, q)
	})
}

// ---- Tool 3: get_space_tree ----

func (a *API) mcpGetSpaceTree(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		SpaceID string  `json:"spaceId"`
		Locale  *string `json:"locale"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.SpaceID) {
		return nil, toolValidationError("/spaceId", "invalid spaceId")
	}
	q := url.Values{}
	if args.Locale != nil {
		if !localePattern.MatchString(*args.Locale) {
			return nil, toolValidationError("/locale", "invalid locale")
		}
		q.Set("locale", *args.Locale)
	}
	return a.runMCPReadTx(ctx, caller, "get_space_tree", q, func(s *projectSession) (*projectResponse, error) {
		return s.getSpaceTree(args.SpaceID, q)
	})
}

// ---- Tool 4: search_admin ----

func (a *API) mcpSearchAdmin(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID      string  `json:"projectId"`
		Query          string  `json:"query"`
		SpaceID        *string `json:"spaceId"`
		Kind           *string `json:"kind"`
		CategoryID     *string `json:"categoryId"`
		EditorialState *string `json:"editorialState"`
		Locale         *string `json:"locale"`
		Limit          *int    `json:"limit"`
		Offset         *int    `json:"offset"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	trimmedQuery := strings.TrimSpace(args.Query)
	if trimmedQuery == "" {
		return nil, toolValidationError("/query", "query must not be empty")
	}
	limit := 20
	if args.Limit != nil {
		if *args.Limit < 1 || *args.Limit > 50 {
			return nil, toolValidationError("/limit", "limit must be between 1 and 50")
		}
		limit = *args.Limit
	}
	offset := 0
	if args.Offset != nil {
		if *args.Offset < 0 {
			return nil, toolValidationError("/offset", "offset must be >= 0")
		}
		offset = *args.Offset
	}
	token, _ := ctx.Value(mcpTokenContextKey{}).(string)
	if token == "" {
		return nil, toolNotFoundError()
	}

	params := coreapi.SearchProjectParams{
		Q:      &trimmedQuery,
		Limit:  &limit,
		Offset: &offset,
	}
	if args.SpaceID != nil {
		params.SpaceId = args.SpaceID
	}
	if args.Kind != nil {
		k := coreapi.SearchProjectParamsKind(*args.Kind)
		params.Kind = &k
	}
	if args.CategoryID != nil {
		cid := coreapi.Id(*args.CategoryID)
		params.CategoryId = &cid
	}
	if args.EditorialState != nil {
		es := coreapi.SearchProjectParamsEditorialState(*args.EditorialState)
		params.EditorialState = &es
	}
	if args.Locale != nil {
		loc := coreapi.Locale(*args.Locale)
		params.Locale = &loc
	}

	req := &http.Request{
		Method: http.MethodGet,
		URL:    &url.URL{Path: "/mcp/v1"},
		Header: http.Header{"Authorization": []string{"Bearer " + token}},
	}
	searchCtx := context.WithValue(ctx, projectWireKey{}, &projectWire{request: req})
	respObj, err := a.searchProject(searchCtx, coreapi.SearchProjectRequestObject{
		ProjectId: args.ProjectID,
		Params:    params,
	})
	if err != nil {
		return nil, err
	}
	resp, ok := respObj.(*projectResponse)
	if !ok || resp == nil {
		return nil, errors.New("unexpected response type from searchProject")
	}
	if resp.status >= 400 {
		return nil, mapProjectResponseToToolError(resp)
	}
	return resp.body, nil
}

// ---- Tool 5: get_document ----

type mcpGetDocumentResult struct {
	DocumentID       string                   `json:"documentId"`
	ProjectID        string                   `json:"projectId"`
	SpaceID          string                   `json:"spaceId"`
	Slug             *string                  `json:"slug,omitempty"`
	Locale           string                   `json:"locale"`
	Title            string                   `json:"title"`
	Audience         coreapi.Audience         `json:"audience"`
	EditorialState   string                   `json:"editorialState"`
	ETag             string                   `json:"etag"`
	ApprovedRevision *int                     `json:"approvedRevision"`
	ReviewRevision   *int                     `json:"reviewRevision"`
	Markdown         string                   `json:"markdown"`
	LossyBlocks      []string                 `json:"lossyBlocks"`
	Variants         []coreapi.VariantSummary `json:"variants"`
	KDoc             coreapi.EditorialKDoc    `json:"kdoc,omitempty"`
}

func (a *API) mcpGetDocument(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		DocumentID  string  `json:"documentId"`
		Locale      *string `json:"locale"`
		IncludeKdoc bool    `json:"includeKdoc"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.DocumentID) {
		return nil, toolValidationError("/documentId", "invalid documentId")
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}

	return a.runMCPReadTx(ctx, caller, "get_document", nil, func(s *projectSession) (*projectResponse, error) {
		var projectID string
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL`, args.DocumentID).Scan(&projectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		p, _, reject, err := s.loadProject(projectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		docRow, reject, err := s.loadDocument(args.DocumentID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
			return problem("NOT_FOUND"), nil
		}

		targetLocale, found, err := s.resolveMCPDocumentLocale(args.DocumentID, docRow.space, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}

		docRepr, err := s.documentRepresentation(docRow, p.OrganizationId)
		if err != nil {
			return nil, err
		}

		var editorialState string
		var approvedRev, reviewRev *int
		err = s.tx.QueryRow(s.ctx, `SELECT editorial_state::text, approved_revision, review_revision
  FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL`, args.DocumentID, targetLocale).
			Scan(&editorialState, &approvedRev, &reviewRev)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}

		wc, err := s.draftRepresentation(args.DocumentID, targetLocale, docRow.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}

		md, err := exportKDocToMarkdown(s.ctx, s, projectID, docRow.id, targetLocale, wc.Title, derefString(docRow.slug), wc.Body)
		if err != nil {
			return nil, err
		}

		res := mcpGetDocumentResult{
			DocumentID:       docRow.id,
			ProjectID:        projectID,
			SpaceID:          docRow.space,
			Slug:             docRow.slug,
			Locale:           targetLocale,
			Title:            wc.Title,
			Audience:         wc.Audience,
			EditorialState:   editorialState,
			ETag:             strconv.Quote(wc.WorkingCopyVersion),
			ApprovedRevision: approvedRev,
			ReviewRevision:   reviewRev,
			Markdown:         md,
			LossyBlocks:      ScanLossyKDocBlocks(wc.Body),
			Variants:         docRepr.Variants,
		}
		if args.IncludeKdoc {
			res.KDoc = wc.Body
		}
		return &projectResponse{status: http.StatusOK, body: res}, nil
	})
}

func (s *projectSession) resolveMCPDocumentLocale(docID, spaceID, projectDefault string, requested *string) (string, bool, error) {
	if requested != nil {
		return s.resolveActiveDocumentVariantLocale(docID, *requested, true)
	}
	preferred := normalizeLocale(projectDefault)
	if spaceDefault, err := s.spaceDefaultLocale(spaceID); err == nil && spaceDefault != "" {
		preferred = normalizeLocale(spaceDefault)
	}
	rows, err := s.tx.Query(s.ctx, `SELECT locale FROM document_variants WHERE document_id=$1 AND deleted_at IS NULL ORDER BY locale COLLATE "C"`, docID)
	if err != nil {
		return "", false, err
	}
	defer rows.Close()
	var locales []string
	for rows.Next() {
		var loc string
		if err := rows.Scan(&loc); err != nil {
			return "", false, err
		}
		locales = append(locales, loc)
	}
	if err := rows.Err(); err != nil {
		return "", false, err
	}
	if len(locales) == 0 {
		return "", false, nil
	}
	for _, loc := range locales {
		if strings.EqualFold(loc, preferred) {
			return loc, true, nil
		}
	}
	return locales[0], true, nil
}

// ---- Tool 6: list_document_annotations ----

func (a *API) mcpListDocumentAnnotations(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		DocumentID string  `json:"documentId"`
		Locale     *string `json:"locale"`
		Status     *string `json:"status"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.DocumentID) {
		return nil, toolValidationError("/documentId", "invalid documentId")
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}
	if args.Status != nil && *args.Status != "open" && *args.Status != "resolved" && *args.Status != "all" {
		return nil, toolValidationError("/status", "status must be open, resolved, or all")
	}

	return a.runMCPReadTx(ctx, caller, "list_document_annotations", nil, func(s *projectSession) (*projectResponse, error) {
		p, docRow, reject, err := s.authorizeAnnotationDocument(args.DocumentID, false, true)
		if reject != nil || err != nil {
			return reject, err
		}
		targetLocale, found, err := s.resolveMCPDocumentLocale(args.DocumentID, docRow.space, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}
		q := url.Values{}
		q.Set("locale", targetLocale)
		if args.Status != nil {
			q.Set("status", *args.Status)
		}
		return s.listDocumentAnnotationThreads(args.DocumentID, q)
	})
}

// ---- Tool 7: list_faqs ----

func (a *API) mcpListFaqs(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID     string  `json:"projectId"`
		CategoryID    *string `json:"categoryId"`
		Uncategorized *bool   `json:"uncategorized"`
		Limit         *int    `json:"limit"`
		Cursor        *string `json:"cursor"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	if args.Limit != nil && (*args.Limit < 1 || *args.Limit > 100) {
		return nil, toolValidationError("/limit", "limit must be between 1 and 100")
	}
	q := url.Values{}
	if args.CategoryID != nil {
		q.Set("categoryId", *args.CategoryID)
	}
	if args.Uncategorized != nil && *args.Uncategorized {
		q.Set("uncategorized", "true")
	}
	if args.Limit != nil {
		q.Set("limit", strconv.Itoa(*args.Limit))
	}
	if args.Cursor != nil {
		q.Set("cursor", *args.Cursor)
	}
	return a.runMCPReadTx(ctx, caller, "list_faqs", q, func(s *projectSession) (*projectResponse, error) {
		p, _, reject, err := s.loadProject(args.ProjectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		return s.listFaqs(p, q)
	})
}

// ---- Tool 8: get_faq ----

type mcpGetFaqResult struct {
	FaqID            string                       `json:"faqId"`
	ProjectID        string                       `json:"projectId"`
	Locale           string                       `json:"locale"`
	Question         string                       `json:"question"`
	Audience         coreapi.Audience             `json:"audience"`
	EditorialState   string                       `json:"editorialState"`
	ETag             string                       `json:"etag"`
	ApprovedRevision *int                         `json:"approvedRevision"`
	ReviewRevision   *int                         `json:"reviewRevision"`
	AnswerMarkdown   string                       `json:"answerMarkdown"`
	LossyBlocks      []string                     `json:"lossyBlocks"`
	Categories       []coreapi.FaqCategorySummary `json:"categories"`
	Variants         []coreapi.FaqVariantSummary  `json:"variants"`
	RelatedDocuments []coreapi.FaqRelatedDocument `json:"relatedDocuments"`
}

func (a *API) mcpGetFaq(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		FaqID  string  `json:"faqId"`
		Locale *string `json:"locale"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.FaqID) {
		return nil, toolValidationError("/faqId", "invalid faqId")
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}

	return a.runMCPReadTx(ctx, caller, "get_faq", nil, func(s *projectSession) (*projectResponse, error) {
		var projectID string
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM faqs WHERE id=$1 AND deleted_at IS NULL`, args.FaqID).Scan(&projectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		p, _, reject, err := s.loadProject(projectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		faqRepr, _, err := s.faqRepresentationWithVersion(args.FaqID, p)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}

		targetLocale, found, err := s.resolveMCPFaqLocale(args.FaqID, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}

		var editorialState string
		var approvedRev, reviewRev *int
		err = s.tx.QueryRow(s.ctx, `SELECT editorial_state::text, approved_revision, review_revision
  FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL`, args.FaqID, targetLocale).
			Scan(&editorialState, &approvedRev, &reviewRev)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}

		wc, err := s.faqDraftRepresentation(args.FaqID, targetLocale, string(p.Authorization.Role))
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}

		answerMD, err := exportKDocToMarkdown(s.ctx, s, projectID, args.FaqID, targetLocale, wc.Question, args.FaqID, wc.Answer)
		if err != nil {
			return nil, err
		}

		relatedDocs := []coreapi.FaqRelatedDocument{}
		for _, ref := range faqDocumentRefsIn(wc.Answer) {
			item, relErr := s.resolveFaqDocument(projectID, targetLocale, ref)
			if relErr != nil {
				return nil, relErr
			}
			relatedDocs = append(relatedDocs, item)
		}

		categories := []coreapi.FaqCategorySummary{}
		if faqRepr.Categories != nil {
			categories = *faqRepr.Categories
		}
		variants := []coreapi.FaqVariantSummary{}
		if faqRepr.Variants != nil {
			variants = *faqRepr.Variants
		}

		res := mcpGetFaqResult{
			FaqID:            args.FaqID,
			ProjectID:        projectID,
			Locale:           targetLocale,
			Question:         wc.Question,
			Audience:         wc.Audience,
			EditorialState:   editorialState,
			ETag:             strconv.Quote(wc.WorkingCopyVersion),
			ApprovedRevision: approvedRev,
			ReviewRevision:   reviewRev,
			AnswerMarkdown:   answerMD,
			LossyBlocks:      ScanLossyKDocBlocks(wc.Answer),
			Categories:       categories,
			Variants:         variants,
			RelatedDocuments: relatedDocs,
		}
		return &projectResponse{status: http.StatusOK, body: res}, nil
	})
}

func (s *projectSession) resolveMCPFaqLocale(faqID, projectDefault string, requested *string) (string, bool, error) {
	if requested != nil {
		var canonical string
		err := s.tx.QueryRow(s.ctx, `SELECT locale FROM faq_variants
  WHERE faq_id=$1 AND deleted_at IS NULL AND (locale=$2 OR lower(locale)=lower($2))
  ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1`, faqID, *requested).Scan(&canonical)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		if err != nil {
			return "", false, err
		}
		return canonical, true, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT locale FROM faq_variants WHERE faq_id=$1 AND deleted_at IS NULL ORDER BY locale COLLATE "C"`, faqID)
	if err != nil {
		return "", false, err
	}
	defer rows.Close()
	var locales []string
	for rows.Next() {
		var loc string
		if err := rows.Scan(&loc); err != nil {
			return "", false, err
		}
		locales = append(locales, loc)
	}
	if err := rows.Err(); err != nil {
		return "", false, err
	}
	if len(locales) == 0 {
		return "", false, nil
	}
	preferred := normalizeLocale(projectDefault)
	for _, loc := range locales {
		if strings.EqualFold(loc, preferred) {
			return loc, true, nil
		}
	}
	return locales[0], true, nil
}

// ---- Tool 9: get_project_governance ----

func (a *API) mcpGetProjectGovernance(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID      string  `json:"projectId"`
		SpaceID        *string `json:"spaceId"`
		IssueType      *string `json:"issueType"`
		OwnerUserID    *string `json:"ownerUserId"`
		EditorialState *string `json:"editorialState"`
		Sort           *string `json:"sort"`
		Limit          *int    `json:"limit"`
		Cursor         *string `json:"cursor"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	if args.Limit != nil && (*args.Limit < 1 || *args.Limit > 50) {
		return nil, toolValidationError("/limit", "limit must be between 1 and 50")
	}
	q := url.Values{}
	if args.SpaceID != nil {
		q.Set("spaceId", *args.SpaceID)
	}
	if args.IssueType != nil {
		q.Set("issueType", *args.IssueType)
	}
	if args.OwnerUserID != nil {
		q.Set("ownerUserId", *args.OwnerUserID)
	}
	if args.EditorialState != nil {
		q.Set("editorialState", *args.EditorialState)
	}
	if args.Sort != nil {
		q.Set("sort", *args.Sort)
	}
	if args.Limit != nil {
		q.Set("limit", strconv.Itoa(*args.Limit))
	}
	if args.Cursor != nil {
		q.Set("cursor", *args.Cursor)
	}
	return a.runMCPReadTx(ctx, caller, "get_project_governance", q, func(s *projectSession) (*projectResponse, error) {
		return s.projectGovernance(args.ProjectID, q)
	})
}

// ---- Tool 10: list_api_definitions ----

func (a *API) mcpListApiDefinitions(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID string  `json:"projectId"`
		Lifecycle *string `json:"lifecycle"`
		Limit     *int    `json:"limit"`
		Cursor    *string `json:"cursor"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	if args.Limit != nil && (*args.Limit < 1 || *args.Limit > 100) {
		return nil, toolValidationError("/limit", "limit must be between 1 and 100")
	}
	q := url.Values{}
	if args.Lifecycle != nil {
		q.Set("lifecycle", *args.Lifecycle)
	}
	if args.Limit != nil {
		q.Set("limit", strconv.Itoa(*args.Limit))
	}
	if args.Cursor != nil {
		q.Set("cursor", *args.Cursor)
	}
	return a.runMCPReadTx(ctx, caller, "list_api_definitions", q, func(s *projectSession) (*projectResponse, error) {
		return s.apiDefinitionOperation(args.ProjectID, q, "api-definition-list", 0)
	})
}

// ---- Tool 11: get_api_contract ----

func (a *API) mcpGetApiContract(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ApiDefinitionID string `json:"apiDefinitionId"`
		Revision        *int   `json:"revision"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ApiDefinitionID) {
		return nil, toolValidationError("/apiDefinitionId", "invalid apiDefinitionId")
	}
	if args.Revision != nil && (*args.Revision < 1 || *args.Revision > 9007199254740991) {
		return nil, toolValidationError("/revision", "revision must be >= 1")
	}

	return a.runMCPReadTx(ctx, caller, "get_api_contract", nil, func(s *projectSession) (*projectResponse, error) {
		var projectID string
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM api_definitions WHERE id=$1 AND deleted_at IS NULL`, args.ApiDefinitionID).Scan(&projectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		p, _, reject, err := s.loadProject(projectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		if !apiDefinitionAction(string(p.Authorization.Role), "read") {
			return problem("NOT_FOUND"), nil
		}
		rev := 0
		if args.Revision != nil {
			rev = *args.Revision
		} else {
			if err := s.tx.QueryRow(s.ctx, `SELECT COALESCE(MAX(revision_no), 0) FROM api_definition_revisions WHERE api_definition_id=$1`, args.ApiDefinitionID).Scan(&rev); err != nil {
				return nil, err
			}
			if rev < 1 {
				return problem("NOT_FOUND"), nil
			}
		}
		return s.getApiDefinitionContract(args.ApiDefinitionID, rev)
	})
}

// ---- Shared Markdown Export & JSON Schema Helpers ----

func exportKDocToMarkdown(
	ctx context.Context,
	s *projectSession,
	projectID, entityID, locale, title, slug string,
	body coreapi.EditorialKDoc,
) (string, error) {
	bodyMap, err := normalizeKDocMap(body)
	if err != nil {
		return "", fmt.Errorf("normalize kdoc body: %w", err)
	}
	rawContent, ok := bodyMap["content"].([]any)
	if !ok || len(rawContent) == 0 {
		return "", nil
	}
	loader := source.New(s.tx, s.storage, projectID, s.principal, locale, transfer.ContentModeLatestDraft)
	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: entityID,
		Locale:     locale,
		Title:      title,
		Slug:       slug,
		Body:       bodyMap,
	}, loader)
	if errors.Is(err, transfer.ErrEmptyScope) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("export kdoc markdown: %w", err)
	}
	if len(bundle.OrderedDocs) == 0 {
		return "", nil
	}
	return markdown.RenderDocument(bundle, bundle.OrderedDocs[0], markdown.Options{}), nil
}

func mcpObjectSchema(props map[string]any, required []string) map[string]any {
	schema := map[string]any{
		"type":                 "object",
		"properties":           props,
		"additionalProperties": false,
	}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func mcpStringSchema(description string) map[string]any {
	return map[string]any{
		"type":        "string",
		"description": description,
	}
}

func mcpIntSchema(minVal, maxVal int, description string) map[string]any {
	return map[string]any{
		"type":        "integer",
		"minimum":     minVal,
		"maximum":     maxVal,
		"description": description,
	}
}

func mcpEnumSchema(values []string, description string) map[string]any {
	return map[string]any{
		"type":        "string",
		"enum":        values,
		"description": description,
	}
}
