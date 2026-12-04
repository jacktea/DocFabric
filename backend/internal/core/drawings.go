package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// CreateProjectDrawing implements StrictServerInterface for creating a
// project-scoped drawing identity and its immutable version 1.
// P2-T122 mounts the honest 501 business gap; runtime persistence and RustFS
// three-artifact storage belong to P2-T123.
func (a *API) CreateProjectDrawing(ctx context.Context, r coreapi.CreateProjectDrawingRequestObject) (coreapi.CreateProjectDrawingResponseObject, error) {
	return nil, ErrNotImplemented
}

// CreateDrawingRevision implements StrictServerInterface for appending an
// immutable drawing revision.
func (a *API) CreateDrawingRevision(ctx context.Context, r coreapi.CreateDrawingRevisionRequestObject) (coreapi.CreateDrawingRevisionResponseObject, error) {
	return nil, ErrNotImplemented
}

// GetDrawingRevision implements StrictServerInterface for reading immutable
// drawing revision metadata.
func (a *API) GetDrawingRevision(ctx context.Context, r coreapi.GetDrawingRevisionRequestObject) (coreapi.GetDrawingRevisionResponseObject, error) {
	return nil, ErrNotImplemented
}

// GetDrawingRevisionSvg implements StrictServerInterface for streaming the
// sanitized SVG bytes of a drawing revision.
func (a *API) GetDrawingRevisionSvg(ctx context.Context, r coreapi.GetDrawingRevisionSvgRequestObject) (coreapi.GetDrawingRevisionSvgResponseObject, error) {
	return nil, ErrNotImplemented
}

// GetDrawingRevisionSchema implements StrictServerInterface for reading the
// persisted ViewSchema JSON of a drawing revision.
func (a *API) GetDrawingRevisionSchema(ctx context.Context, r coreapi.GetDrawingRevisionSchemaRequestObject) (coreapi.GetDrawingRevisionSchemaResponseObject, error) {
	return nil, ErrNotImplemented
}
