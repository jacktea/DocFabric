package mcp

// AdminMCPWriteToolNames is the exact set of write tools registered on the
// admin MCP surface (/mcp/v1). backend/internal/core registers these names with
// ReadOnly=false; TestAdminMCPRegistryMatchesWriteToolNames keeps both sides in
// sync, and cmd/docfabric derives its write-tool allowlist from this single
// list instead of maintaining a second copy. Any new write tool must be added
// here (and therefore to the registry test) before the CLI bridge can recognize
// it.
var AdminMCPWriteToolNames = []string{
	"create_document_draft",
	"update_document_draft",
	"submit_document_for_review",
	"add_document_annotation",
	"upsert_faq_draft",
	"submit_faq_for_review",
	"create_project",
	"create_space",
	"create_space_folder",
	"import_asset_from_url",
	"upload_asset",
}
