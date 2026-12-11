package core

// Pure validation and cursor helpers shared by the notification handlers
// (ADR-071 / P3-T064). Nothing here touches the database or the network.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/mail"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	// notificationTestEventKind marks the synthetic event of POST .../tests. It
	// is never produced by a business event source and is not a filterable kind.
	notificationTestEventKind = "subscription.test"
	notificationEventType     = "notification.event.v1"

	webhookMaxNameRunes      = 120
	webhookMaxSecretRunes    = 512
	webhookMaxRecipients     = 20
	webhookMinRecipientRunes = 3
	webhookMaxRecipientRunes = 320
	webhookMinTargetURLBytes = 8
	// A secret shorter than this is masked entirely; revealing six leading
	// characters would leave almost nothing to guess.
	webhookMaskedSecretPrefix = "******"
	webhookShortSecretRunes   = 16
	webhookSecretPrefixRunes  = 6

	notificationCursorMaxBytes   = 2048
	notificationDefaultPageLimit = 50
)

var (
	webhookBusinessEventKinds = [...]string{
		"revision.submitted",
		"revision.returned",
		"revision.approved",
		"annotation.mentioned",
		"site.activated",
		"site.build_failed",
		"document.expiring",
		"document.expired",
	}
	webhookSubscriptionChannels = [...]string{"webhook", "feishu", "wecom", "dingtalk", "slack", "smtp"}
	webhookDeliveryStates       = [...]string{"pending", "succeeded", "dead"}
	notificationSmtpSecurities  = [...]string{"starttls", "tls", "none"}
	// channelsWithoutSecret never store a signing secret.
	channelsWithoutSecret = [...]string{"slack", "smtp"}

	smtpHostnamePattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$`)
)

// webhookEventFilters is the stored event_filters shape.
type webhookEventFilters struct {
	Business []string `json:"business"`
	Raw      bool     `json:"raw"`
}

// defaultWebhookEventFilters accepts every business kind and no raw event
// (ADR-071 D2.3).
func defaultWebhookEventFilters() webhookEventFilters {
	return webhookEventFilters{Business: slices.Clone(webhookBusinessEventKinds[:])}
}

func (filters webhookEventFilters) equal(other webhookEventFilters) bool {
	return filters.Raw == other.Raw && slices.Equal(filters.Business, other.Business)
}

// bodyValue classifies one member of a JSON request body.
type bodyValue struct {
	present bool
	raw     json.RawMessage
}

func bodyMember(body map[string]json.RawMessage, key string) bodyValue {
	raw, ok := body[key]
	return bodyValue{present: ok, raw: raw}
}

// isNull reports an explicit JSON null, which the request shapes keep apart
// from an omitted member: null clears, omission keeps.
func (v bodyValue) isNull() bool { return v.present && string(v.raw) == "null" }

func (v bodyValue) text() (string, bool) {
	if !v.present || v.isNull() {
		return "", false
	}
	var value string
	if json.Unmarshal(v.raw, &value) != nil {
		return "", false
	}
	return value, true
}

func (v bodyValue) flag() (bool, bool) {
	if !v.present || v.isNull() {
		return false, false
	}
	var value bool
	if json.Unmarshal(v.raw, &value) != nil {
		return false, false
	}
	return value, true
}

// allowBodyKeys rejects every member outside the closed request shape.
func allowBodyKeys(body map[string]json.RawMessage, allowed ...string) *projectResponse {
	for key := range body {
		if !slices.Contains(allowed, key) {
			return invalid("")
		}
	}
	return nil
}

func hasControlCharacter(value string) bool {
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

// webhookName accepts 1..120 runes and stores the trimmed value.
func webhookName(raw json.RawMessage) (string, *projectResponse) {
	var value string
	if raw == nil || string(raw) == "null" || json.Unmarshal(raw, &value) != nil {
		return "", invalid("/name")
	}
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || utf8.RuneCountInString(value) > webhookMaxNameRunes || strings.ContainsRune(value, 0) {
		return "", invalid("/name")
	}
	return trimmed, nil
}

func webhookChannel(body map[string]json.RawMessage) (string, *projectResponse) {
	value, ok := bodyMember(body, "channel").text()
	if !ok || !slices.Contains(webhookSubscriptionChannels[:], value) {
		return "", invalid("/channel")
	}
	return value, nil
}

// webhookSecretText accepts a write-only signing secret.
func webhookSecretText(member bodyValue, pointer string) (string, bool, *projectResponse) {
	if !member.present || member.isNull() {
		return "", false, nil
	}
	value, ok := member.text()
	if !ok || value == "" || utf8.RuneCountInString(value) > webhookMaxSecretRunes || hasControlCharacter(value) {
		return "", false, invalid(pointer)
	}
	return value, true, nil
}

// webhookSecretPrefix is the mask returned by every read after creation.
func webhookSecretPrefix(secret string) string {
	if utf8.RuneCountInString(secret) < webhookShortSecretRunes {
		return webhookMaskedSecretPrefix
	}
	return string([]rune(secret)[:webhookSecretPrefixRunes])
}

// parseWebhookRecipients accepts 1..20 distinct bare addresses.
func parseWebhookRecipients(member bodyValue) ([]string, *projectResponse) {
	var list []string
	if !member.present || member.isNull() || json.Unmarshal(member.raw, &list) != nil || list == nil {
		return nil, invalid("/recipients")
	}
	if len(list) < 1 || len(list) > webhookMaxRecipients {
		return nil, invalid("/recipients")
	}
	seen := make(map[string]bool, len(list))
	for _, address := range list {
		if seen[address] || !isBareMailAddress(address, webhookMinRecipientRunes, webhookMaxRecipientRunes) {
			return nil, invalid("/recipients")
		}
		seen[address] = true
	}
	return list, nil
}

// isBareMailAddress accepts `local@domain` without display name or comment.
func isBareMailAddress(address string, minRunes, maxRunes int) bool {
	runes := utf8.RuneCountInString(address)
	if runes < minRunes || runes > maxRunes || !strings.Contains(address, "@") || hasControlCharacter(address) {
		return false
	}
	parsed, err := mail.ParseAddress(address)
	return err == nil && parsed.Address == address && parsed.Name == ""
}

// parseWebhookEventFilters accepts exactly the closed filter object.
func parseWebhookEventFilters(raw json.RawMessage) (webhookEventFilters, bool) {
	var members map[string]json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &members) != nil || len(members) != 2 {
		return webhookEventFilters{}, false
	}
	if _, ok := members["business"]; !ok {
		return webhookEventFilters{}, false
	}
	var business []string
	var rawFlag bool
	if string(members["business"]) == "null" || json.Unmarshal(members["business"], &business) != nil || business == nil {
		return webhookEventFilters{}, false
	}
	if string(members["raw"]) == "null" || json.Unmarshal(members["raw"], &rawFlag) != nil {
		return webhookEventFilters{}, false
	}
	seen := make(map[string]bool, len(business))
	for _, kind := range business {
		if seen[kind] || !slices.Contains(webhookBusinessEventKinds[:], kind) {
			return webhookEventFilters{}, false
		}
		seen[kind] = true
	}
	return webhookEventFilters{Business: business, Raw: rawFlag}, true
}

// decodeStoredWebhookEventFilters reads a stored filter object through the
// same closed shape that wrote it (parseWebhookEventFilters), so a missing or
// extra member is reported as data corruption instead of reading as a default.
func decodeStoredWebhookEventFilters(raw []byte) (webhookEventFilters, error) {
	filters, ok := parseWebhookEventFilters(raw)
	if !ok {
		return webhookEventFilters{}, errors.New("stored webhook event filters are not the closed filter object")
	}
	return filters, nil
}

// validateWebhookTarget applies the write-time SSRF policy to an endpoint. The
// same rules run again before every delivery (ADR-071 D6.3).
func (s *projectSession) validateWebhookTarget(target string) *projectResponse {
	if len(target) < webhookMinTargetURLBytes {
		return invalid("/targetUrl")
	}
	if _, err := ai.ValidateWebhookTargetURL(target, s.api.webhook.AllowLoopback); err != nil {
		return invalid("/targetUrl")
	}
	return nil
}

// validateNotificationSmtpHost applies the SSRF policy to the SMTP host: the
// Worker dials it directly, so a metadata, loopback or private literal is
// refused exactly like a webhook target. Names are re-checked at dial time.
func (s *projectSession) validateNotificationSmtpHost(host string) *projectResponse {
	unbracketed := strings.TrimPrefix(strings.TrimSuffix(host, "]"), "[")
	if ip, err := netip.ParseAddr(unbracketed); err == nil {
		if ai.ValidateResolvedIP(ip, s.api.webhook.AllowLoopback, false) != nil {
			return invalid("/host")
		}
		return nil
	}
	if !smtpHostnamePattern.MatchString(host) || ai.IsForbiddenMetadataHost(host) ||
		(ai.IsLoopbackHostname(host) && !s.api.webhook.AllowLoopback) {
		return invalid("/host")
	}
	return nil
}

// notificationPageLimit reads the shared cursor/limit pair. The lists declare
// 400 rather than 422, so an unusable value is a malformed request.
func notificationPageLimit(q url.Values) (int, *projectResponse) {
	limit := notificationDefaultPageLimit
	if raw, ok := q["limit"]; ok {
		value, err := strconv.Atoi(raw[0])
		if err != nil || value < 1 || value > 100 {
			return 0, problem("MALFORMED_REQUEST")
		}
		limit = value
	}
	return limit, nil
}

func decodeNotificationCursor(token string, out any) bool {
	if token == "" || len(token) > notificationCursorMaxBytes {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil || json.Unmarshal(raw, out) != nil {
		return false
	}
	return true
}

func encodeNotificationCursor(cursor any) string {
	raw, _ := json.Marshal(cursor)
	return base64.RawURLEncoding.EncodeToString(raw)
}

// webhookSubscriptionCursor continues the subscription list by id. It is bound
// to the principal, scope and limit that produced it.
type webhookSubscriptionCursor struct {
	ID        string `json:"id"`
	Scope     string `json:"s"`
	Principal string `json:"p"`
	Limit     int    `json:"l"`
}

// webhookDeliveryCursor continues the delivery list by (createdAt, id). It is
// additionally bound to the exact filter set.
type webhookDeliveryCursor struct {
	CreatedAt time.Time `json:"t"`
	ID        string    `json:"id"`
	Scope     string    `json:"s"`
	Principal string    `json:"p"`
	Limit     int       `json:"l"`
	Filter    string    `json:"f"`
}

func nullableNotificationText(value *string) nullable.Nullable[string] {
	if value == nil {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(*value)
}

func nullableNotificationInt(value *int) nullable.Nullable[int] {
	if value == nil {
		return nullable.NewNullNullable[int]()
	}
	return nullable.NewNullableWithValue(*value)
}

func nullableNotificationTime(value *time.Time) nullable.Nullable[time.Time] {
	if value == nil {
		return nullable.NewNullNullable[time.Time]()
	}
	return nullable.NewNullableWithValue(*value)
}

func nullableNotificationID(value string) nullable.Nullable[coreapi.Id] {
	if value == "" {
		return nullable.NewNullNullable[coreapi.Id]()
	}
	return nullable.NewNullableWithValue(coreapi.Id(value))
}
