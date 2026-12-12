package worker

// Document governance expiry scan (ADR-071 / P3-T065 worker side).
//
// The scan follows backend/internal/core/document_governance.go: dates are
// compared against the UTC calendar day. A document whose expiration_date has
// passed emits document.expired; otherwise, when review_date or expiration_date
// enters the configured window, it emits document.expiring. Events carry a
// deterministic id derived from (documentId, kind) and are inserted with
// ON CONFLICT DO NOTHING, so running the scan twice cannot duplicate an alert.
//
// An event is only emitted when an enabled subscription in scope subscribes to
// that kind: with no interested subscription the outbox row would only produce
// noise (and no delivery).

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	documentExpiringKind = "document.expiring"
	documentExpiredKind  = "document.expired"
)

type expiryCandidate struct {
	DocumentID     string
	ProjectID      string
	OrganizationID string
	OwnerUserID    string
	Title          string
	Kind           string
	ReviewDate     *time.Time
	ExpirationDate *time.Time
}

// RunDocumentExpiryScan runs one scan at startup, then per interval until ctx
// ends. A failed run is logged and retried on the next tick.
func RunDocumentExpiryScan(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger, interval time.Duration, windowDays int) {
	if interval <= 0 {
		interval = DefaultExpiryScanInterval
	}
	if windowDays < 1 {
		windowDays = DefaultExpiryWindowDays
	}
	run := func() {
		runCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		emitted, err := EmitDocumentExpiryEvents(runCtx, pool, windowDays, time.Now().UTC())
		if err != nil {
			logger.Warn("document expiry scan failed", "error", err.Error())
			return
		}
		logger.Info("document expiry scan complete",
			"emitted", emitted, "window_days", windowDays)
	}
	run()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}

// EmitDocumentExpiryEvents inserts due notification events and reports how
// many rows were actually created (idempotent replays report zero).
func EmitDocumentExpiryEvents(ctx context.Context, pool *pgxpool.Pool, windowDays int, now time.Time) (int, error) {
	if pool == nil {
		return 0, fmt.Errorf("expiry scan pool is not configured")
	}
	if windowDays < 1 {
		windowDays = DefaultExpiryWindowDays
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	windowEnd := today.AddDate(0, 0, windowDays)

	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var locked bool
	if err := tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended('docfabric:webhook_expiry_scan', 0))`).Scan(&locked); err != nil {
		return 0, fmt.Errorf("acquire webhook expiry scan lock: %w", err)
	}
	if !locked {
		return 0, nil
	}

	rows, err := tx.Query(ctx, `
WITH due AS (
  SELECT d.id, d.project_id, p.organization_id, COALESCE(d.owner_user_id, '') AS owner_user_id,
         d.review_date, d.expiration_date,
         COALESCE((
           SELECT wc.title FROM document_working_copies wc
           WHERE wc.document_id = d.id
           ORDER BY (wc.locale = p.default_locale) DESC, wc.locale COLLATE "C"
           LIMIT 1), d.id) AS title,
         CASE WHEN d.expiration_date IS NOT NULL AND d.expiration_date < $1::date
              THEN 'document.expired' ELSE 'document.expiring' END AS kind
  FROM documents d
  JOIN projects p ON p.id = d.project_id
  JOIN spaces sp ON sp.id = d.space_id
  WHERE d.deleted_at IS NULL
    AND p.lifecycle = 'active'
    AND sp.lifecycle = 'active'
    AND (
      (d.expiration_date IS NOT NULL AND d.expiration_date < $1::date)
      OR (d.review_date IS NOT NULL AND d.review_date <= $1::date + $2::int)
      OR (d.expiration_date IS NOT NULL AND d.expiration_date <= $1::date + $2::int)
    )
)
SELECT due.id, due.project_id, due.organization_id, due.owner_user_id,
       due.title, due.kind, due.review_date, due.expiration_date
FROM due
WHERE EXISTS (
  SELECT 1 FROM webhook_subscriptions s
  WHERE s.enabled
    AND jsonb_exists(s.event_filters->'business', due.kind)
    AND (s.project_id = due.project_id
         OR (s.project_id IS NULL AND s.organization_id = due.organization_id))
)
ORDER BY due.id`, today, windowDays)
	if err != nil {
		return 0, fmt.Errorf("scan documents for expiry: %w", err)
	}
	var candidates []expiryCandidate
	for rows.Next() {
		var candidate expiryCandidate
		if err := rows.Scan(&candidate.DocumentID, &candidate.ProjectID, &candidate.OrganizationID,
			&candidate.OwnerUserID, &candidate.Title, &candidate.Kind,
			&candidate.ReviewDate, &candidate.ExpirationDate); err != nil {
			rows.Close()
			return 0, err
		}
		candidates = append(candidates, candidate)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return 0, err
	}

	// PostgreSQL keeps microseconds; truncate first so the envelope text and
	// the stored occurred_at column carry the same instant.
	now = now.UTC().Truncate(time.Microsecond)
	occurredAt := now.Format(notificationTimeFormat)
	emitted := 0
	for _, candidate := range candidates {
		payload, err := json.Marshal(notificationEventPayload{
			Kind:           candidate.Kind,
			OrganizationID: candidate.OrganizationID,
			ProjectID:      candidate.ProjectID,
			Target: notificationTarget{
				Kind: "document",
				ID:   candidate.DocumentID,
			},
			Actor:      notificationActor{UserID: candidate.OwnerUserID},
			Title:      truncateRunes(candidate.Title, 300),
			Summary:    expirySummary(candidate, windowEnd),
			OccurredAt: occurredAt,
			DeepLink:   fmt.Sprintf("/projects/%s/documents/%s", candidate.ProjectID, candidate.DocumentID),
		})
		if err != nil {
			return emitted, fmt.Errorf("encode expiry event payload: %w", err)
		}
		suffix := "expiring"
		if candidate.Kind == documentExpiredKind {
			suffix = "expired"
		}
		triggerDate := expiryTriggerDate(candidate, windowEnd, today)
		eventID := "expiry_" + candidate.DocumentID + "_" + suffix + "_" + triggerDate
		tag, err := tx.Exec(ctx, `
INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at)
VALUES ($1, $2, $3, $4, $5::jsonb, $6)
ON CONFLICT (id) DO NOTHING`,
			eventID, candidate.ProjectID, NotificationEventType, candidate.DocumentID, payload, now.UTC())
		if err != nil {
			return emitted, fmt.Errorf("insert expiry event %s: %w", eventID, err)
		}
		emitted += int(tag.RowsAffected())
	}
	if err := tx.Commit(ctx); err != nil {
		return emitted, err
	}
	return emitted, nil
}

// expirySummary names the date that triggered the alert. The review date wins
// when both are inside the window because it is the earlier governance signal.
func expirySummary(candidate expiryCandidate, windowEnd time.Time) string {
	if candidate.Kind == documentExpiredKind {
		date := ""
		if candidate.ExpirationDate != nil {
			date = candidate.ExpirationDate.Format(time.DateOnly)
		}
		if date == "" {
			return "文档已过期"
		}
		return fmt.Sprintf("文档已过期（expiration_date %s）", date)
	}
	if candidate.ReviewDate != nil && !candidate.ReviewDate.After(windowEnd) {
		return fmt.Sprintf("文档即将过期（review_date %s）", candidate.ReviewDate.Format(time.DateOnly))
	}
	if candidate.ExpirationDate != nil {
		return fmt.Sprintf("文档即将过期（expiration_date %s）", candidate.ExpirationDate.Format(time.DateOnly))
	}
	return "文档即将过期"
}

func expiryTriggerDate(candidate expiryCandidate, windowEnd, today time.Time) string {
	if candidate.Kind == documentExpiredKind {
		if candidate.ExpirationDate != nil {
			return candidate.ExpirationDate.Format(time.DateOnly)
		}
		return today.Format(time.DateOnly)
	}
	if candidate.ReviewDate != nil && !candidate.ReviewDate.After(windowEnd) {
		return candidate.ReviewDate.Format(time.DateOnly)
	}
	if candidate.ExpirationDate != nil {
		return candidate.ExpirationDate.Format(time.DateOnly)
	}
	return today.Format(time.DateOnly)
}
