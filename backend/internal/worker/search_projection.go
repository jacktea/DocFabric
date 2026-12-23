package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

var adminSearchProjectLocker = NewChunkKeyLocker()

// IsPublicationBuildCommand reports whether one Core change is an admitted
// Publication build command. The dispatcher uses it to route build events to
// the Publication builder and nothing else; the builder's own honest-failure
// contract for unrelated events stays untouched.
func IsPublicationBuildCommand(event Event) bool {
	_, ok := parseBuildCommand(event)
	return ok
}

func isCoalesceableAdminSearchEvent(event Event) bool {
	if event.Type != CoreChangeEventType {
		return false
	}
	envelope, err := search.ParseChange(event.ID, event.Type, event.ProjectID, event.AggregateID, event.Payload)
	if err != nil {
		return false
	}
	return search.AdmittedTrigger(envelope.Target.Kind, envelope.Operation)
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
		if build != nil && (IsPublicationBuildCommand(event) || (admin == nil && reader == nil)) {
			if err := build(ctx, event); err != nil {
				failures = append(failures, fmt.Errorf("publication builder: %w", err))
			}
		}
		if admin != nil {
			if err := admin(ctx, event); err != nil {
				failures = append(failures, fmt.Errorf("admin search projection: %w", err))
			}
		}
		if reader != nil {
			if err := reader(ctx, event); err != nil {
				failures = append(failures, fmt.Errorf("reader search projection: %w", err))
			}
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

// RouteCoreChangeBatchWithChunks routes a claimed batch of core.change.v1
// events across the Publication builder, batch-coalesced admin search
// projection, reader search projection, and batch admin/reader chunk consumers.
func RouteCoreChangeBatchWithChunks(
	build Handler,
	admin BatchHandler,
	reader Handler,
	adminChunk BatchHandler,
	readerChunk Handler,
) BatchHandler {
	return func(ctx context.Context, events []Event) map[string]error {
		failuresByID := make(map[string][]error)
		addFailure := func(id string, err error) {
			if err != nil {
				failuresByID[id] = append(failuresByID[id], err)
			}
		}

		if build != nil {
			for _, event := range events {
				if !IsPublicationBuildCommand(event) && (admin != nil || reader != nil) {
					continue
				}
				if err := build(ctx, event); err != nil {
					addFailure(event.ID, fmt.Errorf("publication builder: %w", err))
				}
			}
		}

		if admin != nil {
			for id, err := range admin(ctx, events) {
				if err != nil {
					addFailure(id, fmt.Errorf("admin search projection: %w", err))
				}
			}
		}

		if reader != nil {
			for _, event := range events {
				if err := reader(ctx, event); err != nil {
					addFailure(event.ID, fmt.Errorf("reader search projection: %w", err))
				}
			}
		}

		if adminChunk != nil {
			for id, err := range adminChunk(ctx, events) {
				if err != nil {
					addFailure(id, fmt.Errorf("admin chunk projection: %w", err))
				}
			}
		}

		if readerChunk != nil {
			for _, event := range events {
				if err := readerChunk(ctx, event); err != nil {
					addFailure(event.ID, fmt.Errorf("reader chunk projection: %w", err))
				}
			}
		}

		out := make(map[string]error, len(failuresByID))
		for id, errs := range failuresByID {
			out[id] = errors.Join(errs...)
		}
		return out
	}
}

type adminProjectionEvent struct {
	event    Event
	envelope search.ChangeEnvelope
}

type coalescedAdminTargets struct {
	docTargets  []search.ProjectionTarget
	faqTargets  []search.FaqTarget
	apiTargets  []search.ApiTarget
	docProjects map[string]string
	faqProjects map[string]string
	apiProjects map[string]string
}

func coalesceAdminEnvelopes(
	envelopes []search.ChangeEnvelope,
	spaceDocs map[string][]string,
) coalescedAdminTargets {
	res := coalescedAdminTargets{
		docProjects: make(map[string]string),
		faqProjects: make(map[string]string),
		apiProjects: make(map[string]string),
	}
	docWhole := make(map[string]bool)
	docVariants := make(map[string]map[string]bool)
	faqWhole := make(map[string]bool)
	faqVariants := make(map[string]map[string]bool)
	apiSeen := make(map[string]bool)

	addDoc := func(projectID, docID, locale string) {
		if docID == "" {
			return
		}
		if res.docProjects[docID] == "" {
			res.docProjects[docID] = projectID
		}
		if locale == "" {
			docWhole[docID] = true
			return
		}
		if docVariants[docID] == nil {
			docVariants[docID] = make(map[string]bool)
		}
		docVariants[docID][locale] = true
	}

	addFaq := func(projectID, faqID, locale string) {
		if faqID == "" {
			return
		}
		if res.faqProjects[faqID] == "" {
			res.faqProjects[faqID] = projectID
		}
		if locale == "" {
			faqWhole[faqID] = true
			return
		}
		if faqVariants[faqID] == nil {
			faqVariants[faqID] = make(map[string]bool)
		}
		faqVariants[faqID][locale] = true
	}

	addAPI := func(projectID, apiID string) {
		if apiID == "" {
			return
		}
		if res.apiProjects[apiID] == "" {
			res.apiProjects[apiID] = projectID
		}
		apiSeen[apiID] = true
	}

	for _, env := range envelopes {
		switch {
		case search.IsApiEventKind(env.Target.Kind):
			addAPI(env.ProjectID, env.Target.ID)
		case search.IsFaqEventKind(env.Target.Kind):
			if env.Target.Kind == "faq_category" {
				for _, faqID := range spaceDocs["faq_category:"+env.Target.ID] {
					addFaq(env.ProjectID, faqID, "")
				}
			} else {
				locale := ""
				if env.Target.Kind != "faq" && env.Target.Locale != nil {
					locale = *env.Target.Locale
				}
				addFaq(env.ProjectID, env.Target.ID, locale)
			}
		case env.Target.Kind == "space" || env.Target.Kind == "space_node":
			for _, docID := range spaceDocs[env.Target.Kind+":"+env.Target.ID] {
				addDoc(env.ProjectID, docID, "")
			}
		case env.Target.Kind == "document":
			addDoc(env.ProjectID, env.Target.ID, "")
		default:
			locale := ""
			if env.Target.Locale != nil {
				locale = *env.Target.Locale
			}
			addDoc(env.ProjectID, env.Target.ID, locale)
		}
	}

	docIDs := make([]string, 0, len(res.docProjects))
	for id := range res.docProjects {
		docIDs = append(docIDs, id)
	}
	sort.Strings(docIDs)
	for _, docID := range docIDs {
		if docWhole[docID] {
			res.docTargets = append(res.docTargets, search.ProjectionTarget{DocumentID: docID, Locale: ""})
		}
		if len(docVariants[docID]) == 0 {
			continue
		}
		locales := make([]string, 0, len(docVariants[docID]))
		for loc := range docVariants[docID] {
			locales = append(locales, loc)
		}
		sort.Strings(locales)
		for _, loc := range locales {
			res.docTargets = append(res.docTargets, search.ProjectionTarget{DocumentID: docID, Locale: loc})
		}
	}

	faqIDs := make([]string, 0, len(res.faqProjects))
	for id := range res.faqProjects {
		faqIDs = append(faqIDs, id)
	}
	sort.Strings(faqIDs)
	for _, faqID := range faqIDs {
		if faqWhole[faqID] {
			res.faqTargets = append(res.faqTargets, search.FaqTarget{FaqID: faqID, Locale: ""})
		}
		if len(faqVariants[faqID]) == 0 {
			continue
		}
		locales := make([]string, 0, len(faqVariants[faqID]))
		for loc := range faqVariants[faqID] {
			locales = append(locales, loc)
		}
		sort.Strings(locales)
		for _, loc := range locales {
			res.faqTargets = append(res.faqTargets, search.FaqTarget{FaqID: faqID, Locale: loc})
		}
	}

	apiIDs := make([]string, 0, len(apiSeen))
	for id := range apiSeen {
		apiIDs = append(apiIDs, id)
	}
	sort.Strings(apiIDs)
	for _, apiID := range apiIDs {
		res.apiTargets = append(res.apiTargets, search.ApiTarget{ApiDefinitionID: apiID})
	}

	return res
}

func resolveAdminIndirectTargets(ctx context.Context, q search.Queryer, envelopes []search.ChangeEnvelope) (map[string][]string, error) {
	resolved := make(map[string][]string)
	for _, env := range envelopes {
		switch env.Target.Kind {
		case "space", "space_node":
			key := env.Target.Kind + ":" + env.Target.ID
			if _, ok := resolved[key]; ok {
				continue
			}
			targets, err := search.ResolveTargets(ctx, q, env)
			if err != nil {
				return nil, err
			}
			ids := make([]string, 0, len(targets))
			for _, t := range targets {
				ids = append(ids, t.DocumentID)
			}
			resolved[key] = ids
		case "faq_category":
			key := env.Target.Kind + ":" + env.Target.ID
			if _, ok := resolved[key]; ok {
				continue
			}
			targets, err := search.ResolveFaqTargets(ctx, q, env)
			if err != nil {
				return nil, err
			}
			ids := make([]string, 0, len(targets))
			for _, t := range targets {
				ids = append(ids, t.FaqID)
			}
			resolved[key] = ids
		}
	}
	return resolved, nil
}

func loadAdminProjectionFingerprints(
	ctx context.Context,
	q search.Queryer,
	docIDs, faqIDs, apiIDs []string,
) (string, error) {
	var sb strings.Builder
	if len(docIDs) > 0 {
		rows, err := q.Query(ctx, `
SELECT d.id, d.space_id, COALESCE(d.owner_user_id, ''), d.metadata_version, COALESCE(d.deleted_at::text, ''), COALESCE(v.locale, ''),
       COALESCE(v.deleted_at::text, ''), COALESCE(v.editorial_state::text, ''),
       COALESCE(v.approved_revision::text, ''), COALESCE(v.review_revision::text, ''),
       COALESCE(w.version, ''), COALESCE(w.updated_at::text, ''),
       d.document_kind, d.updated_at::text,
       COALESCE(fs.current_version::text, ''), COALESCE(fs.editorial_version, ''),
       COALESCE(bs.draft_version, ''), COALESCE(bs.editorial_version, '')
FROM documents d
LEFT JOIN document_variants v ON v.document_id = d.id
LEFT JOIN document_working_copies w ON w.document_id = v.document_id AND w.locale = v.locale
LEFT JOIN document_file_states fs ON fs.document_id = d.id
LEFT JOIN document_board_states bs ON bs.document_id = d.id
WHERE d.id = ANY($1::text[])
ORDER BY d.id, v.locale`, docIDs)
		if err != nil {
			return "", fmt.Errorf("load document projection fingerprints: %w", err)
		}
		for rows.Next() {
			var a, b, owner, mv, c, d, e, f, g, h, i, j, dk, du, fcv, fev, bdv, bev string
			if scanErr := rows.Scan(&a, &b, &owner, &mv, &c, &d, &e, &f, &g, &h, &i, &j, &dk, &du, &fcv, &fev, &bdv, &bev); scanErr != nil {
				rows.Close()
				return "", fmt.Errorf("scan document projection fingerprint: %w", scanErr)
			}
			for _, field := range []string{"D", a, b, owner, mv, c, d, e, f, g, h, i, j, dk, du, fcv, fev, bdv, bev} {
				sb.WriteString(field)
				sb.WriteByte('|')
			}
			sb.WriteByte('\n')
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return "", err
		}
		rows.Close()
	}
	if len(faqIDs) > 0 {
		rows, err := q.Query(ctx, `
SELECT f.id, f.metadata_version, f.organization_version, COALESCE(f.deleted_at::text, ''), COALESCE(v.locale, ''),
       COALESCE(v.deleted_at::text, ''), COALESCE(v.editorial_state::text, ''),
       COALESCE(v.approved_revision::text, ''), COALESCE(v.review_revision::text, ''),
       COALESCE(w.version, ''), COALESCE(w.updated_at::text, ''),
       COALESCE((SELECT string_agg(a.category_id, ',' ORDER BY a.category_id) FROM faq_category_assignments a WHERE a.faq_id = f.id), '')
FROM faqs f
LEFT JOIN faq_variants v ON v.faq_id = f.id
LEFT JOIN faq_working_copies w ON w.faq_id = v.faq_id AND w.locale = v.locale
WHERE f.id = ANY($1::text[])
ORDER BY f.id, v.locale`, faqIDs)
		if err != nil {
			return "", fmt.Errorf("load faq projection fingerprints: %w", err)
		}
		for rows.Next() {
			var a, mv, ov, b, c, d, e, f, g, h, i, cats string
			if scanErr := rows.Scan(&a, &mv, &ov, &b, &c, &d, &e, &f, &g, &h, &i, &cats); scanErr != nil {
				rows.Close()
				return "", fmt.Errorf("scan faq projection fingerprint: %w", scanErr)
			}
			for _, field := range []string{"F", a, mv, ov, b, c, d, e, f, g, h, i, cats} {
				sb.WriteString(field)
				sb.WriteByte('|')
			}
			sb.WriteByte('\n')
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return "", err
		}
		rows.Close()
	}
	if len(apiIDs) > 0 {
		rows, err := q.Query(ctx, `
SELECT d.id, d.metadata_version, COALESCE(d.deleted_at::text, ''), d.lifecycle::text, d.updated_at::text,
       COALESCE((SELECT max(r.revision_no)::text FROM api_definition_revisions r WHERE r.api_definition_id = d.id), '')
FROM api_definitions d
WHERE d.id = ANY($1::text[])
ORDER BY d.id`, apiIDs)
		if err != nil {
			return "", fmt.Errorf("load api projection fingerprints: %w", err)
		}
		for rows.Next() {
			var a, mv, b, c, d, e string
			if scanErr := rows.Scan(&a, &mv, &b, &c, &d, &e); scanErr != nil {
				rows.Close()
				return "", fmt.Errorf("scan api projection fingerprint: %w", scanErr)
			}
			for _, field := range []string{"A", a, mv, b, c, d, e} {
				sb.WriteString(field)
				sb.WriteByte('|')
			}
			sb.WriteByte('\n')
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return "", err
		}
		rows.Close()
	}
	return sb.String(), nil
}

// AdminSearchBatchProjectionHandler is the batch-coalescing selective consumer
// behind the admin index (ADR-030 / P8-T031). It deduplicates admitted triggers
// by (projectId, kind, entityId, locale), reads truth inside a short read-only
// transaction that closes before any Meilisearch HTTP call or task await, and
// records search_projection_inbox in a separate short write transaction.
func AdminSearchBatchProjectionHandler(pool *pgxpool.Pool, engine *search.Meili, logger *slog.Logger) BatchHandler {
	if logger == nil {
		logger = slog.Default()
	}
	return func(ctx context.Context, events []Event) map[string]error {
		errByID := make(map[string]error)
		var candidates []adminProjectionEvent
		projectSet := make(map[string]bool)

		for _, event := range events {
			envelope, err := search.ParseChange(event.ID, event.Type, event.ProjectID, event.AggregateID, event.Payload)
			if err != nil {
				errByID[event.ID] = err
				continue
			}
			rule, classified := search.ClassifyAdmin(envelope.Target.Kind)
			if !classified {
				errByID[event.ID] = fmt.Errorf("no admin classification for Core event kind %q", envelope.Target.Kind)
				continue
			}
			if rule.Role != search.RoleTrigger {
				logger.Debug("admin projection acknowledged classified non-trigger",
					"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation, "role", string(rule.Role))
				continue
			}
			if !search.AdmittedTrigger(envelope.Target.Kind, envelope.Operation) {
				logger.Debug("admin projection acknowledged trigger outside its operation allowlist",
					"id", event.ID, "kind", envelope.Target.Kind, "operation", envelope.Operation)
				continue
			}
			candidates = append(candidates, adminProjectionEvent{event: event, envelope: envelope})
			projectSet[envelope.ProjectID] = true
		}

		if len(candidates) == 0 {
			return errByID
		}

		// Acquire per-project in-process locks in deterministic order (zero DB locks).
		projectIDs := make([]string, 0, len(projectSet))
		for pid := range projectSet {
			projectIDs = append(projectIDs, pid)
		}
		sort.Strings(projectIDs)
		unlocks := make([]func(), 0, len(projectIDs))
		for _, pid := range projectIDs {
			unlocks = append(unlocks, adminSearchProjectLocker.lock("admin_search:"+pid))
		}
		defer func() {
			for i := len(unlocks) - 1; i >= 0; i-- {
				unlocks[i]()
			}
		}()

		failPending := func(pending []adminProjectionEvent, err error) map[string]error {
			for _, item := range pending {
				errByID[item.event.ID] = err
			}
			return errByID
		}

		pending := candidates
		for pass := 0; pass < 2; pass++ {
			candidateIDs := make([]string, len(pending))
			for i, item := range pending {
				candidateIDs[i] = item.event.ID
			}

			var (
				coalesced          coalescedAdminTargets
				docs               []search.AdminDocument
				missingDocFamilies []string
				missingDocVariants []search.ProjectionTarget
				faqs               []search.AdminFaqDocument
				missingFaqFamilies []string
				missingFaqVariants []search.FaqTarget
				apis               []search.AdminAPIDocument
				missingApiFamilies []string
				docIDs             []string
				faqIDs             []string
				apiIDs             []string
				fpBefore           string
			)

			// Step 1: Short read-only transaction to dedupe inbox, resolve indirect
			// targets, load truth, and capture lightweight version fingerprints.
			err := func() error {
				readTx, err := pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
				if err != nil {
					return err
				}
				defer func() { _ = readTx.Rollback(ctx) }()

				doneRows, err := readTx.Query(ctx,
					`SELECT event_id FROM search_projection_inbox WHERE consumer = $1 AND event_id = ANY($2::text[])`,
					search.AdminSearchConsumer, candidateIDs)
				if err != nil {
					return err
				}
				alreadyDone := make(map[string]bool)
				for doneRows.Next() {
					var id string
					if scanErr := doneRows.Scan(&id); scanErr != nil {
						doneRows.Close()
						return scanErr
					}
					alreadyDone[id] = true
				}
				if err := doneRows.Err(); err != nil {
					doneRows.Close()
					return err
				}
				doneRows.Close()

				filtered := pending[:0]
				envelopes := make([]search.ChangeEnvelope, 0, len(pending))
				for _, item := range pending {
					if alreadyDone[item.event.ID] {
						continue
					}
					filtered = append(filtered, item)
					envelopes = append(envelopes, item.envelope)
				}
				pending = filtered
				if len(pending) == 0 {
					return readTx.Commit(ctx)
				}

				indirectDocs, err := resolveAdminIndirectTargets(ctx, readTx, envelopes)
				if err != nil {
					return err
				}
				coalesced = coalesceAdminEnvelopes(envelopes, indirectDocs)

				if len(coalesced.docTargets) > 0 {
					docs, missingDocFamilies, missingDocVariants, err = search.LoadTargetDocuments(ctx, readTx, coalesced.docTargets)
					if err != nil {
						return err
					}
				}
				if len(coalesced.faqTargets) > 0 {
					faqs, missingFaqFamilies, missingFaqVariants, err = search.LoadTargetFaqs(ctx, readTx, coalesced.faqTargets)
					if err != nil {
						return err
					}
				}
				if len(coalesced.apiTargets) > 0 {
					apis, missingApiFamilies, err = search.LoadTargetApis(ctx, readTx, coalesced.apiTargets)
					if err != nil {
						return err
					}
				}

				for id := range coalesced.docProjects {
					docIDs = append(docIDs, id)
				}
				sort.Strings(docIDs)
				for id := range coalesced.faqProjects {
					faqIDs = append(faqIDs, id)
				}
				sort.Strings(faqIDs)
				for id := range coalesced.apiProjects {
					apiIDs = append(apiIDs, id)
				}
				sort.Strings(apiIDs)

				if pass == 0 {
					fpBefore, err = loadAdminProjectionFingerprints(ctx, readTx, docIDs, faqIDs, apiIDs)
					if err != nil {
						return err
					}
				}
				return readTx.Commit(ctx)
			}()
			if err != nil {
				return failPending(pending, err)
			}
			if len(pending) == 0 {
				return errByID
			}

			// Step 2: Out-of-transaction Meilisearch batch upsert & deletes.
			if err := engine.EnsureAdminIndex(ctx); err != nil {
				return failPending(pending, fmt.Errorf("ensure admin index: %w", err))
			}
			if len(docs) > 0 || len(faqs) > 0 || len(apis) > 0 {
				if err := engine.AddAdminBatch(ctx, docs, faqs, apis); err != nil {
					return failPending(pending, err)
				}
			}

			var deleteKeys []string
			seenDeleteKeys := make(map[string]bool)
			for _, variant := range missingDocVariants {
				projID := coalesced.docProjects[variant.DocumentID]
				if projID == "" {
					continue
				}
				k := search.IndexKeyFormat(projID, variant.DocumentID, variant.Locale)
				if !seenDeleteKeys[k] {
					seenDeleteKeys[k] = true
					deleteKeys = append(deleteKeys, k)
				}
			}
			for _, variant := range missingFaqVariants {
				projID := coalesced.faqProjects[variant.FaqID]
				if projID == "" {
					continue
				}
				k := search.AdminFaqIndexKeyFormat(projID, variant.FaqID, variant.Locale)
				if !seenDeleteKeys[k] {
					seenDeleteKeys[k] = true
					deleteKeys = append(deleteKeys, k)
				}
			}
			if len(deleteKeys) > 0 {
				sort.Strings(deleteKeys)
				if err := engine.DeleteAdminDocuments(ctx, deleteKeys); err != nil {
					return failPending(pending, err)
				}
			}
			if len(missingDocFamilies) > 0 {
				if err := engine.DeleteAdminDocumentFamilies(ctx, missingDocFamilies); err != nil {
					return failPending(pending, err)
				}
			}
			if len(missingFaqFamilies) > 0 {
				if err := engine.DeleteAdminFaqFamilies(ctx, missingFaqFamilies); err != nil {
					return failPending(pending, err)
				}
			}
			if len(missingApiFamilies) > 0 {
				if err := engine.DeleteAdminAPIFamilies(ctx, missingApiFamilies); err != nil {
					return failPending(pending, err)
				}
			}

			// Step 3: Short write transaction to verify no newer concurrent save
			// superseded the snapshot and persist inbox idempotency rows.
			staleDetected := false
			err = func() error {
				writeTx, err := pool.Begin(ctx)
				if err != nil {
					return err
				}
				defer func() { _ = writeTx.Rollback(ctx) }()

				if pass == 0 && (len(docIDs) > 0 || len(faqIDs) > 0 || len(apiIDs) > 0) {
					fpAfter, fpErr := loadAdminProjectionFingerprints(ctx, writeTx, docIDs, faqIDs, apiIDs)
					if fpErr != nil {
						return fpErr
					}
					if fpAfter != fpBefore {
						staleDetected = true
						return nil
					}
				}

				eventIDs := make([]string, len(pending))
				projIDs := make([]string, len(pending))
				for i, item := range pending {
					eventIDs[i] = item.event.ID
					projIDs[i] = item.envelope.ProjectID
				}
				if _, err := writeTx.Exec(ctx, `
INSERT INTO search_projection_inbox(consumer, event_id, project_id)
SELECT $1, u.event_id, u.project_id
FROM unnest($2::text[], $3::text[]) AS u(event_id, project_id)
ON CONFLICT (consumer, event_id) DO NOTHING`,
					search.AdminSearchConsumer, eventIDs, projIDs); err != nil {
					return err
				}
				return writeTx.Commit(ctx)
			}()
			if err != nil {
				return failPending(pending, err)
			}
			if staleDetected && pass == 0 {
				logger.Debug("admin projection detected concurrent truth update during Meilisearch I/O; refreshing batch",
					"events", len(pending))
				continue
			}

			logger.Info("admin projection updated",
				"events", len(pending),
				"projects", len(projectIDs),
				"documents", len(docs)+len(faqs)+len(apis),
				"removed", len(missingDocFamilies)+len(deleteKeys)+len(missingFaqFamilies)+len(missingApiFamilies))
			break
		}

		return errByID
	}
}

// AdminSearchProjectionHandler is the single-event adapter over
// AdminSearchBatchProjectionHandler for direct callers and legacy tests.
func AdminSearchProjectionHandler(pool *pgxpool.Pool, engine *search.Meili, logger *slog.Logger) Handler {
	batch := AdminSearchBatchProjectionHandler(pool, engine, logger)
	return func(ctx context.Context, event Event) error {
		errs := batch(ctx, []Event{event})
		return errs[event.ID]
	}
}
