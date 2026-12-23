package search

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// ChangeEnvelope is the core.change.v1 payload (api/events/change.schema.json)
// as produced transactionally by the Core capture trigger. Only the fields
// the admin projection needs are decoded.
type ChangeEnvelope struct {
	ID         string `json:"id"`
	EventType  string `json:"eventType"`
	SchemaVer  int    `json:"schemaVersion"`
	ProjectID  string `json:"projectId"`
	Operation  string `json:"operation"`
	Change     string `json:"change"`
	Target     Target `json:"target"`
	OccurredAt string `json:"occurredAt"`
}

// Target is the event's addressed Core entity.
type Target struct {
	Kind      string  `json:"kind"`
	ID        string  `json:"id"`
	Locale    *string `json:"locale"`
	RelatedID *string `json:"relatedId"`
}

// ParseChange decodes and identity-checks one Core change payload against the
// claimed outbox row. A mismatch is a delivery failure, never a silent skip.
func ParseChange(eventID, eventType, projectID, aggregateID string, payload []byte) (ChangeEnvelope, error) {
	var envelope ChangeEnvelope
	if err := json.Unmarshal(payload, &envelope); err != nil {
		return envelope, fmt.Errorf("parse core change payload: %w", err)
	}
	if envelope.EventType != "core.change.v1" || eventType != "core.change.v1" {
		return envelope, fmt.Errorf("core change eventType %q is not core.change.v1", envelope.EventType)
	}
	if envelope.ID != eventID || envelope.ProjectID != projectID || envelope.Target.ID != aggregateID {
		return envelope, fmt.Errorf("core change identity mismatch")
	}
	return envelope, nil
}

// Target is one (document, locale) pair to re-project. An empty Locale means
// every variant of the document.
type ProjectionTarget struct {
	DocumentID string
	Locale     string
}

// Queryer is the database surface the projection reads through. It runs
// inside the caller's transaction so the truth snapshot is consistent with
// the inbox write.
type Queryer interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

const truthSelect = `SELECT d.id,d.project_id,d.space_id,d.owner_user_id,
 v.locale,v.editorial_state,v.approved_revision,v.review_revision,
 w.version,w.title,w.audience,w.body,w.updated_at
 FROM documents d
 JOIN document_variants v ON v.document_id=d.id
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale`

const fileTruthSelect = `SELECT d.id,d.project_id,d.space_id,d.owner_user_id,
 fs.editorial_state::text,fs.approved_version,fs.review_version,d.metadata_version,
 fs.title,d.description,fv.original_filename,fv.extension,fv.media_type,
 sp.default_audience::text,GREATEST(d.updated_at,fs.updated_at,fv.created_at)
 FROM documents d
 JOIN document_file_states fs ON fs.document_id=d.id
 JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.current_version
 JOIN spaces sp ON sp.id=d.space_id`

const boardTruthSelect = `SELECT d.id,d.project_id,d.space_id,d.owner_user_id,
 bs.editorial_state::text,bs.approved_version,bs.review_version,bs.draft_version,
 bs.title,d.description,bs.draft_extracted_text,
 sp.default_audience::text,GREATEST(d.updated_at,bs.draft_updated_at)
 FROM documents d
 JOIN document_board_states bs ON bs.document_id=d.id
 JOIN spaces sp ON sp.id=d.space_id`

// LoadTargetDocuments projects the current truth of the resolved targets.
// A variant without a working copy cannot exist under the frozen write paths
// (both rows are inserted together); the inner join keeps the projection from
// inventing content if that invariant is ever broken.
//
// When a specific (document, locale) target is missing or trashed:
//   - If the owning document still has active variants, those active variants are
//     re-projected and the missing locale target is returned in missingVariants so
//     only that stale index key is removed.
//   - If the owning document is trashed/purged or has no active variants left, its
//     documentId is returned in missingFamilies for full family removal.
func LoadTargetDocuments(ctx context.Context, q Queryer, targets []ProjectionTarget) (documents []AdminDocument, missingFamilies []string, missingVariants []ProjectionTarget, err error) {
	documents = []AdminDocument{}
	missingFamilies = []string{}
	missingVariants = []ProjectionTarget{}
	seenDocs := map[string]bool{}
	seenFamilies := map[string]bool{}
	seenVariants := map[string]bool{}

	// One batched read for every target document replaces the previous 1..2
	// point queries per target (P8-T023).
	ids := make([]string, 0, len(targets))
	seenIDs := make(map[string]bool, len(targets))
	for _, target := range targets {
		if target.DocumentID == "" || seenIDs[target.DocumentID] {
			continue
		}
		seenIDs[target.DocumentID] = true
		ids = append(ids, target.DocumentID)
	}
	if len(ids) == 0 {
		return documents, missingFamilies, missingVariants, nil
	}
	rowsByDocument := map[string][]TruthRow{}
	rows, e := q.Query(ctx, truthSelect+` WHERE d.id = ANY($1::text[]) AND d.document_kind = 'kdoc' AND d.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY d.id, v.locale`, ids)
	if e != nil {
		return nil, nil, nil, fmt.Errorf("load admin projection truth: %w", e)
	}
	for rows.Next() {
		var truth TruthRow
		if e := rows.Scan(&truth.DocumentID, &truth.ProjectID, &truth.SpaceID, &truth.OwnerUserID,
			&truth.Locale, &truth.EditorialState, &truth.Approved, &truth.Review,
			&truth.WCVersion, &truth.Title, &truth.Audience, &truth.Body, &truth.UpdatedAt); e != nil {
			rows.Close()
			return nil, nil, nil, fmt.Errorf("load admin projection truth: %w", e)
		}
		rowsByDocument[truth.DocumentID] = append(rowsByDocument[truth.DocumentID], truth)
	}
	if e := rows.Err(); e != nil {
		rows.Close()
		return nil, nil, nil, fmt.Errorf("load admin projection truth: %w", e)
	}
	rows.Close()

	fileDocsByID := map[string]AdminDocument{}
	fileRows, e := q.Query(ctx, fileTruthSelect+` WHERE d.id = ANY($1::text[]) AND d.document_kind = 'file' AND d.deleted_at IS NULL ORDER BY d.id`, ids)
	if e != nil {
		return nil, nil, nil, fmt.Errorf("load admin file projection truth: %w", e)
	}
	for fileRows.Next() {
		var fr FileTruthRow
		if e := fileRows.Scan(&fr.DocumentID, &fr.ProjectID, &fr.SpaceID, &fr.OwnerUserID,
			&fr.EditorialState, &fr.Approved, &fr.Review, &fr.MetadataVersion,
			&fr.Title, &fr.Description, &fr.OriginalFilename, &fr.Extension, &fr.MediaType,
			&fr.Audience, &fr.UpdatedAt); e != nil {
			fileRows.Close()
			return nil, nil, nil, fmt.Errorf("load admin file projection truth: %w", e)
		}
		doc, buildErr := BuildAdminFileDocument(fr)
		if buildErr != nil {
			fileRows.Close()
			return nil, nil, nil, fmt.Errorf("build admin file projection: %w", buildErr)
		}
		fileDocsByID[fr.DocumentID] = doc
	}
	if e := fileRows.Err(); e != nil {
		fileRows.Close()
		return nil, nil, nil, fmt.Errorf("load admin file projection truth: %w", e)
	}
	fileRows.Close()

	boardDocsByID := map[string]AdminDocument{}
	boardRows, e := q.Query(ctx, boardTruthSelect+` WHERE d.id = ANY($1::text[]) AND d.document_kind = 'board' AND d.deleted_at IS NULL ORDER BY d.id`, ids)
	if e != nil {
		return nil, nil, nil, fmt.Errorf("load admin board projection truth: %w", e)
	}
	for boardRows.Next() {
		var br BoardTruthRow
		if e := boardRows.Scan(&br.DocumentID, &br.ProjectID, &br.SpaceID, &br.OwnerUserID,
			&br.EditorialState, &br.Approved, &br.Review, &br.DraftVersion,
			&br.Title, &br.Description, &br.ExtractedText,
			&br.Audience, &br.UpdatedAt); e != nil {
			boardRows.Close()
			return nil, nil, nil, fmt.Errorf("load admin board projection truth: %w", e)
		}
		doc, buildErr := BuildAdminBoardDocument(br)
		if buildErr != nil {
			boardRows.Close()
			return nil, nil, nil, fmt.Errorf("build admin board projection: %w", buildErr)
		}
		boardDocsByID[br.DocumentID] = doc
	}
	if e := boardRows.Err(); e != nil {
		boardRows.Close()
		return nil, nil, nil, fmt.Errorf("load admin board projection truth: %w", e)
	}
	boardRows.Close()

	var collectedRows []TruthRow
	seenRows := map[string]bool{}
	for _, target := range targets {
		if fDoc, ok := fileDocsByID[target.DocumentID]; ok {
			if target.Locale == "" || target.Locale == "und" {
				if !seenDocs[fDoc.DocumentKey] {
					seenDocs[fDoc.DocumentKey] = true
					documents = append(documents, fDoc)
				}
			}
			continue
		}
		if bDoc, ok := boardDocsByID[target.DocumentID]; ok {
			if target.Locale == "" || target.Locale == "und" {
				if !seenDocs[bDoc.DocumentKey] {
					seenDocs[bDoc.DocumentKey] = true
					documents = append(documents, bDoc)
				}
			}
			continue
		}
		variants := rowsByDocument[target.DocumentID]
		matching := make([]TruthRow, 0, len(variants))
		for _, truth := range variants {
			if target.Locale != "" && truth.Locale != target.Locale {
				continue
			}
			matching = append(matching, truth)
		}
		if len(matching) > 0 {
			for _, truth := range matching {
				key := truth.DocumentID + "\x00" + truth.Locale
				if seenRows[key] {
					continue
				}
				seenRows[key] = true
				collectedRows = append(collectedRows, truth)
			}
			continue
		}
		if target.Locale == "" {
			if !seenFamilies[target.DocumentID] {
				seenFamilies[target.DocumentID] = true
				missingFamilies = append(missingFamilies, target.DocumentID)
			}
			continue
		}
		// Single-locale target missing/trashed: re-project remaining active
		// variants if the document itself is still active, or drop the whole
		// family if the document is gone/trashed.
		if len(variants) > 0 {
			for _, truth := range variants {
				key := truth.DocumentID + "\x00" + truth.Locale
				if seenRows[key] {
					continue
				}
				seenRows[key] = true
				collectedRows = append(collectedRows, truth)
			}
			vk := target.DocumentID + "\x00" + target.Locale
			if !seenVariants[vk] {
				seenVariants[vk] = true
				missingVariants = append(missingVariants, target)
			}
		} else if !seenFamilies[target.DocumentID] {
			seenFamilies[target.DocumentID] = true
			missingFamilies = append(missingFamilies, target.DocumentID)
		}
	}

	drawingTextsByProject, e := loadDrawingTextsByProjectForTruth(ctx, q, collectedRows)
	if e != nil {
		return nil, nil, nil, e
	}
	for _, truth := range collectedRows {
		document, e := BuildAdminDocumentWithDrawings(truth, drawingTextsByProject[truth.ProjectID])
		if e != nil {
			return nil, nil, nil, fmt.Errorf("build admin projection: %w", e)
		}
		if !seenDocs[document.DocumentKey] {
			seenDocs[document.DocumentKey] = true
			documents = append(documents, document)
		}
	}
	return documents, missingFamilies, missingVariants, nil
}

func loadDrawingTextsByProjectForTruth(ctx context.Context, q Queryer, rows []TruthRow) (map[string]map[string]string, error) {
	byProject := map[string][][]byte{}
	for _, r := range rows {
		if len(r.Body) > 0 {
			byProject[r.ProjectID] = append(byProject[r.ProjectID], r.Body)
		}
	}
	out := make(map[string]map[string]string, len(byProject))
	for projectID, bodies := range byProject {
		refs := CollectDrawingRefsFromRaw(bodies...)
		if len(refs) == 0 {
			continue
		}
		loaded, err := LoadDrawingTexts(ctx, q, projectID, refs)
		if err != nil {
			return nil, err
		}
		if len(loaded) > 0 {
			out[projectID] = loaded
		}
	}
	return out, nil
}

// LoadProjectDocuments is the rebuild path: every active variant of every
// active document of one project, straight from the editable truth tables.
// Permissions are not consulted — they are query-time state and never narrow
// the projection.
func LoadProjectDocuments(ctx context.Context, q Queryer, projectID string) ([]AdminDocument, error) {
	rows, err := q.Query(ctx, truthSelect+` WHERE d.project_id=$1 AND d.document_kind = 'kdoc' AND d.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY d.id, v.locale`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin projection project truth: %w", err)
	}
	var truthRows []TruthRow
	var rawBodies [][]byte
	for rows.Next() {
		var truth TruthRow
		if err := rows.Scan(&truth.DocumentID, &truth.ProjectID, &truth.SpaceID, &truth.OwnerUserID,
			&truth.Locale, &truth.EditorialState, &truth.Approved, &truth.Review,
			&truth.WCVersion, &truth.Title, &truth.Audience, &truth.Body, &truth.UpdatedAt); err != nil {
			rows.Close()
			return nil, fmt.Errorf("load admin projection project truth: %w", err)
		}
		truthRows = append(truthRows, truth)
		rawBodies = append(rawBodies, truth.Body)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	drawingTexts, err := LoadDrawingTexts(ctx, q, projectID, CollectDrawingRefsFromRaw(rawBodies...))
	if err != nil {
		return nil, err
	}
	documents := make([]AdminDocument, 0, len(truthRows))
	for _, truth := range truthRows {
		document, err := BuildAdminDocumentWithDrawings(truth, drawingTexts)
		if err != nil {
			return nil, fmt.Errorf("build admin projection: %w", err)
		}
		documents = append(documents, document)
	}

	fileRows, err := q.Query(ctx, fileTruthSelect+` WHERE d.project_id=$1 AND d.document_kind = 'file' AND d.deleted_at IS NULL ORDER BY d.id`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin file projection project truth: %w", err)
	}
	for fileRows.Next() {
		var fr FileTruthRow
		if err := fileRows.Scan(&fr.DocumentID, &fr.ProjectID, &fr.SpaceID, &fr.OwnerUserID,
			&fr.EditorialState, &fr.Approved, &fr.Review, &fr.MetadataVersion,
			&fr.Title, &fr.Description, &fr.OriginalFilename, &fr.Extension, &fr.MediaType,
			&fr.Audience, &fr.UpdatedAt); err != nil {
			fileRows.Close()
			return nil, fmt.Errorf("load admin file projection project truth: %w", err)
		}
		doc, buildErr := BuildAdminFileDocument(fr)
		if buildErr != nil {
			fileRows.Close()
			return nil, fmt.Errorf("build admin file projection: %w", buildErr)
		}
		documents = append(documents, doc)
	}
	if err := fileRows.Err(); err != nil {
		fileRows.Close()
		return nil, err
	}
	fileRows.Close()

	boardRows, err := q.Query(ctx, boardTruthSelect+` WHERE d.project_id=$1 AND d.document_kind = 'board' AND d.deleted_at IS NULL ORDER BY d.id`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin board projection project truth: %w", err)
	}
	for boardRows.Next() {
		var br BoardTruthRow
		if err := boardRows.Scan(&br.DocumentID, &br.ProjectID, &br.SpaceID, &br.OwnerUserID,
			&br.EditorialState, &br.Approved, &br.Review, &br.DraftVersion,
			&br.Title, &br.Description, &br.ExtractedText,
			&br.Audience, &br.UpdatedAt); err != nil {
			boardRows.Close()
			return nil, fmt.Errorf("load admin board projection project truth: %w", err)
		}
		doc, buildErr := BuildAdminBoardDocument(br)
		if buildErr != nil {
			boardRows.Close()
			return nil, fmt.Errorf("build admin board projection: %w", buildErr)
		}
		documents = append(documents, doc)
	}
	if err := boardRows.Err(); err != nil {
		boardRows.Close()
		return nil, err
	}
	boardRows.Close()
	return documents, nil
}

// ResolveTargets maps one admitted admin trigger to the documents whose
// projections may change. Space and space_node events contribute no projection
// field; they only locate documents, whose re-projection is idempotent.
func ResolveTargets(ctx context.Context, q Queryer, envelope ChangeEnvelope) ([]ProjectionTarget, error) {
	documentTargets := func(statement string, args ...any) ([]ProjectionTarget, error) {
		rows, err := q.Query(ctx, statement, args...)
		if err != nil {
			return nil, fmt.Errorf("resolve admin projection targets: %w", err)
		}
		defer rows.Close()
		var targets []ProjectionTarget
		for rows.Next() {
			var target ProjectionTarget
			if err := rows.Scan(&target.DocumentID, &target.Locale); err != nil {
				return nil, fmt.Errorf("resolve admin projection targets: %w", err)
			}
			targets = append(targets, target)
		}
		return targets, rows.Err()
	}
	switch envelope.Target.Kind {
	case "document":
		// The document row carries no locale; identity metadata and lifecycle
		// changes (including trash/restore/purge) touch the whole document.
		return []ProjectionTarget{{DocumentID: envelope.Target.ID, Locale: ""}}, nil
	case "document_variant", "document_working_copy", "document_revision", "editorial_decision":
		locale := ""
		if envelope.Target.Locale != nil {
			locale = *envelope.Target.Locale
		}
		return []ProjectionTarget{{DocumentID: envelope.Target.ID, Locale: locale}}, nil
	case "space_node":
		return documentTargets(`WITH RECURSIVE subtree AS (
  SELECT id, kind, document_id FROM space_nodes WHERE id=$1
  UNION ALL
  SELECT n.id, n.kind, n.document_id FROM space_nodes n JOIN subtree s ON n.parent_node_id=s.id
)
SELECT DISTINCT s.document_id,''
FROM subtree s
JOIN documents d ON d.id=s.document_id
WHERE s.kind='document' AND s.document_id IS NOT NULL AND d.deleted_at IS NULL
ORDER BY s.document_id`, envelope.Target.ID)
	case "space":
		return documentTargets(`SELECT id,'' FROM documents WHERE space_id=$1 AND deleted_at IS NULL ORDER BY id`, envelope.Target.ID)
	case "api_definition", "api_definition_revision":
		// P6-T007: API definitions carry no Document/Locale truth; the worker
		// re-projects the definition through the API branch instead.
		return []ProjectionTarget{}, nil
	default:
		return nil, fmt.Errorf("kind %q has no admin target resolution", envelope.Target.Kind)
	}
}

// ReconcileProject rebuilds one project's admin index slice: write the full
// truth, then delete index keys that no longer have truth. It returns the
// written and deleted key sets for evidence.
func ReconcileProject(ctx context.Context, q Queryer, engine *Meili, projectID string) (written []string, deleted []string, err error) {
	if err = engine.EnsureAdminIndex(ctx); err != nil {
		return nil, nil, fmt.Errorf("ensure admin index: %w", err)
	}
	documents, err := LoadProjectDocuments(ctx, q, projectID)
	if err != nil {
		return nil, nil, err
	}
	if err = engine.AddAdminDocuments(ctx, documents); err != nil {
		return nil, nil, err
	}
	// P5-T005: FAQ truth joins the same project slice under its own key family.
	faqs, err := LoadProjectFaqs(ctx, q, projectID)
	if err != nil {
		return nil, nil, err
	}
	if err = engine.AddAdminFaqDocuments(ctx, faqs); err != nil {
		return nil, nil, err
	}
	// P6-T007: API definitions are Project-owned and locale-neutral, under their
	// own three-segment key family in the same admin index.
	apis, err := LoadProjectApis(ctx, q, projectID)
	if err != nil {
		return nil, nil, err
	}
	if err = engine.AddAdminAPIDocuments(ctx, apis); err != nil {
		return nil, nil, err
	}
	truthKeys := map[string]bool{}
	for _, document := range documents {
		truthKeys[document.DocumentKey] = true
		written = append(written, document.DocumentKey)
	}
	for _, faq := range faqs {
		truthKeys[faq.DocumentKey] = true
		written = append(written, faq.DocumentKey)
	}
	for _, api := range apis {
		truthKeys[api.DocumentKey] = true
		written = append(written, api.DocumentKey)
	}
	indexed, err := engine.ListAdminProjectKeys(ctx, projectID)
	if err != nil {
		return nil, nil, err
	}
	var stale []string
	for key := range indexed {
		if !truthKeys[key] {
			indexID, ok := IndexKeyFromLogical(key)
			if !ok {
				return nil, nil, fmt.Errorf("stale index document key is not an admin documentKey: %q", key)
			}
			stale = append(stale, indexID)
			deleted = append(deleted, key)
		}
	}
	if err = engine.DeleteAdminDocuments(ctx, stale); err != nil {
		return nil, nil, err
	}
	return written, deleted, nil
}
