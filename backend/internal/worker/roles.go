package worker

import (
	"context"
	"fmt"
	"log/slog"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// RoleSet selects which worker responsibilities run in this process
// (DOCFABRIC_WORKER_ROLES, P8-T033).
type RoleSet struct {
	Projection  bool
	Publication bool
	Transfer    bool
	AI          bool
	Webhook     bool
	Maintenance bool
}

// DefaultRoles returns the monolithic all-roles configuration.
func DefaultRoles() RoleSet {
	return RoleSet{
		Projection:  true,
		Publication: true,
		Transfer:    true,
		AI:          true,
		Webhook:     true,
		Maintenance: true,
	}
}

// ParseRoles parses DOCFABRIC_WORKER_ROLES. An empty or blank string selects all
// roles for backward compatibility. Supported tokens: all, projection, heavy,
// publication, transfer, ai, webhook, maintenance (comma-separated).
func ParseRoles(raw string) (RoleSet, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return DefaultRoles(), nil
	}
	var roles RoleSet
	count := 0
	for _, part := range strings.Split(trimmed, ",") {
		token := strings.ToLower(strings.TrimSpace(part))
		if token == "" {
			continue
		}
		count++
		switch token {
		case "all":
			roles = DefaultRoles()
		case "projection":
			roles.Projection = true
		case "heavy":
			roles.Publication = true
			roles.Transfer = true
			roles.AI = true
			roles.Webhook = true
			roles.Maintenance = true
		case "publication":
			roles.Publication = true
		case "transfer":
			roles.Transfer = true
		case "ai":
			roles.AI = true
		case "webhook":
			roles.Webhook = true
		case "maintenance":
			roles.Maintenance = true
		default:
			return RoleSet{}, fmt.Errorf(
				"DOCFABRIC_WORKER_ROLES contains unknown role %q: want all, projection, heavy, publication, transfer, ai, webhook or maintenance",
				part,
			)
		}
	}
	if count == 0 {
		return RoleSet{}, fmt.Errorf("DOCFABRIC_WORKER_ROLES %q contains no valid role", raw)
	}
	return roles, nil
}

// IsZero reports whether no role flags are set on r.
func (r RoleSet) IsZero() bool {
	return !r.Projection && !r.Publication && !r.Transfer && !r.AI && !r.Webhook && !r.Maintenance
}

// Normalized treats the zero-value RoleSet as DefaultRoles for backward compatibility.
func (r RoleSet) Normalized() RoleSet {
	if r.IsZero() {
		return DefaultRoles()
	}
	return r
}

// IsAll reports whether every worker role is enabled.
func (r RoleSet) IsAll() bool {
	return r.Projection && r.Publication && r.Transfer && r.AI && r.Webhook && r.Maintenance
}

// NeedsOutboxLoop reports whether any enabled role consumes outbox_events.
func (r RoleSet) NeedsOutboxLoop() bool {
	return r.Projection || r.Publication || r.Transfer || r.AI
}

// NeedsMeilisearch reports whether any enabled role reads or writes Meilisearch.
func (r RoleSet) NeedsMeilisearch() bool {
	return r.Projection || r.AI
}

// NeedsStorage reports whether any enabled role accesses S3-compatible object storage.
func (r RoleSet) NeedsStorage() bool {
	return r.Publication || r.Transfer || r.Maintenance
}

// UsesSessionAdvisoryLocks reports whether any enabled role uses session-level
// pg_advisory_lock calls that require session pooling or direct PostgreSQL.
func (r RoleSet) UsesSessionAdvisoryLocks() bool {
	return r.Publication || r.Maintenance
}

// Strings returns a deterministic list of enabled role names.
func (r RoleSet) Strings() []string {
	r = r.Normalized()
	if r.IsAll() {
		return []string{"all"}
	}
	var out []string
	if r.Projection {
		out = append(out, "projection")
	}
	if r.Publication {
		out = append(out, "publication")
	}
	if r.Transfer {
		out = append(out, "transfer")
	}
	if r.AI {
		out = append(out, "ai")
	}
	if r.Webhook {
		out = append(out, "webhook")
	}
	if r.Maintenance {
		out = append(out, "maintenance")
	}
	return out
}

// OutboxFilter derives the exact disjoint outbox_events claim filter for r.
func (r RoleSet) OutboxFilter() OutboxClaimFilter {
	return OutboxClaimFilter{
		IncludeProjection:       r.Projection,
		IncludePublicationBuild: r.Publication,
		IncludeAIJob:            r.AI,
		IncludeTransferJob:      r.Transfer,
	}
}

// OutboxClaimFilter restricts which outbox_events rows a worker loop claims.
// Zero value or all-true means unfiltered (claim all eligible rows).
type OutboxClaimFilter struct {
	IncludeProjection       bool
	IncludePublicationBuild bool
	IncludeAIJob            bool
	IncludeTransferJob      bool
}

// IsUnfiltered reports whether all outbox event partitions are covered.
func (f OutboxClaimFilter) IsUnfiltered() bool {
	allFalse := !f.IncludeProjection && !f.IncludePublicationBuild && !f.IncludeAIJob && !f.IncludeTransferJob
	allTrue := f.IncludeProjection && f.IncludePublicationBuild && f.IncludeAIJob && f.IncludeTransferJob
	return allFalse || allTrue
}

const (
	publicationBuildCommandSQLPredicate = "(event_type = 'core.change.v1' AND COALESCE(payload->'target'->>'kind', '') = 'publication_build' AND COALESCE(payload->>'operation', '') = 'publication-build-create' AND COALESCE(payload->>'change', '') = 'created')"
	heavyOutboxSQLPredicate             = "(event_type IN ('ai.job.v1', 'transfer.job.v1') OR " + publicationBuildCommandSQLPredicate + ")"
)

// SQLPredicate returns a static SQL boolean predicate for WHERE clauses, or ""
// when unfiltered. Projection and Heavy form an exact, mutually exclusive
// bipartition over all outbox_events rows.
func (f OutboxClaimFilter) SQLPredicate() string {
	if f.IsUnfiltered() {
		return ""
	}
	var parts []string
	if f.IncludeProjection {
		parts = append(parts, "NOT "+heavyOutboxSQLPredicate)
	}
	if f.IncludePublicationBuild {
		parts = append(parts, publicationBuildCommandSQLPredicate)
	}
	if f.IncludeAIJob {
		parts = append(parts, "event_type = 'ai.job.v1'")
	}
	if f.IncludeTransferJob {
		parts = append(parts, "event_type = 'transfer.job.v1'")
	}
	if len(parts) == 1 {
		return parts[0]
	}
	return "(" + strings.Join(parts, " OR ") + ")"
}

// ReaderChunkDeferredEnqueuer queues admitted reader chunk triggers into
// ai_chunk_projection_inbox with attempts=0 so a projection-only worker never
// blocks search projection on external Embedding APIs while the AI worker drains
// them asynchronously.
func ReaderChunkDeferredEnqueuer(pool *pgxpool.Pool, logger *slog.Logger) Handler {
	if logger == nil {
		logger = slog.Default()
	}
	return func(ctx context.Context, event Event) error {
		envelope, err := search.ParseChange(event.ID, event.Type, event.ProjectID, event.AggregateID, event.Payload)
		if err != nil {
			return err
		}
		rule, classified := search.ClassifyReader(envelope.Target.Kind)
		if !classified {
			return fmt.Errorf("no reader classification for Core event kind %q", envelope.Target.Kind)
		}
		if rule.Role != search.RoleTrigger || !search.AdmittedReaderTrigger(envelope.Target.Kind, envelope.Operation) {
			return nil
		}
		if pool == nil {
			return nil
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO ai_chunk_projection_inbox(consumer, event_id, project_id, attempts, last_error, available_at, processed_at)
			VALUES ($1, $2, $3, 0, NULL, clock_timestamp(), NULL)
			ON CONFLICT (consumer, event_id) DO NOTHING`,
			search.ReaderChunkConsumer, event.ID, envelope.ProjectID,
		); err != nil {
			logger.Error("failed to enqueue deferred reader chunk projection",
				"consumer", search.ReaderChunkConsumer, "event_id", event.ID, "error", err.Error())
			return fmt.Errorf("enqueue deferred reader chunk projection: %w", err)
		}
		return nil
	}
}
