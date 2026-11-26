package worker

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// ReaderSearchProjectionHandler is the selective consumer behind the reader
// index (ADR-030). Only an admitted activation, rollback or deactivation
// record may re-project a Site; candidate kinds (snapshot/build/intent/preview/
// audience confirmation) are acknowledged with zero index effect, so an
// unactivated Publication can never become searchable. The record id locates
// the Site, then the handler re-reads the Site's *current* head: redelivery,
// reordering and duplicate records converge instead of replaying stale content.
//
// Index writes happen before the inbox commit. A failure leaves the previous
// family intact and retries through the Outbox; a crash between index write and
// commit replays the event and the idempotent write converges.
func ReaderSearchProjectionHandler(pool *pgxpool.Pool, engine *search.Meili, logger *slog.Logger) Handler {
	return func(ctx context.Context, event Event) error {
		envelope, err := search.ParseChange(event.ID, event.Type, event.ProjectID, event.AggregateID, event.Payload)
		if err != nil {
			return err
		}
		rule, classified := search.ClassifyReader(envelope.Target.Kind)
		if !classified {
			return fmt.Errorf("no reader classification for Core event kind %q", envelope.Target.Kind)
		}
		if rule.Role != search.RoleTrigger {
			logger.Debug("reader projection acknowledged classified non-trigger",
				"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation, "role", string(rule.Role))
			return nil
		}
		if !search.AdmittedReaderTrigger(envelope.Target.Kind, envelope.Operation) {
			logger.Debug("reader projection acknowledged trigger outside its operation allowlist",
				"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation)
			return nil
		}
		conn, err := pool.Acquire(ctx)
		if err != nil {
			return err
		}
		defer conn.Release()
		var done bool
		if err = conn.QueryRow(ctx,
			`SELECT EXISTS(SELECT 1 FROM search_projection_inbox WHERE consumer=$1 AND event_id=$2)`,
			search.ReaderSearchConsumer, event.ID).Scan(&done); err != nil {
			return err
		}
		if done {
			return nil
		}
		if err = engine.EnsureReaderIndex(ctx); err != nil {
			return fmt.Errorf("ensure reader index: %w", err)
		}
		tx, err := conn.Begin(ctx)
		if err != nil {
			return err
		}
		defer tx.Rollback(ctx)
		siteID, projectID, err := search.ResolveReaderSite(ctx, tx, envelope)
		if err != nil {
			return err
		}
		// Serialize reader projections per Site across concurrent outbox workers so
		// Head publication upserts/deletes never apply out of order.
		if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "search_reader:"+siteID); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx,
			`SELECT EXISTS(SELECT 1 FROM search_projection_inbox WHERE consumer=$1 AND event_id=$2)`,
			search.ReaderSearchConsumer, event.ID).Scan(&done); err != nil {
			return err
		}
		if done {
			return nil
		}
		serving, err := search.LoadServingPublication(ctx, tx, siteID)
		if err != nil {
			return err
		}
		documents, err := search.ApplyServingPublication(ctx, tx, engine, siteID, serving)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx,
			`INSERT INTO search_projection_inbox(consumer,event_id,project_id) VALUES($1,$2,$3)`,
			search.ReaderSearchConsumer, event.ID, envelope.ProjectID); err != nil {
			return err
		}
		if err = tx.Commit(ctx); err != nil {
			return err
		}
		publicationID := ""
		if serving != nil {
			publicationID = serving.PublicationID
		}
		logger.Info("reader projection updated",
			"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation,
			"project_id", projectID, "site_id", siteID, "publication_id", publicationID,
			"documents", documents, "serving", serving != nil)
		return nil
	}
}
