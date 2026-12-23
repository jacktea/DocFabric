package search

// ReaderSearchConsumer identifies the reader projection consumer in
// search_projection_inbox. The table is shared; the consumer id keeps the two
// projections' delivery state physically separate.
const ReaderSearchConsumer = "reader-search-projection-v1"

// ReaderIndexUID is the reader index identity fixed by the isolation manifest.
const ReaderIndexUID = "docfabric_reader_v1"

// ReaderFilterableAttributes are the exact filterable reader index attributes.
// siteId+publicationId bind a query to the current DB head (P4-T005), documentId
// locates a hit in the snapshot, locale/kind/audience drive filters. The reader
// index carries no Space/Project/ACL field: permissions are query-time state.
var ReaderFilterableAttributes = []string{
	"siteId", "publicationId", "documentId", "faqId", "locale", "kind", "documentKind",
	"audience", "faqCategoryKeys",
}

// ReaderSearchableAttributes restricts search matching to title and body text.
var ReaderSearchableAttributes = []string{
	"title", "bodyText",
}

// ReaderClassification mirrors manifest.json projections[projection=reader].
// eventClassification: every Core Events V1 kind exactly once (43 kinds). Only
// an exact activation, rollback or deactivation record may re-project a Site;
// every candidate kind is acknowledged with zero index effect, so an
// unactivated snapshot/build can never become searchable.
var ReaderClassification = []KindRule{
	{Kind: "faq", Role: RoleIrrelevant},
	{Kind: "faq_variant", Role: RoleIrrelevant},
	{Kind: "faq_working_copy", Role: RoleIrrelevant},
	{Kind: "faq_revision", Role: RoleIrrelevant},
	{Kind: "faq_editorial_decision", Role: RoleIrrelevant},
	{Kind: "faq_category", Role: RoleIrrelevant},
	{Kind: "faq_category_assignment", Role: RoleIrrelevant},
	{Kind: "api_definition", Role: RoleIrrelevant},
	{Kind: "api_definition_revision", Role: RoleIrrelevant},

	{Kind: "publication_activation", Role: RoleTrigger, Operations: []string{"publication-activate", "publication-auto-activate"}},
	{Kind: "publication_rollback", Role: RoleTrigger, Operations: []string{"publication-rollback"}},
	{Kind: "site_deactivation", Role: RoleTrigger, Operations: []string{"site-deactivate"}},
	{Kind: "publication_snapshot", Role: RoleCandidate},
	{Kind: "publication_build", Role: RoleCandidate},
	{Kind: "publication_build_intent", Role: RoleCandidate},
	{Kind: "site_preview", Role: RoleCandidate},
	{Kind: "site_audience_confirmation", Role: RoleCandidate},
	{Kind: "document", Role: RoleIrrelevant},
	{Kind: "document_variant", Role: RoleIrrelevant},
	{Kind: "document_working_copy", Role: RoleIrrelevant},
	{Kind: "document_revision", Role: RoleIrrelevant},
	{Kind: "editorial_decision", Role: RoleIrrelevant},
	{Kind: "space_node", Role: RoleIrrelevant},
	{Kind: "space", Role: RoleIrrelevant},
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
	{Kind: "project_membership", Role: RoleIrrelevant},
	{Kind: "space_grant", Role: RoleIrrelevant},
	{Kind: "document_grant", Role: RoleIrrelevant},
	{Kind: "site", Role: RoleIrrelevant},
	{Kind: "site_entrypoint", Role: RoleIrrelevant},
	{Kind: "webhook_subscription", Role: RoleIrrelevant},
	{Kind: "site_pins", Role: RoleIrrelevant},
	{Kind: "site_sources", Role: RoleIrrelevant},
	{Kind: "site_navigation", Role: RoleIrrelevant},
	{Kind: "site_theme", Role: RoleIrrelevant},
}

// readerKindIndex is the lookup view over ReaderClassification.
var readerKindIndex = func() map[string]KindRule {
	index := make(map[string]KindRule, len(ReaderClassification))
	for _, rule := range ReaderClassification {
		index[rule.Kind] = rule
	}
	return index
}()

// ClassifyReader returns the manifest rule for a Core event kind. ok is false
// for kinds outside the Core Events V1 vocabulary: those fail honestly instead
// of being dropped silently.
func ClassifyReader(kind string) (KindRule, bool) {
	rule, ok := readerKindIndex[kind]
	return rule, ok
}

// AdmittedReaderTrigger reports whether this kind+operation pair is an admitted
// reader trigger. Candidate/irrelevant kinds and triggers outside their
// operation allowlist are acknowledged with no index effect.
func AdmittedReaderTrigger(kind, operation string) bool {
	rule, ok := ClassifyReader(kind)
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
