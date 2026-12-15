package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
var localePattern = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
var keyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)
var etagPattern = regexp.MustCompile(`^"[A-Za-z0-9_-]{1,128}"$`)

func digest(s string) string { b := sha256.Sum256([]byte(s)); return hex.EncodeToString(b[:]) }
func field(m map[string]json.RawMessage, k string) string {
	var s string
	_ = json.Unmarshal(m[k], &s)
	return s
}

// authenticate accepts either one well-formed bearer credential or the
// P7-T003 session cookie. It delegates to the shared resolver so search,
// reader and project paths cannot drift; the resolved principal carries the
// Organization scope and the temporary-password flag.
func (s *projectSession) authenticate(request *http.Request) (*authPrincipal, *projectResponse, error) {
	return authenticateRequest(s.ctx, s.tx, request)
}

type projectSession struct {
	ctx       context.Context
	tx        pgx.Tx
	principal string
	auth      *authPrincipal
	wire      *projectWire
	api       *API
	storage   ObjectStore
	// cleanup compensates side effects outside the transaction (object
	// writes) when this request does not commit; it is discarded on success.
	cleanup []func()
	// afterCommit runs asynchronous notifications (such as SiteRuntime cache
	// invalidations) strictly after the database transaction commits.
	afterCommit []func()
	// afterAbort runs non-blocking hooks (such as out-of-tx AI rate-limit metering)
	// strictly after the database transaction rolls back on 4xx/5xx responses.
	afterAbort     []func()
	invalidated    map[string]bool
	orgGenerations map[string]int64
	// orgLocks remembers the mode (SHARE or UPDATE) this transaction already
	// holds each Organization row in, so a second lockOrganization for the same
	// row is not issued again.
	orgLocks map[string]string
	// aclMutation marks a transaction that writes an ACL-deriving table; see
	// markAclMutation.
	aclMutation bool
	// objects carries the staged object writes between the validation and the
	// authoritative pass of the operation; nil keeps the in-transaction
	// behavior for callers that run their own transaction.
	objects *objectWriteState
}

// projectOperation runs every HTTP operation in one transaction, except when
// the handler writes objects: that operation runs twice. The validation pass
// authorizes and decides the object writes and is rolled back; the objects
// are written with no transaction open; the authoritative pass then runs the
// whole handler again under the usual locks and commits the metadata. An
// object is therefore always written before its metadata, and no connection
// is held while object storage is busy.
func (a *API) projectOperation(ctx context.Context, operation, id string, request any) (*projectResponse, error) {
	if wire, ok := ctx.Value(projectWireKey{}).(*projectWire); ok && wire != nil {
		defer wire.cleanup()
	}
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	state := &objectWriteState{planned: map[string]string{}}
	for attempt := 1; ; attempt++ {
		response, err := a.runProjectOperation(ctx, operation, id, request, state)
		switch {
		case errors.Is(err, errObjectsStaged):
			// The validation transaction is closed and its connection is back
			// in the pool.
			reject, unstored, writeErr := a.writeObjects(ctx, state.staged, state.removals, state.verifications)
			if writeErr != nil {
				// Nothing was committed and every object written so far was
				// removed again: the store is unavailable, as the handlers
				// report an in-transaction write failure.
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			if reject != nil {
				return reject, nil
			}
			state.uploaded, state.used = map[string]bool{}, map[string]bool{}
			state.verified = map[string]bool{}
			// The best-effort objects the store declined are reported to the
			// handler instead of being retried.
			state.failed = map[string]bool{}
			for _, key := range unstored {
				state.failed[key] = true
			}
			for _, pending := range state.verifications {
				state.verified[pending.identity] = true
			}
			state.verifications = nil
			for _, object := range state.staged {
				state.uploaded[object.key] = true
			}
			state.removed = map[string]bool{}
			for _, key := range state.removals {
				state.removed[key] = true
			}
			state.staged, state.removals = nil, nil
		case errors.Is(err, errStagedObjectsChanged):
			// The authoritative pass computed other keys: a concurrent write
			// moved what the validation pass planned around. The unused
			// objects are dropped and the operation starts over.
			a.discardObjects(ctx, unconfirmedObjects(state), true)
			if attempt >= maxObjectWriteAttempts {
				return problem("RESOURCE_CONFLICT"), nil
			}
			settleBackoff()
			state = &objectWriteState{planned: map[string]string{}}
		default:
			if state.uploaded != nil && (err != nil || response == nil || response.status >= 400) {
				// Objects the handler confirmed are deleted by its own
				// compensation; the rest was never adopted.
				a.discardObjects(ctx, unconfirmedObjects(state), true)
			}
			return response, err
		}
	}
}

// unconfirmedObjects lists the written objects the authoritative pass did not
// adopt.
func unconfirmedObjects(state *objectWriteState) []objectWrite {
	var out []objectWrite
	for key := range state.uploaded {
		if !state.used[key] {
			out = append(out, objectWrite{key: key})
		}
	}
	return out
}

func (a *API) runProjectOperation(ctx context.Context, operation, id string, request any, state *objectWriteState) (*projectResponse, error) {
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok {
		return nil, errors.New("project transport context missing")
	}
	options := pgx.TxOptions{}
	if operation == projectAnalyticsOperation {
		// Keep authorization, serving manifest, counters and details on one snapshot.
		options.IsoLevel = pgx.RepeatableRead
	}
	tx, err := a.db.BeginTx(ctx, options)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	s := &projectSession{ctx: ctx, tx: tx, wire: wire, api: a, storage: a.storage, objects: state}
	committed := false
	// staged is set when the validation pass of an object-writing operation
	// ended and the transaction is about to be rolled back.
	var staged error
	defer func() {
		// The validation pass wrote no object, so its compensations, and the
		// abort hooks of a request that is about to run again, never run.
		if committed || errors.Is(staged, errObjectsStaged) {
			return
		}
		for _, undo := range s.cleanup {
			undo()
		}
	}()
	// Read principal metadata without taking credential/session row locks up front:
	// credential and user status are verified after the Organization (or User) lock
	// so concurrent member disablement, removal, token revocation or password reset
	// never forms a reverse lock order with auth_sessions / identity_credentials.
	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if reject != nil || err != nil {
		return reject, err
	}
	s.auth = auth
	s.principal = auth.UserID
	if auth.Method != "bearer" {
		if reject := a.csrfReject(wire.request); reject != nil {
			return reject, nil
		}
	}
	if auth.MustChangePassword && !passwordChangeExempt(operation) {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(auth, wire.request.Method); reject != nil {
		return reject, nil
	}
	// Only authenticated, server-derived context reaches the Core persistence
	// producer (ADR-019). Local settings expire with this transaction, including
	// rejected requests, replay, rollback and pooled connection reuse.
	if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation',$2,true),set_config('docfabric.mutation_id',$3,true)`,
		s.principal, operation, randomSecretToken()); err != nil {
		return nil, err
	}
	// Unknown/duplicate query parameters cannot introduce a second authorization scope.
	allowed := map[string]bool{}
	if operation == "revision-create" || operation == "revision-list" || operation == "editorial-get" || operation == "editorial-action" {
		allowed["locale"] = true
		if operation == "revision-list" {
			allowed["limit"], allowed["cursor"], allowed["revision"], allowed["includeBody"] = true, true, true, true
		}
	}
	if operation == "draft-get" || operation == "draft-save" {
		allowed["locale"] = true
	}
	if operation == "pending" {
		for k := range wire.request.URL.Query() {
			allowed[k] = true
		}
	}
	if operation == "list" {
		allowed = map[string]bool{"organizationId": true, "cursor": true, "limit": true}
	}
	if operation == "space-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "q": true, "lifecycle": true, "ownerUserId": true, "includeCounts": true, "sort": true, "order": true}
	}
	if operation == "space-owner-candidates" {
		allowed = map[string]bool{"cursor": true, "limit": true, "kind": true, "spaceId": true, "candidateId": true}
	}
	if operation == "space-tree-get" {
		allowed = map[string]bool{"locale": true}
	}
	if operation == "site-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "q": true, "lifecycle": true, "summary": true}
	}
	if operation == opSiteRedirectList {
		allowed = map[string]bool{"q": true, "cursor": true, "limit": true}
	}
	if operation == "organization-api-tokens" {
		allowed = map[string]bool{"cursor": true, "limit": true}
	}
	if operation == opNotificationSubscriptionList {
		allowed = map[string]bool{"cursor": true, "limit": true}
	}
	if operation == opNotificationDeliveryList {
		allowed = map[string]bool{"cursor": true, "limit": true, "state": true, "channel": true, "subscriptionId": true}
	}
	if operation == "publication-build-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "summary": true}
	}
	if operation == "publication-build-content" {
		allowed = map[string]bool{"download": true}
	}
	if operation == "publication-history" || operation == "publication-list" {
		allowed = map[string]bool{"cursor": true, "limit": true}
	}
	if operation == "snippet-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "q": true, "lifecycle": true, "includeCounts": true, "sort": true, "order": true}
	}
	if operation == "snippet-references" {
		allowed = map[string]bool{"cursor": true, "limit": true}
	}
	if operation == "snippet-draft" || operation == "snippet-save" || operation == "snippet-freeze" || operation == "snippet-approve" || operation == "snippet-revisions" {
		allowed["locale"] = true
		if operation == "snippet-revisions" {
			allowed["limit"], allowed["cursor"], allowed["revision"], allowed["includeBody"] = true, true, true, true
		}
	}
	if operation == "asset-cleanup-get" {
		allowed["after"] = true
	}
	if operation == "asset-list" || operation == "asset-version-list" {
		allowed = map[string]bool{"cursor": true, "limit": true}
	}
	if operation == "asset-query" {
		allowed = map[string]bool{"q": true, "mediaType": true, "canInsertImage": true, "sort": true, "direction": true, "limit": true, "cursor": true, "folderId": true, "scope": true}
	}
	if operation == "asset-folder-list" || operation == "asset-move" {
		allowed = map[string]bool{}
	}
	if operation == "api-definition-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "lifecycle": true}
	}
	if operation == "team-list" || operation == "identity-accounts" {
		allowed = map[string]bool{"cursor": true, "limit": true}
	}
	if operation == "project-member-list" || operation == "organization-member-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "q": true, "role": true}
	}
	if operation == "api-definition-revision-list" {
		allowed = map[string]bool{"cursor": true, "limit": true}
	}
	if operation == "project-document-list" || operation == "space-document-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "q": true, "subtreeRootNodeId": true, "editorialState": true, "audience": true, "locale": true, "ownerUserId": true, "sort": true, "order": true}
		if operation == "project-document-list" {
			allowed["spaceId"] = true
		}
	}
	if operation == "document-get" {
		allowed["projectId"] = true
	}
	if operation == "document-delete-preflight" {
		allowed["childrenStrategy"] = true
	}
	if operation == projectAnalyticsOperation {
		allowed = map[string]bool{"siteId": true, "startDate": true, "endDate": true}
	}
	if operation == opOrgAiUsage || operation == opProjectAiUsage {
		allowed = map[string]bool{"startDate": true, "endDate": true}
	}
	if operation == opProjectAiJobsList {
		allowed = map[string]bool{"cursor": true, "limit": true, "status": true, "jobType": true, "includePayload": true}
	}
	if operation == "project-governance-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "spaceId": true, "issueType": true, "ownerUserId": true, "editorialState": true, "sort": true}
	}
	if operation == "permissions" || operation == "permissions-update" {
		allowed = map[string]bool{"spaceId": true, "documentId": true}
		if operation == "permissions" {
			allowed["action"] = true
		}
	}
	if operation == "permissions-explain" {
		allowed = map[string]bool{"userId": true, "spaceId": true, "documentId": true}
	}
	if operation == "transfer-job-list" {
		allowed = map[string]bool{"cursor": true, "limit": true, "direction": true, "status": true, "jobType": true, "includePayload": true}
	}
	if operation == opAnnotationThreadsList {
		allowed = map[string]bool{"locale": true, "status": true}
	}
	if operation == opAnnotationMentionCandidates {
		allowed = map[string]bool{"q": true, "limit": true}
	}
	if operation == opAnnotationInboxList {
		allowed = map[string]bool{"scope": true, "status": true, "unreadOnly": true, "cursor": true, "limit": true}
	}
	// P2-T111 import operations: only the two document-scoped ones declare the
	// exact Locale query parameter. The Space-scoped preview/commit take none.
	// Import is dispatched by the Core router (ImportHTTP), not projectOperation,
	// because a multipart body cannot share the JSON reader.
	if operation == ImportDocumentPreviewOp || operation == ImportDocumentApplyOp {
		allowed["locale"] = true
	}

	if strings.HasPrefix(operation, "faq-") {
		if operation == "faq-list" {
			allowed = map[string]bool{"limit": true, "cursor": true, "categoryId": true, "uncategorized": true, "q": true, "editorialState": true, "audience": true, "locale": true, "sort": true, "order": true}
		}
		if operation == "faq-draft-get" || operation == "faq-draft-save" || operation == "faq-revision-create" || operation == "faq-revision-list" || operation == "faq-editorial-get" || operation == "faq-editorial-action" {
			allowed["locale"] = true
		}
		if operation == "faq-revision-list" {
			allowed["limit"], allowed["cursor"], allowed["revision"], allowed["includeBody"] = true, true, true, true
		}
		if operation == "faq-category-list" {
			allowed = map[string]bool{"limit": true, "cursor": true, "includeArchived": true}
		}
		if operation == "faq-related-documents" {
			allowed = map[string]bool{"locale": true, "revision": true}
		}
	}
	query, err := url.ParseQuery(wire.request.URL.RawQuery)
	if err != nil {
		return problem("MALFORMED_REQUEST"), nil
	}
	for k, v := range query {
		if !allowed[k] || len(v) != 1 {
			return problem("MALFORMED_REQUEST"), nil
		}
	}
	var response *projectResponse
	switch operation {
	case opNotificationSubscriptionList, opNotificationSubscriptionCreate, opNotificationSubscriptionGet,
		opNotificationSubscriptionUpdate, opNotificationSubscriptionDelete, opNotificationSubscriptionRotate,
		opNotificationSubscriptionTest, opNotificationDeliveryList, opNotificationSmtpSettingsGet,
		opNotificationSmtpSettingsUpdate:
		response, err = s.notificationSession(operation, request.(notificationScope), query)
	case "team-list":
		response, err = s.listTeams(id, query)
	case "team-create":
		response, err = s.createTeam(id)
	case "team-get":
		response, err = s.team(id, false)
	case "team-update":
		response, err = s.team(id, true)
	case "team-members-replace":
		response, err = s.replaceTeamMembers(id)
	case "identity-provider-get":
		response, err = s.getIdentityProvider(id)
	case "identity-provider-put":
		response, err = s.putIdentityProvider(id)
	case "identity-provider-delete":
		response, err = s.deleteIdentityProvider(id)
	case "identity-accounts":
		response, err = s.listIdentityAccounts(id, query)
	case "identity-account-bind":
		response, err = s.bindIdentityAccount(id, request.(string))
	case "identity-account-unbind":
		response, err = s.unbindIdentityAccount(id, request.(string))
	case "project-member-list":
		response, err = s.listProjectMembers(id, query)
	case projectCountsOp:
		response, err = s.projectCounts(id)
	case organizationCountsOp:
		response, err = s.organizationCounts(id)
	case organizationProfileGet, organizationProfileUpdate:
		response, err = s.organizationProfile(id, operation == organizationProfileUpdate)
	case "organization-member-list":
		response, err = s.listOrganizationMembers(id, query)
	case "organization-member-create":
		response, err = s.createOrganizationMember(id)
	case "organization-member-update":
		response, err = s.updateOrganizationMember(id, request.(string))
	case "organization-member-remove":
		response, err = s.removeOrganizationMember(id, request.(string))
	case "organization-member-password-reset":
		response, err = s.resetOrganizationMemberPassword(id, request.(string))
	case "organization-api-tokens":
		response, err = s.listOrganizationApiTokens(id, query)
	case "organization-api-token-create":
		response, err = s.createOrganizationApiToken(id)
	case "organization-api-token-revoke":
		response, err = s.revokeOrganizationApiToken(id, request.(string))
	case "auth-organizations":
		response, err = s.listAuthOrganizations()
	case "auth-switch-organization":
		response, err = s.switchAuthOrganization()
	case "auth-password-change":
		response, err = s.changeAuthPassword()
	case "permissions-explain":
		response, err = s.explainPermissions(id, query)
	case "faq-create", "faq-list", "faq-get", "faq-locale-create":
		response, err = s.faqOperation(id, query, operation)
	case "faq-category-list", "faq-category-create", "faq-category-get", "faq-category-update", "faq-category-archive":
		response, err = s.faqCategoryOperation(id, query, operation)
	case "faq-category-assignments-get", "faq-category-assign":
		response, err = s.faqCategoryAssignmentsOperation(id, operation)
	case "faq-related-documents":
		response, err = s.faqRelatedDocuments(id, query)
	case "faq-draft-get", "faq-draft-save":
		response, err = s.faqWorkingCopy(id, query.Get("locale"), operation == "faq-draft-save")
	case "faq-revision-create", "faq-revision-list", "faq-editorial-get", "faq-editorial-action":
		response, err = s.faqRevisionOperation(id, query, strings.TrimPrefix(operation, "faq-"))
	case "site-preview-create":
		response, err = s.createPreview(id)
	case "site-preview-list":
		response, err = s.listPreviews(id)
	case "publication-history":
		response, err = s.publicationHistory(id, query)
	case "publication-rollback-delete":
		response, err = s.deleteRollback(id, request.(string))
	case "publication-rollback-compare":
		response, err = s.rollbackComparison(id, request.(string))
	case "publication-rollback":
		response, err = s.rollbackPublication(id, request.(string))
	case "publication-activation-compare":
		response, err = s.compareActivation(id, request.(string))
	case "publication-activate":
		response, err = s.activatePublication(id, request.(string))
	case "publication-activation-build":
		response, err = s.createActivationBuild(id, request.(string))
	case "site-theme-resolve-v2":
		response, err = s.siteThemeResolutionV2(id)
	case "site-preview-get", "site-preview-build":
		response, err = s.getPreview(id, request.(string), operation == "site-preview-build")
	case "site-preview-asset":
		ids := request.([]string)
		response, err = s.previewAsset(id, ids[0], ids[1])
	case "publication-build-create":
		response, err = s.createBuild(id, request.(string))
	case "publication-build-list":
		response, err = s.listBuilds(id, request.(string), query)
	case "publication-build-delete":
		response, err = s.deleteBuild(id, request.(string))
	case "publication-build-get", "publication-build-content":
		response, err = s.getBuild(id, request.(string), operation == "publication-build-content")
	case "site-list":
		response, err = s.listSites(id, query)
	case "site-create":
		response, err = s.createSite(id)
	case "site-get", "site-save", "site-update":
		response, err = s.site(id, operation)
	case "site-pins-get", "site-pins-replace":
		response, err = s.sitePins(id, operation == "site-pins-replace")
	case "site-sources-get", "site-sources-replace":
		response, err = s.siteSources(id, operation == "site-sources-replace")
	case "site-audience-risk-get", "site-audience-confirm":
		response, err = s.siteAudienceRisk(id, operation == "site-audience-confirm")
	case "site-deactivate":
		response, err = s.deactivateSite(id)
	case "site-sources-resolve":
		response, err = s.siteResolution(id)
	case "site-navigation-get", "site-navigation-replace":
		response, err = s.siteNavigation(id, operation == "site-navigation-replace")
	case "site-navigation-resolve":
		response, err = s.siteNavigationResolution(id)
	case "site-theme-get", "site-theme-replace":
		response, err = s.siteTheme(id, operation == "site-theme-replace")
	case "site-theme-resolve":
		response, err = s.siteThemeResolution(id)
	case opSiteDistributionGet, opSiteDistributionReplace:
		response, err = s.siteDistributionSettings(id, operation == opSiteDistributionReplace)
	case opSiteRedirectList:
		response, err = s.listSiteRedirects(id, query)
	case opSiteRedirectCreate:
		response, err = s.createSiteRedirect(id)
	case opSiteRedirectUpdate:
		response, err = s.updateSiteRedirect(id, request.(string))
	case opSiteRedirectDelete:
		response, err = s.deleteSiteRedirect(id, request.(string))
	case "publication-snapshot-create":
		response, err = s.createPublication(id)
	case "publication-snapshot-delete":
		response, err = s.deletePublication(id, request.(string))
	case "publication-list":
		response, err = s.listPublications(id, query)
	case "publication-get":
		response, err = s.getPublication(id, request.(string))
	case "api-definition-list", "api-definition-create", "api-definition-get", "api-definition-update", "api-definition-archive", "api-definition-delete", "api-definition-revision-list", "api-definition-revision-get", "api-definition-revision-contract", "api-definition-revision-preflight", "api-definition-revision-import", opAiGenerateApiGuide:
		target := 0
		if operation == "api-definition-revision-get" || operation == "api-definition-revision-contract" || operation == opAiGenerateApiGuide {
			target = request.(int)
		}
		if operation == opAiGenerateApiGuide {
			response, err = s.generateApiDefinitionGuide(id, target)
		} else {
			response, err = s.apiDefinitionOperation(id, query, operation, target)
		}
	case "snippet-list", "snippet-create", "snippet-get", "snippet-draft", "snippet-save", "snippet-revisions", "snippet-freeze", "snippet-approve", "snippet-archive", "snippet-references":
		target := 0
		if operation == "snippet-approve" {
			target = request.(int)
		}
		response, err = s.snippetOperation(id, query, operation, target)
	case "revision-create", "revision-list", "editorial-get", "editorial-action":
		response, err = s.revisionOperation(id, query, operation)
	case "draft-get", "draft-save":
		response, err = s.workingCopy(id, query.Get("locale"), operation == "draft-save")
	case "pending":
		response, err = s.pending(pendingFromContext(ctx))
	case "list":
		response, err = s.list(query)
	case "create":
		response, err = s.create()
	case "permissions", "permissions-update":
		response, err = s.permissions(id, query, operation == "permissions-update")
	case "space-list":
		response, err = s.listSpaces(id, query)
	case "space-owner-candidates":
		response, err = s.listSpaceOwnerCandidates(id, query)
	case "space-create":
		response, err = s.createSpace(id)
	case "space-get", "space-update":
		response, err = s.space(id, operation == "space-update")
	case "space-archive":
		response, err = s.archiveSpace(id)
	case "project-archive":
		response, err = s.archiveProject(id)
	case "space-tree-get":
		response, err = s.getSpaceTree(id, query)
	case "space-folder-create":
		response, err = s.createSpaceFolder(id)
	case "space-node-update":
		response, err = s.updateSpaceNode(id, request.(string))
	case "space-folder-delete":
		response, err = s.deleteSpaceFolder(id, request.(string))
	case "document-get":
		if _, scoped := query["projectId"]; scoped && !idPattern.MatchString(query.Get("projectId")) {
			return invalid("/projectId"), nil
		}
		response, err = s.document(id, query.Get("projectId"))
	case "document-create":
		response, err = s.createDocument(id)
	case "document-duplicate":
		response, err = s.duplicateDocument(id)
	case "document-variant-create":
		response, err = s.createDocumentVariant(id)
	case "document-delete-preflight":
		response, err = s.getDocumentDeletePreflight(id, query)
	case "document-delete":
		response, err = s.deleteDocument(id)
	case "document-restore":
		response, err = s.restoreDocument(id)
	case "document-purge":
		response, err = s.purgeDocument(id)
	case "document-variant-delete":
		response, err = s.deleteDocumentVariant(id, request.(string))
	case "document-variant-restore":
		response, err = s.restoreDocumentVariant(id, request.(string))
	case "document-variant-purge":
		response, err = s.purgeDocumentVariant(id, request.(string))
	case "space-trash-list":
		response, err = s.listSpaceTrash(id)
	case "space-trash-empty":
		response, err = s.emptySpaceTrash(id)
	case "project-faq-trash-list":
		response, err = s.listProjectFaqTrash(id)
	case "project-faq-trash-empty":
		response, err = s.emptyProjectFaqTrash(id)
	case "faq-delete":
		response, err = s.deleteFaq(id)
	case "faq-restore":
		response, err = s.restoreFaq(id)
	case "faq-purge":
		response, err = s.purgeFaq(id)
	case "faq-variant-create":
		response, err = s.createFaqVariant(id)
	case "faq-variant-delete":
		response, err = s.deleteFaqVariant(id, request.(string))
	case "faq-variant-restore":
		response, err = s.restoreFaqVariant(id, request.(string))
	case "faq-variant-purge":
		response, err = s.purgeFaqVariant(id, request.(string))
	case "project-api-definition-trash-list":
		response, err = s.listProjectApiDefinitionTrash(id)
	case "project-api-definition-trash-empty":
		response, err = s.emptyProjectApiDefinitionTrash(id)
	case "api-definition-delete-preflight":
		response, err = s.getApiDefinitionDeletePreflight(id)
	case "api-definition-restore":
		response, err = s.restoreApiDefinition(id)
	case "api-definition-purge":
		response, err = s.purgeApiDefinition(id)
	case "project-document-list", "space-document-list":
		response, err = s.listDocuments(id, query, operation == "space-document-list")
	case projectAnalyticsOperation:
		response, err = s.projectAnalytics(id, query)
	case "project-governance-list":
		response, err = s.projectGovernance(id, query)
	case "document-governance-get", "document-governance-update":
		response, err = s.documentGovernance(id, operation == "document-governance-update")
	case "document-health-get":
		response, err = s.documentHealth(id)
	case "publication-health-get":
		switch target := request.(type) {
		case coreapi.GetPublicationHealthRequestObject:
			response, err = s.publicationHealth(id, target.PublicationId)
		case string:
			response, err = s.publicationHealth(id, target)
		default:
			err = errors.New("publication health requires a publication identity")
		}
	case "asset-cleanup-get", "asset-cleanup-act":
		response, err = s.assetCleanup(operation, id, request.(string), query)
	case "asset-cleanup-latest", "asset-cleanup-start":
		response, err = s.assetCleanup(operation, id, "", query)
	case "asset-list":
		response, err = s.listAssets(id, query)
	case "asset-query":
		response, err = s.queryAssets(id, query)
	case "asset-folder-list":
		response, err = s.listAssetFolders(id)
	case "asset-folder-create":
		response, err = s.createAssetFolder(id)
	case "asset-folder-get":
		response, err = s.getAssetFolder(id)
	case "asset-folder-update":
		response, err = s.renameAssetFolder(id)
	case "asset-folder-delete":
		response, err = s.deleteAssetFolder(id)
	case "asset-move":
		response, err = s.moveAssets(id)
	case "asset-create":
		response, err = s.createAsset(id)
	case "asset-get":
		response, err = s.getAsset(id)
	case "asset-update":
		response, err = s.updateAsset(id)
	case "asset-version-list":
		response, err = s.listAssetVersions(id, query)
	case "asset-replace":
		response, err = s.replaceAsset(id)
	case "asset-version-get":
		response, err = s.assetVersion(id, request.(coreapi.GetAssetVersionRequestObject).Version, false)
	case "asset-version-preview":
		r := request.(coreapi.GetAssetVersionPreviewRequestObject)
		response, err = s.assetPreview(id, r.Version, r.Variant)
	case "asset-version-content":
		response, err = s.assetVersion(id, request.(coreapi.GetAssetVersionContentRequestObject).Version, true)
	case opDrawingCreate:
		response, err = s.createProjectDrawing(id)
	case opDrawingRevisionCreate:
		response, err = s.createDrawingRevision(request.(coreapi.CreateDrawingRevisionRequestObject))
	case opDrawingRevisionGet:
		r := request.(coreapi.GetDrawingRevisionRequestObject)
		response, err = s.getDrawingRevision(r.ProjectId, r.DrawingId, r.Version)
	case opDrawingRevisionSvg:
		r := request.(coreapi.GetDrawingRevisionSvgRequestObject)
		response, err = s.getDrawingRevisionSvg(r.ProjectId, r.DrawingId, r.Version)
	case opDrawingRevisionSchema:
		r := request.(coreapi.GetDrawingRevisionSchemaRequestObject)
		response, err = s.getDrawingRevisionSchema(r.ProjectId, r.DrawingId, r.Version)
	case "document-export":
		response, err = s.exportDocument(id)
	case "document-export-job-create":
		response, err = s.createDocumentExportJob(id)
	case "space-export-job-create":
		response, err = s.createSpaceExportJob(id)
	case "transfer-job-list":
		response, err = s.listProjectTransferJobs(id, query)
	case "transfer-job-get":
		response, err = s.getTransferJob(id)
	case "transfer-job-cancel":
		response, err = s.cancelTransferJob(id)
	case "transfer-job-delete":
		response, err = s.deleteTransferJob(id)
	case "transfer-job-artifact":
		response, err = s.getTransferJobArtifact(id)
	case opMermaidCacheMissing:
		response, err = s.findMissingMermaidRenders(id)
	case opMermaidCachePut:
		response, err = s.putMermaidRenderCache(id)
	case ImportSpacePreviewOp, ImportSpaceCommitOp, ImportDocumentPreviewOp, ImportDocumentApplyOp:
		response, err = s.importOperation(operation, id, query, request)
	case "site-runtime-list":
		response, err = s.listOrganizationSiteRuntimes(id)
	case "site-runtime-create":
		response, err = s.createOrganizationSiteRuntime(id)
	case "site-runtime-get":
		switch req := request.(type) {
		case string:
			response, err = s.getOrganizationSiteRuntime(id, req)
		case coreapi.GetOrganizationSiteRuntimeRequestObject:
			response, err = s.getOrganizationSiteRuntime(id, req.RuntimeId)
		default:
			response = invalid("/runtimeId")
		}
	case "site-runtime-update":
		switch req := request.(type) {
		case string:
			response, err = s.updateOrganizationSiteRuntime(id, req)
		case coreapi.UpdateOrganizationSiteRuntimeRequestObject:
			response, err = s.updateOrganizationSiteRuntime(id, req.RuntimeId)
		default:
			response = invalid("/runtimeId")
		}
	case "site-entrypoint-list":
		response, err = s.listSiteEntrypoints(id)
	case "site-entrypoint-create":
		response, err = s.createSiteEntrypoint(id)
	case "site-entrypoint-set-primary":
		switch req := request.(type) {
		case string:
			response, err = s.setSitePrimaryEntrypoint(id, req)
		case coreapi.SetSitePrimaryEntrypointRequestObject:
			response, err = s.setSitePrimaryEntrypoint(id, req.EntrypointId)
		default:
			response = invalid("/entrypointId")
		}
	case "site-entrypoint-revoke":
		switch req := request.(type) {
		case string:
			response, err = s.revokeSiteEntrypoint(id, req)
		case coreapi.RevokeSiteEntrypointRequestObject:
			response, err = s.revokeSiteEntrypoint(id, req.EntrypointId)
		default:
			response = invalid("/entrypointId")
		}
	case "site-entrypoint-restore":
		switch req := request.(type) {
		case string:
			response, err = s.restoreSiteEntrypoint(id, req)
		case coreapi.RestoreSiteEntrypointRequestObject:
			response, err = s.restoreSiteEntrypoint(id, req.EntrypointId)
		default:
			response = invalid("/entrypointId")
		}
	case "site-entrypoint-release":
		switch req := request.(type) {
		case string:
			response, err = s.releaseSiteEntrypoint(id, req)
		case coreapi.ReleaseSiteEntrypointRequestObject:
			response, err = s.releaseSiteEntrypoint(id, req.EntrypointId)
		default:
			response = invalid("/entrypointId")
		}
	case "site-slug-update":
		response, err = s.updateSiteSlug(id)
	case "site-default-runtime-set":
		response, err = s.setSiteDefaultRuntime(id)
	case opOrgAiSettingsGet, opOrgAiSettingsReplace:
		response, err = s.organizationAiSettings(id, operation == opOrgAiSettingsReplace)
	case opOrgAiUsage:
		response, err = s.orgAiUsage(id, query)
	case opProjectAiSettingsGet, opProjectAiSettingsPut:
		response, err = s.projectAiSettings(id, operation == opProjectAiSettingsPut)
	case opProjectAiJobsList:
		response, err = s.listProjectAiJobs(id, query)
	case opProjectAiUsage:
		response, err = s.projectAiUsage(id, query)
	case opSiteAiSettingsGet, opSiteAiSettingsReplace:
		response, err = s.siteAiSettings(id, operation == opSiteAiSettingsReplace)
	case opAiJobGet, opAiJobCancel:
		response, err = s.aiJob(id, operation == opAiJobCancel)
	case opTranslateDocumentVariant:
		response, err = s.translateDocumentVariant(id)
	case opAiJobApply:
		response, err = s.applyAiJob(id)
	case opAiGenerateFaqDrafts:
		response, err = s.generateProjectFaqDrafts(id)
	case opAiCommitFaqDrafts:
		response, err = s.commitAiFaqDraftsJob(id)
	case opAiCommitApiGuide:
		response, err = s.commitAiApiGuideJob(id)
	case opAnnotationThreadsList:
		response, err = s.listDocumentAnnotationThreads(id, query)
	case opAnnotationThreadCreate:
		response, err = s.createDocumentAnnotationThread(id)
	case opAnnotationThreadGet:
		response, err = s.getDocumentAnnotationThread(id, request.(string))
	case opAnnotationThreadDelete:
		response, err = s.deleteDocumentAnnotationThread(id, request.(string))
	case opAnnotationCommentCreate:
		response, err = s.createDocumentAnnotationComment(id, request.(string))
	case opAnnotationCommentUpdate:
		ids := request.([2]string)
		response, err = s.updateDocumentAnnotationComment(id, ids[0], ids[1])
	case opAnnotationCommentDelete:
		ids := request.([2]string)
		response, err = s.deleteDocumentAnnotationComment(id, ids[0], ids[1])
	case opAnnotationThreadResolve:
		response, err = s.transitionDocumentAnnotationThreadStatus(id, request.(string), "resolved")
	case opAnnotationThreadReopen:
		response, err = s.transitionDocumentAnnotationThreadStatus(id, request.(string), "open")
	case opAnnotationMentionCandidates:
		response, err = s.listDocumentAnnotationMentionCandidates(id, query)
	case opAnnotationInboxList:
		response, err = s.listProjectAnnotationInbox(id, query)
	case opAnnotationInboxMarkRead:
		response, err = s.markProjectAnnotationInboxRead(id)
	default:
		response, err = s.project(id, operation == "update")
	}
	// A conditional read whose caller already holds the representation keeps
	// its validators only; authorization and every other answer are unchanged.
	if err == nil && response != nil && response.status == http.StatusOK && response.deferred == nil &&
		conditionalGET[operation] && wire.request.Method == http.MethodGet && s.notModified(response.etag) {
		response = notModifiedResponse(response.etag, "")
	}
	var pgerr *pgconn.PgError
	if errors.As(err, &pgerr) && pgerr.ConstraintName == "asset_reference_available" {
		reject := problem("VALIDATION_FAILED")
		reject.body.(map[string]any)["errors"] = []map[string]string{{"pointer": "", "code": "asset_unavailable"}}
		return reject, nil
	}
	if err == nil && response.status < 400 && state.uploaded == nil && len(state.staged)+len(state.removals)+len(state.verifications) > 0 {
		// Validation pass of an operation that writes objects: the handler
		// decided every object; the transaction is rolled back by the caller.
		staged = errObjectsStaged
		return nil, staged
	}
	if err != nil || response.status >= 400 {
		if len(s.afterAbort) > 0 {
			_ = tx.Rollback(ctx)
			for _, fn := range s.afterAbort {
				fn()
			}
		}
		return response, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	committed = true
	for _, fn := range s.afterCommit {
		fn()
	}
	if response.deferred != nil {
		done, err := response.deferred(ctx)
		if err != nil {
			return nil, err
		}
		if done != nil {
			response = done
		}
	}
	return response, nil
}

// The Organization generation row synchronizes API authorization transactions
// with ACL mutations: readers and ACL-neutral writers take FOR SHARE so
// concurrent API calls on the same Organization do not serialize behind one
// another, while ACL mutations take FOR UPDATE up front (see markAclMutation)
// and bump permission_generation before commit.
func (s *projectSession) organization(id string) (string, *projectResponse, error) {
	if !idPattern.MatchString(id) {
		return "", invalid("/organizationId"), nil
	}
	// A session or console-issued token only reaches its own Organization.
	// Bootstrap credentials have no scope and retain global operator reach.
	if s.auth != nil && s.auth.OrganizationScope != nil && *s.auth.OrganizationScope != id {
		return "", problem("NOT_FOUND"), nil
	}
	if reject, err := s.lockOrganization(id); reject != nil || err != nil {
		return "", reject, err
	}
	// The membership and live credential/user check run in one statement after
	// the Organization lock above has been granted, so a concurrent ACL or
	// credential/member mutation is committed and visible without inverting lock order.
	credID, sessID := "", ""
	checkAuth := s.auth != nil
	if s.auth != nil {
		credID = s.auth.CredentialID
		sessID = s.auth.SessionID
	}
	var role string
	var active bool
	err := s.tx.QueryRow(s.ctx, `SELECT m.role,
  (NOT $3::boolean OR (
    u.status='active'
    AND ($4='' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id=$4 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()))
    AND ($5='' OR EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id=$5 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()))
  ))
 FROM organization_memberships m JOIN users u ON u.id=m.user_id
 WHERE m.organization_id=$1 AND m.user_id=$2`, id, s.principal, checkAuth, credID, sessID).Scan(&role, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", nil, err
	}
	if !active {
		return "", problem("UNAUTHENTICATED"), nil
	}
	return role, nil, nil
}

// lockOrganization takes the Organization generation row for the rest of the
// transaction and remembers its generation, the synchronization point
// organization() is built on: FOR SHARE by default, FOR UPDATE once the
// transaction is marked as an ACL mutation. Membership itself is left to the
// caller's next statement, which then runs after any concurrent ACL mutation
// committed. A row lockOrganizationThrough already took is not taken again;
// an ACL mutation still upgrades a row held FOR SHARE.
func (s *projectSession) lockOrganization(id string) (*projectResponse, error) {
	mode := "SHARE"
	if s.aclMutation {
		mode = "UPDATE"
	}
	if held := s.orgLocks[id]; held == "UPDATE" || held == mode {
		return nil, nil
	}
	var generation int64
	if err := s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1"+organizationLockClause(mode), id).Scan(&generation); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	s.rememberOrganizationLock(id, mode, generation)
	return nil, nil
}

// lockOrganizationThrough is lockOrganization for a caller that addresses a
// Project through one of its rows (a Document, a FAQ, an AI job). ownerSQL is a
// query over $1 whose single row names organization_id and project_id; the
// Organization row is locked in the statement that resolves it, so the caller
// then locks the Project row and its own resource row, in that order, without
// an extra statement. A session scoped to another Organization gets no row and
// no lock. pgx.ErrNoRows means the resource does not exist.
//
// This is what keeps the lock order Organization -> Project -> resource on
// paths that used to lock their resource row first: such a transaction could
// hold that row while waiting for a writer that already held the Organization
// or Project row and wanted the resource (40P01 -> 500).
func (s *projectSession) lockOrganizationThrough(ownerSQL, id string) (projectID, organizationID string, err error) {
	mode := "SHARE"
	if s.aclMutation {
		mode = "UPDATE"
	}
	scope := ""
	if s.auth != nil && s.auth.OrganizationScope != nil {
		scope = *s.auth.OrganizationScope
	}
	var generation int64
	err = s.tx.QueryRow(s.ctx, `WITH owner AS (`+ownerSQL+`)
SELECT owner.project_id,o.id,o.permission_generation FROM owner
 JOIN organizations o ON o.id=owner.organization_id WHERE ($2='' OR o.id=$2)`+organizationLockClause(mode)+" OF o", id, scope).
		Scan(&projectID, &organizationID, &generation)
	if err != nil {
		return "", "", err
	}
	if s.orgLocks[organizationID] == "UPDATE" {
		mode = "UPDATE"
	}
	s.rememberOrganizationLock(organizationID, mode, generation)
	return projectID, organizationID, nil
}

func organizationLockClause(mode string) string {
	if mode == "UPDATE" {
		return " FOR UPDATE"
	}
	return " FOR SHARE"
}

func (s *projectSession) rememberOrganizationLock(id, mode string, generation int64) {
	if s.orgGenerations == nil {
		s.orgGenerations = make(map[string]int64, 1)
	}
	s.orgGenerations[id] = generation
	if s.orgLocks == nil {
		s.orgLocks = make(map[string]string, 1)
	}
	s.orgLocks[id] = mode
}

// markAclMutation declares that this transaction writes an ACL-deriving table
// (Organization, Project or Team memberships, Space, Document or Team role
// grants, the permission_mode of a Space or Document) or the organizations row
// itself. Every trigger on those tables UPDATEs
// organizations.permission_generation and so needs an exclusive row lock: two
// transactions that each reach the trigger holding only FOR SHARE wait for the
// other to release it and deadlock (40P01 -> 500). An ACL mutation therefore
// takes every Organization row FOR UPDATE from its first lock, which serializes
// ACL writers on the Organization and also restores the optimistic-concurrency
// guarantee of permission ETags, while read paths and ACL-neutral writes keep
// FOR SHARE. Call it before the transaction's first Organization lock.
func (s *projectSession) markAclMutation() error {
	if s.aclMutation {
		return nil
	}
	s.aclMutation = true
	// A late caller already holds Organization rows FOR SHARE; upgrade them now.
	held := make([]string, 0, len(s.orgLocks))
	for id, mode := range s.orgLocks {
		if mode != "UPDATE" {
			held = append(held, id)
		}
	}
	slices.Sort(held)
	for _, id := range held {
		if _, err := s.lockOrganization(id); err != nil {
			return err
		}
	}
	return nil
}

func (s *projectSession) invalidatePermissionGeneration(organizationID string) {
	if s.orgGenerations != nil {
		delete(s.orgGenerations, organizationID)
	}
}

func (s *projectSession) permissionGeneration(organizationID string) (int64, error) {
	if s.orgGenerations != nil {
		if gen, ok := s.orgGenerations[organizationID]; ok {
			return gen, nil
		}
	}
	var generation int64
	if err := s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", organizationID).Scan(&generation); err != nil {
		return 0, err
	}
	if s.orgGenerations == nil {
		s.orgGenerations = make(map[string]int64, 1)
	}
	s.orgGenerations[organizationID] = generation
	return generation, nil
}

func (s *projectSession) projectPermissionGeneration(projectID string) (int64, error) {
	var orgID string
	if err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", projectID).Scan(&orgID); err != nil {
		return 0, err
	}
	return s.permissionGeneration(orgID)
}

const selectProject = `SELECT p.id,p.organization_id,p.name,p.lifecycle,p.default_locale,p.metadata_version,core_project_role(p.id,$2)
 FROM projects p JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=$2`

func scanProjectWithActive(row pgx.Row, principal string) (coreapi.Project, string, bool, error) {
	var p coreapi.Project
	var version, role string
	var active bool
	err := row.Scan(&p.ProjectId, &p.OrganizationId, &p.Name, &p.Lifecycle, &p.DefaultLocale, &version, &role, &active)
	p.Authorization = coreapi.AuthorizationContext{PrincipalId: principal, OrganizationId: p.OrganizationId, ProjectId: p.ProjectId, Role: coreapi.AuthorizationContextRole(role), SpaceId: nullable.NewNullNullable[string]()}
	return p, version, active, err
}

func scanProject(row pgx.Row, principal string) (coreapi.Project, string, error) {
	var p coreapi.Project
	var version, role string
	err := row.Scan(&p.ProjectId, &p.OrganizationId, &p.Name, &p.Lifecycle, &p.DefaultLocale, &version, &role)
	p.Authorization = coreapi.AuthorizationContext{PrincipalId: principal, OrganizationId: p.OrganizationId, ProjectId: p.ProjectId, Role: coreapi.AuthorizationContextRole(role), SpaceId: nullable.NewNullNullable[string]()}
	return p, version, err
}

// projectAdminGovernance is the shared Project administrator and archive write boundary.
func projectAdminGovernance(p coreapi.Project) *projectResponse {
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN")
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED")
	}
	return nil
}
func etag(p coreapi.Project, version string) string {
	return `"` + etagFromJSON(version, p) + `"`
}

func (s *projectSession) loadProject(id string, write bool) (coreapi.Project, string, *projectResponse, error) {
	var zero coreapi.Project
	if !idPattern.MatchString(id) {
		return zero, "", invalid("/projectId"), nil
	}
	var org string
	err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", id).Scan(&org)
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, "", nil, err
	}
	return s.loadProjectOfOrganization(id, org, write)
}

// loadProjectOfOrganization is loadProject for callers that already hold the
// owning Organization of the Project (read in the same transaction), skipping
// the identity lookup and the duplicate membership read.
func (s *projectSession) loadProjectOfOrganization(id, org string, write bool) (coreapi.Project, string, *projectResponse, error) {
	var zero coreapi.Project
	// A session or console-issued token only reaches its own Organization. The
	// check is in Go on purpose: core_project_role and the membership join below
	// know project memberships only, so a caller of another Organization who
	// also holds a Project role here must still be masked.
	if s.auth != nil && s.auth.OrganizationScope != nil && *s.auth.OrganizationScope != org {
		return zero, "", problem("NOT_FOUND"), nil
	}
	// selectProject joins the caller's Organization membership itself, in the
	// statement after the lock, so the membership read of organization() would
	// be a duplicate here.
	if reject, err := s.lockOrganization(org); reject != nil || err != nil {
		return zero, "", reject, err
	}
	lock := " FOR SHARE OF p"
	if write {
		lock = " FOR UPDATE OF p"
	}
	credID, sessID := "", ""
	checkAuth := s.auth != nil
	if s.auth != nil {
		credID = s.auth.CredentialID
		sessID = s.auth.SessionID
	}
	result, version, active, err := scanProjectWithActive(s.tx.QueryRow(s.ctx, `SELECT p.id,p.organization_id,p.name,p.lifecycle,p.default_locale,p.metadata_version,core_project_role(p.id,$2),
  (NOT $3::boolean OR (
    u.status='active'
    AND ($4='' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id=$4 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()))
    AND ($5='' OR EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id=$5 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()))
  ))
 FROM projects p
 JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=$2
 JOIN users u ON u.id=o.user_id
 WHERE p.id=$1 AND core_project_role(p.id,$2) IS NOT NULL`+lock, id, s.principal, checkAuth, credID, sessID), s.principal)
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, "", nil, err
	}
	if !active {
		return zero, "", problem("UNAUTHENTICATED"), nil
	}
	return result, version, nil, nil
}
func (s *projectSession) project(id string, write bool) (*projectResponse, error) {
	p, version, reject, err := s.loadProject(id, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if !write {
		return &projectResponse{status: 200, body: p, etag: etag(p, version)}, nil
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	body := s.wire.body
	if reject = validateBody(body, false); reject != nil {
		return reject, nil
	}
	headers := s.wire.request.Header.Values("If-Match")
	if len(headers) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(headers) != 1 || !etagPattern.MatchString(headers[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if headers[0] != etag(p, version) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if _, ok := body["name"]; ok {
		p.Name = field(body, "name")
	}
	if _, ok := body["defaultLocale"]; ok {
		p.DefaultLocale = normalizeLocale(field(body, "defaultLocale"))
	}
	version = randomSecretToken()
	_, err = s.tx.Exec(s.ctx, "UPDATE projects SET name=$2,default_locale=$3,metadata_version=$4 WHERE id=$1", id, p.Name, p.DefaultLocale, version)
	return &projectResponse{status: 200, body: p, etag: etag(p, version)}, err
}
func normalizeLocale(s string) string {
	// Normalize casing only; the contract deliberately accepts unregistered subtags.
	parts := strings.Split(strings.ToLower(s), "-")
	for i := 1; i < len(parts); i++ {
		if len(parts[i]) == 2 {
			parts[i] = strings.ToUpper(parts[i])
		} else if len(parts[i]) == 4 {
			parts[i] = strings.ToUpper(parts[i][:1]) + parts[i][1:]
		}
	}
	return strings.Join(parts, "-")
}
func validateBody(body map[string]json.RawMessage, create bool) *projectResponse {
	allowed := map[string]bool{"name": true, "defaultLocale": true}
	if create {
		allowed = map[string]bool{"organizationId": true, "name": true, "defaultLocale": true, "template": true}
	}
	if len(body) == 0 {
		return invalid("")
	}
	for k := range body {
		if !allowed[k] {
			return invalid("")
		}
	}
	if create {
		for _, k := range []string{"organizationId", "name", "defaultLocale"} {
			if _, ok := body[k]; !ok {
				return invalid("/" + k)
			}
		}
	}
	for _, k := range []string{"name", "defaultLocale", "organizationId", "template"} {
		raw, ok := body[k]
		if !ok {
			continue
		}
		var v string
		if json.Unmarshal(raw, &v) != nil || string(raw) == "null" {
			return invalid("/" + k)
		}
		switch k {
		case "name":
			if len(v) == 0 {
				return invalid("/name")
			}
		case "defaultLocale":
			if !localePattern.MatchString(v) {
				return invalid("/defaultLocale")
			}
		case "template":
			if v != "blank" {
				return invalid("/template")
			}
		default:
			if !idPattern.MatchString(v) {
				return invalid("/" + k)
			}
		}
	}
	return nil
}

func (s *projectSession) create() (*projectResponse, error) {
	// Creating a Project inserts its administrator project_memberships row.
	if err := s.markAclMutation(); err != nil {
		return nil, err
	}
	body := s.wire.body
	org := field(body, "organizationId")
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if reject = validateBody(body, true); reject != nil {
		return reject, nil
	}
	keys := s.wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	// A try-lock returns pending immediately instead of blocking concurrent intents.
	key := keys[0]
	var acquired bool
	err = s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", s.principal+":"+key).Scan(&acquired)
	if err != nil {
		return nil, err
	}
	if !acquired {
		return problem("IDEMPOTENCY_IN_PROGRESS"), nil
	}
	canonical, err := canonicalJSONBytes(body)
	if err != nil {
		return nil, err
	}
	fingerprint := digest(string(canonical))
	var storedFingerprint, projectID, storedETag string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,project_id,response_body,response_etag FROM project_create_requests
 WHERE principal_id=$1 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, key).Scan(&storedFingerprint, &projectID, &storedBody, &storedETag)
	if err == nil {
		// Reauthorize the result before exposing it, including archive on replay.
		p, version, reject, e := s.loadProject(projectID, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if p.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Project
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		if !reflect.DeepEqual(original.Authorization, p.Authorization) {
			original.Authorization = p.Authorization
			storedETag = etag(original, version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM project_create_requests WHERE principal_id=$1 AND request_key=$2", s.principal, key)
	if err != nil {
		return nil, err
	}
	id := newEntityID("p")
	version := randomSecretToken()
	_, err = s.tx.Exec(s.ctx, `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,$4,$5)`, id, org, field(body, "name"), normalizeLocale(field(body, "defaultLocale")), version)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, "INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'administrator')", id, s.principal)
	if err != nil {
		return nil, err
	}
	p, _, reject, err := s.loadProject(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	response := &projectResponse{status: 201, body: p, etag: etag(p, version)}
	b, err := json.Marshal(p)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO project_create_requests(principal_id,request_key,fingerprint,project_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6)`, s.principal, key, fingerprint, id, b, response.etag)
	return response, err
}

func (s *projectSession) list(q url.Values) (*projectResponse, error) {
	org := q.Get("organizationId")
	_, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if raw, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	generation, err := s.permissionGeneration(org)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("project-list", org)
	afterID := ""
	if cursor, present := q["cursor"]; present {
		keys, cursorReject := s.decodeKeysetCursor(cursor[0], "project-list", org, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		afterID = keys[0]
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int
 FROM projects p JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=$2
 WHERE p.organization_id=$1 AND core_project_role(p.id,$2) IS NOT NULL`, org, s.principal).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, selectProject+` WHERE p.organization_id=$1 AND core_project_role(p.id,$2) IS NOT NULL AND ($3='' OR p.id COLLATE "C" > $3 COLLATE "C") ORDER BY p.id COLLATE "C" LIMIT $4 FOR SHARE OF p`, org, s.principal, afterID, limit+1)
	if err != nil {
		return nil, err
	}
	items := []coreapi.Project{}
	for rows.Next() {
		p, _, e := scanProject(rows, s.principal)
		if e != nil {
			rows.Close()
			return nil, e
		}
		items = append(items, p)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	result := coreapi.ProjectList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if len(items) > limit {
		result.Items = items[:limit]
		last := result.Items[limit-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("project-list", org, generation, limit, filterDigest, last.ProjectId))
	}
	return &projectResponse{status: 200, body: result}, nil
}
