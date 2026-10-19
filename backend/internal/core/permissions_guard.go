package core

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"
)

type pendingKey struct{}
type pendingTarget struct {
	project, space, document, action string
	write                            bool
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
	if len(p) == 3 && p[0] == "projects" && p[2] == "documents" {
		// Space list/create moved to their own business implementation in
		// P1-T002; only the still-unimplemented aggregation view remains here.
		t.project = p[1]
		matched = r.Method == "GET"
		if t.write {
			t.action = "manage_project"
		}
	} else if len(p) == 3 && p[0] == "spaces" && p[2] == "documents" {
		t.space = p[1]
		matched = r.Method == "GET" || r.Method == "POST"
		if t.write {
			t.action = "edit"
		}
	} else if len(p) >= 2 && p[0] == "documents" {
		// Document identity read and membership replacement moved to their own
		// business implementation in P1-T003; only draft/revisions remain here.
		t.document = p[1]
		matched = len(p) == 3 && (p[2] == "draft" && (r.Method == "GET" || r.Method == "PUT") || p[2] == "revisions" && (r.Method == "GET" || r.Method == "POST"))
		if t.write {
			t.action = "edit"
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
