package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P2-T106 (ADR-061 D2/D3/D6): the document export and transfer job surface,
// declared by P2-T103 and backed by the pure-Go conversion engine (P2-T104),
// the Typst publisher (P2-T105) and the Worker async pipeline.
//
// Every operation runs inside the shared authenticated Project transaction so
// authorization, the archived read allowance and the event/audit write commit
// together. The synchronous export creates no Revision, Publication or job row.

// ExportDocument implements StrictServerInterface for the synchronous single
// Document Markdown/Word export.
func (a *API) ExportDocument(ctx context.Context, r coreapi.ExportDocumentRequestObject) (coreapi.ExportDocumentResponseObject, error) {
	return a.projectOperation(ctx, "document-export", r.DocumentId, r)
}

// CreateDocumentExportJob implements StrictServerInterface for the asynchronous
// single Document Typst PDF export.
func (a *API) CreateDocumentExportJob(ctx context.Context, r coreapi.CreateDocumentExportJobRequestObject) (coreapi.CreateDocumentExportJobResponseObject, error) {
	return a.projectOperation(ctx, "document-export-job-create", r.DocumentId, r)
}

// CreateSpaceExportJob implements StrictServerInterface for the asynchronous
// whole-Space or subtree export.
func (a *API) CreateSpaceExportJob(ctx context.Context, r coreapi.CreateSpaceExportJobRequestObject) (coreapi.CreateSpaceExportJobResponseObject, error) {
	return a.projectOperation(ctx, "space-export-job-create", r.SpaceId, r)
}

// ListProjectTransferJobs implements StrictServerInterface for the Project
// transfer job drawer page.
func (a *API) ListProjectTransferJobs(ctx context.Context, r coreapi.ListProjectTransferJobsRequestObject) (coreapi.ListProjectTransferJobsResponseObject, error) {
	return a.projectOperation(ctx, "transfer-job-list", r.ProjectId, r)
}

// GetTransferJob implements StrictServerInterface for one transfer job detail.
func (a *API) GetTransferJob(ctx context.Context, r coreapi.GetTransferJobRequestObject) (coreapi.GetTransferJobResponseObject, error) {
	return a.projectOperation(ctx, "transfer-job-get", r.JobId, r)
}

// CancelTransferJob implements StrictServerInterface for transfer job
// cancellation.
func (a *API) CancelTransferJob(ctx context.Context, r coreapi.CancelTransferJobRequestObject) (coreapi.CancelTransferJobResponseObject, error) {
	return a.projectOperation(ctx, "transfer-job-cancel", r.JobId, r)
}

// DeleteTransferJob implements StrictServerInterface for removing one terminal
// transfer record together with its stored artifact (0.90.0).
func (a *API) DeleteTransferJob(ctx context.Context, r coreapi.DeleteTransferJobRequestObject) (coreapi.DeleteTransferJobResponseObject, error) {
	return a.projectOperation(ctx, "transfer-job-delete", r.JobId, r)
}

// GetTransferJobArtifact implements StrictServerInterface for the
// authorization-gated artifact download.
func (a *API) GetTransferJobArtifact(ctx context.Context, r coreapi.GetTransferJobArtifactRequestObject) (coreapi.GetTransferJobArtifactResponseObject, error) {
	return a.projectOperation(ctx, "transfer-job-artifact", r.JobId, r)
}
