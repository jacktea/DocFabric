package server

import (
	"net/http"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/ai"
)

// coreLedgerRow renders the contract fields of one Project-scoped notification
// audit envelope, so assertions never depend on jsonb text formatting. The
// fourth argument is the metadata version the envelope is expected to carry.
const coreLedgerRow = `SELECT (e.id::text = e.payload->>'id')::text
  || '|' || e.event_type || '|' || e.aggregate_id::text || '|' || (e.payload->>'eventType') || '|' || (e.payload->>'schemaVersion')
  || '|' || (e.payload->>'projectId') || '|' || (e.payload->>'actorId') || '|' || (e.payload->>'operation')
  || '|' || (e.payload->>'change') || '|' || (e.payload->'target'->>'kind') || '|' || (e.payload->'target'->>'id')
  || '|' || COALESCE(e.payload->'target'->>'relatedId', '') || '|' || (e.payload->'versions'->>'metadataVersion' = $4)::text
  || '|' || (e.payload->>'mutationId' <> '')::text || '|' || (e.processed_at IS NOT NULL)::text
 FROM outbox_events e WHERE e.project_id = $1 AND e.payload->>'operation' = $2 AND e.aggregate_id = $3`

// orgLedgerRow is coreLedgerRow for the paired Organization ledger.
const orgLedgerRow = `SELECT (e.id::text = e.payload->>'id')::text
  || '|' || (e.payload->>'eventType') || '|' || (e.payload->>'schemaVersion') || '|' || (e.payload->>'organizationId')
  || '|' || (e.payload->>'actorId') || '|' || (e.payload->>'operation') || '|' || (e.payload->>'change')
  || '|' || (e.payload->>'metadataVersion' = $3)::text || '|' || COALESCE(e.payload->>'subscriptionId', '')
  || '|' || (e.payload ? 'projectId')::text || '|' || (a.operation = e.payload->>'operation')::text
  || '|' || (a.actor_id::text = e.payload->>'actorId')::text || '|' || (a.mutation_id = e.payload->>'mutationId')::text
  || '|' || (a.occurred_at = e.occurred_at)::text
 FROM organization_change_outbox e JOIN organization_change_audit a ON a.event_id = e.id
 WHERE e.organization_id = $1 AND e.payload->>'operation' = $2`

const (
	notificationLedgerRows   = `SELECT count(*)::text FROM outbox_events WHERE project_id='wh_proj1' AND payload->>'operation' LIKE 'notification-%'`
	notificationLedgerAudits = `SELECT count(*)::text FROM core_change_audit WHERE project_id='wh_proj1' AND operation LIKE 'notification-%'`
	// Every notification change is paired with exactly one audit row that
	// repeats the envelope's actor, operation, mutation and time.
	notificationLedgerPairs = `SELECT count(*)::text FROM outbox_events e JOIN core_change_audit a ON a.event_id = e.id
	 WHERE e.project_id='wh_proj1' AND e.payload->>'operation' LIKE 'notification-%'
	   AND a.project_id = e.project_id AND a.actor_id::text = e.payload->>'actorId'
	   AND a.operation = e.payload->>'operation' AND a.mutation_id = e.payload->>'mutationId'
	   AND a.occurred_at = e.occurred_at`
	// A row inserted as already processed is audit-only and never fans out.
	auditRowsDelivered = `SELECT count(*)::text FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id
	 WHERE e.processed_at IS NOT NULL`
)

// projectScope covers the eight Project-scoped operations against the state
// organizationScope() left behind: one enabled Organization-level subscription
// with one delivery record, and disabled SMTP settings.
func (h *webhookHarness) projectScope() {
	const (
		admin, member, projadmin, editor, viewer, foreign, outsider = "wh_admin", "wh_member", "wh_projadmin", "wh_editor", "wh_viewer", "wh_foreign", "wh_outsider"
		target, secret                                              = "https://hooks.example.test/project", "project-signing-secret-0001"
	)
	base := "/projects/wh_proj1/webhook-subscriptions"
	// A raw mirror accepts every core.change.v1 row of this Project and no
	// business event, which is what makes the "audit rows are not delivered"
	// assertion below observable.
	rawBody := map[string]any{
		"name": "Raw ledger mirror", "channel": "webhook", "targetUrl": target, "secret": secret,
		"eventFilters": map[string]any{"business": []string{}, "raw": true},
	}
	teamBody := map[string]any{"name": "Team bot", "channel": "wecom", "targetUrl": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=team"}

	// Authorization: only Project and Organization administrators, and a Project
	// the caller cannot see stays masked as NOT_FOUND.
	h.want(h.request(http.MethodGet, base, "", nil, nil), 401, "UNAUTHENTICATED")
	for _, user := range []string{editor, viewer} {
		h.want(h.request(http.MethodGet, base, user, nil, nil), 403, "FORBIDDEN")
	}
	for _, user := range []string{member, outsider, foreign} {
		h.want(h.request(http.MethodGet, base, user, nil, nil), 404, "NOT_FOUND")
	}
	h.want(h.request(http.MethodGet, "/projects/wh_proj_missing/webhook-subscriptions", projadmin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"?unexpected=1", projadmin, nil, nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodGet, base+"?limit=0", projadmin, nil, nil), 400, "MALFORMED_REQUEST")
	h.expect(len(h.items(h.request(http.MethodGet, base, projadmin, nil, nil))) == 0, "a fresh Project has no subscription")

	// Creation by a Project administrator.
	h.want(h.request(http.MethodPost, base, projadmin, rawBody, nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodPost, base, editor, rawBody, map[string]string{"Idempotency-Key": "wh-proj-create-editor-1"}), 403, "FORBIDDEN")
	h.want(h.request(http.MethodPost, base, member, rawBody, map[string]string{"Idempotency-Key": "wh-proj-create-member-1"}), 404, "NOT_FOUND")
	created := h.request(http.MethodPost, base, projadmin, rawBody, map[string]string{"Idempotency-Key": "wh-proj-create-raw-001"})
	h.want(created, 201, "")
	subscription := created.body["subscription"].(map[string]any)
	rawID := subscription["subscriptionId"].(string)
	rawVersion := subscription["metadataVersion"].(string)
	h.expect(created.body["secret"] == secret && subscription["projectId"] == "wh_proj1" && subscription["organizationId"] == "wh_org1",
		"a Project subscription names its Project: %s", created.raw)
	h.expect(created.etag == `"`+rawVersion+`"` && subscription["secretPrefix"] == "projec" && subscription["hasSecret"] == true, "created subscription: %s", created.raw)
	h.expect(subscription["eventFilters"].(map[string]any)["raw"] == true &&
		len(subscription["eventFilters"].(map[string]any)["business"].([]any)) == 0, "stored filters: %s", created.raw)
	encrypted := h.scalar(`SELECT secret_encrypted FROM webhook_subscriptions WHERE id=$1 AND project_id='wh_proj1'`, rawID)
	h.expect(strings.HasPrefix(encrypted, "v1.") && !strings.Contains(encrypted, secret), "only ciphertext is stored: %q", encrypted)
	h.wantScalar(coreLedgerRow, "true|core.change.v1|"+rawID+"|core.change.v1|1|wh_proj1|"+projadmin+"|notification-subscription-create|created|webhook_subscription|"+rawID+"||true|true|true", "a Project-scoped change is a pre-processed core.change.v1 row paired with core_change_audit", "wh_proj1", "notification-subscription-create", rawID, rawVersion)
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1`, "0", "creation enqueues nothing", rawID)

	// Idempotent replay; the ledger records the change once.
	replayed := h.request(http.MethodPost, base, projadmin, rawBody, map[string]string{"Idempotency-Key": "wh-proj-create-raw-001"})
	h.want(replayed, 201, "")
	h.expect(replayed.body["subscription"].(map[string]any)["subscriptionId"] == rawID && replayed.body["secret"] == secret,
		"an identical replay answers the original creation: %s", replayed.raw)
	h.wantScalar(notificationLedgerRows, "1", "a replay is not a new change")
	rawBody["enabled"] = false
	h.want(h.request(http.MethodPost, base, projadmin, rawBody, map[string]string{"Idempotency-Key": "wh-proj-create-raw-001"}), 409, "IDEMPOTENCY_KEY_REUSED")
	delete(rawBody, "enabled")

	// Scope isolation: a subscription is readable only through its own scope.
	orgLevel := h.scalar(`SELECT id::text FROM webhook_subscriptions WHERE organization_id='wh_org1' AND project_id IS NULL`)
	h.want(h.request(http.MethodGet, "/organizations/wh_org1/webhook-subscriptions/"+rawID, admin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"/"+orgLevel, projadmin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"/"+orgLevel, admin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"/whs_missing", projadmin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"/"+rawID, member, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"/"+rawID, foreign, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, base+"/"+rawID, viewer, nil, nil), 403, "FORBIDDEN")
	read := h.request(http.MethodGet, base+"/"+rawID, projadmin, nil, nil)
	h.want(read, 200, "")
	h.expect(read.etag == created.etag && read.body["projectId"] == "wh_proj1" && read.body["secretPrefix"] == "projec", "read masks the secret: %s", read.raw)
	if _, leaked := read.body["secret"]; leaked {
		h.t.Fatalf("no read returns the secret: %s", read.raw)
	}

	// An archived Project keeps its history readable and freezes every write.
	archived := "/projects/wh_proj_arch"
	h.want(h.request(http.MethodGet, archived+"/webhook-subscriptions", projadmin, nil, nil), 200, "")
	h.want(h.request(http.MethodGet, archived+"/webhook-deliveries", projadmin, nil, nil), 200, "")
	h.want(h.request(http.MethodPost, archived+"/webhook-subscriptions", admin, teamBody, map[string]string{"Idempotency-Key": "wh-arch-create-001"}), 409, "ARCHIVED")
	h.want(h.request(http.MethodGet, archived+"/webhook-subscriptions/"+rawID, projadmin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodPatch, archived+"/webhook-subscriptions/"+rawID, projadmin, map[string]any{"name": "x"},
		map[string]string{"If-Match": read.etag}), 409, "ARCHIVED")
	h.want(h.request(http.MethodDelete, archived+"/webhook-subscriptions/"+rawID, projadmin, nil, nil), 409, "ARCHIVED")
	h.want(h.request(http.MethodPost, archived+"/webhook-subscriptions/"+rawID+"/secret-rotations", projadmin, nil, nil), 409, "ARCHIVED")
	h.want(h.request(http.MethodPost, archived+"/webhook-subscriptions/"+rawID+"/tests", projadmin, nil, nil), 409, "ARCHIVED")

	// Update: precondition, immutable members, endpoint replacement.
	h.want(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"name": "x"}, nil), 428, "PRECONDITION_REQUIRED")
	h.want(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"name": "x"}, map[string]string{"If-Match": "*"}), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"name": "x"}, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"channel": "slack"}, map[string]string{"If-Match": read.etag}), "")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"secret": "another-secret-value-01"}, map[string]string{"If-Match": read.etag}), "")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"targetUrl": "http://10.0.0.1/hook"}, map[string]string{"If-Match": read.etag}), "/targetUrl")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"recipients": []string{"ops@example.test"}}, map[string]string{"If-Match": read.etag}), "/recipients")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"eventFilters": map[string]any{"business": []string{"unknown.kind"}, "raw": true}},
		map[string]string{"If-Match": read.etag}), "/eventFilters")
	updated := h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{
		"name": "Raw mirror renamed", "targetUrl": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc123",
	}, map[string]string{"If-Match": read.etag})
	h.want(updated, 200, "")
	updatedVersion := updated.body["metadataVersion"].(string)
	h.expect(updatedVersion != rawVersion && updated.etag == `"`+updatedVersion+`"` && updated.body["name"] == "Raw mirror renamed" &&
		updated.body["targetUrl"] == "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc123", "updated: %s", updated.raw)
	h.wantScalar(`SELECT channel FROM webhook_subscriptions WHERE id=$1`, "webhook", "the endpoint of the current channel is replaced, not the channel", rawID)
	h.wantScalar(coreLedgerRow, "true|core.change.v1|"+rawID+"|core.change.v1|1|wh_proj1|"+projadmin+"|notification-subscription-update|updated|webhook_subscription|"+rawID+"||true|true|true", "an update is audited with the new metadata version", "wh_proj1", "notification-subscription-update", rawID, updatedVersion)
	updateRows := `SELECT count(*)::text FROM outbox_events WHERE project_id='wh_proj1' AND payload->>'operation'='notification-subscription-update'`
	// A no-op keeps the ETag, the metadata version and the audit ledger; an
	// empty object is below the contract's minProperties and stays 422.
	noOp := h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{"name": "Raw mirror renamed"}, map[string]string{"If-Match": updated.etag})
	h.want(noOp, 200, "")
	h.expect(noOp.etag == updated.etag, "a no-op keeps the ETag: %s", noOp.raw)
	h.wantScalar(updateRows, "1", "a no-op writes no ledger row")
	h.wantPointer(h.request(http.MethodPatch, base+"/"+rawID, projadmin, map[string]any{}, map[string]string{"If-Match": updated.etag}), "")
	h.wantScalar(updateRows, "1", "a rejected patch writes no ledger row")

	// An Organization administrator who is not a Project member manages Project
	// subscriptions; one idempotency key stays one intent across scopes.
	createdByAdmin := h.request(http.MethodPost, base, admin, teamBody, map[string]string{"Idempotency-Key": "wh-proj-create-admin-001"})
	h.want(createdByAdmin, 201, "")
	teamID := createdByAdmin.body["subscription"].(map[string]any)["subscriptionId"].(string)
	teamVersion := createdByAdmin.body["subscription"].(map[string]any)["metadataVersion"].(string)
	h.expect(createdByAdmin.body["secret"] == nil, "a wecom subscription stores no secret: %s", createdByAdmin.raw)
	h.wantScalar(coreLedgerRow, "true|core.change.v1|"+teamID+"|core.change.v1|1|wh_proj1|"+admin+"|notification-subscription-create|created|webhook_subscription|"+teamID+"||true|true|true", "an Organization administrator's change is attributed to them", "wh_proj1", "notification-subscription-create", teamID, teamVersion)
	h.want(h.request(http.MethodPost, "/organizations/wh_org1/webhook-subscriptions", admin, teamBody,
		map[string]string{"Idempotency-Key": "wh-proj-create-admin-001"}), 409, "IDEMPOTENCY_KEY_REUSED")

	// Secret rotation.
	h.want(h.requestRaw(http.MethodPost, base+"/"+rawID+"/secret-rotations", projadmin, []byte(`{"x":1}`), nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodPost, base+"/"+rawID+"/secret-rotations", viewer, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodPost, base+"/"+rawID+"/secret-rotations", foreign, nil, nil), 404, "NOT_FOUND")
	rotated := h.request(http.MethodPost, base+"/"+rawID+"/secret-rotations", projadmin, nil, nil)
	h.want(rotated, 200, "")
	newSecret := rotated.body["secret"].(string)
	rotatedVersion := rotated.body["metadataVersion"].(string)
	h.expect(newSecret != secret && len(newSecret) >= 32 && rotated.body["secretPrefix"] == newSecret[:6] &&
		rotated.body["subscriptionId"] == rawID && rotated.etag == `"`+rotatedVersion+`"`, "rotation: %s", rotated.raw)
	sealed := h.scalar(`SELECT secret_encrypted FROM webhook_subscriptions WHERE id=$1`, rawID)
	opened, err := ai.OpenSecretWithAAD(h.key, sealed, ai.NotificationSecretAAD)
	h.expect(err == nil && opened == newSecret && sealed != encrypted, "rotation stores the new secret as ciphertext: %v", err)
	h.wantScalar(coreLedgerRow, "true|core.change.v1|"+rawID+"|core.change.v1|1|wh_proj1|"+projadmin+"|notification-subscription-rotate|updated|webhook_subscription|"+rawID+"||true|true|true", "a rotation is audited without the secret", "wh_proj1", "notification-subscription-rotate", rawID, rotatedVersion)
	// An IM channel may start without a signing secret; rotating brings one into place.
	teamRotated := h.request(http.MethodPost, base+"/"+teamID+"/secret-rotations", admin, nil, nil)
	h.want(teamRotated, 200, "")
	teamSecret := teamRotated.body["secret"].(string)
	teamVersion = teamRotated.body["metadataVersion"].(string)
	h.expect(len(teamSecret) >= 32 && teamRotated.body["secretPrefix"] == teamSecret[:6] && teamRotated.body["subscriptionId"] == teamID,
		"an IM channel rotates a secret in: %s", teamRotated.raw)
	h.wantScalar(`SELECT (secret_encrypted IS NOT NULL)::text FROM webhook_subscriptions WHERE id=$1`, "true", "the rotated IM secret is stored", teamID)

	// Test delivery: one synthetic row bound to the Project, audited with the
	// delivery identity as relatedId.
	h.want(h.requestRaw(http.MethodPost, base+"/"+rawID+"/tests", projadmin, []byte(`{"x":1}`), nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodPost, base+"/"+rawID+"/tests", editor, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodPost, base+"/"+rawID+"/tests", member, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodPost, base+"/whs_missing/tests", projadmin, nil, nil), 404, "NOT_FOUND")
	tested := h.request(http.MethodPost, base+"/"+rawID+"/tests", projadmin, nil, nil)
	h.want(tested, 202, "")
	deliveryID := tested.body["deliveryId"].(string)
	h.wantScalar(`SELECT state||'|'||attempts||'|'||max_attempts||'|'||is_test::text||'|'||event_kind||'|'||project_id::text||'|'||COALESCE(event_id::text,'')||'|'||triggered_by_user_id::text
		FROM webhook_deliveries WHERE id=$1`, "pending|0|1|true|subscription.test|wh_proj1||"+projadmin, "synthetic delivery row", deliveryID)
	h.wantScalar(`SELECT (payload->>'kind')||'|'||(payload->>'organizationId')||'|'||(payload->>'projectId')||'|'||(payload->'target'->>'kind')||'|'||(payload->'target'->>'id')
		||'|'||(payload->'actor'->>'userId')||'|'||(payload->'actor'->>'displayName')||'|'||(payload->>'title')||'|'||(payload->>'summary')||'|'||(payload->>'deepLink')
		FROM webhook_deliveries WHERE id=$1`, "subscription.test|wh_org1|wh_proj1|subscription|"+rawID+"|"+projadmin+"|Project Admin|Raw mirror renamed|Project Admin 触发了一条测试通知：Raw mirror renamed|/projects/wh_proj1/notifications",
		"synthetic event envelope", deliveryID)
	h.expect(!strings.Contains(h.scalar(`SELECT payload::text FROM webhook_deliveries WHERE id=$1`, deliveryID), newSecret), "the payload never carries the secret")
	h.wantScalar(coreLedgerRow, "true|core.change.v1|"+rawID+"|core.change.v1|1|wh_proj1|"+projadmin+"|notification-subscription-test|created|webhook_subscription|"+rawID+"|"+deliveryID+"|true|true|true", "a test delivery is audited against its subscription and the delivery identity", "wh_proj1", "notification-subscription-test", rawID, rotatedVersion)

	// The email channel of a Project uses the Organization's SMTP settings,
	// which organizationScope() left disabled.
	h.wantPointer(h.request(http.MethodPost, base, projadmin, map[string]any{"name": "Project mail", "channel": "smtp", "recipients": []string{"qa@example.test"}},
		map[string]string{"Idempotency-Key": "wh-proj-create-mail-001"}), "/smtp")
	mail := h.request(http.MethodPost, base, projadmin, map[string]any{"name": "Project mail", "channel": "smtp", "recipients": []string{"qa@example.test"}, "enabled": false},
		map[string]string{"Idempotency-Key": "wh-proj-create-mail-001"})
	h.want(mail, 201, "")
	mailSubscription := mail.body["subscription"].(map[string]any)
	mailID := mailSubscription["subscriptionId"].(string)
	h.expect(mailSubscription["projectId"] == "wh_proj1" && mailSubscription["enabled"] == false && mailSubscription["targetUrl"] == nil &&
		len(mailSubscription["recipients"].([]any)) == 1, "a disabled email subscription needs no SMTP settings: %s", mail.raw)
	h.wantPointer(h.request(http.MethodPatch, base+"/"+mailID, projadmin, map[string]any{"enabled": true}, map[string]string{"If-Match": mail.etag}), "/smtp")
	h.want(h.request(http.MethodPut, "/organizations/wh_org1/notification-smtp-settings", admin, map[string]any{
		"host": "smtp.example.test", "port": 587, "fromAddress": "notify@example.test", "security": "starttls", "enabled": true,
	}, nil), 200, "")
	mailVersion := h.request(http.MethodPatch, base+"/"+mailID, projadmin, map[string]any{"enabled": true}, map[string]string{"If-Match": mail.etag})
	h.want(mailVersion, 200, "")
	mailTest := h.request(http.MethodPost, base+"/"+mailID+"/tests", admin, nil, nil)
	h.want(mailTest, 202, "")
	mailDeliveryID := mailTest.body["deliveryId"].(string)

	// Delivery records of the Project: its own subscriptions only, newest first.
	records := "/projects/wh_proj1/webhook-deliveries"
	h.want(h.request(http.MethodGet, records, editor, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodGet, records, member, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodGet, records+"?state=unknown", projadmin, nil, nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodGet, records+"?subscriptionId=not%20an%20id", projadmin, nil, nil), 400, "MALFORMED_REQUEST")
	h.want(h.request(http.MethodGet, records+"?unexpected=1", projadmin, nil, nil), 400, "MALFORMED_REQUEST")
	list := h.items(h.request(http.MethodGet, records, projadmin, nil, nil))
	h.expect(len(list) == 2 && list[0]["deliveryId"] == mailDeliveryID && list[1]["deliveryId"] == deliveryID, "Project records, newest first")
	for _, item := range list {
		h.expect(item["projectId"] == "wh_proj1" && item["organizationId"] == "wh_org1", "a Project record names its Project: %v", item)
	}
	h.expect(len(h.items(h.request(http.MethodGet, records+"?channel=webhook", projadmin, nil, nil))) == 1, "channel filter")
	h.expect(len(h.items(h.request(http.MethodGet, records+"?subscriptionId="+orgLevel, projadmin, nil, nil))) == 0,
		"an Organization-scoped subscription never appears in a Project list")
	h.expect(len(h.items(h.request(http.MethodGet, records+"?subscriptionId="+mailID+"&state=pending", projadmin, nil, nil))) == 1, "combined filters")
	h.expect(len(h.items(h.request(http.MethodGet, records+"?subscriptionId="+mailID+"&state=dead", projadmin, nil, nil))) == 0, "combined filters exclude")
	page := h.request(http.MethodGet, records+"?limit=1", projadmin, nil, nil)
	cursor, _ := page.body["nextCursor"].(string)
	h.expect(len(h.items(page)) == 1 && cursor != "", "records first page: %s", page.raw)
	h.want(h.request(http.MethodGet, records+"?limit=2&cursor="+cursor, projadmin, nil, nil), 400, "INVALID_CURSOR")
	h.want(h.request(http.MethodGet, records+"?state=dead&limit=1&cursor="+cursor, projadmin, nil, nil), 400, "INVALID_CURSOR")
	h.want(h.request(http.MethodGet, records+"?limit=1&cursor="+cursor, admin, nil, nil), 400, "INVALID_CURSOR")
	recordsRest := h.items(h.request(http.MethodGet, records+"?limit=1&cursor="+cursor, projadmin, nil, nil))
	h.expect(len(recordsRest) == 1 && recordsRest[0]["deliveryId"] == deliveryID, "records second page")
	adminCursor, _ := h.request(http.MethodGet, records+"?limit=1", admin, nil, nil).body["nextCursor"].(string)
	h.want(h.request(http.MethodGet, "/organizations/wh_org1/webhook-deliveries?limit=1&cursor="+adminCursor, admin, nil, nil), 400, "INVALID_CURSOR")

	// Subscription list: bound to the Project, cursor bound to scope, principal and limit.
	subscriptions := h.items(h.request(http.MethodGet, base, projadmin, nil, nil))
	h.expect(len(subscriptions) == 3, "three Project subscriptions: %d", len(subscriptions))
	h.expect(subscriptions[0]["subscriptionId"].(string) < subscriptions[1]["subscriptionId"].(string) &&
		subscriptions[1]["subscriptionId"].(string) < subscriptions[2]["subscriptionId"].(string), "ordered by subscription id")
	for _, item := range subscriptions {
		h.expect(item["projectId"] == "wh_proj1", "only this Project's subscriptions: %v", item)
	}
	first := h.request(http.MethodGet, base+"?limit=1", admin, nil, nil)
	subscriptionCursor, _ := first.body["nextCursor"].(string)
	h.expect(len(h.items(first)) == 1 && subscriptionCursor != "" && h.items(first)[0]["subscriptionId"] == subscriptions[0]["subscriptionId"], "subscription first page")
	h.want(h.request(http.MethodGet, base+"?limit=2&cursor="+subscriptionCursor, admin, nil, nil), 400, "INVALID_CURSOR")
	h.want(h.request(http.MethodGet, base+"?limit=1&cursor="+subscriptionCursor, projadmin, nil, nil), 400, "INVALID_CURSOR")
	h.want(h.request(http.MethodGet, "/organizations/wh_org1/webhook-subscriptions?limit=1&cursor="+subscriptionCursor, admin, nil, nil), 400, "INVALID_CURSOR")
	rest := h.items(h.request(http.MethodGet, base+"?limit=1&cursor="+subscriptionCursor, admin, nil, nil))
	h.expect(len(rest) == 1 && rest[0]["subscriptionId"] == subscriptions[1]["subscriptionId"], "subscription second page")

	// Channels that never carry a signing secret refuse to rotate one.
	slack := h.request(http.MethodPost, base, projadmin, map[string]any{"name": "Slack hook", "channel": "slack", "targetUrl": "https://hooks.slack.com/services/T000/B000/XXXX"},
		map[string]string{"Idempotency-Key": "wh-proj-create-slack-001"})
	h.want(slack, 201, "")
	h.expect(slack.body["secret"] == nil, "slack stores no secret: %s", slack.raw)
	h.wantPointer(h.request(http.MethodPost, base+"/"+slack.body["subscription"].(map[string]any)["subscriptionId"].(string)+"/secret-rotations", projadmin, nil, nil), "/channel")

	// Ledger invariants after every kind of Project-scoped change.
	h.wantScalar(notificationLedgerRows, "10", "ten Project notification changes are in the ledger")
	h.wantScalar(notificationLedgerAudits, "10", "each Project notification change has one audit row")
	h.wantScalar(notificationLedgerPairs, "10", "each audit row repeats its envelope")
	h.expect(h.scalar(`SELECT bool_and(NOT (payload::text ~ 'hooks.example|signing-secret|example.test|qyapi.weixin'))::text
		FROM outbox_events WHERE project_id='wh_proj1' AND payload->>'operation' LIKE 'notification-%'`) == "true", "no ledger envelope carries an endpoint, a recipient or a secret")
	h.wantScalar(auditRowsDelivered, "0", "an audit-only ledger row is never fanned out, even to a raw mirror")
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1`, "1", "the raw mirror only holds its own test row", rawID)

	// Control: an ordinary core.change.v1 row of the same Project does reach the
	// raw mirror, so the zero above is the processed_at guard and not a dead
	// fan-out trigger.
	h.want(h.request(http.MethodPost, "/projects/wh_proj1/spaces", projadmin, map[string]any{"name": "Control Space"},
		map[string]string{"Idempotency-Key": "wh-proj-space-create-01"}), 201, "")
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries d JOIN outbox_events e ON e.id=d.event_id
		WHERE d.subscription_id=$1 AND e.processed_at IS NULL AND e.event_type='core.change.v1'`, "1", "a raw mirror receives an ordinary core.change.v1 row", rawID)
	h.wantScalar(auditRowsDelivered, "0", "the control row leaves the audit rows undelivered")

	// Deletion removes the subscription, its queued deliveries and its creation
	// intent; the immutable ledger keeps every row.
	h.want(h.request(http.MethodDelete, base+"/"+teamID, viewer, nil, nil), 403, "FORBIDDEN")
	h.want(h.request(http.MethodDelete, base+"/"+teamID, foreign, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodDelete, base+"/whs_missing", projadmin, nil, nil), 404, "NOT_FOUND")
	h.want(h.request(http.MethodDelete, base+"/"+teamID, projadmin, nil, nil), 204, "")
	h.want(h.request(http.MethodGet, base+"/"+teamID, projadmin, nil, nil), 404, "NOT_FOUND")
	h.wantScalar(coreLedgerRow, "true|core.change.v1|"+teamID+"|core.change.v1|1|wh_proj1|"+projadmin+"|notification-subscription-delete|deleted|webhook_subscription|"+teamID+"||true|true|true", "the ledger outlives the subscription it describes", "wh_proj1", "notification-subscription-delete", teamID, teamVersion)
	h.wantScalar(`SELECT count(*)::text FROM webhook_subscription_create_requests WHERE subscription_id=$1`, "0", "the creation intent follows the subscription", teamID)
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1`, "2", "one test row and one control row are queued for the raw mirror", rawID)
	h.want(h.request(http.MethodDelete, base+"/"+rawID, admin, nil, nil), 204, "")
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1`, "0", "queued deliveries follow the subscription", rawID)
	h.wantScalar(notificationLedgerRows, "12", "both deletions are in the ledger")
	h.wantScalar(notificationLedgerPairs, "12", "both deletions are paired with an audit row")
	fresh := h.request(http.MethodPost, base, projadmin, rawBody, map[string]string{"Idempotency-Key": "wh-proj-create-raw-001"})
	h.want(fresh, 201, "")
	h.expect(fresh.body["subscription"].(map[string]any)["subscriptionId"] != rawID, "a replay after the delete is a fresh request: %s", fresh.raw)

	// Exercise the three project-scoped observability operations on the primary
	// integration database so core-integration.mjs validates all 121/121 live
	// core.change.v1 operations against api/events/change.schema.json with zero exemptions.
	freshSubID := fresh.body["subscription"].(map[string]any)["subscriptionId"].(string)
	h.want(h.request(http.MethodGet, "/projects/wh_proj1/audit-logs/export?format=json", projadmin, nil, nil), 200, "")
	h.exec(`INSERT INTO webhook_deliveries
		(id,subscription_id,organization_id,project_id,event_id,event_type,event_kind,payload,state,attempts,max_attempts,
		 available_at,last_attempt_at,completed_at,response_status,error_code,error_message,duration_ms,is_test,created_at)
		VALUES
		('whd_proj_ops_replay_1',$1,'wh_org1','wh_proj1',NULL,'core.change.v1',NULL,'{}'::jsonb,'dead',8,8,
		 clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '5 minutes'),
		('whd_proj_ops_replay_2',$1,'wh_org1','wh_proj1',NULL,'core.change.v1',NULL,'{}'::jsonb,'dead',8,8,
		 clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '4 minutes')`,
		freshSubID)
	h.want(h.request(http.MethodPost, "/projects/wh_proj1/webhook-deliveries/whd_proj_ops_replay_1/replay", projadmin, nil,
		map[string]string{"Idempotency-Key": "wh-proj-ops-replay-single-01"}), 200, "")
	h.want(h.request(http.MethodPost, "/projects/wh_proj1/webhook-deliveries/bulk-replay", projadmin,
		map[string]any{"deliveryIds": []string{"whd_proj_ops_replay_2"}},
		map[string]string{"Idempotency-Key": "wh-proj-ops-replay-bulk-0001"}), 200, "")
	h.wantScalar(auditRowsDelivered, "0", "project ops audit rows are never fanned out")
}

// wantScalar compares one database scalar with its expected value and reports
// both on a mismatch.
func (h *webhookHarness) wantScalar(sql, want, label string, args ...any) {
	h.t.Helper()
	if got := h.scalar(sql, args...); got != want {
		h.t.Fatalf("%s:\n want %q\n  got %q", label, want, got)
	}
}
