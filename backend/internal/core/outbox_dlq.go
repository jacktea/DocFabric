package core

// P8-T037 (ADR-080 D3): Organization Outbox dead-letter queue inspection,
// fail-closed replay classification, single/bulk replay and explicit discard.
// Replayed rows reset their retry budget in place without touching immutable
// envelope columns; discarded rows stay as immutable history and are skipped
// by every Worker claim. All operator mutations use strong Idempotency-Key
// replay through ops_replay_requests and write transactional organization
// audit records.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// outboxDeadLetterAttempts mirrors worker.DefaultMaxAttempts (5): outbox
// events have no max_attempts column, so a dead letter is an unprocessed row
// whose attempt counter reached the default Worker budget.
const outboxDeadLetterAttempts = 5

type outboxPayloadMeta struct {
	Operation string `json:"operation"`
	Change    string `json:"change"`
	Target    *struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
	} `json:"target"`
}

func parseOutboxPayloadMeta(payload []byte) (outboxPayloadMeta, bool) {
	var meta outboxPayloadMeta
	if len(payload) == 0 || json.Unmarshal(payload, &meta) != nil {
		return meta, false
	}
	return meta, true
}

// classifyOutboxReplayability is the authoritative closed replay whitelist
// (Spec §3.2 / ADR-080 D3). Unknown or malformed event shapes fail closed.
func classifyOutboxReplayability(eventType string, payload []byte) (bool, string) {
	switch eventType {
	case "outbox.probe", "notification.event.v1":
		return true, ""
	case "ai.job.v1":
		return false, "AI_JOB_TERMINAL"
	case "transfer.job.v1":
		return false, "TRANSFER_JOB_TERMINAL"
	case "core.change.v1":
		meta, ok := parseOutboxPayloadMeta(payload)
		if !ok {
			return false, "UNKNOWN_EVENT_TYPE"
		}
		if meta.Target != nil && meta.Target.Kind == "publication_build" &&
			meta.Operation == "publication-build-create" && meta.Change == "created" {
			return false, "PUBLICATION_BUILD_TERMINAL"
		}
		return true, ""
	default:
		return false, "UNKNOWN_EVENT_TYPE"
	}
}

func outboxReplayUnsupportedProblem(reason string) *projectResponse {
	p := problem("OUTBOX_REPLAY_UNSUPPORTED_EVENT")
	p.body.(map[string]any)["nonReplayableReason"] = reason
	return p
}

func nullableOutboxReason(reason string) nullable.Nullable[coreapi.OutboxDlqNonReplayableReason] {
	if reason == "" {
		return nullable.NewNullNullable[coreapi.OutboxDlqNonReplayableReason]()
	}
	return nullable.NewNullableWithValue[coreapi.OutboxDlqNonReplayableReason](coreapi.OutboxDlqNonReplayableReason(reason))
}

func nullableOutboxChange(value string) nullable.Nullable[coreapi.OutboxDlqEventChange] {
	switch value {
	case "created", "updated", "deleted":
		return nullable.NewNullableWithValue(coreapi.OutboxDlqEventChange(value))
	default:
		return nullable.NewNullNullable[coreapi.OutboxDlqEventChange]()
	}
}

func nullableOutboxString(value string) nullable.Nullable[string] {
	if value == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(value)
}

func nullableOutboxID(value string) nullable.Nullable[coreapi.Id] {
	if value == "" || !idPattern.MatchString(value) {
		return nullable.NewNullNullable[coreapi.Id]()
	}
	return nullable.NewNullableWithValue[coreapi.Id](coreapi.Id(value))
}

type outboxDlqRow struct {
	eventID        string
	projectID      string
	eventType      string
	aggregateID    string
	attempts       int
	replayCount    int
	lastReplayedAt *time.Time
	lastReplayedBy *string
	discardedAt    *time.Time
	discardedBy    *string
	discardReason  *string
	lastError      *string
	occurredAt     time.Time
	payload        []byte
}

func scanOutboxDlqRow(row pgx.Row) (outboxDlqRow, error) {
	var r outboxDlqRow
	err := row.Scan(&r.eventID, &r.projectID, &r.eventType, &r.aggregateID,
		&r.attempts, &r.replayCount, &r.lastReplayedAt, &r.lastReplayedBy,
		&r.discardedAt, &r.discardedBy, &r.discardReason, &r.lastError,
		&r.occurredAt, &r.payload)
	return r, err
}

func (r outboxDlqRow) view() coreapi.OutboxDlqEvent {
	state := coreapi.OutboxDlqEventStateDead
	if r.discardedAt != nil {
		state = coreapi.OutboxDlqEventStateDiscarded
	}
	replayable, reason := classifyOutboxReplayability(r.eventType, r.payload)
	meta, _ := parseOutboxPayloadMeta(r.payload)
	targetKind, targetID, operation, change := "", "", "", ""
	if meta.Target != nil {
		targetKind, targetID = meta.Target.Kind, meta.Target.ID
	}
	operation, change = meta.Operation, meta.Change
	if utf8.RuneCountInString(targetKind) > 64 {
		targetKind = ""
	}
	if utf8.RuneCountInString(operation) > 64 {
		operation = ""
	}
	return coreapi.OutboxDlqEvent{
		EventId:              coreapi.Id(r.eventID),
		ProjectId:            coreapi.Id(r.projectID),
		EventType:            r.eventType,
		AggregateId:          coreapi.Id(r.aggregateID),
		State:                state,
		Attempts:             r.attempts,
		ReplayCount:          r.replayCount,
		LastReplayedAt:       nullableNotificationTime(r.lastReplayedAt),
		LastReplayedByUserId: nullableAuditID(r.lastReplayedBy),
		DiscardedAt:          nullableNotificationTime(r.discardedAt),
		DiscardedByUserId:    nullableAuditID(r.discardedBy),
		DiscardReason:        nullableNotificationText(r.discardReason),
		LastError:            nullableNotificationText(redactOpsError(r.lastError)),
		Replayable:           replayable,
		NonReplayableReason:  nullableOutboxReason(reason),
		OccurredAt:           r.occurredAt.UTC(),
		TargetKind:           nullableOutboxString(targetKind),
		TargetId:             nullableOutboxID(targetID),
		Operation:            nullableOutboxString(operation),
		Change:               nullableOutboxChange(change),
	}
}

type outboxDlqFilter struct {
	state      string
	projectID  string
	eventType  string
	targetKind string
	replayable *bool
	from       *time.Time
	to         *time.Time
}

func parseOutboxDlqFilter(q url.Values) (outboxDlqFilter, *projectResponse) {
	f := outboxDlqFilter{state: "dead"}
	if raw, ok := q["state"]; ok {
		f.state = raw[0]
		if f.state != "dead" && f.state != "discarded" && f.state != "all" {
			return f, problem("MALFORMED_REQUEST")
		}
	}
	if raw, ok := q["projectId"]; ok {
		if !idPattern.MatchString(raw[0]) {
			return f, problem("MALFORMED_REQUEST")
		}
		f.projectID = raw[0]
	}
	if raw, ok := q["eventType"]; ok {
		if n := utf8.RuneCountInString(raw[0]); n < 1 || n > 64 {
			return f, problem("MALFORMED_REQUEST")
		}
		f.eventType = raw[0]
	}
	if raw, ok := q["targetKind"]; ok {
		if n := utf8.RuneCountInString(raw[0]); n < 1 || n > 64 {
			return f, problem("MALFORMED_REQUEST")
		}
		f.targetKind = raw[0]
	}
	if raw, ok := q["replayable"]; ok {
		switch raw[0] {
		case "true":
			v := true
			f.replayable = &v
		case "false":
			v := false
			f.replayable = &v
		default:
			return f, problem("MALFORMED_REQUEST")
		}
	}
	if raw, ok := q["from"]; ok {
		parsed, err := time.Parse(time.RFC3339Nano, raw[0])
		if err != nil {
			return f, problem("MALFORMED_REQUEST")
		}
		f.from = &parsed
	}
	if raw, ok := q["to"]; ok {
		parsed, err := time.Parse(time.RFC3339Nano, raw[0])
		if err != nil {
			return f, problem("MALFORMED_REQUEST")
		}
		f.to = &parsed
	}
	return f, nil
}

func outboxDlqFilterDigest(scopeID string, f outboxDlqFilter) string {
	replayable := ""
	if f.replayable != nil {
		replayable = strconv.FormatBool(*f.replayable)
	}
	return keysetFilterDigest(opListOrganizationOutboxDlq, scopeID, f.state, f.projectID,
		f.eventType, f.targetKind, replayable, auditTimeKey(f.from), auditTimeKey(f.to))
}

const outboxReplayableSQL = `(e.event_type = 'outbox.probe'
  OR e.event_type = 'notification.event.v1'
  OR (e.event_type = 'core.change.v1' AND NOT (
    COALESCE(e.payload->'target'->>'kind','') = 'publication_build'
    AND COALESCE(e.payload->>'operation','') = 'publication-build-create'
    AND COALESCE(e.payload->>'change','') = 'created')))`

func (s *projectSession) listOrganizationOutboxDlq(orgID string, q url.Values) (*projectResponse, error) {
	orgScope, reject, err := s.notificationOrganization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	filter, reject := parseOutboxDlqFilter(q)
	if reject != nil {
		return reject, nil
	}
	limit, reject := auditPageLimit(q)
	if reject != nil {
		return reject, nil
	}
	generation, err := s.permissionGeneration(orgScope.organizationID)
	if err != nil {
		return nil, err
	}
	scopeID := "organization:" + orgScope.organizationID
	threshold := s.api.outboxDeadLetterThreshold()
	args := []any{orgScope.organizationID}
	conditions := []string{"p.organization_id = $1"}
	switch filter.state {
	case "dead":
		args = append(args, threshold)
		conditions = append(conditions, fmt.Sprintf("e.processed_at IS NULL AND e.discarded_at IS NULL AND e.attempts >= $%d", len(args)))
	case "discarded":
		conditions = append(conditions, "e.processed_at IS NULL AND e.discarded_at IS NOT NULL")
	case "all":
		args = append(args, threshold)
		conditions = append(conditions, fmt.Sprintf("e.processed_at IS NULL AND (e.discarded_at IS NOT NULL OR e.attempts >= $%d)", len(args)))
	}
	add := func(expr string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(expr, len(args)))
	}
	if filter.projectID != "" {
		add("e.project_id = $%d", filter.projectID)
	}
	if filter.eventType != "" {
		add("e.event_type = $%d", filter.eventType)
	}
	if filter.targetKind != "" {
		add("e.payload->'target'->>'kind' = $%d", filter.targetKind)
	}
	if filter.replayable != nil {
		if *filter.replayable {
			conditions = append(conditions, outboxReplayableSQL)
		} else {
			conditions = append(conditions, "NOT "+outboxReplayableSQL)
		}
	}
	if filter.from != nil {
		add("e.occurred_at >= $%d", *filter.from)
	}
	if filter.to != nil {
		add("e.occurred_at < $%d", *filter.to)
	}
	whereSQL := " WHERE " + strings.Join(conditions, " AND ")
	fromSQL := ` FROM outbox_events e JOIN projects p ON p.id = e.project_id`
	var total int
	if err := s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int`+fromSQL+whereSQL, args...).Scan(&total); err != nil {
		return nil, err
	}
	digest := outboxDlqFilterDigest(scopeID, filter)
	var cursorTS *time.Time
	cursorID := ""
	if raw, ok := q["cursor"]; ok {
		keys, reject := s.decodeKeysetCursor(raw[0], opListOrganizationOutboxDlq, scopeID, generation, limit, digest, 2)
		if reject != nil {
			return reject, nil
		}
		parsed, parseErr := time.Parse(time.RFC3339Nano, keys[0])
		if parseErr != nil {
			return problem("INVALID_CURSOR"), nil
		}
		cursorTS, cursorID = &parsed, keys[1]
	}
	pageArgs := append([]any{}, args...)
	pageWhere := whereSQL
	if cursorTS != nil {
		pageArgs = append(pageArgs, *cursorTS, cursorID)
		pageWhere += fmt.Sprintf(` AND (e.occurred_at, e.id COLLATE "C") < ($%d::timestamptz, $%d COLLATE "C")`,
			len(pageArgs)-1, len(pageArgs))
	}
	pageArgs = append(pageArgs, limit+1)
	rows, err := s.tx.Query(s.ctx, `SELECT e.id, e.project_id, e.event_type, e.aggregate_id,
 e.attempts, e.replay_count, e.last_replayed_at, e.last_replayed_by_user_id,
 e.discarded_at, e.discarded_by_user_id, e.discard_reason, e.last_error,
 e.occurred_at, e.payload`+fromSQL+pageWhere+
		` ORDER BY e.occurred_at DESC, e.id COLLATE "C" DESC LIMIT $`+strconv.Itoa(len(pageArgs)), pageArgs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	records := make([]outboxDlqRow, 0, limit+1)
	for rows.Next() {
		record, scanErr := scanOutboxDlqRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	hasMore := len(records) > limit
	if hasMore {
		records = records[:limit]
	}
	items := make([]coreapi.OutboxDlqEvent, 0, len(records))
	for _, record := range records {
		items = append(items, record.view())
	}
	result := coreapi.OutboxDlqList{Items: items, NextCursor: nullable.NewNullNullable[coreapi.CursorToken](), Total: &total}
	if hasMore && len(records) > 0 {
		last := records[len(records)-1]
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(
			s.encodeKeysetCursor(opListOrganizationOutboxDlq, scopeID, generation, limit, digest,
				last.occurredAt.UTC().Format(time.RFC3339Nano), last.eventID)))
	}
	return &projectResponse{status: 200, body: result}, nil
}

func (s *projectSession) lockOutboxEventProject(orgID, eventID string) (string, *projectResponse, error) {
	var projectID string
	err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM outbox_events WHERE id = $1`, eventID).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", nil, err
	}
	var lifecycle string
	// Lock order (ADR-010 / STATUS.md): organizations (already locked) -> projects -> outbox_events.
	err = s.tx.QueryRow(s.ctx, `SELECT lifecycle FROM projects WHERE id = $1 AND organization_id = $2 FOR SHARE`,
		projectID, orgID).Scan(&lifecycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", nil, err
	}
	if lifecycle == "archived" {
		return "", problem("ARCHIVED"), nil
	}
	return projectID, nil, nil
}

func (s *projectSession) replayOutboxDlqOne(orgID, eventID string) (*projectResponse, error) {
	projectID, reject, err := s.lockOutboxEventProject(orgID, eventID)
	if reject != nil || err != nil {
		return reject, err
	}
	threshold := s.api.outboxDeadLetterThreshold()
	var eventType string
	var payload []byte
	var attempts, replayCount int
	var lastReplayedAt, processedAt, discardedAt *time.Time
	var discardReason *string
	err = s.tx.QueryRow(s.ctx, `SELECT event_type, payload, attempts, replay_count,
 last_replayed_at, processed_at, discarded_at, discard_reason
FROM outbox_events
WHERE id = $1 AND project_id = $2
FOR UPDATE`, eventID, projectID).Scan(&eventType, &payload, &attempts, &replayCount,
		&lastReplayedAt, &processedAt, &discardedAt, &discardReason)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if processedAt != nil || discardedAt != nil || attempts < threshold {
		return problem("OUTBOX_EVENT_NOT_DEAD"), nil
	}
	replayable, reason := classifyOutboxReplayability(eventType, payload)
	if !replayable {
		return outboxReplayUnsupportedProblem(reason), nil
	}
	err = s.tx.QueryRow(s.ctx, `UPDATE outbox_events
SET attempts = 0, available_at = clock_timestamp(),
    replay_count = replay_count + 1,
    last_replayed_at = clock_timestamp(),
    last_replayed_by_user_id = $2
WHERE id = $1 AND processed_at IS NULL AND discarded_at IS NULL AND attempts >= $3
RETURNING attempts, replay_count, last_replayed_at, discarded_at, discard_reason`,
		eventID, s.principal, threshold).Scan(&attempts, &replayCount,
		&lastReplayedAt, &discardedAt, &discardReason)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("OUTBOX_EVENT_NOT_DEAD"), nil
	}
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: coreapi.OutboxDlqReplayResult{
		EventId:        coreapi.Id(eventID),
		Action:         coreapi.OutboxDlqReplayActionReplay,
		Attempts:       attempts,
		ReplayCount:    replayCount,
		LastReplayedAt: nullableNotificationTime(lastReplayedAt),
		DiscardedAt:    nullableNotificationTime(discardedAt),
		DiscardReason:  nullableNotificationText(discardReason),
	}}, nil
}

func (s *projectSession) replayOrganizationOutboxDlqEvent(orgID, eventID string) (*projectResponse, error) {
	orgScope, reject, err := s.notificationOrganization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(eventID) {
		return invalid("/eventId"), nil
	}
	guard, replay, err := s.beginOpsReplay("organization:"+orgScope.organizationID, "outbox-dlq-replay", eventID)
	if err != nil || replay != nil {
		return replay, err
	}
	response, err := s.replayOutboxDlqOne(orgScope.organizationID, eventID)
	if err != nil || response.status >= 400 {
		return response, err
	}
	if err := s.writeOrganizationOpsAudit(orgScope.organizationID, "outbox-dlq-replay"); err != nil {
		return nil, err
	}
	return s.finishOpsReplay(guard, response)
}

func responseCode(resp *projectResponse) string {
	if resp != nil {
		if body, ok := resp.body.(map[string]any); ok {
			if code, ok := body["code"].(string); ok && code != "" {
				return code
			}
		}
	}
	return "INTERNAL_ERROR"
}

func (a *API) bulkReplayOrganizationOutboxDlqStandalone(ctx context.Context, orgID string) (*projectResponse, error) {
	return a.runOpsBulkReplay(ctx, opsBulkReplayConfig{
		operation: opBulkReplayOrganizationOutbox,
		opsOp:     "outbox-dlq-bulk-replay",
		idField:   "eventIds",
		targetID:  orgID,
		authorize: func(s *projectSession, targetID string) (string, string, string, *projectResponse, error) {
			orgScope, reject, err := s.notificationOrganization(targetID)
			if reject != nil || err != nil {
				return "", "", "", reject, err
			}
			return orgScope.organizationID, "", "organization:" + orgScope.organizationID, nil, nil
		},
		execItem: func(s *projectSession, orgID, _, eventID string) (*projectResponse, error) {
			return s.replayOutboxDlqOne(orgID, eventID)
		},
		writeAud: func(s *projectSession, orgID, _ string) error {
			return s.writeOrganizationOpsAudit(orgID, "outbox-dlq-replay")
		},
	})
}

func (s *projectSession) discardOrganizationOutboxDlqEvent(orgID, eventID string) (*projectResponse, error) {
	orgScope, reject, err := s.notificationOrganization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(eventID) {
		return invalid("/eventId"), nil
	}
	reason, reject := parseDiscardReason(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	guard, replay, err := s.beginOpsReplay("organization:"+orgScope.organizationID, "outbox-dlq-discard", eventID)
	if err != nil || replay != nil {
		return replay, err
	}
	projectID, reject, err := s.lockOutboxEventProject(orgScope.organizationID, eventID)
	if reject != nil || err != nil {
		return reject, err
	}
	threshold := s.api.outboxDeadLetterThreshold()
	var attempts, replayCount int
	var lastReplayedAt, processedAt, discardedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT attempts, replay_count, last_replayed_at,
 processed_at, discarded_at
FROM outbox_events
WHERE id = $1 AND project_id = $2
FOR UPDATE`, eventID, projectID).Scan(&attempts, &replayCount,
		&lastReplayedAt, &processedAt, &discardedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if processedAt != nil || discardedAt != nil || attempts < threshold {
		return problem("OUTBOX_EVENT_NOT_DEAD"), nil
	}
	var storedReason *string
	err = s.tx.QueryRow(s.ctx, `UPDATE outbox_events
SET discarded_at = clock_timestamp(), discarded_by_user_id = $2, discard_reason = $3
WHERE id = $1 AND processed_at IS NULL AND discarded_at IS NULL AND attempts >= $4
RETURNING attempts, replay_count, last_replayed_at, discarded_at, discard_reason`,
		eventID, s.principal, reason, threshold).Scan(&attempts, &replayCount,
		&lastReplayedAt, &discardedAt, &storedReason)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("OUTBOX_EVENT_NOT_DEAD"), nil
	}
	if err != nil {
		return nil, err
	}
	if err := s.writeOrganizationOpsAudit(orgScope.organizationID, "outbox-dlq-discard"); err != nil {
		return nil, err
	}
	response := &projectResponse{status: 200, body: coreapi.OutboxDlqReplayResult{
		EventId:        coreapi.Id(eventID),
		Action:         coreapi.OutboxDlqReplayActionDiscard,
		Attempts:       attempts,
		ReplayCount:    replayCount,
		LastReplayedAt: nullableNotificationTime(lastReplayedAt),
		DiscardedAt:    nullableNotificationTime(discardedAt),
		DiscardReason:  nullableNotificationText(storedReason),
	}}
	return s.finishOpsReplay(guard, response)
}

func (a *API) ListOrganizationOutboxDlq(ctx context.Context, r coreapi.ListOrganizationOutboxDlqRequestObject) (coreapi.ListOrganizationOutboxDlqResponseObject, error) {
	return a.projectOperation(ctx, opListOrganizationOutboxDlq, r.OrganizationId, nil)
}

func (a *API) ReplayOrganizationOutboxDlqEvent(ctx context.Context, r coreapi.ReplayOrganizationOutboxDlqEventRequestObject) (coreapi.ReplayOrganizationOutboxDlqEventResponseObject, error) {
	return a.projectOperation(ctx, opReplayOrganizationOutboxDlq, r.OrganizationId, string(r.EventId))
}

func (a *API) BulkReplayOrganizationOutboxDlq(ctx context.Context, r coreapi.BulkReplayOrganizationOutboxDlqRequestObject) (coreapi.BulkReplayOrganizationOutboxDlqResponseObject, error) {
	return a.projectOperation(ctx, opBulkReplayOrganizationOutbox, r.OrganizationId, nil)
}

func (a *API) DiscardOrganizationOutboxDlqEvent(ctx context.Context, r coreapi.DiscardOrganizationOutboxDlqEventRequestObject) (coreapi.DiscardOrganizationOutboxDlqEventResponseObject, error) {
	return a.projectOperation(ctx, opDiscardOrganizationOutboxDlq, r.OrganizationId, string(r.EventId))
}

func (p *projectResponse) VisitListOrganizationOutboxDlqResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplayOrganizationOutboxDlqEventResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitBulkReplayOrganizationOutboxDlqResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDiscardOrganizationOutboxDlqEventResponse(w http.ResponseWriter) error {
	return p.write(w)
}
