package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P9-T011 freezes the Phase 9 stage 2 cross-entity generation contract.
// P9-T012 owns the pure generation engine and P9-T013 owns the Core runtime
// and Worker consumption. Until then these four routes must stay honest 501
// gaps rather than fabricating a job, FAQ draft or Document draft.
func (a *API) GenerateProjectFaqDrafts(ctx context.Context, r coreapi.GenerateProjectFaqDraftsRequestObject) (coreapi.GenerateProjectFaqDraftsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) CommitAiFaqDraftsJob(ctx context.Context, r coreapi.CommitAiFaqDraftsJobRequestObject) (coreapi.CommitAiFaqDraftsJobResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GenerateApiDefinitionGuide(ctx context.Context, r coreapi.GenerateApiDefinitionGuideRequestObject) (coreapi.GenerateApiDefinitionGuideResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) CommitAiApiGuideJob(ctx context.Context, r coreapi.CommitAiApiGuideJobRequestObject) (coreapi.CommitAiApiGuideJobResponseObject, error) {
	return nil, ErrNotImplemented
}
