package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// webhookHarness is the shared setup of the notification integration tests
// (P3-T064): one disposable database, seeded scopes and a real Core router.
type webhookHarness struct {
	t      *testing.T
	ctx    context.Context
	pool   *pgxpool.Pool
	srv    *httptest.Server
	tokens map[string]string
	key    []byte
	exec   func(sql string, args ...any)
	scalar func(sql string, args ...any) string
}

func webhookOperationID(method, path string) string {
	segments := strings.Split(strings.Trim(strings.Split(path, "?")[0], "/"), "/")
	if len(segments) < 3 {
		return ""
	}
	scope := "Project"
	if segments[0] == "organizations" {
		scope = "Organization"
	}
	switch {
	case segments[0] == "organizations" && segments[2] == "notification-smtp-settings":
		if method == http.MethodPut {
			return "updateOrganizationNotificationSmtpSettings"
		}
		return "getOrganizationNotificationSmtpSettings"
	case segments[2] == "webhook-deliveries" && len(segments) == 3:
		return "list" + scope + "WebhookDeliveries"
	case segments[2] == "webhook-subscriptions" && len(segments) == 3:
		if method == http.MethodPost {
			return "create" + scope + "WebhookSubscription"
		}
		return "list" + scope + "WebhookSubscriptions"
	case segments[2] == "webhook-subscriptions" && len(segments) == 4:
		switch method {
		case http.MethodGet:
			return "get" + scope + "WebhookSubscription"
		case http.MethodPatch:
			return "update" + scope + "WebhookSubscription"
		case http.MethodDelete:
			return "delete" + scope + "WebhookSubscription"
		}
	case segments[2] == "webhook-subscriptions" && len(segments) == 5 && segments[4] == "secret-rotations":
		return "rotate" + scope + "WebhookSecret"
	case segments[2] == "webhook-subscriptions" && len(segments) == 5 && segments[4] == "tests":
		return "test" + scope + "WebhookSubscription"
	}
	return ""
}

func (h *webhookHarness) requestRaw(method, path, user string, raw []byte, headers map[string]string) liveProjectResult {
	h.t.Helper()
	var reader io.Reader
	if raw != nil {
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, h.srv.URL+"/api/v1"+path, reader)
	if err != nil {
		h.t.Fatal(err)
	}
	if h.tokens[user] != "" {
		req.Header.Set("Authorization", "Bearer "+h.tokens[user])
	}
	if raw != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	var decoded map[string]any
	if len(body) > 0 {
		if err := json.Unmarshal(body, &decoded); err != nil {
			h.t.Fatalf("decode %s %s (%d): %v: %s", method, path, resp.StatusCode, err, string(body))
		}
	}
	if operation := webhookOperationID(method, path); operation != "" && resp.StatusCode < 500 {
		// A 204 carries no media type; the contract rejects an undeclared header.
		captured := map[string]string{"cache-control": resp.Header.Get("Cache-Control")}
		if value := resp.Header.Get("Content-Type"); value != "" {
			captured["content-type"] = value
		}
		if value := resp.Header.Get("ETag"); value != "" {
			captured["etag"] = value
		}
		if value := resp.Header.Get("WWW-Authenticate"); value != "" {
			captured["www-authenticate"] = value
		}
		capture, _ := json.Marshal(map[string]any{
			"operationId": operation,
			"status":      resp.StatusCode,
			"input":       map[string]any{"headers": captured, "body": decoded},
		})
		h.t.Logf("LIVE_CONTRACT %s", capture)
	}
	return liveProjectResult{status: resp.StatusCode, body: decoded, raw: body, etag: resp.Header.Get("ETag")}
}

func (h *webhookHarness) request(method, path, user string, body any, headers map[string]string) liveProjectResult {
	h.t.Helper()
	if body == nil {
		return h.requestRaw(method, path, user, nil, headers)
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		h.t.Fatal(err)
	}
	return h.requestRaw(method, path, user, encoded, headers)
}

func (h *webhookHarness) want(r liveProjectResult, status int, code string) {
	h.t.Helper()
	if r.status != status || (code != "" && r.body["code"] != code) {
		h.t.Fatalf("want status=%d code=%q, got status=%d body=%s", status, code, r.status, string(r.raw))
	}
}

// wantPointer asserts the field a 422 answer blames.
func (h *webhookHarness) wantPointer(r liveProjectResult, pointer string) {
	h.t.Helper()
	h.want(r, 422, "VALIDATION_FAILED")
	errors, _ := r.body["errors"].([]any)
	if len(errors) != 1 {
		h.t.Fatalf("want one validation error, got %s", string(r.raw))
	}
	if got := errors[0].(map[string]any)["pointer"]; got != pointer {
		h.t.Fatalf("want pointer %q, got %v: %s", pointer, got, string(r.raw))
	}
}

func (h *webhookHarness) items(r liveProjectResult) []map[string]any {
	h.t.Helper()
	raw, _ := r.body["items"].([]any)
	items := make([]map[string]any, 0, len(raw))
	for _, item := range raw {
		items = append(items, item.(map[string]any))
	}
	return items
}

func (h *webhookHarness) expect(condition bool, format string, args ...any) {
	h.t.Helper()
	if !condition {
		h.t.Fatalf(format, args...)
	}
}

func TestWebhooksIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for disposable PostgreSQL and HTTP")
	}
	h := newWebhookHarness(t)
	h.organizationScope()
	h.projectScope()
}

// newWebhookHarness provisions the fixture shared by the webhook suites: one
// pool over the disposable database, seeded scopes and users with bearer
// tokens, and a real Core router. Loopback targets are allowed here so the
// suites can exercise every other blocked class of the write-time policy.
func newWebhookHarness(t *testing.T) *webhookHarness {
	t.Helper()
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	h := &webhookHarness{t: t, ctx: ctx, pool: pool, tokens: map[string]string{}, key: bytes.Repeat([]byte{0x5a}, 32)}
	h.exec = func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	h.scalar = func(sql string, args ...any) string {
		t.Helper()
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}

	// The seed is idempotent: every webhook suite shares these accounts on the
	// one disposable database, while each suite keeps its own scopes.
	h.exec(`
		INSERT INTO organizations(id, name) VALUES ('wh_org1', 'Webhook Org 1'), ('wh_org2', 'Webhook Org 2') ON CONFLICT DO NOTHING;
		INSERT INTO users(id, display_name) VALUES
			('wh_admin', 'Org Admin'), ('wh_member', 'Org Member'), ('wh_projadmin', 'Project Admin'),
			('wh_editor', 'Project Editor'), ('wh_viewer', 'Project Viewer'), ('wh_foreign', 'Foreign Admin'),
			('wh_outsider', 'Outsider'), ('wh_admin2', 'Second Admin') ON CONFLICT DO NOTHING;
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('wh_org1', 'wh_admin', 'administrator'), ('wh_org1', 'wh_member', 'viewer'),
			('wh_org1', 'wh_projadmin', 'viewer'), ('wh_org1', 'wh_editor', 'editor'),
			('wh_org1', 'wh_admin2', 'administrator'), ('wh_org1', 'wh_viewer', 'viewer'), ('wh_org2', 'wh_foreign', 'administrator') ON CONFLICT DO NOTHING;
		INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
			('wh_proj1', 'wh_org1', 'Webhook Project', 'en-US', 'whp0'),
			('wh_proj_arch', 'wh_org1', 'Archived Project', 'en-US', 'whp0'),
			('wh_projf', 'wh_org2', 'Foreign Project', 'en-US', 'whp0') ON CONFLICT DO NOTHING;
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('wh_proj1', 'wh_projadmin', 'administrator'), ('wh_proj1', 'wh_editor', 'editor'),
			('wh_proj1', 'wh_viewer', 'viewer'), ('wh_proj_arch', 'wh_projadmin', 'administrator'),
			('wh_projf', 'wh_foreign', 'administrator') ON CONFLICT DO NOTHING;
		UPDATE projects SET lifecycle='archived' WHERE id='wh_proj_arch';
	`)
	for i, user := range []string{"wh_admin", "wh_member", "wh_projadmin", "wh_editor", "wh_viewer", "wh_foreign", "wh_outsider", "wh_admin2"} {
		token := fmt.Sprintf("whtok_%d_%s", i+1, strings.Repeat("x", 36))
		h.tokens[user] = token
		sum := sha256.Sum256([]byte(token))
		h.exec(`INSERT INTO identity_credentials(token_hash, user_id, expires_at) VALUES ($1, $2, clock_timestamp() + interval '1 day') ON CONFLICT (token_hash) DO NOTHING`,
			hex.EncodeToString(sum[:]), user)
	}
	h.srv = httptest.NewServer(NewRouter(pool, core.New(pool).
		WithIdentity(core.IdentityConfig{SecretKey: h.key, SessionTTL: time.Hour}).
		WithWebhook(core.WebhookConfig{AllowLoopback: true})))
	t.Cleanup(h.srv.Close)
	return h
}

// organizationScope covers the ten Organization-scoped operations.
func (h *webhookHarness) organizationScope() {
	const (
		admin, member, foreign = "wh_admin", "wh_member", "wh_foreign"
		target                 = "https://hooks.example.test/docfabric"
		secret                 = "org-signing-secret-0001"
	)
	base := "/organizations/wh_org1/webhook-subscriptions"
	createBody := map[string]any{
		"name": "Release notifications", "channel": "webhook", "targetUrl": target, "secret": secret,
		"eventFilters": map[string]any{"business": []string{"revision.submitted", "revision.approved"}, "raw": false},
	}
	idempotent := map[string]string{"Idempotency-Key": "wh-org-create-000001"}

	h.want(h.request(http.MethodGet, base, "", nil, nil), 401, "UNAUTHENTICATED")
	h.want(h.request(http.MethodGet, base, member, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodGet, base, foreign, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"?unexpected=1", admin, nil, nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodGet, base+"?limit=0", admin, nil, nil), 400, "MALFORMED_REQUEST")
	h.expect(len(h.items(h.request(http.MethodGet, base+"?limit=1", admin, nil, nil))) == 0, "a fresh Organization has no subscription")

	// Creation, idempotency and the one-time secret.
	h.want(h.request(http.MethodPost, base, admin, createBody, nil), 400, "MALFORMED_REQUEST")
	created := h.request(http.MethodPost, base, admin, createBody, idempotent)
	h.want(created, 201, "")
	subscription := created.body["subscription"].(map[string]any)
	subscriptionID := subscription["subscriptionId"].(string)
	version := subscription["metadataVersion"].(string)
	h.expect(created.body["secret"] == secret, "creation returns the plaintext secret once: %s", created.raw)
	h.expect(subscription["projectId"] == nil && subscription["organizationId"] == "wh_org1", "Organization scope: %s", created.raw)
	h.expect(subscription["secretPrefix"] == "org-si" && subscription["hasSecret"] == true, "secret mask: %s", created.raw)
	h.expect(subscription["enabled"] == true && subscription["targetUrl"] == target, "created subscription: %s", created.raw)
	h.expect(created.etag == `"`+version+`"`, "ETag is the quoted metadataVersion: %q", created.etag)
	encrypted := h.scalar(`SELECT secret_encrypted FROM webhook_subscriptions WHERE id=$1`, subscriptionID)
	h.expect(strings.HasPrefix(encrypted, "v1.") && !strings.Contains(encrypted, secret), "only ciphertext is stored: %q", encrypted)
	opened, err := ai.OpenSecretWithAAD(h.key, encrypted, ai.NotificationSecretAAD)
	h.expect(err == nil && opened == secret, "notification AAD opens the envelope: %v", err)
	_, err = ai.OpenSecret(h.key, encrypted)
	h.expect(err != nil, "the identity AAD must not open a notification envelope")
	h.expect(h.scalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1 AND event_id IS NULL AND is_test`, subscriptionID) == "0",
		"creation enqueues nothing")

	replayed := h.request(http.MethodPost, base, admin, createBody, idempotent)
	h.want(replayed, 201, "")
	h.expect(replayed.body["subscription"].(map[string]any)["subscriptionId"] == subscriptionID && replayed.body["secret"] == secret,
		"an identical replay answers the original creation: %s", replayed.raw)
	h.expect(h.scalar(`SELECT count(*)::text FROM webhook_subscriptions WHERE organization_id='wh_org1'`) == "1", "a replay creates nothing")
	changed := map[string]any{"name": "Release notifications", "channel": "webhook", "targetUrl": target, "secret": "another-secret-value-0001"}
	h.want(h.request(http.MethodPost, base, admin, changed, idempotent), 409, "IDEMPOTENCY_KEY_REUSED")
	h.want(h.request(http.MethodPost, base, member, createBody, map[string]string{"Idempotency-Key": "wh-org-create-member-01"}), 403, "FORBIDDEN")

	// Field-level validation, including the write-time SSRF policy. Loopback is
	// allowed in this test deployment, so only the other blocked classes apply.
	for _, entry := range []struct {
		label   string
		body    map[string]any
		pointer string
	}{
		{"missing secret", map[string]any{"name": "n", "channel": "webhook", "targetUrl": target}, "/secret"},
		{"unknown kind", map[string]any{"name": "n", "channel": "webhook", "targetUrl": target, "secret": "s", "eventFilters": map[string]any{"business": []string{"unknown.kind"}, "raw": false}}, "/eventFilters"},
		{"metadata host", map[string]any{"name": "n", "channel": "webhook", "targetUrl": "http://169.254.169.254/latest/meta-data", "secret": "s"}, "/targetUrl"},
		{"private address", map[string]any{"name": "n", "channel": "webhook", "targetUrl": "http://10.0.0.1/hook", "secret": "s"}, "/targetUrl"},
		{"userinfo", map[string]any{"name": "n", "channel": "webhook", "targetUrl": "https://user:pass@example.test/hook", "secret": "s"}, "/targetUrl"},
		{"scheme", map[string]any{"name": "n", "channel": "webhook", "targetUrl": "ftp://example.test/hook", "secret": "s"}, "/targetUrl"},
		{"slack secret", map[string]any{"name": "n", "channel": "slack", "targetUrl": target, "secret": "s"}, "/secret"},
		{"smtp target", map[string]any{"name": "n", "channel": "smtp", "targetUrl": target, "recipients": []string{"ops@example.test"}}, "/targetUrl"},
		{"unknown member", map[string]any{"name": "n", "channel": "webhook", "targetUrl": target, "secret": "s", "color": "red"}, ""},
	} {
		h.wantPointer(h.request(http.MethodPost, base, admin, entry.body,
			map[string]string{"Idempotency-Key": "wh-org-invalid-" + strings.ReplaceAll(entry.label, " ", "-")}), entry.pointer)
	}
	// IM bot URLs keep their query string (the credential lives there).
	wecom := h.request(http.MethodPost, base, admin, map[string]any{
		"name": "WeCom bot", "channel": "wecom", "targetUrl": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc123",
	}, map[string]string{"Idempotency-Key": "wh-org-create-wecom-001"})
	h.want(wecom, 201, "")
	wecomID := wecom.body["subscription"].(map[string]any)["subscriptionId"].(string)
	h.expect(wecom.body["secret"] == nil && wecom.body["subscription"].(map[string]any)["hasSecret"] == false, "wecom stores no secret: %s", wecom.raw)
	defaults := wecom.body["subscription"].(map[string]any)["eventFilters"].(map[string]any)
	h.expect(len(defaults["business"].([]any)) == 8 && defaults["raw"] == false, "default filters accept every business kind: %s", wecom.raw)

	// SMTP settings: defaults, first save, credential pair and masking.
	smtpPath := "/organizations/wh_org1/notification-smtp-settings"
	h.want(h.request(http.MethodGet, smtpPath, member, nil, nil), 403, "FORBIDDEN")
	defaultsView := h.request(http.MethodGet, smtpPath, admin, nil, nil)
	h.want(defaultsView, 200, "")
	h.expect(defaultsView.body["enabled"] == false && defaultsView.body["hasPassword"] == false &&
		defaultsView.body["port"] == float64(587) && defaultsView.body["security"] == "starttls" && defaultsView.body["host"] == "",
		"authoritative defaults: %s", defaultsView.raw)
	h.want(h.request(http.MethodPost, base, admin, map[string]any{"name": "Mail", "channel": "smtp", "recipients": []string{"ops@example.test"}},
		map[string]string{"Idempotency-Key": "wh-org-create-mail-001"}), 422, "VALIDATION_FAILED")
	h.wantPointer(h.request(http.MethodPut, smtpPath, admin, map[string]any{
		"host": "smtp.example.test", "port": 587, "fromAddress": "notify@example.test", "security": "starttls", "enabled": true, "username": "mailer",
	}, nil), "/password")
	h.wantPointer(h.request(http.MethodPut, smtpPath, admin, map[string]any{
		"host": "169.254.169.254", "port": 80, "fromAddress": "notify@example.test", "security": "none", "enabled": true,
	}, nil), "/host")
	h.wantPointer(h.request(http.MethodPut, smtpPath, admin, map[string]any{
		"host": "smtp.example.test", "port": 587, "fromAddress": "not-an-address", "security": "starttls", "enabled": true,
	}, nil), "/fromAddress")
	saved := h.request(http.MethodPut, smtpPath, admin, map[string]any{
		"host": "smtp.example.test", "port": 587, "fromAddress": "notify@example.test", "fromName": "DocFabric",
		"security": "starttls", "enabled": true, "username": "mailer", "password": "smtp-password-0001",
	}, nil)
	h.want(saved, 200, "")
	h.expect(saved.body["hasPassword"] == true && saved.body["username"] == "mailer" && saved.body["enabled"] == true, "saved settings: %s", saved.raw)
	if _, exposed := saved.body["password"]; exposed {
		h.t.Fatalf("the SMTP password is never returned: %s", saved.raw)
	}
	stored := h.scalar(`SELECT password_encrypted FROM notification_smtp_settings WHERE organization_id='wh_org1'`)
	h.expect(strings.HasPrefix(stored, "v1.") && !strings.Contains(stored, "smtp-password-0001"), "only the ciphertext password is stored: %q", stored)
	kept := h.request(http.MethodPut, smtpPath, admin, map[string]any{
		"host": "smtp2.example.test", "port": 465, "fromAddress": "notify@example.test", "security": "tls", "enabled": true,
	}, nil)
	h.want(kept, 200, "")
	h.expect(kept.body["hasPassword"] == true && kept.body["username"] == "mailer" && kept.body["port"] == float64(465), "an omitted password keeps the stored one: %s", kept.raw)
	cleared := h.request(http.MethodPut, smtpPath, admin, map[string]any{
		"host": "smtp2.example.test", "port": 465, "fromAddress": "notify@example.test", "security": "tls", "enabled": true, "username": nil,
	}, nil)
	h.want(cleared, 200, "")
	h.expect(cleared.body["hasPassword"] == false && cleared.body["username"] == nil, "a null username clears the credential pair: %s", cleared.raw)
	h.expect(h.scalar(`SELECT count(*)::text||'|'||bool_and(NOT (payload ? 'subscriptionId'))::text FROM organization_change_outbox
		WHERE organization_id='wh_org1' AND payload->>'operation'='notification-smtp-settings-update'`) == "3|true",
		"every settings save is audited without a subscription")

	// The email channel needs enabled settings and uses recipients instead of a target.
	mail := h.request(http.MethodPost, base, admin, map[string]any{"name": "Mail", "channel": "smtp", "recipients": []string{"ops@example.test", "qa@example.test"}},
		map[string]string{"Idempotency-Key": "wh-org-create-mail-002"})
	h.want(mail, 201, "")
	mailSubscription := mail.body["subscription"].(map[string]any)
	mailID := mailSubscription["subscriptionId"].(string)
	h.expect(mail.body["secret"] == nil && mailSubscription["targetUrl"] == nil && len(mailSubscription["recipients"].([]any)) == 2, "smtp subscription: %s", mail.raw)
	h.wantPointer(h.request(http.MethodPost, base, admin, map[string]any{"name": "Mail", "channel": "smtp", "recipients": []string{"not-an-address"}},
		map[string]string{"Idempotency-Key": "wh-org-create-mail-003"}), "/recipients")

	// Read, concurrency control and update.
	h.want(h.request(http.MethodGet, base+"/"+subscriptionID, member, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodGet, base+"/whs_missing", admin, nil, nil), 404, "NOT_FOUND")
	read := h.request(http.MethodGet, base+"/"+subscriptionID, admin, nil, nil)
	h.want(read, 200, "")
	h.expect(read.etag == created.etag && read.body["secretPrefix"] == "org-si", "read masks the secret: %s", read.raw)
	if _, leaked := read.body["secret"]; leaked {
		h.t.Fatalf("no read returns the secret: %s", read.raw)
	}
	h.want(h.request(http.MethodPatch, base+"/"+subscriptionID, admin, map[string]any{"name": "x"}, nil), 428, "PRECONDITION_REQUIRED")
	h.want(h.request(http.MethodPatch, base+"/"+subscriptionID, admin, map[string]any{"name": "x"}, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
	h.want(h.request(http.MethodPatch, base+"/"+subscriptionID, admin, map[string]any{"channel": "slack"}, map[string]string{"If-Match": read.etag}), 422, "VALIDATION_FAILED")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+wecomID, admin, map[string]any{"recipients": []string{"ops@example.test"}}, map[string]string{"If-Match": h.etagOf(base + "/" + wecomID)}), "/recipients")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+mailID, admin, map[string]any{"targetUrl": target}, map[string]string{"If-Match": h.etagOf(base + "/" + mailID)}), "/targetUrl")
	updated := h.request(http.MethodPatch, base+"/"+subscriptionID, admin, map[string]any{"name": "Renamed", "enabled": false,
		"eventFilters": map[string]any{"business": []string{"document.expired"}, "raw": true}}, map[string]string{"If-Match": read.etag})
	h.want(updated, 200, "")
	nextVersion := updated.body["metadataVersion"].(string)
	h.expect(nextVersion != version && updated.etag == `"`+nextVersion+`"` && updated.body["name"] == "Renamed" && updated.body["enabled"] == false, "updated: %s", updated.raw)
	filters := updated.body["eventFilters"].(map[string]any)
	h.expect(filters["raw"] == true && len(filters["business"].([]any)) == 1, "filters replaced: %s", updated.raw)
	auditCount := `SELECT count(*)::text FROM organization_change_audit WHERE organization_id='wh_org1' AND operation='notification-subscription-update'`
	h.expect(h.scalar(auditCount) == "1", "one update is audited")
	noOp := h.request(http.MethodPatch, base+"/"+subscriptionID, admin, map[string]any{"name": "Renamed"}, map[string]string{"If-Match": updated.etag})
	h.want(noOp, 200, "")
	h.expect(noOp.etag == updated.etag && h.scalar(auditCount) == "1", "a no-op keeps the ETag and the ledger")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+mailID, admin, map[string]any{"recipients": []string{"ops@example.test", "not-an-address"}},
		map[string]string{"If-Match": h.etagOf(base + "/" + mailID)}), "/recipients")
	h.expect(h.scalar(`SELECT metadata_version FROM webhook_subscriptions WHERE id=$1`, mailID) == mailSubscription["metadataVersion"], "a rejected update changes nothing")
	replaced := h.request(http.MethodPatch, base+"/"+mailID, admin, map[string]any{"recipients": []string{"ops@example.test", "qa@example.test"}},
		map[string]string{"If-Match": h.etagOf(base + "/" + mailID)})
	h.want(replaced, 200, "")
	h.expect(len(replaced.body["recipients"].([]any)) == 2 && replaced.body["targetUrl"] == nil,
		"the recipient list is replaced under its creation rules: %s", replaced.raw)

	// Secret rotation returns a new plaintext exactly once.
	h.want(h.requestRaw(http.MethodPost, base+"/"+wecomID+"/secret-rotations", admin, []byte(`{"x":1}`), nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodPost, base+"/"+subscriptionID+"/secret-rotations", member, nil, nil), 403, "FORBIDDEN")
	rotated := h.request(http.MethodPost, base+"/"+subscriptionID+"/secret-rotations", admin, nil, nil)
	h.want(rotated, 200, "")
	newSecret := rotated.body["secret"].(string)
	h.expect(newSecret != secret && len(newSecret) >= 32 && rotated.body["secretPrefix"] == newSecret[:6], "rotation: %s", rotated.raw)
	h.expect(h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='wh_org1' AND operation='notification-subscription-rotate'`) == "1", "rotation is audited")
	afterRotate := h.request(http.MethodGet, base+"/"+subscriptionID, admin, nil, nil)
	h.want(afterRotate, 200, "")
	h.expect(afterRotate.body["secretPrefix"] == newSecret[:6] && afterRotate.etag == rotated.etag, "reads show the new mask and version: %s", afterRotate.raw)

	// Test delivery: one synthetic row, single attempt, audited, never retried.
	// Both body-less POSTs answer a body with the generic 400.
	h.want(h.requestRaw(http.MethodPost, base+"/"+subscriptionID+"/tests", admin, []byte(`{"x":1}`), nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodPost, base+"/"+subscriptionID+"/tests", member, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodPost, base+"/"+subscriptionID+"/tests", foreign, nil, nil), 404, "NOT_FOUND")
	tested := h.request(http.MethodPost, base+"/"+subscriptionID+"/tests", admin, nil, nil)
	h.want(tested, 202, "")
	deliveryID := tested.body["deliveryId"].(string)
	h.expect(tested.body["state"] == "pending", "a test delivery starts pending: %s", tested.raw)
	h.expect(h.scalar(`SELECT state||'|'||attempts||'|'||max_attempts||'|'||is_test::text||'|'||event_kind||'|'||COALESCE(event_id,'') FROM webhook_deliveries WHERE id=$1`, deliveryID) ==
		"pending|0|1|true|subscription.test|", "synthetic delivery row")
	h.expect(h.scalar(`SELECT (payload->>'kind')||'|'||(payload->>'summary') FROM webhook_deliveries WHERE id=$1`, deliveryID) ==
		"subscription.test|Org Admin 触发了一条测试通知：Renamed", "synthetic event envelope")
	h.expect(!strings.Contains(h.scalar(`SELECT payload::text FROM webhook_deliveries WHERE id=$1`, deliveryID), newSecret), "the payload never carries the secret")
	// The Organization ledger carries no Project and pairs every envelope with
	// its audit row: identity, actor, operation, mutation and time all repeat.
	const orgEventTail = "|false|true|true|true|true"
	h.expect(h.scalar(orgLedgerRow, "wh_org1", "notification-subscription-test", afterRotate.body["metadataVersion"].(string)) ==
		"true|core.notification-settings.change.v1|1|wh_org1|"+admin+"|notification-subscription-test|created|true|"+subscriptionID+orgEventTail, "test audit event")
	h.expect(h.scalar(orgLedgerRow, "wh_org1", "notification-subscription-create", version) ==
		"true|core.notification-settings.change.v1|1|wh_org1|"+admin+"|notification-subscription-create|created|true|"+subscriptionID+orgEventTail, "creation audit event")

	// Disabling the settings makes the email channel undeliverable.
	h.want(h.request(http.MethodPut, smtpPath, admin, map[string]any{
		"host": "smtp2.example.test", "port": 465, "fromAddress": "notify@example.test", "security": "tls", "enabled": false,
	}, nil), 200, "")
	h.wantPointer(h.request(http.MethodPost, base, admin, map[string]any{"name": "Mail", "channel": "smtp", "recipients": []string{"ops@example.test"}},
		map[string]string{"Idempotency-Key": "wh-org-create-mail-004"}), "/smtp")
	h.wantPointer(h.request(http.MethodPost, base+"/"+mailID+"/tests", admin, nil, nil), "/smtp")
	h.expect(h.scalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1`, mailID) == "0", "a refused test enqueues nothing")

	// Delivery records: newest first, filterable, bound to the Organization.
	h.exec(`INSERT INTO webhook_deliveries(id, subscription_id, organization_id, event_type, event_kind, payload, state, attempts, max_attempts, created_at)
		VALUES ('whd_wh_dead', $1, 'wh_org1', 'core.change.v1', NULL, '{}'::jsonb, 'dead', 1, 1, clock_timestamp() - interval '2 hours'),
		       ('whd_wh_ok', $2, 'wh_org1', 'notification.event.v1', 'revision.submitted', '{}'::jsonb, 'succeeded', 2, 8, clock_timestamp() - interval '1 hour')`, subscriptionID, wecomID)
	h.want(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries", member, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?state=unknown", admin, nil, nil), 400, "MALFORMED_REQUEST")
	records := h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries", admin, nil, nil)
	h.want(records, 200, "")
	list := h.items(records)
	h.expect(len(list) == 3 && list[0]["deliveryId"] == deliveryID && list[1]["deliveryId"] == "whd_wh_ok" && list[2]["deliveryId"] == "whd_wh_dead",
		"newest first: %s", records.raw)
	h.expect(list[0]["isTest"] == true && list[0]["eventKind"] == "subscription.test" && list[0]["maxAttempts"] == float64(1), "test record: %s", records.raw)
	h.expect(list[1]["attempts"] == float64(2) && list[1]["isTest"] == false, "production record: %s", records.raw)
	h.expect(list[2]["eventKind"] == nil && list[2]["state"] == "dead", "raw record: %s", records.raw)
	if _, leaked := list[1]["payload"]; leaked {
		h.t.Fatalf("records never expose the payload: %s", records.raw)
	}
	dead := h.items(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?state=dead", admin, nil, nil))
	h.expect(len(dead) == 1 && dead[0]["deliveryId"] == "whd_wh_dead", "state filter")
	wecomOnly := h.items(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?channel=wecom", admin, nil, nil))
	h.expect(len(wecomOnly) == 1 && wecomOnly[0]["deliveryId"] == "whd_wh_ok", "channel filter")
	h.expect(len(h.items(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?subscriptionId=whs_unknown", admin, nil, nil))) == 0,
		"an unknown subscription is an empty page")
	page := h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?limit=2", admin, nil, nil)
	cursor, _ := page.body["nextCursor"].(string)
	h.expect(len(h.items(page)) == 2 && cursor != "", "first page: %s", page.raw)
	h.want(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?limit=1&cursor="+cursor, admin, nil, nil), 400, "INVALID_CURSOR")
	h.want(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?limit=2&cursor="+cursor, "wh_admin2", nil, nil), 400, "INVALID_CURSOR")
	rest := h.items(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?limit=2&cursor="+cursor, admin, nil, nil))
	h.expect(len(rest) == 1 && rest[0]["deliveryId"] == "whd_wh_dead", "second page: %s", page.raw)
	subscriptions := h.items(h.request(http.MethodGet, base, admin, nil, nil))
	h.expect(len(subscriptions) == 3, "three Organization subscriptions: %d", len(subscriptions))
	first := h.request(http.MethodGet, base+"?limit=2", admin, nil, nil)
	subscriptionCursor, _ := first.body["nextCursor"].(string)
	h.expect(len(h.items(first)) == 2 && subscriptionCursor != "", "subscription first page")
	h.want(h.request(http.MethodGet, base+"?limit=1&cursor="+subscriptionCursor, admin, nil, nil), 400, "INVALID_CURSOR")
	h.want(h.request(http.MethodGet, base+"?limit=2&cursor="+subscriptionCursor, "wh_admin2", nil, nil), 400, "INVALID_CURSOR")
	h.expect(len(h.items(h.request(http.MethodGet, base+"?limit=2&cursor="+subscriptionCursor, admin, nil, nil))) == 1, "subscription second page")

	// Deletion removes the subscription, its records and its creation intent.
	h.want(h.request(http.MethodDelete, base+"/"+subscriptionID, member, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodDelete, base+"/whs_missing", admin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodDelete, base+"/"+subscriptionID, admin, nil, nil), 204, "")
	h.want(h.request(http.MethodGet, base+"/"+subscriptionID, admin, nil, nil), 404, "NOT_FOUND")
	h.expect(h.scalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1`, subscriptionID) == "0", "records follow the subscription")
	h.expect(h.scalar(`SELECT count(*)::text FROM webhook_subscription_create_requests WHERE subscription_id=$1`, subscriptionID) == "0", "the creation intent follows the subscription")
	h.expect(h.scalar(orgLedgerRow, "wh_org1", "notification-subscription-delete", afterRotate.body["metadataVersion"]) ==
		"true|core.notification-settings.change.v1|1|wh_org1|"+admin+"|notification-subscription-delete|deleted|true|"+subscriptionID+orgEventTail, "deletion audit event")
	afterDelete := h.request(http.MethodPost, base, admin, createBody, idempotent)
	h.want(afterDelete, 201, "")
	h.expect(afterDelete.body["subscription"].(map[string]any)["subscriptionId"] != subscriptionID, "a replay after the delete is a fresh request")
	h.want(h.request(http.MethodDelete, base+"/"+afterDelete.body["subscription"].(map[string]any)["subscriptionId"].(string), admin, nil, nil), 204, "")
	h.want(h.request(http.MethodDelete, base+"/"+mailID, admin, nil, nil), 204, "")
}

// etagOf reads the current strong ETag of one subscription.
func (h *webhookHarness) etagOf(path string) string {
	h.t.Helper()
	return h.request(http.MethodGet, path, "wh_admin", nil, nil).etag
}
