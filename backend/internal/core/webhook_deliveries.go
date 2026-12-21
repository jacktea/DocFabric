package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type notificationEventTarget struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

type notificationEventActor struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
}

// notificationTestPayload is the synthetic business event of a test delivery: a
// §2.1 envelope whose only personal field is the caller's display name and
// whose deep link is the console page of the owning scope.
type notificationTestPayload struct {
	Kind           string                  `json:"kind"`
	OrganizationID string                  `json:"organizationId"`
	ProjectID      *string                 `json:"projectId"`
	Target         notificationEventTarget `json:"target"`
	Actor          notificationEventActor  `json:"actor"`
	Title          string                  `json:"title"`
	Summary        string                  `json:"summary"`
	OccurredAt     string                  `json:"occurredAt"`
	DeepLink       string                  `json:"deepLink"`
}

// testWebhookSubscription enqueues exactly one synthetic delivery. It is never
// retried (max_attempts = 1) and is delivered by the Worker like any other row.
func (s *projectSession) testWebhookSubscription(scope notificationScope, subscriptionID string) (*projectResponse, error) {
	row, reject, err := s.loadWebhookSubscription(scope, subscriptionID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if row.channel == "smtp" {
		deliverable, err := s.smtpDeliverable(scope.organizationID)
		if err != nil {
			return nil, err
		}
		if !deliverable {
			return invalid("/smtp"), nil
		}
	} else if reject := s.validateWebhookTarget(row.targetURL); reject != nil {
		return reject, nil
	}
	actor := strings.TrimSpace(s.auth.DisplayName)
	if actor == "" {
		actor = s.principal
	}
	var projectID *string
	if row.projectID != "" {
		projectID = &row.projectID
	}
	payload, err := json.Marshal(notificationTestPayload{
		Kind:           notificationTestEventKind,
		OrganizationID: scope.organizationID,
		ProjectID:      projectID,
		Target:         notificationEventTarget{Kind: "subscription", ID: row.id},
		Actor:          notificationEventActor{UserID: s.principal, DisplayName: actor},
		Title:          row.name,
		Summary:        actor + " 触发了一条测试通知：" + row.name,
		OccurredAt:     time.Now().UTC().Format("2006-01-02T15:04:05.000000Z07:00"),
		DeepLink:       scope.consolePath(),
	})
	if err != nil {
		return nil, err
	}
	deliveryID := newEntityID("whd")
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO webhook_deliveries(
		id, subscription_id, organization_id, project_id, event_type, event_kind, payload,
		state, attempts, max_attempts, available_at, is_test, triggered_by_user_id)
		VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'pending',0,1,clock_timestamp(),true,$8)`,
		deliveryID, row.id, scope.organizationID, projectID, notificationEventType,
		notificationTestEventKind, string(payload), s.principal); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusAccepted, body: coreapi.WebhookTestDelivery{
		DeliveryId: coreapi.Id(deliveryID),
		State:      coreapi.WebhookDeliveryStatePending,
	}}, nil
}

// webhookDeliveryRow is one webhook_deliveries row. The payload snapshot is
// deliberately not read: records expose state and attempt metadata only.
type webhookDeliveryRow struct {
	id             string
	subscriptionID string
	organizationID string
	projectID      string
	eventType      string
	eventKind      string
	state          string
	attempts       int
	maxAttempts    int
	availableAt    time.Time
	lastAttemptAt  *time.Time
	completedAt    *time.Time
	responseStatus *int
	errorCode      *string
	errorMessage   *string
	durationMs     *int
	isTest         bool
	replayCount    int
	lastReplayedAt *time.Time
	createdAt      time.Time
}

const selectWebhookDelivery = `
SELECT d.id, d.subscription_id, d.organization_id, COALESCE(d.project_id, ''), d.event_type,
       COALESCE(d.event_kind, ''), d.state, d.attempts, d.max_attempts, d.available_at,
       d.last_attempt_at, d.completed_at, d.response_status, d.error_code, d.error_message,
       d.duration_ms, d.is_test, d.replay_count, d.last_replayed_at, d.created_at
FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id`

func scanWebhookDelivery(row pgx.Row) (webhookDeliveryRow, error) {
	var r webhookDeliveryRow
	err := row.Scan(&r.id, &r.subscriptionID, &r.organizationID, &r.projectID, &r.eventType, &r.eventKind,
		&r.state, &r.attempts, &r.maxAttempts, &r.availableAt, &r.lastAttemptAt, &r.completedAt,
		&r.responseStatus, &r.errorCode, &r.errorMessage, &r.durationMs, &r.isTest,
		&r.replayCount, &r.lastReplayedAt, &r.createdAt)
	return r, err
}

func (r webhookDeliveryRow) view() coreapi.WebhookDelivery {
	out := coreapi.WebhookDelivery{
		Attempts:       r.attempts,
		AvailableAt:    r.availableAt,
		CompletedAt:    nullableNotificationTime(r.completedAt),
		CreatedAt:      r.createdAt,
		DeliveryId:     coreapi.Id(r.id),
		DurationMs:     nullableNotificationInt(r.durationMs),
		ErrorCode:      nullableNotificationText(r.errorCode),
		ErrorMessage:   nullableNotificationText(r.errorMessage),
		EventKind:      nullable.NewNullNullable[coreapi.WebhookDeliveryEventKind](),
		EventType:      r.eventType,
		IsTest:         r.isTest,
		LastAttemptAt:  nullableNotificationTime(r.lastAttemptAt),
		MaxAttempts:    r.maxAttempts,
		OrganizationId: coreapi.Id(r.organizationID),
		ProjectId:      nullableNotificationID(r.projectID),
		ResponseStatus: nullableNotificationInt(r.responseStatus),
		State:          coreapi.WebhookDeliveryState(r.state),
		SubscriptionId: coreapi.Id(r.subscriptionID),
		LastReplayedAt: nullableNotificationTime(r.lastReplayedAt),
	}
	replayCount := r.replayCount
	out.ReplayCount = &replayCount
	if r.eventKind != "" {
		out.EventKind = nullable.NewNullableWithValue(coreapi.WebhookDeliveryEventKind(r.eventKind))
	}
	return out
}

// listWebhookDeliveries returns the delivery records newest first. An
// Organization request sees every subscription of the Organization; a Project
// request only its own Project-scoped subscriptions, never the
// Organization-scoped ones (which observe every Project).
func (s *projectSession) listWebhookDeliveries(scope notificationScope, q url.Values) (*projectResponse, error) {
	limit, reject := notificationPageLimit(q)
	if reject != nil {
		return reject, nil
	}
	filters := map[string]string{}
	for name, allowed := range map[string][]string{
		"state": webhookDeliveryStates[:], "channel": webhookSubscriptionChannels[:],
	} {
		if raw, ok := q[name]; ok {
			if !slices.Contains(allowed, raw[0]) {
				return problem("MALFORMED_REQUEST"), nil
			}
			filters[name] = raw[0]
		}
	}
	if raw, ok := q["subscriptionId"]; ok {
		if !idPattern.MatchString(raw[0]) {
			return problem("MALFORMED_REQUEST"), nil
		}
		filters["subscriptionId"] = raw[0]
	}
	filterKey := digest(scope.key() + "|" + filters["state"] + "|" + filters["channel"] + "|" + filters["subscriptionId"])
	var afterCreatedAt *time.Time
	afterID := ""
	if raw, ok := q["cursor"]; ok {
		var cursor webhookDeliveryCursor
		if !decodeNotificationCursor(raw[0], &cursor) || cursor.ID == "" || cursor.CreatedAt.IsZero() ||
			cursor.Scope != scope.key() || cursor.Principal != s.principal || cursor.Limit != limit ||
			cursor.Filter != filterKey {
			return problem("INVALID_CURSOR"), nil
		}
		afterCreatedAt, afterID = &cursor.CreatedAt, cursor.ID
	}
	// An Organization request spans every subscription of the Organization; a
	// Project request is restricted through the joined subscription row.
	conditions := "d.organization_id=$1"
	scopeID := scope.organizationID
	if scope.project() {
		conditions = "s.project_id=$1"
		scopeID = scope.projectID
	}
	args := []any{scopeID}
	for _, clause := range [][2]string{
		{"d.state", filters["state"]},
		{"s.channel", filters["channel"]},
		{"d.subscription_id", filters["subscriptionId"]},
	} {
		if clause[1] == "" {
			continue
		}
		args = append(args, clause[1])
		conditions += " AND " + clause[0] + "=$" + strconv.Itoa(len(args))
	}
	var total int
	if err := s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id WHERE `+conditions, args...).Scan(&total); err != nil {
		return nil, err
	}
	if afterCreatedAt != nil {
		args = append(args, *afterCreatedAt, afterID)
		conditions += " AND (d.created_at, d.id) < ($" + strconv.Itoa(len(args)-1) + ", $" + strconv.Itoa(len(args)) + ")"
	}
	rows, err := s.tx.Query(s.ctx, selectWebhookDelivery+" WHERE "+conditions+
		" ORDER BY d.created_at DESC, d.id DESC LIMIT "+strconv.Itoa(limit+1), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.WebhookDelivery{}
	for rows.Next() {
		row, err := scanWebhookDelivery(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, row.view())
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	result := coreapi.WebhookDeliveryList{Items: items, NextCursor: nullable.NewNullNullable[coreapi.CursorToken](), Total: &total}
	if len(items) > limit {
		last := items[limit-1]
		result.Items = items[:limit]
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(encodeNotificationCursor(webhookDeliveryCursor{
			CreatedAt: last.CreatedAt,
			ID:        string(last.DeliveryId),
			Scope:     scope.key(),
			Principal: s.principal,
			Limit:     limit,
			Filter:    filterKey,
		})))
	}
	return &projectResponse{status: 200, body: result}, nil
}

type webhookReplayInfo struct {
	subscriptionID      string
	subscriptionVersion string
	projectID           string
}

// replayWebhookDeliveryOne resets one failed non-test delivery in place after
// checking the owning project, subscription state and target policy. The
// organization endpoint passes projectScope="" (any delivery of the
// Organization); a Project endpoint passes its exact project id so both the
// delivery and its subscription must belong to that Project.
func (s *projectSession) replayWebhookDeliveryOne(orgID, projectScope, deliveryID string) (*projectResponse, webhookReplayInfo, error) {
	var info webhookReplayInfo
	var state, channel, targetURL, subscriptionVersion string
	var projectID string
	var isTest, enabled bool
	var recipients []string
	var err error
	if projectScope == "" {
		// Organization endpoint: organizations row is already locked. Lock any
		// owning project row FOR SHARE before locking webhook_deliveries so the
		// lock order stays Organization -> Project -> Resource (no LEFT JOIN
		// FOR SHARE, which PostgreSQL rejects with 0A000).
		var owningProjectID string
		err = s.tx.QueryRow(s.ctx, `SELECT COALESCE(project_id,'')
FROM webhook_deliveries WHERE id = $1 AND organization_id = $2`, deliveryID, orgID).Scan(&owningProjectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), info, nil
		}
		if err != nil {
			return nil, info, err
		}
		if owningProjectID != "" {
			var lifecycle string
			err = s.tx.QueryRow(s.ctx, `SELECT lifecycle FROM projects WHERE id = $1 AND organization_id = $2 FOR SHARE`,
				owningProjectID, orgID).Scan(&lifecycle)
			if errors.Is(err, pgx.ErrNoRows) {
				return problem("NOT_FOUND"), info, nil
			}
			if err != nil {
				return nil, info, err
			}
			if lifecycle == "archived" {
				return problem("ARCHIVED"), info, nil
			}
		}
		err = s.tx.QueryRow(s.ctx, `SELECT d.subscription_id, COALESCE(d.project_id,''), d.state, d.is_test,
  s.enabled, s.channel, COALESCE(s.target_url,''), COALESCE(s.recipients, ARRAY[]::text[]),
  s.metadata_version
FROM webhook_deliveries d
JOIN webhook_subscriptions s ON s.id = d.subscription_id
WHERE d.id = $1 AND d.organization_id = $2
FOR UPDATE OF d`, deliveryID, orgID).Scan(&info.subscriptionID, &projectID,
			&state, &isTest, &enabled, &channel, &targetURL, &recipients,
			&subscriptionVersion)
	} else {
		// Project endpoint: notificationProject(..., true) already locked
		// organizations -> projects FOR UPDATE and rejected archived projects.
		err = s.tx.QueryRow(s.ctx, `SELECT d.subscription_id, COALESCE(d.project_id,''), d.state, d.is_test,
  s.enabled, s.channel, COALESCE(s.target_url,''), COALESCE(s.recipients, ARRAY[]::text[]),
  s.metadata_version
FROM webhook_deliveries d
JOIN webhook_subscriptions s ON s.id = d.subscription_id
WHERE d.id = $1 AND d.organization_id = $2
  AND d.project_id = $3 AND s.project_id = $3
FOR UPDATE OF d`, deliveryID, orgID, projectScope).Scan(&info.subscriptionID, &projectID,
			&state, &isTest, &enabled, &channel, &targetURL, &recipients,
			&subscriptionVersion)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), info, nil
	}
	if err != nil {
		return nil, info, err
	}
	info.subscriptionVersion = subscriptionVersion
	info.projectID = projectID
	if !enabled {
		return problem("SUBSCRIPTION_DISABLED"), info, nil
	}
	if state != "dead" || isTest {
		return problem("WEBHOOK_DELIVERY_NOT_REPLAYABLE"), info, nil
	}
	if channel == "smtp" {
		deliverable, err := s.smtpDeliverable(orgID)
		if err != nil {
			return nil, info, err
		}
		if !deliverable {
			return invalid("/smtp"), info, nil
		}
	} else if reject := s.validateWebhookTarget(targetURL); reject != nil {
		return reject, info, nil
	}
	var replayCount int
	var lastReplayedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `UPDATE webhook_deliveries
SET state = 'pending', attempts = 0, available_at = clock_timestamp(),
    completed_at = NULL, error_code = NULL, error_message = NULL,
    response_status = NULL, duration_ms = NULL,
    replay_count = replay_count + 1, last_replayed_at = clock_timestamp(),
    last_replayed_by_user_id = $2
WHERE id = $1 AND state = 'dead' AND is_test = false
RETURNING replay_count, last_replayed_at`, deliveryID, s.principal).Scan(&replayCount, &lastReplayedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("WEBHOOK_DELIVERY_NOT_REPLAYABLE"), info, nil
	}
	if err != nil {
		return nil, info, err
	}
	return &projectResponse{status: 200, body: coreapi.WebhookDeliveryReplayResult{
		DeliveryId:     coreapi.Id(deliveryID),
		State:          coreapi.WebhookDeliveryStatePending,
		ReplayCount:    replayCount,
		LastReplayedAt: nullableNotificationTime(lastReplayedAt),
	}}, info, nil
}

func (s *projectSession) replayOrganizationWebhookDelivery(orgID, deliveryID string) (*projectResponse, error) {
	orgScope, reject, err := s.notificationOrganization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(deliveryID) {
		return invalid("/deliveryId"), nil
	}
	guard, replay, err := s.beginOpsReplay("organization:"+orgScope.organizationID, "webhook-delivery-replay", deliveryID)
	if err != nil || replay != nil {
		return replay, err
	}
	response, _, err := s.replayWebhookDeliveryOne(orgScope.organizationID, "", deliveryID)
	if err != nil || response.status >= 400 {
		return response, err
	}
	if err := s.writeOrganizationOpsAudit(orgScope.organizationID, "webhook-delivery-replay"); err != nil {
		return nil, err
	}
	return s.finishOpsReplay(guard, response)
}

func (s *projectSession) replayProjectWebhookDelivery(projectID, deliveryID string) (*projectResponse, error) {
	scope, reject, err := s.notificationProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(deliveryID) {
		return invalid("/deliveryId"), nil
	}
	guard, replay, err := s.beginOpsReplay("project:"+scope.projectID, "webhook-delivery-replay", deliveryID)
	if err != nil || replay != nil {
		return replay, err
	}
	response, info, err := s.replayWebhookDeliveryOne(scope.organizationID, scope.projectID, deliveryID)
	if err != nil || response.status >= 400 {
		return response, err
	}
	target := map[string]any{
		"kind": "webhook_subscription", "id": info.subscriptionID, "relatedId": deliveryID,
	}
	versions := map[string]any{"metadataVersion": info.subscriptionVersion}
	if err := s.writeProjectOpsAudit(scope.projectID, "webhook-delivery-replay", "updated",
		info.subscriptionID, target, versions); err != nil {
		return nil, err
	}
	return s.finishOpsReplay(guard, response)
}

func (a *API) bulkReplayOrganizationWebhookDeliveriesStandalone(ctx context.Context, orgID string) (*projectResponse, error) {
	return a.runOpsBulkReplay(ctx, opsBulkReplayConfig{
		operation: opBulkReplayOrganizationWebhook,
		opsOp:     "webhook-delivery-bulk-replay",
		idField:   "deliveryIds",
		targetID:  orgID,
		authorize: func(s *projectSession, targetID string) (string, string, string, *projectResponse, error) {
			orgScope, reject, err := s.notificationOrganization(targetID)
			if reject != nil || err != nil {
				return "", "", "", reject, err
			}
			return orgScope.organizationID, "", "organization:" + orgScope.organizationID, nil, nil
		},
		execItem: func(s *projectSession, orgID, _, deliveryID string) (*projectResponse, error) {
			resp, _, err := s.replayWebhookDeliveryOne(orgID, "", deliveryID)
			return resp, err
		},
		writeAud: func(s *projectSession, orgID, _ string) error {
			return s.writeOrganizationOpsAudit(orgID, "webhook-delivery-bulk-replay")
		},
	})
}

func (a *API) bulkReplayProjectWebhookDeliveriesStandalone(ctx context.Context, projectID string) (*projectResponse, error) {
	return a.runOpsBulkReplay(ctx, opsBulkReplayConfig{
		operation: opBulkReplayProjectWebhook,
		opsOp:     "webhook-delivery-bulk-replay",
		idField:   "deliveryIds",
		targetID:  projectID,
		authorize: func(s *projectSession, targetID string) (string, string, string, *projectResponse, error) {
			scope, reject, err := s.notificationProject(targetID, true)
			if reject != nil || err != nil {
				return "", "", "", reject, err
			}
			return scope.organizationID, scope.projectID, "project:" + scope.projectID, nil, nil
		},
		execItem: func(s *projectSession, orgID, projectID, deliveryID string) (*projectResponse, error) {
			resp, _, err := s.replayWebhookDeliveryOne(orgID, projectID, deliveryID)
			return resp, err
		},
		writeAud: func(s *projectSession, _, projectID string) error {
			version, err := s.projectMetadataVersion(projectID)
			if err != nil {
				return err
			}
			target := map[string]any{"kind": "project", "id": projectID}
			versions := map[string]any{"metadataVersion": version}
			return s.writeProjectOpsAudit(projectID, "webhook-delivery-bulk-replay", "updated",
				projectID, target, versions)
		},
	})
}

func (a *API) ReplayOrganizationWebhookDelivery(ctx context.Context, r coreapi.ReplayOrganizationWebhookDeliveryRequestObject) (coreapi.ReplayOrganizationWebhookDeliveryResponseObject, error) {
	return a.projectOperation(ctx, opReplayOrganizationWebhook, r.OrganizationId, string(r.DeliveryId))
}

func (a *API) BulkReplayOrganizationWebhookDeliveries(ctx context.Context, r coreapi.BulkReplayOrganizationWebhookDeliveriesRequestObject) (coreapi.BulkReplayOrganizationWebhookDeliveriesResponseObject, error) {
	return a.projectOperation(ctx, opBulkReplayOrganizationWebhook, r.OrganizationId, nil)
}

func (a *API) ReplayProjectWebhookDelivery(ctx context.Context, r coreapi.ReplayProjectWebhookDeliveryRequestObject) (coreapi.ReplayProjectWebhookDeliveryResponseObject, error) {
	return a.projectOperation(ctx, opReplayProjectWebhook, r.ProjectId, string(r.DeliveryId))
}

func (a *API) BulkReplayProjectWebhookDeliveries(ctx context.Context, r coreapi.BulkReplayProjectWebhookDeliveriesRequestObject) (coreapi.BulkReplayProjectWebhookDeliveriesResponseObject, error) {
	return a.projectOperation(ctx, opBulkReplayProjectWebhook, r.ProjectId, nil)
}

func (p *projectResponse) VisitReplayOrganizationWebhookDeliveryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitBulkReplayOrganizationWebhookDeliveriesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplayProjectWebhookDeliveryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitBulkReplayProjectWebhookDeliveriesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
