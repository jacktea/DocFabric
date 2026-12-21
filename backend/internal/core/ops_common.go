package core

// Shared plumbing for the P8-T037 observability operations (ADR-080 D2/D3):
// operation names, strong Idempotency-Key replay through ops_replay_requests,
// transactional audit writers for the five organization operations and the
// project-scoped operations, and small redaction helpers for operator error
// summaries. Nothing in this file returns raw payload, bodies, URLs,
// recipients or credentials.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// OpenAPI operation ids double as the Core dispatcher operation names and as
// the cursor operation bindings.
const (
	opListOrganizationAuditLogs     = "listOrganizationAuditLogs"
	opExportOrganizationAuditLogs   = "exportOrganizationAuditLogs"
	opListProjectAuditLogs          = "listProjectAuditLogs"
	opExportProjectAuditLogs        = "exportProjectAuditLogs"
	opListOrganizationOutboxDlq     = "listOrganizationOutboxDlq"
	opReplayOrganizationOutboxDlq   = "replayOrganizationOutboxDlqEvent"
	opBulkReplayOrganizationOutbox  = "bulkReplayOrganizationOutboxDlq"
	opDiscardOrganizationOutboxDlq  = "discardOrganizationOutboxDlqEvent"
	opReplayOrganizationWebhook     = "replayOrganizationWebhookDelivery"
	opBulkReplayOrganizationWebhook = "bulkReplayOrganizationWebhookDeliveries"
	opReplayProjectWebhook          = "replayProjectWebhookDelivery"
	opBulkReplayProjectWebhook      = "bulkReplayProjectWebhookDeliveries"
)

func isObservabilityOpsOperation(operation string) bool {
	switch operation {
	case opListOrganizationAuditLogs, opExportOrganizationAuditLogs,
		opListProjectAuditLogs, opExportProjectAuditLogs,
		opListOrganizationOutboxDlq, opReplayOrganizationOutboxDlq,
		opBulkReplayOrganizationOutbox, opDiscardOrganizationOutboxDlq,
		opReplayOrganizationWebhook, opBulkReplayOrganizationWebhook,
		opReplayProjectWebhook, opBulkReplayProjectWebhook:
		return true
	}
	return false
}

// ensureOpsResponseHeaders attaches the contract-required nosniff header to
// every observability operation response, including problem responses.
func ensureOpsResponseHeaders(operation string, resp *projectResponse) *projectResponse {
	if resp == nil || !isObservabilityOpsOperation(operation) {
		return resp
	}
	if resp.headers == nil {
		resp.headers = map[string]string{}
	}
	if _, ok := resp.headers["X-Content-Type-Options"]; !ok {
		resp.headers["X-Content-Type-Options"] = "nosniff"
	}
	return resp
}

// parseOpsIDList validates the closed { "<field>": [Id...] } body shared by
// the bulk replay operations: 1..50 unique ids and no extra members.
func parseOpsIDList(body map[string]json.RawMessage, field string) ([]string, *projectResponse) {
	if len(body) == 0 {
		return nil, invalid("")
	}
	if reject := allowBodyKeys(body, field); reject != nil {
		return nil, reject
	}
	raw, ok := body[field]
	if !ok || string(raw) == "null" {
		return nil, invalid("/" + field)
	}
	var ids []string
	if json.Unmarshal(raw, &ids) != nil || len(ids) < 1 || len(ids) > 50 {
		return nil, invalid("/" + field)
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !idPattern.MatchString(id) || seen[id] {
			return nil, invalid("/" + field)
		}
		seen[id] = true
	}
	return ids, nil
}

// parseDiscardReason validates the closed { reason: string } body: a trimmed
// non-blank reason of at most 500 runes (matching the migration 0019 CHECK).
func parseDiscardReason(body map[string]json.RawMessage) (string, *projectResponse) {
	if len(body) == 0 {
		return "", invalid("")
	}
	if reject := allowBodyKeys(body, "reason"); reject != nil {
		return "", reject
	}
	raw, ok := body["reason"]
	if !ok || string(raw) == "null" {
		return "", invalid("/reason")
	}
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return "", invalid("/reason")
	}
	if utf8.RuneCountInString(value) > 500 {
		return "", invalid("/reason")
	}
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || utf8.RuneCountInString(trimmed) > 500 {
		return "", invalid("/reason")
	}
	return trimmed, nil
}

type opsReplayGuard struct {
	key         string
	scopeKey    string
	operation   string
	fingerprint string
}

// beginOpsReplay enforces an Idempotency-Key on an operator replay/discard
// POST. The key is scoped to principal, scope and operation; an identical
// 24-hour request replays the stored 2xx response from ops_replay_requests, a
// different intent is 409 IDEMPOTENCY_KEY_REUSED, and an in-flight request is
// 409 IDEMPOTENCY_IN_PROGRESS.
func (s *projectSession) beginOpsReplay(scopeKey, operation, targetID string) (*opsReplayGuard, *projectResponse, error) {
	keys := s.wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return nil, problem("MALFORMED_REQUEST"), nil
	}
	key := keys[0]
	var locked bool
	if err := s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))",
		s.principal+"|"+scopeKey+"|"+operation+"|"+key).Scan(&locked); err != nil {
		return nil, nil, err
	}
	if !locked {
		return nil, problem("IDEMPOTENCY_IN_PROGRESS"), nil
	}
	fingerprint := digest(scopeKey + "|" + operation + "|" + targetID + "|" + canonicalFingerprint(s.wire.body))
	var storedFingerprint string
	var storedBody []byte
	var status int
	err := s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body,response_status
FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key=$2 AND operation=$3 AND request_key=$4
  AND completed_at > clock_timestamp() - interval '24 hours'`,
		s.principal, scopeKey, operation, key).Scan(&storedFingerprint, &storedBody, &status)
	if err == nil {
		if status == http.StatusAccepted {
			return nil, problem("IDEMPOTENCY_IN_PROGRESS"), nil
		}
		if storedFingerprint != fingerprint {
			return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var body any
		if err = json.Unmarshal(storedBody, &body); err != nil {
			return nil, nil, err
		}
		return nil, &projectResponse{status: status, body: body}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, err
	}
	// A row older than 24 hours is expired; replace it with this new intent.
	if _, err = s.tx.Exec(s.ctx, `DELETE FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key=$2 AND operation=$3 AND request_key=$4`,
		s.principal, scopeKey, operation, key); err != nil {
		return nil, nil, err
	}
	return &opsReplayGuard{key: key, scopeKey: scopeKey, operation: operation, fingerprint: fingerprint}, nil, nil
}

// finishOpsReplay stores a successful 2xx response in ops_replay_requests
// inside the same transaction as the mutation and its audit row.
func (s *projectSession) finishOpsReplay(guard *opsReplayGuard, resp *projectResponse) (*projectResponse, error) {
	if guard == nil || resp == nil || resp.status < 200 || resp.status > 299 {
		return resp, nil
	}
	raw, err := json.Marshal(resp.body)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO ops_replay_requests
(principal_id, scope_key, operation, request_key, fingerprint, response_status, response_body)
VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
		s.principal, guard.scopeKey, guard.operation, guard.key, guard.fingerprint,
		resp.status, string(raw)); err != nil {
		return nil, err
	}
	return resp, nil
}

type opsBulkReplayConfig struct {
	operation string
	opsOp     string
	idField   string
	targetID  string
	authorize func(s *projectSession, targetID string) (orgID, projectID, scopeKey string, reject *projectResponse, err error)
	execItem  func(s *projectSession, orgID, projectID, itemID string) (*projectResponse, error)
	writeAud  func(s *projectSession, orgID, projectID string) error
}

// runOpsBulkReplay executes a bulk operator replay across independent short
// transactions per item (ordered by ID to avoid 40P01 lock cycles), preserving
// request order in items[], cross-instance 24-hour ops_replay_requests lease
// idempotency (202 in-progress claim), and transactional audit recording in a
// cancel-detached final short transaction.
func (a *API) runOpsBulkReplay(ctx context.Context, cfg opsBulkReplayConfig) (*projectResponse, error) {
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok || wire == nil || wire.request == nil {
		return nil, errors.New("project transport context missing")
	}
	if _, reject := validateAllowedQuery(cfg.operation, wire.request); reject != nil {
		return reject, nil
	}
	// Phase A: single short preflight transaction — authenticate, authorize,
	// validate body and Idempotency-Key, serialize via transaction advisory lock,
	// check existing completed/in-progress rows, and atomically claim a 202 lease.
	outerTx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return nil, err
	}
	defer func() { _ = outerTx.Rollback(ctx) }()
	outer := &projectSession{ctx: ctx, tx: outerTx, wire: wire, api: a, storage: a.storage}
	auth, reject, err := a.httpKernel().authenticateTx(ctx, outerTx, wire.request, httpAuthOptions{
		operation: cfg.operation, requireCSRF: true, setSessionConfig: true,
	})
	if reject != nil || err != nil {
		return reject, err
	}
	outer.auth, outer.principal = auth, auth.UserID
	orgID, projectID, scopeKey, reject, err := cfg.authorize(outer, cfg.targetID)
	if reject != nil || err != nil {
		return reject, err
	}
	ids, reject := parseOpsIDList(wire.body, cfg.idField)
	if reject != nil {
		return reject, nil
	}
	keys := wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	key := keys[0]
	fingerprint := digest(scopeKey + "|" + cfg.opsOp + "||" + canonicalFingerprint(wire.body))
	var locked bool
	if err = outerTx.QueryRow(ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))",
		auth.UserID+"|"+scopeKey+"|"+cfg.opsOp+"|"+key).Scan(&locked); err != nil {
		return nil, err
	}
	if !locked {
		return problem("IDEMPOTENCY_IN_PROGRESS"), nil
	}
	var storedFingerprint string
	var storedBody []byte
	var storedStatus int
	var within24h, withinLease bool
	err = outerTx.QueryRow(ctx, `SELECT fingerprint, response_body, response_status,
  completed_at > clock_timestamp() - interval '24 hours' AS within_24h,
  completed_at > clock_timestamp() - interval '2 minutes' AS within_lease
FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key=$2 AND operation=$3 AND request_key=$4`,
		auth.UserID, scopeKey, cfg.opsOp, key).Scan(&storedFingerprint, &storedBody, &storedStatus, &within24h, &withinLease)
	if err == nil {
		if storedStatus == http.StatusAccepted {
			if withinLease {
				return problem("IDEMPOTENCY_IN_PROGRESS"), nil
			}
			// Stale in-progress claim left behind by a crashed instance; take it over.
			if _, err = outerTx.Exec(ctx, `DELETE FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key=$2 AND operation=$3 AND request_key=$4`,
				auth.UserID, scopeKey, cfg.opsOp, key); err != nil {
				return nil, err
			}
		} else if within24h {
			if storedFingerprint != fingerprint {
				return problem("IDEMPOTENCY_KEY_REUSED"), nil
			}
			var body any
			if uerr := json.Unmarshal(storedBody, &body); uerr != nil {
				return nil, uerr
			}
			return &projectResponse{status: storedStatus, body: body}, nil
		} else {
			if _, err = outerTx.Exec(ctx, `DELETE FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key=$2 AND operation=$3 AND request_key=$4`,
				auth.UserID, scopeKey, cfg.opsOp, key); err != nil {
				return nil, err
			}
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	leaseID := randomSecretToken()
	leaseBody, err := json.Marshal(map[string]any{"_inProgress": true, "leaseId": leaseID})
	if err != nil {
		return nil, err
	}
	if _, err = outerTx.Exec(ctx, `INSERT INTO ops_replay_requests
(principal_id, scope_key, operation, request_key, fingerprint, response_status, response_body, completed_at)
VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,clock_timestamp())`,
		auth.UserID, scopeKey, cfg.opsOp, key, fingerprint, http.StatusAccepted, string(leaseBody)); err != nil {
		return nil, err
	}
	if err = outerTx.Commit(ctx); err != nil {
		return nil, err
	}

	claimFinalized := false
	anyCommitted := false
	defer func() {
		if claimFinalized || anyCommitted {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_, _ = a.db.Exec(cleanupCtx, `DELETE FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key=$2 AND operation=$3 AND request_key=$4
  AND response_status=$5 AND response_body->>'leaseId'=$6`,
			auth.UserID, scopeKey, cfg.opsOp, key, http.StatusAccepted, leaseID)
	}()

	// Phase B: sort IDs deterministically before running one independent short
	// transaction per item so concurrent overlapping batches never deadlock.
	sortedIDs := append([]string(nil), ids...)
	sort.Strings(sortedIDs)
	resultsByID := make(map[string]coreapi.OpsBulkItemResult, len(ids))
	for index, itemID := range sortedIDs {
		if ctx.Err() != nil {
			if !anyCommitted {
				return nil, ctx.Err()
			}
			for _, remainingID := range sortedIDs[index:] {
				resultsByID[remainingID] = coreapi.OpsBulkItemResult{
					Id: coreapi.Id(remainingID), Ok: false, Status: http.StatusServiceUnavailable,
					Code: nullable.NewNullableWithValue("REQUEST_CANCELLED"),
				}
			}
			break
		}
		markRemainingInternal := func() {
			for _, remainingID := range sortedIDs[index:] {
				resultsByID[remainingID] = coreapi.OpsBulkItemResult{
					Id: coreapi.Id(remainingID), Ok: false, Status: http.StatusInternalServerError,
					Code: nullable.NewNullableWithValue("INTERNAL_ERROR"),
				}
			}
		}
		tx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
		if err != nil {
			if !anyCommitted {
				return nil, err
			}
			markRemainingInternal()
			break
		}
		s := &projectSession{ctx: ctx, tx: tx, wire: wire, api: a, storage: a.storage}
		itemAuth, reject, err := a.httpKernel().authenticateTx(ctx, tx, wire.request, httpAuthOptions{
			operation: cfg.operation, requireCSRF: true, setSessionConfig: true,
		})
		if err != nil {
			_ = tx.Rollback(ctx)
			if !anyCommitted {
				return nil, err
			}
			markRemainingInternal()
			break
		}
		if reject != nil {
			_ = tx.Rollback(ctx)
			resultsByID[itemID] = coreapi.OpsBulkItemResult{
				Id: coreapi.Id(itemID), Ok: false, Status: reject.status,
				Code: nullable.NewNullableWithValue(responseCode(reject)),
			}
			continue
		}
		s.auth, s.principal = itemAuth, itemAuth.UserID
		itemOrgID, itemProjectID, _, reject, err := cfg.authorize(s, cfg.targetID)
		if err != nil {
			_ = tx.Rollback(ctx)
			if !anyCommitted {
				return nil, err
			}
			markRemainingInternal()
			break
		}
		if reject != nil {
			_ = tx.Rollback(ctx)
			resultsByID[itemID] = coreapi.OpsBulkItemResult{
				Id: coreapi.Id(itemID), Ok: false, Status: reject.status,
				Code: nullable.NewNullableWithValue(responseCode(reject)),
			}
			continue
		}
		resp, err := cfg.execItem(s, itemOrgID, itemProjectID, itemID)
		if err != nil {
			_ = tx.Rollback(ctx)
			if !anyCommitted {
				return nil, err
			}
			markRemainingInternal()
			break
		}
		if resp != nil && resp.status >= 400 {
			_ = tx.Rollback(ctx)
			resultsByID[itemID] = coreapi.OpsBulkItemResult{
				Id: coreapi.Id(itemID), Ok: false, Status: resp.status,
				Code: nullable.NewNullableWithValue(responseCode(resp)),
			}
			continue
		}
		if err = tx.Commit(ctx); err != nil {
			if !anyCommitted {
				return nil, err
			}
			markRemainingInternal()
			break
		}
		anyCommitted = true
		resultsByID[itemID] = coreapi.OpsBulkItemResult{
			Id: coreapi.Id(itemID), Ok: true, Status: http.StatusOK,
			Code: nullable.NewNullNullable[string](),
		}
	}

	items := make([]coreapi.OpsBulkItemResult, 0, len(ids))
	succeeded, failed := 0, 0
	for _, id := range ids {
		item := resultsByID[id]
		if item.Ok {
			succeeded++
		} else {
			failed++
		}
		items = append(items, item)
	}
	response := &projectResponse{status: http.StatusOK, body: coreapi.OpsBulkResult{
		Action: coreapi.OpsBulkResultActionReplay, Total: len(ids), Succeeded: succeeded,
		Failed: failed, Items: items,
	}}
	raw, err := json.Marshal(response.body)
	if err != nil {
		return nil, err
	}

	// Phase C: final short transaction detached from request cancellation writes
	// the audit event and atomically promotes only our own 202 lease row so we
	// never overwrite another instance's completed response.
	finalizeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	auditTx, err := a.db.BeginTx(finalizeCtx, pgx.TxOptions{})
	if err != nil {
		return nil, err
	}
	defer func() { _ = auditTx.Rollback(finalizeCtx) }()
	auditSession := &projectSession{
		ctx: finalizeCtx, tx: auditTx, wire: wire, api: a, storage: a.storage,
		auth: auth, principal: auth.UserID,
	}
	if err := cfg.writeAud(auditSession, orgID, projectID); err != nil {
		return nil, err
	}
	tag, err := auditTx.Exec(finalizeCtx, `UPDATE ops_replay_requests
SET response_status = $5,
    response_body = $6::jsonb,
    completed_at = clock_timestamp()
WHERE principal_id = $1 AND scope_key = $2 AND operation = $3 AND request_key = $4
  AND response_status = $7 AND response_body->>'leaseId' = $8`,
		auth.UserID, scopeKey, cfg.opsOp, key,
		response.status, string(raw), http.StatusAccepted, leaseID)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		_ = auditTx.Rollback(finalizeCtx)
		var existingFingerprint string
		var existingBody []byte
		var existingStatus int
		readErr := a.db.QueryRow(finalizeCtx, `SELECT fingerprint, response_body, response_status
FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key=$2 AND operation=$3 AND request_key=$4`,
			auth.UserID, scopeKey, cfg.opsOp, key).Scan(&existingFingerprint, &existingBody, &existingStatus)
		if readErr != nil {
			return nil, readErr
		}
		if existingStatus == http.StatusAccepted {
			return problem("IDEMPOTENCY_IN_PROGRESS"), nil
		}
		if existingFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var body any
		if uerr := json.Unmarshal(existingBody, &body); uerr != nil {
			return nil, uerr
		}
		return &projectResponse{status: existingStatus, body: body}, nil
	}
	if err := auditTx.Commit(finalizeCtx); err != nil {
		return nil, err
	}
	claimFinalized = true
	return response, nil
}

// writeOrganizationOpsAudit appends one organization-level operations audit
// record and its paired organization_change_outbox envelope. The envelope
// carries only identity/metadata: no bodies, URLs, recipients or secrets.
func (s *projectSession) writeOrganizationOpsAudit(orgID, operation string) error {
	mutationID := randomSecretToken()
	version := randomSecretToken()
	var eventID string
	var occurredAt time.Time
	if err := s.tx.QueryRow(s.ctx, `
INSERT INTO organization_change_outbox(id, organization_id, payload, occurred_at)
SELECT id, $1::public.core_id, jsonb_build_object(
  'id', id,
  'eventType', 'core.organization-profile.change.v1',
  'schemaVersion', 1,
  'organizationId', $1::public.core_id,
  'actorId', $2::public.core_id,
  'mutationId', $3::text,
  'operation', $4::text,
  'occurredAt', to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'change', 'created',
  'metadataVersion', $5::text), ts
FROM (SELECT gen_random_uuid() AS id, clock_timestamp() AS ts) generated
RETURNING id::text, occurred_at`, orgID, s.principal, mutationID, operation, version).
		Scan(&eventID, &occurredAt); err != nil {
		return err
	}
	_, err := s.tx.Exec(s.ctx, `INSERT INTO organization_change_audit
(event_id, organization_id, actor_id, operation, mutation_id, occurred_at)
VALUES ($1::uuid, $2::public.core_id, $3::public.core_id, $4::text, $5::text, $6::timestamptz)`,
		eventID, orgID, s.principal, operation, mutationID, occurredAt)
	return err
}

// writeProjectOpsAudit appends one project-level operations audit record and
// its pre-processed core.change.v1 envelope (processed_at set to the same
// instant so the Worker/webhook fan-out never claims or delivers it).
func (s *projectSession) writeProjectOpsAudit(projectID, operation, change, aggregateID string, target, versions map[string]any) error {
	mutationID := randomSecretToken()
	targetJSON, err := json.Marshal(target)
	if err != nil {
		return err
	}
	versionsJSON, err := json.Marshal(versions)
	if err != nil {
		return err
	}
	if len(versionsJSON) == 0 || string(versionsJSON) == "null" {
		versionsJSON = []byte("{}")
	}
	var eventID string
	var occurredAt time.Time
	if err := s.tx.QueryRow(s.ctx, `
INSERT INTO outbox_events(id, project_id, event_type, aggregate_id, payload, occurred_at, processed_at)
SELECT id, $1::public.core_id, 'core.change.v1', $2::public.core_id, jsonb_build_object(
  'id', id,
  'eventType', 'core.change.v1',
  'schemaVersion', 1,
  'projectId', $1::public.core_id,
  'actorId', $3::public.core_id,
  'mutationId', $4::text,
  'operation', $5::text,
  'occurredAt', to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'change', $6::text,
  'target', $7::jsonb,
  'versions', $8::jsonb), ts, ts
FROM (SELECT gen_random_uuid()::text AS id, clock_timestamp() AS ts) generated
RETURNING id, occurred_at`, projectID, aggregateID, s.principal, mutationID, operation, change,
		string(targetJSON), string(versionsJSON)).Scan(&eventID, &occurredAt); err != nil {
		return err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO core_change_audit
(event_id, project_id, actor_id, operation, mutation_id, occurred_at)
VALUES ($1::public.core_id, $2::public.core_id, $3::public.core_id, $4::text, $5::text, $6::timestamptz)`,
		eventID, projectID, s.principal, operation, mutationID, occurredAt)
	return err
}

func (s *projectSession) projectMetadataVersion(projectID string) (string, error) {
	var version string
	err := s.tx.QueryRow(s.ctx, `SELECT metadata_version FROM projects WHERE id=$1`, projectID).Scan(&version)
	return version, err
}

var (
	opsURLLikePattern = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://[^\s"']+`)
	opsEmailPattern   = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
)

// redactOpsError bounds an outbox error summary and strips URLs and email
// recipients so DLQ listings never echo Webhook targets or SMTP addresses.
func redactOpsError(value *string) *string {
	if value == nil {
		return nil
	}
	text := strings.TrimSpace(*value)
	if text == "" {
		return nil
	}
	text = opsURLLikePattern.ReplaceAllString(text, "[redacted-url]")
	text = opsEmailPattern.ReplaceAllString(text, "[redacted-recipient]")
	runes := []rune(text)
	if len(runes) > 1000 {
		text = string(runes[:1000])
	}
	return &text
}
