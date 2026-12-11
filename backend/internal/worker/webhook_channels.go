package worker

// Outbound notification channel adapters (ADR-071 / P3-T066, P3-T067).
//
// Only the Go standard library is used. Protocol fields follow the frozen
// specification (docs/design/outbound-webhooks-spec.md §6) and the public
// group-bot documentation:
//
//	Feishu custom bot:   {"msg_type":"text","content":{"text":...}} plus an
//	                     optional timestamp/sign pair.
//	WeCom bot:           {"msgtype":"text","text":{"content":...}} with the
//	                     webhook key embedded in the target URL.
//	DingTalk custom bot: {"msgtype":"markdown","markdown":{"title","text"}}
//	                     plus an optional URL timestamp(ms)/sign pair.
//	Slack incoming:      {"text":..., "mrkdwn":true}.
//
// Every adapter returns a closed-set error code. Nothing here logs or stores a
// secret, a target URL query string or a full response body.

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/smtp"
	"net/textproto"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/ai"
)

// Closed error-code set from migration 0005 (Spec §6.4).
const (
	errorCodeChannelConfigInvalid = "CHANNEL_CONFIG_INVALID"
	errorCodeChannelAuthFailed    = "CHANNEL_AUTH_FAILED"
	errorCodeChannelRateLimited   = "CHANNEL_RATE_LIMITED"
	errorCodeChannelUnavailable   = "CHANNEL_UNAVAILABLE"
	errorCodeChannelResponseBad   = "CHANNEL_RESPONSE_INVALID"
	errorCodeSSRFBlocked          = "SSRF_BLOCKED"
	errorCodePayloadTooLarge      = "PAYLOAD_TOO_LARGE"
	errorCodeInternal             = "INTERNAL_ERROR"
)

const (
	webhookUserAgent        = "docfabric-webhook/1"
	webhookSignatureHeader  = "X-DocFabric-Signature"
	webhookSignatureVersion = "v1"
	// Response bodies are only inspected for a business code; never read a
	// whole channel response into memory or into an error message.
	channelResponseReadLimit = 8 << 10
	// Per-channel text ceilings (Spec §6.2). Deep links survive truncation.
	// WeCom's official text.content limit is 2048 bytes (Spec §6.2 says 4096
	// characters; the adapter follows the stricter official byte limit).
	feishuTextLimit     = 4096
	wecomTextLimitBytes = 2048
	dingtalkTextLimit   = 20000
	slackTextLimit      = 40000
	// notificationTimeFormat is the wire form of occurredAt in the event
	// envelope: UTC with exactly six fractional digits, the same text the
	// emission triggers build and api/events/notification-event.schema.json
	// requires.
	notificationTimeFormat = "2006-01-02T15:04:05.000000Z07:00"
)

// notificationTimePattern is the occurredAt shape the formal envelope requires
// (api/events/notification-event.schema.json $defs/time).
var notificationTimePattern = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$`)

// notificationEventPayload is the durable business event envelope (§2.1). It
// is written by the database triggers and by the worker's build/expiry
// emitters, and is the payload snapshot stored on each delivery row.
type notificationEventPayload struct {
	Kind           string             `json:"kind"`
	OrganizationID string             `json:"organizationId"`
	ProjectID      string             `json:"projectId"`
	Target         notificationTarget `json:"target"`
	Actor          notificationActor  `json:"actor"`
	Title          string             `json:"title"`
	Summary        string             `json:"summary"`
	OccurredAt     string             `json:"occurredAt"`
	DeepLink       string             `json:"deepLink"`
}

type notificationTarget struct {
	Kind     string `json:"kind"`
	ID       string `json:"id"`
	Locale   string `json:"locale,omitempty"`
	Revision *int64 `json:"revision,omitempty"`
}

type notificationActor struct {
	UserID      string `json:"userId,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
}

// rawChangeEventPayload is the subset of the core.change.v1 envelope needed to
// render a raw-event notification. The full envelope belongs to
// api/events/change.schema.json and is forwarded verbatim as the payload.
type rawChangeEventPayload struct {
	EventType string `json:"eventType"`
	Operation string `json:"operation"`
	Change    string `json:"change"`
	ActorID   string `json:"actorId"`
	Target    struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
	} `json:"target"`
}

// renderedMessage is the channel-neutral notification text. summary drives the
// SMTP subject and the DingTalk markdown title.
type renderedMessage struct {
	summary  string
	title    string
	actor    string
	deepLink string
}

func renderNotificationMessage(eventType, eventKind string, payload []byte) renderedMessage {
	var message renderedMessage
	if eventType == NotificationEventType {
		var event notificationEventPayload
		if json.Unmarshal(payload, &event) == nil {
			message.summary = strings.TrimSpace(event.Summary)
			message.title = strings.TrimSpace(event.Title)
			message.actor = strings.TrimSpace(event.Actor.DisplayName)
			if message.actor == "" {
				message.actor = strings.TrimSpace(event.Actor.UserID)
			}
			message.deepLink = strings.TrimSpace(event.DeepLink)
		}
		if message.summary == "" {
			if eventKind != "" {
				message.summary = eventKind
			} else {
				message.summary = NotificationEventType
			}
		}
	} else {
		var event rawChangeEventPayload
		if json.Unmarshal(payload, &event) == nil {
			target := strings.TrimSpace(event.Target.Kind)
			if event.Target.ID != "" {
				target += " " + event.Target.ID
			}
			operation := strings.TrimSpace(event.Operation)
			if operation == "" {
				operation = strings.TrimSpace(event.Change)
			}
			message.summary = strings.TrimSpace(event.EventType)
			if message.summary == "" {
				message.summary = eventType
			}
			if operation != "" {
				message.summary += ": " + operation
			}
			if target != "" {
				message.summary += " " + target
			}
			message.title = target
			message.actor = strings.TrimSpace(event.ActorID)
		}
		if message.summary == "" {
			message.summary = eventType
		}
	}
	if message.title == "" {
		message.title = message.summary
	}
	return message
}

// text applies the frozen rendering template: header, target, actor, deep link.
func (m renderedMessage) text() string {
	lines := []string{"【DocFabric】" + m.summary}
	if m.title != "" {
		lines = append(lines, "目标："+m.title)
	}
	if m.actor != "" {
		lines = append(lines, "操作："+m.actor)
	}
	if m.deepLink != "" {
		lines = append(lines, m.deepLink)
	}
	return strings.Join(lines, "\n")
}

// truncateKeepingDeepLink bounds a rendered message by rune count while always
// keeping the deep link (the actionable part) intact.
func truncateKeepingDeepLink(text, deepLink string, limit int) string {
	if limit <= 0 || len([]rune(text)) <= limit {
		return text
	}
	suffix := ""
	if deepLink != "" {
		candidate := "\n" + deepLink
		if strings.HasSuffix(text, candidate) {
			suffix = candidate
		}
	}
	budget := limit - len([]rune(suffix))
	if budget < 1 {
		return truncateRunes(deepLink, limit)
	}
	body := strings.TrimSuffix(text, suffix)
	if budget == 1 {
		return "…" + suffix
	}
	return truncateRunes(body, budget-1) + "…" + suffix
}

func truncateRunes(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}

// truncateBytes bounds a message by UTF-8 byte length while always keeping the
// deep link. WeCom counts text.content in bytes, so CJK text must be cut on a
// rune boundary instead of a character count.
func truncateKeepingDeepLinkBytes(text, deepLink string, limitBytes int) string {
	if limitBytes <= 0 || len(text) <= limitBytes {
		return text
	}
	suffix := ""
	if deepLink != "" {
		candidate := "\n" + deepLink
		if strings.HasSuffix(text, candidate) {
			suffix = candidate
		}
	}
	budget := limitBytes - len(suffix)
	if budget < 1 {
		return truncateBytes(deepLink, limitBytes)
	}
	body := strings.TrimSuffix(text, suffix)
	if budget <= len("…") {
		// No room for both an ellipsis and the suffix; the deep link is the
		// actionable part and stays intact.
		return truncateBytes(deepLink, limitBytes)
	}
	return truncateBytes(body, budget-len("…")) + "…" + suffix
}

func truncateBytes(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	if len(value) <= limit {
		return value
	}
	// Cut at the last complete UTF-8 rune that fits.
	cut := limit
	for cut > 0 && !utf8.ValidString(value[:cut]) {
		cut--
	}
	return value[:cut]
}

var queryFragmentPattern = regexp.MustCompile(`\?[^\s"']*`)

// sanitizeErrorMessage makes a channel message safe for webhook_deliveries:
// single line, no query strings (target URLs carry channel keys), bounded.
func sanitizeErrorMessage(message string, limit int) string {
	message = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			return ' '
		case r < 0x20 || r == 0x7f:
			return -1
		default:
			return r
		}
	}, message)
	message = queryFragmentPattern.ReplaceAllString(message, "?[redacted]")
	message = strings.Join(strings.Fields(message), " ")
	return truncateRunes(message, limit)
}

// webhookSignature returns the §6.1 signature: HMAC-SHA256(secret,
// "<timestamp>.<raw body>") as lowercase hex with a sha256= prefix.
func webhookSignature(secret string, timestamp int64, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	fmt.Fprintf(mac, "%d.", timestamp)
	_, _ = mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// channelSignature returns base64(HMAC-SHA256(secret, message)), the DingTalk
// additional-signature primitive ("<timestamp>\n<secret>" signed with the
// secret as key).
func channelSignature(secret, message string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(message))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

// feishuSignature returns base64(HMAC-SHA256(key = "<timestamp>\n<secret>", message = "")).
// Feishu's custom-bot protocol uses the signing string itself as the HMAC key
// with an empty message, unlike DingTalk (see ADR-071 D5 / Spec §6.2).
func feishuSignature(secret, timestamp string) string {
	mac := hmac.New(sha256.New, []byte(timestamp+"\n"+secret))
	_, _ = mac.Write(nil)
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

// webhookEnvelope is the §2.2 delivery envelope for the generic channel.
type webhookEnvelope struct {
	Version        int             `json:"version"`
	DeliveryID     string          `json:"deliveryId"`
	Event          string          `json:"event"`
	EventKind      *string         `json:"eventKind"`
	SubscriptionID string          `json:"subscriptionId"`
	OccurredAt     string          `json:"occurredAt"`
	Payload        json.RawMessage `json:"payload"`
}

type channelResponseBody struct {
	ErrCode *int   `json:"errcode"`
	ErrMsg  string `json:"errmsg"`
	Code    *int   `json:"code"`
	Msg     string `json:"msg"`
	OK      *bool  `json:"ok"`
	Error   string `json:"error"`
}

type smtpSettings struct {
	OrganizationID    string
	Host              string
	Port              int
	Username          string
	PasswordEncrypted string
	FromAddress       string
	FromName          string
	Security          string
	Enabled           bool
}

// webhookDispatcher performs one delivery attempt for a claimed row. The DB
// settings loader is injected so channel behaviour is unit-testable without a
// database.
type webhookDispatcher struct {
	client             *http.Client
	secretKey          []byte
	allowLoopback      bool
	allowPlaintextSMTP bool
	timeout            time.Duration
	smtpSettings       func(context.Context, string) (smtpSettings, error)
	now                func() time.Time
}

func newWebhookDispatcher(cfg Config) *webhookDispatcher {
	timeout := cfg.WebhookTimeout
	if timeout <= 0 {
		timeout = DefaultWebhookTimeout
	}
	return &webhookDispatcher{
		client:             ai.NewSSRFSafeHTTPClient(cfg.WebhookAllowLoopback, false, timeout),
		secretKey:          cfg.OIDCSecretKey,
		allowLoopback:      cfg.WebhookAllowLoopback,
		allowPlaintextSMTP: cfg.WebhookAllowPlaintextSMTP,
		timeout:            timeout,
		now:                time.Now,
	}
}

// readNotificationSMTPSettings reads the organization-level SMTP row. A missing
// row is the authoritative disabled default, mirroring the Core read contract.
func readNotificationSMTPSettings(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, organizationID string) (smtpSettings, error) {
	settings := smtpSettings{OrganizationID: organizationID, Port: 587, Security: "starttls"}
	err := q.QueryRow(ctx, `
SELECT host, port, COALESCE(username, ''), COALESCE(password_encrypted, ''),
       from_address, COALESCE(from_name, ''), security, enabled
FROM notification_smtp_settings
WHERE organization_id = $1`, organizationID).
		Scan(&settings.Host, &settings.Port, &settings.Username, &settings.PasswordEncrypted,
			&settings.FromAddress, &settings.FromName, &settings.Security, &settings.Enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return settings, nil
	}
	if err != nil {
		return settings, err
	}
	return settings, nil
}

func (d *webhookDispatcher) openNotificationSecret(envelope string) (string, error) {
	if strings.TrimSpace(envelope) == "" {
		return "", errors.New("secret envelope is empty")
	}
	return ai.OpenSecretWithAAD(d.secretKey, envelope, ai.NotificationSecretAAD)
}

// Send performs one attempt. Duration is measured by the caller so a storage
// failure cannot be confused with channel time.
func (d *webhookDispatcher) Send(ctx context.Context, subscription webhookSubscription, delivery webhookDelivery) webhookOutcome {
	switch subscription.Channel {
	case "webhook":
		return d.sendWebhook(ctx, subscription, delivery)
	case "feishu":
		return d.sendFeishu(ctx, subscription, delivery)
	case "wecom":
		return d.sendWeCom(ctx, subscription, delivery)
	case "dingtalk":
		return d.sendDingTalk(ctx, subscription, delivery)
	case "slack":
		return d.sendSlack(ctx, subscription, delivery)
	case "smtp":
		return d.sendSMTP(ctx, subscription, delivery)
	default:
		return webhookFailure(0, errorCodeChannelConfigInvalid, "unknown notification channel")
	}
}

func webhookSuccess(status int) webhookOutcome {
	return webhookOutcome{Succeeded: true, StatusCode: status}
}

func webhookFailure(status int, code, message string) webhookOutcome {
	return webhookOutcome{StatusCode: status, ErrorCode: code, ErrorMessage: message}
}

// webhookRetryable is the closed retry classification of §5.3.
func webhookRetryable(code string) bool {
	switch code {
	case errorCodeChannelRateLimited, errorCodeChannelUnavailable:
		return true
	default:
		return false
	}
}

// errorCodeFromStatus maps a non-2xx HTTP status onto the closed code set.
func errorCodeFromStatus(status int) string {
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return errorCodeChannelAuthFailed
	case status == http.StatusRequestEntityTooLarge:
		return errorCodePayloadTooLarge
	case status == http.StatusTooManyRequests:
		return errorCodeChannelRateLimited
	case status == http.StatusRequestTimeout || status == http.StatusTooEarly:
		return errorCodeChannelUnavailable
	case status >= 500:
		return errorCodeChannelUnavailable
	default:
		// 3xx (redirect refused), 400, 404, 405, 410, 413, 415, 422, ...
		return errorCodeChannelConfigInvalid
	}
}

// post sends the request through the SSRF-safe client and reads a bounded
// response body. A redirect refusal returns both the 3xx response and an error.
func (d *webhookDispatcher) post(ctx context.Context, target string, body []byte, headers http.Header) (*http.Response, []byte, error) {
	// The one write-time/pre-dial target policy shared with the Core API. The
	// SSRF-safe client re-resolves and validates every address at dial time.
	if _, err := ai.ValidateWebhookTargetURL(target, d.allowLoopback); err != nil {
		return nil, nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return nil, nil, fmt.Errorf("build channel request: %w", err)
	}
	for name, values := range headers {
		for _, value := range values {
			request.Header.Add(name, value)
		}
	}
	response, err := d.client.Do(request)
	if response == nil {
		return nil, nil, err
	}
	payload, readErr := io.ReadAll(io.LimitReader(response.Body, channelResponseReadLimit))
	_ = response.Body.Close()
	if readErr != nil && err == nil {
		return response, nil, readErr
	}
	return response, payload, err
}

// classifyTransportFailure converts a transport error or non-2xx response into
// a closed-code outcome. The bool reports whether the attempt failed.
func (d *webhookDispatcher) classifyTransportFailure(response *http.Response, err error) (webhookOutcome, bool) {
	if response == nil {
		switch {
		case errors.Is(err, ai.ErrSSRFBlocked):
			return webhookFailure(0, errorCodeSSRFBlocked, "target address blocked by the SSRF policy"), true
		case errors.Is(err, ai.ErrRedirectRejected):
			return webhookFailure(0, errorCodeChannelConfigInvalid, "target endpoint redirected; redirects are not followed"), true
		default:
			return webhookFailure(0, errorCodeChannelUnavailable, "network error: "+safeTransportError(err)), true
		}
	}
	status := response.StatusCode
	if status >= 200 && status < 300 {
		return webhookOutcome{}, false
	}
	return webhookFailure(status, errorCodeFromStatus(status), fmt.Sprintf("channel returned HTTP %d", status)), true
}

func safeTransportError(err error) string {
	if err == nil {
		return "unknown transport error"
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		err = urlErr.Err
	}
	return sanitizeErrorMessage(err.Error(), 300)
}

// channelBusinessFailure parses the channel-specific business code after a 2xx
// response. DingTalk/WeCom use errcode, Feishu uses code and Slack uses ok.
func channelBusinessFailure(channel string, body []byte, status int) (webhookOutcome, bool) {
	// Slack Incoming Webhooks answer HTTP 200 with the plain-text body `ok` on
	// success (the JSON {ok:true} shape belongs to the Web API). Accept both.
	if channel == "slack" && strings.EqualFold(strings.TrimSpace(string(body)), "ok") {
		return webhookOutcome{}, false
	}
	var parsed channelResponseBody
	if len(body) == 0 || json.Unmarshal(body, &parsed) != nil {
		return webhookFailure(status, errorCodeChannelResponseBad, "channel response is not valid JSON"), true
	}
	switch channel {
	case "dingtalk", "wecom":
		if parsed.ErrCode == nil || *parsed.ErrCode != 0 {
			code := 0
			if parsed.ErrCode != nil {
				code = *parsed.ErrCode
			}
			return webhookFailure(status, channelBusinessErrorCode(channel, code), fmt.Sprintf(
				"channel rejected the message (errcode %d): %s", code,
				sanitizeErrorMessage(parsed.ErrMsg, 200))), true
		}
	case "feishu":
		if parsed.Code == nil || *parsed.Code != 0 {
			code := 0
			if parsed.Code != nil {
				code = *parsed.Code
			}
			message := parsed.Msg
			if message == "" {
				message = parsed.ErrMsg
			}
			return webhookFailure(status, channelBusinessErrorCode(channel, code), fmt.Sprintf(
				"channel rejected the message (code %d): %s", code,
				sanitizeErrorMessage(message, 200))), true
		}
	case "slack":
		if parsed.OK == nil || !*parsed.OK {
			message := parsed.Error
			if message == "" {
				message = "ok was not true"
			}
			return webhookFailure(status, errorCodeChannelResponseBad,
				"channel rejected the message: "+sanitizeErrorMessage(message, 200)), true
		}
	}
	return webhookOutcome{}, false
}

// channelBusinessErrorCode maps a channel business code onto the closed set of
// Spec §6.4 codes. Only documented rate-limit, credential and configuration
// codes are classified; every other code stays CHANNEL_RESPONSE_INVALID.
func channelBusinessErrorCode(channel string, code int) string {
	switch channel {
	case "wecom":
		switch code {
		case 45009, 45033: // API frequency/concurrency limit
			return errorCodeChannelRateLimited
		case 40001, 40014, 42001: // invalid credential or expired access token
			return errorCodeChannelAuthFailed
		case 93000: // invalid webhook URL
			return errorCodeChannelConfigInvalid
		}
	case "dingtalk":
		switch code {
		case 130101, 410100: // send frequency / single-chat limit
			return errorCodeChannelRateLimited
		case 300001, 310000: // token or signature rejected
			return errorCodeChannelAuthFailed
		}
	case "feishu":
		switch code {
		case 99991400: // request frequency limit
			return errorCodeChannelRateLimited
		case 99991661, 99991663, 99991664: // tenant/app credential rejected
			return errorCodeChannelAuthFailed
		case 99991401: // IP not in the bot allowlist
			return errorCodeChannelConfigInvalid
		}
	}
	return errorCodeChannelResponseBad
}

func (d *webhookDispatcher) sendJSON(ctx context.Context, channel string, subscription webhookSubscription, body any) webhookOutcome {
	if !subscription.Enabled {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "subscription is disabled")
	}
	if strings.TrimSpace(subscription.TargetURL) == "" {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "channel target URL is missing")
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return webhookFailure(0, errorCodeInternal, "channel payload could not be encoded")
	}
	headers := http.Header{}
	headers.Set("Content-Type", "application/json")
	headers.Set("User-Agent", webhookUserAgent)
	response, payload, transportErr := d.post(ctx, subscription.TargetURL, encoded, headers)
	if outcome, failed := d.classifyTransportFailure(response, transportErr); failed {
		return outcome
	}
	if outcome, failed := channelBusinessFailure(channel, payload, response.StatusCode); failed {
		return outcome
	}
	return webhookSuccess(response.StatusCode)
}

func (d *webhookDispatcher) sendWebhook(ctx context.Context, subscription webhookSubscription, delivery webhookDelivery) webhookOutcome {
	if !subscription.Enabled {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "subscription is disabled")
	}
	if strings.TrimSpace(subscription.TargetURL) == "" {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "channel target URL is missing")
	}
	secret, err := d.openNotificationSecret(subscription.SecretEncrypted)
	if err != nil {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "webhook signing secret is missing or cannot be decrypted")
	}
	var eventKind *string
	if delivery.EventType == NotificationEventType {
		value := delivery.EventKind
		eventKind = &value
	}
	envelope := webhookEnvelope{
		Version:        1,
		DeliveryID:     delivery.ID,
		Event:          delivery.EventType,
		EventKind:      eventKind,
		SubscriptionID: delivery.SubscriptionID,
		OccurredAt:     eventOccurredAt(delivery),
		Payload:        json.RawMessage(delivery.Payload),
	}
	body, err := json.Marshal(envelope)
	if err != nil {
		return webhookFailure(0, errorCodeInternal, "delivery envelope could not be encoded")
	}
	timestamp := d.now().Unix()
	headers := http.Header{}
	headers.Set("Content-Type", "application/json")
	headers.Set("User-Agent", webhookUserAgent)
	headers.Set(webhookSignatureHeader, webhookSignature(secret, timestamp, body))
	headers.Set("X-DocFabric-Signature-Version", webhookSignatureVersion)
	headers.Set("X-DocFabric-Timestamp", strconv.FormatInt(timestamp, 10))
	headers.Set("X-DocFabric-Delivery", delivery.ID)
	eventLabel := delivery.EventType
	if eventKind != nil && *eventKind != "" {
		eventLabel = *eventKind
	}
	headers.Set("X-DocFabric-Event", eventLabel)
	response, _, transportErr := d.post(ctx, subscription.TargetURL, body, headers)
	if outcome, failed := d.classifyTransportFailure(response, transportErr); failed {
		return outcome
	}
	return webhookSuccess(response.StatusCode)
}

func (d *webhookDispatcher) sendFeishu(ctx context.Context, subscription webhookSubscription, delivery webhookDelivery) webhookOutcome {
	if !subscription.Enabled {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "subscription is disabled")
	}
	message := renderNotificationMessage(delivery.EventType, delivery.EventKind, delivery.Payload)
	text := truncateKeepingDeepLink(message.text(), message.deepLink, feishuTextLimit)
	body := map[string]any{
		"msg_type": "text",
		"content":  map[string]string{"text": text},
	}
	if strings.TrimSpace(subscription.SecretEncrypted) != "" {
		secret, err := d.openNotificationSecret(subscription.SecretEncrypted)
		if err != nil {
			return webhookFailure(0, errorCodeChannelConfigInvalid, "feishu signing secret cannot be decrypted")
		}
		timestamp := strconv.FormatInt(d.now().Unix(), 10)
		body["timestamp"] = timestamp
		body["sign"] = feishuSignature(secret, timestamp)
	}
	return d.sendJSON(ctx, "feishu", subscription, body)
}

func (d *webhookDispatcher) sendWeCom(ctx context.Context, subscription webhookSubscription, delivery webhookDelivery) webhookOutcome {
	message := renderNotificationMessage(delivery.EventType, delivery.EventKind, delivery.Payload)
	text := truncateKeepingDeepLinkBytes(message.text(), message.deepLink, wecomTextLimitBytes)
	body := map[string]any{
		"msgtype": "text",
		"text":    map[string]string{"content": text},
	}
	return d.sendJSON(ctx, "wecom", subscription, body)
}

func (d *webhookDispatcher) sendDingTalk(ctx context.Context, subscription webhookSubscription, delivery webhookDelivery) webhookOutcome {
	if !subscription.Enabled {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "subscription is disabled")
	}
	target := strings.TrimSpace(subscription.TargetURL)
	if target == "" {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "channel target URL is missing")
	}
	if _, err := ai.ValidateWebhookTargetURL(target, d.allowLoopback); err != nil {
		if errors.Is(err, ai.ErrSSRFBlocked) {
			return webhookFailure(0, errorCodeSSRFBlocked, "target address blocked by the SSRF policy")
		}
		return webhookFailure(0, errorCodeChannelConfigInvalid, "channel target URL is invalid")
	}
	if strings.TrimSpace(subscription.SecretEncrypted) != "" {
		secret, err := d.openNotificationSecret(subscription.SecretEncrypted)
		if err != nil {
			return webhookFailure(0, errorCodeChannelConfigInvalid, "dingtalk signing secret cannot be decrypted")
		}
		timestamp := strconv.FormatInt(d.now().UnixMilli(), 10)
		signed, err := appendQuerySignature(target, timestamp, channelSignature(secret, timestamp+"\n"+secret))
		if err != nil {
			return webhookFailure(0, errorCodeChannelConfigInvalid, "dingtalk target URL is invalid")
		}
		target = signed
	}
	message := renderNotificationMessage(delivery.EventType, delivery.EventKind, delivery.Payload)
	text := truncateKeepingDeepLink(message.text(), message.deepLink, dingtalkTextLimit)
	body := map[string]any{
		"msgtype": "markdown",
		"markdown": map[string]string{
			"title": message.summary,
			"text":  text,
		},
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return webhookFailure(0, errorCodeInternal, "channel payload could not be encoded")
	}
	return d.sendEncoded(ctx, "dingtalk", target, encoded)
}

func appendQuerySignature(target, timestamp, signature string) (string, error) {
	parsed, err := url.Parse(target)
	if err != nil {
		return "", err
	}
	query := parsed.Query()
	query.Set("timestamp", timestamp)
	query.Set("sign", signature)
	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}

func (d *webhookDispatcher) sendSlack(ctx context.Context, subscription webhookSubscription, delivery webhookDelivery) webhookOutcome {
	message := renderNotificationMessage(delivery.EventType, delivery.EventKind, delivery.Payload)
	text := truncateKeepingDeepLink(message.text(), message.deepLink, slackTextLimit)
	return d.sendJSON(ctx, "slack", subscription, map[string]any{
		"text":   text,
		"mrkdwn": true,
	})
}

// sendEncoded is sendJSON for a caller that already produced a target (DingTalk
// adds its URL signature) and a body.
func (d *webhookDispatcher) sendEncoded(ctx context.Context, channel, target string, encoded []byte) webhookOutcome {
	headers := http.Header{}
	headers.Set("Content-Type", "application/json")
	headers.Set("User-Agent", webhookUserAgent)
	response, payload, transportErr := d.post(ctx, target, encoded, headers)
	if outcome, failed := d.classifyTransportFailure(response, transportErr); failed {
		return outcome
	}
	if outcome, failed := channelBusinessFailure(channel, payload, response.StatusCode); failed {
		return outcome
	}
	return webhookSuccess(response.StatusCode)
}

func (d *webhookDispatcher) sendSMTP(ctx context.Context, subscription webhookSubscription, delivery webhookDelivery) webhookOutcome {
	if !subscription.Enabled {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "subscription is disabled")
	}
	if len(subscription.Recipients) == 0 {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp subscription has no recipients")
	}
	// RCPT addresses are re-checked at delivery time: the API validates them on
	// write, but a stored row must never smuggle CR/LF into the SMTP dialogue.
	for _, recipient := range subscription.Recipients {
		if !validSMTPRecipient(recipient) {
			return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp recipient address is invalid")
		}
	}
	// Production reads the settings inside the claim transaction and hands
	// them to Send, so no second pool connection is taken while the claim row
	// lock is held. The callback remains for unit tests.
	var settings smtpSettings
	var err error
	switch {
	case delivery.SMTP != nil:
		settings = *delivery.SMTP
	case d.smtpSettings != nil:
		settings, err = d.smtpSettings(ctx, subscription.OrganizationID)
		if err != nil {
			return webhookFailure(0, errorCodeChannelUnavailable,
				"smtp settings could not be read: "+sanitizeErrorMessage(err.Error(), 300))
		}
	default:
		return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp settings are unavailable")
	}
	if !settings.Enabled {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp is not enabled for the organization")
	}
	if strings.TrimSpace(settings.Host) == "" || settings.Port < 1 || settings.Port > 65535 ||
		strings.TrimSpace(settings.FromAddress) == "" {
		return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp server configuration is incomplete")
	}
	// Literal hosts are checked before the security-mode policy so a metadata
	// or private literal is always SSRF_BLOCKED, even for security='none'.
	if err := smtpTargetSSRFCheck(settings.Host, d.allowLoopback); err != nil {
		return webhookFailure(0, errorCodeSSRFBlocked, "smtp target address blocked by the SSRF policy")
	}
	switch settings.Security {
	case "starttls", "tls":
	case "none":
		// Plaintext SMTP needs the explicit deployment switch, except for a
		// loopback-only host, which is the local capture/test scenario.
		if !d.allowPlaintextSMTP && !smtpHostIsLoopback(ctx, settings.Host) {
			return webhookFailure(0, errorCodeChannelConfigInvalid, "plaintext smtp is disabled by policy")
		}
	default:
		return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp security mode is invalid")
	}
	password := ""
	if settings.Username != "" {
		if strings.TrimSpace(settings.PasswordEncrypted) == "" {
			return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp credentials are incomplete")
		}
		password, err = d.openNotificationSecret(settings.PasswordEncrypted)
		if err != nil {
			return webhookFailure(0, errorCodeChannelConfigInvalid, "smtp password cannot be decrypted")
		}
	}
	message := renderNotificationMessage(delivery.EventType, delivery.EventKind, delivery.Payload)
	subject := "【DocFabric】" + message.summary
	mail := buildSMTPMessage(settings, subscription.Recipients, subject, message.text())
	if err := sendSMTPMessage(ctx, settings, password, subscription.Recipients, mail, d.timeout, d.allowLoopback); err != nil {
		code, detail := classifySMTPFailure(err)
		return webhookFailure(0, code, detail)
	}
	return webhookSuccess(0)
}

func buildSMTPMessage(settings smtpSettings, recipients []string, subject, text string) []byte {
	from := sanitizeHeader(settings.FromAddress)
	if settings.FromName != "" {
		from = mime.QEncoding.Encode("utf-8", sanitizeHeader(settings.FromName)) + " <" + from + ">"
	}
	to := make([]string, 0, len(recipients))
	for _, recipient := range recipients {
		to = append(to, sanitizeHeader(recipient))
	}
	headers := []string{
		"From: " + from,
		"To: " + strings.Join(to, ", "),
		"Subject: " + mime.QEncoding.Encode("utf-8", sanitizeHeader(subject)),
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"Content-Transfer-Encoding: 8bit",
	}
	return []byte(strings.Join(headers, "\r\n") + "\r\n\r\n" + smtpDataBody(text))
}

// smtpDataBody normalizes line endings and applies RFC 5321 dot-stuffing.
func smtpDataBody(text string) string {
	normalized := strings.ReplaceAll(text, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	lines := strings.Split(normalized, "\n")
	for i, line := range lines {
		if strings.HasPrefix(line, ".") {
			lines[i] = "." + line
		}
	}
	body := strings.Join(lines, "\r\n")
	if !strings.HasSuffix(body, "\r\n") {
		body += "\r\n"
	}
	return body
}

func sanitizeHeader(value string) string {
	value = strings.ReplaceAll(value, "\r", " ")
	value = strings.ReplaceAll(value, "\n", " ")
	return strings.TrimSpace(value)
}

// validSMTPRecipient rejects empty, overlong or control-character addresses
// before they reach the RCPT command.
func validSMTPRecipient(recipient string) bool {
	if recipient == "" || len(recipient) > 320 || !strings.Contains(recipient, "@") {
		return false
	}
	for _, r := range recipient {
		if r <= 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// smtpTargetSSRFCheck applies the literal half of the SSRF policy to an SMTP
// host. DNS names are re-checked at dial time by ai.DialContextSSRF.
func smtpTargetSSRFCheck(host string, allowLoopback bool) error {
	unbracketed := strings.TrimPrefix(strings.TrimSuffix(strings.TrimSpace(host), "]"), "[")
	if ai.IsForbiddenMetadataHost(unbracketed) {
		return ai.ErrSSRFBlocked
	}
	if ai.IsLoopbackHostname(unbracketed) && !allowLoopback {
		return ai.ErrSSRFBlocked
	}
	if ip, err := netip.ParseAddr(unbracketed); err == nil {
		if err := ai.ValidateResolvedIP(ip, allowLoopback, false); err != nil {
			return ai.ErrSSRFBlocked
		}
	}
	return nil
}

// smtpHostIsLoopback reports whether every resolved address of the SMTP host is
// loopback. Plaintext SMTP remains usable for a local capture service even when
// DOCFABRIC_WEBHOOK_ALLOW_PLAINTEXT_SMTP is off; the dial still enforces the
// configured loopback policy.
func smtpHostIsLoopback(ctx context.Context, host string) bool {
	unbracketed := strings.TrimPrefix(strings.TrimSuffix(strings.TrimSpace(host), "]"), "[")
	addrs, err := ai.ResolveHostIPs(ctx, unbracketed)
	if err != nil || len(addrs) == 0 {
		return false
	}
	for _, addr := range addrs {
		if !addr.Unmap().IsLoopback() {
			return false
		}
	}
	return true
}

func sendSMTPMessage(ctx context.Context, settings smtpSettings, password string, recipients []string, message []byte, timeout time.Duration, allowLoopback bool) error {
	if timeout <= 0 {
		timeout = DefaultWebhookTimeout
	}
	address := net.JoinHostPort(settings.Host, strconv.Itoa(settings.Port))
	dialContext := ai.DialContextSSRF(allowLoopback, false, timeout)
	conn, err := dialContext(ctx, "tcp", address)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(earliestTime(deadline, time.Now().Add(timeout)))
	} else {
		_ = conn.SetDeadline(time.Now().Add(timeout))
	}

	var client *smtp.Client
	tlsConfig := &tls.Config{ServerName: settings.Host, MinVersion: tls.VersionTLS12}
	switch settings.Security {
	case "tls":
		tlsConn := tls.Client(conn, tlsConfig)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return err
		}
		client, err = smtp.NewClient(tlsConn, settings.Host)
	case "starttls":
		client, err = smtp.NewClient(conn, settings.Host)
		if err == nil {
			err = client.StartTLS(tlsConfig)
		}
	case "none":
		client, err = smtp.NewClient(conn, settings.Host)
	default:
		return fmt.Errorf("unsupported smtp security mode %q", settings.Security)
	}
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()

	if settings.Username != "" {
		var auth smtp.Auth = smtp.PlainAuth("", settings.Username, password, settings.Host)
		if settings.Security == "tls" {
			// net/smtp only marks a connection as TLS after STARTTLS, so
			// PlainAuth refuses a directly wrapped TLS connection. This PLAIN
			// exchange keeps the same credentials inside the verified tunnel.
			auth = directTLSPlainAuth{username: settings.Username, password: password, host: settings.Host}
		}
		if err := client.Auth(auth); err != nil {
			return err
		}
	}
	if err := client.Mail(settings.FromAddress); err != nil {
		return err
	}
	for _, recipient := range recipients {
		if !validSMTPRecipient(recipient) {
			return errors.New("smtp recipient address is invalid")
		}
		if err := client.Rcpt(recipient); err != nil {
			return err
		}
	}
	writer, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := writer.Write(message); err != nil {
		_ = writer.Close()
		return err
	}
	if err := writer.Close(); err != nil {
		return err
	}
	// The server accepted the DATA payload, so the message is delivered. A
	// failing QUIT is a connection-teardown detail and must not turn a
	// successful delivery into a retry.
	if err := client.Quit(); err != nil {
		_ = client.Close()
	}
	return nil
}

// classifySMTPFailure maps SMTP status codes onto the closed delivery codes.
// 535/534 are authentication failures and must never be retried.
func classifySMTPFailure(err error) (string, string) {
	if errors.Is(err, ai.ErrSSRFBlocked) {
		return errorCodeSSRFBlocked, "smtp target address blocked by the SSRF policy"
	}
	var protocolErr *textproto.Error
	if errors.As(err, &protocolErr) {
		switch protocolErr.Code {
		case 534, 535:
			return errorCodeChannelAuthFailed, fmt.Sprintf("smtp authentication failed (%d)", protocolErr.Code)
		case 530:
			return errorCodeChannelAuthFailed, "smtp authentication is required (530)"
		}
		if protocolErr.Code >= 400 && protocolErr.Code < 500 {
			return errorCodeChannelUnavailable, fmt.Sprintf("smtp server temporary failure (%d)", protocolErr.Code)
		}
		return errorCodeChannelConfigInvalid, fmt.Sprintf("smtp server rejected the message (%d)", protocolErr.Code)
	}
	if isTLSFailure(err) {
		return errorCodeChannelConfigInvalid, "smtp tls handshake or certificate validation failed"
	}
	if message := err.Error(); strings.Contains(message, "unencrypted connection") ||
		strings.Contains(message, "does not support AUTH") {
		return errorCodeChannelConfigInvalid, "smtp authentication cannot be negotiated under this security mode"
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		if netErr.Timeout() {
			return errorCodeChannelUnavailable, "smtp connection timed out"
		}
		return errorCodeChannelUnavailable, "smtp connection failed: " + sanitizeErrorMessage(netErr.Error(), 200)
	}
	return errorCodeChannelUnavailable, "smtp delivery failed: " + sanitizeErrorMessage(err.Error(), 200)
}

func isTLSFailure(err error) bool {
	var recordErr tls.RecordHeaderError
	if errors.As(err, &recordErr) {
		return true
	}
	var verificationErr *tls.CertificateVerificationError
	if errors.As(err, &verificationErr) {
		return true
	}
	var unknownAuthority x509.UnknownAuthorityError
	if errors.As(err, &unknownAuthority) {
		return true
	}
	var hostnameErr x509.HostnameError
	if errors.As(err, &hostnameErr) {
		return true
	}
	var invalidCert x509.CertificateInvalidError
	return errors.As(err, &invalidCert)
}

func earliestTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// directTLSPlainAuth performs SMTP PLAIN authentication over a connection that
// was TLS-wrapped before smtp.NewClient, which net/smtp cannot detect itself.
type directTLSPlainAuth struct {
	username string
	password string
	host     string
}

func (a directTLSPlainAuth) Start(server *smtp.ServerInfo) (string, []byte, error) {
	if server.Name != a.host {
		return "", nil, errors.New("smtp: unexpected server name")
	}
	return "PLAIN", []byte("\x00" + a.username + "\x00" + a.password), nil
}

func (a directTLSPlainAuth) Next(_ []byte, more bool) ([]byte, error) {
	if more {
		return nil, errors.New("smtp: unexpected server challenge")
	}
	return nil, nil
}
