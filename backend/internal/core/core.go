// Package core is the Knowledge Core module boundary of the Go modular
// monolith (ADR-002). P1-T001 implements four Project operations with real
// identity and PostgreSQL state. P1-T010 adds effective permissions and direct
// grant management; unowned operations retain an honest 501 after authorization.
package core

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// ErrNotImplemented marks an operation that no business implementation owns
// yet. The HTTP layer maps it to 501; it is never a business response.
var ErrNotImplemented = errors.New("core business operation not implemented")

// API adapts the generated Core strict server interface to the Knowledge
// Core module. PostgreSQL owns identity, project and durable protocol state.
type API struct{ db *pgxpool.Pool }

// New uses the supplied real pool. With no pool it retains the P0 skeleton
// behavior for compatibility probes; the running server always supplies a pool.
func New(pools ...*pgxpool.Pool) *API {
	api := &API{}
	if len(pools) > 0 {
		api.db = pools[0]
	}
	return api
}

// Alignment with the generated strict interface is a compile-time contract:
// adding an OpenAPI operation without a handler here fails the build.
var _ coreapi.StrictServerInterface = (*API)(nil)

func (*API) GetDocument(context.Context, coreapi.GetDocumentRequestObject) (coreapi.GetDocumentResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) UpdateDocument(context.Context, coreapi.UpdateDocumentRequestObject) (coreapi.UpdateDocumentResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) GetWorkingCopy(context.Context, coreapi.GetWorkingCopyRequestObject) (coreapi.GetWorkingCopyResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) SaveWorkingCopy(context.Context, coreapi.SaveWorkingCopyRequestObject) (coreapi.SaveWorkingCopyResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) ListRevisions(context.Context, coreapi.ListRevisionsRequestObject) (coreapi.ListRevisionsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) CreateRevision(context.Context, coreapi.CreateRevisionRequestObject) (coreapi.CreateRevisionResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ListProjects(ctx context.Context, r coreapi.ListProjectsRequestObject) (coreapi.ListProjectsResponseObject, error) {
	return a.projectOperation(ctx, "list", "", r)
}

func (a *API) CreateProject(ctx context.Context, r coreapi.CreateProjectRequestObject) (coreapi.CreateProjectResponseObject, error) {
	return a.projectOperation(ctx, "create", "", r)
}

func (a *API) GetProject(ctx context.Context, r coreapi.GetProjectRequestObject) (coreapi.GetProjectResponseObject, error) {
	return a.projectOperation(ctx, "get", r.ProjectId, r)
}

func (a *API) UpdateProject(ctx context.Context, r coreapi.UpdateProjectRequestObject) (coreapi.UpdateProjectResponseObject, error) {
	return a.projectOperation(ctx, "update", r.ProjectId, r)
}

func (*API) ListProjectDocuments(context.Context, coreapi.ListProjectDocumentsRequestObject) (coreapi.ListProjectDocumentsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) ListSpaces(context.Context, coreapi.ListSpacesRequestObject) (coreapi.ListSpacesResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) CreateSpace(context.Context, coreapi.CreateSpaceRequestObject) (coreapi.CreateSpaceResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) ListSpaceDocuments(context.Context, coreapi.ListSpaceDocumentsRequestObject) (coreapi.ListSpaceDocumentsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (*API) CreateDocument(context.Context, coreapi.CreateDocumentRequestObject) (coreapi.CreateDocumentResponseObject, error) {
	return nil, ErrNotImplemented
}
