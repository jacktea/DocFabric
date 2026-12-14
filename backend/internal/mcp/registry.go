package mcp

// AdminMCPReadToolNames is the exact ordered set of read-only tools registered
// on the admin MCP surface (/mcp/v1). It is shared so the Agent Skill bundled
// with cmd/docfabric can be pinned against the registry instead of keeping a
// hand-maintained copy of the tool list.
var AdminMCPReadToolNames = []string{
	"list_projects",
	"list_spaces",
	"get_space_tree",
	"search_admin",
	"get_document",
	"list_document_annotations",
	"list_faqs",
	"get_faq",
	"get_project_governance",
	"list_api_definitions",
	"get_api_contract",
	"list_organizations",
	"list_assets",
	"get_asset",
}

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
