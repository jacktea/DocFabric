package core

import (
	"context"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// ListSiteRedirects implements StrictServerInterface for listing real-time
// path redirect rules on a Site. P3-T044 mounts the honest 501 business gap;
// runtime CRUD, cycle detection, and invalidation belong to P3-T045.
func (a *API) ListSiteRedirects(ctx context.Context, r coreapi.ListSiteRedirectsRequestObject) (coreapi.ListSiteRedirectsResponseObject, error) {
	return nil, ErrNotImplemented
}

// CreateSiteRedirect implements StrictServerInterface for creating a
// real-time path redirect rule on a Site.
func (a *API) CreateSiteRedirect(ctx context.Context, r coreapi.CreateSiteRedirectRequestObject) (coreapi.CreateSiteRedirectResponseObject, error) {
	return nil, ErrNotImplemented
}

// UpdateSiteRedirect implements StrictServerInterface for updating a
// real-time path redirect rule on a Site.
func (a *API) UpdateSiteRedirect(ctx context.Context, r coreapi.UpdateSiteRedirectRequestObject) (coreapi.UpdateSiteRedirectResponseObject, error) {
	return nil, ErrNotImplemented
}

// DeleteSiteRedirect implements StrictServerInterface for deleting a
// real-time path redirect rule on a Site.
func (a *API) DeleteSiteRedirect(ctx context.Context, r coreapi.DeleteSiteRedirectRequestObject) (coreapi.DeleteSiteRedirectResponseObject, error) {
	return nil, ErrNotImplemented
}
