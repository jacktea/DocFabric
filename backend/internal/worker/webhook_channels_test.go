package worker

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/ai"
)

const testWebhookSecret = "whsec_0123456789abcdef"

func testDispatcher(t *testing.T) (*webhookDispatcher, []byte) {
	t.Helper()
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 1)
	}
	return &webhookDispatcher{
		client:             ai.NewSSRFSafeHTTPClient(true, false, 2*time.Second),
		secretKey:          key,
		allowLoopback:      true,
		allowPlaintextSMTP: true,
		timeout:            2 * time.Second,
		now:                func() time.Time { return time.Unix(1765958400, 0).UTC() },
	}, key
}

func testPayload() []byte {
	return []byte(`{"kind":"revision.submitted","organizationId":"org_1","projectId":"prj_1",
"target":{"kind":"document","id":"doc_1","locale":"zh-CN","revision":7},
"actor":{"userId":"usr_1","displayName":"张三"},"title":"快速开始",
"summary":"张三提交了《快速开始》的修订 7 审阅","occurredAt":"2026-12-11T09:00:00Z",
"deepLink":"/projects/prj_1/documents/doc_1?revision=7"}`)
}

func testDelivery() webhookDelivery {
	return webhookDelivery{
		ID:             "whd_1",
		SubscriptionID: "whs_1",
		OrganizationID: "org_1",
		ProjectID:      "prj_1",
		EventType:      NotificationEventType,
		EventKind:      "revision.submitted",
		Payload:        testPayload(),
		Attempts:       0,
		MaxAttempts:    8,
	}
}

func testSubscription(channel, targetURL, secretEnvelope string) webhookSubscription {
	return webhookSubscription{
		ID:              "whs_1",
		OrganizationID:  "org_1",
		ProjectID:       "prj_1",
		Name:            "test",
		Channel:         channel,
		TargetURL:       targetURL,
		SecretEncrypted: secretEnvelope,
		Enabled:         true,
	}
}

func sealTestSecret(t *testing.T, key []byte, plain string) string {
	t.Helper()
	envelope, err := ai.SealSecretWithAAD(key, plain, ai.NotificationSecretAAD)
	if err != nil {
		t.Fatalf("seal secret: %v", err)
	}
	return envelope
}

func TestWebhookChannelSendsSignedEnvelope(t *testing.T) {
	dispatcher, key := testDispatcher(t)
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

	envelope := sealTestSecret(t, key, testWebhookSecret)
	outcome := dispatcher.Send(context.Background(),
		testSubscription("webhook", server.URL, envelope), testDelivery())
	if !outcome.Succeeded || outcome.StatusCode != http.StatusNoContent {
		t.Fatalf("webhook delivery failed: %+v", outcome)
	}
	got := <-captured
	timestamp := got.headers.Get("X-DocFabric-Timestamp")
	if timestamp != "1765958400" {
		t.Fatalf("timestamp header = %q", timestamp)
	}
	if want := webhookSignature(testWebhookSecret, 1765958400, got.body); got.headers.Get(webhookSignatureHeader) != want {
		t.Fatalf("signature header %q, want %q", got.headers.Get(webhookSignatureHeader), want)
	}
	if got.headers.Get("X-DocFabric-Signature-Version") != "v1" ||
		got.headers.Get("X-DocFabric-Delivery") != "whd_1" ||
		got.headers.Get("X-DocFabric-Event") != "revision.submitted" ||
		got.headers.Get("User-Agent") != webhookUserAgent ||
		got.headers.Get("Content-Type") != "application/json" {
		t.Fatalf("unexpected webhook headers: %v", got.headers)
	}
	var envelopeBody struct {
		Version        int             `json:"version"`
		DeliveryID     string          `json:"deliveryId"`
		Event          string          `json:"event"`
		EventKind      *string         `json:"eventKind"`
		SubscriptionID string          `json:"subscriptionId"`
		OccurredAt     string          `json:"occurredAt"`
		Payload        json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(got.body, &envelopeBody); err != nil {
		t.Fatalf("envelope is not JSON: %v", err)
	}
	if envelopeBody.Version != 1 || envelopeBody.DeliveryID != "whd_1" ||
		envelopeBody.Event != NotificationEventType || envelopeBody.SubscriptionID != "whs_1" ||
		envelopeBody.OccurredAt != "2026-12-11T09:00:00Z" ||
		envelopeBody.EventKind == nil || *envelopeBody.EventKind != "revision.submitted" {
		t.Fatalf("unexpected envelope: %+v", envelopeBody)
	}
	if strings.Contains(string(got.body), "super-secret") {
		t.Fatalf("envelope must not carry channel credentials")
	}
}

func TestWebhookChannelRawEventUsesNullKind(t *testing.T) {
	dispatcher, key := testDispatcher(t)
	captured := make(chan []byte, 1)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		captured <- body
		writer.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	delivery := testDelivery()
	delivery.EventType = "core.change.v1"
	delivery.EventKind = ""
	delivery.Payload = []byte(`{"id":"evt","eventType":"core.change.v1","operation":"draft-save","target":{"kind":"document","id":"doc_1"},"occurredAt":"2026-12-11T09:00:00Z"}`)
	outcome := dispatcher.Send(context.Background(),
		testSubscription("webhook", server.URL, sealTestSecret(t, key, testWebhookSecret)), delivery)
	if !outcome.Succeeded {
		t.Fatalf("raw delivery failed: %+v", outcome)
	}
	body := string(<-captured)
	if !strings.Contains(body, `"eventKind":null`) {
		t.Fatalf("raw event envelope must carry a null eventKind: %s", body)
	}
	if !strings.Contains(body, `"event":"core.change.v1"`) {
		t.Fatalf("raw event envelope lost its event type: %s", body)
	}
}

func TestWebhookChannelRequiresSecretAndBlocksSSRF(t *testing.T) {
	dispatcher, _ := testDispatcher(t)
	outcome := dispatcher.Send(context.Background(),
		testSubscription("webhook", "https://example.test/hook", ""), testDelivery())
	if outcome.ErrorCode != errorCodeChannelConfigInvalid || webhookRetryable(outcome.ErrorCode) {
		t.Fatalf("missing secret must be a terminal config error: %+v", outcome)
	}

	outcome = dispatcher.Send(context.Background(),
		testSubscription("webhook", "http://169.254.169.254/latest/meta-data", sealTestSecret(t, dispatcher.secretKey, "x")),
		testDelivery())
	if outcome.ErrorCode != errorCodeSSRFBlocked || webhookRetryable(outcome.ErrorCode) {
		t.Fatalf("metadata endpoint must be SSRF-blocked: %+v", outcome)
	}

	blocked := &webhookDispatcher{
		client:    ai.NewSSRFSafeHTTPClient(false, false, time.Second),
		secretKey: dispatcher.secretKey,
		timeout:   time.Second,
		now:       time.Now,
	}
	outcome = blocked.Send(context.Background(),
		testSubscription("webhook", "http://127.0.0.1:9/hook", sealTestSecret(t, blocked.secretKey, "x")),
		testDelivery())
	if outcome.ErrorCode != errorCodeSSRFBlocked {
		t.Fatalf("loopback must be blocked when not explicitly allowed: %+v", outcome)
	}
}

func TestWebhookChannelRejectsRedirects(t *testing.T) {
	dispatcher, key := testDispatcher(t)
	redirect := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		http.Redirect(writer, request, "/elsewhere", http.StatusFound)
	}))
	defer redirect.Close()
	outcome := dispatcher.Send(context.Background(),
		testSubscription("webhook", redirect.URL, sealTestSecret(t, key, testWebhookSecret)), testDelivery())
	if outcome.Succeeded || outcome.ErrorCode != errorCodeChannelConfigInvalid {
		t.Fatalf("redirect must fail as a terminal config error: %+v", outcome)
	}
}

func TestFeishuChannelSignsTimestamp(t *testing.T) {
	dispatcher, key := testDispatcher(t)
	secret := "feishu-secret"
	captured := make(chan map[string]any, 1)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
			t.Errorf("decode feishu body: %v", err)
		}
		captured <- body
		_, _ = writer.Write([]byte(`{"code":0,"msg":"success"}`))
	}))
	defer server.Close()
	outcome := dispatcher.Send(context.Background(),
		testSubscription("feishu", server.URL, sealTestSecret(t, key, secret)), testDelivery())
	if !outcome.Succeeded {
		t.Fatalf("feishu delivery failed: %+v", outcome)
	}
	body := <-captured
	if body["msg_type"] != "text" {
		t.Fatalf("feishu msg_type = %v", body["msg_type"])
	}
	content, _ := body["content"].(map[string]any)
	text, _ := content["text"].(string)
	if !strings.Contains(text, "【DocFabric】") || !strings.Contains(text, "/projects/prj_1/documents/doc_1") {
		t.Fatalf("feishu text lost template or deep link: %q", text)
	}
	if body["timestamp"] != "1765958400" {
		t.Fatalf("feishu timestamp = %v", body["timestamp"])
	}
	want := feishuSignature(secret, "1765958400")
	if body["sign"] != want {
		t.Fatalf("feishu sign = %v, want %s", body["sign"], want)
	}
	// Independent recomputation of the Feishu custom-bot primitive: the signing
	// string is the HMAC key and the message is empty.
	mac := hmac.New(sha256.New, []byte("1765958400\n"+secret))
	independent := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	if body["sign"] != independent {
		t.Fatalf("feishu sign = %v, independently recomputed %s", body["sign"], independent)
	}
}

func TestWeComChannelAndBusinessCode(t *testing.T) {
	dispatcher, _ := testDispatcher(t)
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		captured = map[string]any{}
		_ = json.NewDecoder(request.Body).Decode(&captured)
		_, _ = writer.Write([]byte(`{"errcode":0,"errmsg":"ok"}`))
	}))
	defer server.Close()
	outcome := dispatcher.Send(context.Background(),
		testSubscription("wecom", server.URL+"?key=abc", ""), testDelivery())
	if !outcome.Succeeded {
		t.Fatalf("wecom delivery failed: %+v", outcome)
	}
	if captured["msgtype"] != "text" {
		t.Fatalf("wecom msgtype = %v", captured["msgtype"])
	}
	text, _ := captured["text"].(map[string]any)
	if content, _ := text["content"].(string); !strings.Contains(content, "/projects/prj_1/documents/doc_1") {
		t.Fatalf("wecom content lost deep link: %q", content)
	}

	rejected := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		_, _ = writer.Write([]byte(`{"errcode":93000,"errmsg":"invalid webhook url https://qyapi.weixin.qq.com?key=leak"}`))
	}))
	defer rejected.Close()
	outcome = dispatcher.Send(context.Background(),
		testSubscription("wecom", rejected.URL, ""), testDelivery())
	if outcome.ErrorCode != errorCodeChannelResponseBad || webhookRetryable(outcome.ErrorCode) {
		t.Fatalf("wecom business error must be a terminal response error: %+v", outcome)
	}
	if strings.Contains(outcome.ErrorMessage, "key=leak") {
		t.Fatalf("response message leaked a query string: %q", outcome.ErrorMessage)
	}
}

func TestDingTalkChannelSignsURL(t *testing.T) {
	dispatcher, key := testDispatcher(t)
	secret := "dingtalk-secret"
	type capture struct {
		timestamp string
		sign      string
		token     string
		body      map[string]any
	}
	captured := make(chan capture, 1)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(request.Body).Decode(&body)
		query := request.URL.Query()
		captured <- capture{
			timestamp: query.Get("timestamp"),
			sign:      query.Get("sign"),
			token:     query.Get("access_token"),
			body:      body,
		}
		_, _ = writer.Write([]byte(`{"errcode":0,"errmsg":"ok"}`))
	}))
	defer server.Close()
	outcome := dispatcher.Send(context.Background(),
		testSubscription("dingtalk", server.URL+"?access_token=token-value", sealTestSecret(t, key, secret)),
		testDelivery())
	if !outcome.Succeeded {
		t.Fatalf("dingtalk delivery failed: %+v", outcome)
	}
	got := <-captured
	if got.token != "token-value" {
		t.Fatalf("existing query lost: %+v", got)
	}
	if got.timestamp != "1765958400000" {
		t.Fatalf("dingtalk timestamp must be milliseconds: %q", got.timestamp)
	}
	if want := channelSignature(secret, got.timestamp+"\n"+secret); got.sign != want {
		t.Fatalf("dingtalk sign = %q, want %q", got.sign, want)
	}
	if got.body["msgtype"] != "markdown" {
		t.Fatalf("dingtalk msgtype = %v", got.body["msgtype"])
	}
	markdown, _ := got.body["markdown"].(map[string]any)
	if title, _ := markdown["title"].(string); !strings.Contains(title, "张三提交了") {
		t.Fatalf("dingtalk title = %q", title)
	}
	if text, _ := markdown["text"].(string); !strings.Contains(text, "/projects/prj_1/documents/doc_1") {
		t.Fatalf("dingtalk text lost deep link: %q", text)
	}
}

func TestSlackChannelAndOKFalse(t *testing.T) {
	dispatcher, _ := testDispatcher(t)
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		captured = map[string]any{}
		_ = json.NewDecoder(request.Body).Decode(&captured)
		_, _ = writer.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	outcome := dispatcher.Send(context.Background(),
		testSubscription("slack", server.URL, ""), testDelivery())
	if !outcome.Succeeded {
		t.Fatalf("slack delivery failed: %+v", outcome)
	}
	if captured["mrkdwn"] != true {
		t.Fatalf("slack mrkdwn = %v", captured["mrkdwn"])
	}
	if text, _ := captured["text"].(string); !strings.Contains(text, "/projects/prj_1/documents/doc_1") {
		t.Fatalf("slack text lost deep link: %q", text)
	}

	rejected := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		_, _ = writer.Write([]byte(`{"ok":false,"error":"invalid_payload"}`))
	}))
	defer rejected.Close()
	outcome = dispatcher.Send(context.Background(),
		testSubscription("slack", rejected.URL, ""), testDelivery())
	if outcome.ErrorCode != errorCodeChannelResponseBad || webhookRetryable(outcome.ErrorCode) {
		t.Fatalf("slack ok=false must be a terminal response error: %+v", outcome)
	}

	invalidJSON := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		_, _ = writer.Write([]byte(`not-json`))
	}))
	defer invalidJSON.Close()
	outcome = dispatcher.Send(context.Background(),
		testSubscription("slack", invalidJSON.URL, ""), testDelivery())
	if outcome.ErrorCode != errorCodeChannelResponseBad {
		t.Fatalf("invalid JSON must map to CHANNEL_RESPONSE_INVALID: %+v", outcome)
	}
}

func TestHTTPStatusAuthenticationFailureIsTerminal(t *testing.T) {
	dispatcher, key := testDispatcher(t)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	outcome := dispatcher.Send(context.Background(),
		testSubscription("webhook", server.URL, sealTestSecret(t, key, testWebhookSecret)), testDelivery())
	if outcome.ErrorCode != errorCodeChannelAuthFailed || outcome.StatusCode != http.StatusUnauthorized {
		t.Fatalf("401 must map to CHANNEL_AUTH_FAILED: %+v", outcome)
	}
	if webhookRetryable(outcome.ErrorCode) {
		t.Fatalf("401 must not be retried")
	}
}

func TestSMTPConfigValidation(t *testing.T) {
	base := smtpSettings{
		Host: "smtp.example.test", Port: 587, FromAddress: "noreply@example.test",
		Security: "starttls", Enabled: true,
	}
	subscription := testSubscription("smtp", "", "")
	subscription.Recipients = []string{"ops@example.test"}
	cases := []struct {
		name     string
		settings smtpSettings
		mutate   func(*webhookSubscription, *webhookDispatcher)
	}{
		{name: "disabled", settings: func() smtpSettings { s := base; s.Enabled = false; return s }()},
		{name: "missing host", settings: func() smtpSettings { s := base; s.Host = ""; return s }()},
		{name: "missing from", settings: func() smtpSettings { s := base; s.FromAddress = ""; return s }()},
		{name: "plaintext disallowed", settings: func() smtpSettings { s := base; s.Security = "none"; return s }(),
			mutate: func(_ *webhookSubscription, d *webhookDispatcher) { d.allowPlaintextSMTP = false }},
		{name: "no recipients", settings: base,
			mutate: func(s *webhookSubscription, _ *webhookDispatcher) { s.Recipients = nil }},
		{name: "missing password", settings: func() smtpSettings { s := base; s.Username = "user"; return s }()},
		{name: "unreadable password", settings: func() smtpSettings {
			s := base
			s.Username = "user"
			s.PasswordEncrypted = "v1.bm90LXJlYWw.bm90LXJlYWw"
			return s
		}()},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dispatcher, _ := testDispatcher(t)
			dispatcher.smtpSettings = func(context.Context, string) (smtpSettings, error) {
				return tc.settings, nil
			}
			sub := subscription
			if tc.mutate != nil {
				tc.mutate(&sub, dispatcher)
			}
			outcome := dispatcher.Send(context.Background(), sub, testDelivery())
			if outcome.ErrorCode != errorCodeChannelConfigInvalid || webhookRetryable(outcome.ErrorCode) {
				t.Fatalf("expected terminal CHANNEL_CONFIG_INVALID, got %+v", outcome)
			}
		})
	}
}

func TestSMTPFailureClassification(t *testing.T) {
	cases := []struct {
		code      int
		wantCode  string
		retryable bool
	}{
		{535, errorCodeChannelAuthFailed, false},
		{534, errorCodeChannelAuthFailed, false},
		{530, errorCodeChannelAuthFailed, false},
		{451, errorCodeChannelUnavailable, true},
		{550, errorCodeChannelConfigInvalid, false},
	}
	for _, tc := range cases {
		code, _ := classifySMTPFailure(&textproto.Error{Code: tc.code, Msg: "smtp error"})
		if code != tc.wantCode {
			t.Fatalf("smtp %d mapped to %s, want %s", tc.code, code, tc.wantCode)
		}
		if webhookRetryable(code) != tc.retryable {
			t.Fatalf("smtp %d retryable = %v, want %v", tc.code, webhookRetryable(code), tc.retryable)
		}
	}
}

// fakeSMTPServer is a minimal RFC 5321 capture server: EHLO, MAIL, RCPT, DATA,
// QUIT. It never authenticates, which covers the plaintext test path.
type fakeSMTPServer struct {
	address string
	data    chan string
}

func startFakeSMTPServer(t *testing.T) *fakeSMTPServer {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen smtp: %v", err)
	}
	server := &fakeSMTPServer{address: listener.Addr().String(), data: make(chan string, 1)}
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		reader := textproto.NewReader(bufio.NewReader(conn))
		writer := textproto.NewWriter(bufio.NewWriter(conn))
		_ = writer.PrintfLine("220 fake ESMTP")
		for {
			line, err := reader.ReadLine()
			if err != nil {
				return
			}
			command := strings.ToUpper(line)
			switch {
			case strings.HasPrefix(command, "EHLO"), strings.HasPrefix(command, "HELO"):
				_ = writer.PrintfLine("250-fake")
				_ = writer.PrintfLine("250 OK")
			case strings.HasPrefix(command, "MAIL FROM"), strings.HasPrefix(command, "RCPT TO"):
				_ = writer.PrintfLine("250 OK")
			case command == "DATA":
				_ = writer.PrintfLine("354 end with <CRLF>.<CRLF>")
				var body strings.Builder
				for {
					dataLine, err := reader.ReadLine()
					if err != nil {
						return
					}
					if dataLine == "." {
						break
					}
					body.WriteString(dataLine)
					body.WriteString("\n")
				}
				server.data <- body.String()
				_ = writer.PrintfLine("250 queued")
			case command == "QUIT":
				_ = writer.PrintfLine("221 bye")
				return
			default:
				_ = writer.PrintfLine("250 OK")
			}
		}
	}()
	t.Cleanup(func() { _ = listener.Close() })
	return server
}

func TestSMTPSendsRenderedMessage(t *testing.T) {
	server := startFakeSMTPServer(t)
	host, portText, err := net.SplitHostPort(server.address)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	dispatcher, _ := testDispatcher(t)
	dispatcher.smtpSettings = func(context.Context, string) (smtpSettings, error) {
		return smtpSettings{
			Host: host, Port: port, FromAddress: "noreply@example.test", FromName: "DocFabric",
			Security: "none", Enabled: true,
		}, nil
	}
	subscription := testSubscription("smtp", "", "")
	subscription.Recipients = []string{"ops@example.test", "oncall@example.test"}
	outcome := dispatcher.Send(context.Background(), subscription, testDelivery())
	if !outcome.Succeeded {
		t.Fatalf("smtp delivery failed: %+v", outcome)
	}
	mail := <-server.data
	for _, needle := range []string{
		"To: ops@example.test, oncall@example.test",
		"Subject: ",
		"Content-Type: text/plain; charset=UTF-8",
		"【DocFabric】张三提交了《快速开始》的修订 7 审阅",
		"/projects/prj_1/documents/doc_1",
	} {
		if !strings.Contains(mail, needle) {
			t.Fatalf("smtp message missing %q:\n%s", needle, mail)
		}
	}
	for _, line := range strings.Split(mail, "\n") {
		if strings.HasPrefix(line, "Subject: ") {
			decoded, err := new(mime.WordDecoder).DecodeHeader(strings.TrimPrefix(line, "Subject: "))
			if err != nil {
				t.Fatalf("decode subject: %v", err)
			}
			if !strings.HasPrefix(decoded, "【DocFabric】") {
				t.Fatalf("decoded subject = %q", decoded)
			}
		}
	}
}
