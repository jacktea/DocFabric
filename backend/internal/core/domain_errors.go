package core

import (
	"errors"
	"fmt"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// ErrLockOrderViolation reports an attempt to acquire a coarse lock after a
// finer lock in the same DomainTx (violating Organization -> Project -> Space
// -> Resource -> Variant ordering).
var ErrLockOrderViolation = errors.New("lock hierarchy order violated")

// FieldViolation identifies a single transport-neutral input field failure.
type FieldViolation struct {
	Pointer string `json:"pointer"`
	Code    string `json:"code"`
}

// DocumentConflictDetail preserves the full structured conflict context for
// optimistic concurrency failures on a Document WorkingCopy.
type DocumentConflictDetail struct {
	Status                   int
	Comparable               bool
	ExpectedApprovedRevision nullable.Nullable[coreapi.NullableRevisionNumber]
	LatestWorkingCopy        coreapi.WorkingCopy
	ApprovedBase             nullable.Nullable[coreapi.Revision]
}

// FaqConflictDetail preserves the full structured conflict context for
// optimistic concurrency failures on an FAQ WorkingCopy.
type FaqConflictDetail struct {
	Status                   int
	Comparable               bool
	ExpectedApprovedRevision nullable.Nullable[coreapi.NullableRevisionNumber]
	LatestWorkingCopy        coreapi.FaqWorkingCopy
	ApprovedBase             nullable.Nullable[coreapi.FaqRevision]
}

// DomainError is a transport-free business error returned by DomainRuntime and
// DomainTx operations. Adapters translate it losslessly to REST Problem+JSON or
// MCP ToolError responses without re-encoding HTTP concepts inside the domain.
type DomainError struct {
	Code             string
	Title            string
	Message          string
	Slug             string
	Status           int
	Fields           []FieldViolation
	CurrentETag      string
	LossyBlocks      []string
	ForbiddenUserIDs []string
	ReadOnlyToken    bool
	DocumentConflict *DocumentConflictDetail
	FaqConflict      *FaqConflictDetail
	UnresolvedCount  *int
	Cause            error
}

func (e *DomainError) Error() string {
	if e == nil {
		return ""
	}
	msg := strings.TrimSpace(e.Message)
	if msg == "" {
		msg = strings.TrimSpace(e.Title)
	}
	if msg == "" {
		return e.Code
	}
	if e.Code == "" {
		return msg
	}
	return fmt.Sprintf("%s: %s", e.Code, msg)
}

func (e *DomainError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

func asDomainError(err error) (*DomainError, bool) {
	var dErr *DomainError
	if errors.As(err, &dErr) {
		return dErr, true
	}
	return nil, false
}

type problemDef struct {
	status      int
	title, slug string
}

var domainProblemCatalog = map[string]problemDef{
	"MALFORMED_REQUEST":                     {400, "Malformed request", "malformed-request"},
	"INVALID_CURSOR":                        {400, "Cursor unavailable", "invalid-cursor"},
	"UNAUTHENTICATED":                       {401, "Authentication required", "unauthenticated"},
	"FORBIDDEN":                             {403, "Action denied", "forbidden"},
	"NOT_FOUND":                             {404, "Resource unavailable", "not-found"},
	"ACTIVATION_CONFLICT":                   {409, "Active candidate changed", "activation-conflict"},
	"PREVIEW_STALE":                         {409, "Draft preview is stale", "preview-stale"},
	"ASSET_CLEANUP_STATE":                   {409, "Cleanup action unavailable", "asset-cleanup-state"},
	"ASSET_FOLDER_NAME_CONFLICT":            {409, "Folder name already used", "asset-folder-name-conflict"},
	"ASSET_FOLDER_NOT_EMPTY":                {409, "Folder still holds assets", "asset-folder-not-empty"},
	"BUILD_NOT_READY":                       {409, "Build artifact is not ready", "build-not-ready"},
	"ARCHIVED":                              {409, "Resource is archived", "archived"},
	"IDEMPOTENCY_KEY_REUSED":                {409, "Key already used for another request", "idempotency-key-reused"},
	"IDEMPOTENCY_IN_PROGRESS":               {409, "Request in progress", "idempotency-in-progress"},
	"API_DEFINITION_SLUG_EXISTS":            {409, "API definition slug already exists", "api-definition-slug-exists"},
	"API_DEFINITION_HAS_REVISIONS":          {409, "API definition has revisions", "api-definition-has-revisions"},
	"RESOURCE_CONFLICT":                     {412, "Resource changed", "resource-conflict"},
	"VALIDATION_FAILED":                     {422, "Invalid input", "validation-failed"},
	"PRECONDITION_REQUIRED":                 {428, "If-Match required", "precondition-required"},
	"LAST_ADMINISTRATOR":                    {409, "Last administrator required", "last-administrator"},
	"MEMBERSHIP_EXISTS":                     {409, "Membership already exists", "membership-exists"},
	"INTERNAL_ERROR":                        {500, "Internal error", "internal-error"},
	"EDITORIAL_CONFLICT":                    {409, "Editorial context changed", "editorial-conflict"},
	"UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL": {409, "Unresolved annotations block approval", "unresolved-annotations-block-approval"},
	"STORAGE_UNAVAILABLE":                   {503, "Object storage unavailable", "storage-unavailable"},
	"SEARCH_UNAVAILABLE":                    {503, "Search service unavailable", "search-unavailable"},
	// P7-T003 identity (ADR-040).
	"REDIRECT_URI_NOT_ALLOWED":       {400, "Return address not allowed", "redirect-uri-not-allowed"},
	"OIDC_STATE_INVALID":             {400, "Login state invalid", "oidc-state-invalid"},
	"ACCOUNT_NOT_LINKED":             {403, "Account not linked", "account-not-linked"},
	"ORGANIZATION_ACCESS_DENIED":     {403, "Organization access denied", "organization-access-denied"},
	"OIDC_TOKEN_INVALID":             {403, "Identity assertion rejected", "oidc-token-invalid"},
	"IDENTITY_PROVIDER_EXISTS":       {409, "Identity provider already configured", "identity-provider-exists"},
	"IDENTITY_PROVIDER_HAS_ACCOUNTS": {409, "Identity provider has linked accounts", "identity-provider-has-accounts"},
	"IDENTITY_PROVIDER_DISABLED":     {409, "Identity provider disabled", "identity-provider-disabled"},
	"SUBJECT_ALREADY_LINKED":         {409, "Subject already linked", "subject-already-linked"},
	// P7-T008/P7-T009 local accounts, sessions and Organization tokens (ADR-043).
	"TOO_MANY_ATTEMPTS":                  {429, "Too many login attempts", "too-many-attempts"},
	"LOGIN_SELECTION_INVALID":            {401, "Login selection invalid", "login-selection-invalid"},
	"PASSWORD_CHANGE_REQUIRED":           {403, "Password change required", "password-change-required"},
	"PASSWORD_NOT_SET":                   {409, "No local password", "password-not-set"},
	"EMAIL_EXISTS":                       {409, "Email already exists", "email-exists"},
	"USERNAME_EXISTS":                    {409, "Username already exists", "username-exists"},
	"USER_HAS_OTHER_ORGANIZATIONS":       {409, "Account belongs to another Organization", "user-has-other-organizations"},
	"CANNOT_DISABLE_SELF":                {409, "Cannot disable the current account", "cannot-disable-self"},
	"SELF_PASSWORD_RESET":                {409, "Use self-service password change", "self-password-reset"},
	"ORGANIZATION_SWITCH_REQUIRES_LOGIN": {409, "Re-authentication required", "organization-switch-requires-login"},
	"OWNER_NOT_MEMBER":                   {409, "Token owner is not a member", "owner-not-member"},
	"API_TOKEN_NOT_REVOKED":              {409, "API token is not revoked", "api-token-not-revoked"},
	// P3-T020 SiteRuntime, SiteEntrypoint and Site slug conflicts (ADR-053).
	"DEFAULT_RUNTIME_REQUIRED":   {409, "Default site runtime required", "default-runtime-required"},
	"ENTRYPOINT_CONFLICT":        {409, "Site entrypoint already exists", "entrypoint-conflict"},
	"ENTRYPOINT_REVOKED":         {409, "Site entrypoint is revoked", "entrypoint-revoked"},
	"ENTRYPOINT_NOT_REVOKED":     {409, "Site entrypoint is not revoked", "entrypoint-not-revoked"},
	"ENTRYPOINT_RELEASED":        {409, "Site entrypoint is released", "entrypoint-released"},
	"ENTRYPOINT_NOT_VERIFIED":    {409, "Site entrypoint is not verified", "entrypoint-not-verified"},
	"ENTRYPOINT_MANAGED_DERIVED": {409, "Managed default entrypoint is derived from the Site slug", "entrypoint-managed-derived"},
	"SITE_SLUG_EXISTS":           {409, "Site slug already exists", "site-slug-exists"},
	// P2-T074 Space unified tree & Document variant conflicts (ADR-056).
	"FOLDER_NOT_EMPTY":       {409, "Folder is not empty", "folder-not-empty"},
	"NODE_IN_USE":            {409, "Node is referenced by a Site configuration", "node-in-use"},
	"VARIANT_ALREADY_EXISTS": {409, "Locale variant already exists", "variant-already-exists"},
	// P2-T087 Content two-stage deletion & trash conflicts (ADR-060).
	"LAST_ACTIVE_VARIANT": {409, "Cannot delete the last active locale variant", "last-active-variant"},
	"NOT_IN_TRASH":        {409, "Resource is not in trash", "not-in-trash"},
	"ALREADY_IN_TRASH":    {409, "Resource is already in trash", "already-in-trash"},
	// Publication deletion conflicts.
	"PUBLICATION_IN_USE":            {409, "Publication or build is currently active", "publication-in-use"},
	"PUBLICATION_BUILD_IN_PROGRESS": {409, "Publication build is in progress", "publication-build-in-progress"},
	// P2-T106 document export & transfer job errors (ADR-061 D2/D3).
	"EXPORT_EMPTY_SCOPE":            {422, "Nothing to export", "export-empty-scope"},
	"EXPORT_RENDERER_UNAVAILABLE":   {503, "PDF renderer unavailable", "export-renderer-unavailable"},
	"TRANSFER_ARTIFACT_EXPIRED":     {410, "Artifact expired", "transfer-artifact-expired"},
	"TRANSFER_ARTIFACT_UNAVAILABLE": {409, "Artifact not ready", "transfer-artifact-unavailable"},
	"TRANSFER_JOB_NOT_CANCELLABLE":  {409, "Transfer job cannot be cancelled", "transfer-job-not-cancellable"},
	"TRANSFER_JOB_NOT_DELETABLE":    {409, "Transfer record cannot be deleted", "transfer-job-not-deletable"},
	// P9-T002/T003 AI foundation & authoring errors (ADR-059).
	"AI_JOB_NOT_CANCELLABLE": {409, "AI job cannot be cancelled in its current state", "ai-job-not-cancellable"},
	"AI_JOB_NOT_APPLICABLE":  {409, "AI job result cannot be applied in its current state", "ai-job-not-applicable"},
	"AI_FEATURE_DISABLED":    {403, "AI feature disabled", "ai-feature-disabled"},
	"AI_RATE_LIMITED":        {429, "AI request rate limit exceeded", "ai-rate-limited"},
	"AI_UNAVAILABLE":         {503, "AI provider unavailable", "ai-unavailable"},
	// P9-T013 Phase 9 stage 2 cross-entity generation (ADR-063).
	"AI_JOB_ALREADY_APPLIED":  {409, "AI job result already applied", "ai-job-already-applied"},
	"AI_SOURCE_SCOPE_INVALID": {422, "AI source scope is invalid or unavailable", "ai-source-scope-invalid"},
	// P2-T115/P2-T116 document inline annotations & @mention problems (ADR-062).
	"ANNOTATION_ROOT_COMMENT_UNDELETABLE": {409, "Root annotation comment cannot be deleted directly", "annotation-root-comment-undeletable"},
	"ANNOTATION_MENTION_FORBIDDEN":        {422, "One or more mentioned users cannot access this document", "annotation-mention-forbidden"},
	// P2-T123 drawing board validation problems (ADR-064).
	"DRAWING_SCHEMA_INVALID": {422, "Drawing schema is invalid", "drawing-schema-invalid"},
	"DRAWING_SVG_UNSAFE":     {422, "Drawing SVG failed safety validation", "drawing-svg-unsafe"},
	// P3-T044/P3-T045 Site redirect validation & conflict problems (ADR-068).
	"SITE_REDIRECT_CONFLICT":       {409, "Site redirect source path already exists", "site-redirect-conflict"},
	"SITE_REDIRECT_CYCLE":          {422, "Site redirect forms a cycle", "site-redirect-cycle"},
	"SITE_REDIRECT_LIMIT_EXCEEDED": {422, "Site redirect rule limit exceeded", "site-redirect-limit-exceeded"},
	// P2-T155 native lossless package (.dfpkg) import problems (ADR-078).
	"PACKAGE_INTEGRITY_FAILED":    {422, "Package integrity check failed", "package-integrity-failed"},
	"INVALID_PACKAGE_STRUCTURE":   {422, "Invalid native package structure", "invalid-package-structure"},
	"UNSUPPORTED_PACKAGE_VERSION": {422, "Unsupported native package version", "unsupported-package-version"},
	"INVALID_PACKAGE_KIND":        {422, "Invalid native package kind for target", "invalid-package-kind"},
	"TRANSFER_LIMIT_EXCEEDED":     {422, "Transfer limit exceeded", "transfer-limit-exceeded"},
	// P8-T037 observability operations (ADR-080 D2/D3).
	"AUDIT_EXPORT_LIMIT_EXCEEDED":     {422, "Audit export limit exceeded", "audit-export-limit-exceeded"},
	"OUTBOX_REPLAY_UNSUPPORTED_EVENT": {409, "Outbox event cannot be replayed", "outbox-replay-unsupported"},
	"OUTBOX_EVENT_NOT_DEAD":           {409, "Outbox event is not a dead letter", "outbox-event-not-dead"},
	"SUBSCRIPTION_DISABLED":           {409, "Subscription is disabled", "subscription-disabled"},
	"WEBHOOK_DELIVERY_NOT_REPLAYABLE": {409, "Webhook delivery is not replayable", "webhook-delivery-not-replayable"},
}

func domainProblem(code string) *DomainError {
	d, ok := domainProblemCatalog[code]
	if !ok {
		d = problemDef{status: 500, title: "Internal error", slug: "internal-error"}
	}
	return &DomainError{
		Code:   code,
		Title:  d.title,
		Status: d.status,
		Slug:   d.slug,
	}
}

func domainInvalid(pointer string) *DomainError {
	return domainValidation(pointer, "invalid", "")
}

func domainValidation(pointer, fieldCode, msg string) *DomainError {
	err := domainProblem("VALIDATION_FAILED")
	if msg != "" {
		err.Message = msg
	}
	err.Fields = []FieldViolation{{Pointer: pointer, Code: fieldCode}}
	return err
}

func domainReadOnlyToken() *DomainError {
	err := domainProblem("FORBIDDEN")
	err.ReadOnlyToken = true
	err.Message = "API token accessScope is read_only; write tools are forbidden"
	return err
}

func domainPreconditionFailed(msg, currentETag string) *DomainError {
	err := domainProblem("RESOURCE_CONFLICT")
	err.Message = msg
	err.CurrentETag = currentETag
	return err
}

func domainLossyOverwrite(lossy []string) *DomainError {
	return &DomainError{
		Code:        "LOSSY_OVERWRITE",
		Title:       "Lossy overwrite confirmation required",
		Message:     "Existing draft contains rich blocks that cannot round-trip through Markdown; pass confirmLossyOverwrite=true to overwrite",
		Slug:        "lossy-overwrite",
		Status:      409,
		LossyBlocks: append([]string(nil), lossy...),
	}
}

func domainMentionForbidden(forbiddenUserIDs []string) *DomainError {
	err := domainProblem("ANNOTATION_MENTION_FORBIDDEN")
	err.ForbiddenUserIDs = append([]string(nil), forbiddenUserIDs...)
	return err
}
