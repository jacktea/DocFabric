package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// GetSiteDistributionSettings implements StrictServerInterface for reading Site
// SEO and AI-Ready distribution settings. P3-T044 mounts the honest 501
// business gap; runtime persistence and default readback belong to P3-T045.
func (a *API) GetSiteDistributionSettings(ctx context.Context, r coreapi.GetSiteDistributionSettingsRequestObject) (coreapi.GetSiteDistributionSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}

// ReplaceSiteDistributionSettings implements StrictServerInterface for updating
// Site SEO and AI-Ready distribution settings.
func (a *API) ReplaceSiteDistributionSettings(ctx context.Context, r coreapi.ReplaceSiteDistributionSettingsRequestObject) (coreapi.ReplaceSiteDistributionSettingsResponseObject, error) {
	return nil, ErrNotImplemented
}
