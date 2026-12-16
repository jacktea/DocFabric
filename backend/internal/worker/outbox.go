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
	event := &Event{}
	err := tx.QueryRow(ctx, `
SELECT id, project_id, event_type, aggregate_id, payload, occurred_at, available_at, attempts
FROM outbox_events
WHERE processed_at IS NULL AND available_at <= clock_timestamp() AND attempts < $1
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
	event, err := s.ClaimNext(ctx, tx, maxAttempts)
	if err != nil || event == nil {
		return event, err
	}
	if lease <= 0 {
		lease = 5 * time.Minute
	}
	if _, err := tx.Exec(ctx, `
UPDATE outbox_events
SET available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond')
WHERE id = $1 AND processed_at IS NULL`, event.ID, lease.Microseconds()); err != nil {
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
WHERE id = $1 AND processed_at IS NULL`, id); err != nil {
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
WHERE id = $1 AND processed_at IS NULL`, id)
	if err != nil {
		return fmt.Errorf("mark outbox event processed: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("mark outbox event processed: event %s no longer pending", id)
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
WHERE id = $1 AND processed_at IS NULL`, id, failure, retryAt)
	if err != nil {
		return fmt.Errorf("mark outbox event failed: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("mark outbox event failed: event %s no longer pending", id)
	}
	return nil
}

// MarkFailedAfter records one failed attempt using PostgreSQL clock_timestamp()
// plus the retry backoff so host-vs-database clock skew cannot delay or skew retries,
// returning the updated attempt count from PostgreSQL.
func (s *OutboxStore) MarkFailedAfter(ctx context.Context, tx pgx.Tx, id, failure string, backoff time.Duration) (int, error) {
	if backoff < 0 {
		backoff = 0
	}
	var attempts int
	err := tx.QueryRow(ctx,
		`UPDATE outbox_events
SET attempts = attempts + 1, last_error = $2, available_at = clock_timestamp() + ($3::bigint * interval '1 microsecond')
WHERE id = $1 AND processed_at IS NULL
RETURNING attempts`, id, failure, backoff.Microseconds()).Scan(&attempts)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, fmt.Errorf("mark outbox event failed: event %s no longer pending", id)
		}
		return 0, fmt.Errorf("mark outbox event failed: %w", err)
	}
	return attempts, nil
}
