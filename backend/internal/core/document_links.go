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

// isKDocV2 reports the exact root marker of the formal V2 document. Structural
// validation still decides whether the rest of the body is acceptable.
func isKDocV2(body any) bool {
	root, ok := normalizeKDoc(body).(map[string]any)
	return ok && root["version"] == float64(2)
}

func (s *projectSession) validKDocForWrite(body any) bool {
	validator := documentValidator
	if isKDocV2(body) {
		// ADR-049 / contract V2 §4: V2 bodies are rejected at every write
		// ingress until the isolated acceptance environment opens the switch.
		if !s.api.crossSiteDocumentLinks {
			return false
		}
		validator = documentValidatorV2
	}
	if verdict, _ := validator.Validate(body); verdict != kdoc.VerdictValid {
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
	// V2 bodies are closed to writes unless the authorized switch is on. This
	// check also covers revisions and editorial transitions that copy already
	// stored content: a stopped-write deployment reads V2 but does not create
	// new revisions or approvals from it.
	v2 := isKDocV2(body)
	if v2 && !s.api.crossSiteDocumentLinks {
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
	if !v2 {
		return nil, nil
	}
	crossLinks, _ := kdoc.InspectCrossSiteDocumentLinks(body)
	seenTargets := map[kdoc.CrossSiteTarget]bool{}
	for _, link := range crossLinks {
		target := link.Target
		if seenTargets[target] {
			continue
		}
		ok, err := s.crossSiteTargetWritable(project, target)
		if err != nil {
			return nil, err
		}
		if !ok {
			// Missing, foreign, hidden and unreadable targets are one masked
			// verdict; the response never echoes target identity or reason.
			return invalid(pointer), nil
		}
		seenTargets[target] = true
	}
	return nil, nil
}

// crossSiteTargetWritable requires the target Site to exist inside the same
// Project and the target Document to be effectively readable by the actor.
// Draft targets are allowed; publication state and the section anchor are
// checked when a source Publication freezes the decision (P3-T018).
func (s *projectSession) crossSiteTargetWritable(project string, target kdoc.CrossSiteTarget) (bool, error) {
	var siteProject string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM sites WHERE id=$1", target.SiteID).Scan(&siteProject)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if siteProject != project {
		return false, nil
	}
	row, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+" WHERE d.id=$1 AND d.project_id=$3", target.DocumentID, s.principal, project))
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return row.role() != "", nil
}
