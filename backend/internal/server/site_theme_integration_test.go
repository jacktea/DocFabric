package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P3-T004: Site presentation theme as draft configuration. A closed set of
// eight color-token overrides is replaced under its own strong ETag, resolves
// against the fixed preset catalog with advisory contrast hints, never touches
// the Site draft or current Publication, and keeps the activation baseline
// explicitly null until publication snapshots exist.
func TestSiteThemeIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable PostgreSQL and HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	count := func(sql string) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	exec(`INSERT INTO organizations(id,name) VALUES('tho','Theme');
 INSERT INTO users(id,display_name) VALUES('thad','Admin'),('thown','Owner'),('thviewer','Viewer'),('theditor','Editor');
 INSERT INTO organization_memberships VALUES('tho','thad','administrator'),('tho','thown','viewer'),('tho','thviewer','viewer'),('tho','theditor','editor');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('thp','tho','Theme','en','th0'),('thp2','tho','Other','en','th0');
 INSERT INTO project_memberships VALUES('thp','thad','administrator'),('thp','thown','viewer'),('thp','thviewer','viewer'),('thp','theditor','editor'),('thp2','thad','administrator');`)
	tokens := map[string]string{}
	for _, user := range []string{"thad", "thown", "thviewer", "theditor"} {
		token := "theme-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer func() { server.Close() }()
	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var encoded []byte
		if body != nil {
			encoded, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(encoded))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			r.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		operation := ""
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/theme/resolution"):
			operation = "resolveSiteTheme"
		case strings.HasSuffix(route, "/theme"):
			operation = "getSiteTheme"
			if method == "PUT" {
				operation = "replaceSiteTheme"
			}
		case strings.HasSuffix(route, "/sites") && method == "POST":
			operation = "createSite"
		case strings.HasSuffix(route, "/draft") && method == "PUT":
			operation = "saveSiteDraft"
		}
		if operation != "" && response.StatusCode < 500 {
			h := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			if v := response.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: response.StatusCode, body: decoded, raw: raw, etag: response.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d %s got %d %s", status, code, r.status, r.raw)
		}
	}
	tag := func(r liveProjectResult) map[string]string { return map[string]string{"If-Match": r.etag} }
	keys := []string{"brandPrimary", "pageBackground", "bodyText", "bodyLink", "sidebarBackground", "mutedText", "borderDivider", "containerBackground"}
	overrides := func(values map[string]any) map[string]any {
		out := map[string]any{}
		for _, key := range keys {
			out[key] = nil
		}
		for key, value := range values {
			out[key] = value
		}
		return map[string]any{"overrides": out}
	}
	created := request("POST", "/projects/thp/sites", "thad", map[string]any{"name": "ThemeCenter", "template": "help-center", "ownerUserId": "thown"}, map[string]string{"Idempotency-Key": "theme-site-create-001"})
	want(created, 201, "")
	id := created.body["siteId"].(string)
	path := "/sites/" + id

	t.Run("admission_and_conditional_replacement", func(t *testing.T) {
		want(request("GET", path+"/theme", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", path+"/theme", "thviewer", nil, nil), 403, "FORBIDDEN")
		want(request("GET", path+"/theme", "theditor", nil, nil), 403, "FORBIDDEN")
		empty := request("GET", path+"/theme", "thown", nil, nil)
		want(empty, 200, "")
		initial := empty.body["overrides"].(map[string]any)
		if len(initial) != len(keys) {
			t.Fatal("new Site must start with the closed empty override set", initial)
		}
		for _, key := range keys {
			if value, ok := initial[key]; !ok || value != nil {
				t.Fatal("unset token must be an explicit null", key, initial)
			}
		}
		change := overrides(map[string]any{"brandPrimary": "#7C3AED", "mutedText": "#CBD5E1"})
		want(request("PUT", path+"/theme", "thviewer", change, tag(empty)), 403, "FORBIDDEN")
		want(request("PUT", path+"/theme", "theditor", change, tag(empty)), 403, "FORBIDDEN")
		want(request("PUT", path+"/theme", "thown", change, nil), 428, "PRECONDITION_REQUIRED")
		want(request("PUT", path+"/theme", "thown", change, map[string]string{"If-Match": "*"}), 400, "MALFORMED_REQUEST")
		want(request("GET", "/sites/missing/theme", "thad", nil, nil), 404, "NOT_FOUND")
		siteBefore := request("GET", path, "thown", nil, nil)
		want(siteBefore, 200, "")
		before := count("SELECT count(*) FROM core_change_audit WHERE project_id='thp'")
		replaced := request("PUT", path+"/theme", "thown", change, tag(empty))
		want(replaced, 200, "")
		if replaced.body["projectId"] != "thp" || replaced.etag == empty.etag {
			t.Fatal("replacement must echo the Site Project and rotate the ETag", replaced.body)
		}
		stored := replaced.body["overrides"].(map[string]any)
		if stored["brandPrimary"] != "#7C3AED" || stored["mutedText"] != "#CBD5E1" || stored["bodyLink"] != nil {
			t.Fatal("stored overrides differ from request", stored)
		}
		want(request("PUT", path+"/theme", "thown", change, tag(empty)), 412, "RESOURCE_CONFLICT")
		bad := map[string]string{
			"bad-hex-word":    `{"overrides":{"brandPrimary":"purple","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}}`,
			"bad-hex-short":   `{"overrides":{"brandPrimary":"#438","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}}`,
			"bad-hex-long":    `{"overrides":{"brandPrimary":"#4338CAA","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}}`,
			"css-injection":   `{"overrides":{"brandPrimary":"#4338CA;background:url(x)","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}}`,
			"unknown-token":   `{"overrides":{"brandPrimary":null,"pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null,"customCss":"body{}"}}`,
			"missing-token":   `{"overrides":{"brandPrimary":null,"pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null}}`,
			"non-string":      `{"overrides":{"brandPrimary":4338,"pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}}`,
			"array-overrides": `{"overrides":[]}`,
			"extra-member":    `{"overrides":{"brandPrimary":null,"pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null},"script":"alert(1)"}`,
		}
		for name, payload := range bad {
			if r := request("PUT", path+"/theme", "thown", json.RawMessage(payload), tag(replaced)); r.status != 422 || r.body["code"] != "VALIDATION_FAILED" {
				t.Fatalf("%s: want 422 got %d %s", name, r.status, r.raw)
			}
		}
		if count("SELECT count(*) FROM core_change_audit WHERE project_id='thp'") != before+1 {
			t.Fatal("rejected theme replacements emitted audit rows")
		}
		if count("SELECT count(*) FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id WHERE e.project_id='thp' AND e.payload->>'operation'='site-theme-replace' AND e.payload->'target'->>'kind'='site_theme'") != 1 {
			t.Fatal("theme replacement event not paired")
		}
		if count("SELECT count(*) FROM outbox_events WHERE project_id='thp' AND (payload::text LIKE '%ThemeCenter%' OR payload::text LIKE '%7C3AED%')") != 0 {
			t.Fatal("event leaked site or theme text")
		}
		siteAfter := request("GET", path, "thown", nil, nil)
		want(siteAfter, 200, "")
		if siteAfter.etag != siteBefore.etag || siteAfter.body["draft"].(map[string]any)["themePreset"] != "help-center" {
			t.Fatal("theme replacement must not touch the Site draft representation")
		}
		if count("SELECT count(*) FROM site_theme WHERE site_id='"+id+"'") != 1 {
			t.Fatal("theme replacement writes exactly one row")
		}
	})

	t.Run("resolution_preset_tokens_and_contrast", func(t *testing.T) {
		want(request("GET", path+"/theme/resolution", "thviewer", nil, nil), 403, "FORBIDDEN")
		want(request("GET", path+"/theme/resolution", "", nil, nil), 401, "UNAUTHENTICATED")
		r := request("GET", path+"/theme/resolution", "thown", nil, nil)
		want(r, 200, "")
		preset := r.body["preset"].(map[string]any)
		if preset["key"] != "help-center" || preset["recognized"] != true || preset["label"] != "Help Center" {
			t.Fatal("template-initialized preset must resolve from the catalog", preset)
		}
		presetTokens := preset["tokens"].(map[string]any)
		if presetTokens["brandPrimary"] != "#2563EB" || presetTokens["bodyLink"] != "#2563EB" || presetTokens["pageBackground"] != "#FFFFFF" {
			t.Fatal("help-center preset defaults must match WCAG AA lightTokens", presetTokens)
		}
		if preset["lightTokens"] == nil || preset["darkTokens"] == nil || preset["recommendedHomeMode"] != "portal" || preset["recommendedWidth"] != "standard" {
			t.Fatal("preset must expose dual-mode tokens and recommendations", preset)
		}
		effective := r.body["effectiveTokens"].(map[string]any)
		if effective["brandPrimary"] != "#7C3AED" || effective["bodyLink"] != "#7C3AED" {
			t.Fatal("unset bodyLink must follow the effective brand primary", effective)
		}
		if effective["mutedText"] != "#CBD5E1" || effective["bodyText"] != "#0F172A" || effective["sidebarBackground"] != "#F8FAFC" {
			t.Fatal("effective tokens merge overrides over preset defaults", effective)
		}
		dark := r.body["darkTokens"].(map[string]any)
		if dark["pageBackground"] != "#0B0F17" || dark["brandPrimary"] == nil {
			t.Fatal("darkTokens must resolve from template dark palette", dark)
		}
		checks := map[string]map[string]any{}
		for _, raw := range r.body["contrast"].([]any) {
			c := raw.(map[string]any)
			checks[c["foreground"].(string)+"/"+c["background"].(string)] = c
		}
		if len(checks) != 6 {
			t.Fatal("fixed six contrast pairs", r.body["contrast"])
		}
		expect := map[string][2]any{
			"bodyText/pageBackground":     {17.85, "ok"},
			"bodyLink/pageBackground":     {5.7, "ok"},
			"mutedText/pageBackground":    {1.48, "fail"},
			"brandPrimary/pageBackground": {5.7, "ok"},
			"bodyText/sidebarBackground":  {17.06, "ok"},
			"mutedText/sidebarBackground": {1.42, "fail"},
		}
		for pair, values := range expect {
			c := checks[pair]
			if c == nil || c["ratio"] != values[0] || c["level"] != values[1] {
				t.Fatalf("%s: want %v got %v", pair, values, c)
			}
		}
		if r.body["activePublicationId"] != nil || r.body["activeTokens"] != nil || r.body["activeAppearance"] != nil {
			t.Fatal("no activation baseline exists before publication snapshots", r.body)
		}
		// Contrast is advisory: a failing pair never blocks the draft save.
		current := request("GET", path+"/theme", "thown", nil, nil)
		want(current, 200, "")
		want(request("PUT", path+"/theme", "thown", overrides(map[string]any{"bodyText": "#FFFFFF"}), tag(current)), 200, "")
		r = request("GET", path+"/theme/resolution", "thown", nil, nil)
		want(r, 200, "")
		effective = r.body["effectiveTokens"].(map[string]any)
		if effective["bodyLink"] != "#2563EB" || effective["brandPrimary"] != "#2563EB" {
			t.Fatal("clearing the brand override restores the preset default and the follow rule", effective)
		}
		// An unrecognized preset key (the draft field is pattern-validated only)
		// is reported honestly and still resolves against the frozen baseline.
		site := request("GET", path, "thown", nil, nil)
		want(site, 200, "")
		draft := site.body["draft"].(map[string]any)
		draft["themePreset"] = "custom-brand-kit"
		want(request("PUT", path+"/draft", "thown", draft, tag(site)), 200, "")
		r = request("GET", path+"/theme/resolution", "thown", nil, nil)
		want(r, 200, "")
		preset = r.body["preset"].(map[string]any)
		if preset["key"] != "custom-brand-kit" || preset["recognized"] != false || preset["label"] != "custom-brand-kit" {
			t.Fatal("unknown preset must be reported, not invented", preset)
		}
		if r.body["effectiveTokens"].(map[string]any)["pageBackground"] != "#FFFFFF" {
			t.Fatal("unknown preset still resolves against the baseline", r.body["effectiveTokens"])
		}
	})

	t.Run("theme_is_draft_only_and_survives_project_archive_reads", func(t *testing.T) {
		current := request("GET", path+"/theme", "thown", nil, nil)
		want(current, 200, "")
		exec("UPDATE sites SET current_publication_id='publication-fixed' WHERE id=$1", id)
		var draftBefore string
		if e := pool.QueryRow(ctx, "SELECT draft::text||'|'||metadata_version FROM sites WHERE id=$1", id).Scan(&draftBefore); e != nil {
			t.Fatal(e)
		}
		r := request("PUT", path+"/theme", "thown", overrides(map[string]any{"containerBackground": "#EEF2FF"}), tag(current))
		want(r, 200, "")
		site := request("GET", path, "thown", nil, nil)
		if site.body["currentPublicationId"] != "publication-fixed" {
			t.Fatal("theme replacement changed the current Publication")
		}
		resolution := request("GET", path+"/theme/resolution", "thown", nil, nil)
		want(resolution, 200, "")
		if resolution.body["activePublicationId"] != "publication-fixed" || resolution.body["activeTokens"] != nil {
			t.Fatal("resolution mirrors the pointer but has no snapshot baseline yet", resolution.body)
		}
		var draftAfter string
		if e := pool.QueryRow(ctx, "SELECT draft::text||'|'||metadata_version FROM sites WHERE id=$1", id).Scan(&draftAfter); e != nil {
			t.Fatal(e)
		}
		if draftAfter != draftBefore {
			t.Fatal("theme replacement mutated the Site draft row")
		}
		exec("UPDATE projects SET lifecycle='archived' WHERE id='thp'")
		want(request("PUT", path+"/theme", "thown", overrides(nil), tag(r)), 409, "ARCHIVED")
		want(request("GET", path+"/theme", "thown", nil, nil), 200, "")
		want(request("GET", path+"/theme/resolution", "thown", nil, nil), 200, "")
	})
}
