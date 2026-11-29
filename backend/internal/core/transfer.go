package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P2-T103 (ADR-061) declares the document export and transfer job contract and
// its durable storage (migration 0066). The runtime pipeline that turns these
// declarations into artifacts is deliberately not part of the contract task:
// the pure Go conversion engine is P2-T104, the Typst publisher P2-T105 and the
// Core/Worker execution plus artifact retention P2-T106. Until those land every
// operation reports the honest business gap (HTTP 501) instead of fabricating an
// empty archive, an empty PDF or a job row that no Worker can consume.

// ExportDocument implements StrictServerInterface for the synchronous single
// Document Markdown/Word export.
func (a *API) ExportDocument(ctx context.Context, r coreapi.ExportDocumentRequestObject) (coreapi.ExportDocumentResponseObject, error) {
	return nil, ErrNotImplemented
}

// CreateDocumentExportJob implements StrictServerInterface for the asynchronous
// single Document Typst PDF export.
func (a *API) CreateDocumentExportJob(ctx context.Context, r coreapi.CreateDocumentExportJobRequestObject) (coreapi.CreateDocumentExportJobResponseObject, error) {
	return nil, ErrNotImplemented
}

// CreateSpaceExportJob implements StrictServerInterface for the asynchronous
// whole-Space or subtree export.
func (a *API) CreateSpaceExportJob(ctx context.Context, r coreapi.CreateSpaceExportJobRequestObject) (coreapi.CreateSpaceExportJobResponseObject, error) {
	return nil, ErrNotImplemented
}

// ListProjectTransferJobs implements StrictServerInterface for the Project
// transfer job drawer page.
func (a *API) ListProjectTransferJobs(ctx context.Context, r coreapi.ListProjectTransferJobsRequestObject) (coreapi.ListProjectTransferJobsResponseObject, error) {
	return nil, ErrNotImplemented
}

// GetTransferJob implements StrictServerInterface for one transfer job detail.
func (a *API) GetTransferJob(ctx context.Context, r coreapi.GetTransferJobRequestObject) (coreapi.GetTransferJobResponseObject, error) {
	return nil, ErrNotImplemented
}

// CancelTransferJob implements StrictServerInterface for transfer job
// cancellation.
func (a *API) CancelTransferJob(ctx context.Context, r coreapi.CancelTransferJobRequestObject) (coreapi.CancelTransferJobResponseObject, error) {
	return nil, ErrNotImplemented
}

// GetTransferJobArtifact implements StrictServerInterface for the
// authorization-gated artifact download.
func (a *API) GetTransferJobArtifact(ctx context.Context, r coreapi.GetTransferJobArtifactRequestObject) (coreapi.GetTransferJobArtifactResponseObject, error) {
	return nil, ErrNotImplemented
}
