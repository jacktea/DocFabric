package core

import (
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func normalizeKDoc(body any) any {
	if body, ok := body.(map[string]any); ok {
		return body
	}
	raw, _ := json.Marshal(body)
	var normalized any
	_ = json.Unmarshal(raw, &normalized)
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
	// This check also covers revisions and editorial transitions that copy
	// already stored content. The legacy inline-link flag cannot open V2.
	if body, ok := body.(map[string]any); ok && body["version"] == float64(2) {
		return invalid(pointer), nil
	}
	links, _ := kdoc.InspectDocumentLinks(body)
	seen := map[string]bool{}
	for _, link := range links {
		if seen[link.DocumentID] {
			continue
		}
		row, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+" WHERE d.id=$1 AND d.project_id=$3", link.DocumentID, s.principal, project))
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid(pointer), nil
		}
		if err != nil {
			return nil, err
		}
		if row.role() == "" {
			return invalid(pointer), nil
		}
		seen[link.DocumentID] = true
	}
	return nil, nil
}
