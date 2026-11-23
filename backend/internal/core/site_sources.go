package core

import (
	"bytes"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// Site content sources are draft configuration (ADR-021). Resolution is a
// stored-state-free recomputation: candidates come from current document
// identities, usable content only from exact approved revision pointers and
// their frozen applicability. Nothing here mutates source content or the
// current Publication pointer.
const selectSiteSources = `SELECT sources,metadata_version FROM site_sources`

type siteSourceRow struct {
	body    []byte
	version string
}

func (s *projectSession) loadSiteSources(site string, write bool) (siteSourceRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var r siteSourceRow
	err := s.tx.QueryRow(s.ctx, selectSiteSources+" WHERE site_id=$1"+lock, site).Scan(&r.body, &r.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return siteSourceRow{body: []byte("[]"), version: "empty"}, nil
	}
	return r, err
}

func (s *projectSession) siteSourcesETag(site string, row siteSourceRow, auth coreapi.AuthorizationContext) string {
	// The stored list is jsonb, whose canonical key order differs from the
	// wire marshal; the rotating metadata token is the change detector, so the
	// tag never depends on jsonb reformatting.
	data, _ := json.Marshal(auth)
	return `"` + digest(row.version+site+string(data)) + `"`
}

// sourceCategoryID reports an effective FAQ category id. An absent optional
// field and an explicit null are both "no category": oapi-codegen's Nullable
// reports absent as not-null but Get returns an error, so both states are
// collapsed here.
func sourceCategoryID(e *coreapi.SiteSource) (string, bool) {
	if e.CategoryId.IsNull() {
		return "", false
	}
	value, err := e.CategoryId.Get()
	if err != nil || value == "" {
		return "", false
	}
	return string(value), true
}

// validateSiteSources decodes a complete replacement list. Scope existence is
// checked against the Site's Project so foreign Spaces or space_nodes never
// enter the draft, even when visible elsewhere.
func (s *projectSession) validateSiteSources(project string) ([]coreapi.SiteSource, *projectResponse, error) {
	raw, ok := s.wire.body["sources"]
	if len(s.wire.body) != 1 || !ok {
		return nil, invalid(""), nil
	}
	var entries []coreapi.SiteSource
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&entries) != nil || dec.More() || entries == nil || len(entries) > 20 {
		return nil, invalid("/sources"), nil
	}
	seen := map[string]bool{}
	for i := range entries {
		e := &entries[i]
		label := []rune(e.Label)
		if len(label) < 1 || len(label) > 200 {
			return nil, invalid("/sources"), nil
		}
		if e.Kind != "space" && e.Kind != "subtree" && e.Kind != "faq_category" && e.Kind != "api_definition" {
			return nil, invalid("/sources"), nil
		}
		if _, hasApi := sourceApiDefinitionID(e); hasApi && e.Kind != "api_definition" {
			return nil, invalid("/sources"), nil
		}
		if e.ApiDefinitionId.IsSpecified() && !e.ApiDefinitionId.IsNull() && e.Kind != "api_definition" {
			return nil, invalid("/sources"), nil
		}
		if e.Kind == "api_definition" {
			// API Definitions are Project-owned independent sources: no Space,
			// no subtree root and no FAQ category (ADR-038).
			if !e.SpaceId.IsNull() || !e.RootNodeId.IsNull() || (e.CategoryId.IsSpecified() && !e.CategoryId.IsNull()) {
				return nil, invalid("/sources"), nil
			}
			definition, hasDefinition := sourceApiDefinitionID(e)
			if !hasDefinition || !idPattern.MatchString(definition) {
				return nil, invalid("/sources"), nil
			}
			scope := "api_definition:" + definition
			if seen[scope] {
				return nil, invalid("/sources"), nil
			}
			seen[scope] = true
			var exists bool
			if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM api_definitions WHERE id=$1 AND project_id=$2)", definition, project).Scan(&exists); err != nil {
				return nil, nil, err
			}
			if !exists {
				return nil, invalid("/sources"), nil
			}
			continue
		}
		if e.Kind == "faq_category" {
			// FAQ categories are Project-owned independent sources: no Space,
			// no subtree root and no FAQ copy (ADR-034).
			if !e.SpaceId.IsNull() || !e.RootNodeId.IsNull() {
				return nil, invalid("/sources"), nil
			}
			category, hasCategory := sourceCategoryID(e)
			if !hasCategory || !idPattern.MatchString(category) {
				return nil, invalid("/sources"), nil
			}
			scope := "faq_category:" + category
			if seen[scope] {
				return nil, invalid("/sources"), nil
			}
			seen[scope] = true
			var exists bool
			if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM faq_categories WHERE id=$1 AND project_id=$2)", category, project).Scan(&exists); err != nil {
				return nil, nil, err
			}
			if !exists {
				return nil, invalid("/sources"), nil
			}
			continue
		}
		if e.CategoryId.IsSpecified() && !e.CategoryId.IsNull() {
			return nil, invalid("/sources"), nil
		}
		if e.SpaceId.IsNull() {
			return nil, invalid("/sources"), nil
		}
		space, err := e.SpaceId.Get()
		if err != nil || !idPattern.MatchString(space) {
			return nil, invalid("/sources"), nil
		}
		rootNull := e.RootNodeId.IsNull()
		rootNode := ""
		if e.Kind == "space" {
			if !rootNull {
				return nil, invalid("/sources"), nil
			}
		} else if rootNull {
			return nil, invalid("/sources"), nil
		} else {
			v, err := e.RootNodeId.Get()
			if err != nil || !idPattern.MatchString(v) {
				return nil, invalid("/sources"), nil
			}
			rootNode = v
		}
		scope := string(e.Kind) + ":" + space + ":" + rootNode
		if seen[scope] {
			return nil, invalid("/sources"), nil
		}
		seen[scope] = true
		var exists bool
		if e.Kind == "space" {
			if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=$1 AND project_id=$2)", space, project).Scan(&exists); err != nil {
				return nil, nil, err
			}
		} else {
			if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM space_nodes n JOIN spaces sp ON sp.id=n.space_id WHERE n.id=$1 AND n.space_id=$2 AND sp.project_id=$3)`, rootNode, space, project).Scan(&exists); err != nil {
				return nil, nil, err
			}
		}
		if !exists {
			return nil, invalid("/sources"), nil
		}
	}
	return entries, nil, nil
}

func (s *projectSession) siteSources(id string, write bool) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, write)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	sources, err := s.loadSiteSources(id, write)
	if err != nil {
		return nil, err
	}
	tag := s.siteSourcesETag(id, sources, p.Authorization)
	list := func() (coreapi.SiteSources, error) {
		list := coreapi.SiteSources{SiteId: id, ProjectId: project, Sources: []coreapi.SiteSource{}}
		if len(sources.body) > 2 {
			if e := json.Unmarshal(sources.body, &list.Sources); e != nil {
				return list, e
			}
		}
		return list, nil
	}
	if !write {
		saved, e := list()
		if e != nil {
			return nil, e
		}
		return &projectResponse{status: 200, body: saved, etag: tag}, nil
	}
	if p.Lifecycle == "archived" || r.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject = s.siteCondition(tag); reject != nil {
		return reject, nil
	}
	entries, reject, e := s.validateSiteSources(project)
	if reject != nil || e != nil {
		return reject, e
	}
	data, _ := json.Marshal(entries)
	sources = siteSourceRow{body: data, version: randomSecretToken()}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_sources(site_id,sources,metadata_version) VALUES($1,$2,$3) ON CONFLICT(site_id) DO UPDATE SET sources=excluded.sources,metadata_version=excluded.metadata_version`, id, data, sources.version); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: coreapi.SiteSources{SiteId: id, ProjectId: project, Sources: entries}, etag: s.siteSourcesETag(id, sources, p.Authorization)}, nil
}

// siteResolution recomputes the draft funnel. Overlapping sources deduplicate
// by document identity; archived Spaces resolve to nothing and surface in
// archivedSpaces; per target Locale only exact approved pointers and their
// frozen applicability decide usability. The default hide policy warns and
// hides missing target translations; fallback counts every explicit fallback
// use and never masquerades it.
func (s *projectSession) siteResolution(id string) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, false)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	sources, err := s.loadSiteSources(id, false)
	if err != nil {
		return nil, err
	}
	entries := []coreapi.SiteSource{}
	if len(sources.body) > 2 {
		if e := json.Unmarshal(sources.body, &entries); e != nil {
			return nil, e
		}
	}
	result := coreapi.SiteSourceResolution{
		SiteId: id, ProjectId: project,
		DefaultLocale: r.site.Draft.DefaultLocale, FallbackLocale: r.site.Draft.FallbackLocale,
		MissingLocalePolicy: coreapi.SiteSourceResolutionMissingLocalePolicy(r.site.Draft.MissingLocalePolicy),
		ProductVersionId:    r.site.Draft.ProductVersionId,
		ArchivedSpaces:      []string{}, Sources: []coreapi.SiteSourceResolutionEntry{}, Locales: []coreapi.LocaleResolution{},
	}
	productVersion := ""
	if !r.site.Draft.ProductVersionId.IsNull() {
		productVersion, _ = r.site.Draft.ProductVersionId.Get()
	}
	faqSet, err := s.faqSourceCandidates(project, entries)
	if err != nil {
		return nil, err
	}
	apiSet, err := s.apiSourceCandidates(project, entries, productVersion)
	if err != nil {
		return nil, err
	}
	identities := map[string]bool{}
	archived := map[string]bool{}
	for i := range entries {
		e := &entries[i]
		item := coreapi.SiteSourceResolutionEntry{
			Kind: coreapi.SiteSourceResolutionEntryKind(e.Kind), Label: e.Label,
			SpaceId: e.SpaceId, RootNodeId: e.RootNodeId, CategoryId: e.CategoryId,
			Candidates: 0, ArchivedSpace: false,
		}
		if e.Kind == "api_definition" {
			item.ApiDefinitionId = e.ApiDefinitionId
			item.Candidates = apiSet.perEntry[i]
			if definition, ok := sourceApiDefinitionID(e); ok {
				if ref, exists := apiSet.refs[definition]; exists {
					item.Api = s.apiEntry(ref, apiSet.exclusions[definition])
				}
			}
			result.Sources = append(result.Sources, item)
			continue
		}
		if e.Kind == "faq_category" {
			item.Candidates = faqSet.perEntry[i]
			if !e.CategoryId.IsNull() {
				selected, _ := e.CategoryId.Get()
				for _, category := range faqSet.archived {
					if category == selected {
						archivedCategory := true
						item.ArchivedCategory = &archivedCategory
					}
				}
			}
			result.Sources = append(result.Sources, item)
			continue
		}
		space, _ := e.SpaceId.Get()
		var lifecycle string
		err = s.tx.QueryRow(s.ctx, "SELECT lifecycle FROM spaces WHERE id=$1 AND project_id=$2", space, project).Scan(&lifecycle)
		if errors.Is(err, pgx.ErrNoRows) {
			// FK-protected at write time; a vanished Space cannot resolve anything.
			result.Sources = append(result.Sources, item)
			continue
		}
		if err != nil {
			return nil, err
		}
		if lifecycle == "archived" {
			item.ArchivedSpace = true
			if !archived[space] {
				archived[space] = true
				result.ArchivedSpaces = append(result.ArchivedSpaces, space)
			}
			result.Sources = append(result.Sources, item)
			continue
		}
		var rows pgx.Rows
		if e.Kind == "space" {
			rows, err = s.tx.Query(s.ctx, "SELECT id FROM documents WHERE space_id=$1", space)
		} else {
			rootNode, _ := e.RootNodeId.Get()
			rows, err = s.tx.Query(s.ctx, `WITH RECURSIVE sub AS (
  SELECT id,document_id FROM space_nodes WHERE id=$1 AND space_id=$2
  UNION ALL
  SELECT n.id,n.document_id FROM space_nodes n JOIN sub ON n.space_id=$2 AND n.parent_node_id=sub.id
) SELECT DISTINCT document_id FROM sub WHERE document_id IS NOT NULL`, rootNode, space)
		}
		if err != nil {
			return nil, err
		}
		count := 0
		for rows.Next() {
			var document string
			if e := rows.Scan(&document); e != nil {
				rows.Close()
				return nil, e
			}
			count++
			identities[document] = true
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
		item.Candidates = count
		result.RawReferences += count
		result.Sources = append(result.Sources, item)
	}
	result.DedupedCandidates = len(identities)
	enabledLocales := r.site.Draft.EnabledLocales
	if faqSet.present {
		funnel, err := s.resolveFaqFunnel(project, r.site.Draft, faqSet)
		if err != nil {
			return nil, err
		}
		summary := faqSourceResolution(funnel.summary)
		result.Faq = &summary
	}
	result.Apis = s.apiSourceResolution(apiSet, len(enabledLocales))
	if len(identities) == 0 {
		for _, locale := range enabledLocales {
			result.Locales = append(result.Locales, coreapi.LocaleResolution{Target: locale})
		}
		return &projectResponse{status: 200, body: result}, nil
	}
	ids := make([]string, 0, len(identities))
	for document := range identities {
		ids = append(ids, document)
	}
	// variantOf maps normalized Locale to per-document editorial facts.
	rows, err := s.tx.Query(s.ctx, "SELECT document_id,locale,editorial_state,approved_revision FROM document_variants WHERE document_id = ANY($1)", ids)
	if err != nil {
		return nil, err
	}
	type variantInfo struct {
		state    string
		approved bool
		archived bool
	}
	variants := map[string]map[string]variantInfo{}
	for rows.Next() {
		var document, locale, state string
		var approved *int64
		if e := rows.Scan(&document, &locale, &state, &approved); e != nil {
			rows.Close()
			return nil, e
		}
		key := normalizeLocale(locale)
		if variants[key] == nil {
			variants[key] = map[string]variantInfo{}
		}
		variants[key][document] = variantInfo{state: state, approved: approved != nil, archived: state == "archived"}
	}
	if e := rows.Err(); e != nil {
		rows.Close()
		return nil, e
	}
	rows.Close()
	// applicableAt maps normalized Locale to the identities whose exact
	// approved revision covers the Site product-version context (a null
	// context disables the filter).
	applicableAt := map[string]map[string]bool{}
	rows, err = s.tx.Query(s.ctx, `SELECT dr.document_id,dr.locale,dr.applicable_product_version_ids FROM document_revisions dr
 JOIN document_variants dv ON dv.document_id=dr.document_id AND dv.locale=dr.locale AND dv.approved_revision=dr.revision_no
 WHERE dr.document_id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var document, locale string
		var applicability []byte
		if e := rows.Scan(&document, &locale, &applicability); e != nil {
			rows.Close()
			return nil, e
		}
		key := normalizeLocale(locale)
		if applicableAt[key] == nil {
			applicableAt[key] = map[string]bool{}
		}
		if productVersion == "" {
			applicableAt[key][document] = true
			continue
		}
		var versions []string
		if json.Unmarshal(applicability, &versions) == nil {
			for _, candidate := range versions {
				if candidate == productVersion {
					applicableAt[key][document] = true
					break
				}
			}
		}
	}
	if e := rows.Err(); e != nil {
		rows.Close()
		return nil, e
	}
	rows.Close()
	usableAt := func(locale string) map[string]bool {
		usable := map[string]bool{}
		for document := range identities {
			v, has := variants[locale][document]
			if !has || v.archived || !v.approved || !applicableAt[locale][document] {
				continue
			}
			usable[document] = true
		}
		return usable
	}
	fallbackUsable := map[string]bool{}
	fallbackLocale := ""
	if !r.site.Draft.FallbackLocale.IsNull() {
		fallbackLocale, _ = r.site.Draft.FallbackLocale.Get()
	}
	if r.site.Draft.MissingLocalePolicy == "fallback" && fallbackLocale != "" {
		fallbackUsable = usableAt(normalizeLocale(fallbackLocale))
	}
	for _, target := range enabledLocales {
		key := normalizeLocale(target)
		out := coreapi.LocaleResolution{Target: target}
		usable := usableAt(key)
		out.Usable = len(usable)
		// One pass per identity: an identity missing its approved target
		// translation may fall back to the configured Locale, and every such
		// use is counted as fallback — never silently usable.
		fallbackActive := r.site.Draft.MissingLocalePolicy == "fallback" &&
			fallbackLocale != "" && normalizeLocale(fallbackLocale) != key
		for document := range identities {
			if usable[document] {
				continue
			}
			v, has := variants[key][document]
			missingApproved := !has || (!v.archived && !v.approved)
			if fallbackActive && missingApproved && fallbackUsable[document] {
				out.Usable++
				out.Fallback++
				continue
			}
			switch {
			case !has:
				out.HiddenMissingLocale++
			case v.archived:
				out.ExcludedArchivedVariant++
			case !v.approved:
				out.HiddenNoApprovedRevision++
			case !applicableAt[key][document]:
				out.ExcludedVersionMismatch++
			}
		}
		result.Locales = append(result.Locales, out)
	}
	return &projectResponse{status: 200, body: result}, nil
}
