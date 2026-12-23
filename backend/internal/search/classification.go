// Package search is the Go side of the P4-T002 search projection delivery:
// it builds admin projection documents from the frozen Core truth tables,
// validates them against the closed admin-document contract and writes them
// to the isolated Meilisearch index (ADR-030). Permissions are never
// projected: they are resolved per query by Core, so no ACL state lives here.
package search

// Role is the admin-side classification of one Core event kind, mirroring
// packages/search-projection-schema/manifest.json exactly. classification_test
// pins this table to the manifest, so drift on either side fails `go test`.
type Role string

const (
	// RoleTrigger marks kinds whose admitted operations re-project documents.
	RoleTrigger Role = "trigger"
	// RolePermission marks kinds that only change query-time permissions.
	RolePermission Role = "permission"
	// RoleIrrelevant marks kinds with no admin projection effect.
	RoleIrrelevant Role = "irrelevant"
	// RoleCandidate marks reader-side candidate kinds (never admin triggers).
	RoleCandidate Role = "candidate"
)

// KindRule is one manifest eventClassification entry (kind, role and, for
// triggers, the operations the consumer may admit).
type KindRule struct {
	Kind       string
	Role       Role
	Operations []string
}

// AdminSearchConsumer identifies this consumer in search_projection_inbox.
const AdminSearchConsumer = "admin-search-projection-v1"

// AdminIndexUID is the admin index identity fixed by the isolation manifest.
const AdminIndexUID = "docfabric_admin_v1"

// AdminFilterableAttributes are the exact filterable index attributes. The
// query contract is P4-T003; these identity and state fields are the filter
// axes the manifest and query contract fix (projectId/spaceId/documentId for
// permission scoping, locale/editorialState/kind/faqCategoryIds for filters)
// and rebuild needs projectId to enumerate a project's index documents.
var AdminFilterableAttributes = []string{
	"projectId", "spaceId", "documentId", "faqId", "apiDefinitionId", "locale", "editorialState", "kind", "documentKind",
	"faqCategoryIds",
}

// AdminSearchableAttributes restricts search matching to title and body text.
var AdminSearchableAttributes = []string{
	"title", "bodyText",
}

// AdminClassification mirrors manifest.json projections[projection=admin].
// eventClassification: every Core Events V1 kind exactly once (43 kinds). A
// trigger with an operation outside its allowlist is acknowledged without
// effect — the contract forbids consumers inferring unstated triggers.
var AdminClassification = []KindRule{
	{Kind: "faq", Role: RoleTrigger, Operations: []string{"faq-create", "faq-delete", "faq-restore", "faq-purge", "mcp.upsert_faq_draft"}},
	{Kind: "faq_variant", Role: RoleTrigger, Operations: []string{"faq-locale-create", "faq-variant-create", "faq-editorial-action", "faq-delete", "faq-restore", "faq-purge", "faq-variant-delete", "faq-variant-restore", "faq-variant-purge", "mcp.upsert_faq_draft", "mcp.submit_faq_for_review"}},
	{Kind: "faq_working_copy", Role: RoleTrigger, Operations: []string{"faq-draft-save", "faq-revision-create", "faq-editorial-action", "faq-category-assign", "faq-variant-create", "faq-purge", "faq-variant-delete", "faq-variant-restore", "faq-variant-purge", "mcp.upsert_faq_draft"}},
	{Kind: "faq_revision", Role: RoleTrigger, Operations: []string{"faq-revision-create", "mcp.submit_faq_for_review"}},
	{Kind: "faq_editorial_decision", Role: RoleTrigger, Operations: []string{"faq-editorial-action", "mcp.submit_faq_for_review"}},
	{Kind: "faq_category", Role: RoleIrrelevant},
	{Kind: "faq_category_assignment", Role: RoleTrigger, Operations: []string{"faq-category-assign", "faq-category-archive", "faq-purge"}},
	{Kind: "api_definition", Role: RoleTrigger, Operations: []string{"api-definition-create", "api-definition-update", "api-definition-archive", "api-definition-delete", "api-definition-restore", "api-definition-purge"}},
	{Kind: "api_definition_revision", Role: RoleTrigger, Operations: []string{"api-definition-revision-import", "api-definition-purge"}},

	{Kind: "document", Role: RoleTrigger, Operations: []string{"update", "document-create", "document-duplicate", "document-delete", "document-restore", "document-purge", "editorial-action", "document-assign-reviewer", "document-bulk-submit-review", "document-bulk-assign-owner", "mcp.create_document_draft", "mcp.update_document_draft"}},
	{Kind: "document_variant", Role: RoleTrigger, Operations: []string{"create", "update", "document-variant-create", "document-duplicate", "document-delete", "document-restore", "document-purge", "document-variant-delete", "document-variant-restore", "document-variant-purge", "mcp.create_document_draft", "mcp.submit_document_for_review"}},
	{Kind: "document_working_copy", Role: RoleTrigger, Operations: []string{"draft-save", "document-variant-create", "document-duplicate", "document-purge", "document-variant-delete", "document-variant-restore", "document-variant-purge", "mcp.create_document_draft", "mcp.update_document_draft"}},
	{Kind: "document_revision", Role: RoleTrigger, Operations: []string{"revision-create", "mcp.submit_document_for_review"}},
	{Kind: "editorial_decision", Role: RoleTrigger, Operations: []string{"editorial-action", "mcp.submit_document_for_review"}},
	{Kind: "space_node", Role: RoleTrigger, Operations: []string{"space-folder-create", "space-node-update", "space-folder-delete", "document-create", "document-duplicate", "document-delete", "document-restore", "mcp.create_document_draft", "mcp.create_space_folder"}},
	{Kind: "space", Role: RoleTrigger, Operations: []string{"space-create", "space-update", "space-archive", "mcp.create_space"}},
	{Kind: "project_membership", Role: RolePermission, Operations: []string{"permissions-update"}},
	{Kind: "space_grant", Role: RolePermission, Operations: []string{"permissions-update"}},
	{Kind: "document_grant", Role: RolePermission, Operations: []string{"permissions-update"}},
	{Kind: "project", Role: RoleIrrelevant},
	{Kind: "document_template", Role: RoleIrrelevant},
	{Kind: "document_template_category", Role: RoleIrrelevant},
	{Kind: "project_editorial_settings", Role: RoleIrrelevant},
	{Kind: "asset", Role: RoleIrrelevant},
	{Kind: "asset_version", Role: RoleIrrelevant},
	{Kind: "asset_folder", Role: RoleIrrelevant},
	{Kind: "snippet", Role: RoleIrrelevant},
	{Kind: "snippet_working_copy", Role: RoleIrrelevant},
	{Kind: "snippet_revision", Role: RoleIrrelevant},
	{Kind: "site", Role: RoleIrrelevant},
	{Kind: "site_entrypoint", Role: RoleIrrelevant},
	{Kind: "webhook_subscription", Role: RoleIrrelevant},
	{Kind: "site_pins", Role: RoleIrrelevant},
	{Kind: "site_sources", Role: RoleIrrelevant},
	{Kind: "site_navigation", Role: RoleIrrelevant},
	{Kind: "site_theme", Role: RoleIrrelevant},
	{Kind: "site_preview", Role: RoleIrrelevant},
	{Kind: "site_audience_confirmation", Role: RoleIrrelevant},
	{Kind: "publication_snapshot", Role: RoleIrrelevant},
	{Kind: "publication_build", Role: RoleIrrelevant},
	{Kind: "publication_build_intent", Role: RoleIrrelevant},
	{Kind: "publication_activation", Role: RoleIrrelevant},
	{Kind: "publication_rollback", Role: RoleIrrelevant},
	{Kind: "site_deactivation", Role: RoleIrrelevant},
}

// adminKindIndex is the lookup view over AdminClassification.
var adminKindIndex = func() map[string]KindRule {
	index := make(map[string]KindRule, len(AdminClassification))
	for _, rule := range AdminClassification {
		index[rule.Kind] = rule
	}
	return index
}()

// ClassifyAdmin returns the manifest rule for a Core event kind. ok is false
// for kinds outside the Core Events V1 vocabulary: those fail honestly
// instead of being dropped silently.
func ClassifyAdmin(kind string) (KindRule, bool) {
	rule, ok := adminKindIndex[kind]
	return rule, ok
}

// AdmittedTrigger reports whether this kind+operation pair is an admitted
// admin trigger. Classified non-triggers (permission/irrelevant/candidate)
// and triggers outside their operation allowlist are acknowledged with no
// index effect.
func AdmittedTrigger(kind, operation string) bool {
	rule, ok := ClassifyAdmin(kind)
	if !ok || rule.Role != RoleTrigger {
		return false
	}
	for _, admitted := range rule.Operations {
		if admitted == operation {
			return true
		}
	}
	return false
}
