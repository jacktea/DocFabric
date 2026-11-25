package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P9-T001 contract stubs: runtime AI foundation handlers are delivered in P9-T002.

func (a *API) GetOrganizationAiSettings(ctx context.Context, r coreapi.GetOrganizationAiSettingsRequestObject) (coreapi.GetOrganizationAiSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ReplaceOrganizationAiSettings(ctx context.Context, r coreapi.ReplaceOrganizationAiSettingsRequestObject) (coreapi.ReplaceOrganizationAiSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) TestOrganizationAiConnection(ctx context.Context, r coreapi.TestOrganizationAiConnectionRequestObject) (coreapi.TestOrganizationAiConnectionResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GetOrganizationAiUsage(ctx context.Context, r coreapi.GetOrganizationAiUsageRequestObject) (coreapi.GetOrganizationAiUsageResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GetProjectAiSettings(ctx context.Context, r coreapi.GetProjectAiSettingsRequestObject) (coreapi.GetProjectAiSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ReplaceProjectAiSettings(ctx context.Context, r coreapi.ReplaceProjectAiSettingsRequestObject) (coreapi.ReplaceProjectAiSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ListProjectAiJobs(ctx context.Context, r coreapi.ListProjectAiJobsRequestObject) (coreapi.ListProjectAiJobsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GetProjectAiUsage(ctx context.Context, r coreapi.GetProjectAiUsageRequestObject) (coreapi.GetProjectAiUsageResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GetSiteAiSettings(ctx context.Context, r coreapi.GetSiteAiSettingsRequestObject) (coreapi.GetSiteAiSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) ReplaceSiteAiSettings(ctx context.Context, r coreapi.ReplaceSiteAiSettingsRequestObject) (coreapi.ReplaceSiteAiSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) GetAiJob(ctx context.Context, r coreapi.GetAiJobRequestObject) (coreapi.GetAiJobResponseObject, error) {
	return nil, ErrNotImplemented
}

func (a *API) CancelAiJob(ctx context.Context, r coreapi.CancelAiJobRequestObject) (coreapi.CancelAiJobResponseObject, error) {
	return nil, ErrNotImplemented
}
