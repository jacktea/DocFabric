package server

import (
	"fmt"
	"net/http"
	"os"
	"strconv"
	"testing"
)

// emittedEventRow reduces one notification.event.v1 envelope of the emission
// fixture to comparable text: the payload fields in envelope order, then the
// envelope columns every payload must repeat and the fact that no Worker has
// processed the row.
const emittedEventRow = `SELECT (e.payload->>'kind') || '|' || (e.payload->'target'->>'kind') || '|' || e.aggregate_id::text
 || '|' || COALESCE(e.payload->'target'->>'locale', '') || '|' || COALESCE(e.payload->'target'->>'revision', '')
 || '|' || (e.payload->'actor'->>'userId') || '|' || (e.payload->'actor'->>'displayName')
 || '|' || (e.payload->>'projectId') || '|' || (e.payload->>'organizationId')
 || '|' || (e.payload->>'title') || '|' || (e.payload->>'summary') || '|' || (e.payload->>'deepLink')
 || '|' || (e.project_id::text = e.payload->>'projectId')::text
 || '|' || (to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') = e.payload->>'occurredAt')::text
 || '|' || (e.processed_at IS NULL)::text
FROM outbox_events e
WHERE e.event_type='notification.event.v1' AND e.project_id='wh_emproj' AND e.aggregate_id=$1 AND e.payload->>'kind'=$2
ORDER BY e.occurred_at, e.id LIMIT 1 OFFSET $3`

// emittedKinds lists the business kinds emitted for one aggregate, oldest first.
func (h *webhookHarness) emittedKinds(targetID string) string {
	return h.scalar(`SELECT COALESCE(string_agg(e.payload->>'kind', ',' ORDER BY e.occurred_at, e.id), '')
FROM outbox_events e
WHERE e.event_type='notification.event.v1' AND e.project_id='wh_emproj' AND e.aggregate_id=$1`, targetID)
}

// wantValue compares one already-read scalar and names both sides on failure.
func (h *webhookHarness) wantValue(got, want, label string) {
	h.t.Helper()
	if got != want {
		h.t.Fatalf("%s:\n want %q\n  got %q", label, want, got)
	}
}

// TestWebhooksEmissionIntegration covers the business notification emitters
// that run inside Core's own transaction (P3-T065, ADR-071 D3): the editorial
// decision trigger for Documents and FAQs, the mention trigger with its "only
// newly inserted mention rows" rule, and the fan-out of business kinds and of
// raw core.change.v1 events to exactly the subscriptions that asked for them.
// The Worker emitters (build failure, expiry scan) are covered by the Worker
// database suites and activation by the publication activation suite.
func TestWebhooksEmissionIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for disposable PostgreSQL and HTTP")
	}
	const (
		editor, admin, orgAdmin = "wh_editor", "wh_projadmin", "wh_admin"
		viewer, other           = "wh_viewer", "wh_admin2"
	)
	// The suite keeps its own Organization and Project so the subscription
	// suites can still start from their untouched scopes; the accounts are the
	// ones newWebhookHarness seeds.
	h := newWebhookHarness(t)
	h.exec(`INSERT INTO organizations(id, name) VALUES ('wh_emorg', 'Emission Org');
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('wh_emorg', 'wh_admin', 'administrator'), ('wh_emorg', 'wh_editor', 'editor'),
			('wh_emorg', 'wh_projadmin', 'viewer'), ('wh_emorg', 'wh_viewer', 'viewer'), ('wh_emorg', 'wh_admin2', 'viewer');
		INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES ('wh_emproj', 'wh_emorg', 'Emission Project', 'en-US', 'whemp0');
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('wh_emproj', 'wh_admin', 'administrator'), ('wh_emproj', 'wh_projadmin', 'administrator'),
			('wh_emproj', 'wh_editor', 'editor'), ('wh_emproj', 'wh_viewer', 'viewer'), ('wh_emproj', 'wh_admin2', 'viewer');
		INSERT INTO spaces(id, project_id, name, metadata_version, slug) VALUES ('wh_em_space', 'wh_emproj', 'Emission Space', 'whem0', 'wh-emission-space')`)

	// Four subscriptions with disjoint interests. `other` is mentioned below
	// and therefore needs to read the Document. A Project administrator owns
	// the Project-scoped ones and an Organization administrator the other.
	create := func(owner, path, name, key string, raw bool, kinds ...string) string {
		body := map[string]any{"name": name, "channel": "webhook", "targetUrl": "https://hooks.example.test/emission",
			"secret": "emission-signing-secret-001", "eventFilters": map[string]any{"business": append([]string{}, kinds...), "raw": raw}}
		created := h.request(http.MethodPost, path, owner, body, map[string]string{"Idempotency-Key": key})
		h.want(created, 201, "")
		return created.body["subscription"].(map[string]any)["subscriptionId"].(string)
	}
	projectBase := "/projects/wh_emproj/webhook-subscriptions"
	business := create(admin, projectBase, "Editorial", "wh-em-create-business-01", false,
		"revision.submitted", "revision.approved", "annotation.mentioned")
	raw := create(admin, projectBase, "Raw mirror", "wh-em-create-raw-0000001", true)
	unrelated := create(admin, projectBase, "Expiry only", "wh-em-create-expiry-0001", false, "document.expiring")
	organization := create(orgAdmin, "/organizations/wh_emorg/webhook-subscriptions", "Returns", "wh-em-create-org-0000001", false, "revision.returned")
	delivered := func(subscriptionID string) string {
		return h.scalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1 AND NOT is_test`, subscriptionID)
	}
	rawEvents := `SELECT count(*)::text FROM outbox_events WHERE project_id='wh_emproj' AND event_type='core.change.v1' AND processed_at IS NULL`
	rawBefore := h.scalar(rawEvents)
	const envelopeTail = "|true|true|true"

	// Editorial decisions through the real API: submit, return, submit again,
	// approve. Freezing a revision is not a review action and emits nothing.
	kdoc := map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
		map[string]any{"type": "paragraph", "id": "em1", "content": []any{map[string]any{"type": "text", "text": "Body sentinel text"}}}}}
	createdDoc := h.request(http.MethodPost, "/spaces/wh_em_space/documents", editor, map[string]any{
		"locale": "en-US", "title": "Emission Doc", "audience": "Public", "body": kdoc}, map[string]string{"Idempotency-Key": "wh-em-create-doc-000001"})
	h.want(createdDoc, 201, "")
	docID := createdDoc.body["documentId"].(string)
	docBase := "/documents/" + docID
	draft := h.request(http.MethodGet, docBase+"/draft?locale=en-US", editor, nil, nil)
	h.want(draft, 200, "")
	h.want(h.request(http.MethodPost, docBase+"/revisions?locale=en-US", editor, map[string]any{
		"expectedWorkingCopyVersion": draft.body["workingCopyVersion"], "expectedApprovedRevision": draft.body["approvedRevision"]},
		map[string]string{"Idempotency-Key": "wh-em-freeze-00000001"}), 201, "")
	h.wantValue(h.emittedKinds(docID), "", "freezing a revision is not a review action")
	action := 0
	act := func(user, name string, revision any, reason string) {
		h.t.Helper()
		action++
		state := h.request(http.MethodGet, docBase+"/editorial?locale=en-US", user, nil, nil)
		h.want(state, 200, "")
		body := map[string]any{"action": name, "revision": revision, "expectedApprovedRevision": state.body["approvedRevision"]}
		if reason != "" {
			body["reason"] = reason
		}
		h.want(h.request(http.MethodPost, docBase+"/editorial?locale=en-US", user, body,
			map[string]string{"If-Match": state.etag, "Idempotency-Key": fmt.Sprintf("wh-em-action-%04d", action)}), 200, "")
	}
	act(editor, "submit", 1, "")
	h.wantValue(h.emittedKinds(docID), "revision.submitted", "a submission emits once")
	act(admin, "return", 1, "The introduction needs an example")
	h.wantValue(h.emittedKinds(docID), "revision.submitted,revision.returned", "a return emits once")
	act(editor, "submit", 1, "")
	act(admin, "approve", 1, "")
	h.wantValue(h.emittedKinds(docID), "revision.submitted,revision.returned,revision.submitted,revision.approved", "the document decision chain")
	review := "/projects/wh_emproj/spaces/wh_em_space/docs/" + docID + "/review?locale=en-US"
	decision := "|document|" + docID + "|en-US|1|"
	submitted := "revision.submitted" + decision + editor + "|Project Editor|wh_emproj|wh_emorg|Emission Doc|Project Editor 提交审阅：Emission Doc|" + review + envelopeTail
	for _, entry := range []struct {
		kind   string
		offset int
		want   string
	}{
		// Both submissions carry the same envelope; the resubmission is a new
		// event for the same revision, not a replay of the first one.
		{"revision.submitted", 0, submitted},
		{"revision.submitted", 1, submitted},
		{"revision.returned", 0, "revision.returned" + decision + admin + "|Project Admin|wh_emproj|wh_emorg|Emission Doc|Project Admin 退回修订：Emission Doc|" + review + envelopeTail},
		{"revision.approved", 0, "revision.approved" + decision + admin + "|Project Admin|wh_emproj|wh_emorg|Emission Doc|Project Admin 批准修订：Emission Doc|" + review + envelopeTail},
	} {
		h.wantScalar(emittedEventRow, entry.want, "document "+entry.kind, docID, entry.kind, entry.offset)
	}
	// The return reason is review text and never reaches an envelope.
	h.wantScalar(`SELECT count(*)::text FROM outbox_events WHERE event_type='notification.event.v1' AND aggregate_id=$1 AND payload::text LIKE '%needs an example%'`, "0", "no review reason in envelopes", docID)

	// FAQ decisions map the same way; an archive decision emits nothing. The
	// rows are written directly because the trigger under test is the mapping
	// from a decision row, and the API path to such rows is exercised above.
	h.exec(`INSERT INTO faqs(id, project_id, metadata_version) VALUES ('wh_em_faq', 'wh_emproj', 'whemf0');
		INSERT INTO faq_variants(faq_id, locale) VALUES ('wh_em_faq', 'en-US');
		INSERT INTO faq_revisions(faq_id, locale, revision_no, source_working_copy_version, question, audience, answer)
		VALUES ('wh_em_faq', 'en-US', 1, 'whemfwc0', 'How to emit?', 'Customer', '{}');
		INSERT INTO faq_working_copies(faq_id, locale, version, question, audience, answer)
		VALUES ('wh_em_faq', 'en-US', 'whemfwc0', 'How to emit?', 'Customer', '{}');
		INSERT INTO faq_editorial_decisions(id, faq_id, locale, sequence_no, action, revision_no, actor_id, reason) VALUES
			('whed_faq_1', 'wh_em_faq', 'en-US', 1, 'submit', 1, 'wh_editor', NULL),
			('whed_faq_2', 'wh_em_faq', 'en-US', 2, 'return', 1, 'wh_projadmin', 'Unclear'),
			('whed_faq_3', 'wh_em_faq', 'en-US', 3, 'submit', 1, 'wh_editor', NULL),
			('whed_faq_4', 'wh_em_faq', 'en-US', 4, 'approve', 1, 'wh_projadmin', NULL),
			('whed_faq_5', 'wh_em_faq', 'en-US', 5, 'archive', NULL, 'wh_editor', NULL)`)
	h.wantValue(h.emittedKinds("wh_em_faq"), "revision.submitted,revision.returned,revision.submitted,revision.approved", "the FAQ decision chain; archive emits nothing")
	h.wantScalar(emittedEventRow,
		"revision.submitted|faq|wh_em_faq|en-US|1|"+editor+"|Project Editor|wh_emproj|wh_emorg|How to emit?|Project Editor 提交审阅：How to emit?|/projects/wh_emproj/faq?faqId=wh_em_faq&locale=en-US"+envelopeTail,
		"a FAQ decision links to the FAQ editor, not to the Document deep link", "wh_em_faq", "revision.submitted", 0)

	// Mentions: every newly inserted mention row emits once for the comment
	// author. Editing a comment keeps the mentions that stay, so they emit
	// nothing again; only a mention that is new to the comment emits.
	mentions := `SELECT count(*)::text FROM outbox_events WHERE event_type='notification.event.v1' AND aggregate_id=$1 AND payload->>'kind'='annotation.mentioned'`
	thread := h.request(http.MethodPost, docBase+"/annotation-threads", editor, map[string]any{
		"locale": "en-US", "anchor": map[string]any{"kind": "block", "blockId": "em1", "blockType": "paragraph", "excerpt": "Body sentinel text"},
		"body":             "Mention sentinel body",
		"mentionedUserIds": []string{viewer, other}}, map[string]string{"Idempotency-Key": "wh-em-thread-00000001"})
	h.want(thread, 201, "")
	h.wantScalar(mentions, "2", "one event per mentioned person", docID)
	reply := h.request(http.MethodPost, docBase+"/annotation-threads/"+thread.body["threadId"].(string)+"/comments", editor,
		map[string]any{"body": "Second mention", "mentionedUserIds": []string{viewer, other}}, map[string]string{"Idempotency-Key": "wh-em-reply-000000001"})
	h.want(reply, 201, "")
	h.wantScalar(mentions, "4", "a reply mentioning two people emits twice", docID)
	etag := reply.etag
	edit := func(want string, mentioned ...string) {
		h.t.Helper()
		list := append([]string{}, mentioned...)
		edited := h.request(http.MethodPatch, docBase+"/annotation-threads/"+thread.body["threadId"].(string)+"/comments/"+reply.body["commentId"].(string),
			editor, map[string]any{"body": "Mention sentinel body edited", "mentionedUserIds": list}, map[string]string{"If-Match": etag})
		h.want(edited, 200, "")
		etag = edited.etag
		h.wantScalar(mentions, want, "events after editing the reply to mention "+fmt.Sprint(list), docID)
	}
	edit("5", viewer, admin) // one kept, one removed, one new
	edit("5", viewer, admin) // unchanged
	edit("5", viewer)        // a removed mention emits nothing
	edit("6", viewer, other) // one new
	edit("6")                // all removed
	// Once a mention was removed it is a new mention row when it comes back.
	edit("8", viewer, other)
	h.wantScalar(emittedEventRow,
		"annotation.mentioned|document|"+docID+"|||"+editor+"|Project Editor|wh_emproj|wh_emorg|Emission Doc|Project Editor 在批注中提到了你：Emission Doc|/projects/wh_emproj/documents/"+docID+envelopeTail,
		"a mention names the comment author and links the Document", docID, "annotation.mentioned", 0)

	// Archiving is not a business event.
	beforeArchive := h.emittedKinds(docID)
	act(editor, "archive", nil, "")
	h.wantValue(h.emittedKinds(docID), beforeArchive, "archiving emits nothing")

	// Fan-out: each subscription received exactly what it asked for.
	h.wantValue(delivered(business), "14", "business kinds of this Project: 3 document decisions + 3 FAQ decisions + 8 mentions")
	h.wantValue(delivered(organization), "2", "an Organization subscription observes every Project: both returns")
	h.wantValue(delivered(unrelated), "0", "an uninteresting kind is never delivered")
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1 AND event_type='core.change.v1'`, "0", "a business subscription receives no raw event", business)
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries WHERE subscription_id=$1 AND event_type='notification.event.v1'`, "0", "a raw subscription receives no business event", raw)
	now, _ := strconv.Atoi(h.scalar(rawEvents))
	before, _ := strconv.Atoi(rawBefore)
	mirrored, _ := strconv.Atoi(delivered(raw))
	h.expect(mirrored == now-before && mirrored > 0,
		"a raw subscription mirrors every unprocessed core.change.v1 event since it existed: delivered=%d now=%d before=%d", mirrored, now, before)
	h.wantScalar(`SELECT count(*)::text FROM webhook_deliveries d JOIN outbox_events e ON e.id=d.event_id
		WHERE d.subscription_id IN ($1,$2,$3,$4) AND (
			   d.payload<>e.payload
			OR d.event_kind IS DISTINCT FROM NULLIF(e.payload->>'kind', '')
			OR NOT (e.event_type='core.change.v1' AND d.subscription_id=$2
			     OR e.event_type='notification.event.v1' AND d.subscription_id<>$2)
			OR d.organization_id <> (SELECT p.organization_id FROM projects p WHERE p.id=e.project_id)
			OR NOT EXISTS (SELECT 1 FROM webhook_subscriptions s WHERE s.id=d.subscription_id AND s.organization_id=d.organization_id
				AND (s.project_id=e.project_id OR s.project_id IS NULL)))`,
		"0", "each delivery is an exact snapshot of an in-scope event", business, raw, unrelated, organization)
	// Envelopes and snapshots carry no body, no annotation text and no reason.
	h.wantScalar(`SELECT (SELECT count(*) FROM outbox_events WHERE event_type='notification.event.v1' AND project_id='wh_emproj'
			AND (payload::text LIKE '%Body sentinel%' OR payload::text LIKE '%Mention sentinel%' OR payload::text LIKE '%needs an example%'))
		+ (SELECT count(*) FROM webhook_deliveries WHERE subscription_id IN ($1,$2,$3,$4) AND payload::text LIKE '%sentinel%')`,
		"0", "no body text in any envelope or snapshot", business, raw, unrelated, organization)
}
