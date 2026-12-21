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
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/password"
)

// TestLocalAccountsIntegration covers the P7-T008/P7-T009 local-account,
// Organization-scoped session and API-token contract on a real PostgreSQL and
// HTTP router. It emits LIVE_CONTRACT captures so core:integration also
// proves every new operation is live-covered and schema-valid.
func TestLocalAccountsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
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
	hash := func(value string) string {
		t.Helper()
		hashed, err := password.Hash(value)
		if err != nil {
			t.Fatal(err)
		}
		return hashed
	}
	exec("DELETE FROM identity_credentials WHERE user_id IN ('accadmin','multiuser','tempuser','singleuser','lockeduser','newuser')")
	exec("DELETE FROM auth_sessions WHERE organization_id IN ('acc-a','acc-b')")
	exec("DELETE FROM auth_login_throttles")
	exec("DELETE FROM auth_login_selections")
	exec("DELETE FROM project_memberships WHERE project_id IN ('acc-pa','acc-pb')")
	exec("DELETE FROM projects WHERE id IN ('acc-pa','acc-pb')")
	exec("DELETE FROM organization_memberships WHERE organization_id IN ('acc-a','acc-b')")
	exec("DELETE FROM organizations WHERE id IN ('acc-a','acc-b')")
	exec("DELETE FROM users WHERE id IN ('accadmin','multiuser','tempuser','singleuser','lockeduser','oidcuser','newuser')")

	exec(`INSERT INTO organizations(id,name) VALUES ('acc-a','Acme A'),('acc-b','Acme B')`)
	exec(`INSERT INTO users(id,display_name,email,username,password_hash,must_change_password,status) VALUES
  ('accadmin','Admin A','admin@acme.test','admin',$1,false,'active'),
  ('multiuser','Multi User','multi@acme.test','multi',$2,false,'active'),
  ('tempuser','Temp User','temp@acme.test','temp',$3,true,'active'),
  ('singleuser','Single User','single@acme.test','single',$4,false,'active'),
  ('lockeduser','Locked User','locked@acme.test','locked',$5,false,'active'),
  ('oidcuser','OIDC User',NULL,NULL,NULL,false,'active')`,
		hash("administrator password 1"), hash("multi user password 1"),
		hash("temporary password 1"), hash("single user password 1"),
		hash("locked user password 1"))
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ('acc-a','accadmin','administrator'),('acc-a','multiuser','editor'),
  ('acc-a','tempuser','viewer'),('acc-a','singleuser','viewer'),
  ('acc-a','lockeduser','viewer'),('acc-a','oidcuser','viewer'),
  ('acc-b','multiuser','viewer')`)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('acc-pa','acc-a','Project A','en-US','m1'),('acc-pb','acc-b','Project B','en-US','m1')`)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES
  ('acc-pa','accadmin','administrator'),('acc-pa','multiuser','editor'),
  ('acc-pa','tempuser','viewer'),('acc-pb','multiuser','viewer')`)
	exec(`INSERT INTO organization_identity_providers
  (id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version)
  VALUES ('acc-provider','acc-a','https://idp.example.test','client','v1.abc.def',
  'https://core.example.test/api/v1/auth/oidc/callback',ARRAY['https://admin.example.test/'],true,'v1')`)
	oidcToken := strings.Repeat("o", 43)
	oidcHash := sha256.Sum256([]byte(oidcToken))
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at)
  VALUES ('sess_oidc','acc-a','oidcuser','acc-provider','oidc',$1,clock_timestamp()+interval '1 hour')`,
		hex.EncodeToString(oidcHash[:]))

	api := core.New(pool).WithIdentity(core.IdentityConfig{
		SecretKey:      make([]byte, 32),
		SessionTTL:     time.Hour,
		CookieSecure:   false,
		ConsoleOrigins: []string{"http://127.0.0.1:5173"},
	})
	router := NewRouter(pool, api)
	web := httptest.NewServer(router)
	defer web.Close()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}

	type result struct {
		status  int
		body    map[string]any
		raw     string
		headers http.Header
		cookie  string
	}
	call := func(operation, method, path, body string, headers map[string]string) result {
		t.Helper()
		var reader io.Reader = strings.NewReader("")
		if body != "" {
			reader = strings.NewReader(body)
		}
		request, err := http.NewRequest(method, web.URL+"/api/v1"+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		if body != "" {
			request.Header.Set("Content-Type", "application/json")
		}
		for key, value := range headers {
			request.Header.Set(key, value)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		data, err := io.ReadAll(response.Body)
		if err != nil {
			t.Fatal(err)
		}
		var decoded map[string]any
		_ = json.Unmarshal(data, &decoded)
		captured := map[string]string{"cache-control": response.Header.Get("Cache-Control")}
		if response.StatusCode != http.StatusNoContent {
			captured["content-type"] = response.Header.Get("Content-Type")
		}
		for _, name := range []string{"ETag", "WWW-Authenticate", "Location", "Set-Cookie", "Retry-After"} {
			if value := response.Header.Get(name); value != "" {
				captured[strings.ToLower(name)] = value
			}
		}
		capture, _ := json.Marshal(map[string]any{
			"operationId": operation, "status": response.StatusCode,
			"input": map[string]any{"headers": captured, "body": decoded},
		})
		t.Logf("LIVE_CONTRACT %s", capture)
		cookie := ""
		if raw := response.Header.Get("Set-Cookie"); raw != "" {
			first := strings.Split(raw, ";")[0]
			if pair := strings.SplitN(first, "=", 2); len(pair) == 2 && pair[0] == "docfabric_session" {
				cookie = pair[1]
			}
		}
		return result{status: response.StatusCode, body: decoded, raw: string(data), headers: response.Header, cookie: cookie}
	}
	expect := func(r result, status int, code string) {
		t.Helper()
		if r.status != status {
			t.Fatalf("want status %d got %d: %s", status, r.status, r.raw)
		}
		if code != "" && r.body["code"] != code {
			t.Fatalf("want code %s got %s: %s", code, r.raw, r.raw)
		}
	}
	bearer := func(token string) map[string]string {
		return map[string]string{"Authorization": "Bearer " + token}
	}
	cookie := func(value string) map[string]string {
		return map[string]string{"Cookie": "docfabric_session=" + value}
	}

	loginWith := func(operation, key, value, plain, organization string, extra map[string]string) result {
		payload := map[string]any{key: value, "password": plain}
		if organization != "" {
			payload["organizationId"] = organization
		}
		encoded, _ := json.Marshal(payload)
		return call(operation, "POST", "/auth/login", string(encoded), extra)
	}
	login := func(operation, email, plain, organization string, extra map[string]string) result {
		return loginWith(operation, "email", email, plain, organization, extra)
	}
	loginByUsername := func(operation, username, plain, organization string, extra map[string]string) result {
		return loginWith(operation, "username", username, plain, organization, extra)
	}

	t.Run("password_login_sets_an_organization_scoped_session", func(t *testing.T) {
		expect(login("loginWithPassword", "admin@acme.test", "wrong password", "", nil), 401, "UNAUTHENTICATED")
		expect(login("loginWithPassword", "missing@acme.test", "wrong password", "", nil), 401, "UNAUTHENTICATED")
		ok := login("loginWithPassword", "admin@acme.test", "administrator password 1", "", nil)
		expect(ok, 200, "")
		if ok.cookie == "" {
			t.Fatalf("login did not set a session cookie: %s", ok.raw)
		}
		session := call("getAuthSession", "GET", "/auth/session", "", cookie(ok.cookie))
		expect(session, 200, "")
		for key, want := range map[string]any{
			"principalId": "accadmin", "email": "admin@acme.test", "username": "admin",
			"organizationId": "acc-a", "organizationName": "Acme A",
			"role": "administrator", "authMethod": "password",
			"mustChangePassword": false,
		} {
			if session.body[key] != want {
				t.Fatalf("session %s = %v, want %v: %s", key, session.body[key], want, session.raw)
			}
		}
		byUsername := loginByUsername("loginWithPassword", "Admin", "administrator password 1", "", nil)
		expect(byUsername, 200, "")
		if byUsername.body["session"].(map[string]any)["username"] != "admin" {
			t.Fatalf("username login %s", byUsername.raw)
		}
		usernameSession := call("getAuthSession", "GET", "/auth/session", "", cookie(byUsername.cookie))
		expect(usernameSession, 200, "")
		if usernameSession.body["username"] != "admin" {
			t.Fatalf("username session %s", usernameSession.raw)
		}
		expect(call("loginWithPassword", "POST", "/auth/login",
			`{"email":"admin@acme.test","username":"admin","password":"administrator password 1"}`, nil),
			422, "VALIDATION_FAILED")
		expect(call("loginWithPassword", "POST", "/auth/login",
			`{"password":"administrator password 1"}`, nil), 422, "VALIDATION_FAILED")
		orgs := call("listAuthOrganizations", "GET", "/auth/organizations", "", cookie(ok.cookie))
		expect(orgs, 200, "")
		items := orgs.body["items"].([]any)
		if len(items) != 1 || items[0].(map[string]any)["organizationId"] != "acc-a" || !items[0].(map[string]any)["current"].(bool) {
			t.Fatalf("organizations %s", orgs.raw)
		}
		within := call("listProjects", "GET", "/projects?organizationId=acc-a", "", cookie(ok.cookie))
		expect(within, 200, "")
		expect(call("listProjects", "GET", "/projects?organizationId=acc-b", "", cookie(ok.cookie)), 404, "NOT_FOUND")
		expect(call("getProject", "GET", "/projects/acc-pa", "", cookie(ok.cookie)), 200, "")
		expect(call("getProject", "GET", "/projects/acc-pb", "", cookie(ok.cookie)), 404, "NOT_FOUND")
	})

	t.Run("cookie_writes_reject_cross_site_origins", func(t *testing.T) {
		ok := login("loginWithPassword", "admin@acme.test", "administrator password 1", "", nil)
		expect(ok, 200, "")
		headers := cookie(ok.cookie)
		headers["Origin"] = "https://evil.example"
		expect(call("changeAuthPassword", "POST", "/auth/password",
			`{"currentPassword":"wrong","newPassword":"another long password"}`,
			headers), 403, "FORBIDDEN")
		headers = cookie(ok.cookie)
		headers["Origin"] = "http://127.0.0.1:5173"
		headers["Sec-Fetch-Site"] = "same-origin"
		expect(call("changeAuthPassword", "POST", "/auth/password",
			`{"currentPassword":"wrong","newPassword":"another long password"}`,
			headers), 401, "UNAUTHENTICATED")
	})

	t.Run("multi_organization_selection_and_switch_rotate_the_session", func(t *testing.T) {
		selected := login("loginWithPassword", "multi@acme.test", "multi user password 1", "", nil)
		expect(selected, 200, "")
		if selected.body["status"] != "organization_selection_required" || selected.body["selectionToken"] == nil || selected.cookie != "" {
			t.Fatalf("selection %s", selected.raw)
		}
		token := selected.body["selectionToken"].(string)
		chosen := call("selectLoginOrganization", "POST", "/auth/login/organization",
			`{"selectionToken":"`+token+`","organizationId":"acc-b"}`, nil)
		expect(chosen, 200, "")
		if chosen.cookie == "" || chosen.body["organizationId"] != "acc-b" {
			t.Fatalf("chosen %s", chosen.raw)
		}
		expect(call("selectLoginOrganization", "POST", "/auth/login/organization",
			`{"selectionToken":"`+token+`","organizationId":"acc-b"}`, nil), 401, "LOGIN_SELECTION_INVALID")
		initial := login("loginWithPassword", "multi@acme.test", "multi user password 1", "acc-a", nil)
		expect(initial, 200, "")
		switched := call("switchAuthOrganization", "POST", "/auth/session/organization",
			`{"organizationId":"acc-b"}`, cookie(initial.cookie))
		expect(switched, 200, "")
		if switched.cookie == "" || switched.body["organizationId"] != "acc-b" {
			t.Fatalf("switch %s", switched.raw)
		}
		expect(call("getAuthSession", "GET", "/auth/session", "", cookie(initial.cookie)), 401, "UNAUTHENTICATED")
		orgs := call("listAuthOrganizations", "GET", "/auth/organizations", "", cookie(switched.cookie))
		expect(orgs, 200, "")
		items := orgs.body["items"].([]any)
		if len(items) != 2 {
			t.Fatalf("multi organizations %s", orgs.raw)
		}
	})

	t.Run("oidc_session_cannot_switch_in_place", func(t *testing.T) {
		session := call("getAuthSession", "GET", "/auth/session", "", cookie(oidcToken))
		expect(session, 200, "")
		if session.body["authMethod"] != "oidc" {
			t.Fatalf("oidc session %s", session.raw)
		}
		expect(call("switchAuthOrganization", "POST", "/auth/session/organization",
			`{"organizationId":"acc-b"}`, cookie(oidcToken)), 409, "ORGANIZATION_SWITCH_REQUIRES_LOGIN")
	})

	t.Run("temporary_password_gates_business_operations_until_changed", func(t *testing.T) {
		initial := login("loginWithPassword", "temp@acme.test", "temporary password 1", "", nil)
		expect(initial, 200, "")
		if initial.body["session"].(map[string]any)["mustChangePassword"] != true {
			t.Fatalf("temporary session %s", initial.raw)
		}
		expect(call("listProjects", "GET", "/projects?organizationId=acc-a", "", cookie(initial.cookie)), 403, "PASSWORD_CHANGE_REQUIRED")
		changed := call("changeAuthPassword", "POST", "/auth/password",
			`{"currentPassword":"temporary password 1","newPassword":"a much better password"}`, cookie(initial.cookie))
		expect(changed, 200, "")
		if changed.cookie == "" || changed.body["mustChangePassword"] != false {
			t.Fatalf("changed %s", changed.raw)
		}
		expect(call("listProjects", "GET", "/projects?organizationId=acc-a", "", cookie(changed.cookie)), 200, "")
		expect(call("getAuthSession", "GET", "/auth/session", "", cookie(initial.cookie)), 401, "UNAUTHENTICATED")
	})

	var adminCookie string
	t.Run("member_create_profile_reset_and_disable", func(t *testing.T) {
		admin := login("loginWithPassword", "admin@acme.test", "administrator password 1", "", nil)
		expect(admin, 200, "")
		adminCookie = admin.cookie
		created := call("createOrganizationMember", "POST", "/organizations/acc-a/members",
			`{"email":"new@acme.test","displayName":"New User","initialPassword":"initial password 1","role":"editor"}`,
			map[string]string{"Cookie": "docfabric_session=" + adminCookie, "Idempotency-Key": "local-member-create-1"})
		expect(created, 201, "")
		if created.body["email"] != "new@acme.test" || created.body["status"] != "active" ||
			created.body["hasPassword"] != true || created.body["mustChangePassword"] != true ||
			created.body["username"] != "new" {
			t.Fatalf("created member %s", created.raw)
		}
		expect(call("createOrganizationMember", "POST", "/organizations/acc-a/members",
			`{"email":"short-password@acme.test","displayName":"Short","initialPassword":"1234567","role":"viewer"}`,
			map[string]string{"Cookie": "docfabric_session=" + adminCookie, "Idempotency-Key": "local-member-create-short"}), 422, "VALIDATION_FAILED")
		expect(call("createOrganizationMember", "POST", "/organizations/acc-a/members",
			`{"email":"dup-name@acme.test","displayName":"Dup Name","initialPassword":"initial password 2","username":"new","role":"viewer"}`,
			map[string]string{"Cookie": "docfabric_session=" + adminCookie, "Idempotency-Key": "local-member-create-dup-name"}), 409, "USERNAME_EXISTS")
		expect(call("createOrganizationMember", "POST", "/organizations/acc-a/members",
			`{"email":"new@acme.test","displayName":"Dup","initialPassword":"initial password 2","role":"viewer"}`,
			map[string]string{"Cookie": "docfabric_session=" + adminCookie, "Idempotency-Key": "local-member-create-2"}), 409, "EMAIL_EXISTS")
		newUser := created.body["userId"].(string)
		newLogin := login("loginWithPassword", "new@acme.test", "initial password 1", "", nil)
		expect(newLogin, 200, "")
		expect(call("listProjects", "GET", "/projects?organizationId=acc-a", "", cookie(newLogin.cookie)), 403, "PASSWORD_CHANGE_REQUIRED")

		member := func(user string) map[string]any {
			r := call("listOrganizationMembers", "GET", "/organizations/acc-a/members?limit=100", "", cookie(adminCookie))
			expect(r, 200, "")
			for _, raw := range r.body["items"].([]any) {
				item := raw.(map[string]any)
				if item["userId"] == user {
					return item
				}
			}
			t.Fatalf("member %s missing: %s", user, r.raw)
			return nil
		}
		profile := member(newUser)
		updated := call("updateOrganizationMember", "PUT", "/organizations/acc-a/members/"+newUser,
			`{"displayName":"Renamed User"}`, map[string]string{"Cookie": "docfabric_session=" + adminCookie, "If-Match": profile["etag"].(string)})
		expect(updated, 200, "")
		if updated.body["displayName"] != "Renamed User" {
			t.Fatalf("profile update %s", updated.raw)
		}
		profile = member(newUser)
		renamed := call("updateOrganizationMember", "PUT", "/organizations/acc-a/members/"+newUser,
			`{"username":"renamed-user"}`, map[string]string{"Cookie": "docfabric_session=" + adminCookie, "If-Match": profile["etag"].(string)})
		expect(renamed, 200, "")
		if renamed.body["username"] != "renamed-user" {
			t.Fatalf("username update %s", renamed.raw)
		}
		expect(call("updateOrganizationMember", "PUT", "/organizations/acc-a/members/"+newUser,
			`{"username":"admin"}`, map[string]string{"Cookie": "docfabric_session=" + adminCookie, "If-Match": renamed.body["etag"].(string)}), 409, "USERNAME_EXISTS")
		multi := member("multiuser")
		expect(call("updateOrganizationMember", "PUT", "/organizations/acc-a/members/multiuser",
			`{"displayName":"Cross Org"}`, map[string]string{"Cookie": "docfabric_session=" + adminCookie, "If-Match": multi["etag"].(string)}), 409, "USER_HAS_OTHER_ORGANIZATIONS")
		expect(call("resetOrganizationMemberPassword", "POST", "/organizations/acc-a/members/accadmin/password-reset",
			`{}`, cookie(adminCookie)), 409, "SELF_PASSWORD_RESET")
		self := member("accadmin")
		expect(call("updateOrganizationMember", "PUT", "/organizations/acc-a/members/accadmin",
			`{"status":"disabled"}`, map[string]string{"Cookie": "docfabric_session=" + adminCookie, "If-Match": self["etag"].(string)}), 409, "CANNOT_DISABLE_SELF")

		expect(call("resetOrganizationMemberPassword", "POST", "/organizations/acc-a/members/"+newUser+"/password-reset",
			`{"password":"1234567"}`, cookie(adminCookie)), 422, "VALIDATION_FAILED")
		reset := call("resetOrganizationMemberPassword", "POST", "/organizations/acc-a/members/"+newUser+"/password-reset",
			`{}`, cookie(adminCookie))
		expect(reset, 200, "")
		temporary, _ := reset.body["temporaryPassword"].(string)
		if temporary == "" || reset.body["mustChangePassword"] != true {
			t.Fatalf("reset %s", reset.raw)
		}
		expect(call("getAuthSession", "GET", "/auth/session", "", cookie(newLogin.cookie)), 401, "UNAUTHENTICATED")
		afterReset := login("loginWithPassword", "new@acme.test", temporary, "", nil)
		expect(afterReset, 200, "")
		if afterReset.body["session"].(map[string]any)["mustChangePassword"] != true {
			t.Fatalf("reset login %s", afterReset.raw)
		}

		profile = member(newUser)
		disabled := call("updateOrganizationMember", "PUT", "/organizations/acc-a/members/"+newUser,
			`{"status":"disabled"}`, map[string]string{"Cookie": "docfabric_session=" + adminCookie, "If-Match": profile["etag"].(string)})
		expect(disabled, 200, "")
		expect(login("loginWithPassword", "new@acme.test", temporary, "", nil), 401, "UNAUTHENTICATED")
		profile = member(newUser)
		expect(call("updateOrganizationMember", "PUT", "/organizations/acc-a/members/"+newUser,
			`{"status":"active"}`, map[string]string{"Cookie": "docfabric_session=" + adminCookie, "If-Match": profile["etag"].(string)}), 200, "")
		expect(login("loginWithPassword", "new@acme.test", temporary, "", nil), 200, "")
		expect(loginByUsername("loginWithPassword", "renamed-user", temporary, "", nil), 200, "")
	})

	t.Run("password_policy_minimum_is_eight_characters", func(t *testing.T) {
		session := login("loginWithPassword", "single@acme.test", "single user password 1", "", nil)
		expect(session, 200, "")
		expect(call("changeAuthPassword", "POST", "/auth/password",
			`{"currentPassword":"single user password 1","newPassword":"1234567"}`,
			cookie(session.cookie)), 422, "VALIDATION_FAILED")
		changed := call("changeAuthPassword", "POST", "/auth/password",
			`{"currentPassword":"single user password 1","newPassword":"abc12345"}`,
			cookie(session.cookie))
		expect(changed, 200, "")
		expect(login("loginWithPassword", "single@acme.test", "single user password 1", "", nil), 401, "UNAUTHENTICATED")
		expect(login("loginWithPassword", "single@acme.test", "abc12345", "", nil), 200, "")
		expect(loginByUsername("loginWithPassword", "single", "abc12345", "", nil), 200, "")
	})

	t.Run("organization_api_tokens_are_scoped_and_revocable", func(t *testing.T) {
		created := call("createOrganizationApiToken", "POST", "/organizations/acc-a/api-tokens",
			`{"name":"Dependency scanner","userId":"singleuser","expiresInDays":30}`,
			map[string]string{"Cookie": "docfabric_session=" + adminCookie, "Idempotency-Key": "local-token-create-1"})
		expect(created, 201, "")
		rawToken, _ := created.body["token"].(string)
		apiToken := created.body["apiToken"].(map[string]any)
		tokenID := apiToken["tokenId"].(string)
		if rawToken == "" || tokenID == "" || apiToken["prefix"] == "" || apiToken["accessScope"] != "read_write" {
			t.Fatalf("token create %s", created.raw)
		}
		listed := call("listOrganizationApiTokens", "GET", "/organizations/acc-a/api-tokens?limit=50", "", cookie(adminCookie))
		expect(listed, 200, "")
		if len(listed.body["items"].([]any)) == 0 {
			t.Fatalf("token list %s", listed.raw)
		}
		expect(call("listProjects", "GET", "/projects?organizationId=acc-a", "", bearer(rawToken)), 200, "")
		expect(call("listProjects", "GET", "/projects?organizationId=acc-b", "", bearer(rawToken)), 404, "NOT_FOUND")
		expect(call("getProject", "GET", "/projects/acc-pb", "", bearer(rawToken)), 404, "NOT_FOUND")
		expect(call("revokeOrganizationApiToken", "DELETE", "/organizations/acc-a/api-tokens/"+tokenID, "", cookie(adminCookie)), 204, "")
		expect(call("listProjects", "GET", "/projects?organizationId=acc-a", "", bearer(rawToken)), 401, "UNAUTHENTICATED")

		// Purge only removes revoked records; an active token is a 409 conflict.
		active := call("createOrganizationApiToken", "POST", "/organizations/acc-a/api-tokens",
			`{"name":"Active token","userId":"singleuser","expiresInDays":30}`,
			map[string]string{"Cookie": "docfabric_session=" + adminCookie, "Idempotency-Key": "local-token-create-2"})
		expect(active, 201, "")
		activeID := active.body["apiToken"].(map[string]any)["tokenId"].(string)
		expect(call("purgeOrganizationApiToken", "DELETE", "/organizations/acc-a/api-tokens/"+activeID+"/purge", "", cookie(adminCookie)), 409, "API_TOKEN_NOT_REVOKED")
		expect(call("purgeOrganizationApiToken", "DELETE", "/organizations/acc-a/api-tokens/"+tokenID+"/purge", "", cookie(adminCookie)), 204, "")
		listedAfter := call("listOrganizationApiTokens", "GET", "/organizations/acc-a/api-tokens?limit=50", "", cookie(adminCookie))
		expect(listedAfter, 200, "")
		for _, item := range listedAfter.body["items"].([]any) {
			if item.(map[string]any)["tokenId"].(string) == tokenID {
				t.Fatalf("purged token still listed %s", listedAfter.raw)
			}
		}
		expect(call("purgeOrganizationApiToken", "DELETE", "/organizations/acc-a/api-tokens/"+tokenID+"/purge", "", cookie(adminCookie)), 404, "NOT_FOUND")
	})

	t.Run("failed_password_logins_are_throttled", func(t *testing.T) {
		for attempt := 1; attempt <= 4; attempt++ {
			expect(login("loginWithPassword", "locked@acme.test", "wrong password", "", nil), 401, "UNAUTHENTICATED")
		}
		throttled := login("loginWithPassword", "locked@acme.test", "wrong password", "", nil)
		expect(throttled, 429, "TOO_MANY_ATTEMPTS")
		if throttled.headers.Get("Retry-After") == "" {
			t.Fatalf("missing Retry-After: %s", throttled.raw)
		}
		expect(login("loginWithPassword", "locked@acme.test", "locked user password 1", "", nil), 429, "TOO_MANY_ATTEMPTS")
		expect(loginByUsername("loginWithPassword", "locked", "wrong password", "", nil), 429, "TOO_MANY_ATTEMPTS")
		exec("DELETE FROM auth_login_throttles")
		expect(login("loginWithPassword", "locked@acme.test", "locked user password 1", "", nil), 200, "")
	})
}
