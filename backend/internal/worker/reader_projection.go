package worker

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

var readerSearchSiteLocker = NewChunkKeyLocker()

// ReaderSearchProjectionHandler is the selective consumer behind the reader
// index (ADR-030). Only an admitted activation, rollback or deactivation
// record may re-project a Site; candidate kinds (snapshot/build/intent/preview/
// audience confirmation) are acknowledged with zero index effect, so an
// unactivated Publication can never become searchable. The record id locates
// the Site, then the handler re-reads the Site's *current* head: redelivery,
// reordering and duplicate records converge instead of replaying stale content.
//
// Database reads run in a short read-only transaction closed before calling
// Meilisearch; inbox rows commit in a separate short write transaction.
func ReaderSearchProjectionHandler(pool *pgxpool.Pool, engine *search.Meili, logger *slog.Logger) Handler {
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

		// Step 1a: Resolve target Site and check inbox in a short read-only tx.
		var siteID, projectID string
		var alreadyDone bool
		err = func() error {
			readTx, err := pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
			if err != nil {
				return err
			}
			defer func() { _ = readTx.Rollback(ctx) }()

			if err := readTx.QueryRow(ctx,
				`SELECT EXISTS(SELECT 1 FROM search_projection_inbox WHERE consumer=$1 AND event_id=$2)`,
				search.ReaderSearchConsumer, event.ID).Scan(&alreadyDone); err != nil {
				return err
			}
			if alreadyDone {
				return readTx.Commit(ctx)
			}
			siteID, projectID, err = search.ResolveReaderSite(ctx, readTx, envelope)
			if err != nil {
				return err
			}
			return readTx.Commit(ctx)
		}()
		if err != nil {
			return err
		}
		if alreadyDone {
			return nil
		}

		unlock := readerSearchSiteLocker.lock("search_reader:" + siteID)
		defer unlock()

		for pass := 0; pass < 2; pass++ {
			// Step 1b: Re-check inbox and prepare serving publication in a short read-only tx.
			var prepared *search.PreparedReaderServing
			var headKey string
			err := func() error {
				readTx, err := pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
				if err != nil {
					return err
				}
				defer func() { _ = readTx.Rollback(ctx) }()

				if err := readTx.QueryRow(ctx,
					`SELECT EXISTS(SELECT 1 FROM search_projection_inbox WHERE consumer=$1 AND event_id=$2)`,
					search.ReaderSearchConsumer, event.ID).Scan(&alreadyDone); err != nil {
					return err
				}
				if alreadyDone {
					return readTx.Commit(ctx)
				}
				serving, err := search.LoadServingPublication(ctx, readTx, siteID)
				if err != nil {
					return err
				}
				prepared, err = search.PrepareServingPublication(ctx, readTx, siteID, serving)
				if err != nil {
					return err
				}
				if serving != nil {
					headKey = serving.PublicationID + ":" + serving.BuildID
				}
				return readTx.Commit(ctx)
			}()
			if err != nil {
				return err
			}
			if alreadyDone {
				return nil
			}

			// Step 2: Out-of-transaction Meilisearch write.
			if err = engine.EnsureReaderIndex(ctx); err != nil {
				return fmt.Errorf("ensure reader index: %w", err)
			}
			documents, err := search.WritePreparedServingPublication(ctx, engine, siteID, prepared)
			if err != nil {
				return err
			}

			// Step 3: Short write transaction verifying head consistency and committing inbox.
			staleDetected := false
			err = func() error {
				writeTx, err := pool.Begin(ctx)
				if err != nil {
					return err
				}
				defer func() { _ = writeTx.Rollback(ctx) }()

				if pass == 0 {
					meta, metaErr := search.LoadServingPublicationMeta(ctx, writeTx, siteID)
					if metaErr != nil {
						return metaErr
					}
					curHeadKey := ""
					if meta != nil {
						curHeadKey = meta.PublicationID + ":" + meta.BuildID
					}
					if curHeadKey != headKey {
						staleDetected = true
						return nil
					}
				}
				if _, err := writeTx.Exec(ctx,
					`INSERT INTO search_projection_inbox(consumer,event_id,project_id) VALUES($1,$2,$3) ON CONFLICT (consumer,event_id) DO NOTHING`,
					search.ReaderSearchConsumer, event.ID, envelope.ProjectID); err != nil {
					return err
				}
				return writeTx.Commit(ctx)
			}()
			if err != nil {
				return err
			}
			if staleDetected && pass == 0 {
				logger.Debug("reader projection detected concurrent head change during Meilisearch I/O; refreshing",
					"site_id", siteID, "event_id", event.ID)
				continue
			}

			publicationID := ""
			if prepared != nil && prepared.Serving {
				publicationID = prepared.PublicationID
			}
			logger.Info("reader projection updated",
				"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation,
				"project_id", projectID, "site_id", siteID, "publication_id", publicationID,
				"documents", documents, "serving", prepared != nil && prepared.Serving)
			return nil
		}
		return nil
	}
}
