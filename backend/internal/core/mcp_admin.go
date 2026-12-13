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
	"github.com/jacktea/DocFabric/backend/internal/ai"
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
	return a.runMCPTx(ctx, caller, operation, http.MethodGet, query, fn, nil)
}

// runMCPWriteTx executes an MCP write handler and runs any staged object
// storage writes strictly between a rolled-back validation transaction and the
// final authoritative transaction (never holding DB locks across S3 requests).
func (a *API) runMCPWriteTx(
	ctx context.Context,
	caller mcp.CallerContext,
	operation string,
	query url.Values,
	fn func(s *projectSession) (*projectResponse, error),
) (any, error) {
	state := &objectWriteState{planned: map[string]string{}}
	for attempt := 1; ; attempt++ {
		out, err := a.runMCPTx(ctx, caller, operation, http.MethodPost, query, fn, state)
		switch {
		case errors.Is(err, errObjectsStaged):
			reject, unstored, writeErr := a.writeObjects(ctx, state.staged, state.removals, state.verifications)
			if writeErr != nil {
				return nil, mapProjectResponseToToolError(problem("STORAGE_UNAVAILABLE"))
			}
			if reject != nil {
				return nil, mapProjectResponseToToolError(reject)
			}
			state.uploaded, state.used = map[string]bool{}, map[string]bool{}
			state.verified = map[string]bool{}
			state.failed = map[string]bool{}
			for _, key := range unstored {
				state.failed[key] = true
			}
			for _, pending := range state.verifications {
				state.verified[pending.identity] = true
			}
			state.verifications = nil
			for _, object := range state.staged {
				state.uploaded[object.key] = true
			}
			state.removed = map[string]bool{}
			for _, key := range state.removals {
				state.removed[key] = true
			}
			state.staged, state.removals = nil, nil
		case errors.Is(err, errStagedObjectsChanged):
			a.discardObjects(ctx, unconfirmedObjects(state), true)
			if attempt >= maxObjectWriteAttempts {
				return nil, mapProjectResponseToToolError(problem("RESOURCE_CONFLICT"))
			}
			settleBackoff()
			state = &objectWriteState{planned: map[string]string{}}
		default:
			if state.uploaded != nil && err != nil {
				a.discardObjects(ctx, unconfirmedObjects(state), true)
			} else if state.uploaded != nil && len(unconfirmedObjects(state)) > 0 {
				a.discardObjects(ctx, unconfirmedObjects(state), true)
			}
			return out, err
		}
	}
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
	// The read-only Markdown export names images, attachments and drawings by
	// their committed metadata; it never downloads object bytes.
	loader := source.NewMetadataOnly(s.tx, projectID, s.principal, locale, transfer.ContentModeLatestDraft)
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

	const docfabricAssetPrefix = "docfabric://asset/"
	for _, ref := range parsed.Images {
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

	cleanBody, err := ReplaceImportImagePlaceholders(parsed.Body, resolved, parsed.Images)
	if err != nil {
		return nil, nil, nil, toolValidationError(pointer, "failed to normalize parsed KDoc body")
	}
	if _, err := transfer.ToCoreAPIKDoc(cleanBody); err != nil {
		return nil, nil, nil, toolValidationError(pointer, "parsed KDoc V1 failed contract validation")
	}

	warnings := ImportWarningsOrEmpty(parsed.Warnings)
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

func (s *projectSession) validateMCPProjectAssets(projectID string, assetIDs []string) (*projectResponse, error) {
	if len(assetIDs) == 0 {
		return nil, nil
	}
	for _, assetID := range assetIDs {
		if !idPattern.MatchString(assetID) {
			return problem("NOT_FOUND"), nil
		}
	}
	// One locked lookup for the whole reference set: uploads may cite hundreds
	// of assets and the per-ID round-trip ran inside the write transaction.
	rows, err := s.tx.Query(s.ctx, `SELECT a.id
  FROM assets a
  WHERE a.id = ANY($1) AND a.project_id = $2
    AND NOT EXISTS (
      SELECT 1 FROM asset_cleanup_candidates c
      WHERE c.asset_id = a.id AND c.retired_at IS NOT NULL
    )
  FOR SHARE OF a`, assetIDs, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := make(map[string]struct{}, len(assetIDs))
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		found[id] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, assetID := range assetIDs {
		if _, ok := found[assetID]; !ok {
			return problem("NOT_FOUND"), nil
		}
	}
	return nil, nil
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
	if args.Audience != nil {
		if _, err := normalizeMCPAudience(args.Audience, ""); err != nil {
			return nil, err
		}
	}

	parsedBody, warnings, referencedAssetIDs, mdErr := parseMCPMarkdownWithAssets(args.Markdown, trimmedTitle+".md", "/markdown", args.AssetRefs)
	if mdErr != nil {
		return nil, mdErr
	}

	return a.runMCPWriteTx(ctx, caller, "create_document_draft", nil, func(s *projectSession) (*projectResponse, error) {
		project, reject, err := s.spaceProject(args.SpaceID)
		if reject != nil || err != nil {
			return reject, err
		}
		p, _, reject, err := s.loadProject(project, true)
		if reject != nil || err != nil {
			return reject, err
		}
		owner, reject, err := s.loadSpace(args.SpaceID, project, true)
		if reject != nil || err != nil {
			return reject, err
		}
		if !slices.Contains(actionsFor(owner.role), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" || owner.lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}

		targetLocale := p.DefaultLocale
		if owner.locale != nil && *owner.locale != "" {
			targetLocale = *owner.locale
		}
		if args.Locale != nil {
			targetLocale = *args.Locale
		}
		if !localePattern.MatchString(targetLocale) {
			return invalid("/locale"), nil
		}

		defaultAud := coreapi.Audience(owner.audience)
		if defaultAud == "" {
			defaultAud = coreapi.Audience("Customer")
		}
		targetAudience, audErr := normalizeMCPAudience(args.Audience, defaultAud)
		if audErr != nil {
			return nil, audErr
		}

		if reject, err := s.validateTargetParent(args.SpaceID, "", "document", args.ParentNodeID, 1); reject != nil || err != nil {
			return reject, err
		}
		if reject, err := s.validateMCPProjectAssets(project, referencedAssetIDs); reject != nil || err != nil {
			return reject, err
		}
		if !s.validKDocForWrite(parsedBody) {
			return invalid("/markdown"), nil
		}
		if reject, err := s.validateInlineDocumentTargets(project, parsedBody, "/markdown"); reject != nil || err != nil {
			return reject, err
		}
		if reject, err := s.validateSnippetRefs(project, targetLocale, parsedBody); reject != nil || err != nil {
			return reject, err
		}

		siblings, err := s.listSiblingNodes(args.SpaceID, args.ParentNodeID, "")
		if err != nil {
			return nil, err
		}
		pos := len(siblings) + 1
		if args.Position != nil {
			if *args.Position > len(siblings)+1 {
				return invalid("/position"), nil
			}
			pos = *args.Position
		}
		slug, err := s.allocateContentSlug(args.SpaceID, trimmedTitle, "document", explicitSlug)
		if err != nil {
			return contentSlugWriteError(err)
		}
		if pos <= len(siblings) {
			if err = s.insertAndRenumberSiblings(args.SpaceID, args.ParentNodeID, pos); err != nil {
				return nil, err
			}
		}

		docID := newEntityID("d")
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug)
 VALUES($1,$2,$3,NULL,$4,$5)`, docID, project, args.SpaceID, randomSecretToken(), slug); err != nil {
			return contentSlugWriteError(err)
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, docID, targetLocale); err != nil {
			return nil, err
		}
		bodyJSON, err := json.Marshal(parsedBody)
		if err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)`, docID, targetLocale, randomSecretToken(), trimmedTitle, targetAudience, bodyJSON); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, docID, args.SpaceID, args.ParentNodeID, pos, randomSecretToken()); err != nil {
			return nil, err
		}

		r, reject, err := s.loadDocument(docID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		wc, err := s.draftRepresentation(docID, targetLocale, r.role())
		if err != nil {
			return nil, err
		}
		return &projectResponse{
			status: http.StatusCreated,
			body: mcpCreateDocumentDraftResult{
				DocumentID:     docID,
				NodeID:         docID,
				ProjectID:      project,
				SpaceID:        args.SpaceID,
				Position:       pos,
				Slug:           slug,
				Locale:         targetLocale,
				Title:          wc.Title,
				Audience:       wc.Audience,
				EditorialState: "draft",
				ETag:           strconv.Quote(wc.WorkingCopyVersion),
				Warnings:       warnings,
			},
		}, nil
	})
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

	return a.runMCPWriteTx(ctx, caller, "update_document_draft", nil, func(s *projectSession) (*projectResponse, error) {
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
		r, reject, err := s.loadDocument(args.DocumentID, true)
		if reject != nil || err != nil {
			return reject, err
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if r.projectArchived || r.spaceArchived {
			return problem("ARCHIVED"), nil
		}

		targetLocale, found, err := s.resolveMCPDocumentLocale(args.DocumentID, r.space, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}

		var state string
		err = s.tx.QueryRow(s.ctx, `SELECT editorial_state FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL FOR UPDATE`, args.DocumentID, targetLocale).Scan(&state)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if state == "archived" {
			return problem("ARCHIVED"), nil
		}

		current, err := s.draftRepresentation(args.DocumentID, targetLocale, r.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		currentETag := strconv.Quote(current.WorkingCopyVersion)
		if args.ETag != currentETag {
			return nil, mcpPreconditionFailedError("WorkingCopy etag does not match; re-read get_document before retrying", currentETag)
		}

		lossy := ScanLossyKDocBlocks(current.Body)
		if len(lossy) > 0 && !args.ConfirmLossyOverwrite {
			return nil, mcpLossyOverwriteError(lossy)
		}

		resolvedTitle := current.Title
		if nextTitle != nil {
			resolvedTitle = *nextTitle
		}
		parsedBody, warnings, referencedAssetIDs, mdErr := parseMCPMarkdownWithAssets(args.Markdown, resolvedTitle+".md", "/markdown", args.AssetRefs)
		if mdErr != nil {
			return nil, mdErr
		}
		if reject, err := s.validateMCPProjectAssets(projectID, referencedAssetIDs); reject != nil || err != nil {
			return reject, err
		}
		if !s.validKDocForWrite(parsedBody) {
			return invalid("/markdown"), nil
		}
		if reject, err := s.validateInlineDocumentTargets(projectID, parsedBody, "/markdown"); reject != nil || err != nil {
			return reject, err
		}
		if reject, err := s.validateSnippetRefs(projectID, targetLocale, parsedBody); reject != nil || err != nil {
			return reject, err
		}

		bodyJSON, err := json.Marshal(parsedBody)
		if err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_working_copies SET version=$3,title=$4,audience=$5,
 body=$6,updated_at=clock_timestamp() WHERE document_id=$1 AND locale=$2`,
			args.DocumentID, targetLocale, randomSecretToken(), resolvedTitle, current.Audience, bodyJSON); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, args.DocumentID, randomSecretToken()); err != nil {
			return nil, err
		}
		updated, err := s.draftRepresentation(args.DocumentID, targetLocale, r.role())
		if err != nil {
			return nil, err
		}
		return &projectResponse{
			status: http.StatusOK,
			body: mcpUpdateDocumentDraftResult{
				DocumentID:            args.DocumentID,
				Locale:                targetLocale,
				Title:                 updated.Title,
				ETag:                  strconv.Quote(updated.WorkingCopyVersion),
				Warnings:              warnings,
				OverwrittenRichBlocks: lossy,
			},
		}, nil
	})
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

	return a.runMCPWriteTx(ctx, caller, "submit_document_for_review", nil, func(s *projectSession) (*projectResponse, error) {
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
		r, reject, err := s.loadDocument(args.DocumentID, true)
		if reject != nil || err != nil {
			return reject, err
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("submit_review")) {
			return problem("FORBIDDEN"), nil
		}
		if r.projectArchived || r.spaceArchived {
			return problem("ARCHIVED"), nil
		}

		targetLocale, found, err := s.resolveMCPDocumentLocale(args.DocumentID, r.space, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}

		editorial, _, err := s.editorialRepresentation(args.DocumentID, targetLocale, r.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if editorial.EditorialState == "archived" {
			return problem("ARCHIVED"), nil
		}
		if editorial.EditorialState != "draft" && editorial.EditorialState != "approved" {
			return problem("EDITORIAL_CONFLICT"), nil
		}

		w, err := s.draftRepresentation(args.DocumentID, targetLocale, r.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		currentETag := strconv.Quote(w.WorkingCopyVersion)
		if args.ETag != currentETag {
			return nil, mcpPreconditionFailedError("WorkingCopy etag does not match; re-read get_document before retrying", currentETag)
		}
		if reject, err := s.validateConsumerSnippetRefs(args.DocumentID, targetLocale, w.Body); reject != nil || err != nil {
			return reject, err
		}

		var revNo int
		if err = s.tx.QueryRow(s.ctx, `SELECT coalesce(max(revision_no),0)+1 FROM document_revisions WHERE document_id=$1 AND locale=$2`, args.DocumentID, targetLocale).Scan(&revNo); err != nil {
			return nil, err
		}
		bodyJSON, err := json.Marshal(w.Body)
		if err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, args.DocumentID, targetLocale, revNo, w.WorkingCopyVersion, w.Title, w.Audience, bodyJSON); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reason)
 VALUES($1,$2,$3,$4,'submit',$5,$6,$7)`, newEntityID("ed"), args.DocumentID, targetLocale, len(editorial.Decisions)+1, revNo, s.principal, reason); err != nil {
			return nil, err
		}
		var approved *int
		if !editorial.ApprovedRevision.IsNull() {
			n, _ := editorial.ApprovedRevision.Get()
			approved = &n
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants SET editorial_state='in_review',review_revision=$3,approved_revision=$4
 WHERE document_id=$1 AND locale=$2`, args.DocumentID, targetLocale, revNo, approved); err != nil {
			return nil, err
		}

		return &projectResponse{
			status: http.StatusOK,
			body: mcpSubmitDocumentForReviewResult{
				DocumentID:     args.DocumentID,
				Locale:         targetLocale,
				Revision:       revNo,
				EditorialState: "in_review",
			},
		}, nil
	})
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

func findBlockTypeInKDoc(body any, blockID string) string {
	normalized, err := normalizeKDocMap(body)
	if err != nil || normalized == nil {
		return ""
	}
	var walk func(node any) string
	walk = func(node any) string {
		switch typed := node.(type) {
		case map[string]any:
			if id, _ := typed["id"].(string); id == blockID {
				if typ, _ := typed["type"].(string); typ != "" {
					return typ
				}
			}
			if children, ok := typed["content"]; ok {
				if found := walk(children); found != "" {
					return found
				}
			}
		case []any:
			for _, item := range typed {
				if found := walk(item); found != "" {
					return found
				}
			}
		}
		return ""
	}
	return walk(normalized)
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

	return a.runMCPWriteTx(ctx, caller, "add_document_annotation", nil, func(s *projectSession) (*projectResponse, error) {
		p, doc, reject, err := s.authorizeAnnotationDocument(args.DocumentID, false, true)
		if reject != nil || err != nil {
			return reject, err
		}
		archived := p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived
		if archived {
			return problem("ARCHIVED"), nil
		}

		forbiddenIDs, err := s.validateMentionedUsers(p.OrganizationId, doc, archived, args.MentionedUserIDs)
		if err != nil {
			return nil, err
		}
		if len(forbiddenIDs) > 0 {
			return annotationMentionForbidden(forbiddenIDs), nil
		}

		var now time.Time
		if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
			return nil, err
		}

		if args.ThreadID != nil {
			th, found, err := s.loadAnnotationThreadRow(args.DocumentID, *args.ThreadID, true)
			if err != nil {
				return nil, err
			}
			if !found {
				return problem("NOT_FOUND"), nil
			}
			if args.Locale != nil && !strings.EqualFold(*args.Locale, th.locale) {
				return problem("NOT_FOUND"), nil
			}

			commentID := newEntityID("ac")
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_comments
 (id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body, metadata_version, created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,$6,false,$7,$8,$9,$9)`,
				commentID, th.id, p.OrganizationId, doc.project, args.DocumentID, s.principal, args.Body, randomSecretToken(), now); err != nil {
				return nil, err
			}
			for _, uid := range args.MentionedUserIDs {
				if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_mentions
 (comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id, read_at, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)`,
					commentID, th.id, p.OrganizationId, doc.project, args.DocumentID, uid, now); err != nil {
					return nil, err
				}
			}
			if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET comment_count=comment_count+1, last_activity_at=$2, updated_at=$2, metadata_version=$3
 WHERE id=$1`, th.id, now, randomSecretToken()); err != nil {
				return nil, err
			}

			var c annotationCommentRow
			if err = s.tx.QueryRow(s.ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments WHERE id=$1`, commentID).
				Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
				return nil, err
			}
			dto, err := s.hydrateAnnotationComment(doc, archived, c)
			if err != nil {
				return nil, err
			}
			return &projectResponse{
				status: http.StatusCreated,
				body: mcpAddDocumentAnnotationResult{
					ThreadID:   th.id,
					CommentID:  commentID,
					DocumentID: args.DocumentID,
					Locale:     th.locale,
					Status:     th.status,
					Comment:    &dto,
				},
			}, nil
		}

		targetLocale, found, err := s.resolveMCPDocumentLocale(args.DocumentID, doc.space, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}

		anchorBlockID := "document"
		anchorBlockType := "document"
		if args.BlockID != nil {
			anchorBlockID = *args.BlockID
			anchorBlockType = "block"
			var rawBody []byte
			if err := s.tx.QueryRow(s.ctx, `SELECT body FROM document_working_copies WHERE document_id=$1 AND locale=$2`, args.DocumentID, targetLocale).Scan(&rawBody); err == nil {
				var docBody any
				if json.Unmarshal(rawBody, &docBody) == nil {
					if detected := findBlockTypeInKDoc(docBody, anchorBlockID); detected != "" {
						anchorBlockType = truncateRunes(detected, 64)
					}
				}
			}
		}
		excerpt := ""
		if args.Quote != nil {
			excerpt = truncateRunes(strings.TrimSpace(*args.Quote), 200)
		}
		anchorPayload, mErr := json.Marshal(coreapi.DocumentAnnotationBlockAnchor{
			Kind:      coreapi.Block,
			BlockId:   anchorBlockID,
			BlockType: anchorBlockType,
			Excerpt:   excerpt,
		})
		if mErr != nil {
			return nil, mErr
		}
		anchorContext := `{"source":"working_copy"}`

		threadID := newEntityID("at")
		commentID := newEntityID("ac")
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_threads
 (id, organization_id, project_id, document_id, locale, status, created_by_user_id,
  anchor_kind, anchor_payload, anchor_context, comment_count, last_activity_at,
  metadata_version, created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,'open',$6,'block',$7::jsonb,$8::jsonb,1,$9,$10,$9,$9)`,
			threadID, p.OrganizationId, doc.project, args.DocumentID, targetLocale, s.principal,
			string(anchorPayload), anchorContext, now, randomSecretToken()); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_comments
 (id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body, metadata_version, created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$9,$9)`,
			commentID, threadID, p.OrganizationId, doc.project, args.DocumentID, s.principal, args.Body, randomSecretToken(), now); err != nil {
			return nil, err
		}
		for _, uid := range args.MentionedUserIDs {
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_mentions
 (comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id, read_at, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)`,
				commentID, threadID, p.OrganizationId, doc.project, args.DocumentID, uid, now); err != nil {
				return nil, err
			}
		}

		th, found, err := s.loadAnnotationThreadRow(args.DocumentID, threadID, false)
		if err != nil {
			return nil, err
		}
		if !found {
			return nil, errors.New("inserted annotation thread not found")
		}
		items, err := s.hydrateAnnotationThreads(doc, archived, []annotationThreadRow{th})
		if err != nil {
			return nil, err
		}
		return &projectResponse{
			status: http.StatusCreated,
			body: mcpAddDocumentAnnotationResult{
				ThreadID:   threadID,
				CommentID:  commentID,
				DocumentID: args.DocumentID,
				Locale:     targetLocale,
				Status:     "open",
				Thread:     &items[0],
			},
		}, nil
	})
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
	if args.Audience != nil {
		if _, err := normalizeMCPAudience(args.Audience, ""); err != nil {
			return nil, err
		}
	}
	if !utf8.ValidString(args.AnswerMarkdown) || strings.ContainsRune(args.AnswerMarkdown, 0) {
		return nil, toolValidationError("/answerMarkdown", "answerMarkdown must be valid UTF-8 without NUL bytes")
	}

	return a.runMCPWriteTx(ctx, caller, "upsert_faq_draft", nil, func(s *projectSession) (*projectResponse, error) {
		if args.FaqID == nil {
			p, _, reject, err := s.loadProject(args.ProjectID, true)
			if reject != nil || err != nil {
				return reject, err
			}
			role := string(p.Authorization.Role)
			if !slices.Contains(actionsFor(role), coreapi.PermissionAction("edit")) {
				return problem("FORBIDDEN"), nil
			}
			if p.Lifecycle == "archived" {
				return problem("ARCHIVED"), nil
			}
			targetLocale := p.DefaultLocale
			if args.Locale != nil {
				targetLocale = *args.Locale
			}
			if !localePattern.MatchString(targetLocale) {
				return invalid("/locale"), nil
			}
			targetAudience, audErr := normalizeMCPAudience(args.Audience, coreapi.Audience("Customer"))
			if audErr != nil {
				return nil, audErr
			}
			parsedBody, warnings, referencedAssetIDs, mdErr := parseMCPMarkdownWithAssets(args.AnswerMarkdown, "faq.md", "/answerMarkdown", nil)
			if mdErr != nil {
				return nil, mdErr
			}
			if reject, err := s.validateMCPProjectAssets(args.ProjectID, referencedAssetIDs); reject != nil || err != nil {
				return reject, err
			}
			if !s.validKDocForWrite(parsedBody) {
				return invalid("/answerMarkdown"), nil
			}
			if reject, err := s.validateFaqAnswerRefs(args.ProjectID, targetLocale, parsedBody); reject != nil || err != nil {
				return reject, err
			}

			faqID := newEntityID("faq")
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO faqs(id,project_id,metadata_version) VALUES($1,$2,$3)`, faqID, args.ProjectID, randomSecretToken()); err != nil {
				return nil, err
			}
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_variants(faq_id,locale) VALUES($1,$2)`, faqID, targetLocale); err != nil {
				return nil, err
			}
			answerJSON, err := json.Marshal(parsedBody)
			if err != nil {
				return nil, err
			}
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES($1,$2,$3,$4,$5,$6)`,
				faqID, targetLocale, randomSecretToken(), trimmedQuestion, targetAudience, answerJSON); err != nil {
				return nil, err
			}
			wc, err := s.faqDraftRepresentation(faqID, targetLocale, role)
			if err != nil {
				return nil, err
			}
			return &projectResponse{
				status: http.StatusCreated,
				body: mcpUpsertFaqDraftResult{
					FaqID:                 faqID,
					ProjectID:             args.ProjectID,
					Locale:                targetLocale,
					Question:              wc.Question,
					Audience:              wc.Audience,
					EditorialState:        "draft",
					ETag:                  strconv.Quote(wc.WorkingCopyVersion),
					Created:               true,
					Warnings:              warnings,
					OverwrittenRichBlocks: []string{},
				},
			}, nil
		}

		// Update existing FAQ draft.
		faqID := *args.FaqID
		var faqProjectID string
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM faqs WHERE id=$1 AND deleted_at IS NULL`, faqID).Scan(&faqProjectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if faqProjectID != args.ProjectID {
			return problem("NOT_FOUND"), nil
		}
		p, _, reject, err := s.loadProject(faqProjectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		role := string(p.Authorization.Role)
		if !slices.Contains(actionsFor(role), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}

		targetLocale, found, err := s.resolveMCPFaqLocale(faqID, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}

		var state string
		err = s.tx.QueryRow(s.ctx, `SELECT editorial_state FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL FOR UPDATE`, faqID, targetLocale).Scan(&state)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if state == "archived" {
			return problem("ARCHIVED"), nil
		}

		current, err := s.faqDraftRepresentation(faqID, targetLocale, role)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		currentETag := strconv.Quote(current.WorkingCopyVersion)
		if *args.ETag != currentETag {
			return nil, mcpPreconditionFailedError("WorkingCopy etag does not match; re-read get_faq before retrying", currentETag)
		}

		lossy := ScanLossyKDocBlocks(current.Answer)
		if len(lossy) > 0 && !args.ConfirmLossyOverwrite {
			return nil, mcpLossyOverwriteError(lossy)
		}

		targetAudience, audErr := normalizeMCPAudience(args.Audience, current.Audience)
		if audErr != nil {
			return nil, audErr
		}
		parsedBody, warnings, referencedAssetIDs, mdErr := parseMCPMarkdownWithAssets(args.AnswerMarkdown, "faq.md", "/answerMarkdown", nil)
		if mdErr != nil {
			return nil, mdErr
		}
		if reject, err := s.validateMCPProjectAssets(faqProjectID, referencedAssetIDs); reject != nil || err != nil {
			return reject, err
		}
		if !s.validKDocForWrite(parsedBody) {
			return invalid("/answerMarkdown"), nil
		}
		if reject, err := s.validateFaqAnswerRefs(faqProjectID, targetLocale, parsedBody); reject != nil || err != nil {
			return reject, err
		}

		answerJSON, err := json.Marshal(parsedBody)
		if err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE faq_working_copies SET version=$3,question=$4,audience=$5,
 answer=$6,updated_at=clock_timestamp() WHERE faq_id=$1 AND locale=$2`,
			faqID, targetLocale, randomSecretToken(), trimmedQuestion, targetAudience, answerJSON); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET metadata_version=$2 WHERE id=$1`, faqID, randomSecretToken()); err != nil {
			return nil, err
		}
		updated, err := s.faqDraftRepresentation(faqID, targetLocale, role)
		if err != nil {
			return nil, err
		}
		return &projectResponse{
			status: http.StatusOK,
			body: mcpUpsertFaqDraftResult{
				FaqID:                 faqID,
				ProjectID:             faqProjectID,
				Locale:                targetLocale,
				Question:              updated.Question,
				Audience:              updated.Audience,
				EditorialState:        state,
				ETag:                  strconv.Quote(updated.WorkingCopyVersion),
				Created:               false,
				Warnings:              warnings,
				OverwrittenRichBlocks: lossy,
			},
		}, nil
	})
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

	return a.runMCPWriteTx(ctx, caller, "submit_faq_for_review", nil, func(s *projectSession) (*projectResponse, error) {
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
		role := string(p.Authorization.Role)
		if !slices.Contains(actionsFor(role), coreapi.PermissionAction("submit_review")) {
			return problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}

		targetLocale, found, err := s.resolveMCPFaqLocale(args.FaqID, p.DefaultLocale, args.Locale)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}

		editorial, _, err := s.faqEditorialRepresentation(args.FaqID, targetLocale, role)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if editorial.EditorialState == "archived" {
			return problem("ARCHIVED"), nil
		}
		if editorial.EditorialState != "draft" && editorial.EditorialState != "approved" {
			return problem("EDITORIAL_CONFLICT"), nil
		}

		w, err := s.faqDraftRepresentation(args.FaqID, targetLocale, role)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		currentETag := strconv.Quote(w.WorkingCopyVersion)
		if args.ETag != currentETag {
			return nil, mcpPreconditionFailedError("WorkingCopy etag does not match; re-read get_faq before retrying", currentETag)
		}
		if reject, err := s.validateFaqAnswerRefsByID(args.FaqID, targetLocale, w.Answer); reject != nil || err != nil {
			return reject, err
		}

		var revNo int
		if err = s.tx.QueryRow(s.ctx, `SELECT coalesce(max(revision_no),0)+1 FROM faq_revisions WHERE faq_id=$1 AND locale=$2`, args.FaqID, targetLocale).Scan(&revNo); err != nil {
			return nil, err
		}
		answerJSON, err := json.Marshal(w.Answer)
		if err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, args.FaqID, targetLocale, revNo, w.WorkingCopyVersion, w.Question, w.Audience, answerJSON); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id,reason)
 VALUES($1,$2,$3,$4,'submit',$5,$6,$7)`, newEntityID("ed"), args.FaqID, targetLocale, len(editorial.Decisions)+1, revNo, s.principal, reason); err != nil {
			return nil, err
		}
		var approved *int
		if !editorial.ApprovedRevision.IsNull() {
			n, _ := editorial.ApprovedRevision.Get()
			approved = &n
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE faq_variants SET editorial_state='in_review',review_revision=$3,approved_revision=$4
 WHERE faq_id=$1 AND locale=$2`, args.FaqID, targetLocale, revNo, approved); err != nil {
			return nil, err
		}

		return &projectResponse{
			status: http.StatusOK,
			body: mcpSubmitFaqForReviewResult{
				FaqID:          args.FaqID,
				Locale:         targetLocale,
				Revision:       revNo,
				EditorialState: "in_review",
			},
		}, nil
	})
}

// ---- Tool 18: list_organizations (P3-T072, ReadOnly: true) ----

type mcpOrganizationItem struct {
	OrganizationID string    `json:"organizationId"`
	Name           string    `json:"name"`
	Description    string    `json:"description"`
	Role           string    `json:"role"`
	CreatedAt      time.Time `json:"createdAt"`
}

func (a *API) mcpListOrganizations(ctx context.Context, caller mcp.CallerContext, raw json.RawMessage) (any, error) {
	var args struct{}
	if err := decodeStrictToolArgs(raw, &args); err != nil {
		return nil, err
	}
	return a.runMCPReadTx(ctx, caller, "list_organizations", nil, func(s *projectSession) (*projectResponse, error) {
		var scopeOrg any
		if s.auth != nil && s.auth.OrganizationScope != nil {
			scopeOrg = *s.auth.OrganizationScope
		}
		credID := ""
		if s.auth != nil {
			credID = s.auth.CredentialID
		}
		rows, err := s.tx.Query(s.ctx, `SELECT o.id, o.name, o.description, m.role::text, o.created_at
  FROM organization_memberships m
  JOIN organizations o ON o.id = m.organization_id
  JOIN users u ON u.id = m.user_id
  WHERE m.user_id = $1
    AND u.status = 'active'
    AND ($3 = '' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id = $3 AND c.revoked_at IS NULL AND c.expires_at > clock_timestamp()))
    AND ($2::text IS NULL OR o.id = $2::text)
  ORDER BY o.name COLLATE "C", o.id COLLATE "C"
  FOR SHARE OF o`, s.principal, scopeOrg, credID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		items := []mcpOrganizationItem{}
		for rows.Next() {
			var item mcpOrganizationItem
			if scanErr := rows.Scan(&item.OrganizationID, &item.Name, &item.Description, &item.Role, &item.CreatedAt); scanErr != nil {
				return nil, scanErr
			}
			item.CreatedAt = item.CreatedAt.UTC()
			items = append(items, item)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		return &projectResponse{
			status: http.StatusOK,
			body:   map[string]any{"items": items},
		}, nil
	})
}

// ---- Tool 19: list_assets (P3-T072, ReadOnly: true) ----

type mcpAssetListItem struct {
	AssetID         string  `json:"assetId"`
	ProjectID       string  `json:"projectId"`
	FolderID        *string `json:"folderId"`
	Name            string  `json:"name"`
	DefaultAltText  string  `json:"defaultAltText"`
	CurrentVersion  int     `json:"currentVersion"`
	LatestMediaType string  `json:"latestMediaType"`
	LatestByteSize  int64   `json:"latestByteSize"`
	LatestSha256    string  `json:"latestSha256"`
	ETag            string  `json:"etag"`
}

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

	q := url.Values{}
	q.Set("limit", strconv.Itoa(limit))
	if args.FolderID != nil {
		q.Set("folderId", *args.FolderID)
	}
	if normalizedSHA != nil {
		q.Set("sha256", *normalizedSHA)
	}
	if args.Cursor != nil {
		q.Set("cursor", *args.Cursor)
	}

	var pendingCursor *mcpAssetCursorWrite
	result, err := a.runMCPReadTx(ctx, caller, "list_assets", q, func(s *projectSession) (*projectResponse, error) {
		p, _, reject, err := s.loadProject(args.ProjectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		var folderArg any
		if args.FolderID != nil {
			var found string
			err = s.tx.QueryRow(s.ctx, "SELECT id FROM asset_folders WHERE id=$1 AND project_id=$2", *args.FolderID, args.ProjectID).Scan(&found)
			if errors.Is(err, pgx.ErrNoRows) {
				return problem("NOT_FOUND"), nil
			}
			if err != nil {
				return nil, err
			}
			folderArg = found
		}
		var shaArg any
		if normalizedSHA != nil {
			shaArg = *normalizedSHA
		}

		var generation int64
		var expiry time.Time
		if err = s.tx.QueryRow(s.ctx, `SELECT permission_generation, clock_timestamp() + interval '15 minutes' FROM organizations WHERE id=$1`, p.OrganizationId).
			Scan(&generation, &expiry); err != nil {
			return nil, err
		}

		fingerprint := etagFromJSON("", []any{"mcp.list_assets", p.Authorization.Role, folderArg, shaArg, limit})

		var anchorArg any
		if args.Cursor != nil {
			handle := *args.Cursor
			if !assetQueryCursorPattern.MatchString(handle) {
				return problem("INVALID_CURSOR"), nil
			}
			var anchor string
			err = s.tx.QueryRow(s.ctx, `SELECT asset_id FROM asset_query_cursors
  WHERE handle=$1 AND project_id=$2 AND principal_id=$3 AND permission_generation=$4
    AND query_fingerprint=$5 AND expires_at>clock_timestamp()`,
				handle, args.ProjectID, s.principal, generation, fingerprint).Scan(&anchor)
			if errors.Is(err, pgx.ErrNoRows) {
				return problem("INVALID_CURSOR"), nil
			}
			if err != nil {
				return nil, err
			}
			anchorArg = anchor
		}

		rows, err := s.tx.Query(s.ctx, `SELECT a.id, a.project_id, a.folder_id, a.name, a.default_alt_text, a.metadata_version,
       v.version, v.media_type, v.byte_size, v.sha256
  FROM assets a
  JOIN LATERAL (
    SELECT version, media_type, byte_size, sha256
    FROM asset_versions
    WHERE asset_id = a.id
    ORDER BY version DESC
    LIMIT 1
  ) v ON true
  WHERE a.project_id = $1
    AND NOT EXISTS (
      SELECT 1 FROM asset_cleanup_candidates c
      WHERE c.asset_id = a.id AND c.retired_at IS NOT NULL
    )
    AND ($2::text IS NULL OR a.folder_id = $2::text)
    AND ($3::text IS NULL OR v.sha256 = $3::text)
    AND ($4::text IS NULL OR a.id COLLATE "C" > $4::text)
  ORDER BY a.id COLLATE "C" ASC
  LIMIT $5`, args.ProjectID, folderArg, shaArg, anchorArg, limit+1)
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		items := []mcpAssetListItem{}
		hasNext := false
		for rows.Next() {
			var (
				assetID, projID, name, altText, metaVersion, mediaType, sha string
				folderID                                                    *string
				curVersion                                                  int
				byteSize                                                    int64
			)
			if scanErr := rows.Scan(&assetID, &projID, &folderID, &name, &altText, &metaVersion, &curVersion, &mediaType, &byteSize, &sha); scanErr != nil {
				return nil, scanErr
			}
			if len(items) == limit {
				hasNext = true
				break
			}
			dto := assetOf(assetRow{
				id:      assetID,
				project: projID,
				name:    name,
				altText: altText,
				version: metaVersion,
				current: curVersion,
			}, p.OrganizationId, s.principal, string(p.Authorization.Role))
			items = append(items, mcpAssetListItem{
				AssetID:         assetID,
				ProjectID:       projID,
				FolderID:        folderID,
				Name:            name,
				DefaultAltText:  altText,
				CurrentVersion:  curVersion,
				LatestMediaType: mediaType,
				LatestByteSize:  byteSize,
				LatestSha256:    sha,
				ETag:            assetETag(dto, metaVersion),
			})
		}
		if err = rows.Err(); err != nil {
			return nil, err
		}
		rows.Close()

		var nextCursor *string
		if hasNext && len(items) > 0 {
			handle := randomSecretToken()
			lastID := items[len(items)-1].AssetID
			// The cursor row is a server-side pagination helper, not part of the
			// read result. Persist it in its own short write transaction after the
			// read transaction commits so a read-only MCP tool never writes
			// business tables inside its read transaction.
			pendingCursor = &mcpAssetCursorWrite{
				handle:      handle,
				projectID:   args.ProjectID,
				principalID: s.principal,
				generation:  generation,
				fingerprint: fingerprint,
				assetID:     lastID,
				expiry:      expiry,
			}
			nextCursor = &handle
		}

		return &projectResponse{
			status: http.StatusOK,
			body: map[string]any{
				"items":      items,
				"nextCursor": nextCursor,
			},
		}, nil
	})
	if err != nil {
		return nil, err
	}
	if pendingCursor != nil {
		if err = a.persistMCPAssetCursor(ctx, pendingCursor); err != nil {
			return nil, err
		}
	}
	return result, nil
}

// mcpAssetCursorWrite is the pending list_assets continuation persisted after
// the read transaction commits.
type mcpAssetCursorWrite struct {
	handle      string
	projectID   string
	principalID string
	generation  int64
	fingerprint string
	assetID     string
	expiry      time.Time
}

// persistMCPAssetCursor stores one continuation and prunes expired handles in a
// single short write transaction. Every Exec error is returned so a failed
// cursor is reported instead of silently dropping pagination state.
func (a *API) persistMCPAssetCursor(ctx context.Context, cursor *mcpAssetCursorWrite) error {
	tx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `INSERT INTO asset_query_cursors
  (handle, project_id, principal_id, permission_generation, query_fingerprint, sort_value, asset_id, expires_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		cursor.handle, cursor.projectID, cursor.principalID, cursor.generation, cursor.fingerprint, cursor.assetID, cursor.assetID, cursor.expiry); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `DELETE FROM asset_query_cursors WHERE handle IN (
  SELECT handle FROM asset_query_cursors WHERE expires_at<=statement_timestamp()
  ORDER BY expires_at,handle LIMIT 100 FOR UPDATE SKIP LOCKED)`); err != nil {
		return err
	}
	return tx.Commit(ctx)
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

	return a.runMCPReadTx(ctx, caller, "get_asset", nil, func(s *projectSession) (*projectResponse, error) {
		project, reject, err := s.assetProject(args.AssetID)
		if reject != nil || err != nil {
			return reject, err
		}
		p, _, reject, err := s.loadProject(project, false)
		if reject != nil || err != nil {
			return reject, err
		}
		var retired bool
		if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM asset_cleanup_candidates WHERE asset_id=$1 AND retired_at IS NOT NULL)`, args.AssetID).Scan(&retired); err != nil {
			return nil, err
		}
		if retired {
			return problem("NOT_FOUND"), nil
		}

		var (
			assetID, projID, name, altText, metaVersion, mediaType, sha string
			folderID                                                    *string
			curVersion                                                  int
			byteSize                                                    int64
			createdAt                                                   time.Time
		)
		err = s.tx.QueryRow(s.ctx, `SELECT a.id, a.project_id, a.folder_id, a.name, a.default_alt_text, a.metadata_version,
       v.version, v.media_type, v.byte_size, v.sha256, v.created_at
  FROM assets a
  JOIN LATERAL (
    SELECT version, media_type, byte_size, sha256, created_at
    FROM asset_versions
    WHERE asset_id = a.id
    ORDER BY version DESC
    LIMIT 1
  ) v ON true
  WHERE a.id = $1
  FOR SHARE OF a`, args.AssetID).
			Scan(&assetID, &projID, &folderID, &name, &altText, &metaVersion, &curVersion, &mediaType, &byteSize, &sha, &createdAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}

		dto := assetOf(assetRow{
			id:      assetID,
			project: projID,
			name:    name,
			altText: altText,
			version: metaVersion,
			current: curVersion,
		}, p.OrganizationId, s.principal, string(p.Authorization.Role))

		return &projectResponse{
			status: http.StatusOK,
			body: mcpGetAssetResult{
				AssetID:        assetID,
				ProjectID:      projID,
				FolderID:       folderID,
				Name:           name,
				DefaultAltText: altText,
				CurrentVersion: curVersion,
				LatestVersion: mcpAssetVersionSummary{
					Version:   curVersion,
					MediaType: mediaType,
					ByteSize:  byteSize,
					Sha256:    sha,
					CreatedAt: createdAt.UTC(),
				},
				ETag: assetETag(dto, metaVersion),
			},
		}, nil
	})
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

	return a.runMCPWriteTx(ctx, caller, "create_project", nil, func(s *projectSession) (*projectResponse, error) {
		s.wire.request.Header.Set("Idempotency-Key", idempotencyKey)
		s.wire.body = map[string]json.RawMessage{
			"organizationId": mustMarshalRaw(args.OrganizationID),
			"name":           mustMarshalRaw(trimmedName),
			"defaultLocale":  mustMarshalRaw(args.DefaultLocale),
		}
		resp, err := s.create()
		if err != nil || resp == nil || resp.status >= 400 {
			return resp, err
		}
		created, ok := resp.body.(coreapi.Project)
		if !ok {
			return nil, errors.New("unexpected response type from project create")
		}
		return &projectResponse{
			status: resp.status,
			body: mcpCreateProjectResult{
				ProjectID:      created.ProjectId,
				OrganizationID: created.OrganizationId,
				Name:           created.Name,
				DefaultLocale:  created.DefaultLocale,
				Lifecycle:      string(created.Lifecycle),
				ETag:           resp.etag,
			},
		}, nil
	})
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

	return a.runMCPWriteTx(ctx, caller, "create_space", nil, func(s *projectSession) (*projectResponse, error) {
		s.wire.request.Header.Set("Idempotency-Key", idempotencyKey)
		body := map[string]json.RawMessage{
			"name": mustMarshalRaw(trimmedName),
		}
		if args.Slug != nil {
			body["slug"] = mustMarshalRaw(*args.Slug)
		}
		if args.Description != nil {
			body["description"] = mustMarshalRaw(*args.Description)
		}
		if args.DefaultLocale != nil {
			body["defaultLocale"] = mustMarshalRaw(*args.DefaultLocale)
		}
		if normalizedAudience != nil {
			body["defaultAudience"] = mustMarshalRaw(*normalizedAudience)
		}
		if args.OwnerUserID != nil {
			body["ownerUserId"] = mustMarshalRaw(*args.OwnerUserID)
		}
		if args.OwnerTeamID != nil {
			body["ownerTeamId"] = mustMarshalRaw(*args.OwnerTeamID)
		}
		if args.CoverImageAssetID != nil {
			body["coverImageAssetId"] = mustMarshalRaw(*args.CoverImageAssetID)
		}
		s.wire.body = body

		resp, err := s.createSpace(args.ProjectID)
		if err != nil || resp == nil || resp.status >= 400 {
			return resp, err
		}
		created, ok := resp.body.(coreapi.Space)
		if !ok {
			return nil, errors.New("unexpected response type from createSpace")
		}
		var defaultLoc *string
		if !created.DefaultLocale.IsNull() {
			if loc, getErr := created.DefaultLocale.Get(); getErr == nil {
				defaultLoc = &loc
			}
		}
		return &projectResponse{
			status: resp.status,
			body: mcpCreateSpaceResult{
				SpaceID:         created.SpaceId,
				ProjectID:       created.ProjectId,
				Slug:            created.Slug,
				Name:            created.Name,
				DefaultLocale:   defaultLoc,
				DefaultAudience: created.DefaultAudience,
				ETag:            resp.etag,
			},
		}, nil
	})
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

	return a.runMCPWriteTx(ctx, caller, "create_space_folder", nil, func(s *projectSession) (*projectResponse, error) {
		s.wire.request.Header.Set("Idempotency-Key", idempotencyKey)
		body := map[string]json.RawMessage{
			"name": mustMarshalRaw(trimmedName),
		}
		if args.Labels != nil {
			body["labels"] = mustMarshalRaw(args.Labels)
		}
		if args.ParentNodeID != nil {
			body["parentNodeId"] = mustMarshalRaw(*args.ParentNodeID)
		}
		if args.Slug != nil {
			body["slug"] = mustMarshalRaw(*args.Slug)
		}
		if args.Position != nil {
			body["position"] = mustMarshalRaw(*args.Position)
		}
		s.wire.body = body

		resp, err := s.createSpaceFolder(args.SpaceID)
		if err != nil || resp == nil || resp.status >= 400 {
			return resp, err
		}
		created, ok := resp.body.(coreapi.SpaceNode)
		if !ok {
			return nil, errors.New("unexpected response type from createSpaceFolder")
		}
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
		return &projectResponse{
			status: resp.status,
			body: mcpCreateSpaceFolderResult{
				NodeID:       created.NodeId,
				SpaceID:      created.SpaceId,
				Kind:         string(created.Kind),
				ParentNodeID: parentID,
				Position:     created.Position,
				Name:         folderName,
				Labels:       folderLabels,
				Slug:         folderSlug,
				ETag:         resp.etag,
			},
		}, nil
	})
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

func mustMarshalRaw(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		slog.Error("marshal raw MCP argument", "error", err)
		return json.RawMessage("null")
	}
	return b
}

func (s *projectSession) loadMCPAssetWriteResult(p coreapi.Project, assetID string, reused bool) (mcpAssetWriteResult, coreapi.Asset, string, *projectResponse, error) {
	var (
		zeroRes mcpAssetWriteResult
		zeroDTO coreapi.Asset
	)
	r, reject, err := s.loadAsset(assetID, false)
	if reject != nil || err != nil {
		return zeroRes, zeroDTO, "", reject, err
	}
	v, _, err := scanAssetVersion(s.tx.QueryRow(s.ctx, selectAssetVersion+" WHERE asset_id=$1 AND version=$2", assetID, r.current))
	if err != nil {
		return zeroRes, zeroDTO, "", nil, err
	}
	dto := assetOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	tag := assetETag(dto, r.version)
	return mcpAssetWriteResult{
		AssetID:   r.id,
		ProjectID: r.project,
		Version:   v.Version,
		Name:      r.name,
		MediaType: v.MediaType,
		ByteSize:  int64(v.ByteSize),
		Sha256:    v.Sha256,
		ETag:      tag,
		Reused:    reused,
	}, dto, tag, nil, nil
}

func (s *projectSession) checkMCPAssetIdempotencyReplay(projectID string, p coreapi.Project, idempotencyKey, fingerprint string) (*mcpAssetWriteResult, *projectResponse, error) {
	var acquired bool
	if err := s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", s.principal+":"+idempotencyKey).Scan(&acquired); err != nil {
		return nil, nil, err
	}
	if !acquired {
		return nil, problem("IDEMPOTENCY_IN_PROGRESS"), nil
	}
	var storedFingerprint, assetID string
	var storedBody []byte
	var storedETag string
	err := s.tx.QueryRow(s.ctx, `SELECT fingerprint,asset_id,response_body,response_etag FROM asset_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, idempotencyKey, projectID).Scan(&storedFingerprint, &assetID, &storedBody, &storedETag)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if storedFingerprint != fingerprint {
		return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	res, _, _, reject, err := s.loadMCPAssetWriteResult(p, assetID, false)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	_ = storedBody
	_ = storedETag
	return &res, nil, nil
}

func (s *projectSession) commitOrReuseMCPAsset(
	p coreapi.Project,
	projectID string,
	folderID *string,
	idempotencyKey *string,
	fingerprint string,
	upload assetUpload,
) (*projectResponse, error) {
	var folder any
	if folderID != nil {
		var reject *projectResponse
		var err error
		folder, reject, err = s.assetFolderTarget(projectID, mustMarshalRaw(*folderID))
		if reject != nil || err != nil {
			return reject, err
		}
	}

	if idempotencyKey != nil {
		replay, reject, err := s.checkMCPAssetIdempotencyReplay(projectID, p, *idempotencyKey, fingerprint)
		if reject != nil || err != nil {
			return reject, err
		}
		if replay != nil {
			return &projectResponse{status: http.StatusOK, body: *replay}, nil
		}
		if _, err := s.tx.Exec(s.ctx, "DELETE FROM asset_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", s.principal, *idempotencyKey, projectID); err != nil {
			return nil, err
		}
	}

	existingID, hit, err := FindImportAsset(s.ctx, s.tx, projectID, upload.sha)
	if err != nil {
		return nil, err
	}
	if hit {
		res, dto, tag, reject, err := s.loadMCPAssetWriteResult(p, existingID, true)
		if reject != nil || err != nil {
			return reject, err
		}
		if idempotencyKey != nil {
			b, mErr := json.Marshal(dto)
			if mErr != nil {
				return nil, mErr
			}
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_create_requests(principal_id,project_id,request_key,fingerprint,asset_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`,
				s.principal, projectID, *idempotencyKey, fingerprint, existingID, b, tag); err != nil {
				return nil, err
			}
		}
		return &projectResponse{status: http.StatusOK, body: res}, nil
	}

	id := s.plannedID("mcp-asset-create", "a")
	key := s.storageKey(projectID, id, 1, upload.sha)
	if reject, err := s.store(key, upload); reject != nil || err != nil {
		return reject, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO assets(id,project_id,name,default_alt_text,metadata_version,folder_id) VALUES($1,$2,$3,$4,$5,$6)`,
		id, projectID, upload.name, upload.altText, randomSecretToken(), folder); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES($1,1,$2,$3,$4,$5)`,
		id, key, upload.mediaType, len(upload.body), upload.sha); err != nil {
		return nil, err
	}

	res, dto, tag, reject, err := s.loadMCPAssetWriteResult(p, id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if idempotencyKey != nil {
		b, mErr := json.Marshal(dto)
		if mErr != nil {
			return nil, mErr
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_create_requests(principal_id,project_id,request_key,fingerprint,asset_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`,
			s.principal, projectID, *idempotencyKey, fingerprint, id, b, tag); err != nil {
			return nil, err
		}
	}
	return &projectResponse{status: http.StatusCreated, body: res}, nil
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
	var customName string
	hasCustomName := false
	if args.Name != nil {
		trimmed := strings.TrimSpace(*args.Name)
		if trimmed == "" || !utf8.ValidString(trimmed) || strings.ContainsRune(trimmed, 0) {
			return nil, toolValidationError("/name", "name must not be empty")
		}
		customName = trimmed
		hasCustomName = true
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

	// Phase 1: short read tx for auth, RBAC, archive check, folder validation, and replay short-circuit.
	var replayResult *mcpAssetWriteResult
	_, err := a.runMCPReadTx(ctx, caller, "import_asset_from_url", nil, func(s *projectSession) (*projectResponse, error) {
		if s.auth != nil && s.auth.AccessScope == mcp.AccessScopeReadOnly {
			return nil, &mcp.ToolError{
				Code:      mcp.ToolErrTokenScopeReadOnly,
				Message:   "API token accessScope is read_only; write tools are forbidden",
				Retryable: false,
			}
		}
		p, _, reject, err := s.loadProject(args.ProjectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		if reject = assetEdit(p); reject != nil {
			return reject, nil
		}
		if args.FolderID != nil {
			if _, reject, err := s.assetFolderTarget(args.ProjectID, mustMarshalRaw(*args.FolderID)); reject != nil || err != nil {
				return reject, err
			}
		}
		if args.IdempotencyKey != nil {
			var storedFingerprint, assetID string
			qErr := s.tx.QueryRow(s.ctx, `SELECT fingerprint,asset_id FROM asset_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`,
				s.principal, *args.IdempotencyKey, args.ProjectID).Scan(&storedFingerprint, &assetID)
			if qErr == nil {
				if storedFingerprint != fingerprint {
					return problem("IDEMPOTENCY_KEY_REUSED"), nil
				}
				res, _, _, reject, loadErr := s.loadMCPAssetWriteResult(p, assetID, false)
				if reject != nil || loadErr != nil {
					return reject, loadErr
				}
				replayResult = &res
			} else if !errors.Is(qErr, pgx.ErrNoRows) {
				return nil, qErr
			}
		}
		return &projectResponse{status: http.StatusOK, body: map[string]any{}}, nil
	})
	if err != nil {
		return nil, err
	}
	if replayResult != nil {
		return *replayResult, nil
	}

	// Phase 2: outbound fetch & media validation strictly outside DB transaction.
	allowTestLoopback := a.assetFetchHTTPClient != nil
	_, normalizedURL, urlErr := validateExternalImageURL(args.URL, allowTestLoopback, allowTestLoopback)
	if urlErr != nil {
		if errors.Is(urlErr, ai.ErrSSRFBlocked) {
			return nil, mapProjectResponseToToolError(mediaValidationProblem("/url", "ssrf_blocked"))
		}
		return nil, mapProjectResponseToToolError(mediaValidationProblem("/url", "invalid_url"))
	}
	client := a.assetFetchHTTPClient
	if client == nil {
		client = newExternalImageHTTPClient(externalImageFetchTimeout)
	}
	fetched, reject := fetchAndValidateExternalImage(ctx, client, normalizedURL)
	if reject != nil {
		return nil, mapProjectResponseToToolError(reject)
	}

	assetName := customName
	if !hasCustomName {
		assetName = deriveImportedAssetName(fetched.finalURL, fetched.mediaType)
	}
	sum := sha256.Sum256(fetched.data)
	upload := assetUpload{
		name:       assetName,
		altText:    altText,
		mediaType:  fetched.mediaType,
		sha:        hex.EncodeToString(sum[:]),
		validation: adminMediaValidation,
		body:       fetched.data,
	}

	// Phase 3: write tx with mcp.import_asset_from_url audit context + SHA-256 dedup.
	out, err := a.runMCPWriteTx(ctx, caller, "import_asset_from_url", nil, func(s *projectSession) (*projectResponse, error) {
		p, _, reject, err := s.loadProject(args.ProjectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		if reject = assetEdit(p); reject != nil {
			return reject, nil
		}
		return s.commitOrReuseMCPAsset(p, args.ProjectID, args.FolderID, args.IdempotencyKey, fingerprint, upload)
	})
	if err == nil {
		if res, ok := out.(mcpAssetWriteResult); ok {
			slog.Default().Info("mcp imported external image asset", "projectId", args.ProjectID, "assetId", res.AssetID, "mediaType", res.MediaType, "byteSize", res.ByteSize, "reused", res.Reused)
		}
	}
	return out, err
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

	return a.runMCPWriteTx(ctx, caller, "upload_asset", nil, func(s *projectSession) (*projectResponse, error) {
		p, _, reject, err := s.loadProject(args.ProjectID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		if reject = assetEdit(p); reject != nil {
			return reject, nil
		}
		return s.commitOrReuseMCPAsset(p, args.ProjectID, args.FolderID, args.IdempotencyKey, fingerprint, upload)
	})
}
