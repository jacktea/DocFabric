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
 w.version,w.title,w.audience,w.applicable_product_version_ids,w.body,w.updated_at
 FROM documents d
 JOIN document_variants v ON v.document_id=d.id
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale`

// LoadTargetDocuments projects the current truth of the resolved targets.
// A variant without a working copy cannot exist under the frozen write paths
// (both rows are inserted together); the inner join keeps the projection from
// inventing content if that invariant is ever broken.
func LoadTargetDocuments(ctx context.Context, q Queryer, targets []ProjectionTarget) ([]AdminDocument, []string, error) {
	documents := []AdminDocument{}
	missing := []string{}
	seen := map[string]bool{}
	for _, target := range targets {
		rows, err := q.Query(ctx, truthSelect+` WHERE d.id=$1 AND ($2='' OR v.locale=$2) ORDER BY v.locale`,
			target.DocumentID, target.Locale)
		if err != nil {
			return nil, nil, fmt.Errorf("load admin projection truth: %w", err)
		}
		found := false
		for rows.Next() {
			var truth TruthRow
			if err := rows.Scan(&truth.DocumentID, &truth.ProjectID, &truth.SpaceID, &truth.OwnerUserID,
				&truth.Locale, &truth.EditorialState, &truth.Approved, &truth.Review,
				&truth.WCVersion, &truth.Title, &truth.Audience, &truth.VersionIDs, &truth.Body, &truth.UpdatedAt); err != nil {
				rows.Close()
				return nil, nil, fmt.Errorf("load admin projection truth: %w", err)
			}
			document, err := BuildAdminDocument(truth)
			if err != nil {
				rows.Close()
				return nil, nil, fmt.Errorf("build admin projection: %w", err)
			}
			if !seen[document.DocumentKey] {
				seen[document.DocumentKey] = true
				documents = append(documents, document)
			}
			found = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, nil, fmt.Errorf("load admin projection truth: %w", err)
		}
		rows.Close()
		if !found {
			missing = append(missing, target.DocumentID)
		}
	}
	return documents, missing, nil
}

// LoadProjectDocuments is the rebuild path: every variant of every document
// of one project, straight from the editable truth tables. Permissions are
// not consulted — they are query-time state and never narrow the projection.
func LoadProjectDocuments(ctx context.Context, q Queryer, projectID string) ([]AdminDocument, error) {
	rows, err := q.Query(ctx, truthSelect+` WHERE d.project_id=$1 ORDER BY d.id, v.locale`, projectID)
	if err != nil {
		return nil, fmt.Errorf("load admin projection project truth: %w", err)
	}
	defer rows.Close()
	documents := []AdminDocument{}
	for rows.Next() {
		var truth TruthRow
		if err := rows.Scan(&truth.DocumentID, &truth.ProjectID, &truth.SpaceID, &truth.OwnerUserID,
			&truth.Locale, &truth.EditorialState, &truth.Approved, &truth.Review,
			&truth.WCVersion, &truth.Title, &truth.Audience, &truth.VersionIDs, &truth.Body, &truth.UpdatedAt); err != nil {
			return nil, fmt.Errorf("load admin projection project truth: %w", err)
		}
		document, err := BuildAdminDocument(truth)
		if err != nil {
			return nil, fmt.Errorf("build admin projection: %w", err)
		}
		documents = append(documents, document)
	}
	return documents, rows.Err()
}

// ResolveTargets maps one admitted admin trigger to the documents whose
// projections may change. Space, space_node, membership and product-version
// events contribute no projection field; they only locate documents, whose
// re-projection is idempotent.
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
	allVariants := func(documentID string) ([]ProjectionTarget, error) {
		return documentTargets(`SELECT document_id,'' FROM document_variants WHERE document_id=$1 ORDER BY locale`, documentID)
	}
	switch envelope.Target.Kind {
	case "document":
		// The document row carries no locale; identity metadata changes touch every
		// variant of the document.
		return allVariants(envelope.Target.ID)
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
SELECT DISTINCT document_id,'' FROM subtree WHERE kind='document' AND document_id IS NOT NULL ORDER BY document_id`, envelope.Target.ID)
	case "space":
		return documentTargets(`SELECT id,'' FROM documents WHERE space_id=$1 ORDER BY id`, envelope.Target.ID)
	case "project_version":
		return documentTargets(`SELECT w.document_id,w.locale FROM document_working_copies w
 WHERE w.applicable_product_version_ids ? $1 ORDER BY w.document_id,w.locale`, envelope.Target.ID)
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
	for key := range indexed {
		if !truthKeys[key] {
			indexID, ok := IndexKeyFromLogical(key)
			if !ok {
				return nil, nil, fmt.Errorf("stale index document key is not an admin documentKey: %q", key)
			}
			if err = engine.DeleteAdminDocument(ctx, indexID); err != nil {
				return nil, nil, err
			}
			deleted = append(deleted, key)
		}
	}
	return written, deleted, nil
}
