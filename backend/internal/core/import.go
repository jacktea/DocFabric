package core

// P2-T109 (ADR-061 D5/D6): the stage-2 import contract seam.
//
// The four operations below are frozen by OpenAPI 0.89.0 and generated into
// coreapi. The Markdown/ZIP/OOXML parsers are P2-T110 and the staging, image
// deduplication, Worker tree creation and the If-Match draft write are
// P2-T111, so this task deliberately answers the honest business gap (HTTP
// 501) instead of fabricating a preview, a job or a draft. Authorization and
// the archived guard are still enforced before that answer: the transport
// routes run the shared policy preflight (pendingHandler) exactly like the
// documented-but-unimplemented revisions route, and only an allowed request
// reaches this sentinel.

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// PreviewSpaceImport implements StrictServerInterface for the step-1 preflight
// of one Markdown, Word or Markdown-archive upload.
func (a *API) PreviewSpaceImport(ctx context.Context, r coreapi.PreviewSpaceImportRequestObject) (coreapi.PreviewSpaceImportResponseObject, error) {
	return nil, ErrNotImplemented
}

// CommitSpaceImport implements StrictServerInterface for the step-2 create or
// staged-archive enqueue.
func (a *API) CommitSpaceImport(ctx context.Context, r coreapi.CommitSpaceImportRequestObject) (coreapi.CommitSpaceImportResponseObject, error) {
	return nil, ErrNotImplemented
}

// PreviewDocumentImport implements StrictServerInterface for the overwrite
// preflight of one exact Document/Locale draft.
func (a *API) PreviewDocumentImport(ctx context.Context, r coreapi.PreviewDocumentImportRequestObject) (coreapi.PreviewDocumentImportResponseObject, error) {
	return nil, ErrNotImplemented
}

// ApplyDocumentImport implements StrictServerInterface for the strong If-Match
// draft overwrite.
func (a *API) ApplyDocumentImport(ctx context.Context, r coreapi.ApplyDocumentImportRequestObject) (coreapi.ApplyDocumentImportResponseObject, error) {
	return nil, ErrNotImplemented
}
