package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P2-T158 froze the OpenAPI 0.106.0 contract and migration 0018 ahead of the
// business handlers. These 14 stubs keep StrictServerInterface satisfied and
// report the honest business gap until P2-T159 (templates) and P2-T160 (bulk
// actions, editorial settings and reviewer assignment) replace them.

func (a *API) ListDocumentTemplates(ctx context.Context, r coreapi.ListDocumentTemplatesRequestObject) (coreapi.ListDocumentTemplatesResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) CreateDocumentTemplate(ctx context.Context, r coreapi.CreateDocumentTemplateRequestObject) (coreapi.CreateDocumentTemplateResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GetDocumentTemplate(ctx context.Context, r coreapi.GetDocumentTemplateRequestObject) (coreapi.GetDocumentTemplateResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) UpdateDocumentTemplate(ctx context.Context, r coreapi.UpdateDocumentTemplateRequestObject) (coreapi.UpdateDocumentTemplateResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) DeleteDocumentTemplate(ctx context.Context, r coreapi.DeleteDocumentTemplateRequestObject) (coreapi.DeleteDocumentTemplateResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) CreateDocumentFromTemplate(ctx context.Context, r coreapi.CreateDocumentFromTemplateRequestObject) (coreapi.CreateDocumentFromTemplateResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) SaveDocumentAsTemplate(ctx context.Context, r coreapi.SaveDocumentAsTemplateRequestObject) (coreapi.SaveDocumentAsTemplateResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ExportDocumentTemplatePackage(ctx context.Context, r coreapi.ExportDocumentTemplatePackageRequestObject) (coreapi.ExportDocumentTemplatePackageResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ImportDocumentTemplatePackage(ctx context.Context, r coreapi.ImportDocumentTemplatePackageRequestObject) (coreapi.ImportDocumentTemplatePackageResponseObject, error) {
	return nil, ErrNotImplemented
}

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
