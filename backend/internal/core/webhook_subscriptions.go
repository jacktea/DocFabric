package core

// Outbound webhook subscriptions, delivery records and notification SMTP
// settings (ADR-071 / P3-T064). Both administration scopes share one set of
// handlers: an Organization-scoped request manages the subscriptions whose
// project_id is NULL, a Project-scoped request the ones bound to that Project.
// The request path never delivers anything and never resolves DNS; it only
// validates, stores and enqueues, and every write is audited by the
// core_capture_webhook_change() trigger (migration 0005) through the request
// context GUCs.

import (
	"context"
	"errors"
	"net/http"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// The operation names double as the audit operation recorded by
// core_capture_webhook_change(), so the mutating ones are contract values.
const (
	opNotificationSubscriptionList   = "notification-subscription-list"
	opNotificationSubscriptionCreate = "notification-subscription-create"
	opNotificationSubscriptionGet    = "notification-subscription-get"
	opNotificationSubscriptionUpdate = "notification-subscription-update"
	opNotificationSubscriptionDelete = "notification-subscription-delete"
	opNotificationSubscriptionRotate = "notification-subscription-rotate"
	opNotificationSubscriptionTest   = "notification-subscription-test"
	opNotificationDeliveryList       = "notification-delivery-list"
	opNotificationSmtpSettingsGet    = "notification-smtp-settings-get"
	opNotificationSmtpSettingsUpdate = "notification-smtp-settings-update"
)

// notificationScope is the authorized administration scope of one request: an
// empty projectID means the request manages Organization-scoped subscriptions.
type notificationScope struct {
	organizationID string
	projectID      string
	subscriptionID string
}

func (scope notificationScope) project() bool { return scope.projectID != "" }

// key names the scope in idempotency fingerprints and cursor bindings.
func (scope notificationScope) key() string {
	if scope.project() {
		return "project:" + scope.projectID
	}
	return "organization:" + scope.organizationID
}

// consolePath is the management console page that owns this scope's
// subscriptions; it becomes the deep link of a synthetic test event.
func (scope notificationScope) consolePath() string {
	if scope.project() {
		return "/projects/" + scope.projectID + "/notifications"
	}
	return "/org/notifications"
}

// notificationResponse narrows a strict response object to the shared
// transactional response type.
func notificationResponse[T any](result T, err error) (*projectResponse, error) {
	if err != nil {
		return nil, err
	}
	response, ok := any(result).(*projectResponse)
	if !ok {
		return nil, errors.New("notification operation returned an unsupported response")
	}
	return response, nil
}

// notificationOperation runs one notification operation; the strict methods
// of both scopes funnel into it and differ only in the scope they name.
func (a *API) notificationOperation(ctx context.Context, operation, scopeID string, target notificationScope) (*projectResponse, error) {
	return a.projectOperation(ctx, operation, scopeID, target)
}

func (a *API) ListOrganizationWebhookSubscriptions(ctx context.Context, r coreapi.ListOrganizationWebhookSubscriptionsRequestObject) (coreapi.ListOrganizationWebhookSubscriptionsResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionList, r.OrganizationId, notificationScope{organizationID: r.OrganizationId})
}

func (a *API) CreateOrganizationWebhookSubscription(ctx context.Context, r coreapi.CreateOrganizationWebhookSubscriptionRequestObject) (coreapi.CreateOrganizationWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionCreate, r.OrganizationId, notificationScope{organizationID: r.OrganizationId})
}

func (a *API) GetOrganizationWebhookSubscription(ctx context.Context, r coreapi.GetOrganizationWebhookSubscriptionRequestObject) (coreapi.GetOrganizationWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionGet, r.OrganizationId, notificationScope{organizationID: r.OrganizationId, subscriptionID: r.SubscriptionId})
}

func (a *API) UpdateOrganizationWebhookSubscription(ctx context.Context, r coreapi.UpdateOrganizationWebhookSubscriptionRequestObject) (coreapi.UpdateOrganizationWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionUpdate, r.OrganizationId, notificationScope{organizationID: r.OrganizationId, subscriptionID: r.SubscriptionId})
}

func (a *API) DeleteOrganizationWebhookSubscription(ctx context.Context, r coreapi.DeleteOrganizationWebhookSubscriptionRequestObject) (coreapi.DeleteOrganizationWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionDelete, r.OrganizationId, notificationScope{organizationID: r.OrganizationId, subscriptionID: r.SubscriptionId})
}

func (a *API) RotateOrganizationWebhookSecret(ctx context.Context, r coreapi.RotateOrganizationWebhookSecretRequestObject) (coreapi.RotateOrganizationWebhookSecretResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionRotate, r.OrganizationId, notificationScope{organizationID: r.OrganizationId, subscriptionID: r.SubscriptionId})
}

func (a *API) TestOrganizationWebhookSubscription(ctx context.Context, r coreapi.TestOrganizationWebhookSubscriptionRequestObject) (coreapi.TestOrganizationWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionTest, r.OrganizationId, notificationScope{organizationID: r.OrganizationId, subscriptionID: r.SubscriptionId})
}

func (a *API) ListOrganizationWebhookDeliveries(ctx context.Context, r coreapi.ListOrganizationWebhookDeliveriesRequestObject) (coreapi.ListOrganizationWebhookDeliveriesResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationDeliveryList, r.OrganizationId, notificationScope{organizationID: r.OrganizationId})
}

func (a *API) GetOrganizationNotificationSmtpSettings(ctx context.Context, r coreapi.GetOrganizationNotificationSmtpSettingsRequestObject) (coreapi.GetOrganizationNotificationSmtpSettingsResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSmtpSettingsGet, r.OrganizationId, notificationScope{organizationID: r.OrganizationId})
}

func (a *API) UpdateOrganizationNotificationSmtpSettings(ctx context.Context, r coreapi.UpdateOrganizationNotificationSmtpSettingsRequestObject) (coreapi.UpdateOrganizationNotificationSmtpSettingsResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSmtpSettingsUpdate, r.OrganizationId, notificationScope{organizationID: r.OrganizationId})
}

func (a *API) ListProjectWebhookSubscriptions(ctx context.Context, r coreapi.ListProjectWebhookSubscriptionsRequestObject) (coreapi.ListProjectWebhookSubscriptionsResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionList, r.ProjectId, notificationScope{projectID: r.ProjectId})
}

func (a *API) CreateProjectWebhookSubscription(ctx context.Context, r coreapi.CreateProjectWebhookSubscriptionRequestObject) (coreapi.CreateProjectWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionCreate, r.ProjectId, notificationScope{projectID: r.ProjectId})
}

func (a *API) GetProjectWebhookSubscription(ctx context.Context, r coreapi.GetProjectWebhookSubscriptionRequestObject) (coreapi.GetProjectWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionGet, r.ProjectId, notificationScope{projectID: r.ProjectId, subscriptionID: r.SubscriptionId})
}

func (a *API) UpdateProjectWebhookSubscription(ctx context.Context, r coreapi.UpdateProjectWebhookSubscriptionRequestObject) (coreapi.UpdateProjectWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionUpdate, r.ProjectId, notificationScope{projectID: r.ProjectId, subscriptionID: r.SubscriptionId})
}

func (a *API) DeleteProjectWebhookSubscription(ctx context.Context, r coreapi.DeleteProjectWebhookSubscriptionRequestObject) (coreapi.DeleteProjectWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionDelete, r.ProjectId, notificationScope{projectID: r.ProjectId, subscriptionID: r.SubscriptionId})
}

func (a *API) RotateProjectWebhookSecret(ctx context.Context, r coreapi.RotateProjectWebhookSecretRequestObject) (coreapi.RotateProjectWebhookSecretResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionRotate, r.ProjectId, notificationScope{projectID: r.ProjectId, subscriptionID: r.SubscriptionId})
}

func (a *API) TestProjectWebhookSubscription(ctx context.Context, r coreapi.TestProjectWebhookSubscriptionRequestObject) (coreapi.TestProjectWebhookSubscriptionResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationSubscriptionTest, r.ProjectId, notificationScope{projectID: r.ProjectId, subscriptionID: r.SubscriptionId})
}

func (a *API) ListProjectWebhookDeliveries(ctx context.Context, r coreapi.ListProjectWebhookDeliveriesRequestObject) (coreapi.ListProjectWebhookDeliveriesResponseObject, error) {
	return a.notificationOperation(ctx, opNotificationDeliveryList, r.ProjectId, notificationScope{projectID: r.ProjectId})
}

// notificationHTTP adapts the notification routes onto the strict interface
// and the shared transactional transport. The typed request body is not
// materialized here: the transaction validates the raw JSON object itself.
func (a *API) notificationHTTP(ctx context.Context, r *http.Request, segment []string) (*projectResponse, error) {
	org := segment[0] == "organizations"
	id := segment[1]
	if org {
		switch {
		case len(segment) == 3 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodGet:
			return notificationResponse(a.ListOrganizationWebhookSubscriptions(ctx, coreapi.ListOrganizationWebhookSubscriptionsRequestObject{OrganizationId: id}))
		case len(segment) == 3 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodPost:
			return notificationResponse(a.CreateOrganizationWebhookSubscription(ctx, coreapi.CreateOrganizationWebhookSubscriptionRequestObject{OrganizationId: id}))
		case len(segment) == 4 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodGet:
			return notificationResponse(a.GetOrganizationWebhookSubscription(ctx, coreapi.GetOrganizationWebhookSubscriptionRequestObject{OrganizationId: id, SubscriptionId: segment[3]}))
		case len(segment) == 4 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodPatch:
			return notificationResponse(a.UpdateOrganizationWebhookSubscription(ctx, coreapi.UpdateOrganizationWebhookSubscriptionRequestObject{OrganizationId: id, SubscriptionId: segment[3]}))
		case len(segment) == 4 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodDelete:
			return notificationResponse(a.DeleteOrganizationWebhookSubscription(ctx, coreapi.DeleteOrganizationWebhookSubscriptionRequestObject{OrganizationId: id, SubscriptionId: segment[3]}))
		case len(segment) == 5 && segment[2] == "webhook-subscriptions" && segment[4] == "secret-rotations" && r.Method == http.MethodPost:
			return notificationResponse(a.RotateOrganizationWebhookSecret(ctx, coreapi.RotateOrganizationWebhookSecretRequestObject{OrganizationId: id, SubscriptionId: segment[3]}))
		case len(segment) == 5 && segment[2] == "webhook-subscriptions" && segment[4] == "tests" && r.Method == http.MethodPost:
			return notificationResponse(a.TestOrganizationWebhookSubscription(ctx, coreapi.TestOrganizationWebhookSubscriptionRequestObject{OrganizationId: id, SubscriptionId: segment[3]}))
		case len(segment) == 3 && segment[2] == "webhook-deliveries" && r.Method == http.MethodGet:
			return notificationResponse(a.ListOrganizationWebhookDeliveries(ctx, coreapi.ListOrganizationWebhookDeliveriesRequestObject{OrganizationId: id}))
		case len(segment) == 3 && segment[2] == "notification-smtp-settings" && r.Method == http.MethodGet:
			return notificationResponse(a.GetOrganizationNotificationSmtpSettings(ctx, coreapi.GetOrganizationNotificationSmtpSettingsRequestObject{OrganizationId: id}))
		case len(segment) == 3 && segment[2] == "notification-smtp-settings" && r.Method == http.MethodPut:
			return notificationResponse(a.UpdateOrganizationNotificationSmtpSettings(ctx, coreapi.UpdateOrganizationNotificationSmtpSettingsRequestObject{OrganizationId: id}))
		}
		return nil, ErrNotImplemented
	}
	switch {
	case len(segment) == 3 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodGet:
		return notificationResponse(a.ListProjectWebhookSubscriptions(ctx, coreapi.ListProjectWebhookSubscriptionsRequestObject{ProjectId: id}))
	case len(segment) == 3 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodPost:
		return notificationResponse(a.CreateProjectWebhookSubscription(ctx, coreapi.CreateProjectWebhookSubscriptionRequestObject{ProjectId: id}))
	case len(segment) == 4 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodGet:
		return notificationResponse(a.GetProjectWebhookSubscription(ctx, coreapi.GetProjectWebhookSubscriptionRequestObject{ProjectId: id, SubscriptionId: segment[3]}))
	case len(segment) == 4 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodPatch:
		return notificationResponse(a.UpdateProjectWebhookSubscription(ctx, coreapi.UpdateProjectWebhookSubscriptionRequestObject{ProjectId: id, SubscriptionId: segment[3]}))
	case len(segment) == 4 && segment[2] == "webhook-subscriptions" && r.Method == http.MethodDelete:
		return notificationResponse(a.DeleteProjectWebhookSubscription(ctx, coreapi.DeleteProjectWebhookSubscriptionRequestObject{ProjectId: id, SubscriptionId: segment[3]}))
	case len(segment) == 5 && segment[2] == "webhook-subscriptions" && segment[4] == "secret-rotations" && r.Method == http.MethodPost:
		return notificationResponse(a.RotateProjectWebhookSecret(ctx, coreapi.RotateProjectWebhookSecretRequestObject{ProjectId: id, SubscriptionId: segment[3]}))
	case len(segment) == 5 && segment[2] == "webhook-subscriptions" && segment[4] == "tests" && r.Method == http.MethodPost:
		return notificationResponse(a.TestProjectWebhookSubscription(ctx, coreapi.TestProjectWebhookSubscriptionRequestObject{ProjectId: id, SubscriptionId: segment[3]}))
	case len(segment) == 3 && segment[2] == "webhook-deliveries" && r.Method == http.MethodGet:
		return notificationResponse(a.ListProjectWebhookDeliveries(ctx, coreapi.ListProjectWebhookDeliveriesRequestObject{ProjectId: id}))
	}
	return nil, ErrNotImplemented
}
