package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/password"
)

func TestOrganizationProfileIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["application_name"] = "p7-t010-profile"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var result string
		if err := pool.QueryRow(ctx, sql, args...).Scan(&result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	const adminPassword = "organization-profile administrator test passphrase"
	hash, err := password.Hash(adminPassword)
	if err != nil {
		t.Fatal(err)
	}
	exec("INSERT INTO organizations(id,name) VALUES('op-a','Profile Original'),('op-b','Foreign')")
	exec(`INSERT INTO users(id,display_name,email,password_hash) VALUES('op-admin','Admin','profile-admin@example.test',$1)`, hash)
	exec(`INSERT INTO users(id,display_name) VALUES('op-project','Project Administrator'),('op-editor','Editor'),('op-reviewer','Reviewer'),('op-oidc','OIDC'),('op-revoked','Revocable'),('op-outside','No Admission');
 INSERT INTO organization_memberships VALUES
 ('op-a','op-admin','administrator'),('op-a','op-revoked','administrator'),('op-a','op-project','viewer'),
 ('op-a','op-editor','editor'),('op-a','op-reviewer','reviewer'),('op-a','op-oidc','viewer'),('op-b','op-admin','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('op-project','op-a','Project','en','project-v1');
 INSERT INTO project_memberships VALUES('op-project','op-project','administrator');
 INSERT INTO organization_identity_providers
 (id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version)
 VALUES('op-idp','op-a','https://identity.example.test','client','v1.abc.def',
 'https://core.example.test/api/v1/auth/oidc/callback',ARRAY['https://console.example.test/'],true,'v1');`)
	tokenHash := func(token string) string {
		sum := sha256.Sum256([]byte(token))
		return hex.EncodeToString(sum[:])
	}
	credentials := map[string]string{
		"op-admin":    "Bearer profile-token-admin-" + strings.Repeat("a", 43),
		"op-project":  "Bearer profile-token-project-" + strings.Repeat("b", 43),
		"op-revoked":  "Bearer profile-token-revocable-" + strings.Repeat("c", 43),
		"op-outside":  "Bearer profile-token-outside-" + strings.Repeat("d", 43),
		"op-editor":   "Bearer profile-token-editor-" + strings.Repeat("e", 43),
		"op-reviewer": "Bearer profile-token-reviewer-" + strings.Repeat("f", 43),
	}
	for user, header := range credentials {
		hash := tokenHash(strings.TrimPrefix(header, "Bearer "))
		if user == "op-admin" {
			exec(`INSERT INTO identity_credentials(user_id,token_hash,organization_id,name,token_prefix,created_by,expires_at)
 VALUES($1,$2,'op-a','Profile integration','profile','op-admin',clock_timestamp()+interval '1 day')`, user, hash)
			continue
		}
		exec(`INSERT INTO identity_credentials(user_id,token_hash,expires_at)
 VALUES($1,$2,clock_timestamp()+interval '1 day')`, user, hash)
	}
	const oidcToken = "profile-oidc-test-session-aaaaaaaaaaaaaaaaaaaaaaaaa"
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at)
 VALUES('op-oidc-session','op-a','op-oidc','op-idp','oidc',$1,clock_timestamp()+interval '1 hour')`, tokenHash(oidcToken))
	api := core.New(pool).WithIdentity(core.IdentityConfig{SecretKey: make([]byte, 32), SessionTTL: time.Hour, ConsoleOrigins: []string{"https://console.example.test"}})
	web := httptest.NewServer(NewRouter(pool, api))
	defer web.Close()
	client := &http.Client{Timeout: 10 * time.Second}
	const profilePath = "/organizations/op-a"
	const validPatch = `{"name":"Valid Name"}`
	type reply struct {
		status  int
		body    map[string]any
		headers http.Header
	}
	call := func(operation, method, path, credential, body string, extra http.Header) reply {
		t.Helper()
		r, err := http.NewRequest(method, web.URL+"/api/v1"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(credential, "Bearer ") {
			r.Header.Set("Authorization", credential)
		} else if credential != "" {
			r.Header.Set("Cookie", credential)
		}
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		for key, values := range extra {
			for _, value := range values {
				r.Header.Add(key, value)
			}
		}
		res, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		out := reply{status: res.StatusCode, headers: res.Header}
		if res.StatusCode != http.StatusNoContent {
			if err := json.Unmarshal(raw, &out.body); err != nil {
				t.Fatalf("invalid response %d: %s", res.StatusCode, raw)
			}
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("missing no-store")
		}
		if res.StatusCode < 500 {
			headers := map[string]string{"cache-control": res.Header.Get("Cache-Control")}
			for _, key := range []string{"Content-Type", "ETag", "WWW-Authenticate", "Set-Cookie"} {
				if value := res.Header.Get(key); value != "" {
					headers[strings.ToLower(key)] = value
				}
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": res.StatusCode,
				"input": map[string]any{"headers": headers, "body": out.body}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return out
	}
	want := func(out reply, status int, code string) {
		t.Helper()
		if out.status != status || (code != "" && out.body["code"] != code) {
			t.Fatalf("got %d %v, want %d %s", out.status, out.body, status, code)
		}
		if status >= 400 && out.headers.Get("ETag") != "" {
			t.Fatal("error exposed an ETag")
		}
	}
	get := func(path, credential string) reply {
		return call("getOrganizationProfile", "GET", path, credential, "", nil)
	}
	patch := func(path, credential, body string, conditions ...string) reply {
		return call("updateOrganizationProfile", "PATCH", path, credential, body, http.Header{"If-Match": conditions})
	}
	eventCounts := func() string {
		return scalar(`SELECT (SELECT count(*) FROM organization_change_outbox WHERE organization_id='op-a')::text ||
 '|' || (SELECT count(*) FROM organization_change_audit WHERE organization_id='op-a')::text`)
	}
	admin := credentials["op-admin"]

	t.Run("O02 scoped admission and write permission", func(t *testing.T) {
		want(get(profilePath, ""), 401, "UNAUTHENTICATED")
		want(patch(profilePath, "", validPatch), 401, "UNAUTHENTICATED")
		for user, role := range map[string]string{"op-admin": "administrator", "op-project": "viewer", "op-editor": "editor", "op-reviewer": "reviewer"} {
			out := get(profilePath, credentials[user])
			want(out, 200, "")
			if out.body["description"] != "" || !reflect.DeepEqual(out.body["authorization"], map[string]any{"role": role, "principalId": user}) {
				t.Fatalf("unexpected authorized profile: %v", out.body)
			}
			if role != "administrator" {
				want(patch(profilePath, credentials[user], validPatch, out.headers.Get("ETag")), 403, "FORBIDDEN")
			}
		}
		adminView := get(profilePath, admin)
		projectView := get(profilePath, credentials["op-project"])
		want(patch(profilePath, admin, validPatch, projectView.headers.Get("ETag")), 412, "RESOURCE_CONFLICT")
		want(call("getProject", "GET", "/projects/op-project", admin, "", nil), 404, "NOT_FOUND")
		// The scoped administrator is also a member of op-b. Explicitly
		// changing the path still does not switch the credential's scope.
		for _, method := range []string{"GET", "PATCH"} {
			var masked map[string]any
			for _, target := range []struct{ path, credential string }{
				{"/organizations/op-b", admin}, {"/organizations/op-missing", admin}, {profilePath, credentials["op-outside"]},
			} {
				var out reply
				if method == "GET" {
					out = get(target.path, target.credential)
				} else {
					out = patch(target.path, target.credential, validPatch, adminView.headers.Get("ETag"))
				}
				want(out, 404, "NOT_FOUND")
				delete(out.body, "traceId")
				if masked != nil && !reflect.DeepEqual(masked, out.body) {
					t.Fatalf("different masked shapes: %v / %v", masked, out.body)
				}
				masked = out.body
			}
		}
	})

	t.Run("O02 conditional write, validation, rollback and events", func(t *testing.T) {
		first := get(profilePath, admin)
		want(first, 200, "")
		tag := first.headers.Get("ETag")
		want(patch(profilePath, admin, validPatch), 428, "PRECONDITION_REQUIRED")
		for _, malformed := range [][]string{{"*"}, {"W/" + tag}, {`"first","second"`}, {tag, tag}, {""}} {
			want(patch(profilePath, admin, validPatch, malformed...), 400, "MALFORMED_REQUEST")
		}
		want(get("/organizations/!", admin), 422, "VALIDATION_FAILED")
		want(get(profilePath+"?scope=op-b", admin), 400, "MALFORMED_REQUEST")
		for _, invalid := range []string{`{}`, `{"name":null}`, `{"description":null}`, `{"name":"   "}`,
			`{"name":"bad\u0000name"}`, `{"description":123}`, `{"permissionGeneration":10}`,
			`{"name":"` + strings.Repeat("界", 201) + `"}`, `{"description":"` + strings.Repeat("界", 2001) + `"}`} {
			want(patch(profilePath, admin, invalid, tag), 422, "VALIDATION_FAILED")
		}
		noop := patch(profilePath, admin, `{"name":" Profile Original ","description":"  \t "}`, tag)
		want(noop, 200, "")
		if noop.headers.Get("ETag") != tag || eventCounts() != "0|0" {
			t.Fatal("normalized no-op changed version or events")
		}
		exec(`CREATE FUNCTION op_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'injected organization audit failure'; END $$;
 CREATE TRIGGER op_fail_audit BEFORE INSERT ON organization_change_audit FOR EACH ROW EXECUTE FUNCTION op_fail_audit();`)
		failed := patch(profilePath, admin, validPatch, tag)
		exec("DROP TRIGGER op_fail_audit ON organization_change_audit; DROP FUNCTION op_fail_audit()")
		want(failed, 500, "INTERNAL_ERROR")
		rolledBack := get(profilePath, admin)
		if !reflect.DeepEqual(rolledBack.body, first.body) || rolledBack.headers.Get("ETag") != tag || eventCounts() != "0|0" {
			t.Fatal("audit failure did not roll back row, validator and event")
		}

		// Both requests start with the same current strong ETag. Exactly one
		// writer can win the organization lock and rotate that version.
		results := make(chan reply, 2)
		var writers sync.WaitGroup
		for _, name := range []string{"Shared title", "Other title"} {
			writers.Go(func() { results <- patch(profilePath, admin, `{"name":"`+name+`"}`, tag) })
		}
		writers.Wait()
		close(results)
		statuses := map[int]int{}
		for out := range results {
			statuses[out.status]++
		}
		if statuses[200] != 1 || statuses[412] != 1 || eventCounts() != "1|1" {
			t.Fatalf("concurrent writes: %v, event counts %s", statuses, eventCounts())
		}
		current := get(profilePath, admin)
		want(patch(profilePath, admin, `{"name":"Profile Original"}`, current.headers.Get("ETag")), 200, "")
		again := get(profilePath, admin)
		if again.headers.Get("ETag") == tag || !reflect.DeepEqual(again.body, first.body) {
			t.Fatal("returning to the initial values resurrected a stale ETag")
		}
		want(patch(profilePath, admin, `{"name":"Profile Original"}`, tag), 412, "RESOURCE_CONFLICT")

		for _, statement := range []string{
			"DELETE FROM organization_change_outbox WHERE organization_id='op-a'",
			"UPDATE organization_change_audit SET mutation_id='modified' WHERE organization_id='op-a'",
			"UPDATE organizations SET description=repeat('界',2001) WHERE id='op-a'",
		} {
			if _, err := pool.Exec(ctx, statement); err == nil {
				t.Fatalf("database accepted invalid modification: %s", statement)
			}
		}
	})

	t.Run("O03 existing password and OIDC sessions reread the name", func(t *testing.T) {
		passwordLogin := call("loginWithPassword", "POST", "/auth/login", "",
			`{"email":"profile-admin@example.test","password":"`+adminPassword+`","organizationId":"op-a"}`, nil)
		want(passwordLogin, 200, "")
		passwordCookie := strings.SplitN(passwordLogin.headers.Get("Set-Cookie"), ";", 2)[0]
		oidcCookie := strings.SplitN(passwordCookie, "=", 2)[0] + "=" + oidcToken
		session := func(cookie string) reply { return call("getAuthSession", "GET", "/auth/session", cookie, "", nil) }
		first := []reply{session(passwordCookie), session(oidcCookie)}
		for _, out := range first {
			want(out, 200, "")
			if out.body["organizationName"] != "Profile Original" {
				t.Fatalf("wrong pre-change display name: %v", out.body)
			}
		}
		identityState := func() string {
			return scalar(`SELECT jsonb_build_object(
 'generation',(SELECT permission_generation FROM organizations WHERE id='op-a'),
 'provider',(SELECT to_jsonb(p) FROM organization_identity_providers p WHERE id='op-idp'),
 'account',(SELECT to_jsonb(u) FROM users u WHERE id='op-admin'),
 'credentials',(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM identity_credentials c WHERE user_id='op-admin'),
 'sessions',(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM auth_sessions s WHERE organization_id='op-a'),
 'memberships',(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.user_id) FROM organization_memberships m WHERE organization_id='op-a'),
 'projectGrants',(SELECT jsonb_agg(to_jsonb(m) ORDER BY m.user_id) FROM project_memberships m WHERE project_id='op-project')
 )::text`)
		}
		before := identityState()
		current := get(profilePath, passwordCookie)
		tag := current.headers.Get("ETag")
		want(call("updateOrganizationProfile", "PATCH", profilePath, passwordCookie, validPatch,
			http.Header{"Origin": {"https://foreign.test"}, "If-Match": {tag}}), 403, "FORBIDDEN")
		desc := " 安装说明 <script>literal</script> "
		desc += strings.Repeat("🛠", 2000-len([]rune(desc)))
		name := strings.Repeat("组织", 100)
		exec("UPDATE organizations SET name=$1 WHERE id='op-b'", name)
		body, _ := json.Marshal(map[string]string{"name": name, "description": desc})
		updated := call("updateOrganizationProfile", "PATCH", profilePath, passwordCookie, string(body),
			http.Header{"Origin": {"https://console.example.test"}, "If-Match": {tag}})
		want(updated, 200, "")
		if updated.body["name"] != name || updated.body["description"] != desc || updated.headers.Get("ETag") == tag {
			t.Fatal("valid duplicate display name and literal description did not persist")
		}
		if after := identityState(); after != before {
			t.Fatal("rename changed identity state, permission generation, credentials or authorization")
		}
		for i, cookie := range []string{passwordCookie, oidcCookie} {
			out := session(cookie)
			want(out, 200, "")
			first[i].body["organizationName"] = name
			if !reflect.DeepEqual(out.body, first[i].body) || out.headers.Get("Set-Cookie") != "" {
				t.Fatal("existing session failed to reread just the name")
			}
		}
		list := call("listAuthOrganizations", "GET", "/auth/organizations", passwordCookie, "", nil)
		want(list, 200, "")
		for _, item := range list.body["items"].([]any) {
			if item.(map[string]any)["name"] != name {
				t.Fatal("organization chooser did not reread display names")
			}
		}
		reloaded := get(profilePath, admin)
		if !reflect.DeepEqual(reloaded.body, updated.body) || reloaded.headers.Get("ETag") != updated.headers.Get("ETag") {
			t.Fatal("metadata is not shared by authorized credentials of the same principal")
		}
		cleared := patch(profilePath, admin, `{"description":""}`, reloaded.headers.Get("ETag"))
		want(cleared, 200, "")
		if cleared.body["description"] != "" || cleared.body["name"] != name || eventCounts() != "4|4" {
			t.Fatal("description-only patch failed or emitted the wrong event count")
		}
	})

	waitForAuthorizationLock := func(t *testing.T) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for scalar(`SELECT count(*)::text FROM pg_stat_activity WHERE application_name='p7-t010-profile'
 AND wait_event_type='Lock' AND query LIKE 'SELECT permission_generation FROM organizations%'`) == "0" {
			if time.Now().After(deadline) {
				t.Fatal("concurrent profile PATCH did not wait on the authorization lock")
			}
			time.Sleep(10 * time.Millisecond)
		}
	}

	t.Run("O02 revalidate role after waiting for revocation", func(t *testing.T) {
		revocable := credentials["op-revoked"]
		revokeTag := get(profilePath, revocable).headers.Get("ETag")
		adminTag := get(profilePath, admin).headers.Get("ETag")
		before := eventCounts()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err := tx.Exec(ctx, "UPDATE organization_memberships SET role='viewer' WHERE organization_id='op-a' AND user_id='op-revoked'"); err != nil {
			t.Fatal(err)
		}
		result := make(chan reply, 1)
		go func() {
			defer close(result)
			result <- patch(profilePath, revocable, validPatch, revokeTag)
		}()
		waitForAuthorizationLock(t)
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want(<-result, 403, "FORBIDDEN")
		if get(profilePath, admin).headers.Get("ETag") != adminTag {
			t.Fatal("permission generation alone changed an unaffected profile representation")
		}
		removed := call("removeOrganizationMember", "DELETE", profilePath+"/members/op-revoked", admin, "", nil)
		want(removed, 204, "")
		want(get(profilePath, revocable), 404, "NOT_FOUND")
		want(patch(profilePath, revocable, validPatch, revokeTag), 404, "NOT_FOUND")
		if eventCounts() != before {
			t.Fatal("authorization changes emitted an Organization profile change")
		}
	})

	t.Run("O02 concurrent cookie cascade does not invert credential locks", func(t *testing.T) {
		const revokedSession = "organization-profile-concurrent-cookie-000001"
		cookie := "docfabric_session=" + revokedSession
		exec("INSERT INTO organization_memberships VALUES('op-a','op-revoked','administrator')")
		exec(`INSERT INTO auth_sessions(id,organization_id,user_id,auth_method,token_hash,expires_at)
 VALUES('op-revoke-session','op-a','op-revoked','password',$1,clock_timestamp()+interval '1 hour')`, tokenHash(revokedSession))
		before := eventCounts()
		current := get(profilePath, cookie)
		want(current, 200, "")

		deadline, cancel := context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
		tx, err := pool.Begin(deadline)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err := tx.Exec(deadline, "SELECT id FROM organizations WHERE id='op-a' FOR UPDATE"); err != nil {
			t.Fatal(err)
		}
		result := make(chan reply, 1)
		go func() {
			defer close(result)
			result <- patch(profilePath, cookie, validPatch, current.headers.Get("ETag"))
		}()
		waitForAuthorizationLock(t)
		if _, err := tx.Exec(deadline, "DELETE FROM organization_memberships WHERE organization_id='op-a' AND user_id='op-revoked'"); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(deadline); err != nil {
			t.Fatal(err)
		}
		want(<-result, 404, "NOT_FOUND")
		want(get(profilePath, cookie), 401, "UNAUTHENTICATED")
		if eventCounts() != before {
			t.Fatal("revoked cookie produced an Organization profile change")
		}
	})

	t.Run("O03 deployed migration preserves preexisting profile and session", func(t *testing.T) {
		out := get("/organizations/historical", "Bearer legacy-space-upgrade-"+strings.Repeat("h", 30))
		want(out, 200, "")
		if out.body["name"] != "Historical" || out.body["description"] != "" {
			t.Fatalf("legacy profile not preserved: %v", out.body)
		}
		session := call("getAuthSession", "GET", "/auth/session", "docfabric_session=legacy-organization-session-"+strings.Repeat("s", 30), "", nil)
		want(session, 200, "")
		if session.body["organizationName"] != "Historical" || session.body["organizationId"] != "historical" {
			t.Fatalf("legacy session not preserved: %v", session.body)
		}
	})
}
