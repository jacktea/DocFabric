package search

import (
	"context"
	"errors"
	"fmt"
	"sort"

	"github.com/jackc/pgx/v5"
)

// ReaderServing is one Site's current servable Publication: the activation
// head and publication pointer agree, the head build succeeded, and the
// manifest belongs to this Site. A nil value means the Site currently serves
// no reader publication (deactivated, never activated, or missing).
type ReaderServing struct {
	SiteID        string
	ProjectID     string
	PublicationID string
	BuildID       string
	Manifest      []byte
}

// ReaderServingMeta carries the serving head identifiers plus the SQL-projected
// access mode without loading or decoding the multi-megabyte manifest JSON.
type ReaderServingMeta struct {
	SiteID        string
	ProjectID     string
	PublicationID string
	BuildID       string
	AccessMode    string
}

// ResolveReaderSite locates the Site of one admitted reader trigger. The
// core.change.v1 target id is the activation/rollback/deactivation record id,
// never the Site id; the three record tables are immutable, so a redelivery
// resolves identically. The record's project must match the event envelope.
func ResolveReaderSite(ctx context.Context, q Queryer, envelope ChangeEnvelope) (string, string, error) {
	rows, err := q.Query(ctx, `SELECT site_id,project_id FROM publication_activations WHERE id=$1
 UNION ALL SELECT site_id,project_id FROM publication_rollbacks WHERE id=$1
 UNION ALL SELECT site_id,project_id FROM site_deactivations WHERE id=$1`, envelope.Target.ID)
	if err != nil {
		return "", "", fmt.Errorf("resolve reader projection site: %w", err)
	}
	defer rows.Close()
	type record struct{ siteID, projectID string }
	var found []record
	for rows.Next() {
		var item record
		if err := rows.Scan(&item.siteID, &item.projectID); err != nil {
			return "", "", fmt.Errorf("resolve reader projection site: %w", err)
		}
		found = append(found, item)
	}
	if err := rows.Err(); err != nil {
		return "", "", fmt.Errorf("resolve reader projection site: %w", err)
	}
	if len(found) != 1 {
		return "", "", fmt.Errorf("reader event %s record %q located %d sites, want exactly 1", envelope.ID, envelope.Target.ID, len(found))
	}
	if found[0].projectID != envelope.ProjectID {
		return "", "", fmt.Errorf("reader event %s project %q differs from record project %q", envelope.ID, envelope.ProjectID, found[0].projectID)
	}
	return found[0].siteID, found[0].projectID, nil
}

// LoadServingPublication reads the exact activation gate of one Site:
// sites.serving_state='serving' (the actual 0026 vocabulary; the contract text
// once said 'active'), a non-null current_publication_id, an activation head
// whose succeeded build belongs to that Publication, and a Publication row of
// the same Site. A nil result is an inactive Site and means "delete the Site's
// reader family"; a half-set gate is an honest error (the old family is kept
// and the event retries), because silently deleting cannot be distinguished
// from a corrupted pointer.
// LoadServingPublicationMeta resolves the Site's current servable head along
// with its access mode via SQL JSONB projection so query-time gates avoid
// fetching and unmarshaling multi-megabyte publication manifests.
func LoadServingPublicationMeta(ctx context.Context, q Queryer, siteID string) (*ReaderServingMeta, error) {
	var projectID string
	var publication *string
	var serving string
	err := q.QueryRow(ctx, `SELECT project_id,current_publication_id,serving_state FROM sites WHERE id=$1`, siteID).
		Scan(&projectID, &publication, &serving)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load reader serving gate: %w", err)
	}
	if serving != "serving" {
		return nil, nil
	}
	var head *string
	err = q.QueryRow(ctx, `SELECT build_id FROM site_activation_heads WHERE site_id=$1`, siteID).Scan(&head)
	if errors.Is(err, pgx.ErrNoRows) {
		head = nil
	} else if err != nil {
		return nil, fmt.Errorf("load reader activation head: %w", err)
	}
	if publication == nil {
		if head != nil {
			return nil, fmt.Errorf("site %s has an activation head without a current publication", siteID)
		}
		return nil, nil
	}
	if head == nil {
		return nil, fmt.Errorf("site %s has current publication %s without an activation head", siteID, *publication)
	}
	var publicationProject, accessMode string
	err = q.QueryRow(ctx, `SELECT p.project_id, COALESCE(p.manifest->'site'->'access'->>'mode', '')
 FROM publications p
 JOIN publication_builds b ON b.id=$2 AND b.site_id=$1 AND b.publication_id=p.id AND b.state='succeeded'
 WHERE p.id=$3 AND p.site_id=$1`, siteID, *head, *publication).Scan(&publicationProject, &accessMode)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("site %s serving head %s is not a succeeded build of publication %s", siteID, *head, *publication)
	}
	if err != nil {
		return nil, fmt.Errorf("load reader serving publication meta: %w", err)
	}
	if publicationProject != projectID {
		return nil, fmt.Errorf("site %s publication %s belongs to project %s, site project is %s", siteID, *publication, publicationProject, projectID)
	}
	return &ReaderServingMeta{
		SiteID:        siteID,
		ProjectID:     projectID,
		PublicationID: *publication,
		BuildID:       *head,
		AccessMode:    accessMode,
	}, nil
}

// manifestIndex is the SQL projection of a Publication manifest down to its
// envelope and the route, title and projectId of every document, FAQ and API
// entry: what route listings need, without the bodies and payloads.
const manifestIndex = `jsonb_build_object(
 'schema',p.manifest->'schema','version',p.manifest->'version','publicationId',p.manifest->'publicationId',
 'site',jsonb_build_object('siteId',p.manifest->'site'->'siteId','projectId',p.manifest->'site'->'projectId'),
 'documents',(SELECT coalesce(jsonb_agg(jsonb_build_object('route',e->'route','title',e->'title')),'[]'::jsonb)
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.manifest->'documents')='array' THEN p.manifest->'documents' ELSE '[]'::jsonb END) e),
 'faqs',(SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',e->'projectId','route',e->'route','title',e->'title')),'[]'::jsonb)
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.manifest->'faqs')='array' THEN p.manifest->'faqs' ELSE '[]'::jsonb END) e),
 'apis',(SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',e->'projectId','route',e->'route','title',e->'title')),'[]'::jsonb)
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.manifest->'apis')='array' THEN p.manifest->'apis' ELSE '[]'::jsonb END) e))`

func LoadServingPublication(ctx context.Context, q Queryer, siteID string) (*ReaderServing, error) {
	return loadServingPublication(ctx, q, siteID, "p.manifest")
}

// LoadServingPublicationIndex is LoadServingPublication for callers that only
// read routes and titles, such as analytics: the gate is resolved the same way
// and Manifest carries manifestIndex, so the multi-megabyte bodies and payloads
// of the stored manifest never leave the database.
func LoadServingPublicationIndex(ctx context.Context, q Queryer, siteID string) (*ReaderServing, error) {
	return loadServingPublication(ctx, q, siteID, manifestIndex)
}

func loadServingPublication(ctx context.Context, q Queryer, siteID, manifest string) (*ReaderServing, error) {
	var projectID string
	var publication *string
	var serving string
	err := q.QueryRow(ctx, `SELECT project_id,current_publication_id,serving_state FROM sites WHERE id=$1`, siteID).
		Scan(&projectID, &publication, &serving)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load reader serving gate: %w", err)
	}
	if serving != "serving" {
		return nil, nil
	}
	var head *string
	err = q.QueryRow(ctx, `SELECT build_id FROM site_activation_heads WHERE site_id=$1`, siteID).Scan(&head)
	if errors.Is(err, pgx.ErrNoRows) {
		head = nil
	} else if err != nil {
		return nil, fmt.Errorf("load reader activation head: %w", err)
	}
	if publication == nil {
		if head != nil {
			return nil, fmt.Errorf("site %s has an activation head without a current publication", siteID)
		}
		return nil, nil
	}
	if head == nil {
		return nil, fmt.Errorf("site %s has current publication %s without an activation head", siteID, *publication)
	}
	var publicationProject string
	var raw []byte
	err = q.QueryRow(ctx, `SELECT p.project_id,`+manifest+`
 FROM publications p
 JOIN publication_builds b ON b.id=$2 AND b.site_id=$1 AND b.publication_id=p.id AND b.state='succeeded'
 WHERE p.id=$3 AND p.site_id=$1`, siteID, *head, *publication).Scan(&publicationProject, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("site %s serving head %s is not a succeeded build of publication %s", siteID, *head, *publication)
	}
	if err != nil {
		return nil, fmt.Errorf("load reader serving publication: %w", err)
	}
	if publicationProject != projectID {
		return nil, fmt.Errorf("site %s publication %s belongs to project %s, site project is %s", siteID, *publication, publicationProject, projectID)
	}
	return &ReaderServing{
		SiteID:        siteID,
		ProjectID:     projectID,
		PublicationID: *publication,
		BuildID:       *head,
		Manifest:      raw,
	}, nil
}

// PreparedReaderServing holds the database-derived serving Publication snapshot
// payloads ready to be written to Meilisearch outside any open DB transaction.
type PreparedReaderServing struct {
	SiteID        string
	PublicationID string
	Serving       bool
	Documents     []ReaderDocument
	Faqs          []ReaderFaqDocument
	APIs          []ReaderAPIDocument
}

// PrepareServingPublication reads and verifies all documents, FAQs, and APIs for
// one Site's current serving Publication without contacting Meilisearch.
func PrepareServingPublication(ctx context.Context, q Queryer, siteID string, serving *ReaderServing) (*PreparedReaderServing, error) {
	if serving == nil {
		return &PreparedReaderServing{SiteID: siteID, Serving: false}, nil
	}
	docDrawingTexts, err := loadDrawingTextsForManifest(ctx, q, serving.ProjectID, serving.Manifest)
	if err != nil {
		return nil, err
	}
	documents, err := BuildReaderDocumentsWithDrawings(siteID, serving.PublicationID, serving.Manifest, docDrawingTexts)
	if err != nil {
		return nil, err
	}
	// P5-T005: FAQ documents join the same atomic family write. The payloads
	// come from the immutable snapshot resource table, never from Core
	// editorial rows, and every digest is verified before projection.
	faqs, err := BuildReaderFaqsForServing(ctx, q, siteID, serving.PublicationID, serving.Manifest)
	if err != nil {
		return nil, err
	}
	// P6-T007: API entries of the same serving Publication join the atomic
	// family write; their payloads are digest-verified frozen resources.
	apis, err := BuildReaderAPIsForServing(ctx, q, siteID, serving.PublicationID, serving.Manifest)
	if err != nil {
		return nil, err
	}
	return &PreparedReaderServing{
		SiteID:        siteID,
		PublicationID: serving.PublicationID,
		Serving:       true,
		Documents:     documents,
		Faqs:          faqs,
		APIs:          apis,
	}, nil
}

// WritePreparedServingPublication writes a prepared serving Publication family to
// Meilisearch and removes stale Publication families without holding DB locks.
func WritePreparedServingPublication(ctx context.Context, engine *Meili, siteID string, prepared *PreparedReaderServing) (int, error) {
	if prepared == nil || !prepared.Serving {
		return 0, engine.DeleteReaderSiteFamily(ctx, siteID)
	}
	if err := engine.AddReaderFamily(ctx, prepared.Documents, prepared.Faqs, prepared.APIs); err != nil {
		return 0, err
	}
	if err := engine.DeleteReaderOtherPublications(ctx, siteID, prepared.PublicationID); err != nil {
		return 0, err
	}
	return len(prepared.Documents) + len(prepared.Faqs) + len(prepared.APIs), nil
}

// ApplyServingPublication converges one Site's reader index to the gate state:
// a serving Publication is written in one atomic add-documents task and then
// every other Publication family of the Site is removed; an inactive Site has
// its whole Site family removed. Index failure leaves the previous family
// intact for Outbox retry, and no query can see a mixed family because P4-T005
// binds the DB head at query time.
func ApplyServingPublication(ctx context.Context, q Queryer, engine *Meili, siteID string, serving *ReaderServing) (int, error) {
	prepared, err := PrepareServingPublication(ctx, q, siteID, serving)
	if err != nil {
		return 0, err
	}
	return WritePreparedServingPublication(ctx, engine, siteID, prepared)
}

// ReconcileSite is the rebuild path for one Site. It writes the current
// serving Publication (if any), then removes every indexed reader key of the
// Site that no longer has truth — other Publication families and stale keys.
// An inactive Site loses its whole Site family. The returned key sets are the
// evidence of exact convergence.
func ReconcileSite(ctx context.Context, q Queryer, engine *Meili, siteID string) (publicationID string, written []string, deleted []string, err error) {
	if err = engine.EnsureReaderIndex(ctx); err != nil {
		return "", nil, nil, fmt.Errorf("ensure reader index: %w", err)
	}
	serving, err := LoadServingPublication(ctx, q, siteID)
	if err != nil {
		return "", nil, nil, err
	}
	indexed, err := engine.ListReaderSiteKeys(ctx, siteID)
	if err != nil {
		return "", nil, nil, err
	}
	if serving == nil {
		keys := make([]string, 0, len(indexed))
		for key := range indexed {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if len(keys) > 0 {
			if err = engine.DeleteReaderSiteFamily(ctx, siteID); err != nil {
				return "", nil, nil, err
			}
		}
		return "", nil, keys, nil
	}
	docDrawingTexts, err := loadDrawingTextsForManifest(ctx, q, serving.ProjectID, serving.Manifest)
	if err != nil {
		return "", nil, nil, err
	}
	documents, err := BuildReaderDocumentsWithDrawings(siteID, serving.PublicationID, serving.Manifest, docDrawingTexts)
	if err != nil {
		return "", nil, nil, err
	}
	faqs, err := BuildReaderFaqsForServing(ctx, q, siteID, serving.PublicationID, serving.Manifest)
	if err != nil {
		return "", nil, nil, err
	}
	apis, err := BuildReaderAPIsForServing(ctx, q, siteID, serving.PublicationID, serving.Manifest)
	if err != nil {
		return "", nil, nil, err
	}
	if err = engine.AddReaderFamily(ctx, documents, faqs, apis); err != nil {
		return "", nil, nil, err
	}
	truth := make(map[string]bool, len(documents)+len(faqs)+len(apis))
	for _, document := range documents {
		truth[document.DocumentKey] = true
		written = append(written, document.DocumentKey)
	}
	for _, faq := range faqs {
		truth[faq.DocumentKey] = true
		written = append(written, faq.DocumentKey)
	}
	for _, api := range apis {
		truth[api.DocumentKey] = true
		written = append(written, api.DocumentKey)
	}
	stale := make([]string, 0)
	for key := range indexed {
		if !truth[key] {
			stale = append(stale, key)
		}
	}
	sort.Strings(stale)
	var staleIDs []string
	for _, key := range stale {
		indexID, ok := ReaderIndexKeyFromLogical(key)
		if !ok {
			return "", nil, nil, fmt.Errorf("stale index document key is not a reader documentKey: %q", key)
		}
		staleIDs = append(staleIDs, indexID)
		deleted = append(deleted, key)
	}
	if err = engine.DeleteReaderDocuments(ctx, staleIDs); err != nil {
		return "", nil, nil, err
	}
	return serving.PublicationID, written, deleted, nil
}

func loadDrawingTextsForManifest(ctx context.Context, q Queryer, projectID string, manifestBytes []byte) (map[string]string, error) {
	refs, err := CollectDrawingRefsFromPublicationManifest(manifestBytes)
	if err != nil {
		return nil, err
	}
	if len(refs) == 0 {
		return nil, nil
	}
	return LoadDrawingTexts(ctx, q, projectID, refs)
}
