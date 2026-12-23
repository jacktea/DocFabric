package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// Site governance and draft configuration share a representation basis. The
// current Publication pointer is read-only here; no query in this module
// updates it. Organization/Project locks serialize admission and all writes.
type siteRow struct {
	site    coreapi.Site
	version string
}

const selectSite = `SELECT id,project_id,owner_user_id,
 COALESCE((SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN projects pr ON pr.id=sites.project_id JOIN users u ON u.id=om.user_id WHERE om.organization_id=pr.organization_id AND om.user_id=sites.owner_user_id), '已移除成员'),
 lifecycle,serving_state,current_publication_id,(SELECT p.snapshot_no FROM publications p WHERE p.id=sites.current_publication_id AND p.site_id=sites.id),draft,metadata_version,
 slug,
 (SELECT jsonb_build_object(
   'entrypointId', e.id,
   'url', e.scheme || '://' || e.host || e.base_path,
   'scheme', e.scheme,
   'host', e.host,
   'basePath', e.base_path,
   'kind', e.kind,
   'runtimeId', e.runtime_id,
   'runtimeName', r.name,
   'runtimeKind', r.kind,
   'verified', e.verified
 ) FROM site_entrypoints e LEFT JOIN site_runtimes r ON r.id=e.runtime_id WHERE e.site_id=sites.id AND e.state='active' AND e.is_primary=true LIMIT 1),
 (SELECT jsonb_build_object(
   'entrypointId', e.id,
   'url', e.scheme || '://' || e.host || e.base_path,
   'scheme', e.scheme,
   'host', e.host,
   'basePath', e.base_path,
   'kind', e.kind,
   'runtimeId', e.runtime_id,
   'runtimeName', r.name,
   'runtimeKind', r.kind,
   'verified', e.verified
 ) FROM site_entrypoints e LEFT JOIN site_runtimes r ON r.id=e.runtime_id WHERE e.site_id=sites.id AND e.kind='managed_default' AND e.state='active' AND e.verified=true LIMIT 1)
 FROM sites`

var sitePathPattern = regexp.MustCompile(`^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$`)
var siteThemePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

func scanSite(row pgx.Row, p coreapi.Project) (siteRow, error) {
	var r siteRow
	var ownerDisplayName string
	var publication *string
	var snapshotNo *int
	var draft []byte
	var serving string
	var slug string
	var primaryEntrypointJSON []byte
	var defaultEntrypointJSON []byte
	err := row.Scan(&r.site.SiteId, &r.site.ProjectId, &r.site.OwnerUserId, &ownerDisplayName, &r.site.Lifecycle, &serving, &publication, &snapshotNo, &draft, &r.version, &slug, &primaryEntrypointJSON, &defaultEntrypointJSON)
	if err != nil {
		return r, err
	}
	r.site.OwnerDisplayName = nullable.NewNullableWithValue(ownerDisplayName)
	r.site.ServingState = coreapi.ServingState(serving)
	if err = json.Unmarshal(draft, &r.site.Draft); err != nil {
		return r, err
	}
	if r.site.Draft.IncludeNonKdocFiles == nil {
		enabled := true
		r.site.Draft.IncludeNonKdocFiles = &enabled
	}
	r.site.CurrentPublicationId = nullable.NewNullNullable[string]()
	if publication != nil {
		r.site.CurrentPublicationId = nullable.NewNullableWithValue(*publication)
	}
	r.site.CurrentSnapshotNo = nullable.NewNullNullable[int]()
	if snapshotNo != nil {
		r.site.CurrentSnapshotNo = nullable.NewNullableWithValue(*snapshotNo)
	}
	r.site.Slug = &slug
	r.site.PrimaryEntrypoint = nullable.NewNullNullable[coreapi.SiteEntrypointSummary]()
	hasVerifiedPrimary := false
	if len(primaryEntrypointJSON) > 0 && string(primaryEntrypointJSON) != "null" {
		var summary coreapi.SiteEntrypointSummary
		if err = json.Unmarshal(primaryEntrypointJSON, &summary); err != nil {
			return r, err
		}
		r.site.PrimaryEntrypoint = nullable.NewNullableWithValue(summary)
		hasVerifiedPrimary = summary.Verified
	}
	// The platform address is a read-only derived projection; share links fall
	// back to it when no explicit primary entrypoint exists.
	r.site.DefaultEntrypoint = nullable.NewNullNullable[coreapi.SiteEntrypointSummary]()
	if len(defaultEntrypointJSON) > 0 && string(defaultEntrypointJSON) != "null" {
		var summary coreapi.SiteEntrypointSummary
		if err = json.Unmarshal(defaultEntrypointJSON, &summary); err != nil {
			return r, err
		}
		r.site.DefaultEntrypoint = nullable.NewNullableWithValue(summary)
	}
	servingReady := serving == "serving" && publication != nil && *publication != "" && hasVerifiedPrimary
	r.site.ServingReady = &servingReady
	r.site.Authorization = p.Authorization
	return r, nil
}
func siteETag(r siteRow) string {
	return `"` + etagFromJSON(r.version, r.site) + `"`
}
func siteIncludesNonKdocFiles(draft coreapi.SiteDraft) bool {
	return draft.IncludeNonKdocFiles == nil || *draft.IncludeNonKdocFiles
}
func (s *projectSession) siteProject(id string) (string, *projectResponse, error) {
	if !idPattern.MatchString(id) {
		return "", invalid("/siteId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM sites WHERE id=$1", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	return project, nil, err
}
func (s *projectSession) loadSite(id string, p coreapi.Project, write bool) (siteRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	return scanSite(s.tx.QueryRow(s.ctx, selectSite+" WHERE id=$1"+lock, id), p)
}
func (s *projectSession) siteCondition(tag string) *projectResponse {
	values := s.wire.request.Header.Values("If-Match")
	if len(values) == 0 {
		return problem("PRECONDITION_REQUIRED")
	}
	if len(values) != 1 || !etagPattern.MatchString(values[0]) {
		return problem("MALFORMED_REQUEST")
	}
	if values[0] != tag {
		return problem("RESOURCE_CONFLICT")
	}
	return nil
}
func (s *projectSession) siteOwner(project, owner string) (*projectResponse, error) {
	if !idPattern.MatchString(owner) {
		return invalid("/ownerUserId"), nil
	}
	var found string
	err := s.tx.QueryRow(s.ctx, "SELECT user_id FROM project_memberships WHERE project_id=$1 AND user_id=$2 FOR SHARE", project, owner).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("/ownerUserId"), nil
	}
	return nil, err
}
func (s *projectSession) validateSiteDraft() (coreapi.SiteDraft, *projectResponse, error) {
	var d coreapi.SiteDraft
	keys := []string{"name", "description", "basePath", "canonicalUrl", "defaultLocale", "enabledLocales", "missingLocalePolicy", "fallbackLocale", "accessMode", "themePreset"}
	allowed := make(map[string]bool, len(keys)+1)
	for _, k := range keys {
		allowed[k] = true
	}
	allowed["includeNonKdocFiles"] = true
	for k := range s.wire.body {
		if !allowed[k] {
			return d, invalid("/" + k), nil
		}
	}
	for _, k := range keys {
		v, ok := s.wire.body[k]
		if !ok || (string(v) == "null" && k != "fallbackLocale") {
			return d, invalid("/" + k), nil
		}
	}
	if rawInc, ok := s.wire.body["includeNonKdocFiles"]; ok {
		var inc bool
		if json.Unmarshal(rawInc, &inc) != nil || string(rawInc) == "null" {
			return d, invalid("/includeNonKdocFiles"), nil
		}
	}
	data, err := json.Marshal(s.wire.body)
	if err != nil {
		return d, invalid(""), nil
	}
	if json.Unmarshal(data, &d) != nil {
		return d, invalid(""), nil
	}
	if d.IncludeNonKdocFiles == nil {
		enabled := true
		d.IncludeNonKdocFiles = &enabled
	}
	if strings.TrimSpace(d.Name) == "" || utf8.RuneCountInString(d.Name) > 200 {
		return d, invalid("/name"), nil
	}
	if utf8.RuneCountInString(d.Description) > 2000 {
		return d, invalid("/description"), nil
	}
	if len(d.BasePath) > 256 || !sitePathPattern.MatchString(d.BasePath) {
		return d, invalid("/basePath"), nil
	}
	if len(d.CanonicalUrl) > 2048 {
		return d, invalid("/canonicalUrl"), nil
	}
	if d.CanonicalUrl != "" {
		u, e := url.Parse(d.CanonicalUrl)
		if e != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || strings.ContainsAny(d.CanonicalUrl, " \t\n\r") || u.User != nil {
			return d, invalid("/canonicalUrl"), nil
		}
	}
	if !localePattern.MatchString(d.DefaultLocale) || len(d.EnabledLocales) < 1 || len(d.EnabledLocales) > 30 {
		return d, invalid("/enabledLocales"), nil
	}
	seen := map[string]bool{}
	for _, l := range d.EnabledLocales {
		canonical := normalizeLocale(l)
		if !localePattern.MatchString(l) || seen[canonical] {
			return d, invalid("/enabledLocales"), nil
		}
		seen[canonical] = true
	}
	if !seen[normalizeLocale(d.DefaultLocale)] {
		return d, invalid("/defaultLocale"), nil
	}
	switch d.MissingLocalePolicy {
	case "hide":
		if !d.FallbackLocale.IsNull() {
			return d, invalid("/fallbackLocale"), nil
		}
	case "fallback":
		v, e := d.FallbackLocale.Get()
		if e != nil || !seen[normalizeLocale(v)] {
			return d, invalid("/fallbackLocale"), nil
		}
	default:
		return d, invalid("/missingLocalePolicy"), nil
	}
	if d.AccessMode != "public" && d.AccessMode != "restricted" {
		return d, invalid("/accessMode"), nil
	}
	if !siteThemePattern.MatchString(d.ThemePreset) {
		return d, invalid("/themePreset"), nil
	}
	return d, nil, nil
}
func (s *projectSession) createSite(project string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = projectAdminGovernance(p); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	name, template, owner := field(body, "name"), field(body, "template"), field(body, "ownerUserId")
	if len(body) != 3 || strings.TrimSpace(name) == "" || utf8.RuneCountInString(name) > 200 {
		return invalid("/name"), nil
	}
	if template != "help-center" && template != "developer-portal" && template != "internal-knowledge" && template != "partner-portal" && template != "blank" {
		return invalid("/template"), nil
	}
	if reject, err = s.siteOwner(project, owner); reject != nil || err != nil {
		return reject, err
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(body)
	var savedFP, savedTag string
	var saved []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body,response_etag FROM site_create_requests WHERE principal_id=$1 AND project_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, project, key).Scan(&savedFP, &saved, &savedTag)
	if err == nil {
		if savedFP != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Site
		if err = json.Unmarshal(saved, &original); err != nil {
			return nil, err
		}
		if !reflect.DeepEqual(original.Authorization, p.Authorization) {
			original.Authorization = p.Authorization
			savedTag = `"` + digest(savedTag+string(p.Authorization.Role)) + `"`
		}
		if original.OwnerDisplayName.IsNull() {
			if name, e := s.resolveMemberDisplayName(p.OrganizationId, string(original.OwnerUserId)); e == nil {
				original.OwnerDisplayName = nullable.NewNullableWithValue(name)
			}
		}
		if original.Slug == nil {
			var savedSlug string
			if e := s.tx.QueryRow(s.ctx, "SELECT slug FROM sites WHERE id=$1", original.SiteId).Scan(&savedSlug); e == nil {
				original.Slug = &savedSlug
			}
		}
		if !original.PrimaryEntrypoint.IsSpecified() {
			original.PrimaryEntrypoint = nullable.NewNullNullable[coreapi.SiteEntrypointSummary]()
			if summary, e := loadPrimaryEntrypointSummary(s.ctx, s.tx, original.SiteId); e == nil && summary != nil {
				original.PrimaryEntrypoint = nullable.NewNullableWithValue(*summary)
			}
		}
		if !original.DefaultEntrypoint.IsSpecified() {
			original.DefaultEntrypoint = nullable.NewNullNullable[coreapi.SiteEntrypointSummary]()
			if summary, e := loadDefaultEntrypointSummary(s.ctx, s.tx, original.SiteId); e == nil && summary != nil {
				original.DefaultEntrypoint = nullable.NewNullableWithValue(*summary)
			}
		}
		if original.ServingReady == nil {
			pubID, pubErr := original.CurrentPublicationId.Get()
			primary, priErr := original.PrimaryEntrypoint.Get()
			ready := original.ServingState == "serving" && pubErr == nil && pubID != "" && priErr == nil && primary.Verified
			original.ServingReady = &ready
		}
		return &projectResponse{status: 201, body: original, etag: savedTag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if s.api != nil && strings.TrimSpace(s.api.renderer.PublicURL) != "" {
		if err = ensureBootstrapRuntimeTx(s.ctx, s.tx, p.OrganizationId, s.api.renderer); err != nil {
			return nil, err
		}
	}
	slug, err := allocateSiteSlug(s.ctx, s.tx, p.OrganizationId, name)
	if err != nil {
		return nil, err
	}
	includeNonKdoc := true
	d := coreapi.SiteDraft{Name: name, Description: "", BasePath: "/", CanonicalUrl: "", DefaultLocale: p.DefaultLocale, EnabledLocales: []string{p.DefaultLocale}, MissingLocalePolicy: "hide", FallbackLocale: nullable.NewNullNullable[string](), AccessMode: "public", ThemePreset: template, IncludeNonKdocFiles: &includeNonKdoc}
	if template == "internal-knowledge" || template == "partner-portal" {
		d.AccessMode = "restricted"
	}
	id, version := newEntityID("site"), randomSecretToken()
	data, err := json.Marshal(d)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,draft,metadata_version) VALUES($1,$2,$3,$4,$5,$6,$7)", id, project, p.OrganizationId, owner, slug, data, version); err != nil {
		return nil, err
	}
	if defaultRT, hasDefaultRT, rtErr := loadActiveDefaultManagedRuntime(s.ctx, s.tx, p.OrganizationId); rtErr != nil {
		return nil, rtErr
	} else if hasDefaultRT {
		if dScheme, dHost, dBasePath, dErr := deriveManagedEntrypoint(defaultRT, slug); dErr == nil {
			if _, err = s.tx.Exec(s.ctx, `
				INSERT INTO site_entrypoints(
					id, site_id, runtime_id, kind, scheme, host, base_path,
					renderer_url, priority, verified, is_primary, state,
					verified_at, metadata_version
				) VALUES ($1, $2, $3, 'managed_default', $4, $5, $6, NULL, 0, true, true, 'active', clock_timestamp(), $7)`,
				newEntityID("ept"), id, defaultRT.dto.RuntimeId, dScheme, dHost, dBasePath, randomSecretToken()); err != nil {
				return nil, err
			}
		}
	}
	r, err := s.loadSite(id, p, false)
	if err != nil {
		return nil, err
	}
	response := &projectResponse{status: 201, body: r.site, etag: siteETag(r)}
	encoded, err := json.Marshal(r.site)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO site_create_requests(principal_id,project_id,request_key,fingerprint,site_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(principal_id,project_id,request_key) DO UPDATE SET fingerprint=excluded.fingerprint,site_id=excluded.site_id,response_body=excluded.response_body,response_etag=excluded.response_etag,completed_at=clock_timestamp()`, s.principal, project, key, fingerprint, id, encoded, response.etag)
	return response, err
}
func (s *projectSession) site(id, op string) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	write := op != "site-get"
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, write)
	if err != nil {
		return nil, err
	}
	if !write {
		return &projectResponse{status: 200, body: r.site, etag: siteETag(r)}, nil
	}
	if p.Authorization.Role != "administrator" && (op != "site-save" || r.site.OwnerUserId != s.principal) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || r.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject = s.siteCondition(siteETag(r)); reject != nil {
		return reject, nil
	}
	if op == "site-update" {
		if len(s.wire.body) != 1 {
			return invalid(""), nil
		}
		owner := field(s.wire.body, "ownerUserId")
		if reject, err = s.siteOwner(project, owner); reject != nil || err != nil {
			return reject, err
		}
		r.site.OwnerUserId = owner
		ownerName, err := s.resolveMemberDisplayName(p.OrganizationId, owner)
		if err != nil {
			return nil, err
		}
		r.site.OwnerDisplayName = nullable.NewNullableWithValue(ownerName)
	} else {
		d, reject, e := s.validateSiteDraft()
		if reject != nil || e != nil {
			return reject, e
		}
		r.site.Draft = d
	}
	r.version = randomSecretToken()
	data, err := json.Marshal(r.site.Draft)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, "UPDATE sites SET owner_user_id=$2,draft=$3,metadata_version=$4 WHERE id=$1", id, r.site.OwnerUserId, data, r.version)
	return &projectResponse{status: 200, body: r.site, etag: siteETag(r)}, err
}
func (s *projectSession) sitePins(project string, write bool) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	pins := coreapi.SitePins{ProjectId: project, SiteIds: []string{}}
	version := "empty"
	err = s.tx.QueryRow(s.ctx, "SELECT site_ids,metadata_version FROM project_site_pins WHERE project_id=$1", project).Scan(&pins.SiteIds, &version)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	tag := func() string {
		return `"` + etagFromJSON(version, struct {
			Pins coreapi.SitePins             `json:"pins"`
			Auth coreapi.AuthorizationContext `json:"auth"`
		}{pins, p.Authorization}) + `"`
	}
	if !write {
		return &projectResponse{status: 200, body: pins, etag: tag()}, nil
	}
	if reject = projectAdminGovernance(p); reject != nil {
		return reject, nil
	}
	if reject = s.siteCondition(tag()); reject != nil {
		return reject, nil
	}
	var ids []string
	raw, ok := s.wire.body["siteIds"]
	if len(s.wire.body) != 1 || !ok || json.Unmarshal(raw, &ids) != nil || ids == nil || len(ids) > 3 {
		return invalid("/siteIds"), nil
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if !idPattern.MatchString(id) || seen[id] {
			return invalid("/siteIds"), nil
		}
		seen[id] = true
		var exists bool
		if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM sites WHERE id=$1 AND project_id=$2)", id, project).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return invalid("/siteIds"), nil
		}
	}
	version = randomSecretToken()
	pins.SiteIds = ids
	_, err = s.tx.Exec(s.ctx, `INSERT INTO project_site_pins(project_id,site_ids,metadata_version) VALUES($1,$2,$3) ON CONFLICT(project_id) DO UPDATE SET site_ids=excluded.site_ids,metadata_version=excluded.metadata_version`, project, ids, version)
	return &projectResponse{status: 200, body: pins, etag: tag()}, err
}
func (s *projectSession) listSites(project string, q url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if v, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(v[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	rawQ := q.Get("q")
	if !utf8.ValidString(rawQ) || utf8.RuneCountInString(rawQ) > 160 || strings.ContainsRune(rawQ, 0) {
		return invalid("/q"), nil
	}
	keyword := strings.TrimSpace(rawQ)
	lifecycle := "all"
	if v, ok := q["lifecycle"]; ok {
		switch v[0] {
		case "active", "archived", "all":
			lifecycle = v[0]
		default:
			return invalid("/lifecycle"), nil
		}
	}
	summary := false
	if v, ok := q["summary"]; ok {
		switch v[0] {
		case "true":
			summary = true
		case "false":
			summary = false
		default:
			return invalid("/summary"), nil
		}
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("site-list",
		project,
		strconv.FormatBool(q.Has("q")), keyword,
		strconv.FormatBool(q.Has("lifecycle")), lifecycle,
		strconv.FormatBool(q.Has("summary")), strconv.FormatBool(summary),
	)
	afterID := ""
	if cursor, ok := q["cursor"]; ok {
		keys, cursorReject := s.decodeKeysetCursor(cursor[0], "site-list", project, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		afterID = keys[0]
	}
	whereSQL := ` WHERE project_id=$1
	  AND ($2='all' OR lifecycle::text=$2)
	  AND ($3='' OR strpos(lower(id),lower($3))>0 OR strpos(lower(slug),lower($3))>0 OR strpos(lower(COALESCE(draft->>'name','')),lower($3))>0)`
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM sites`+whereSQL, project, lifecycle, keyword).Scan(&total); err != nil {
		return nil, err
	}
	rows, e := s.tx.Query(s.ctx, selectSite+whereSQL+` AND ($4='' OR id COLLATE "C" > $4 COLLATE "C") ORDER BY id COLLATE "C" LIMIT $5 FOR SHARE`,
		project, lifecycle, keyword, afterID, limit+1)
	if e != nil {
		return nil, e
	}
	items := []coreapi.SiteListItem{}
	for rows.Next() {
		r, e := scanSite(rows, p)
		if e != nil {
			rows.Close()
			return nil, e
		}
		items = append(items, toSiteListItem(r.site, !summary))
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	result := coreapi.SiteList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("site-list", project, generation, limit, filterDigest, last.SiteId))
	}
	return &projectResponse{status: 200, body: result}, nil
}
