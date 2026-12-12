package ai

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// UsageStatus classifies the outcome recorded in ai_usage_events.
type UsageStatus string

const (
	UsageStatusSucceeded   UsageStatus = "succeeded"
	UsageStatusFailed      UsageStatus = "failed"
	UsageStatusRateLimited UsageStatus = "rate_limited"
	UsageStatusCancelled   UsageStatus = "cancelled"
)

// UsageEvent captures zero-content AI execution telemetry (ADR-059 D2).
// Prompts, document bodies, and generated answers are strictly prohibited here.
type UsageEvent struct {
	OrganizationID   string
	ProjectID        *string
	SiteID           *string
	ActorUserID      *string
	SessionHash      *string
	Feature          string
	Model            string
	PromptTokens     int
	CompletionTokens int
	LatencyMs        int
	Status           UsageStatus
	ErrorCode        *string
	CreatedAt        time.Time
}

// Validate enforces field bounds matching 0062_ai_foundation.sql constraints.
func (e UsageEvent) Validate() error {
	if strings.TrimSpace(e.OrganizationID) == "" {
		return errors.New("organizationId is required")
	}
	if strings.TrimSpace(e.Feature) == "" || len(e.Feature) > 64 {
		return errors.New("feature must be 1..64 characters")
	}
	if strings.TrimSpace(e.Model) == "" || len(e.Model) > 200 {
		return errors.New("model must be 1..200 characters")
	}
	if e.PromptTokens < 0 || e.CompletionTokens < 0 || e.LatencyMs < 0 {
		return errors.New("token and latency counters must be non-negative")
	}
	switch e.Status {
	case UsageStatusSucceeded, UsageStatusFailed, UsageStatusRateLimited, UsageStatusCancelled:
	default:
		return errors.New("invalid usage status")
	}
	if e.ErrorCode != nil && (strings.TrimSpace(*e.ErrorCode) == "" || len(*e.ErrorCode) > 64) {
		return errors.New("errorCode must be 1..64 characters when set")
	}
	return nil
}

// UsageWriter persists zero-content AI usage metadata.
type UsageWriter interface {
	Record(ctx context.Context, event UsageEvent) error
}

// PostgresUsageWriter writes UsageEvent rows into ai_usage_events.
type PostgresUsageWriter struct {
	pool *pgxpool.Pool
}

// NewPostgresUsageWriter creates a PostgreSQL-backed UsageWriter.
func NewPostgresUsageWriter(pool *pgxpool.Pool) *PostgresUsageWriter {
	return &PostgresUsageWriter{pool: pool}
}

// Record persists one zero-content event row into ai_usage_events.
func (w *PostgresUsageWriter) Record(ctx context.Context, event UsageEvent) error {
	if w == nil || w.pool == nil {
		return errors.New("ai usage writer has no database pool")
	}
	if err := event.Validate(); err != nil {
		return err
	}
	createdAt := event.CreatedAt
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	} else {
		createdAt = createdAt.UTC()
	}
	_, err := w.pool.Exec(ctx, `
		INSERT INTO ai_usage_events(
			organization_id, project_id, site_id, actor_user_id, session_hash,
			feature, model, prompt_tokens, completion_tokens, latency_ms,
			status, error_code, created_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
		event.OrganizationID,
		event.ProjectID,
		event.SiteID,
		event.ActorUserID,
		event.SessionHash,
		strings.TrimSpace(event.Feature),
		strings.TrimSpace(event.Model),
		event.PromptTokens,
		event.CompletionTokens,
		event.LatencyMs,
		string(event.Status),
		event.ErrorCode,
		createdAt,
	)
	return err
}

// RecordBestEffort writes a usage event without failing the caller if telemetry storage fails.
// A caller-supplied context is honoured; otherwise the write is bounded so a
// stalled database can never pin a request or worker slot indefinitely.
func RecordBestEffort(ctx context.Context, writer UsageWriter, event UsageEvent) {
	if writer == nil {
		return
	}
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
	}
	if err := writer.Record(ctx, event); err != nil {
		slog.WarnContext(ctx, "ai usage event recording failed", "feature", event.Feature, "error", err.Error())
	}
}
