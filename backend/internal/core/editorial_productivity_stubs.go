package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P2-T158 froze the OpenAPI 0.106.0 contract and migration 0018 ahead of the
// business handlers. P2-T159 replaced the nine template operations in
// document_templates.go; these remaining stubs keep StrictServerInterface
// satisfied and report the honest business gap until P2-T160 (bulk actions,
// editorial settings and reviewer assignment) replaces them.

func (a *API) BulkOperateDocuments(ctx context.Context, r coreapi.BulkOperateDocumentsRequestObject) (coreapi.BulkOperateDocumentsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GetProjectEditorialSettings(ctx context.Context, r coreapi.GetProjectEditorialSettingsRequestObject) (coreapi.GetProjectEditorialSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) UpdateProjectEditorialSettings(ctx context.Context, r coreapi.UpdateProjectEditorialSettingsRequestObject) (coreapi.UpdateProjectEditorialSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ListEditorialReviewerCandidates(ctx context.Context, r coreapi.ListEditorialReviewerCandidatesRequestObject) (coreapi.ListEditorialReviewerCandidatesResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) AssignEditorialReviewer(ctx context.Context, r coreapi.AssignEditorialReviewerRequestObject) (coreapi.AssignEditorialReviewerResponseObject, error) {
	return nil, ErrNotImplemented
}
