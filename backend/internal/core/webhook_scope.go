package core

import (
	"errors"
	"net/url"

	"github.com/jackc/pgx/v5"
)

// notificationOrganization authorizes an Organization-scoped request: only an
// Organization administrator reads or writes Organization subscriptions,
// delivery records and SMTP settings.
func (s *projectSession) notificationOrganization(orgID string) (notificationScope, *projectResponse, error) {
	if _, reject, err := s.authorizeOrganizationSiteRuntime(orgID, true); reject != nil || err != nil {
		return notificationScope{}, reject, err
	}
	return notificationScope{organizationID: orgID}, nil, nil
}

// notificationProject authorizes a Project-scoped request. Project
// administrators and Organization administrators manage Project subscriptions
// (ADR-071 D2.2). A Project the caller cannot see stays masked as NOT_FOUND;
// every other member is refused without learning whether a subscription exists.
// Writes on an archived Project are frozen while reads stay visible.
func (s *projectSession) notificationProject(projectID string, write bool) (notificationScope, *projectResponse, error) {
	if !idPattern.MatchString(projectID) {
		return notificationScope{}, invalid("/projectId"), nil
	}
	var orgID string
	err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", projectID).Scan(&orgID)
	if errors.Is(err, pgx.ErrNoRows) {
		return notificationScope{}, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return notificationScope{}, nil, err
	}
	orgRole, reject, err := s.organization(orgID)
	if reject != nil || err != nil {
		return notificationScope{}, reject, err
	}
	lock := " FOR SHARE OF p"
	if write {
		lock = " FOR UPDATE OF p"
	}
	var role, lifecycle string
	err = s.tx.QueryRow(s.ctx, `SELECT COALESCE(core_project_role(p.id,$2),'')::text, p.lifecycle
	 FROM projects p JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=$2
	 WHERE p.id=$1`+lock, projectID, s.principal).Scan(&role, &lifecycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return notificationScope{}, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return notificationScope{}, nil, err
	}
	if role == "" && orgRole != "administrator" {
		return notificationScope{}, problem("NOT_FOUND"), nil
	}
	if role != "administrator" && orgRole != "administrator" {
		return notificationScope{}, problem("FORBIDDEN"), nil
	}
	if write && lifecycle == "archived" {
		return notificationScope{}, problem("ARCHIVED"), nil
	}
	return notificationScope{organizationID: orgID, projectID: projectID}, nil, nil
}

// notificationScopeOf authorizes the scope named by the request and returns
// the server-derived scope; nothing from the request is carried forward.
func (s *projectSession) notificationScopeOf(request notificationScope, write bool) (notificationScope, *projectResponse, error) {
	if request.projectID != "" {
		return s.notificationProject(request.projectID, write)
	}
	return s.notificationOrganization(request.organizationID)
}

// notificationSession dispatches one notification operation. Every branch
// authorizes the scope before touching a row, so an unauthorized caller learns
// neither the scope nor whether a subscription exists.
func (s *projectSession) notificationSession(operation string, request notificationScope, q url.Values) (*projectResponse, error) {
	switch operation {
	case opNotificationSubscriptionList, opNotificationDeliveryList:
		scope, reject, err := s.notificationScopeOf(request, false)
		if reject != nil || err != nil {
			return reject, err
		}
		if operation == opNotificationDeliveryList {
			return s.listWebhookDeliveries(scope, q)
		}
		return s.listWebhookSubscriptions(scope, q)
	case opNotificationSmtpSettingsGet, opNotificationSmtpSettingsUpdate:
		if request.projectID != "" {
			return nil, errors.New("notification SMTP settings are Organization-scoped")
		}
		scope, reject, err := s.notificationScopeOf(request, operation == opNotificationSmtpSettingsUpdate)
		if reject != nil || err != nil {
			return reject, err
		}
		if operation == opNotificationSmtpSettingsGet {
			return s.getNotificationSmtpSettings(scope)
		}
		return s.updateNotificationSmtpSettings(scope)
	}
	scope, reject, err := s.notificationScopeOf(request, operation != opNotificationSubscriptionGet)
	if reject != nil || err != nil {
		return reject, err
	}
	switch operation {
	case opNotificationSubscriptionGet:
		return s.getWebhookSubscription(scope, request.subscriptionID)
	case opNotificationSubscriptionCreate:
		return s.createWebhookSubscription(scope)
	case opNotificationSubscriptionUpdate:
		return s.updateWebhookSubscription(scope, request.subscriptionID)
	case opNotificationSubscriptionDelete:
		return s.deleteWebhookSubscription(scope, request.subscriptionID)
	case opNotificationSubscriptionRotate:
		return s.rotateWebhookSecret(scope, request.subscriptionID)
	case opNotificationSubscriptionTest:
		return s.testWebhookSubscription(scope, request.subscriptionID)
	}
	return nil, ErrNotImplemented
}
