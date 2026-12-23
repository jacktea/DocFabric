package core

import (
	"context"
	"encoding/json"
	"log/slog"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/pkg/kdoc"
)

func documentKindNotSupportedProblem(pointer string) *projectResponse {
	reject := invalid(pointer)
	reject.body.(map[string]any)["errors"] = []map[string]string{
		{"pointer": pointer, "code": "document_kind_not_supported"},
	}
	return reject
}

// collectDocumentRefIDs walks a KDoc body and extracts unique target documentIds
// referenced by block-level documentRef excerpt nodes.
func collectDocumentRefIDs(body any) []string {
	seen := map[string]struct{}{}
	ids := []string{}
	var walk func(any)
	walk = func(node any) {
		switch typed := node.(type) {
		case map[string]any:
			if t, _ := typed["type"].(string); t == "documentRef" {
				if attrs, ok := typed["attrs"].(map[string]any); ok {
					if id, ok := attrs["documentId"].(string); ok && id != "" {
						if _, dup := seen[id]; !dup {
							seen[id] = struct{}{}
							ids = append(ids, id)
						}
					}
				}
			}
			for _, child := range typed {
				walk(child)
			}
		case []any:
			for _, child := range typed {
				walk(child)
			}
		}
	}
	walk(body)
	return ids
}

func validateDocumentRefIDKindsTx(ctx context.Context, tx pgx.Tx, project string, ids []string) (bool, error) {
	if len(ids) == 0 {
		return true, nil
	}
	rows, err := tx.Query(ctx, `SELECT id, document_kind FROM documents WHERE id = ANY($1) AND project_id=$2 AND deleted_at IS NULL`, ids, project)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, kind string
		if err = rows.Scan(&id, &kind); err != nil {
			return false, err
		}
		if kind != "" && kind != "kdoc" {
			return false, nil
		}
	}
	return true, rows.Err()
}

func validateDocumentRefKindsTx(ctx context.Context, tx pgx.Tx, project string, body any, pointer string) (bool, error) {
	_ = pointer
	return validateDocumentRefIDKindsTx(ctx, tx, project, collectDocumentRefIDs(body))
}

func normalizeKDoc(body any) any {
	if body, ok := body.(map[string]any); ok {
		return body
	}
	raw, err := json.Marshal(body)
	if err != nil {
		slog.Error("normalize KDoc body", "error", err)
		return body
	}
	var normalized any
	if err := json.Unmarshal(raw, &normalized); err != nil {
		slog.Error("normalize KDoc body", "error", err)
		return body
	}
	return normalized
}

func (s *projectSession) validKDocForWrite(body any) bool {
	if verdict, _ := documentValidator.Validate(body); verdict != kdoc.VerdictValid {
		return false
	}
	if s.api.inlineDocumentLinks {
		return true
	}
	links, _ := kdoc.InspectDocumentLinks(body)
	return len(links) == 0
}

// The picker is a convenience, not a trust boundary. All body ingress and
// editorial transitions enforce the same masked target lookup under the actor.
func (s *projectSession) validateInlineDocumentTargets(project string, body any, pointer string) (*projectResponse, error) {
	body = normalizeKDoc(body)
	okRefKind, err := validateDocumentRefKindsTx(s.ctx, s.tx, project, body, pointer)
	if err != nil {
		return nil, err
	}
	if !okRefKind {
		return documentKindNotSupportedProblem(pointer), nil
	}
	links, _ := kdoc.InspectDocumentLinks(body)
	if len(links) == 0 {
		return nil, nil
	}
	seen := make(map[string]struct{}, len(links))
	ids := make([]string, 0, len(links))
	for _, link := range links {
		if !idPattern.MatchString(link.DocumentID) {
			return invalid(pointer), nil
		}
		if _, dup := seen[link.DocumentID]; !dup {
			seen[link.DocumentID] = struct{}{}
			ids = append(ids, link.DocumentID)
		}
	}
	rows, err := s.tx.Query(s.ctx, selectDocument+" WHERE d.id = ANY($1) AND d.project_id=$3 AND d.deleted_at IS NULL", ids, s.principal, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := make(map[string]struct{}, len(ids))
	for rows.Next() {
		row, scanErr := scanDocument(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		found[row.id] = struct{}{}
		if !slices.Contains(actionsFor(row.role()), "read") {
			return invalid(pointer), nil
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, ok := found[id]; !ok {
			return invalid(pointer), nil
		}
	}
	return nil, nil
}

// validateDocumentRefTargetsTx blocks KDoc block-level excerpts (documentRef)
// from pointing at non-KDoc leaf documents (file / board). Inline navigation
// links (documentLink) remain allowed for any readable same-Project document.
func validateDocumentRefTargetsTx(ctx context.Context, tx pgx.Tx, project string, docRefIDs []string, pointer string) error {
	if len(docRefIDs) == 0 {
		return nil
	}
	var hasNonKdoc bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(
		SELECT 1 FROM documents
		WHERE id = ANY($1) AND project_id=$2 AND deleted_at IS NULL AND document_kind <> 'kdoc'
	)`, docRefIDs, project).Scan(&hasNonKdoc)
	if err != nil {
		return err
	}
	if hasNonKdoc {
		return domainInvalid(pointer)
	}
	return nil
}
