package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// IsPublicationBuildCommand reports whether one Core change is an admitted
// Publication build command. The dispatcher uses it to route build events to
// the Publication builder and nothing else; the builder's own honest-failure
// contract for unrelated events stays untouched.
func IsPublicationBuildCommand(event Event) bool {
	_, ok := parseBuildCommand(event)
	return ok
}

// RouteCoreChange composes the selective Core change consumers. Delivery
// stays at-least-once: every consumer is idempotent on its own inbox, so a
// redelivery replays only what did not commit. An event kind outside the
// Core Events V1 vocabulary fails honestly through the search consumers'
// classification and dead-letters after the bounded attempts.
func RouteCoreChange(build, admin, reader Handler) Handler {
	return RouteCoreChangeWithChunks(build, admin, reader, nil, nil)
}

// RouteCoreChangeWithChunks composes the P3/P4 Core change consumers together with
// the P9-T007 admin and reader semantic chunk consumers.
func RouteCoreChangeWithChunks(build, admin, reader, adminChunk, readerChunk Handler) Handler {
	return func(ctx context.Context, event Event) error {
		var failures []error
		if IsPublicationBuildCommand(event) {
			if err := build(ctx, event); err != nil {
				failures = append(failures, fmt.Errorf("publication builder: %w", err))
			}
		}
		if err := admin(ctx, event); err != nil {
			failures = append(failures, fmt.Errorf("admin search projection: %w", err))
		}
		if err := reader(ctx, event); err != nil {
			failures = append(failures, fmt.Errorf("reader search projection: %w", err))
		}
		if adminChunk != nil {
			if err := adminChunk(ctx, event); err != nil {
				failures = append(failures, fmt.Errorf("admin chunk projection: %w", err))
			}
		}
		if readerChunk != nil {
			if err := readerChunk(ctx, event); err != nil {
				failures = append(failures, fmt.Errorf("reader chunk projection: %w", err))
			}
		}
		return errors.Join(failures...)
	}
}

// AdminSearchProjectionHandler is the selective consumer behind the admin
// index (ADR-030). Admitted trigger kinds re-project their located documents
// from the frozen truth tables; permission and irrelevant kinds are
// acknowledged with no index effect (permissions resolve per query, so an
// index refresh on a grant change would only bake in staleness). The index
// write happens before the inbox commit: a crash between them replays the
// event and the idempotent upsert converges.
func AdminSearchProjectionHandler(pool *pgxpool.Pool, engine *search.Meili, logger *slog.Logger) Handler {
	return func(ctx context.Context, event Event) error {
		envelope, err := search.ParseChange(event.ID, event.Type, event.ProjectID, event.AggregateID, event.Payload)
		if err != nil {
			return err
		}
		rule, classified := search.ClassifyAdmin(envelope.Target.Kind)
		if !classified {
			return fmt.Errorf("no admin classification for Core event kind %q", envelope.Target.Kind)
		}
		if rule.Role != search.RoleTrigger {
			logger.Debug("admin projection acknowledged classified non-trigger",
				"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation, "role", string(rule.Role))
			return nil
		}
		if !search.AdmittedTrigger(envelope.Target.Kind, envelope.Operation) {
			logger.Debug("admin projection acknowledged trigger outside its operation allowlist",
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
			search.AdminSearchConsumer, event.ID).Scan(&done); err != nil {
			return err
		}
		if done {
			return nil
		}
		if err = engine.EnsureAdminIndex(ctx); err != nil {
			return fmt.Errorf("ensure admin index: %w", err)
		}
		tx, err := conn.Begin(ctx)
		if err != nil {
			return err
		}
		defer tx.Rollback(ctx)
		// Serialize projections for the same entity across concurrent outbox workers
		// so Meilisearch never receives an older truth snapshot out of order.
		if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "search_admin:"+envelope.Target.ID); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx,
			`SELECT EXISTS(SELECT 1 FROM search_projection_inbox WHERE consumer=$1 AND event_id=$2)`,
			search.AdminSearchConsumer, event.ID).Scan(&done); err != nil {
			return err
		}
		if done {
			return nil
		}
		// P5-T005: FAQ events address FAQ identities, Document events address
		// documents. The two write paths target the same isolated admin index but
		// never share a key family or a schema.
		var documents []search.AdminDocument
		var missing []string
		var missingVariants []search.ProjectionTarget
		var faqs []search.AdminFaqDocument
		var missingFaqs []string
		var missingFaqVariants []search.FaqTarget
		var apis []search.AdminAPIDocument
		var missingApis []string

		if search.IsApiEventKind(envelope.Target.Kind) {
			// P6-T007: API definitions are locale-neutral and share neither the
			// Document nor the FAQ key family, but they live in the same isolated
			// admin index.
			apiTargets := search.ResolveApiTargets(envelope)
			apis, missingApis, err = search.LoadTargetApis(ctx, tx, apiTargets)
			if err != nil {
				return err
			}
			if len(apis) > 0 {
				if err = engine.AddAdminAPIDocuments(ctx, apis); err != nil {
					return err
				}
			}
			for _, apiDefinitionID := range missingApis {
				if err = engine.DeleteAdminAPIFamily(ctx, apiDefinitionID); err != nil {
					return err
				}
			}
		} else if search.IsFaqEventKind(envelope.Target.Kind) {
			faqTargets, err := search.ResolveFaqTargets(ctx, tx, envelope)
			if err != nil {
				return err
			}
			faqs, missingFaqs, missingFaqVariants, err = search.LoadTargetFaqs(ctx, tx, faqTargets)
			if err != nil {
				return err
			}
			if len(faqs) > 0 {
				if err = engine.AddAdminFaqDocuments(ctx, faqs); err != nil {
					return err
				}
			}
			for _, variant := range missingFaqVariants {
				if err = engine.DeleteAdminDocument(ctx, search.AdminFaqIndexKeyFormat(envelope.ProjectID, variant.FaqID, variant.Locale)); err != nil {
					return err
				}
			}
			for _, faqID := range missingFaqs {
				if err = engine.DeleteAdminFaqFamily(ctx, faqID); err != nil {
					return err
				}
			}
		} else {
			targets, err := search.ResolveTargets(ctx, tx, envelope)
			if err != nil {
				return err
			}
			documents, missing, missingVariants, err = search.LoadTargetDocuments(ctx, tx, targets)
			if err != nil {
				return err
			}
			if len(documents) > 0 {
				if err = engine.AddAdminDocuments(ctx, documents); err != nil {
					return err
				}
			}
			for _, variant := range missingVariants {
				if err = engine.DeleteAdminDocument(ctx, search.IndexKeyFormat(envelope.ProjectID, variant.DocumentID, variant.Locale)); err != nil {
					return err
				}
			}
			for _, documentID := range missing {
				if err = engine.DeleteAdminDocumentFamily(ctx, documentID); err != nil {
					return err
				}
			}
		}
		if _, err = tx.Exec(ctx,
			`INSERT INTO search_projection_inbox(consumer,event_id,project_id) VALUES($1,$2,$3)`,
			search.AdminSearchConsumer, event.ID, envelope.ProjectID); err != nil {
			return err
		}
		if err = tx.Commit(ctx); err != nil {
			return err
		}
		logger.Info("admin projection updated",
			"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation,
			"project_id", envelope.ProjectID, "documents", len(documents)+len(faqs)+len(apis),
			"removed", len(missing)+len(missingVariants)+len(missingFaqs)+len(missingFaqVariants)+len(missingApis))
		return nil
	}
}
