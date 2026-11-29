package core

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type pendingKey struct{}
type pendingTarget struct {
	project, space, document, action string
	write                            bool
	// editorOnly narrows an import beyond the generic `edit` action: ADR-061 D6
	// allows import for Editor and Administrator only, while this product lets a
	// Reviewer edit drafts. The effective role therefore decides, not `edit`.
	editorOnly bool
}

func pendingFromContext(ctx context.Context) pendingTarget {
	return ctx.Value(pendingKey{}).(pendingTarget)
}

// This is the authorization boundary of still-unimplemented operations. An
// allowed request continues to the generated handler's 501, never a fake write.
// Future business implementations must use the same policy in their own commit
// transaction, rather than treating this preflight as a write authorization token.
func (a *API) pendingHandler(w http.ResponseWriter, r *http.Request, fallback http.Handler) {
	p := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1"), "/"), "/")
	t := pendingTarget{action: "read", write: r.Method != "GET"}
	matched := false
	if len(p) >= 2 && p[0] == "documents" {
		// Document identity read and membership replacement moved to their own
		// business implementation in P1-T003 and draft in P1-T005; revisions remain here.
		t.document = p[1]
		if len(p) == 3 && p[2] == "revisions" && (r.Method == "GET" || r.Method == "POST") {
			matched = true
		}
		if t.write {
			t.action = "edit"
		}
	}
	// P2-T109 declares the four import operations. Their parsers, staging,
	// image deduplication and If-Match draft write land in P2-T110/P2-T111, so
	// the allowed request still ends in the honest 501 sentinel. The policy is
	// evaluated first anyway: a Viewer/Reviewer import is 403, an invisible
	// Space/Document is 404 and an archived Project/Space is 409, exactly as the
	// frozen contract declares.
	if len(p) == 4 && p[2] == "import" && (p[3] == "preview" || p[3] == "commit" || p[3] == "apply") && r.Method == "POST" {
		t.action, t.write, t.editorOnly = "edit", true, true
		switch p[0] {
		case "spaces":
			t.space, matched = p[1], true
		case "documents":
			t.document, matched = p[1], true
		}
	}
	if !matched {
		fallback.ServeHTTP(w, r)
		return
	}
	ctx := context.WithValue(r.Context(), projectWireKey{}, &projectWire{request: r})
	ctx = context.WithValue(ctx, pendingKey{}, t)
	result, err := a.projectOperation(ctx, "pending", "", nil)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if result.status >= 400 {
		_ = result.write(w)
		return
	}
	fallback.ServeHTTP(w, r)
}

func (s *projectSession) pending(t pendingTarget) (*projectResponse, error) {
	if t.project == "" {
		var err error
		if t.document != "" {
			err = s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1", t.document).Scan(&t.project)
		} else {
			err = s.tx.QueryRow(s.ctx, "SELECT project_id FROM spaces WHERE id=$1", t.space).Scan(&t.project)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
	}
	q := url.Values{"action": {t.action}}
	if t.space != "" {
		q.Set("spaceId", t.space)
	}
	if t.document != "" {
		q.Set("documentId", t.document)
	}
	r, err := s.permissions(t.project, q, false)
	if err != nil || r.status >= 400 {
		return r, err
	}
	if t.editorOnly {
		view, ok := r.body.(coreapi.PermissionView)
		if !ok {
			return problem("INTERNAL_ERROR"), nil
		}
		roles := make([]string, 0, len(view.Sources))
		for _, source := range view.Sources {
			roles = append(roles, string(source.Role))
		}
		if effective := highestRole(roles...); effective != "editor" && effective != "administrator" {
			return problem("FORBIDDEN"), nil
		}
	}
	if t.write {
		scope, reject, e := s.permissionScope(t.project, q)
		if reject != nil || e != nil {
			return reject, e
		}
		if scope.archived {
			return problem("ARCHIVED"), nil
		}
	}
	return r, nil
}
