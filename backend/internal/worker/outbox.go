// Package worker is the outbox worker process boundary of the Go modular
// monolith (ADR-002): it claims outbox_events rows from PostgreSQL with
// FOR UPDATE SKIP LOCKED, records success and failure, and applies the
// bounded retry schedule. The claim lock only guarantees that two live
// workers never hold the same event inside their claim transaction; delivery
// is therefore at-least-once (a crashed worker's transaction rolls back and
// the event is redelivered), never exactly-once. Core produces core.change.v1
// transactionally (ADR-019); P3-T006 adds the selective Publication builder.
package worker

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// Event is one claimed outbox row. Payload stays raw JSON bytes: the worker
// skeleton does not interpret business payloads.
type Event struct {
	ID          string
	ProjectID   string
	Type        string
	AggregateID string
	Payload     []byte
	OccurredAt  time.Time
	AvailableAt time.Time
	Attempts    int
}

// errOutboxEventFenced reports that this worker lost the row to another worker
// (already processed/dead/cancelled); the caller records lease_fenced_total.
var errOutboxEventFenced = errors.New("outbox event lease lost")

// OutboxStore holds the outbox storage operations. All of them run inside
// the caller's claim transaction so the row lock spans the whole processing
// attempt: the outcome commits together with the claim, or both roll back.
type OutboxStore struct{}

// NewOutboxStore returns the outbox storage operations.
func NewOutboxStore() *OutboxStore { return &OutboxStore{} }

// ClaimNext selects the oldest eligible event and locks it FOR UPDATE SKIP
// LOCKED, so concurrent workers never block on or steal each other's
// in-flight events. Eligible means: unprocessed, due (available_at passed)
// and not dead (attempts below maxAttempts). It returns nil when the queue
// has no eligible event; pgx.ErrNoRows is the only swallowed error.
func (s *OutboxStore) ClaimNext(ctx context.Context, tx pgx.Tx, maxAttempts int) (*Event, error) {
	return s.ClaimNextFiltered(ctx, tx, maxAttempts, OutboxClaimFilter{})
}

// ClaimNextFiltered behaves like ClaimNext while restricting eligible rows to
// the partition selected by filter.
func (s *OutboxStore) ClaimNextFiltered(ctx context.Context, tx pgx.Tx, maxAttempts int, filter OutboxClaimFilter) (*Event, error) {
	event := &Event{}
	extraWhere := ""
	if pred := filter.SQLPredicate(); pred != "" {
		extraWhere = " AND " + pred
	}
	err := tx.QueryRow(ctx, `
SELECT id, project_id, event_type, aggregate_id, payload, occurred_at, available_at, attempts
FROM outbox_events
WHERE processed_at IS NULL AND discarded_at IS NULL AND available_at <= clock_timestamp() AND attempts < $1`+extraWhere+`
ORDER BY available_at, id
LIMIT 1
FOR UPDATE SKIP LOCKED`, maxAttempts).
		Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID,
			&event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim next outbox event: %w", err)
	}
	return event, nil
}

// ClaimNextWithLease selects the oldest eligible event and extends its
// available_at by lease so the claim transaction can commit before executing
// long-running handlers without exposing the row to duplicate concurrent claims.
func (s *OutboxStore) ClaimNextWithLease(ctx context.Context, tx pgx.Tx, maxAttempts int, lease time.Duration) (*Event, error) {
	return s.ClaimNextWithLeaseFiltered(ctx, tx, maxAttempts, lease, OutboxClaimFilter{})
}

// ClaimNextWithLeaseFiltered behaves like ClaimNextWithLease restricted by filter.
func (s *OutboxStore) ClaimNextWithLeaseFiltered(ctx context.Context, tx pgx.Tx, maxAttempts int, lease time.Duration, filter OutboxClaimFilter) (*Event, error) {
	event, err := s.ClaimNextFiltered(ctx, tx, maxAttempts, filter)
	if err != nil || event == nil {
		return event, err
	}
	if lease <= 0 {
		lease = 5 * time.Minute
	}
	if _, err := tx.Exec(ctx, `
UPDATE outbox_events
SET available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond')
WHERE id = $1 AND processed_at IS NULL AND discarded_at IS NULL`, event.ID, lease.Microseconds()); err != nil {
		return nil, fmt.Errorf("lease claimed outbox event: %w", err)
	}
	return event, nil
}

// ReleaseLease resets available_at on an uncompleted leased event (e.g. graceful
// shutdown) so another worker can pick it up immediately without burning attempts.
func (s *OutboxStore) ReleaseLease(ctx context.Context, tx pgx.Tx, id string) error {
	if _, err := tx.Exec(ctx, `
UPDATE outbox_events
SET available_at = clock_timestamp()
WHERE id = $1 AND processed_at IS NULL AND discarded_at IS NULL`, id); err != nil {
		return fmt.Errorf("release outbox event lease: %w", err)
	}
	return nil
}

// MarkProcessed records success: processed_at is set and a previous
// last_error is cleared. It must affect exactly the still-unprocessed row
// this transaction locked.
func (s *OutboxStore) MarkProcessed(ctx context.Context, tx pgx.Tx, id string) error {
	tag, err := tx.Exec(ctx,
		`UPDATE outbox_events SET processed_at = clock_timestamp(), last_error = NULL
WHERE id = $1 AND processed_at IS NULL AND discarded_at IS NULL`, id)
	if err != nil {
		return fmt.Errorf("mark outbox event processed: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("%w: event %s no longer pending", errOutboxEventFenced, id)
	}
	return nil
}

// MarkFailed records one failed attempt: attempts grows by one, last_error
// keeps the most recent failure reason and available_at moves to the retry
// deadline. Once attempts reaches the configured maximum the row is no
// longer claimable — that is the dead-letter state, kept in place.
func (s *OutboxStore) MarkFailed(ctx context.Context, tx pgx.Tx, id, failure string, retryAt time.Time) error {
	tag, err := tx.Exec(ctx,
		`UPDATE outbox_events
SET attempts = attempts + 1, last_error = $2, available_at = $3
WHERE id = $1 AND processed_at IS NULL AND discarded_at IS NULL`, id, failure, retryAt)
	if err != nil {
		return fmt.Errorf("mark outbox event failed: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("%w: event %s no longer pending", errOutboxEventFenced, id)
	}
	return nil
}

// MarkFailedAfter records one failed attempt using PostgreSQL clock_timestamp()
// plus the retry backoff so host-vs-database clock skew cannot delay or skew retries,
// returning the updated attempt count from PostgreSQL.
func (s *OutboxStore) MarkFailedAfter(ctx context.Context, tx pgx.Tx, id, failure string, backoff time.Duration) (int, error) {
	attempts, updated, err := s.MarkFailedAfterIfPending(ctx, tx, id, failure, backoff)
	if err != nil {
		return 0, err
	}
	if !updated {
		return 0, fmt.Errorf("%w: event %s no longer pending", errOutboxEventFenced, id)
	}
	return attempts, nil
}

// MarkFailedAfterIfPending records one failed attempt while the row is still
// pending (processed_at IS NULL). Returning updated=false allows mixed batch
// commits to skip rows concurrently completed by another worker instead of
// rolling back unrelated successes in the same transaction.
func (s *OutboxStore) MarkFailedAfterIfPending(ctx context.Context, tx pgx.Tx, id, failure string, backoff time.Duration) (int, bool, error) {
	if backoff < 0 {
		backoff = 0
	}
	var attempts int
	err := tx.QueryRow(ctx,
		`UPDATE outbox_events
SET attempts = attempts + 1, last_error = $2, available_at = clock_timestamp() + ($3::bigint * interval '1 microsecond')
WHERE id = $1 AND processed_at IS NULL AND discarded_at IS NULL
RETURNING attempts`, id, failure, backoff.Microseconds()).Scan(&attempts)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, false, nil
		}
		return 0, false, fmt.Errorf("mark outbox event failed: %w", err)
	}
	return attempts, true, nil
}

// ClaimBatchWithLease claims up to limit eligible outbox rows using FOR UPDATE
// SKIP LOCKED and extends their available_at lease in a single CTE statement so
// the claim transaction can commit immediately before running external I/O.
func (s *OutboxStore) ClaimBatchWithLease(ctx context.Context, tx pgx.Tx, maxAttempts, limit int, lease time.Duration) ([]Event, error) {
	return s.ClaimBatchWithLeaseFiltered(ctx, tx, maxAttempts, limit, lease, OutboxClaimFilter{})
}

// ClaimBatchWithLeaseFiltered behaves like ClaimBatchWithLease restricted by filter.
func (s *OutboxStore) ClaimBatchWithLeaseFiltered(ctx context.Context, tx pgx.Tx, maxAttempts, limit int, lease time.Duration, filter OutboxClaimFilter) ([]Event, error) {
	if limit <= 0 {
		limit = 1
	}
	if lease <= 0 {
		lease = 5 * time.Minute
	}
	extraWhere := ""
	if pred := filter.SQLPredicate(); pred != "" {
		extraWhere = " AND " + pred
	}
	rows, err := tx.Query(ctx, `
WITH claimed AS (
	SELECT id, project_id, event_type, aggregate_id, payload, occurred_at, available_at, attempts
	FROM outbox_events
	WHERE processed_at IS NULL AND discarded_at IS NULL AND available_at <= clock_timestamp() AND attempts < $1`+extraWhere+`
	ORDER BY available_at, id
	LIMIT $2
	FOR UPDATE SKIP LOCKED
), updated AS (
	UPDATE outbox_events o
	SET available_at = clock_timestamp() + ($3::bigint * interval '1 microsecond')
	FROM claimed c
	WHERE o.id = c.id AND o.processed_at IS NULL AND o.discarded_at IS NULL
	RETURNING o.id
)
SELECT c.id, c.project_id, c.event_type, c.aggregate_id, c.payload, c.occurred_at, c.available_at, c.attempts
FROM claimed c
JOIN updated u ON u.id = c.id
ORDER BY c.available_at, c.id`, maxAttempts, limit, lease.Microseconds())
	if err != nil {
		return nil, fmt.Errorf("claim outbox batch: %w", err)
	}
	defer rows.Close()
	var events []Event
	for rows.Next() {
		var event Event
		if err := rows.Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID,
			&event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); err != nil {
			return nil, fmt.Errorf("scan claimed outbox event: %w", err)
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate claimed outbox batch: %w", err)
	}
	return events, nil
}

// MarkProcessedBatch marks all still-pending event IDs in one statement and
// returns the subset of IDs that transitioned to processed.
func (s *OutboxStore) MarkProcessedBatch(ctx context.Context, tx pgx.Tx, ids []string) ([]string, error) {
	unique := dedupeNonEmptyStrings(ids)
	if len(unique) == 0 {
		return nil, nil
	}
	rows, err := tx.Query(ctx, `
UPDATE outbox_events
SET processed_at = clock_timestamp(), last_error = NULL
WHERE id = ANY($1::text[]) AND processed_at IS NULL AND discarded_at IS NULL
RETURNING id`, unique)
	if err != nil {
		return nil, fmt.Errorf("mark outbox batch processed: %w", err)
	}
	defer rows.Close()
	var marked []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan processed outbox id: %w", err)
		}
		marked = append(marked, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate processed outbox ids: %w", err)
	}
	return marked, nil
}

// ReleaseLeaseBatch clears leased future available_at timestamps for all pending
// events in ids so another worker can reclaim them immediately on shutdown.
func (s *OutboxStore) ReleaseLeaseBatch(ctx context.Context, tx pgx.Tx, ids []string) error {
	unique := dedupeNonEmptyStrings(ids)
	if len(unique) == 0 {
		return nil
	}
	if _, err := tx.Exec(ctx, `
UPDATE outbox_events
SET available_at = clock_timestamp()
WHERE id = ANY($1::text[]) AND processed_at IS NULL`, unique); err != nil {
		return fmt.Errorf("release outbox batch lease: %w", err)
	}
	return nil
}

func dedupeNonEmptyStrings(items []string) []string {
	if len(items) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		if item == "" || seen[item] {
			continue
		}
		seen[item] = true
		out = append(out, item)
	}
	return out
}
