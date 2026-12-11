package core

import "net/http"

// The 18 notification operations (P3-T064) all answer through the shared
// transactional response, so every strict visitor writes it unchanged.

func (p *projectResponse) VisitListOrganizationWebhookSubscriptionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreateOrganizationWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetOrganizationWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitUpdateOrganizationWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitDeleteOrganizationWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitRotateOrganizationWebhookSecretResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitTestOrganizationWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListOrganizationWebhookDeliveriesResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetOrganizationNotificationSmtpSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitUpdateOrganizationNotificationSmtpSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListProjectWebhookSubscriptionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreateProjectWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetProjectWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitUpdateProjectWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitDeleteProjectWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitRotateProjectWebhookSecretResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitTestProjectWebhookSubscriptionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListProjectWebhookDeliveriesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
