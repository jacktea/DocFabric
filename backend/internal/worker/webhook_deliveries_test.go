package worker

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestWebhookBackoffSequence(t *testing.T) {
	want := []time.Duration{
		30 * time.Second,
		2 * time.Minute,
		10 * time.Minute,
		30 * time.Minute,
		2 * time.Hour,
		6 * time.Hour,
		12 * time.Hour,
		24 * time.Hour,
	}
	for index, expected := range want {
		attempts := index + 1
		if got := WebhookBackoff(attempts); got != expected {
			t.Fatalf("WebhookBackoff(%d) = %s, want %s", attempts, got, expected)
		}
	}
	if got := WebhookBackoff(9); got != 24*time.Hour {
		t.Fatalf("attempts beyond the schedule must reuse the final delay, got %s", got)
	}
	if got := WebhookBackoff(0); got != 30*time.Second {
		t.Fatalf("attempt 0 must fall back to the first delay, got %s", got)
	}
}

func TestWebhookStatusClassification(t *testing.T) {
	cases := []struct {
		status    int
		code      string
		retryable bool
	}{
		{http.StatusUnauthorized, errorCodeChannelAuthFailed, false},
		{http.StatusForbidden, errorCodeChannelAuthFailed, false},
		{http.StatusTooManyRequests, errorCodeChannelRateLimited, true},
		{http.StatusRequestTimeout, errorCodeChannelUnavailable, true},
		{http.StatusTooEarly, errorCodeChannelUnavailable, true},
		{http.StatusInternalServerError, errorCodeChannelUnavailable, true},
		{http.StatusBadGateway, errorCodeChannelUnavailable, true},
		{http.StatusBadRequest, errorCodeChannelConfigInvalid, false},
		{http.StatusNotFound, errorCodeChannelConfigInvalid, false},
		{http.StatusMethodNotAllowed, errorCodeChannelConfigInvalid, false},
		{http.StatusGone, errorCodeChannelConfigInvalid, false},
		{http.StatusRequestEntityTooLarge, errorCodeChannelConfigInvalid, false},
		{http.StatusUnsupportedMediaType, errorCodeChannelConfigInvalid, false},
		{http.StatusUnprocessableEntity, errorCodeChannelConfigInvalid, false},
		{http.StatusFound, errorCodeChannelConfigInvalid, false},
	}
	for _, tc := range cases {
		code := errorCodeFromStatus(tc.status)
		if code != tc.code {
			t.Fatalf("status %d mapped to %s, want %s", tc.status, code, tc.code)
		}
		if got := webhookRetryable(code); got != tc.retryable {
			t.Fatalf("webhookRetryable(%s) = %v, want %v", code, got, tc.retryable)
		}
	}
	if webhookRetryable(errorCodeSSRFBlocked) || webhookRetryable(errorCodeChannelAuthFailed) ||
		webhookRetryable(errorCodeChannelConfigInvalid) || webhookRetryable(errorCodeChannelResponseBad) ||
		webhookRetryable(errorCodePayloadTooLarge) {
		t.Fatalf("non-retryable codes must be classified as terminal")
	}
}

func TestWebhookSignatureCanBeRecomputed(t *testing.T) {
	secret := "whsec_0123456789abcdef"
	body := []byte(`{"version":1,"deliveryId":"whd_1","payload":{"kind":"revision.submitted"}}`)
	timestamp := int64(1765958400)
	got := webhookSignature(secret, timestamp, body)
	if !strings.HasPrefix(got, "sha256=") {
		t.Fatalf("signature missing sha256 prefix: %q", got)
	}
	mac := hmac.New(sha256.New, []byte(secret))
	fmt.Fprintf(mac, "%d.", timestamp)
	mac.Write(body)
	want := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	if got != want {
		t.Fatalf("signature = %s, want %s", got, want)
	}
	// The timestamp is part of the signed message: replay under another
	// timestamp must not verify.
	if webhookSignature(secret, timestamp+1, body) == got {
		t.Fatalf("signature must bind the timestamp")
	}
}

func TestChannelSignatureUsesSecretAsKey(t *testing.T) {
	secret := "feishu-secret"
	timestamp := "1765958400"
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(timestamp + "\n" + secret))
	want := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	if got := channelSignature(secret, timestamp+"\n"+secret); got != want {
		t.Fatalf("channel signature = %s, want %s", got, want)
	}
}

func TestTruncateKeepingDeepLink(t *testing.T) {
	deepLink := "/projects/prj_1/documents/doc_1"
	text := "【DocFabric】" + strings.Repeat("很长的摘要", 600) + "\n目标：文档\n" + deepLink
	for _, limit := range []int{4096, 20000, 40000} {
		got := truncateKeepingDeepLink(text, deepLink, limit)
		if count := len([]rune(got)); count > limit {
			t.Fatalf("limit %d produced %d runes", limit, count)
		}
	}
	small := truncateKeepingDeepLink(text, deepLink, 80)
	if !strings.HasSuffix(small, "\n"+deepLink) {
		t.Fatalf("deep link was not preserved: %q", small)
	}
	if len([]rune(small)) > 80 {
		t.Fatalf("truncated message exceeds 80 runes: %d", len([]rune(small)))
	}
	short := "【DocFabric】ok\n" + deepLink
	if got := truncateKeepingDeepLink(short, deepLink, 4096); got != short {
		t.Fatalf("short message changed: %q", got)
	}
}

func TestSanitizeErrorMessage(t *testing.T) {
	raw := "dial https://example.test/hook?access_token=super-secret&sign=abc failed\n\nline\twith\x00control"
	got := sanitizeErrorMessage(raw, 1000)
	if strings.Contains(got, "super-secret") || strings.Contains(got, "access_token") {
		t.Fatalf("query string leaked into %q", got)
	}
	if strings.ContainsAny(got, "\n\t\x00") {
		t.Fatalf("control characters survived: %q", got)
	}
	if len([]rune(sanitizeErrorMessage(strings.Repeat("事", 50), 10))) != 10 {
		t.Fatalf("error truncation must cap rune count")
	}
}

func TestRenderNotificationAndRawMessages(t *testing.T) {
	payload := []byte(`{"kind":"revision.submitted","organizationId":"org_1","projectId":"prj_1",
"target":{"kind":"document","id":"doc_1","locale":"zh-CN","revision":7},
"actor":{"userId":"usr_1","displayName":"张三"},"title":"快速开始",
"summary":"张三提交了《快速开始》的修订 7 审阅","occurredAt":"2026-12-11T09:00:00Z",
"deepLink":"/projects/prj_1/documents/doc_1?revision=7"}`)
	rendered := renderNotificationMessage(NotificationEventType, "revision.submitted", payload)
	text := rendered.text()
	for _, needle := range []string{"【DocFabric】张三提交了《快速开始》的修订 7 审阅", "目标：快速开始", "操作：张三", "/projects/prj_1/documents/doc_1"} {
		if !strings.Contains(text, needle) {
			t.Fatalf("rendered text %q missing %q", text, needle)
		}
	}

	raw := []byte(`{"id":"evt","eventType":"core.change.v1","projectId":"prj_1","actorId":"usr_9",
"operation":"draft-save","change":"updated","target":{"kind":"document_working_copy","id":"doc_1"},
"occurredAt":"2026-12-11T09:00:00Z"}`)
	rendered = renderNotificationMessage("core.change.v1", "", raw)
	if !strings.Contains(rendered.summary, "core.change.v1") ||
		!strings.Contains(rendered.summary, "draft-save") ||
		!strings.Contains(rendered.title, "document_working_copy") {
		t.Fatalf("raw event rendered incorrectly: %+v", rendered)
	}
	if rendered.actor != "usr_9" {
		t.Fatalf("raw actor = %q", rendered.actor)
	}
}

func TestAppendQuerySignature(t *testing.T) {
	signed, err := appendQuerySignature(
		"https://oapi.dingtalk.com/robot/send?access_token=token-value", "1765958400000", "ab+/cd=")
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(signed)
	if err != nil {
		t.Fatal(err)
	}
	query := parsed.Query()
	if query.Get("access_token") != "token-value" {
		t.Fatalf("existing query lost: %s", signed)
	}
	if query.Get("timestamp") != "1765958400000" {
		t.Fatalf("timestamp missing: %s", signed)
	}
	if query.Get("sign") != "ab+/cd=" {
		t.Fatalf("signature not decoded as a query value: %s", signed)
	}
	withoutQuery, err := appendQuerySignature("https://example.test/hook", "17", "sig")
	if err != nil {
		t.Fatal(err)
	}
	parsedWithout, err := url.Parse(withoutQuery)
	if err != nil {
		t.Fatal(err)
	}
	if parsedWithout.Query().Get("timestamp") != "17" || parsedWithout.Query().Get("sign") != "sig" {
		t.Fatalf("query parameters missing: %s", withoutQuery)
	}
}
