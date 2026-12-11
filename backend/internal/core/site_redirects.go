package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const (
	opSiteRedirectList   = "site-redirect-list"
	opSiteRedirectCreate = "site-redirect-create"
	opSiteRedirectUpdate = "site-redirect-update"
	opSiteRedirectDelete = "site-redirect-delete"

	siteRedirectEventType = "site.redirect.v1"

	maxSiteRedirectsPerSite   = 500
	maxSiteRedirectCycleDepth = 500
	maxSiteRedirectSourceLen  = 512
	maxSiteRedirectTargetLen  = 1024
	maxSiteRedirectNoteLen    = 200
	maxSiteRedirectQueryLen   = 200
)

var reservedRedirectExactPaths = map[string]bool{
	"/":                  true,
	"/search":            true,
	"/search-index.json": true,
	"/robots.txt":        true,
	"/sitemap.xml":       true,
	"/llms.txt":          true,
	"/llms-full.txt":     true,
}

var reservedRedirectPrefixes = []string{
	"/_auth",
	"/_gateway",
	"/_pub",
	"/_internal",
	"/_healthz",
	"/_docfabric",
	"/_mcp",
	"/.well-known",
}

type siteRedirectRow struct {
	id         string
	siteID     string
	projectID  string
	sourcePath string
	targetPath string
	statusCode int
	note       string
	version    string
	createdAt  time.Time
	updatedAt  time.Time
}

type siteRedirectCursor struct {
	UpdatedAt time.Time `json:"u"`
	ID        string    `json:"id"`
	SiteID    string    `json:"s"`
	Principal string    `json:"p"`
	Limit     int       `json:"l"`
	Q         string    `json:"q"`
	PermGen   int64     `json:"g"`
}

func encodeSiteRedirectCursor(c siteRedirectCursor) string {
	raw, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeSiteRedirectCursor(token string) (siteRedirectCursor, bool) {
	var c siteRedirectCursor
	if token == "" || len(token) > 2048 {
		return c, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return c, false
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		return c, false
	}
	if c.ID == "" || c.SiteID == "" || c.Principal == "" || c.Limit < 1 || c.Limit > 100 || c.UpdatedAt.IsZero() {
		return c, false
	}
	return c, true
}

func siteRedirectETag(siteID, redirectID, version string) string {
	return `"` + digest("site-redirect:"+siteID+":"+redirectID+":"+version) + `"`
}

func toSiteRedirectDTO(row siteRedirectRow) coreapi.SiteRedirect {
	return coreapi.SiteRedirect{
		RedirectId: row.id,
		SiteId:     row.siteID,
		ProjectId:  row.projectID,
		SourcePath: row.sourcePath,
		TargetPath: row.targetPath,
		StatusCode: coreapi.SiteRedirectStatusCode(row.statusCode),
		Note:       row.note,
		Etag:       siteRedirectETag(row.siteID, row.id, row.version),
		CreatedAt:  row.createdAt.UTC(),
		UpdatedAt:  row.updatedAt.UTC(),
	}
}

func isValidSiteRedirectStatusCode(code int) bool {
	return code == 301 || code == 302 || code == 307 || code == 308
}

func hasReservedRedirectPrefix(lower string) bool {
	for _, prefix := range reservedRedirectPrefixes {
		if lower == prefix || strings.HasPrefix(lower, prefix+"/") {
			return true
		}
	}
	return false
}

// normalizeRedirectSourcePath trims outer whitespace, strips a single trailing
// slash on non-root paths, and rejects relative traversal, query/fragment/
// backslash characters, and reserved runtime/SEO/AI paths.
func normalizeRedirectSourcePath(raw string) (string, bool) {
	p := strings.TrimSpace(raw)
	if p == "" || !utf8.ValidString(p) || p[0] != '/' {
		return "", false
	}
	if strings.ContainsAny(p, "?#\\") || strings.Contains(p, "//") || strings.Contains(p, "..") {
		return "", false
	}
	for _, r := range p {
		if r <= 0x20 || r == 0x7f {
			return "", false
		}
	}
	if len(p) > 1 && strings.HasSuffix(p, "/") {
		p = p[:len(p)-1]
	}
	rc := utf8.RuneCountInString(p)
	if rc < 2 || rc > maxSiteRedirectSourceLen {
		return "", false
	}
	for _, seg := range strings.Split(p[1:], "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", false
		}
	}
	lower := strings.ToLower(p)
	if reservedRedirectExactPaths[lower] || strings.HasSuffix(lower, ".md") || hasReservedRedirectPrefix(lower) {
		return "", false
	}
	return p, true
}

// normalizeRedirectTargetPath validates either a normalized in-site path
// (starting with `/` and not `//`, optional `?`/`#` suffix) or an absolute
// `http://`/`https://` URL with a non-empty host.
func normalizeRedirectTargetPath(raw string) (string, bool) {
	t := strings.TrimSpace(raw)
	if t == "" || !utf8.ValidString(t) || utf8.RuneCountInString(t) > maxSiteRedirectTargetLen {
		return "", false
	}
	for _, r := range t {
		if r <= 0x20 || r == 0x7f {
			return "", false
		}
	}
	if strings.HasPrefix(t, "//") {
		return "", false
	}
	if strings.HasPrefix(t, "/") {
		pathPart := t
		suffix := ""
		if idx := strings.IndexAny(t, "?#"); idx >= 0 {
			pathPart = t[:idx]
			suffix = t[idx:]
		}
		if strings.Contains(pathPart, "\\") || strings.Contains(pathPart, "//") || strings.Contains(pathPart, "..") {
			return "", false
		}
		if len(pathPart) > 1 && strings.HasSuffix(pathPart, "/") {
			pathPart = pathPart[:len(pathPart)-1]
		}
		if pathPart != "/" {
			for _, seg := range strings.Split(pathPart[1:], "/") {
				if seg == "" || seg == "." || seg == ".." {
					return "", false
				}
			}
		}
		joined := pathPart + suffix
		if utf8.RuneCountInString(joined) > maxSiteRedirectTargetLen {
			return "", false
		}
		return joined, true
	}

	lower := strings.ToLower(t)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return "", false
	}
	authorityAndPath := t
	if idx := strings.IndexAny(t, "?#"); idx >= 0 {
		authorityAndPath = t[:idx]
	}
	if strings.Contains(authorityAndPath, "\\") {
		return "", false
	}
	parsed, err := url.Parse(t)
	if err != nil || parsed.Host == "" || parsed.Hostname() == "" {
		return "", false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	return t, true
}

func extractInSiteRedirectTarget(target string) (string, bool) {
	if !strings.HasPrefix(target, "/") {
		return "", false
	}
	pathOnly := target
	if idx := strings.IndexAny(pathOnly, "?#"); idx >= 0 {
		pathOnly = pathOnly[:idx]
	}
	if len(pathOnly) > 1 && strings.HasSuffix(pathOnly, "/") {
		pathOnly = pathOnly[:len(pathOnly)-1]
	}
	return pathOnly, true
}

func detectSiteRedirectCycle(sourcePath, targetPath string, edges map[string]string) bool {
	visited := make(map[string]bool)
	cur := targetPath
	for hop := 0; hop <= maxSiteRedirectCycleDepth; hop++ {
		nextSource, ok := extractInSiteRedirectTarget(cur)
		if !ok {
			return false
		}
		if nextSource == sourcePath || visited[nextSource] {
			return true
		}
		visited[nextSource] = true
		nextTarget, exists := edges[nextSource]
		if !exists {
			return false
		}
		cur = nextTarget
	}
	return true
}

func siteRedirectCycleProblem() *projectResponse {
	p := problem("SITE_REDIRECT_CYCLE")
	p.body.(map[string]any)["errors"] = []map[string]string{
		{"pointer": "/targetPath", "code": "inconsistent"},
	}
	return p
}

// ListSiteRedirects implements StrictServerInterface for listing real-time
// path redirect rules on a Site.
func (a *API) ListSiteRedirects(ctx context.Context, r coreapi.ListSiteRedirectsRequestObject) (coreapi.ListSiteRedirectsResponseObject, error) {
	return a.projectOperation(ctx, opSiteRedirectList, r.SiteId, nil)
}

// CreateSiteRedirect implements StrictServerInterface for creating a
// real-time path redirect rule on a Site.
func (a *API) CreateSiteRedirect(ctx context.Context, r coreapi.CreateSiteRedirectRequestObject) (coreapi.CreateSiteRedirectResponseObject, error) {
	return a.projectOperation(ctx, opSiteRedirectCreate, r.SiteId, nil)
}

// UpdateSiteRedirect implements StrictServerInterface for updating a
// real-time path redirect rule on a Site.
func (a *API) UpdateSiteRedirect(ctx context.Context, r coreapi.UpdateSiteRedirectRequestObject) (coreapi.UpdateSiteRedirectResponseObject, error) {
	return a.projectOperation(ctx, opSiteRedirectUpdate, r.SiteId, r.RedirectId)
}

// DeleteSiteRedirect implements StrictServerInterface for deleting a
// real-time path redirect rule on a Site.
func (a *API) DeleteSiteRedirect(ctx context.Context, r coreapi.DeleteSiteRedirectRequestObject) (coreapi.DeleteSiteRedirectResponseObject, error) {
	return a.projectOperation(ctx, opSiteRedirectDelete, r.SiteId, r.RedirectId)
}

func (s *projectSession) listSiteRedirects(siteID string, q url.Values) (*projectResponse, error) {
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, err := s.loadSite(siteID, p, false); err != nil {
		return nil, err
	}

	limit := 50
	if rawLimit, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(rawLimit[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	filterQ := ""
	if rawQ, ok := q["q"]; ok {
		filterQ = strings.TrimSpace(rawQ[0])
		if !utf8.ValidString(rawQ[0]) || utf8.RuneCountInString(rawQ[0]) > maxSiteRedirectQueryLen {
			return invalid("/q"), nil
		}
	}

	var permGen int64
	if err := s.tx.QueryRow(s.ctx, `SELECT permission_generation FROM organizations WHERE id = $1`, p.OrganizationId).Scan(&permGen); err != nil {
		return nil, err
	}

	var afterUpdatedAt *time.Time
	var afterID string
	if rawCursor, ok := q["cursor"]; ok {
		tok, valid := decodeSiteRedirectCursor(rawCursor[0])
		if !valid || tok.SiteID != siteID || tok.Principal != s.principal ||
			tok.Limit != limit || tok.Q != filterQ || tok.PermGen != permGen {
			return problem("INVALID_CURSOR"), nil
		}
		ts := tok.UpdatedAt
		afterUpdatedAt = &ts
		afterID = tok.ID
	}

	var total int
	if err := s.tx.QueryRow(s.ctx, `
		SELECT count(*)
		FROM site_redirects
		WHERE site_id = $1
		  AND ($2::text = '' OR strpos(lower(source_path), lower($2)) > 0 OR strpos(lower(target_path), lower($2)) > 0)`,
		siteID, filterQ).Scan(&total); err != nil {
		return nil, err
	}

	rows, err := s.tx.Query(s.ctx, `
		SELECT id, site_id, source_path, target_path, status_code, note, metadata_version, created_at, updated_at
		FROM site_redirects
		WHERE site_id = $1
		  AND ($2::text = '' OR strpos(lower(source_path), lower($2)) > 0 OR strpos(lower(target_path), lower($2)) > 0)
		  AND ($3::timestamptz IS NULL OR updated_at < $3::timestamptz OR (updated_at = $3::timestamptz AND id COLLATE "C" > $4::text))
		ORDER BY updated_at DESC, id COLLATE "C" ASC
		LIMIT $5`,
		siteID, filterQ, afterUpdatedAt, afterID, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]coreapi.SiteRedirect, 0)
	var last siteRedirectRow
	for rows.Next() {
		var row siteRedirectRow
		if err := rows.Scan(
			&row.id, &row.siteID,
			&row.sourcePath, &row.targetPath, &row.statusCode,
			&row.note, &row.version, &row.createdAt, &row.updatedAt,
		); err != nil {
			return nil, err
		}
		row.projectID = project
		last = row
		items = append(items, toSiteRedirectDTO(row))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	nextCursor := nullable.NewNullNullable[coreapi.CursorToken]()
	if len(items) > limit {
		items = items[:limit]
		last = siteRedirectRow{
			id:        items[limit-1].RedirectId,
			updatedAt: items[limit-1].UpdatedAt,
		}
		nextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(encodeSiteRedirectCursor(siteRedirectCursor{
			UpdatedAt: last.updatedAt.UTC(),
			ID:        last.id,
			SiteID:    siteID,
			Principal: s.principal,
			Limit:     limit,
			Q:         filterQ,
			PermGen:   permGen,
		})))
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.SiteRedirectList{
			SiteId:     siteID,
			ProjectId:  project,
			Total:      total,
			Items:      items,
			NextCursor: nextCursor,
		},
	}, nil
}

type createSiteRedirectInput struct {
	sourcePath string
	targetPath string
	statusCode int
	note       string
}

func validateCreateSiteRedirectBody(body map[string]json.RawMessage) (createSiteRedirectInput, *projectResponse) {
	var out createSiteRedirectInput
	allowed := map[string]bool{
		"sourcePath": true,
		"targetPath": true,
		"statusCode": true,
		"note":       true,
	}
	for k := range body {
		if !allowed[k] {
			return out, invalid("")
		}
	}
	rawSource, ok := decodeStrictJSONString(body["sourcePath"])
	if !ok {
		return out, invalid("/sourcePath")
	}
	if out.sourcePath, ok = normalizeRedirectSourcePath(rawSource); !ok {
		return out, invalid("/sourcePath")
	}
	rawTarget, ok := decodeStrictJSONString(body["targetPath"])
	if !ok {
		return out, invalid("/targetPath")
	}
	if out.targetPath, ok = normalizeRedirectTargetPath(rawTarget); !ok {
		return out, invalid("/targetPath")
	}
	out.statusCode = 301
	if rawStatus, exists := body["statusCode"]; exists {
		code, ok := decodeStrictJSONInt(rawStatus)
		if !ok || !isValidSiteRedirectStatusCode(code) {
			return out, invalid("/statusCode")
		}
		out.statusCode = code
	}
	out.note = ""
	if rawNote, exists := body["note"]; exists {
		note, ok := decodeStrictJSONString(rawNote)
		if !ok || !utf8.ValidString(note) || utf8.RuneCountInString(note) > maxSiteRedirectNoteLen {
			return out, invalid("/note")
		}
		out.note = note
	}
	return out, nil
}

func (s *projectSession) loadSiteRedirectEdges(siteID, excludeRedirectID string) (int, map[string]string, error) {
	rows, err := s.tx.Query(s.ctx, `SELECT id, source_path, target_path FROM site_redirects WHERE site_id = $1`, siteID)
	if err != nil {
		return 0, nil, err
	}
	defer rows.Close()

	count := 0
	edges := make(map[string]string)
	for rows.Next() {
		var id, src, tgt string
		if err := rows.Scan(&id, &src, &tgt); err != nil {
			return 0, nil, err
		}
		count++
		if id != excludeRedirectID {
			edges[src] = tgt
		}
	}
	if err := rows.Err(); err != nil {
		return 0, nil, err
	}
	return count, edges, nil
}

func (s *projectSession) findRedirectIdempotencyReplay(projectID, siteID, idempotencyKey, fingerprint string) (*projectResponse, error) {
	var storedFingerprint string
	var storedBody []byte
	err := s.tx.QueryRow(s.ctx, `
		SELECT payload->>'requestFingerprint', payload->'responseBody'
		FROM outbox_events
		WHERE project_id = $1
		  AND event_type = $2
		  AND payload->>'siteId' = $3
		  AND payload->>'actorId' = $4
		  AND payload->>'operation' = $5
		  AND payload->>'idempotencyKey' = $6
		  AND occurred_at > clock_timestamp() - interval '24 hours'
		ORDER BY occurred_at DESC
		LIMIT 1`,
		projectID, siteRedirectEventType, siteID, s.principal, opSiteRedirectCreate, idempotencyKey,
	).Scan(&storedFingerprint, &storedBody)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if storedFingerprint != fingerprint {
		return problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	var replayed coreapi.SiteRedirect
	if err := json.Unmarshal(storedBody, &replayed); err != nil {
		return nil, err
	}
	return &projectResponse{
		status: http.StatusCreated,
		body:   replayed,
		etag:   replayed.Etag,
	}, nil
}

func (s *projectSession) recordSiteRedirectAuditEvent(projectID, siteID, redirectID, operation, idempotencyKey, fingerprint string, body any, occurredAt time.Time) error {
	eventID := newEntityID("evt")
	payloadMap := map[string]any{
		"id":         eventID,
		"eventType":  siteRedirectEventType,
		"projectId":  projectID,
		"siteId":     siteID,
		"redirectId": redirectID,
		"actorId":    s.principal,
		"operation":  operation,
	}
	if idempotencyKey != "" {
		payloadMap["idempotencyKey"] = idempotencyKey
		payloadMap["requestFingerprint"] = fingerprint
	}
	if body != nil {
		payloadMap["responseBody"] = body
	}
	payload, err := json.Marshal(payloadMap)
	if err != nil {
		return err
	}
	// Pre-mark processed_at so Worker outbox never claims it and core_change_audit
	// stays strictly aligned with the closed core.change.v1 kind set.
	_, err = s.tx.Exec(s.ctx, `
		INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at, processed_at)
		VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
		eventID, projectID, siteRedirectEventType, redirectID, string(payload), occurredAt)
	return err
}

func (s *projectSession) createSiteRedirect(siteID string) (*projectResponse, error) {
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	in, reject := validateCreateSiteRedirectBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	if replay, err := s.findRedirectIdempotencyReplay(project, siteID, idempotency, fingerprint); replay != nil || err != nil {
		return replay, err
	}

	totalCount, edges, err := s.loadSiteRedirectEdges(siteID, "")
	if err != nil {
		return nil, err
	}
	if totalCount >= maxSiteRedirectsPerSite {
		return problem("SITE_REDIRECT_LIMIT_EXCEEDED"), nil
	}
	if _, exists := edges[in.sourcePath]; exists {
		return problem("SITE_REDIRECT_CONFLICT"), nil
	}
	if detectSiteRedirectCycle(in.sourcePath, in.targetPath, edges) {
		return siteRedirectCycleProblem(), nil
	}

	redirectID := newEntityID("red")
	version := randomSecretToken()
	var createdAt, updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		INSERT INTO site_redirects (
			id, site_id, source_path, target_path, status_code, note,
			metadata_version, created_by_user_id, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(), clock_timestamp())
		RETURNING created_at, updated_at`,
		redirectID, siteID, in.sourcePath, in.targetPath, in.statusCode, in.note,
		version, s.principal,
	).Scan(&createdAt, &updatedAt)
	if err != nil {
		if isUniqueViolation(err) {
			return problem("SITE_REDIRECT_CONFLICT"), nil
		}
		return nil, err
	}

	row := siteRedirectRow{
		id:         redirectID,
		siteID:     siteID,
		projectID:  project,
		sourcePath: in.sourcePath,
		targetPath: in.targetPath,
		statusCode: in.statusCode,
		note:       in.note,
		version:    version,
		createdAt:  createdAt,
		updatedAt:  updatedAt,
	}
	dto := toSiteRedirectDTO(row)
	if err := s.recordSiteRedirectAuditEvent(project, siteID, redirectID, opSiteRedirectCreate, idempotency, fingerprint, dto, dto.CreatedAt); err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(siteID, "redirect_updated")
	return &projectResponse{
		status: http.StatusCreated,
		body:   dto,
		etag:   dto.Etag,
	}, nil
}

func (s *projectSession) loadSiteRedirectForUpdate(siteID, redirectID string) (siteRedirectRow, *projectResponse, error) {
	var row siteRedirectRow
	err := s.tx.QueryRow(s.ctx, `
		SELECT id, site_id, source_path, target_path, status_code, note, metadata_version, created_at, updated_at
		FROM site_redirects
		WHERE id = $1 AND site_id = $2
		FOR UPDATE`,
		redirectID, siteID,
	).Scan(
		&row.id, &row.siteID, &row.sourcePath, &row.targetPath,
		&row.statusCode, &row.note, &row.version, &row.createdAt, &row.updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, nil, err
	}
	return row, nil, nil
}

func (s *projectSession) updateSiteRedirect(siteID, redirectID string) (*projectResponse, error) {
	if !idPattern.MatchString(redirectID) {
		return invalid("/redirectId"), nil
	}
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	existing, reject, err := s.loadSiteRedirectForUpdate(siteID, redirectID)
	if reject != nil || err != nil {
		return reject, err
	}
	existing.projectID = project
	if reject = s.siteCondition(siteRedirectETag(siteID, redirectID, existing.version)); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	allowed := map[string]bool{
		"sourcePath": true,
		"targetPath": true,
		"statusCode": true,
		"note":       true,
	}
	for k := range body {
		if !allowed[k] {
			return invalid(""), nil
		}
	}

	newSource := existing.sourcePath
	if raw, exists := body["sourcePath"]; exists {
		sVal, ok := decodeStrictJSONString(raw)
		if !ok {
			return invalid("/sourcePath"), nil
		}
		if newSource, ok = normalizeRedirectSourcePath(sVal); !ok {
			return invalid("/sourcePath"), nil
		}
	}
	newTarget := existing.targetPath
	if raw, exists := body["targetPath"]; exists {
		tVal, ok := decodeStrictJSONString(raw)
		if !ok {
			return invalid("/targetPath"), nil
		}
		if newTarget, ok = normalizeRedirectTargetPath(tVal); !ok {
			return invalid("/targetPath"), nil
		}
	}
	newStatus := existing.statusCode
	if raw, exists := body["statusCode"]; exists {
		cVal, ok := decodeStrictJSONInt(raw)
		if !ok || !isValidSiteRedirectStatusCode(cVal) {
			return invalid("/statusCode"), nil
		}
		newStatus = cVal
	}
	newNote := existing.note
	if raw, exists := body["note"]; exists {
		nVal, ok := decodeStrictJSONString(raw)
		if !ok || !utf8.ValidString(nVal) || utf8.RuneCountInString(nVal) > maxSiteRedirectNoteLen {
			return invalid("/note"), nil
		}
		newNote = nVal
	}

	_, edges, err := s.loadSiteRedirectEdges(siteID, redirectID)
	if err != nil {
		return nil, err
	}
	if _, conflict := edges[newSource]; conflict {
		return problem("SITE_REDIRECT_CONFLICT"), nil
	}
	if detectSiteRedirectCycle(newSource, newTarget, edges) {
		return siteRedirectCycleProblem(), nil
	}

	newVersion := randomSecretToken()
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		UPDATE site_redirects
		SET source_path = $3,
		    target_path = $4,
		    status_code = $5,
		    note = $6,
		    metadata_version = $7,
		    updated_at = clock_timestamp()
		WHERE id = $1 AND site_id = $2
		RETURNING updated_at`,
		redirectID, siteID, newSource, newTarget, newStatus, newNote, newVersion,
	).Scan(&updatedAt)
	if err != nil {
		if isUniqueViolation(err) {
			return problem("SITE_REDIRECT_CONFLICT"), nil
		}
		return nil, err
	}

	row := siteRedirectRow{
		id:         redirectID,
		siteID:     siteID,
		projectID:  project,
		sourcePath: newSource,
		targetPath: newTarget,
		statusCode: newStatus,
		note:       newNote,
		version:    newVersion,
		createdAt:  existing.createdAt,
		updatedAt:  updatedAt,
	}
	dto := toSiteRedirectDTO(row)
	if err := s.recordSiteRedirectAuditEvent(project, siteID, redirectID, opSiteRedirectUpdate, "", "", dto, dto.UpdatedAt); err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(siteID, "redirect_updated")
	return &projectResponse{
		status: http.StatusOK,
		body:   dto,
		etag:   dto.Etag,
	}, nil
}

func (s *projectSession) deleteSiteRedirect(siteID, redirectID string) (*projectResponse, error) {
	if !idPattern.MatchString(redirectID) {
		return invalid("/redirectId"), nil
	}
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	existing, reject, err := s.loadSiteRedirectForUpdate(siteID, redirectID)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = s.siteCondition(siteRedirectETag(siteID, redirectID, existing.version)); reject != nil {
		return reject, nil
	}

	if _, err := s.tx.Exec(s.ctx, `DELETE FROM site_redirects WHERE id = $1 AND site_id = $2`, redirectID, siteID); err != nil {
		return nil, err
	}
	var deletedAt time.Time
	if err := s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&deletedAt); err != nil {
		return nil, err
	}
	if err := s.recordSiteRedirectAuditEvent(project, siteID, redirectID, opSiteRedirectDelete, "", "", map[string]any{
		"redirectId": redirectID,
		"sourcePath": existing.sourcePath,
		"targetPath": existing.targetPath,
		"statusCode": existing.statusCode,
	}, deletedAt.UTC()); err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(siteID, "redirect_updated")
	return &projectResponse{status: http.StatusNoContent}, nil
}
