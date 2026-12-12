package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// webhookSubscriptionRow is one webhook_subscriptions row. The signing secret
// only ever exists here as ciphertext.
type webhookSubscriptionRow struct {
	id              string
	organizationID  string
	projectID       string
	name            string
	channel         string
	targetURL       string
	recipients      []string
	filters         webhookEventFilters
	secretEncrypted string
	secretPrefix    string
	enabled         bool
	createdBy       string
	createdAt       time.Time
	updatedAt       time.Time
	version         string
}

const selectWebhookSubscription = `
SELECT s.id, s.organization_id, COALESCE(s.project_id, ''), s.name, s.channel,
       COALESCE(s.target_url, ''), COALESCE(s.recipients, ARRAY[]::text[]),
       s.event_filters, COALESCE(s.secret_encrypted, ''), COALESCE(s.secret_prefix, ''), s.enabled,
       s.created_by_user_id, s.created_at, s.updated_at, s.metadata_version
FROM webhook_subscriptions s`

func scanWebhookSubscription(row pgx.Row) (webhookSubscriptionRow, error) {
	var r webhookSubscriptionRow
	var filters []byte
	if err := row.Scan(&r.id, &r.organizationID, &r.projectID, &r.name, &r.channel, &r.targetURL,
		&r.recipients, &filters, &r.secretEncrypted, &r.secretPrefix, &r.enabled, &r.createdBy,
		&r.createdAt, &r.updatedAt, &r.version); err != nil {
		return r, err
	}
	parsed, err := decodeStoredWebhookEventFilters(filters)
	if err != nil {
		return r, err
	}
	r.filters = parsed
	return r, nil
}

// view is the contract representation: the secret leaves the storage layer only
// as its prefix and presence.
func (r webhookSubscriptionRow) view() coreapi.WebhookSubscription {
	kinds := make([]coreapi.WebhookBusinessEventKind, 0, len(r.filters.Business))
	for _, kind := range r.filters.Business {
		kinds = append(kinds, coreapi.WebhookBusinessEventKind(kind))
	}
	out := coreapi.WebhookSubscription{
		SubscriptionId:  coreapi.Id(r.id),
		OrganizationId:  coreapi.Id(r.organizationID),
		Name:            r.name,
		Channel:         coreapi.WebhookSubscriptionChannel(r.channel),
		EventFilters:    coreapi.WebhookEventFilters{Business: kinds, Raw: r.filters.Raw},
		Enabled:         r.enabled,
		HasSecret:       r.secretEncrypted != "",
		MetadataVersion: r.version,
		CreatedByUserId: coreapi.Id(r.createdBy),
		CreatedAt:       r.createdAt,
		UpdatedAt:       r.updatedAt,
		ProjectId:       nullableNotificationID(r.projectID),
		TargetUrl:       nullable.NewNullNullable[string](),
		Recipients:      nullable.NewNullNullable[[]string](),
		SecretPrefix:    nullable.NewNullNullable[string](),
	}
	if r.targetURL != "" {
		out.TargetUrl = nullable.NewNullableWithValue(r.targetURL)
	}
	if r.channel == "smtp" {
		out.Recipients = nullable.NewNullableWithValue(slices.Clone(r.recipients))
	}
	if r.secretEncrypted != "" {
		out.SecretPrefix = nullable.NewNullableWithValue(r.secretPrefix)
	}
	return out
}

// webhookETag quotes the metadata version: it is the strong ETag of every
// subscription and settings representation.
func webhookETag(version string) string { return `"` + version + `"` }

// loadWebhookSubscription reads one subscription inside the authorized scope; a
// subscription of another scope is indistinguishable from an absent one.
func (s *projectSession) loadWebhookSubscription(scope notificationScope, subscriptionID string, write bool) (webhookSubscriptionRow, *projectResponse, error) {
	if !idPattern.MatchString(subscriptionID) {
		return webhookSubscriptionRow{}, invalid("/subscriptionId"), nil
	}
	query := selectWebhookSubscription + ` WHERE s.organization_id=$1 AND s.id=$2 AND s.project_id IS NULL`
	args := []any{scope.organizationID, subscriptionID}
	if scope.project() {
		query = selectWebhookSubscription + ` WHERE s.organization_id=$1 AND s.id=$2 AND s.project_id=$3`
		args = append(args, scope.projectID)
	}
	if write {
		query += ` FOR UPDATE OF s`
	}
	row, err := scanWebhookSubscription(s.tx.QueryRow(s.ctx, query, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		return webhookSubscriptionRow{}, problem("NOT_FOUND"), nil
	}
	return row, nil, err
}

// createdWebhookResponse is the one-time creation representation. A replay of
// the same idempotent request decrypts the current signing secret in process,
// so the plaintext is returned again only to the caller who already proved the
// identical intent and is never persisted (ADR-071 D6.2).
func (s *projectSession) createdWebhookResponse(row webhookSubscriptionRow) (*projectResponse, error) {
	created := coreapi.WebhookSubscriptionCreated{Subscription: row.view(), Secret: nullable.NewNullNullable[string]()}
	if row.secretEncrypted != "" {
		plaintext, err := s.api.openNotificationSecret(row.secretEncrypted)
		if err != nil {
			return nil, err
		}
		created.Secret = nullable.NewNullableWithValue(plaintext)
	}
	return &projectResponse{status: 201, body: created, etag: webhookETag(row.version)}, nil
}

// smtpDeliverable reports whether an enabled smtp subscription can be delivered.
func (s *projectSession) smtpDeliverable(orgID string) (bool, error) {
	var enabled bool
	err := s.tx.QueryRow(s.ctx, `SELECT enabled FROM notification_smtp_settings WHERE organization_id=$1`, orgID).Scan(&enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return enabled, err
}

func (s *projectSession) createWebhookSubscription(scope notificationScope) (*projectResponse, error) {
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	if reject := allowBodyKeys(body, "name", "channel", "targetUrl", "recipients", "eventFilters", "secret", "enabled"); reject != nil {
		return reject, nil
	}
	name, reject := webhookName(body["name"])
	if reject != nil {
		return reject, nil
	}
	channel, reject := webhookChannel(body)
	if reject != nil {
		return reject, nil
	}
	targetMember := bodyMember(body, "targetUrl")
	recipientMember := bodyMember(body, "recipients")
	secretMember := bodyMember(body, "secret")
	var targetURL, secret string
	var recipients []string
	hasSecret := false
	if channel == "smtp" {
		if targetMember.present && !targetMember.isNull() {
			return invalid("/targetUrl"), nil
		}
		if recipients, reject = parseWebhookRecipients(recipientMember); reject != nil {
			return reject, nil
		}
	} else {
		value, ok := targetMember.text()
		if !ok {
			return invalid("/targetUrl"), nil
		}
		if reject := s.validateWebhookTarget(value); reject != nil {
			return reject, nil
		}
		targetURL = value
		if recipientMember.present && !recipientMember.isNull() {
			return invalid("/recipients"), nil
		}
	}
	if slices.Contains(channelsWithoutSecret[:], channel) {
		if secretMember.present && !secretMember.isNull() {
			return invalid("/secret"), nil
		}
	} else {
		value, ok, reject := webhookSecretText(secretMember, "/secret")
		if reject != nil {
			return reject, nil
		}
		if !ok && channel == "webhook" {
			return invalid("/secret"), nil
		}
		secret, hasSecret = value, ok
	}
	filters := defaultWebhookEventFilters()
	if raw, present := body["eventFilters"]; present && string(raw) != "null" {
		parsed, ok := parseWebhookEventFilters(raw)
		if !ok {
			return invalid("/eventFilters"), nil
		}
		filters = parsed
	}
	enabled := true
	enabledMember := bodyMember(body, "enabled")
	if value, ok := enabledMember.flag(); ok {
		enabled = value
	} else if enabledMember.present {
		return invalid("/enabled"), nil
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := digest(scope.key() + ":" + canonicalFingerprint(body))
	var savedFingerprint, savedID string
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint, subscription_id FROM webhook_subscription_create_requests
	 WHERE principal_id=$1 AND organization_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, scope.organizationID, key).Scan(&savedFingerprint, &savedID)
	if err == nil {
		if savedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		// The request row cascades away with its subscription, so a missing
		// row here is storage corruption rather than a concurrent delete.
		saved, reject, err := s.loadWebhookSubscription(scope, savedID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		return s.createdWebhookResponse(saved)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if channel == "smtp" && enabled {
		deliverable, err := s.smtpDeliverable(scope.organizationID)
		if err != nil {
			return nil, err
		}
		if !deliverable {
			return invalid("/smtp"), nil
		}
	}

	id := newEntityID("whs")
	var sealed, prefix, projectID, targetPtr *string
	var recipientsPtr *[]string
	if hasSecret {
		ciphertext, err := s.api.sealNotificationSecret(secret)
		if err != nil {
			return nil, err
		}
		mask := webhookSecretPrefix(secret)
		sealed, prefix = &ciphertext, &mask
	}
	if scope.project() {
		projectID = &scope.projectID
	}
	if targetURL != "" {
		targetPtr = &targetURL
	}
	if channel == "smtp" {
		recipientsPtr = &recipients
	}
	filtersJSON, err := json.Marshal(filters)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO webhook_subscriptions(
		id, organization_id, project_id, name, channel, target_url, recipients, event_filters,
		secret_encrypted, secret_prefix, enabled, metadata_version, created_by_user_id)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13)`,
		id, scope.organizationID, projectID, name, channel, targetPtr, recipientsPtr, string(filtersJSON),
		sealed, prefix, enabled, randomSecretToken(), s.principal); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO webhook_subscription_create_requests(
		principal_id, organization_id, request_key, fingerprint, subscription_id)
		VALUES ($1,$2,$3,$4,$5)
		ON CONFLICT (principal_id, organization_id, request_key) DO UPDATE SET
			fingerprint = excluded.fingerprint, subscription_id = excluded.subscription_id,
			completed_at = clock_timestamp()`,
		s.principal, scope.organizationID, key, fingerprint, id); err != nil {
		return nil, err
	}
	row, err := scanWebhookSubscription(s.tx.QueryRow(s.ctx, selectWebhookSubscription+` WHERE s.id=$1`, id))
	if err != nil {
		return nil, err
	}
	return s.createdWebhookResponse(row)
}

func (s *projectSession) getWebhookSubscription(scope notificationScope, subscriptionID string) (*projectResponse, error) {
	row, reject, err := s.loadWebhookSubscription(scope, subscriptionID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	return &projectResponse{status: 200, body: row.view(), etag: webhookETag(row.version)}, nil
}

func (s *projectSession) deleteWebhookSubscription(scope notificationScope, subscriptionID string) (*projectResponse, error) {
	row, reject, err := s.loadWebhookSubscription(scope, subscriptionID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	// Delivery records and the creation request follow through ON DELETE
	// CASCADE, so nothing of this subscription is delivered afterwards.
	if _, err = s.tx.Exec(s.ctx, `DELETE FROM webhook_subscriptions WHERE id=$1`, row.id); err != nil {
		return nil, err
	}
	return &projectResponse{status: 204}, nil
}

func (s *projectSession) rotateWebhookSecret(scope notificationScope, subscriptionID string) (*projectResponse, error) {
	row, reject, err := s.loadWebhookSubscription(scope, subscriptionID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if slices.Contains(channelsWithoutSecret[:], row.channel) {
		return invalid("/channel"), nil
	}
	secret := randomSecretToken()
	ciphertext, err := s.api.sealNotificationSecret(secret)
	if err != nil {
		return nil, err
	}
	prefix := webhookSecretPrefix(secret)
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE webhook_subscriptions
		SET secret_encrypted=$2, secret_prefix=$3, updated_at=clock_timestamp(), metadata_version=$4
		WHERE id=$1`, row.id, ciphertext, prefix, version); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: coreapi.WebhookSubscriptionSecret{
		SubscriptionId:  coreapi.Id(row.id),
		Secret:          secret,
		SecretPrefix:    prefix,
		MetadataVersion: version,
	}, etag: webhookETag(version)}, nil
}

func (s *projectSession) updateWebhookSubscription(scope notificationScope, subscriptionID string) (*projectResponse, error) {
	row, reject, err := s.loadWebhookSubscription(scope, subscriptionID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	currentETag := webhookETag(row.version)
	if reject := s.siteCondition(currentETag); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	if reject := allowBodyKeys(body, "name", "enabled", "targetUrl", "recipients", "eventFilters"); reject != nil {
		return reject, nil
	}
	next := row
	if raw, present := body["name"]; present {
		name, reject := webhookName(raw)
		if reject != nil {
			return reject, nil
		}
		next.name = name
	}
	enabledMember := bodyMember(body, "enabled")
	if value, ok := enabledMember.flag(); ok {
		next.enabled = value
	} else if enabledMember.present {
		return invalid("/enabled"), nil
	}
	// The channel is immutable; the endpoint of the current channel and the
	// recipient list can be replaced under their creation rules.
	targetMember := bodyMember(body, "targetUrl")
	if targetMember.present && !targetMember.isNull() {
		if row.channel == "smtp" {
			return invalid("/targetUrl"), nil
		}
		value, ok := targetMember.text()
		if !ok {
			return invalid("/targetUrl"), nil
		}
		if reject := s.validateWebhookTarget(value); reject != nil {
			return reject, nil
		}
		next.targetURL = value
	} else if targetMember.isNull() && row.channel != "smtp" {
		return invalid("/targetUrl"), nil
	}
	recipientMember := bodyMember(body, "recipients")
	if recipientMember.present && !recipientMember.isNull() {
		if row.channel != "smtp" {
			return invalid("/recipients"), nil
		}
		recipients, reject := parseWebhookRecipients(recipientMember)
		if reject != nil {
			return reject, nil
		}
		next.recipients = recipients
	} else if recipientMember.isNull() && row.channel == "smtp" {
		return invalid("/recipients"), nil
	}
	if raw, present := body["eventFilters"]; present && string(raw) != "null" {
		filters, ok := parseWebhookEventFilters(raw)
		if !ok {
			return invalid("/eventFilters"), nil
		}
		next.filters = filters
	} else if present {
		return invalid("/eventFilters"), nil
	}
	if next.channel == "smtp" && next.enabled && !row.enabled {
		deliverable, err := s.smtpDeliverable(scope.organizationID)
		if err != nil {
			return nil, err
		}
		if !deliverable {
			return invalid("/smtp"), nil
		}
	}
	// A no-op keeps the ETag, the metadata version and the audit ledger.
	if next.name == row.name && next.enabled == row.enabled && next.targetURL == row.targetURL &&
		slices.Equal(next.recipients, row.recipients) && next.filters.equal(row.filters) {
		return &projectResponse{status: 200, body: row.view(), etag: currentETag}, nil
	}
	var targetPtr *string
	var recipientsPtr *[]string
	if next.targetURL != "" {
		targetPtr = &next.targetURL
	}
	if next.channel == "smtp" {
		recipientsPtr = &next.recipients
	}
	filtersJSON, err := json.Marshal(next.filters)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE webhook_subscriptions
		SET name=$2, enabled=$3, target_url=$4, recipients=$5, event_filters=$6::jsonb,
			updated_at=clock_timestamp(), metadata_version=$7
		WHERE id=$1`, row.id, next.name, next.enabled, targetPtr, recipientsPtr, string(filtersJSON),
		randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := scanWebhookSubscription(s.tx.QueryRow(s.ctx, selectWebhookSubscription+` WHERE s.id=$1`, row.id))
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: updated.view(), etag: webhookETag(updated.version)}, nil
}

func (s *projectSession) listWebhookSubscriptions(scope notificationScope, q url.Values) (*projectResponse, error) {
	limit, reject := notificationPageLimit(q)
	if reject != nil {
		return reject, nil
	}
	afterID := ""
	if raw, ok := q["cursor"]; ok {
		var cursor webhookSubscriptionCursor
		if !decodeNotificationCursor(raw[0], &cursor) || cursor.ID == "" || cursor.Scope != scope.key() ||
			cursor.Principal != s.principal || cursor.Limit != limit {
			return problem("INVALID_CURSOR"), nil
		}
		afterID = cursor.ID
	}
	conditions := "s.organization_id=$1 AND s.project_id IS NULL"
	args := []any{scope.organizationID}
	if scope.project() {
		conditions = "s.organization_id=$1 AND s.project_id=$2"
		args = append(args, scope.projectID)
	}
	var total int
	if err := s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM webhook_subscriptions s WHERE `+conditions, args...).Scan(&total); err != nil {
		return nil, err
	}
	if afterID != "" {
		args = append(args, afterID)
		conditions += " AND (s.id COLLATE \"C\") > ($" + strconv.Itoa(len(args)) + " COLLATE \"C\")"
	}
	rows, err := s.tx.Query(s.ctx, selectWebhookSubscription+" WHERE "+conditions+
		" ORDER BY s.id COLLATE \"C\" LIMIT "+strconv.Itoa(limit+1), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.WebhookSubscription{}
	for rows.Next() {
		row, err := scanWebhookSubscription(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, row.view())
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	result := coreapi.WebhookSubscriptionList{Items: items, NextCursor: nullable.NewNullNullable[coreapi.CursorToken](), Total: &total}
	if len(items) > limit {
		result.Items = items[:limit]
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(encodeNotificationCursor(webhookSubscriptionCursor{
			ID:        string(items[limit-1].SubscriptionId),
			Scope:     scope.key(),
			Principal: s.principal,
			Limit:     limit,
		})))
	}
	return &projectResponse{status: 200, body: result}, nil
}
