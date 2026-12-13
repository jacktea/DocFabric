package worker

// Real-database webhook / expiry tests. They run only when
// DOCFABRIC_WORKER_DB_TEST=1 is set; `pnpm worker:smoke` provides the migrated
// disposable database. Without the flag they skip like db_test.go.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/ai"
)

func cleanupWebhookFixture(t *testing.T, pool *pgxpool.Pool, prefix string) {
	t.Helper()
	ctx := context.Background()
	// Publication snapshots and build terminal rows carry immutability
	// triggers; test cleanup bypasses them on its own session so the disposable
	// database stays isolated between tests.
	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatalf("acquire cleanup connection: %v", err)
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, `SET session_replication_role = replica`); err != nil {
		t.Fatalf("bypass cleanup triggers: %v", err)
	}
	defer func() {
		_, _ = conn.Exec(context.Background(), `SET session_replication_role = origin`)
	}()
	statements := []string{
		`DELETE FROM webhook_deliveries WHERE organization_id = $1`,
		`DELETE FROM outbox_events WHERE project_id = $1`,
		`DELETE FROM publication_build_inbox WHERE build_id LIKE $1 || '-%'`,
		`DELETE FROM publication_builds WHERE project_id = $1`,
		`DELETE FROM publications WHERE project_id = $1`,
		`DELETE FROM sites WHERE project_id = $1`,
		`DELETE FROM webhook_subscriptions WHERE organization_id = $1`,
		`DELETE FROM notification_smtp_settings WHERE organization_id = $1`,
		`DELETE FROM document_working_copies WHERE document_id LIKE $1 || '-%'`,
		`DELETE FROM document_variants WHERE document_id LIKE $1 || '-%'`,
		`DELETE FROM documents WHERE project_id = $1`,
		`DELETE FROM spaces WHERE project_id = $1`,
		`DELETE FROM projects WHERE id = $1`,
		`DELETE FROM organizations WHERE id = $1`,
		`DELETE FROM users WHERE id = $1 || '-user'`,
	}
	for _, statement := range statements {
		if _, err := conn.Exec(ctx, statement, prefix); err != nil {
			t.Fatalf("cleanup %q: %v", statement, err)
		}
	}
}

func seedWebhookBase(t *testing.T, pool *pgxpool.Pool, prefix string) {
	t.Helper()
	ctx := context.Background()
	exec := func(statement string, args ...any) {
		if _, err := pool.Exec(ctx, statement, args...); err != nil {
			t.Fatalf("seed %q: %v", statement, err)
		}
	}
	cleanupWebhookFixture(t, pool, prefix)
	t.Cleanup(func() { cleanupWebhookFixture(t, pool, prefix) })
	exec(`INSERT INTO users (id, display_name) VALUES ($1 || '-user', 'Smoke User')`, prefix)
	exec(`INSERT INTO organizations (id, name) VALUES ($1, $2)`, prefix, prefix)
	exec(`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version)
VALUES ($1, $2, $3, 'en', 'smoke')`, prefix, prefix, prefix)
}

func insertWebhookSubscription(t *testing.T, pool *pgxpool.Pool, id, organization, project, channel string,
	targetURL string, recipients []string, secretEnvelope string, businessKinds ...string,
) {
	t.Helper()
	filters, err := json.Marshal(map[string]any{"business": businessKinds, "raw": false})
	if err != nil {
		t.Fatal(err)
	}
	var projectArg any
	if project != "" {
		projectArg = project
	}
	var targetArg any
	if targetURL != "" {
		targetArg = targetURL
	}
	var recipientsArg any
	if recipients != nil {
		recipientsArg = recipients
	}
	var secretArg any
	if secretEnvelope != "" {
		secretArg = secretEnvelope
	}
	if _, err := pool.Exec(context.Background(), `
INSERT INTO webhook_subscriptions
(id, organization_id, project_id, name, channel, target_url, recipients, event_filters,
 secret_encrypted, created_by_user_id, metadata_version)
VALUES ($1, $2, $3, $9, $4, $5, $6, $7::jsonb, $8, $10, 'smoke')`,
		id, organization, projectArg, channel, targetArg, recipientsArg, filters, secretArg, id, organization+"-user"); err != nil {
		t.Fatalf("insert subscription %s: %v", id, err)
	}
}

func insertNotificationDelivery(t *testing.T, pool *pgxpool.Pool, id, subscriptionID, organization, project, kind, payload string, maxAttempts int, createdAt time.Time) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
INSERT INTO webhook_deliveries
(id, subscription_id, organization_id, project_id, event_type, event_kind, payload,
 state, attempts, max_attempts, available_at, created_at)
VALUES ($1, $2, $3, $4, 'notification.event.v1', $5, $6::jsonb, 'pending', 0, $7, clock_timestamp(), $8)`,
		id, subscriptionID, organization, project, kind, payload, maxAttempts, createdAt); err != nil {
		t.Fatalf("insert delivery %s: %v", id, err)
	}
}

// insertTestDelivery seeds the one-shot subscription-test row: is_test=true,
// max_attempts=1 and no event_id (Spec §5.1).
func insertTestDelivery(t *testing.T, pool *pgxpool.Pool, id, subscriptionID, organization, project, kind, payload string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
INSERT INTO webhook_deliveries
(id, subscription_id, organization_id, project_id, event_type, event_kind, payload,
 state, attempts, max_attempts, available_at, created_at, is_test)
VALUES ($1, $2, $3, $4, 'notification.event.v1', $5, $6::jsonb, 'pending', 0, 1,
        clock_timestamp(), clock_timestamp(), true)`,
		id, subscriptionID, organization, project, kind, payload); err != nil {
		t.Fatalf("insert test delivery %s: %v", id, err)
	}
}

func notificationPayload(kind, project, document string) string {
	return fmt.Sprintf(`{"kind":%q,"organizationId":%q,"projectId":%q,
"target":{"kind":"document","id":%q},"actor":{"userId":"usr_1","displayName":"张三"},
"title":"快速开始","summary":"张三提交了审阅","occurredAt":"2026-12-11T09:00:00Z",
"deepLink":"/projects/%s/documents/%s"}`, kind, project, project, document, project, document)
}

func deliveryState(t *testing.T, pool *pgxpool.Pool, id string) (state string, attempts, maxAttempts int, status *int, errorCode *string) {
	t.Helper()
	err := pool.QueryRow(context.Background(), `
SELECT state, attempts, max_attempts, response_status, error_code
FROM webhook_deliveries WHERE id = $1`, id).Scan(&state, &attempts, &maxAttempts, &status, &errorCode)
	if err != nil {
		t.Fatalf("read delivery %s: %v", id, err)
	}
	return state, attempts, maxAttempts, status, errorCode
}

func TestWebhookDeliveryClaimSuccessSignsAndCompletes(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whok"
	seedWebhookBase(t, pool, prefix)
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 3)
	}
	envelope, err := ai.SealSecretWithAAD(key, testWebhookSecret, ai.NotificationSecretAAD)
	if err != nil {
		t.Fatal(err)
	}
	type capture struct {
		headers http.Header
		body    []byte
	}
	captured := make(chan capture, 1)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		captured <- capture{headers: request.Header.Clone(), body: body}
		writer.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "webhook", server.URL, nil, envelope, "revision.submitted")
	insertNotificationDelivery(t, pool, prefix+"-del", prefix+"-sub", prefix, prefix,
		"revision.submitted", notificationPayload("revision.submitted", prefix, prefix+"-doc"), 2, time.Now())

	cfg := Config{
		WebhookTimeout:         2 * time.Second,
		WebhookAllowLoopback:   true,
		OIDCSecretKey:          key,
		WebhookPollInterval:    10 * time.Millisecond,
		WebhookRetentionDays:   30,
		WebhookCleanupInterval: time.Hour,
	}
	runtime := NewWebhookRuntime(pool, cfg, NewLogger("error"))
	runtime.backoff = func(int) time.Duration { return 0 }
	claimed, err := runtime.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	state, attempts, _, status, errorCode := deliveryState(t, pool, prefix+"-del")
	if state != "succeeded" || attempts != 1 || status == nil || *status != http.StatusNoContent || errorCode != nil {
		t.Fatalf("unexpected delivery state: state=%s attempts=%d status=%v error=%v", state, attempts, status, errorCode)
	}
	var completed, lastAttempt bool
	if err := pool.QueryRow(context.Background(), `
SELECT completed_at IS NOT NULL, last_attempt_at IS NOT NULL FROM webhook_deliveries WHERE id = $1`,
		prefix+"-del").Scan(&completed, &lastAttempt); err != nil {
		t.Fatal(err)
	}
	if !completed || !lastAttempt {
		t.Fatalf("terminal timestamps missing: completed=%v lastAttempt=%v", completed, lastAttempt)
	}

	got := <-captured
	timestamp := got.headers.Get("X-DocFabric-Timestamp")
	if timestamp == "" {
		t.Fatalf("missing timestamp header")
	}
	var unix int64
	if _, err := fmt.Sscanf(timestamp, "%d", &unix); err != nil {
		t.Fatalf("timestamp header %q: %v", timestamp, err)
	}
	if want := webhookSignature(testWebhookSecret, unix, got.body); got.headers.Get(webhookSignatureHeader) != want {
		t.Fatalf("signature header does not verify: got %q want %q", got.headers.Get(webhookSignatureHeader), want)
	}
}

func TestWebhookDeliveryRetriesThenDeadLetters(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whretry"
	seedWebhookBase(t, pool, prefix)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "slack", server.URL, nil, "", "revision.submitted")
	insertNotificationDelivery(t, pool, prefix+"-del", prefix+"-sub", prefix, prefix,
		"revision.submitted", notificationPayload("revision.submitted", prefix, prefix+"-doc"), 2, time.Now())

	cfg := Config{WebhookTimeout: 2 * time.Second, WebhookAllowLoopback: true, WebhookPollInterval: 10 * time.Millisecond}
	runtime := NewWebhookRuntime(pool, cfg, NewLogger("error"))
	runtime.backoff = func(int) time.Duration { return 0 }

	if claimed, err := runtime.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("first attempt failed: claimed=%v err=%v", claimed, err)
	}
	state, attempts, _, status, errorCode := deliveryState(t, pool, prefix+"-del")
	if state != "pending" || attempts != 1 || status == nil || *status != http.StatusInternalServerError ||
		errorCode == nil || *errorCode != errorCodeChannelUnavailable {
		t.Fatalf("retry state wrong: state=%s attempts=%d status=%v code=%v", state, attempts, status, errorCode)
	}
	if claimed, err := runtime.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("second attempt failed: claimed=%v err=%v", claimed, err)
	}
	state, attempts, _, _, errorCode = deliveryState(t, pool, prefix+"-del")
	if state != "dead" || attempts != 2 || errorCode == nil || *errorCode != errorCodeChannelUnavailable {
		t.Fatalf("dead state wrong: state=%s attempts=%d code=%v", state, attempts, errorCode)
	}
	if claimed, _ := runtime.ProcessOne(context.Background()); claimed {
		t.Fatalf("dead delivery must not be claimed again")
	}
}

func TestWebhookDeliveryNonRetryableDiesImmediately(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whauth"
	seedWebhookBase(t, pool, prefix)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "wecom", server.URL, nil, "", "revision.submitted")
	insertNotificationDelivery(t, pool, prefix+"-del", prefix+"-sub", prefix, prefix,
		"revision.submitted", notificationPayload("revision.submitted", prefix, prefix+"-doc"), 8, time.Now())

	cfg := Config{WebhookTimeout: 2 * time.Second, WebhookAllowLoopback: true, WebhookPollInterval: 10 * time.Millisecond}
	runtime := NewWebhookRuntime(pool, cfg, NewLogger("error"))
	if claimed, err := runtime.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("attempt failed: claimed=%v err=%v", claimed, err)
	}
	state, attempts, _, status, errorCode := deliveryState(t, pool, prefix+"-del")
	if state != "dead" || attempts != 1 || status == nil || *status != http.StatusUnauthorized ||
		errorCode == nil || *errorCode != errorCodeChannelAuthFailed {
		t.Fatalf("401 must dead-letter on the first attempt: state=%s attempts=%d status=%v code=%v",
			state, attempts, status, errorCode)
	}
}

func TestWebhookTestDeliveryDiesAfterOneFailure(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whtest"
	seedWebhookBase(t, pool, prefix)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "slack", server.URL, nil, "", "revision.submitted")
	insertTestDelivery(t, pool, prefix+"-del", prefix+"-sub", prefix, prefix,
		"subscription.test", notificationPayload("revision.submitted", prefix, prefix+"-doc"))

	cfg := Config{WebhookTimeout: 2 * time.Second, WebhookAllowLoopback: true, WebhookPollInterval: 10 * time.Millisecond}
	runtime := NewWebhookRuntime(pool, cfg, NewLogger("error"))
	if claimed, err := runtime.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("test delivery attempt failed: claimed=%v err=%v", claimed, err)
	}
	state, attempts, maxAttempts, _, errorCode := deliveryState(t, pool, prefix+"-del")
	if state != "dead" || attempts != 1 || maxAttempts != 1 || errorCode == nil || *errorCode != errorCodeChannelUnavailable {
		t.Fatalf("one-shot test delivery must dead-letter immediately: state=%s attempts=%d max=%d code=%v",
			state, attempts, maxAttempts, errorCode)
	}
	if claimed, _ := runtime.ProcessOne(context.Background()); claimed {
		t.Fatal("a dead test delivery must not be claimed again")
	}
}

func TestWebhookMaxAttemptsConfigCapsFanoutRetries(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whcap"
	seedWebhookBase(t, pool, prefix)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "slack", server.URL, nil, "", "revision.submitted")
	// The fan-out rows default to 8; the deployment switch must shorten the
	// effective budget without mutating the stored column.
	insertNotificationDelivery(t, pool, prefix+"-del", prefix+"-sub", prefix, prefix,
		"revision.submitted", notificationPayload("revision.submitted", prefix, prefix+"-doc"), 8, time.Now())

	cfg := Config{
		WebhookTimeout:       2 * time.Second,
		WebhookAllowLoopback: true,
		WebhookPollInterval:  10 * time.Millisecond,
		WebhookMaxAttempts:   2,
	}
	runtime := NewWebhookRuntime(pool, cfg, NewLogger("error"))
	runtime.backoff = func(int) time.Duration { return 0 }
	if claimed, err := runtime.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("first attempt failed: claimed=%v err=%v", claimed, err)
	}
	if state, attempts, _, _, _ := deliveryState(t, pool, prefix+"-del"); state != "pending" || attempts != 1 {
		t.Fatalf("first attempt state=%s attempts=%d, want pending/1", state, attempts)
	}
	if claimed, err := runtime.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("second attempt failed: claimed=%v err=%v", claimed, err)
	}
	state, attempts, storedMax, _, _ := deliveryState(t, pool, prefix+"-del")
	if state != "dead" || attempts != 2 || storedMax != 8 {
		t.Fatalf("config cap must dead-letter at 2 while the row keeps max=8: state=%s attempts=%d stored_max=%d",
			state, attempts, storedMax)
	}
}

func TestWebhookShutdownCancellationDoesNotCountAttempt(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whcancel"
	seedWebhookBase(t, pool, prefix)
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		started <- struct{}{}
		<-release
		writer.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "slack", server.URL, nil, "", "revision.submitted")
	insertNotificationDelivery(t, pool, prefix+"-del", prefix+"-sub", prefix, prefix,
		"revision.submitted", notificationPayload("revision.submitted", prefix, prefix+"-doc"), 8, time.Now())

	cfg := Config{WebhookTimeout: 2 * time.Second, WebhookAllowLoopback: true, WebhookPollInterval: 10 * time.Millisecond}
	runtime := NewWebhookRuntime(pool, cfg, NewLogger("error"))
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan struct {
		claimed bool
		err     error
	}, 1)
	go func() {
		claimed, err := runtime.ProcessOne(ctx)
		result <- struct {
			claimed bool
			err     error
		}{claimed, err}
	}()
	<-started
	cancel()
	got := <-result
	close(release)
	if got.err != nil || got.claimed {
		t.Fatalf("cancelled attempt must roll back silently: claimed=%v err=%v", got.claimed, got.err)
	}
	state, attempts, _, status, errorCode := deliveryState(t, pool, prefix+"-del")
	if state != "pending" || attempts != 0 || status != nil || errorCode != nil {
		t.Fatalf("cancellation counted an attempt: state=%s attempts=%d status=%v code=%v", state, attempts, status, errorCode)
	}
	var lastAttempt *time.Time
	if err := pool.QueryRow(context.Background(), `
SELECT last_attempt_at FROM webhook_deliveries WHERE id = $1`, prefix+"-del").Scan(&lastAttempt); err != nil {
		t.Fatal(err)
	}
	if lastAttempt != nil {
		t.Fatalf("cancellation wrote last_attempt_at: %v", *lastAttempt)
	}
}

func TestWebhookSMTPDeliveryReadsSettingsInClaimTransaction(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whsmtp"
	seedWebhookBase(t, pool, prefix)
	server := startFakeSMTPServer(t)
	host, portText, err := net.SplitHostPort(server.address)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `
INSERT INTO notification_smtp_settings
(organization_id, host, port, from_address, security, enabled, metadata_version)
VALUES ($1, $2, $3, 'noreply@example.test', 'none', true, 'smoke')`, prefix, host, port); err != nil {
		t.Fatalf("seed smtp settings: %v", err)
	}
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "smtp", "",
		[]string{"ops@example.test"}, "", "revision.submitted")
	insertNotificationDelivery(t, pool, prefix+"-del", prefix+"-sub", prefix, prefix,
		"revision.submitted", notificationPayload("revision.submitted", prefix, prefix+"-doc"), 8, time.Now())

	// WebhookAllowPlaintextSMTP stays off: the loopback host exception must
	// allow the local capture server, and the settings must come from the claim
	// transaction rather than a second pool connection.
	cfg := Config{WebhookTimeout: 5 * time.Second, WebhookAllowLoopback: true, WebhookPollInterval: 10 * time.Millisecond}
	runtime := NewWebhookRuntime(pool, cfg, NewLogger("error"))
	if claimed, err := runtime.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("smtp attempt failed: claimed=%v err=%v", claimed, err)
	}
	if state, attempts, _, _, errorCode := deliveryState(t, pool, prefix+"-del"); state != "succeeded" || attempts != 1 || errorCode != nil {
		t.Fatalf("smtp delivery state=%s attempts=%d code=%v, want succeeded/1/nil", state, attempts, errorCode)
	}
	select {
	case mail := <-server.data:
		if !strings.Contains(mail, "/projects/"+prefix+"/documents/"+prefix+"-doc") {
			t.Fatalf("smtp body lost the deep link:\n%s", mail)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("fake smtp server received no message")
	}
}

func TestWebhookRetentionDeletesOnlyOldTerminalRows(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whclean"
	seedWebhookBase(t, pool, prefix)
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "slack", "https://example.test/hook", nil, "", "revision.submitted")
	ctx := context.Background()
	insert := func(id, state string, createdAt time.Time) {
		t.Helper()
		var completed any
		if state != "pending" {
			completed = time.Now()
		}
		if _, err := pool.Exec(ctx, `
INSERT INTO webhook_deliveries
(id, subscription_id, organization_id, project_id, event_type, event_kind, payload,
 state, attempts, max_attempts, available_at, completed_at, created_at)
VALUES ($1, $2, $3, $3, 'notification.event.v1', 'revision.submitted', '{}'::jsonb,
        $4, 1, 8, clock_timestamp(), $5, $6)`,
			id, prefix+"-sub", prefix, state, completed, createdAt); err != nil {
			t.Fatalf("insert delivery %s: %v", id, err)
		}
	}
	old := time.Now().AddDate(0, 0, -40)
	insert(prefix+"-old-succeeded", "succeeded", old)
	insert(prefix+"-old-dead", "dead", old)
	insert(prefix+"-old-pending", "pending", old)
	insert(prefix+"-recent-succeeded", "succeeded", time.Now().AddDate(0, 0, -1))

	deleted, err := CleanupWebhookDeliveries(ctx, pool, 30)
	if err != nil {
		t.Fatalf("cleanup: %v", err)
	}
	if deleted != 2 {
		t.Fatalf("cleanup deleted %d rows, want 2", deleted)
	}
	remaining := map[string]bool{}
	rows, err := pool.Query(ctx, `SELECT id FROM webhook_deliveries WHERE subscription_id = $1`, prefix+"-sub")
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		remaining[id] = true
	}
	rows.Close()
	if remaining[prefix+"-old-succeeded"] || remaining[prefix+"-old-dead"] {
		t.Fatalf("expired terminal rows survived: %v", remaining)
	}
	if !remaining[prefix+"-old-pending"] || !remaining[prefix+"-recent-succeeded"] {
		t.Fatalf("pending or recent rows were deleted: %v", remaining)
	}
}

func TestExpiryScanIsIdempotentAndRequiresSubscription(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whexp"
	seedWebhookBase(t, pool, prefix)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO spaces (id, project_id, name, metadata_version, slug)
VALUES ($1, $2, 'Space', 'smoke', $3)`, prefix+"-space", prefix, prefix+"-space"); err != nil {
		t.Fatalf("seed space: %v", err)
	}
	// Sub-microsecond digits on purpose: the envelope text must agree with the
	// stored column instead of depending on how the driver rounds them away.
	now := time.Date(2026, 12, 11, 9, 0, 0, 654321987, time.UTC)
	insertDocument := func(id, title string, reviewDate, expirationDate any) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO documents (id, project_id, space_id, metadata_version, review_date, expiration_date)
VALUES ($1, $2, $3, 'smoke', $4, $5)`, id, prefix, prefix+"-space", reviewDate, expirationDate); err != nil {
			t.Fatalf("seed document %s: %v", id, err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO document_variants (document_id, locale) VALUES ($1, 'en')`, id); err != nil {
			t.Fatalf("seed variant %s: %v", id, err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO document_working_copies (document_id, locale, version, title, audience, body)
VALUES ($1, 'en', 'wc', $2, 'Customer', '{}'::jsonb)`, id, title); err != nil {
			t.Fatalf("seed working copy %s: %v", id, err)
		}
	}
	insertDocument(prefix+"-expiring", "即将过期文档", now.AddDate(0, 0, 10), nil)
	insertDocument(prefix+"-expired", "已过期文档", nil, now.AddDate(0, 0, -1))

	if emitted, err := EmitDocumentExpiryEvents(ctx, pool, 30, now); err != nil || emitted != 0 {
		t.Fatalf("no subscription must emit nothing: emitted=%d err=%v", emitted, err)
	}
	insertWebhookSubscription(t, pool, prefix+"-sub", prefix, prefix, "slack",
		"https://example.test/hook", nil, "", "document.expiring", "document.expired")

	emitted, err := EmitDocumentExpiryEvents(ctx, pool, 30, now)
	if err != nil {
		t.Fatalf("expiry scan: %v", err)
	}
	if emitted != 2 {
		t.Fatalf("first scan emitted %d events, want 2", emitted)
	}
	replayed, err := EmitDocumentExpiryEvents(ctx, pool, 30, now)
	if err != nil {
		t.Fatalf("expiry replay: %v", err)
	}
	if replayed != 0 {
		t.Fatalf("replayed scan emitted %d duplicate events", replayed)
	}
	rows, err := pool.Query(ctx, `
SELECT id, payload, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
FROM outbox_events
WHERE project_id = $1 AND event_type = 'notification.event.v1'
ORDER BY id`, prefix)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	seen := map[string]notificationEventPayload{}
	for rows.Next() {
		var id, occurredAt string
		var raw []byte
		if err := rows.Scan(&id, &raw, &occurredAt); err != nil {
			t.Fatal(err)
		}
		var payload notificationEventPayload
		if err := json.Unmarshal(raw, &payload); err != nil {
			t.Fatalf("payload %s: %v", id, err)
		}
		if payload.OccurredAt != occurredAt || !notificationTimePattern.MatchString(payload.OccurredAt) {
			t.Fatalf("payload %s occurredAt %q differs from the stored %q", id, payload.OccurredAt, occurredAt)
		}
		seen[id] = payload
	}
	if len(seen) != 2 {
		t.Fatalf("notification events = %d, want 2: %v", len(seen), seen)
	}
	expiring, ok := seen["expiry_"+prefix+"-expiring_expiring_2026-12-21"]
	if !ok {
		t.Fatalf("deterministic expiring id missing: %v", seen)
	}
	if expiring.Kind != "document.expiring" || expiring.Target.Kind != "document" ||
		expiring.Target.ID != prefix+"-expiring" || expiring.Title != "即将过期文档" ||
		!strings.Contains(expiring.Summary, "review_date 2026-12-21") ||
		expiring.DeepLink != "/projects/"+prefix+"/documents/"+prefix+"-expiring" {
		t.Fatalf("unexpected expiring payload: %+v", expiring)
	}
	expired, ok := seen["expiry_"+prefix+"-expired_expired_2026-12-10"]
	if !ok {
		t.Fatalf("deterministic expired id missing: %v", seen)
	}
	if expired.Kind != "document.expired" || !strings.Contains(expired.Summary, "expiration_date 2026-12-10") {
		t.Fatalf("unexpected expired payload: %+v", expired)
	}

	// Extending the review date generates a distinct date-scoped eventID instead of being silently suppressed.
	if _, err := pool.Exec(ctx, `UPDATE documents SET review_date = $2 WHERE id = $1`,
		prefix+"-expiring", now.AddDate(0, 0, 14).Format(time.DateOnly)); err != nil {
		t.Fatalf("reschedule review_date: %v", err)
	}
	rescheduled, err := EmitDocumentExpiryEvents(ctx, pool, 30, now)
	if err != nil || rescheduled != 1 {
		t.Fatalf("expected 1 new event after extending review_date, got %d err=%v", rescheduled, err)
	}
}

func TestFinishDeadBuildEmitsSiteBuildFailedNotification(t *testing.T) {
	pool := requireDatabase(t)
	const prefix = "whbf"
	seedWebhookBase(t, pool, prefix)
	ctx := context.Background()
	siteID := prefix + "-site"
	publicationID := prefix + "-pub"
	buildID := prefix + "-build"
	actorID := prefix + "-user"
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, statement, args...); err != nil {
			t.Fatalf("seed %q: %v", statement, err)
		}
	}
	exec(`INSERT INTO sites (id, project_id, owner_user_id, draft, metadata_version, organization_id, slug)
VALUES ($1, $2, $3, '{}'::jsonb, 'smoke', $2, $4)`, siteID, prefix, actorID, prefix)
	exec(`INSERT INTO publications (id, site_id, project_id, manifest, effective_theme, summary, created_by, metadata_version, snapshot_no)
VALUES ($1, $2, $3, $4::jsonb, '{}'::jsonb, '{}'::jsonb, $5, 'smoke', 1)`,
		publicationID, siteID, prefix, fmt.Sprintf(
			`{"schema":"publication","version":3,"publicationId":%q,"site":{"siteId":%q,"projectId":%q,"name":"Smoke Site"}}`,
			publicationID, siteID, prefix), actorID)
	exec(`INSERT INTO publication_builds (id, publication_id, site_id, project_id, created_by, metadata_version, state, build_no)
VALUES ($1, $2, $3, $4, $5, 'smoke', 'queued', 1)`, buildID, publicationID, siteID, prefix, actorID)

	payload := fmt.Sprintf(`{"id":"%s-evt","eventType":"core.change.v1","schemaVersion":1,"projectId":%q,
"actorId":%q,"mutationId":"0123456789012345678901234567890123456789012","operation":"publication-build-create",
"occurredAt":"2026-12-11T09:00:00Z","change":"created","target":{"kind":"publication_build","id":%q},
"versions":{"metadataVersion":"smoke"}}`, prefix, prefix, actorID, buildID)
	event := Event{
		ID: prefix + "-evt", Type: CoreChangeEventType, ProjectID: prefix,
		AggregateID: buildID, Payload: []byte(payload),
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := finishDeadBuild(ctx, tx, event); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatalf("finishDeadBuild: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatalf("commit: %v", err)
	}

	var state, buildError string
	if err := pool.QueryRow(ctx, `SELECT state, error FROM publication_builds WHERE id = $1`, buildID).
		Scan(&state, &buildError); err != nil {
		t.Fatal(err)
	}
	if state != "failed" || buildError != "BUILD_INTERRUPTED" {
		t.Fatalf("build terminal state = %s/%s", state, buildError)
	}
	var inbox int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM publication_build_inbox WHERE build_id = $1`, buildID).Scan(&inbox); err != nil {
		t.Fatal(err)
	}
	if inbox != 1 {
		t.Fatalf("publication_build_inbox rows = %d, want 1", inbox)
	}
	var raw []byte
	var occurredAt string
	if err := pool.QueryRow(ctx, `
SELECT payload, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
FROM outbox_events
WHERE project_id = $1 AND event_type = 'notification.event.v1' AND aggregate_id = $2`,
		prefix, siteID).Scan(&raw, &occurredAt); err != nil {
		t.Fatalf("build failure notification missing: %v", err)
	}
	var notification notificationEventPayload
	if err := json.Unmarshal(raw, &notification); err != nil {
		t.Fatal(err)
	}
	if notification.OccurredAt != occurredAt || !notificationTimePattern.MatchString(notification.OccurredAt) {
		t.Fatalf("build failure occurredAt %q differs from the stored %q", notification.OccurredAt, occurredAt)
	}
	if notification.Kind != "site.build_failed" || notification.Target.Kind != "publication" ||
		notification.Target.ID != publicationID || notification.Title != "Smoke Site" ||
		notification.Summary != "站点构建失败" || notification.Actor.UserID != actorID ||
		notification.Actor.DisplayName != "Smoke User" ||
		notification.DeepLink != "/projects/"+prefix+"/sites?siteId="+siteID+"&siteTab=publications" {
		t.Fatalf("unexpected build failure payload: %+v", notification)
	}
}

// P8-R2 P0: Claim must capture LeaseUntil and Record/shutdown release must
// fence on (attempts, available_at) so a reclaimed delivery never turns into a
// zombie pending row with attempts == max_attempts and shutdown never breaks the
// new owner's lease.
func TestWebhookDeliveryFencedAfterLeaseTakeoverAndShutdown(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := "whfence"
	seedWebhookBase(t, pool, prefix)
	subID := prefix + "-sub"
	delID := prefix + "-del"
	insertWebhookSubscription(t, pool, subID, prefix, prefix, "webhook", "https://hooks.example.test/fence", nil, "", "revision.submitted")
	insertNotificationDelivery(t, pool, delID, subID, prefix, prefix, "revision.submitted",
		notificationPayload("revision.submitted", prefix, prefix+"-doc"), 2, time.Now().Add(-time.Minute))

	store := NewWebhookStore()
	tx1, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	claimed1, err := store.Claim(ctx, tx1, 2)
	if err != nil || claimed1 == nil || claimed1.ID != delID {
		_ = tx1.Rollback(ctx)
		t.Fatalf("worker 1 claim: delivery=%v err=%v", claimed1, err)
	}
	if err := tx1.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	// Simulate lease expiry and Worker B taking over the delivery.
	if _, err := pool.Exec(ctx, `UPDATE webhook_deliveries SET available_at = clock_timestamp() - interval '1 second' WHERE id = $1`, delID); err != nil {
		t.Fatal(err)
	}
	tx2, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	claimed2, err := store.Claim(ctx, tx2, 2)
	if err != nil || claimed2 == nil || claimed2.ID != delID {
		_ = tx2.Rollback(ctx)
		t.Fatalf("worker 2 claim: delivery=%v err=%v", claimed2, err)
	}
	if err := tx2.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	// Worker A finishes late and tries to record a retryable failure: fenced.
	recTx1, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	err = store.Record(ctx, recTx1, *claimed1, webhookFailure(502, errorCodeChannelUnavailable, "stale attempt"), time.Second, nil)
	_ = recTx1.Rollback(ctx)
	if !errors.Is(err, errWebhookDeliveryFenced) {
		t.Fatalf("expected errWebhookDeliveryFenced for stale worker 1 Record, got %v", err)
	}

	// Worker A shutdown release must NOT overwrite Worker B's lease.
	if _, err := pool.Exec(ctx, `
UPDATE webhook_deliveries
SET available_at = clock_timestamp()
WHERE id = $1 AND state = 'pending' AND attempts = $2 AND available_at = $3`,
		claimed1.ID, claimed1.Attempts, claimed1.LeaseUntil); err != nil {
		t.Fatal(err)
	}
	var currentLease time.Time
	if err := pool.QueryRow(ctx, `SELECT available_at FROM webhook_deliveries WHERE id = $1`, delID).Scan(&currentLease); err != nil {
		t.Fatal(err)
	}
	if !currentLease.Equal(claimed2.LeaseUntil) {
		t.Fatalf("worker 2 lease %v overwritten to %v", claimed2.LeaseUntil, currentLease)
	}

	// Worker B records failure #1 -> pending retry (attempts=1), then fails #2 -> dead (never zombie pending).
	recTx2, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Record(ctx, recTx2, *claimed2, webhookFailure(502, errorCodeChannelUnavailable, "attempt 1 failed"), time.Second, func(int) time.Duration { return 0 }); err != nil {
		_ = recTx2.Rollback(ctx)
		t.Fatalf("worker 2 record attempt 1: %v", err)
	}
	if err := recTx2.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	state, attempts, maxAttempts, _, _ := deliveryState(t, pool, delID)
	if state != "pending" || attempts != 1 || maxAttempts != 2 {
		t.Fatalf("after worker 2 failure 1: state=%s attempts=%d/%d", state, attempts, maxAttempts)
	}

	tx3, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	claimed3, err := store.Claim(ctx, tx3, 2)
	if err != nil || claimed3 == nil || claimed3.ID != delID {
		_ = tx3.Rollback(ctx)
		t.Fatalf("worker 2 re-claim: delivery=%v err=%v", claimed3, err)
	}
	if err := tx3.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	recTx3, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Record(ctx, recTx3, *claimed3, webhookFailure(502, errorCodeChannelUnavailable, "attempt 2 failed"), time.Second, nil); err != nil {
		_ = recTx3.Rollback(ctx)
		t.Fatalf("worker 2 record attempt 2: %v", err)
	}
	if err := recTx3.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	state, attempts, maxAttempts, _, _ = deliveryState(t, pool, delID)
	if state != "dead" || attempts != 2 || maxAttempts != 2 {
		t.Fatalf("expected clean dead terminal state after 2nd failure, got state=%s attempts=%d/%d", state, attempts, maxAttempts)
	}
}
