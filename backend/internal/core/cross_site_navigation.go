package core

// P3-T018 managed cross-site Reader navigation (ADR-049 D1–D6).
//
// The two managed operations live at the Site entrypoint root, not under the
// /api/v1 Core base: the Host header plus the registered managed prefix first
// establish the Site, and only then may any handle, target or content be
// consulted. The 303 follow response and the 200 arrival response never carry
// a target identity, title, route, count or credential; both are no-store and
// no-referrer. Target pages are fetched from the registered renderer of the
// exact target entrypoint, never from an author-provided URL.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	crossSiteManagedPrefix = "/_docfabric"
	crossSiteTicketTTL     = 60 * time.Second
	crossSiteUpstreamLimit = 16 << 20
)

type navigationEntrypoint struct {
	id, site, scheme, host, basePath, rendererURL string
}

type navigationResponse struct {
	status  int
	headers map[string]string
	body    []byte
	html    bool
}

func navigationFailure(status int) navigationResponse {
	code := map[int]string{401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND", 503: "SERVICE_UNAVAILABLE"}[status]
	if code == "" {
		status, code = 404, "NOT_FOUND"
	}
	body, _ := json.Marshal(map[string]string{"code": code, "traceId": newTraceID()})
	return navigationResponse{status: status, body: body, headers: map[string]string{
		"Content-Type": "application/problem+json",
	}}
}

// navigationDebug exposes a bounded operator diagnostic without putting any
// target detail into the response. It is opt-in so normal runs stay quiet.
func navigationDebug(stage string, err error) {
	if os.Getenv("DOCFABRIC_NAVIGATION_DEBUG") == "1" && err != nil {
		slog.Warn("cross-site navigation failure", "stage", stage, "error", err)
	}
}

func navigationRedirect(location string) navigationResponse {
	return navigationResponse{status: 303, headers: map[string]string{"Location": location}}
}

func navigationHTML(body []byte) navigationResponse {
	return navigationResponse{status: 200, body: body, html: true, headers: map[string]string{
		"Content-Type": "text/html; charset=utf-8",
	}}
}

func navigationHeaders(response navigationResponse) http.Header {
	header := http.Header{}
	header.Set("Cache-Control", "no-store")
	header.Set("Referrer-Policy", "no-referrer")
	header.Set("X-Content-Type-Options", "nosniff")
	for key, value := range response.headers {
		header.Set(key, value)
	}
	return header
}

// navigationRoute separates the managed suffix from a request path. The
// escaped path must equal the decoded path: encoded slashes, dots or handles
// can never select a different entrypoint or token.
func navigationRoute(entry navigationEntrypoint, request *http.Request) (string, string, bool) {
	if request.URL.RawQuery != "" || strings.Contains(request.URL.EscapedPath(), "%") {
		return "", "", false
	}
	base := entry.basePath + crossSiteManagedPrefix
	path := request.URL.Path
	for _, kind := range []string{"follow", "arrive"} {
		prefix := base + "/" + kind + "/"
		if !strings.HasPrefix(path, prefix) {
			continue
		}
		token := strings.TrimPrefix(path, prefix)
		if len(token) != 64 || strings.Contains(token, "/") || !isLowerHex(token) {
			return "", "", false
		}
		return kind, token, true
	}
	return "", "", false
}

func isLowerHex(value string) bool {
	for _, char := range value {
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return false
		}
	}
	return true
}

// resolveEntrypoint binds Host and managed prefix to exactly one registered
// Site. Unverified, revoked and unknown hosts share the same absence.
func (a *API) resolveEntrypoint(ctx context.Context, host string, request *http.Request) (*navigationEntrypoint, string, string, int, bool) {
	if a.db == nil {
		return nil, "", "", 0, false
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	rows, err := a.db.Query(ctx, `SELECT e.id,e.site_id,e.scheme,e.host,e.base_path,COALESCE(NULLIF(r.internal_url,''),NULLIF(e.renderer_url,''),'')
 FROM site_entrypoints e LEFT JOIN site_runtimes r ON r.id=e.runtime_id AND r.state='active'
 WHERE e.host=$1 AND e.state='active' AND e.verified ORDER BY length(e.base_path) DESC,e.is_primary DESC,e.priority DESC,e.id COLLATE "C"`, host)
	if err != nil {
		navigationDebug("entrypoint-query", err)
		return nil, "", "", 503, false
	}
	defer rows.Close()
	for rows.Next() {
		var entry navigationEntrypoint
		if err := rows.Scan(&entry.id, &entry.site, &entry.scheme, &entry.host, &entry.basePath, &entry.rendererURL); err != nil {
			navigationDebug("entrypoint-scan", err)
			return nil, "", "", 503, false
		}
		if kind, token, ok := navigationRoute(entry, request); ok {
			return &entry, kind, token, 0, true
		}
	}
	if err := rows.Err(); err != nil {
		navigationDebug("entrypoint-rows", err)
		return nil, "", "", 503, false
	}
	return nil, "", "", 0, false
}

// ServeCrossSiteNavigation is mounted at the server root for the two managed
// operations. A request outside those paths is not consumed.
func (a *API) ServeCrossSiteNavigation(w http.ResponseWriter, r *http.Request) bool {
	if !strings.Contains(r.URL.Path, crossSiteManagedPrefix+"/") {
		return false
	}
	entry, kind, token, status, ok := a.resolveEntrypoint(r.Context(), r.Host, r)
	if status == 503 {
		writeNavigation(w, navigationFailure(503))
		return true
	}
	if !ok || r.Method != http.MethodGet {
		writeNavigation(w, navigationFailure(404))
		return true
	}
	switch kind {
	case "follow":
		writeNavigation(w, a.followCrossSiteDocument(r, entry, token))
	case "arrive":
		writeNavigation(w, a.arriveCrossSiteDocument(r, entry, token))
	}
	return true
}

func writeNavigation(w http.ResponseWriter, response navigationResponse) {
	for key, values := range navigationHeaders(response) {
		for _, value := range values {
			w.Header().Add(key, value)
		}
	}
	w.WriteHeader(response.status)
	if len(response.body) > 0 {
		_, _ = w.Write(response.body)
	}
}

// sourceHead loads the exact serving source context. A deactivated Site, a
// missing head and an unknown Site are the same absence.
type servingHead struct {
	project, publication string
	mode                 string
	manifest             map[string]any
}

func (a *API) servingHead(ctx context.Context, site string) (*servingHead, error) {
	var project, serving string
	var publication *string
	var manifest []byte
	err := a.db.QueryRow(ctx, `SELECT s.project_id,s.serving_state,s.current_publication_id,p.manifest
 FROM sites s LEFT JOIN publications p ON p.id=s.current_publication_id AND p.site_id=s.id WHERE s.id=$1`, site).
		Scan(&project, &serving, &publication, &manifest)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if serving == "deactivated" || publication == nil || *publication == "" || len(manifest) == 0 {
		return nil, nil
	}
	var parsed map[string]any
	if json.Unmarshal(manifest, &parsed) != nil {
		return nil, nil
	}
	siteValue, _ := parsed["site"].(map[string]any)
	access, _ := siteValue["access"].(map[string]any)
	mode, _ := access["mode"].(string)
	if mode != "public" && mode != "restricted" {
		return nil, nil
	}
	return &servingHead{project: project, publication: *publication, mode: mode, manifest: parsed}, nil
}

// handleTarget is one frozen navigate decision from the current source Active.
type handleTarget struct {
	sourceKind, sourceID, requestLocale string
	revision                            int64
	targetSite, targetDocument          string
	targetBlock                         string
	targetAccess                        string
}

func (a *API) lookupHandle(ctx context.Context, publication, handle string) (*handleTarget, error) {
	var raw []byte
	err := a.db.QueryRow(ctx, `SELECT handles FROM publication_cross_site_candidates WHERE publication_id=$1`, publication).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var entries []map[string]any
	if err := json.Unmarshal(raw, &entries); err != nil {
		navigationDebug("handle-index", err)
		return nil, err
	}
	for _, entry := range entries {
		if entry["handle"] != handle {
			continue
		}
		target := &handleTarget{}
		target.sourceKind = stringValue(entry["sourceKind"])
		target.sourceID = stringValue(entry["sourceId"])
		target.requestLocale = stringValue(entry["requestLocale"])
		target.revision = int64(numberValue(entry["revision"]))
		target.targetSite = stringValue(entry["targetSiteId"])
		target.targetDocument = stringValue(entry["targetDocumentId"])
		target.targetBlock = stringValue(entry["targetBlockId"])
		target.targetAccess = stringValue(entry["targetAccess"])
		return target, nil
	}
	return nil, nil
}

func numberValue(value any) float64 {
	number, _ := value.(float64)
	return number
}

func (a *API) followCrossSiteDocument(r *http.Request, entry *navigationEntrypoint, handle string) navigationResponse {
	ctx := r.Context()
	source, err := a.servingHead(ctx, entry.site)
	if err != nil {
		return navigationFailure(503)
	}
	if source == nil {
		return navigationFailure(404)
	}
	authorizationRef := ""
	authorizationMethod := ""
	sourceUser := ""
	if source.mode == "restricted" {
		auth, reject, err := authenticateRequest(ctx, a.db, r)
		if err != nil {
			return navigationFailure(503)
		}
		if reject != nil || auth == nil {
			return navigationFailure(401)
		}
		if err = a.authorizeProjectPrincipal(ctx, source.project, auth); err != nil {
			if errors.Is(err, errPublicForbidden) {
				return navigationFailure(403)
			}
			navigationDebug("source-authorize", err)
			return navigationFailure(503)
		}
		method, value, ok := readerCredentialDigest(r)
		if !ok {
			return navigationFailure(401)
		}
		authorizationRef, authorizationMethod, sourceUser = value, method, auth.UserID
	}
	// Authorization happens before the handle lookup: an unauthorized source
	// request learns nothing about whether the handle exists.
	target, err := a.lookupHandle(ctx, source.publication, handle)
	if err != nil {
		navigationDebug("handle-lookup", err)
		return navigationFailure(503)
	}
	if target == nil || target.targetSite == entry.site {
		return navigationFailure(404)
	}
	targetHead, err := a.servingHead(ctx, target.targetSite)
	if err != nil {
		navigationDebug("target-head", err)
		return navigationFailure(503)
	}
	if targetHead == nil || targetHead.project != source.project {
		return navigationFailure(404)
	}
	route, _, present := targetReaderRoute(targetHead.manifest, target.targetDocument, target.requestLocale, target.targetBlock)
	if !present || route == "" {
		return navigationFailure(404)
	}
	// D2/D5: a public source never discloses a restricted target, even after
	// the target changed access mode after the snapshot was frozen.
	if source.mode == "public" && targetHead.mode == "restricted" {
		return navigationFailure(404)
	}
	var targetEntry navigationEntrypoint
	err = a.db.QueryRow(ctx, `SELECT e.id,e.site_id,e.scheme,e.host,e.base_path,COALESCE(NULLIF(r.internal_url,''),NULLIF(e.renderer_url,''),'')
 FROM site_entrypoints e LEFT JOIN site_runtimes r ON r.id=e.runtime_id AND r.state='active'
 WHERE e.site_id=$1 AND e.state='active' AND e.verified ORDER BY e.is_primary DESC,e.priority DESC,e.id COLLATE "C" LIMIT 1`, target.targetSite).
		Scan(&targetEntry.id, &targetEntry.site, &targetEntry.scheme, &targetEntry.host, &targetEntry.basePath, &targetEntry.rendererURL)
	if errors.Is(err, pgx.ErrNoRows) {
		return navigationFailure(404)
	}
	if err != nil {
		navigationDebug("target-entrypoint", err)
		return navigationFailure(503)
	}
	ticket := make([]byte, 32)
	if _, err = io.ReadFull(rand.Reader, ticket); err != nil {
		return navigationFailure(503)
	}
	rawTicket := hex.EncodeToString(ticket)
	var nullUser, nullRef, nullMethod any
	if sourceUser != "" {
		nullUser, nullRef, nullMethod = sourceUser, authorizationRef, authorizationMethod
	}
	var nullBlock any
	if target.targetBlock != "" {
		nullBlock = target.targetBlock
	}
	_, err = a.db.Exec(ctx, `INSERT INTO cross_site_handoffs
 (ticket_digest,project_id,source_site_id,source_publication_id,source_mode,source_handle,source_user_id,source_authorization_ref,source_authorization_method,target_site_id,target_entrypoint_id,target_document_id,target_block_id,target_request_locale,issued_at,expires_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now(),now()+$15::interval)`,
		digest(rawTicket), source.project, entry.site, source.publication, source.mode, handle,
		nullUser, nullRef, nullMethod, target.targetSite, targetEntry.id, target.targetDocument, nullBlock,
		target.requestLocale, fmt.Sprintf("%d seconds", int(crossSiteTicketTTL.Seconds())))
	if err != nil {
		navigationDebug("handoff-insert", err)
		return navigationFailure(503)
	}
	scheme := targetEntry.scheme
	if scheme == "" {
		scheme = "https"
	}
	location := scheme + "://" + targetEntry.host + targetEntry.basePath + crossSiteManagedPrefix + "/arrive/" + rawTicket
	return navigationRedirect(location)
}

// readerCredentialDigest hashes the exact source credential only for the
// server-side revocation recheck. The raw value never leaves this process.
func readerCredentialDigest(r *http.Request) (method, value string, ok bool) {
	if values := r.Header.Values("Authorization"); len(values) == 1 {
		parts := strings.Fields(values[0])
		if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") && len(parts[1]) >= 32 {
			return "bearer", digest(parts[1]), true
		}
		return "", "", false
	}
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil || len(cookie.Value) < 32 {
		return "", "", false
	}
	return "session", digest(cookie.Value), true
}

// authorizeProjectPrincipal applies the restricted Reader rule including the
// single-Organization scope of browser sessions and console tokens.
func (a *API) authorizeProjectPrincipal(ctx context.Context, project string, auth *authPrincipal) error {
	if err := a.authorizeProjectUser(ctx, project, auth.UserID); err != nil {
		return err
	}
	if auth.OrganizationScope == nil {
		return nil
	}
	var organization string
	if err := a.db.QueryRow(ctx, `SELECT organization_id FROM projects WHERE id=$1`, project).Scan(&organization); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errPublicForbidden
		}
		return err
	}
	if *auth.OrganizationScope != organization {
		return errPublicForbidden
	}
	return nil
}

// authorizeProjectUser applies the restricted Reader rule: live Organization
// membership plus an effective Project role. Organization scope is checked by
// the caller when a browser/console credential is involved.
func (a *API) authorizeProjectUser(ctx context.Context, project, user string) error {
	var organization string
	var member bool
	var role string
	err := a.db.QueryRow(ctx, `SELECT p.organization_id,
  EXISTS(SELECT 1 FROM organization_memberships m WHERE m.organization_id=p.organization_id AND m.user_id=$2),
  COALESCE(core_project_role($1,$2),'')
  FROM projects p WHERE p.id=$1`, project, user).Scan(&organization, &member, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		return errPublicForbidden
	}
	if err != nil {
		return err
	}
	if !member || role == "" {
		return errPublicForbidden
	}
	return nil
}

type handoffRecord struct {
	project, sourceSite, sourcePublication, sourceMode, sourceHandle string
	sourceUser, authorizationRef, authorizationMethod                string
	targetSite, targetEntrypoint, targetDocument, targetBlock        string
	targetLocale                                                     string
	claimed, valid                                                   bool
}

func (a *API) loadHandoff(ctx context.Context, ticket string) (*handoffRecord, error) {
	var record handoffRecord
	var user, ref, method, block *string
	err := a.db.QueryRow(ctx, `SELECT project_id,source_site_id,source_publication_id,source_mode,source_handle,source_user_id,source_authorization_ref,source_authorization_method,target_site_id,target_entrypoint_id,target_document_id,target_block_id,target_request_locale,
 consumed_at IS NOT NULL, clock_timestamp() >= issued_at AND clock_timestamp() < expires_at
 FROM cross_site_handoffs WHERE ticket_digest=$1`, digest(ticket)).
		Scan(&record.project, &record.sourceSite, &record.sourcePublication, &record.sourceMode, &record.sourceHandle,
			&user, &ref, &method, &record.targetSite, &record.targetEntrypoint, &record.targetDocument, &block,
			&record.targetLocale, &record.claimed, &record.valid)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	record.sourceUser = stringPointer(user)
	record.authorizationRef = stringPointer(ref)
	record.authorizationMethod = stringPointer(method)
	record.targetBlock = stringPointer(block)
	return &record, nil
}

func stringPointer(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func (a *API) arriveCrossSiteDocument(r *http.Request, entry *navigationEntrypoint, ticket string) navigationResponse {
	ctx := r.Context()
	record, err := a.loadHandoff(ctx, ticket)
	if err != nil {
		return navigationFailure(503)
	}
	if record == nil || record.claimed || !record.valid {
		return navigationFailure(404)
	}
	if record.targetEntrypoint != entry.id || record.targetSite != entry.site {
		return navigationFailure(404)
	}
	source, err := a.servingHead(ctx, record.sourceSite)
	if err != nil {
		return navigationFailure(503)
	}
	if source == nil || source.publication != record.sourcePublication || source.project != record.project || source.mode != record.sourceMode {
		return navigationFailure(404)
	}
	target, err := a.lookupHandle(ctx, source.publication, record.sourceHandle)
	if err != nil {
		return navigationFailure(503)
	}
	if target == nil || target.targetSite != record.targetSite || target.targetDocument != record.targetDocument || target.targetBlock != record.targetBlock {
		return navigationFailure(404)
	}
	if record.sourceMode == "restricted" {
		if err = a.recheckSourceAuthorization(ctx, record); err != nil {
			if errors.Is(err, errPublicForbidden) || errors.Is(err, errPublicUnauthenticated) {
				return navigationFailure(403)
			}
			return navigationFailure(503)
		}
	}
	targetHead, err := a.servingHead(ctx, record.targetSite)
	if err != nil {
		return navigationFailure(503)
	}
	if targetHead == nil || targetHead.project != record.project {
		return navigationFailure(404)
	}
	route, _, present := targetReaderRoute(targetHead.manifest, record.targetDocument, record.targetLocale, record.targetBlock)
	if !present || route == "" {
		return navigationFailure(404)
	}
	// D2/D5: a public source never discloses a target that became restricted
	// after the handoff was minted; it is the same absence, not a login hint.
	if record.sourceMode == "public" && targetHead.mode == "restricted" {
		return navigationFailure(404)
	}
	if targetHead.mode == "restricted" {
		auth, reject, err := authenticateRequest(ctx, a.db, r)
		if err != nil {
			return navigationFailure(503)
		}
		if reject != nil || auth == nil {
			return navigationFailure(401)
		}
		if err = a.authorizeProjectPrincipal(ctx, targetHead.project, auth); err != nil {
			if errors.Is(err, errPublicForbidden) {
				return navigationFailure(403)
			}
			return navigationFailure(503)
		}
	}
	body, status := a.fetchTargetPage(r, entry, route)
	if status != 200 {
		return navigationFailure(status)
	}
	// Single use is claimed only after the verified target page was fetched, so
	// an authorized transient upstream failure stays retryable with the same
	// ticket; a concurrent or repeated redemption loses the claim race.
	tag, err := a.db.Exec(ctx, `UPDATE cross_site_handoffs SET consumed_at=clock_timestamp() WHERE ticket_digest=$1 AND consumed_at IS NULL`, digest(ticket))
	if err != nil {
		return navigationFailure(503)
	}
	if tag.RowsAffected() != 1 {
		return navigationFailure(404)
	}
	body = rewriteTargetURL(body, entry.basePath+route, record.targetBlock)
	return navigationHTML(body)
}

func (a *API) recheckSourceAuthorization(ctx context.Context, record *handoffRecord) error {
	var user string
	var err error
	switch record.authorizationMethod {
	case "bearer":
		err = a.db.QueryRow(ctx, `SELECT c.user_id FROM identity_credentials c JOIN users u ON u.id=c.user_id
 WHERE c.token_hash=$1 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp() AND u.status='active'`, record.authorizationRef).Scan(&user)
	case "session":
		err = a.db.QueryRow(ctx, `SELECT s.user_id FROM auth_sessions s JOIN users u ON u.id=s.user_id
 WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND u.status='active'`, record.authorizationRef).Scan(&user)
	default:
		return errPublicForbidden
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return errPublicUnauthenticated
	}
	if err != nil {
		return err
	}
	if user != record.sourceUser {
		return errPublicForbidden
	}
	return a.authorizeProjectUser(ctx, record.project, user)
}

// fetchTargetPage requests the exact target route from the registered target
// renderer. The URL is assembled only from the registry value and the current
// verified Active route; the reader's target-domain credential is forwarded
// so the target renderer can independently authorize a restricted Site.
// targetPageURL builds the upstream reader URL for one verified arrival.
// `rendererURL` is a runtime/service root, while the reader route lives under
// the entrypoint mount prefix (`/s/{slug}` for managed default entrypoints).
// Legacy rows with an empty base path keep the original root-relative URL.
func targetPageURL(rendererURL, basePath, route string) (string, bool) {
	if !strings.HasPrefix(route, "/") || strings.HasPrefix(route, "//") || strings.ContainsAny(route, "?#") {
		return "", false
	}
	return strings.TrimSuffix(rendererURL, "/") + basePath + route, true
}

func (a *API) fetchTargetPage(r *http.Request, entry *navigationEntrypoint, route string) ([]byte, int) {
	upstream, validRoute := targetPageURL(entry.rendererURL, entry.basePath, route)
	if !validRoute {
		return nil, 404
	}
	request, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstream, nil)
	if err != nil {
		return nil, 503
	}
	request.Header.Set("Accept", "text/html")
	if cookie := r.Header.Get("Cookie"); cookie != "" {
		request.Header.Set("Cookie", cookie)
	}
	if authorization := r.Header.Get("Authorization"); authorization != "" {
		request.Header.Set("Authorization", authorization)
	}
	client := a.navigationClient
	if client == nil {
		client = &http.Client{
			Timeout: 10 * time.Second,
			// A target renderer redirect is never followed: the only permitted
			// destination is the server-derived route on the registered origin.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, 503
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		switch response.StatusCode {
		case http.StatusUnauthorized:
			return nil, 401
		case http.StatusForbidden:
			return nil, 403
		case http.StatusNotFound:
			return nil, 404
		default:
			return nil, 503
		}
	}
	if !strings.HasPrefix(strings.ToLower(response.Header.Get("Content-Type")), "text/html") {
		return nil, 503
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, crossSiteUpstreamLimit+1))
	if err != nil || len(body) > crossSiteUpstreamLimit {
		return nil, 503
	}
	return body, 200
}

// rewriteTargetURL keeps the browser address on the exact verified route after
// the handoff was consumed. The page itself is the target renderer's bytes; the
// injected statement contains only the server-derived route and block.
func rewriteTargetURL(body []byte, route, block string) []byte {
	target := route
	if block != "" {
		target += "#" + block
	}
	encoded, _ := json.Marshal(target)
	encoded = []byte(strings.ReplaceAll(string(encoded), "<", "\\u003c"))
	script := []byte("<script>(function(){try{history.replaceState(null,\"\"," + string(encoded) + ")}catch(e){}})();</script>")
	index := strings.LastIndex(strings.ToLower(string(body)), "</body>")
	if index < 0 {
		return append(body, script...)
	}
	out := make([]byte, 0, len(body)+len(script))
	out = append(out, body[:index]...)
	out = append(out, script...)
	out = append(out, body[index:]...)
	return out
}
