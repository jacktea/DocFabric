package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
)

type mcpTokenContextKey struct{}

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

const adminMCPInstructions = `DocFabric Admin MCP (/mcp/v1):
1. Draft-Only & Container Redline: Write tools only create containers (Project/Space/Folder), Assets, WorkingCopy drafts, annotations, or submit exact Revisions for human review (in_review). They never approve, reject, activate, publish, rollback, delete, or modify permissions/roles/members/tokens.
2. Space Tree Modeling (Max Depth 10):
   - Document-under-Document: Pass a parent Document's nodeId as parentNodeId when a section or chapter itself contains introductory prose or body content (e.g. README.md, index.md, 0.md), so readers can open the parent node directly and expand child sections.
   - Folder-under-Folder / Folder-under-Root: Call create_space_folder and pass its nodeId as parentNodeId when a node is a pure structural container without body text, or when child folders will be nested beneath it.
   - Hard Constraint: A folder may ONLY sit at the Space root (omit parentNodeId) or under another kind='folder' node. NEVER create a folder under a 'document' node.
3. Image & Asset References: Upload local images with upload_local_asset (when bridged by docfabric mcp) or upload_asset (small files) / import_asset_from_url to obtain an assetId, then bind images into KDoc image nodes via docfabric://asset/{assetId} in Markdown or the assetRefs map on create_document_draft / update_document_draft.`

func (a *API) newAdminMCPServer() *mcp.Server {
	srv := mcp.NewServer(mcp.ServerConfig{
		Surface: mcp.SurfaceAdmin,
		ServerInfo: mcp.ServerInfo{
			Name:    "docfabric-admin-mcp",
			Version: coreapi.ContractVersion,
		},
		Instructions:      adminMCPInstructions,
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
	writeAnnotations := mcp.ToolAnnotations{
		ReadOnlyHint:    false,
		DestructiveHint: false,
		IdempotentHint:  false,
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
				Description: "Read the permission-projected single-parent tree of folders and documents in a Space. Returned nodeId and kind ('folder' or 'document') values can be passed as parentNodeId when creating child folders or documents.",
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
		{
			Definition: mcp.ToolDefinition{
				Name:        "list_organizations",
				Description: "List Organizations accessible to the authenticated principal, masked to the API token's OrganizationScope when scoped.",
				InputSchema: mcpObjectSchema(map[string]any{}, nil),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpListOrganizations,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "list_assets",
				Description: "List active Assets in a Project with optional folderId and sha256 filters for deduplication.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId": mcpStringSchema("Target Project ID."),
					"folderId":  mcpStringSchema("Optional Asset folder ID filter."),
					"sha256":    mcpStringSchema("Optional 64-character hex SHA-256 digest filter for deduplication."),
					"limit":     mcpIntSchema(1, 100, "Page size (1..100, default 50)."),
					"cursor":    mcpStringSchema("Opaque pagination cursor."),
				}, []string{"projectId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpListAssets,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "get_asset",
				Description: "Read an active Asset's metadata, latest immutable version summary, SHA-256 digest, and strong ETag.",
				InputSchema: mcpObjectSchema(map[string]any{
					"assetId": mcpStringSchema("Target Asset ID."),
				}, []string{"assetId"}),
				Annotations: readOnlyAnnotations,
			},
			ReadOnly: true,
			Handler:  a.mcpGetAsset,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "create_document_draft",
				Description: "Create a new Document and initial WorkingCopy draft in a Space from Markdown, with optional sibling position and assetRefs image binding.",
				InputSchema: mcpObjectSchema(map[string]any{
					"spaceId":      mcpStringSchema("Target Space ID."),
					"title":        mcpStringSchema("Document title."),
					"markdown":     mcpStringSchema("Markdown body converted and validated into KDoc V1 (supports docfabric://asset/{assetId} and assetRefs)."),
					"parentNodeId": mcpStringSchema("Optional parent SpaceNode ID ('folder' or 'document' nodeId from get_space_tree, create_space_folder, or create_document_draft). Pass a folder nodeId for folder-under-root grouping, or a document nodeId for document-under-document nesting; omit to place at the Space root."),
					"position":     mcpIntSchema(1, 1000000, "Optional 1-based sibling position under parentNodeId (appends to end when omitted)."),
					"slug":         mcpStringSchema("Optional lowercase URL slug; auto-allocated when omitted."),
					"locale":       mcpStringSchema("Optional BCP-47 locale; defaults to the Space or Project default locale."),
					"audience":     mcpEnumSchema([]string{"Public", "Customer", "Partner", "Internal", "Private", "public", "customer", "partner", "internal", "private", "restricted"}, "Optional audience classification; defaults to the Space default audience."),
					"assetRefs":    mcpStringMapSchema("Optional map from Markdown image source path (e.g. './imgs/hero (1).png') to an existing Project assetId."),
				}, []string{"spaceId", "title", "markdown"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpCreateDocumentDraft,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "update_document_draft",
				Description: "Update an existing Document WorkingCopy draft from Markdown with strong ETag optimistic locking, rich-block overwrite confirmation, and optional assetRefs image binding.",
				InputSchema: mcpObjectSchema(map[string]any{
					"documentId":            mcpStringSchema("Target Document ID."),
					"etag":                  mcpStringSchema("Strong ETag of the current WorkingCopy (returned by get_document)."),
					"markdown":              mcpStringSchema("Replacement Markdown body converted and validated into KDoc V1 (supports docfabric://asset/{assetId} and assetRefs)."),
					"locale":                mcpStringSchema("Optional BCP-47 locale; defaults to the Space/Project default or first active variant."),
					"title":                 mcpStringSchema("Optional replacement title; preserves current draft title when omitted."),
					"confirmLossyOverwrite": mcpBoolSchema("Must be true to overwrite a draft containing drawingBlock, snippetRef, documentRef, or apiRef blocks."),
					"assetRefs":             mcpStringMapSchema("Optional map from Markdown image source path to an existing Project assetId."),
				}, []string{"documentId", "etag", "markdown"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpUpdateDocumentDraft,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "submit_document_for_review",
				Description: "Snapshot an exact Document Revision from the current WorkingCopy and submit it for human review (in_review); never approves or publishes.",
				InputSchema: mcpObjectSchema(map[string]any{
					"documentId": mcpStringSchema("Target Document ID."),
					"etag":       mcpStringSchema("Strong ETag of the current WorkingCopy (returned by get_document)."),
					"locale":     mcpStringSchema("Optional BCP-47 locale; defaults to the Space/Project default or first active variant."),
					"note":       mcpStringSchema("Optional submission note recorded on the editorial decision."),
				}, []string{"documentId", "etag"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpSubmitDocumentForReview,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "add_document_annotation",
				Description: "Create an open inline annotation thread or append a reply to an existing thread without modifying WorkingCopy or ETag (viewer+ allowed with read_write token).",
				InputSchema: mcpObjectSchema(map[string]any{
					"documentId":       mcpStringSchema("Target Document ID."),
					"locale":           mcpStringSchema("Optional BCP-47 locale; defaults to the Space/Project default or first active variant."),
					"body":             mcpStringSchema("Annotation comment body (1..4000 characters)."),
					"threadId":         mcpStringSchema("Optional existing annotation thread ID to reply to; creates a new open thread when omitted."),
					"blockId":          mcpStringSchema("Optional KDoc blockId anchor for a new thread."),
					"quote":            mcpStringSchema("Optional excerpt text for a new thread anchor."),
					"mentionedUserIds": mcpStringArraySchema("Optional list of readable Project member user IDs to @mention."),
				}, []string{"documentId", "body"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpAddDocumentAnnotation,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "upsert_faq_draft",
				Description: "Create a new FAQ draft or update an existing FAQ WorkingCopy draft from Markdown with strong ETag locking and rich-block overwrite confirmation.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId":             mcpStringSchema("Target Project ID."),
					"faqId":                 mcpStringSchema("Optional existing FAQ ID; when omitted, creates a new FAQ and draft."),
					"etag":                  mcpStringSchema("Strong ETag of the current FAQ WorkingCopy (required when faqId is provided)."),
					"question":              mcpStringSchema("FAQ question text."),
					"answerMarkdown":        mcpStringSchema("FAQ answer Markdown converted and validated into KDoc V1."),
					"locale":                mcpStringSchema("Optional BCP-47 locale; defaults to the Project default or first active variant."),
					"audience":              mcpEnumSchema([]string{"Public", "Customer", "Partner", "Internal", "Private", "public", "customer", "partner", "internal", "private", "restricted"}, "Optional audience classification."),
					"confirmLossyOverwrite": mcpBoolSchema("Must be true to overwrite an FAQ draft containing drawingBlock, snippetRef, documentRef, or apiRef blocks."),
				}, []string{"projectId", "question", "answerMarkdown"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpUpsertFaqDraft,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "submit_faq_for_review",
				Description: "Snapshot an exact FAQ Revision from the current WorkingCopy and submit it for human review (in_review); never approves or publishes.",
				InputSchema: mcpObjectSchema(map[string]any{
					"faqId":  mcpStringSchema("Target FAQ ID."),
					"etag":   mcpStringSchema("Strong ETag of the current FAQ WorkingCopy (returned by get_faq)."),
					"locale": mcpStringSchema("Optional BCP-47 locale; defaults to the Project default or first active variant."),
					"note":   mcpStringSchema("Optional submission note recorded on the editorial decision."),
				}, []string{"faqId", "etag"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpSubmitFaqForReview,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "create_project",
				Description: "Create a new Project inside an Organization (requires Organization administrator role).",
				InputSchema: mcpObjectSchema(map[string]any{
					"organizationId": mcpStringSchema("Target Organization ID."),
					"name":           mcpStringSchema("Project name."),
					"defaultLocale":  mcpStringSchema("BCP-47 default locale (e.g. en-US, zh-CN)."),
					"idempotencyKey": mcpStringSchema("Optional idempotency key (16..128 [A-Za-z0-9_-] characters)."),
				}, []string{"organizationId", "name", "defaultLocale"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpCreateProject,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "create_space",
				Description: "Create a new Space inside an active Project (requires Project administrator role).",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId":         mcpStringSchema("Target Project ID."),
					"name":              mcpStringSchema("Space name."),
					"slug":              mcpStringSchema("Optional lowercase Space slug (3..64 chars)."),
					"description":       mcpStringSchema("Optional plain-text Space description."),
					"defaultLocale":     mcpStringSchema("Optional BCP-47 default locale."),
					"defaultAudience":   mcpEnumSchema([]string{"Public", "Customer", "Partner", "Internal", "Private", "public", "customer", "partner", "internal", "private", "restricted"}, "Optional default audience classification."),
					"ownerUserId":       mcpStringSchema("Optional owner user ID."),
					"ownerTeamId":       mcpStringSchema("Optional owner team ID."),
					"coverImageAssetId": mcpStringSchema("Optional cover image Asset ID belonging to the Project."),
					"idempotencyKey":    mcpStringSchema("Optional idempotency key (16..128 [A-Za-z0-9_-] characters)."),
				}, []string{"projectId", "name"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpCreateSpace,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "create_space_folder",
				Description: "Create a new folder node in a Space tree (max depth 10). Folders may only be created at the Space root (omit parentNodeId) or under an existing kind='folder' node—never under a 'document' node. If a section has its own body content, create a parent Document instead and nest child Documents under it.",
				InputSchema: mcpObjectSchema(map[string]any{
					"spaceId": mcpStringSchema("Target Space ID."),
					"name":    mcpStringSchema("Folder name (1..200 characters)."),
					"labels": map[string]any{
						"type":                 "object",
						"description":          "Optional per-locale display names keyed by BCP-47 locale (e.g. {\"en-US\": \"Guides\"}).",
						"additionalProperties": mcpStringSchema("Localized folder display name (1..200 characters)."),
					},
					"parentNodeId":   mcpStringSchema("Optional parent folder nodeId (must be kind='folder'; omitting places the folder at the Space root; passing a 'document' nodeId fails with VALIDATION_FAILED)."),
					"slug":           mcpStringSchema("Optional lowercase URL slug."),
					"position":       mcpIntSchema(1, 1000000, "Optional 1-based sibling position under parentNodeId."),
					"idempotencyKey": mcpStringSchema("Optional idempotency key (16..128 [A-Za-z0-9_-] characters)."),
				}, []string{"spaceId", "name"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpCreateSpaceFolder,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "import_asset_from_url",
				Description: "Fetch an external HTTP(S) image using SSRF-hardened validation and create or SHA-256-deduplicate a Project Asset.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId":      mcpStringSchema("Target Project ID."),
					"url":            mcpStringSchema("HTTP(S) image URL to fetch."),
					"name":           mcpStringSchema("Optional Asset display name (derived from URL when omitted)."),
					"defaultAltText": mcpStringSchema("Optional default alt text (<= 2000 characters)."),
					"folderId":       mcpStringSchema("Optional Asset folder ID in the same Project."),
					"idempotencyKey": mcpStringSchema("Optional idempotency key (16..128 [A-Za-z0-9_-] characters)."),
				}, []string{"projectId", "url"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpImportAssetFromURL,
		},
		{
			Definition: mcp.ToolDefinition{
				Name:        "upload_asset",
				Description: "Upload a small base64-encoded image or PDF (within /mcp/v1 1 MiB request body limit) with adminMedia validation and SHA-256 deduplication; for larger local files use upload_local_asset.",
				InputSchema: mcpObjectSchema(map[string]any{
					"projectId":      mcpStringSchema("Target Project ID."),
					"name":           mcpStringSchema("Asset file/display name."),
					"mediaType":      mcpEnumSchema([]string{"image/png", "image/jpeg", "image/webp", "image/svg+xml", "application/pdf"}, "Declared adminMedia MIME type."),
					"contentBase64":  mcpStringSchema("Strict standard base64-encoded file bytes."),
					"defaultAltText": mcpStringSchema("Optional default alt text (<= 2000 characters)."),
					"folderId":       mcpStringSchema("Optional Asset folder ID in the same Project."),
					"idempotencyKey": mcpStringSchema("Optional idempotency key (16..128 [A-Za-z0-9_-] characters)."),
				}, []string{"projectId", "name", "mediaType", "contentBase64"}),
				Annotations: writeAnnotations,
			},
			ReadOnly: false,
			Handler:  a.mcpUploadAsset,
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
	principal, dErr, err := resolveBearerPrincipal(ctx, q, rawToken, lockCredential)
	if err != nil {
		return mcp.CallerContext{}, nil, err
	}
	if dErr != nil {
		return mcp.CallerContext{}, domainErrToMCPHTTPError(dErr), nil
	}
	return mcp.CallerContext{
		UserID:            principal.UserID,
		DisplayName:       principal.DisplayName,
		CredentialID:      principal.CredentialID,
		OrganizationScope: principal.OrganizationScope,
		AccessScope:       principal.AccessScope,
	}, nil, nil
}

func (a *API) runMCPReadTx(
	ctx context.Context,
	caller mcp.CallerContext,
	operation string,
	query url.Values,
	fn func(s *projectSession) (*projectResponse, error),
) (any, error) {
	return a.runMCPTx(ctx, caller, operation, http.MethodGet, query, fn, nil)
}

func (a *API) runMCPTx(
	ctx context.Context,
	caller mcp.CallerContext,
	operation string,
	httpMethod string,
	query url.Values,
	fn func(s *projectSession) (*projectResponse, error),
	state *objectWriteState,
) (any, error) {
	if a.db == nil {
		return nil, errors.New("core database unavailable")
	}
	tx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Verify credential/session inside the transaction without upfront credential
	// locking so Organization locks always precede credential rows.
	token, _ := ctx.Value(mcpTokenContextKey{}).(string)
	if token == "" {
		return nil, &mcp.ToolError{
			Code:      mcp.ToolErrForbidden,
			Message:   "Bearer credential missing",
			Retryable: false,
		}
	}
	freshCaller, httpErr, err := a.lookupBearerCaller(ctx, tx, token, false)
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
	if httpMethod != http.MethodGet && freshCaller.AccessScope == mcp.AccessScopeReadOnly {
		return nil, &mcp.ToolError{
			Code:      mcp.ToolErrTokenScopeReadOnly,
			Message:   "API token accessScope is read_only; write tools are forbidden",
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
		Method: httpMethod,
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
		objects:   state,
	}
	committed := false
	var staged error
	defer func() {
		if committed || errors.Is(staged, errObjectsStaged) {
			return
		}
		for _, undo := range s.cleanup {
			undo()
		}
	}()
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
	if state != nil && state.uploaded == nil && len(state.staged)+len(state.removals)+len(state.verifications) > 0 {
		staged = errObjectsStaged
		return nil, staged
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	committed = true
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
	case http.StatusPreconditionFailed:
		return &mcp.ToolError{
			Code:      mcp.ToolErrPreconditionFailed,
			Message:   nonEmpty(title, "Precondition failed"),
			Retryable: true,
		}
	case http.StatusConflict:
		if code == "ARCHIVED" {
			return &mcp.ToolError{
				Code:      mcp.ToolErrArchived,
				Message:   "Resource is archived",
				Retryable: false,
			}
		}
		var conflictDetails any
		if code != "" {
			conflictDetails = map[string]any{"reason": code}
		}
		return &mcp.ToolError{
			Code:      mcp.ToolErrValidationFailed,
			Message:   nonEmpty(title, "Conflict"),
			Retryable: false,
			Details:   conflictDetails,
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
		if code == "ANNOTATION_MENTION_FORBIDDEN" {
			mentionDetails := map[string]any{"reason": "ANNOTATION_MENTION_FORBIDDEN"}
			if m, ok := resp.body.(map[string]any); ok {
				if forbiddenIDs, has := m["forbiddenUserIds"]; has {
					mentionDetails["forbiddenUserIds"] = forbiddenIDs
				}
			}
			return &mcp.ToolError{
				Code:      mcp.ToolErrForbidden,
				Message:   nonEmpty(title, "One or more mentioned users cannot access this document"),
				Retryable: false,
				Details:   mentionDetails,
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
		// Push the limit into SQL: core_project_role runs per visible row and FOR
		// SHARE locks every scanned row, so fetching the full set to truncate in Go
		// costs O(all visible projects) for at most `limit` useful rows.
		rows, err := s.tx.Query(s.ctx, selectProject+` WHERE core_project_role(p.id,$1) IS NOT NULL ORDER BY p.organization_id COLLATE "C", p.id COLLATE "C" LIMIT $2 FOR SHARE OF p`, s.principal, limit)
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
		return &projectResponse{
			status: http.StatusOK,
			body: map[string]any{
				"items":      items,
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
	var kindPtr *coreapi.SearchProjectParamsKind
	if args.Kind != nil {
		k := coreapi.SearchProjectParamsKind(*args.Kind)
		kindPtr = &k
	}
	var cidPtr *coreapi.Id
	if args.CategoryID != nil {
		cid := coreapi.Id(*args.CategoryID)
		cidPtr = &cid
	}
	var esPtr *coreapi.SearchProjectParamsEditorialState
	if args.EditorialState != nil {
		es := coreapi.SearchProjectParamsEditorialState(*args.EditorialState)
		esPtr = &es
	}
	var locPtr *coreapi.Locale
	if args.Locale != nil {
		loc := coreapi.Locale(*args.Locale)
		locPtr = &loc
	}
	return mapDomainResultToTool(a.domainRuntime().SearchAdmin(ctx, callerAuthFromMCP(ctx, caller), AdminSearchInput{
		ProjectID:      args.ProjectID,
		Q:              trimmedQuery,
		SpaceID:        args.SpaceID,
		Kind:           kindPtr,
		CategoryID:     cidPtr,
		EditorialState: esPtr,
		Locale:         locPtr,
		Offset:         offset,
		Limit:          limit,
		Operation:      "mcp.search_admin",
	}))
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

	return mapDomainResultToTool(runDomainRead(ctx, a.domainRuntime(), callerAuthFromMCP(ctx, caller), TxSpec{Operation: "mcp.get_document"}, func(d *DomainTx) (mcpGetDocumentResult, error) {
		var zero mcpGetDocumentResult
		docScope, err := d.OpenDocument(args.DocumentID, "", false)
		if err != nil {
			return zero, err
		}
		if err := docScope.RequireRead(); err != nil {
			return zero, err
		}
		targetLocale, found, err := resolveMCPDocumentLocaleTx(d.Context(), d.Tx(), args.DocumentID, docScope.Document.space, docScope.Project.DefaultLocale, args.Locale, false)
		if err != nil {
			return zero, err
		}
		if !found {
			return zero, domainProblem("NOT_FOUND")
		}
		docRepr, err := documentRepresentationTx(d.Context(), d.Tx(), d.Principal().UserID, docScope.Document, docScope.Project.OrganizationId)
		if err != nil {
			return zero, err
		}
		var editorialState string
		var approvedRev, reviewRev *int
		err = d.Tx().QueryRow(d.Context(), `SELECT editorial_state::text, approved_revision, review_revision
  FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL`, args.DocumentID, targetLocale).
			Scan(&editorialState, &approvedRev, &reviewRev)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		wc, err := draftRepresentationTx(d.Context(), d.Tx(), args.DocumentID, targetLocale, d.Principal().UserID, docScope.Document.role(), false)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		md, err := exportKDocToMarkdownTx(d.Context(), d.Tx(), d.Principal().UserID, docScope.Project.ProjectId, docScope.Document.id, targetLocale, wc.Title, derefString(docScope.Document.slug), wc.Body)
		if err != nil {
			return zero, err
		}
		res := mcpGetDocumentResult{
			DocumentID:       docScope.Document.id,
			ProjectID:        docScope.Project.ProjectId,
			SpaceID:          docScope.Document.space,
			Slug:             docScope.Document.slug,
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
		return res, nil
	}))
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
		targetLocale, found, err := resolveMCPDocumentLocaleTx(s.ctx, s.tx, args.DocumentID, docRow.space, p.DefaultLocale, args.Locale, false)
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
		return s.listDocumentAnnotationThreadsWithDoc(p, docRow, q)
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

	return mapDomainResultToTool(runDomainRead(ctx, a.domainRuntime(), callerAuthFromMCP(ctx, caller), TxSpec{Operation: "mcp.get_faq"}, func(d *DomainTx) (mcpGetFaqResult, error) {
		var zero mcpGetFaqResult
		faqScope, err := d.OpenFaq(args.FaqID, "", false)
		if err != nil {
			return zero, err
		}
		faqRepr, _, err := faqRepresentationWithVersionTx(d.Context(), d.Tx(), args.FaqID, faqScope.Project)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		targetLocale, found, err := resolveFaqLocaleTx(d.Context(), d.Tx(), args.FaqID, faqScope.Project.DefaultLocale, args.Locale)
		if err != nil {
			return zero, err
		}
		if !found {
			return zero, domainProblem("NOT_FOUND")
		}
		var editorialState string
		var approvedRev, reviewRev *int
		err = d.Tx().QueryRow(d.Context(), `SELECT editorial_state::text, approved_revision, review_revision
  FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL`, args.FaqID, targetLocale).
			Scan(&editorialState, &approvedRev, &reviewRev)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		wc, err := faqDraftRepresentationTx(d.Context(), d.Tx(), args.FaqID, targetLocale, d.Principal().UserID, string(faqScope.Project.Authorization.Role), false)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		answerMD, err := exportKDocToMarkdownTx(d.Context(), d.Tx(), d.Principal().UserID, faqScope.Project.ProjectId, args.FaqID, targetLocale, wc.Question, args.FaqID, wc.Answer)
		if err != nil {
			return zero, err
		}
		relatedDocs := []coreapi.FaqRelatedDocument{}
		for _, ref := range faqDocumentRefsIn(wc.Answer) {
			item, relErr := resolveFaqDocumentTx(d.Context(), d.Tx(), d.Principal().UserID, faqScope.Project.ProjectId, targetLocale, ref)
			if relErr != nil {
				return zero, relErr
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
		return mcpGetFaqResult{
			FaqID:            args.FaqID,
			ProjectID:        faqScope.Project.ProjectId,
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
		}, nil
	}))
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

func exportKDocToMarkdownTx(
	ctx context.Context,
	tx pgx.Tx,
	principal string,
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
	// The read-only Markdown export names images, attachments and drawings by
	// their committed metadata; it never downloads object bytes.
	loader := source.NewMetadataOnly(tx, projectID, principal, locale, transfer.ContentModeLatestDraft)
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

func mcpBoolSchema(description string) map[string]any {
	return map[string]any{
		"type":        "boolean",
		"description": description,
	}
}

func mcpStringArraySchema(description string) map[string]any {
	return map[string]any{
		"type":        "array",
		"items":       map[string]any{"type": "string"},
		"description": description,
	}
}

func mcpStringMapSchema(description string) map[string]any {
	return map[string]any{
		"type":                 "object",
		"additionalProperties": map[string]any{"type": "string"},
		"description":          description,
	}
}

// ---- Controlled Write Tools (P3-T052, ReadOnly: false) ----

func parseMCPMarkdown(rawMarkdown, fileName, pointer string) (map[string]any, []coreapi.ImportWarning, *mcp.ToolError) {
	body, warnings, _, toolErr := parseMCPMarkdownWithAssets(rawMarkdown, fileName, pointer, nil)
	return body, warnings, toolErr
}

func cleanLocalAssetRefKey(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "docfabric://") {
		return ""
	}
	normalized := strings.ReplaceAll(trimmed, "\\", "/")
	if unescaped, err := url.PathUnescape(normalized); err == nil && unescaped != "" {
		normalized = unescaped
	}
	return path.Clean(normalized)
}

func resolveMCPAssetRef(sourceRef string, exact, unescaped, cleaned map[string]string) (string, bool) {
	if id, ok := exact[sourceRef]; ok {
		return id, true
	}
	if id, ok := unescaped[sourceRef]; ok {
		return id, true
	}
	if rawUnescaped, err := url.PathUnescape(sourceRef); err == nil && rawUnescaped != "" {
		if id, ok := exact[rawUnescaped]; ok {
			return id, true
		}
		if id, ok := unescaped[rawUnescaped]; ok {
			return id, true
		}
	}
	if clean := cleanLocalAssetRefKey(sourceRef); clean != "" {
		if id, ok := cleaned[clean]; ok {
			return id, true
		}
	}
	return "", false
}

func validateAndIndexMCPAssetRefs(assetRefs map[string]string) (exact, unescaped, cleaned map[string]string, assetIDs []string, toolErr *mcp.ToolError) {
	if len(assetRefs) == 0 {
		return nil, nil, nil, nil, nil
	}
	exact = make(map[string]string, len(assetRefs))
	unescaped = make(map[string]string, len(assetRefs))
	cleaned = make(map[string]string, len(assetRefs))
	seen := make(map[string]bool, len(assetRefs))
	for rawRef, assetID := range assetRefs {
		if !utf8.ValidString(rawRef) || strings.ContainsRune(rawRef, 0) || strings.TrimSpace(rawRef) == "" {
			return nil, nil, nil, nil, toolValidationError("/assetRefs", "assetRefs keys must be non-empty valid UTF-8 strings")
		}
		if !idPattern.MatchString(assetID) {
			return nil, nil, nil, nil, toolValidationError("/assetRefs", "assetRefs contains an invalid assetId")
		}
		exact[rawRef] = assetID
		if un, err := url.PathUnescape(rawRef); err == nil && un != "" {
			if _, exists := unescaped[un]; !exists {
				unescaped[un] = assetID
			}
		}
		if c := cleanLocalAssetRefKey(rawRef); c != "" {
			if _, exists := cleaned[c]; !exists {
				cleaned[c] = assetID
			}
		}
		if !seen[assetID] {
			seen[assetID] = true
			assetIDs = append(assetIDs, assetID)
		}
	}
	return exact, unescaped, cleaned, assetIDs, nil
}

func parseMCPMarkdownWithAssets(
	rawMarkdown, fileName, pointer string,
	assetRefs map[string]string,
) (map[string]any, []coreapi.ImportWarning, []string, *mcp.ToolError) {
	if !utf8.ValidString(rawMarkdown) || strings.ContainsRune(rawMarkdown, 0) {
		return nil, nil, nil, toolValidationError(pointer, "markdown must be valid UTF-8 without NUL bytes")
	}
	exactRefs, unescapedRefs, cleanedRefs, mapAssetIDs, refErr := validateAndIndexMCPAssetRefs(assetRefs)
	if refErr != nil {
		return nil, nil, nil, refErr
	}

	parsed, err := markdown.Parse([]byte(rawMarkdown), markdown.ParseOptions{
		FileName:  fileName,
		EntryPath: fileName,
	})
	if err != nil {
		return nil, nil, nil, toolValidationError(pointer, "failed to parse markdown into KDoc V1")
	}

	resolved := make(map[string]string, len(parsed.Images))
	resolvedSourceRefs := make(map[string]bool, len(parsed.Images))
	seenAssetIDs := make(map[string]bool, len(mapAssetIDs)+len(parsed.Images))
	referencedAssetIDs := make([]string, 0, len(mapAssetIDs)+len(parsed.Images))
	for _, id := range mapAssetIDs {
		seenAssetIDs[id] = true
		referencedAssetIDs = append(referencedAssetIDs, id)
	}

	parsedImages := source.ToCoreAPIImportImageRefs(parsed.Images)
	const docfabricAssetPrefix = "docfabric://asset/"
	for _, ref := range parsedImages {
		placeholder := string(ref.PlaceholderAssetId)
		if strings.HasPrefix(strings.ToLower(ref.SourceRef), docfabricAssetPrefix) {
			assetID := strings.TrimSpace(ref.SourceRef[len(docfabricAssetPrefix):])
			if !idPattern.MatchString(assetID) {
				return nil, nil, nil, toolValidationError(pointer, "invalid docfabric://asset/ reference")
			}
			resolved[placeholder] = assetID
			if !seenAssetIDs[assetID] {
				seenAssetIDs[assetID] = true
				referencedAssetIDs = append(referencedAssetIDs, assetID)
			}
			continue
		}
		if len(assetRefs) > 0 {
			if assetID, ok := resolveMCPAssetRef(ref.SourceRef, exactRefs, unescapedRefs, cleanedRefs); ok {
				resolved[placeholder] = assetID
				resolvedSourceRefs[ref.SourceRef] = true
				if !seenAssetIDs[assetID] {
					seenAssetIDs[assetID] = true
					referencedAssetIDs = append(referencedAssetIDs, assetID)
				}
			}
		}
	}

	cleanBody, err := replaceImportImagePlaceholders(parsed.Body, resolved, parsedImages)
	if err != nil {
		return nil, nil, nil, toolValidationError(pointer, "failed to normalize parsed KDoc body")
	}
	if _, err := source.ToCoreAPIKDoc(cleanBody); err != nil {
		return nil, nil, nil, toolValidationError(pointer, "parsed KDoc V1 failed contract validation")
	}

	warnings := ImportWarningsOrEmpty(source.ToCoreAPIImportWarnings(parsed.Warnings))
	if len(resolvedSourceRefs) > 0 && len(warnings) > 0 {
		filtered := make([]coreapi.ImportWarning, 0, len(warnings))
		for _, w := range warnings {
			if w.Code == coreapi.ImportWarningImageUnavailable && isSingleFileResolvedImageWarning(w.Message, resolvedSourceRefs) {
				continue
			}
			filtered = append(filtered, w)
		}
		warnings = filtered
	}
	slices.Sort(referencedAssetIDs)
	return cleanBody, warnings, referencedAssetIDs, nil
}

func isSingleFileResolvedImageWarning(msg string, resolvedSourceRefs map[string]bool) bool {
	for ref := range resolvedSourceRefs {
		if msg == fmt.Sprintf("local relative image %q has no file bytes in single-file Markdown upload", ref) {
			return true
		}
	}
	return false
}

func normalizeMCPAudience(raw *string, fallback coreapi.Audience) (coreapi.Audience, *mcp.ToolError) {
	if raw == nil {
		return fallback, nil
	}
	switch strings.ToLower(strings.TrimSpace(*raw)) {
	case "public":
		return coreapi.Audience("Public"), nil
	case "customer":
		return coreapi.Audience("Customer"), nil
	case "partner":
		return coreapi.Audience("Partner"), nil
	case "internal":
		return coreapi.Audience("Internal"), nil
	case "private", "restricted":
		return coreapi.Audience("Private"), nil
	default:
		return "", toolValidationError("/audience", "audience must be Public, Customer, Partner, Internal, or Private (or public/internal/restricted)")
	}
}

func parseMCPOptionalNote(raw *string) (*string, *mcp.ToolError) {
	if raw == nil {
		return nil, nil
	}
	if !utf8.ValidString(*raw) || strings.ContainsRune(*raw, 0) {
		return nil, toolValidationError("/note", "note must be valid UTF-8")
	}
	trimmed := strings.TrimSpace(*raw)
	if utf8.RuneCountInString(trimmed) > 4000 {
		return nil, toolValidationError("/note", "note must be at most 4000 characters")
	}
	if trimmed == "" {
		return nil, nil
	}
	return &trimmed, nil
}

func mcpPreconditionFailedError(message, currentETag string) *mcp.ToolError {
	return &mcp.ToolError{
		Code:      mcp.ToolErrPreconditionFailed,
		Message:   message,
		Retryable: true,
		Details:   map[string]any{"currentEtag": currentETag},
	}
}

func mcpLossyOverwriteError(lossy []string) *mcp.ToolError {
	return &mcp.ToolError{
		Code:      mcp.ToolErrLossyOverwrite,
		Message:   "Existing draft contains rich blocks that cannot round-trip through Markdown; pass confirmLossyOverwrite=true to overwrite",
		Retryable: true,
		Details:   map[string]any{"lossyBlocks": lossy},
	}
}

// ---- Tool 12: create_document_draft ----

type mcpCreateDocumentDraftResult struct {
	DocumentID     string                  `json:"documentId"`
	NodeID         string                  `json:"nodeId"`
	ProjectID      string                  `json:"projectId"`
	SpaceID        string                  `json:"spaceId"`
	Position       int                     `json:"position"`
	Slug           string                  `json:"slug"`
	Locale         string                  `json:"locale"`
	Title          string                  `json:"title"`
	Audience       coreapi.Audience        `json:"audience"`
	EditorialState string                  `json:"editorialState"`
	ETag           string                  `json:"etag"`
	Warnings       []coreapi.ImportWarning `json:"warnings"`
}

func (a *API) mcpCreateDocumentDraft(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		SpaceID      string            `json:"spaceId"`
		Title        string            `json:"title"`
		Markdown     string            `json:"markdown"`
		ParentNodeID *string           `json:"parentNodeId"`
		Position     *int              `json:"position"`
		Slug         *string           `json:"slug"`
		Locale       *string           `json:"locale"`
		Audience     *string           `json:"audience"`
		AssetRefs    map[string]string `json:"assetRefs"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.SpaceID) {
		return nil, toolValidationError("/spaceId", "invalid spaceId")
	}
	trimmedTitle := strings.TrimSpace(args.Title)
	if trimmedTitle == "" || !utf8.ValidString(trimmedTitle) || strings.ContainsRune(trimmedTitle, 0) {
		return nil, toolValidationError("/title", "title must not be empty")
	}
	if args.ParentNodeID != nil && !idPattern.MatchString(*args.ParentNodeID) {
		return nil, toolValidationError("/parentNodeId", "invalid parentNodeId")
	}
	if args.Position != nil && *args.Position < 1 {
		return nil, toolValidationError("/position", "position must be >= 1")
	}
	var explicitSlug *string
	if args.Slug != nil {
		if len(*args.Slug) > maxContentSlug || !contentSlugPattern.MatchString(*args.Slug) {
			return nil, toolValidationError("/slug", "invalid slug")
		}
		s := *args.Slug
		explicitSlug = &s
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}
	var audienceStr string
	if args.Audience != nil {
		normAud, audErr := normalizeMCPAudience(args.Audience, "")
		if audErr != nil {
			return nil, audErr
		}
		audienceStr = string(normAud)
	}

	parsedBody, warnings, referencedAssetIDs, mdErr := parseMCPMarkdownWithAssets(args.Markdown, trimmedTitle+".md", "/markdown", args.AssetRefs)
	if mdErr != nil {
		return nil, mdErr
	}

	res, err := a.domainRuntime().CreateDocumentDraft(ctx, callerAuthFromMCP(ctx, caller), CreateDocumentDraftInput{
		SpaceID:            args.SpaceID,
		Locale:             args.Locale,
		Title:              trimmedTitle,
		Audience:           audienceStr,
		ParentNodeID:       args.ParentNodeID,
		Position:           args.Position,
		Slug:               explicitSlug,
		Body:               parsedBody,
		BodyPointer:        "/markdown",
		ReferencedAssetIDs: referencedAssetIDs,
		Operation:          "mcp.create_document_draft",
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	var docSlug string
	if res.Document.Slug != nil {
		docSlug = string(*res.Document.Slug)
	}
	return mcpCreateDocumentDraftResult{
		DocumentID:     res.Document.DocumentId,
		NodeID:         res.Document.DocumentId,
		ProjectID:      res.Document.ProjectId,
		SpaceID:        res.Document.SpaceId,
		Position:       res.Document.Position,
		Slug:           docSlug,
		Locale:         res.Locale,
		Title:          res.Title,
		Audience:       res.Audience,
		EditorialState: "draft",
		ETag:           res.WorkingCopyETag,
		Warnings:       warnings,
	}, nil
}

// ---- Tool 13: update_document_draft ----

type mcpUpdateDocumentDraftResult struct {
	DocumentID            string                  `json:"documentId"`
	Locale                string                  `json:"locale"`
	Title                 string                  `json:"title"`
	ETag                  string                  `json:"etag"`
	Warnings              []coreapi.ImportWarning `json:"warnings"`
	OverwrittenRichBlocks []string                `json:"overwrittenRichBlocks"`
}

func (a *API) mcpUpdateDocumentDraft(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		DocumentID            string            `json:"documentId"`
		ETag                  string            `json:"etag"`
		Markdown              string            `json:"markdown"`
		Locale                *string           `json:"locale"`
		Title                 *string           `json:"title"`
		ConfirmLossyOverwrite bool              `json:"confirmLossyOverwrite"`
		AssetRefs             map[string]string `json:"assetRefs"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.DocumentID) {
		return nil, toolValidationError("/documentId", "invalid documentId")
	}
	if strings.TrimSpace(args.ETag) == "" {
		return nil, toolValidationError("/etag", "etag is required")
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}
	var nextTitle *string
	if args.Title != nil {
		trimmed := strings.TrimSpace(*args.Title)
		if trimmed == "" || !utf8.ValidString(trimmed) || strings.ContainsRune(trimmed, 0) {
			return nil, toolValidationError("/title", "title must not be empty")
		}
		nextTitle = &trimmed
	}
	if !utf8.ValidString(args.Markdown) || strings.ContainsRune(args.Markdown, 0) {
		return nil, toolValidationError("/markdown", "markdown must be valid UTF-8 without NUL bytes")
	}
	if _, _, _, _, refErr := validateAndIndexMCPAssetRefs(args.AssetRefs); refErr != nil {
		return nil, refErr
	}

	var warnings []coreapi.ImportWarning
	res, err := a.domainRuntime().SaveDocumentWorkingCopy(ctx, callerAuthFromMCP(ctx, caller), SaveDocumentWorkingCopyInput{
		DocumentID:              args.DocumentID,
		Locale:                  args.Locale,
		UseETagPreconditionOnly: true,
		ExpectedETag:            args.ETag,
		ConfirmLossyOverwrite:   args.ConfirmLossyOverwrite,
		BodyPointer:             "/markdown",
		Operation:               "mcp.update_document_draft",
		ResolveMCPContent: func(currentTitle string) (string, any, []string, error) {
			resolvedTitle := currentTitle
			if nextTitle != nil {
				resolvedTitle = *nextTitle
			}
			parsedBody, parsedWarnings, referencedAssetIDs, mdErr := parseMCPMarkdownWithAssets(args.Markdown, resolvedTitle+".md", "/markdown", args.AssetRefs)
			if mdErr != nil {
				return "", nil, nil, mdErr
			}
			warnings = parsedWarnings
			return resolvedTitle, parsedBody, referencedAssetIDs, nil
		},
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	lossy := res.OverwrittenRichBlocks
	if lossy == nil {
		lossy = []string{}
	}
	return mcpUpdateDocumentDraftResult{
		DocumentID:            args.DocumentID,
		Locale:                res.WorkingCopy.Locale,
		Title:                 res.WorkingCopy.Title,
		ETag:                  res.ETag,
		Warnings:              warnings,
		OverwrittenRichBlocks: lossy,
	}, nil
}

// ---- Tool 14: submit_document_for_review ----

type mcpSubmitDocumentForReviewResult struct {
	DocumentID     string `json:"documentId"`
	Locale         string `json:"locale"`
	Revision       int    `json:"revision"`
	EditorialState string `json:"editorialState"`
}

func (a *API) mcpSubmitDocumentForReview(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		DocumentID string  `json:"documentId"`
		ETag       string  `json:"etag"`
		Locale     *string `json:"locale"`
		Note       *string `json:"note"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.DocumentID) {
		return nil, toolValidationError("/documentId", "invalid documentId")
	}
	if strings.TrimSpace(args.ETag) == "" {
		return nil, toolValidationError("/etag", "etag is required")
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}
	reason, noteErr := parseMCPOptionalNote(args.Note)
	if noteErr != nil {
		return nil, noteErr
	}

	res, err := a.domainRuntime().FreezeAndSubmitDocumentForReview(ctx, callerAuthFromMCP(ctx, caller), FreezeAndSubmitDocumentInput{
		DocumentID: args.DocumentID,
		Locale:     args.Locale,
		ETag:       args.ETag,
		Note:       reason,
		Operation:  "mcp.submit_document_for_review",
	})
	return mapDomainResultToTool(mcpSubmitDocumentForReviewResult{
		DocumentID:     res.DocumentID,
		Locale:         res.Locale,
		Revision:       res.Revision,
		EditorialState: res.EditorialState,
	}, err)
}

// ---- Tool 15: add_document_annotation ----

type mcpAddDocumentAnnotationResult struct {
	ThreadID   string                             `json:"threadId"`
	CommentID  string                             `json:"commentId"`
	DocumentID string                             `json:"documentId"`
	Locale     string                             `json:"locale"`
	Status     string                             `json:"status"`
	Thread     *coreapi.DocumentAnnotationThread  `json:"thread,omitempty"`
	Comment    *coreapi.DocumentAnnotationComment `json:"comment,omitempty"`
}

func (a *API) mcpAddDocumentAnnotation(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		DocumentID       string   `json:"documentId"`
		Locale           *string  `json:"locale"`
		Body             string   `json:"body"`
		ThreadID         *string  `json:"threadId"`
		BlockID          *string  `json:"blockId"`
		Quote            *string  `json:"quote"`
		MentionedUserIDs []string `json:"mentionedUserIds"`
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
	if !utf8.ValidString(args.Body) || strings.ContainsRune(args.Body, 0) {
		return nil, toolValidationError("/body", "body must be valid UTF-8")
	}
	bodyRunes := utf8.RuneCountInString(args.Body)
	if bodyRunes < 1 || bodyRunes > 4000 || strings.TrimSpace(args.Body) == "" {
		return nil, toolValidationError("/body", "body must be 1..4000 non-whitespace characters")
	}
	if args.ThreadID != nil && !idPattern.MatchString(*args.ThreadID) {
		return nil, toolValidationError("/threadId", "invalid threadId")
	}
	if args.BlockID != nil && !idPattern.MatchString(*args.BlockID) {
		return nil, toolValidationError("/blockId", "invalid blockId")
	}
	if args.Quote != nil && (!utf8.ValidString(*args.Quote) || strings.ContainsRune(*args.Quote, 0)) {
		return nil, toolValidationError("/quote", "quote must be valid UTF-8")
	}
	if len(args.MentionedUserIDs) > 20 {
		return nil, toolValidationError("/mentionedUserIds", "mentionedUserIds may contain at most 20 users")
	}
	seenMentions := make(map[string]bool, len(args.MentionedUserIDs))
	for _, uid := range args.MentionedUserIDs {
		if !idPattern.MatchString(uid) || seenMentions[uid] {
			return nil, toolValidationError("/mentionedUserIds", "invalid or duplicate user ID in mentionedUserIds")
		}
		seenMentions[uid] = true
	}

	if args.ThreadID != nil {
		res, err := a.domainRuntime().ReplyAnnotationComment(ctx, callerAuthFromMCP(ctx, caller), ReplyAnnotationCommentInput{
			DocumentID:       args.DocumentID,
			ThreadID:         *args.ThreadID,
			RequiredLocale:   args.Locale,
			Body:             args.Body,
			MentionedUserIDs: args.MentionedUserIDs,
			Operation:        "mcp.add_document_annotation",
		})
		if err != nil {
			return mapDomainResultToTool(nil, err)
		}
		return mcpAddDocumentAnnotationResult{
			ThreadID:   res.ThreadID,
			CommentID:  res.Comment.CommentId,
			DocumentID: args.DocumentID,
			Locale:     res.Locale,
			Status:     res.Status,
			Comment:    &res.Comment,
		}, nil
	}

	res, err := a.domainRuntime().CreateAnnotationThread(ctx, callerAuthFromMCP(ctx, caller), CreateAnnotationThreadInput{
		DocumentID:       args.DocumentID,
		OptionalLocale:   args.Locale,
		AnchorKind:       "block",
		BlockID:          args.BlockID,
		Quote:            args.Quote,
		Body:             args.Body,
		MentionedUserIDs: args.MentionedUserIDs,
		Operation:        "mcp.add_document_annotation",
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	commentID := ""
	if len(res.Thread.Comments) > 0 {
		commentID = res.Thread.Comments[0].CommentId
	}
	return mcpAddDocumentAnnotationResult{
		ThreadID:   res.Thread.ThreadId,
		CommentID:  commentID,
		DocumentID: args.DocumentID,
		Locale:     res.Locale,
		Status:     string(res.Thread.Status),
		Thread:     &res.Thread,
	}, nil
}

// ---- Tool 16: upsert_faq_draft ----

type mcpUpsertFaqDraftResult struct {
	FaqID                 string                  `json:"faqId"`
	ProjectID             string                  `json:"projectId"`
	Locale                string                  `json:"locale"`
	Question              string                  `json:"question"`
	Audience              coreapi.Audience        `json:"audience"`
	EditorialState        string                  `json:"editorialState"`
	ETag                  string                  `json:"etag"`
	Created               bool                    `json:"created"`
	Warnings              []coreapi.ImportWarning `json:"warnings"`
	OverwrittenRichBlocks []string                `json:"overwrittenRichBlocks"`
}

func (a *API) mcpUpsertFaqDraft(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID             string  `json:"projectId"`
		FaqID                 *string `json:"faqId"`
		ETag                  *string `json:"etag"`
		Question              string  `json:"question"`
		AnswerMarkdown        string  `json:"answerMarkdown"`
		Locale                *string `json:"locale"`
		Audience              *string `json:"audience"`
		ConfirmLossyOverwrite bool    `json:"confirmLossyOverwrite"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	if args.FaqID != nil && !idPattern.MatchString(*args.FaqID) {
		return nil, toolValidationError("/faqId", "invalid faqId")
	}
	if args.FaqID != nil && (args.ETag == nil || strings.TrimSpace(*args.ETag) == "") {
		return nil, toolValidationError("/etag", "etag is required when updating an existing FAQ")
	}
	trimmedQuestion := strings.TrimSpace(args.Question)
	if trimmedQuestion == "" || !utf8.ValidString(trimmedQuestion) || strings.ContainsRune(trimmedQuestion, 0) {
		return nil, toolValidationError("/question", "question must not be empty")
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}
	var audiencePtr *string
	if args.Audience != nil {
		normAud, audErr := normalizeMCPAudience(args.Audience, "")
		if audErr != nil {
			return nil, audErr
		}
		s := string(normAud)
		audiencePtr = &s
	}
	if !utf8.ValidString(args.AnswerMarkdown) || strings.ContainsRune(args.AnswerMarkdown, 0) {
		return nil, toolValidationError("/answerMarkdown", "answerMarkdown must be valid UTF-8 without NUL bytes")
	}

	var warnings []coreapi.ImportWarning
	resolveAnswer := func() (any, []string, error) {
		parsedBody, parsedWarnings, referencedAssetIDs, mdErr := parseMCPMarkdownWithAssets(args.AnswerMarkdown, "faq.md", "/answerMarkdown", nil)
		if mdErr != nil {
			return nil, nil, mdErr
		}
		warnings = parsedWarnings
		return parsedBody, referencedAssetIDs, nil
	}

	if args.FaqID == nil {
		var loc string
		if args.Locale != nil {
			loc = *args.Locale
		}
		aud := "Customer"
		if audiencePtr != nil {
			aud = *audiencePtr
		}
		res, err := a.domainRuntime().CreateFaqDraft(ctx, callerAuthFromMCP(ctx, caller), CreateFaqDraftInput{
			ProjectID:         args.ProjectID,
			Locale:            loc,
			UseProjectDefault: true,
			Question:          trimmedQuestion,
			Audience:          aud,
			AnswerPointer:     "/answerMarkdown",
			Operation:         "mcp.upsert_faq_draft",
			ResolveMCPAnswer:  resolveAnswer,
		})
		if err != nil {
			return mapDomainResultToTool(nil, err)
		}
		return mcpUpsertFaqDraftResult{
			FaqID:                 res.Faq.FaqId,
			ProjectID:             args.ProjectID,
			Locale:                res.Locale,
			Question:              res.Question,
			Audience:              res.Audience,
			EditorialState:        "draft",
			ETag:                  res.WorkingCopyETag,
			Created:               true,
			Warnings:              warnings,
			OverwrittenRichBlocks: []string{},
		}, nil
	}

	projGuard := args.ProjectID
	res, err := a.domainRuntime().SaveFaqWorkingCopy(ctx, callerAuthFromMCP(ctx, caller), SaveFaqWorkingCopyInput{
		ProjectID:               &projGuard,
		FaqID:                   *args.FaqID,
		Locale:                  args.Locale,
		UseETagPreconditionOnly: true,
		ExpectedETag:            *args.ETag,
		ConfirmLossyOverwrite:   args.ConfirmLossyOverwrite,
		Question:                trimmedQuestion,
		Audience:                audiencePtr,
		AnswerPointer:           "/answerMarkdown",
		Operation:               "mcp.upsert_faq_draft",
		ResolveMCPAnswer:        resolveAnswer,
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	lossy := res.OverwrittenRichBlocks
	if lossy == nil {
		lossy = []string{}
	}
	return mcpUpsertFaqDraftResult{
		FaqID:                 *args.FaqID,
		ProjectID:             res.ProjectID,
		Locale:                res.WorkingCopy.Locale,
		Question:              res.WorkingCopy.Question,
		Audience:              res.WorkingCopy.Audience,
		EditorialState:        res.EditorialState,
		ETag:                  res.ETag,
		Created:               false,
		Warnings:              warnings,
		OverwrittenRichBlocks: lossy,
	}, nil
}

// ---- Tool 17: submit_faq_for_review ----

type mcpSubmitFaqForReviewResult struct {
	FaqID          string `json:"faqId"`
	Locale         string `json:"locale"`
	Revision       int    `json:"revision"`
	EditorialState string `json:"editorialState"`
}

func (a *API) mcpSubmitFaqForReview(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		FaqID  string  `json:"faqId"`
		ETag   string  `json:"etag"`
		Locale *string `json:"locale"`
		Note   *string `json:"note"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.FaqID) {
		return nil, toolValidationError("/faqId", "invalid faqId")
	}
	if strings.TrimSpace(args.ETag) == "" {
		return nil, toolValidationError("/etag", "etag is required")
	}
	if args.Locale != nil && !localePattern.MatchString(*args.Locale) {
		return nil, toolValidationError("/locale", "invalid locale")
	}
	reason, noteErr := parseMCPOptionalNote(args.Note)
	if noteErr != nil {
		return nil, noteErr
	}

	res, err := a.domainRuntime().FreezeAndSubmitFaqForReview(ctx, callerAuthFromMCP(ctx, caller), FreezeAndSubmitFaqInput{
		FaqID:     args.FaqID,
		Locale:    args.Locale,
		ETag:      args.ETag,
		Note:      reason,
		Operation: "mcp.submit_faq_for_review",
	})
	return mapDomainResultToTool(mcpSubmitFaqForReviewResult{
		FaqID:          res.FaqID,
		Locale:         res.Locale,
		Revision:       res.Revision,
		EditorialState: res.EditorialState,
	}, err)
}

// ---- Tool 18: list_organizations (P3-T072, ReadOnly: true) ----

func (a *API) mcpListOrganizations(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct{}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	items, err := a.domainRuntime().ListOrganizations(ctx, callerAuthFromMCP(ctx, caller), "mcp.list_organizations")
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	return map[string]any{"items": items}, nil
}

// ---- Tool 19: list_assets (P3-T072, ReadOnly: true) ----

func (a *API) mcpListAssets(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID string  `json:"projectId"`
		FolderID  *string `json:"folderId"`
		SHA256    *string `json:"sha256"`
		Limit     *int    `json:"limit"`
		Cursor    *string `json:"cursor"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	if args.FolderID != nil && !idPattern.MatchString(*args.FolderID) {
		return nil, toolValidationError("/folderId", "invalid folderId")
	}
	var normalizedSHA *string
	if args.SHA256 != nil {
		lower := strings.ToLower(strings.TrimSpace(*args.SHA256))
		if !sha256Pattern.MatchString(lower) {
			return nil, toolValidationError("/sha256", "sha256 must be a 64-character hex digest")
		}
		normalizedSHA = &lower
	}
	limit := 50
	if args.Limit != nil {
		if *args.Limit < 1 || *args.Limit > 100 {
			return nil, toolValidationError("/limit", "limit must be between 1 and 100")
		}
		limit = *args.Limit
	}
	return mapDomainResultToTool(a.domainRuntime().QueryAssetsMCP(ctx, callerAuthFromMCP(ctx, caller), QueryAssetsMCPInput{
		ProjectID: args.ProjectID,
		FolderID:  args.FolderID,
		SHA256:    normalizedSHA,
		Limit:     limit,
		Cursor:    args.Cursor,
	}))
}

// ---- Tool 20: get_asset (P3-T072, ReadOnly: true) ----

type mcpAssetVersionSummary struct {
	Version   int       `json:"version"`
	MediaType string    `json:"mediaType"`
	ByteSize  int64     `json:"byteSize"`
	Sha256    string    `json:"sha256"`
	CreatedAt time.Time `json:"createdAt"`
}

type mcpGetAssetResult struct {
	AssetID        string                 `json:"assetId"`
	ProjectID      string                 `json:"projectId"`
	FolderID       *string                `json:"folderId"`
	Name           string                 `json:"name"`
	DefaultAltText string                 `json:"defaultAltText"`
	CurrentVersion int                    `json:"currentVersion"`
	LatestVersion  mcpAssetVersionSummary `json:"latestVersion"`
	ETag           string                 `json:"etag"`
}

func (a *API) mcpGetAsset(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		AssetID string `json:"assetId"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.AssetID) {
		return nil, toolValidationError("/assetId", "invalid assetId")
	}

	res, err := a.domainRuntime().GetAsset(ctx, callerAuthFromMCP(ctx, caller), GetAssetInput{
		AssetID:        args.AssetID,
		ExcludeRetired: true,
		Operation:      "mcp.get_asset",
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	return mcpGetAssetResult{
		AssetID:        res.Asset.AssetId,
		ProjectID:      res.Asset.ProjectId,
		FolderID:       res.FolderID,
		Name:           res.Asset.Name,
		DefaultAltText: res.Asset.DefaultAltText,
		CurrentVersion: res.Asset.CurrentVersion,
		LatestVersion: mcpAssetVersionSummary{
			Version:   res.LatestVersion.Version,
			MediaType: res.LatestVersion.MediaType,
			ByteSize:  res.LatestVersion.ByteSize,
			Sha256:    res.LatestVersion.SHA256,
			CreatedAt: res.LatestVersion.CreatedAt,
		},
		ETag: res.ETag,
	}, nil
}

// ---- Tool 21: create_project (P3-T072, ReadOnly: false) ----

type mcpCreateProjectResult struct {
	ProjectID      string `json:"projectId"`
	OrganizationID string `json:"organizationId"`
	Name           string `json:"name"`
	DefaultLocale  string `json:"defaultLocale"`
	Lifecycle      string `json:"lifecycle"`
	ETag           string `json:"etag"`
}

func resolveMCPIdempotencyKey(raw *string) (string, *mcp.ToolError) {
	if raw == nil {
		return randomSecretToken(), nil
	}
	if !keyPattern.MatchString(*raw) {
		return "", toolValidationError("/idempotencyKey", "idempotencyKey must be 16..128 characters of [A-Za-z0-9_-]")
	}
	return *raw, nil
}

func (a *API) mcpCreateProject(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		OrganizationID string  `json:"organizationId"`
		Name           string  `json:"name"`
		DefaultLocale  string  `json:"defaultLocale"`
		IdempotencyKey *string `json:"idempotencyKey"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.OrganizationID) {
		return nil, toolValidationError("/organizationId", "invalid organizationId")
	}
	trimmedName := strings.TrimSpace(args.Name)
	if trimmedName == "" || !utf8.ValidString(trimmedName) || strings.ContainsRune(trimmedName, 0) {
		return nil, toolValidationError("/name", "name must not be empty")
	}
	if !localePattern.MatchString(args.DefaultLocale) {
		return nil, toolValidationError("/defaultLocale", "invalid defaultLocale")
	}
	idempotencyKey, keyErr := resolveMCPIdempotencyKey(args.IdempotencyKey)
	if keyErr != nil {
		return nil, keyErr
	}

	res, err := a.domainRuntime().CreateProject(ctx, callerAuthFromMCP(ctx, caller), CreateProjectInput{
		OrganizationID: args.OrganizationID,
		Name:           trimmedName,
		DefaultLocale:  args.DefaultLocale,
		IdempotencyKey: idempotencyKey,
		Operation:      "mcp.create_project",
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	return mcpCreateProjectResult{
		ProjectID:      res.Project.ProjectId,
		OrganizationID: res.Project.OrganizationId,
		Name:           res.Project.Name,
		DefaultLocale:  res.Project.DefaultLocale,
		Lifecycle:      string(res.Project.Lifecycle),
		ETag:           res.ETag,
	}, nil
}

// ---- Tool 22: create_space (P3-T072, ReadOnly: false) ----

type mcpCreateSpaceResult struct {
	SpaceID         string           `json:"spaceId"`
	ProjectID       string           `json:"projectId"`
	Slug            string           `json:"slug"`
	Name            string           `json:"name"`
	DefaultLocale   *string          `json:"defaultLocale"`
	DefaultAudience coreapi.Audience `json:"defaultAudience"`
	ETag            string           `json:"etag"`
}

func (a *API) mcpCreateSpace(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID         string  `json:"projectId"`
		Name              string  `json:"name"`
		Slug              *string `json:"slug"`
		Description       *string `json:"description"`
		DefaultLocale     *string `json:"defaultLocale"`
		DefaultAudience   *string `json:"defaultAudience"`
		OwnerUserID       *string `json:"ownerUserId"`
		OwnerTeamID       *string `json:"ownerTeamId"`
		CoverImageAssetID *string `json:"coverImageAssetId"`
		IdempotencyKey    *string `json:"idempotencyKey"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	trimmedName := strings.TrimSpace(args.Name)
	if trimmedName == "" || !utf8.ValidString(trimmedName) || strings.ContainsRune(trimmedName, 0) {
		return nil, toolValidationError("/name", "name must not be empty")
	}
	var normalizedAudience *string
	if args.DefaultAudience != nil {
		aud, audErr := normalizeMCPAudience(args.DefaultAudience, "")
		if audErr != nil {
			return nil, toolValidationError("/defaultAudience", audErr.Message)
		}
		s := string(aud)
		normalizedAudience = &s
	}
	idempotencyKey, keyErr := resolveMCPIdempotencyKey(args.IdempotencyKey)
	if keyErr != nil {
		return nil, keyErr
	}

	var slugVal, descVal, audVal string
	if args.Slug != nil {
		slugVal = *args.Slug
	}
	if args.Description != nil {
		descVal = *args.Description
	}
	if normalizedAudience != nil {
		audVal = *normalizedAudience
	}

	res, err := a.domainRuntime().CreateSpace(ctx, callerAuthFromMCP(ctx, caller), CreateSpaceInput{
		ProjectID:      args.ProjectID,
		Name:           trimmedName,
		Slug:           slugVal,
		Description:    descVal,
		Audience:       audVal,
		Locale:         args.DefaultLocale,
		TeamID:         args.OwnerTeamID,
		UserID:         args.OwnerUserID,
		CoverAssetID:   args.CoverImageAssetID,
		IdempotencyKey: idempotencyKey,
		Operation:      "mcp.create_space",
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	var defaultLoc *string
	if !res.Space.DefaultLocale.IsNull() {
		if loc, getErr := res.Space.DefaultLocale.Get(); getErr == nil {
			defaultLoc = &loc
		}
	}
	return mcpCreateSpaceResult{
		SpaceID:         res.Space.SpaceId,
		ProjectID:       res.Space.ProjectId,
		Slug:            res.Space.Slug,
		Name:            res.Space.Name,
		DefaultLocale:   defaultLoc,
		DefaultAudience: res.Space.DefaultAudience,
		ETag:            res.ETag,
	}, nil
}

// ---- Tool 23: create_space_folder (P3-T072, ReadOnly: false) ----

type mcpCreateSpaceFolderResult struct {
	NodeID       string            `json:"nodeId"`
	SpaceID      string            `json:"spaceId"`
	Kind         string            `json:"kind"`
	ParentNodeID *string           `json:"parentNodeId"`
	Position     int               `json:"position"`
	Name         string            `json:"name"`
	Labels       map[string]string `json:"labels,omitempty"`
	Slug         string            `json:"slug"`
	ETag         string            `json:"etag"`
}

func (a *API) mcpCreateSpaceFolder(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		SpaceID        string            `json:"spaceId"`
		Name           string            `json:"name"`
		Labels         map[string]string `json:"labels"`
		ParentNodeID   *string           `json:"parentNodeId"`
		Slug           *string           `json:"slug"`
		Position       *int              `json:"position"`
		IdempotencyKey *string           `json:"idempotencyKey"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.SpaceID) {
		return nil, toolValidationError("/spaceId", "invalid spaceId")
	}
	trimmedName := strings.TrimSpace(args.Name)
	runes := utf8.RuneCountInString(trimmedName)
	if runes < 1 || runes > maxSpaceFolderName || !utf8.ValidString(trimmedName) || strings.ContainsRune(trimmedName, 0) {
		return nil, toolValidationError("/name", "name must be 1..200 valid UTF-8 characters")
	}
	if args.ParentNodeID != nil && !idPattern.MatchString(*args.ParentNodeID) {
		return nil, toolValidationError("/parentNodeId", "invalid parentNodeId")
	}
	if args.Slug != nil && (len(*args.Slug) > maxContentSlug || !contentSlugPattern.MatchString(*args.Slug)) {
		return nil, toolValidationError("/slug", "invalid slug")
	}
	if args.Position != nil && *args.Position < 1 {
		return nil, toolValidationError("/position", "position must be >= 1")
	}
	idempotencyKey, keyErr := resolveMCPIdempotencyKey(args.IdempotencyKey)
	if keyErr != nil {
		return nil, keyErr
	}

	res, err := a.domainRuntime().CreateSpaceFolder(ctx, callerAuthFromMCP(ctx, caller), CreateSpaceFolderInput{
		SpaceID:        args.SpaceID,
		Name:           trimmedName,
		Labels:         args.Labels,
		ParentNodeID:   args.ParentNodeID,
		Slug:           args.Slug,
		Position:       args.Position,
		IdempotencyKey: idempotencyKey,
		Operation:      "mcp.create_space_folder",
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	created := res.Node
	var parentID *string
	if !created.ParentNodeId.IsNull() {
		if pid, getErr := created.ParentNodeId.Get(); getErr == nil {
			sVal := string(pid)
			parentID = &sVal
		}
	}
	var folderName string
	if !created.Name.IsNull() {
		folderName, _ = created.Name.Get()
	}
	var folderSlug string
	if created.Slug != nil {
		folderSlug = string(*created.Slug)
	}
	var folderLabels map[string]string
	if created.Labels != nil && len(*created.Labels) > 0 {
		folderLabels = *created.Labels
	}
	return mcpCreateSpaceFolderResult{
		NodeID:       created.NodeId,
		SpaceID:      created.SpaceId,
		Kind:         string(created.Kind),
		ParentNodeID: parentID,
		Position:     created.Position,
		Name:         folderName,
		Labels:       folderLabels,
		Slug:         folderSlug,
		ETag:         res.ETag,
	}, nil
}

// ---- Tool 24 & 25: import_asset_from_url & upload_asset (P3-T072, ReadOnly: false) ----

type mcpAssetWriteResult struct {
	AssetID   string `json:"assetId"`
	ProjectID string `json:"projectId"`
	Version   int    `json:"version"`
	Name      string `json:"name"`
	MediaType string `json:"mediaType"`
	ByteSize  int64  `json:"byteSize"`
	Sha256    string `json:"sha256"`
	ETag      string `json:"etag"`
	Reused    bool   `json:"reused"`
}

func toMCPAssetWriteResult(res CreateAssetResult) mcpAssetWriteResult {
	return mcpAssetWriteResult{
		AssetID:   res.Asset.AssetId,
		ProjectID: res.Asset.ProjectId,
		Version:   res.LatestVersion.Version,
		Name:      res.Asset.Name,
		MediaType: res.LatestVersion.MediaType,
		ByteSize:  res.LatestVersion.ByteSize,
		Sha256:    res.LatestVersion.SHA256,
		ETag:      res.ETag,
		Reused:    res.Reused,
	}
}

func (a *API) mcpImportAssetFromURL(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID      string  `json:"projectId"`
		URL            string  `json:"url"`
		Name           *string `json:"name"`
		DefaultAltText *string `json:"defaultAltText"`
		FolderID       *string `json:"folderId"`
		IdempotencyKey *string `json:"idempotencyKey"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	if strings.TrimSpace(args.URL) == "" || len(args.URL) > 2048 || !utf8.ValidString(args.URL) {
		return nil, mapProjectResponseToToolError(mediaValidationProblem("/url", "invalid_url"))
	}
	var overrideName *string
	if args.Name != nil {
		trimmed := strings.TrimSpace(*args.Name)
		if trimmed == "" || !utf8.ValidString(trimmed) || strings.ContainsRune(trimmed, 0) {
			return nil, toolValidationError("/name", "name must not be empty")
		}
		overrideName = &trimmed
	}
	altText := ""
	if args.DefaultAltText != nil {
		if !utf8.ValidString(*args.DefaultAltText) || strings.ContainsRune(*args.DefaultAltText, 0) || len(*args.DefaultAltText) > 2000 {
			return nil, toolValidationError("/defaultAltText", "defaultAltText must be valid UTF-8 and <= 2000 bytes")
		}
		altText = *args.DefaultAltText
	}
	if args.FolderID != nil && !idPattern.MatchString(*args.FolderID) {
		return nil, toolValidationError("/folderId", "invalid folderId")
	}
	if args.IdempotencyKey != nil && !keyPattern.MatchString(*args.IdempotencyKey) {
		return nil, toolValidationError("/idempotencyKey", "idempotencyKey must be 16..128 characters of [A-Za-z0-9_-]")
	}

	fingerprint := etagFromJSON("", map[string]any{
		"op":             "mcp.import_asset_from_url",
		"projectId":      args.ProjectID,
		"url":            args.URL,
		"name":           args.Name,
		"defaultAltText": args.DefaultAltText,
		"folderId":       args.FolderID,
	})
	var idemKey string
	if args.IdempotencyKey != nil {
		idemKey = *args.IdempotencyKey
	}

	res, err := a.domainRuntime().ImportAssetFromURL(ctx, callerAuthFromMCP(ctx, caller), ImportAssetFromURLInput{
		ProjectID:      args.ProjectID,
		URL:            args.URL,
		Name:           overrideName,
		AltText:        altText,
		FolderID:       args.FolderID,
		IdempotencyKey: idemKey,
		HasIdempotency: args.IdempotencyKey != nil,
		Fingerprint:    fingerprint,
		DeduplicateSHA: true,
		Operation:      "mcp.import_asset_from_url",
		ValidateURL:    true,
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	out := toMCPAssetWriteResult(res)
	if !res.Replayed {
		slog.Default().Info("mcp imported external image asset", "projectId", args.ProjectID, "assetId", out.AssetID, "mediaType", out.MediaType, "byteSize", out.ByteSize, "reused", out.Reused)
	}
	return out, nil
}

func (a *API) mcpUploadAsset(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct {
		ProjectID      string  `json:"projectId"`
		Name           string  `json:"name"`
		MediaType      string  `json:"mediaType"`
		ContentBase64  string  `json:"contentBase64"`
		DefaultAltText *string `json:"defaultAltText"`
		FolderID       *string `json:"folderId"`
		IdempotencyKey *string `json:"idempotencyKey"`
	}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	if !idPattern.MatchString(args.ProjectID) {
		return nil, toolValidationError("/projectId", "invalid projectId")
	}
	trimmedName := strings.TrimSpace(args.Name)
	if trimmedName == "" || !utf8.ValidString(trimmedName) || strings.ContainsRune(trimmedName, 0) {
		return nil, toolValidationError("/name", "name must not be empty")
	}
	if len(args.MediaType) > 255 || !mediaTypePattern.MatchString(args.MediaType) {
		return nil, toolValidationError("/mediaType", "invalid mediaType")
	}
	if len(args.ContentBase64) < 4 || len(args.ContentBase64)%4 != 0 || !base64Pattern.MatchString(args.ContentBase64) {
		return nil, toolValidationError("/contentBase64", "contentBase64 must be strict standard base64")
	}
	decoded, decErr := base64.StdEncoding.Strict().DecodeString(args.ContentBase64)
	if decErr != nil || len(decoded) == 0 || len(decoded) > maxAssetBytes {
		return nil, toolValidationError("/contentBase64", "decoded contentBase64 must be 1 byte..8 MiB")
	}
	if reject := validateAdminMedia(decoded, args.MediaType); reject != nil {
		return nil, mapProjectResponseToToolError(reject)
	}
	altText := ""
	if args.DefaultAltText != nil {
		if !utf8.ValidString(*args.DefaultAltText) || strings.ContainsRune(*args.DefaultAltText, 0) || len(*args.DefaultAltText) > 2000 {
			return nil, toolValidationError("/defaultAltText", "defaultAltText must be valid UTF-8 and <= 2000 bytes")
		}
		altText = *args.DefaultAltText
	}
	if args.FolderID != nil && !idPattern.MatchString(*args.FolderID) {
		return nil, toolValidationError("/folderId", "invalid folderId")
	}
	if args.IdempotencyKey != nil && !keyPattern.MatchString(*args.IdempotencyKey) {
		return nil, toolValidationError("/idempotencyKey", "idempotencyKey must be 16..128 characters of [A-Za-z0-9_-]")
	}

	sum := sha256.Sum256(decoded)
	sha := hex.EncodeToString(sum[:])
	upload := assetUpload{
		name:       trimmedName,
		altText:    altText,
		mediaType:  args.MediaType,
		sha:        sha,
		validation: adminMediaValidation,
		body:       decoded,
	}
	fingerprint := etagFromJSON("", map[string]any{
		"op":             "mcp.upload_asset",
		"projectId":      args.ProjectID,
		"name":           trimmedName,
		"mediaType":      args.MediaType,
		"sha256":         sha,
		"defaultAltText": args.DefaultAltText,
		"folderId":       args.FolderID,
	})
	var idemKey string
	if args.IdempotencyKey != nil {
		idemKey = *args.IdempotencyKey
	}

	res, err := a.domainRuntime().CreateAsset(ctx, callerAuthFromMCP(ctx, caller), CreateAssetInput{
		ProjectID:        args.ProjectID,
		FolderID:         args.FolderID,
		IdempotencyKey:   idemKey,
		HasIdempotency:   args.IdempotencyKey != nil,
		Fingerprint:      fingerprint,
		DeduplicateBySHA: true,
		PlannedSlot:      "mcp-asset-create",
		Operation:        "mcp.upload_asset",
		Upload:           upload,
	})
	if err != nil {
		return mapDomainResultToTool(nil, err)
	}
	return toMCPAssetWriteResult(res), nil
}
