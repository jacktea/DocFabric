package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
	"github.com/oapi-codegen/nullable"
)

// domainRuntime constructs a DomainRuntime wired with the API's infrastructure
// and HTTP external image fetcher adapter.
func (a *API) domainRuntime() *DomainRuntime {
	return &DomainRuntime{
		db:                  a.db,
		objects:             a.objectExecutor(),
		search:              a.search,
		metrics:             a.metrics,
		cursorSecret:        a.cursorSecret,
		cursorTTL:           &a.cursorTTL,
		identitySecret:      a.identity.SecretKey,
		rendererSecret:      a.renderer.Secret,
		imageFetcher:        httpExternalImageFetcher{client: a.assetFetchHTTPClient},
		inlineDocumentLinks: a.inlineDocumentLinks,
		resolveOrgEmbedding: a.resolveOrgEmbeddingFromRow,
		embedQuery:          a.embedQueryVector,
	}
}

type httpExternalImageFetcher struct {
	client *http.Client
}

func (f httpExternalImageFetcher) ValidateAndFetch(ctx context.Context, rawURL string, overrideName *string) (FetchedExternalImage, *DomainError, error) {
	allowTestLoopback := f.client != nil
	_, normalizedURL, urlErr := validateExternalImageURL(rawURL, allowTestLoopback, allowTestLoopback)
	if urlErr != nil {
		if errors.Is(urlErr, ai.ErrSSRFBlocked) {
			return FetchedExternalImage{}, projectResponseToDomainErr(mediaValidationProblem("/url", "ssrf_blocked")), nil
		}
		return FetchedExternalImage{}, projectResponseToDomainErr(mediaValidationProblem("/url", "invalid_url")), nil
	}
	client := f.client
	if client == nil {
		client = newExternalImageHTTPClient(externalImageFetchTimeout)
	}
	fetched, fetchReject := fetchAndValidateExternalImage(ctx, client, normalizedURL)
	if fetchReject != nil {
		return FetchedExternalImage{}, projectResponseToDomainErr(fetchReject), nil
	}
	name := ""
	if overrideName != nil && strings.TrimSpace(*overrideName) != "" {
		name = strings.TrimSpace(*overrideName)
	} else {
		name = deriveImportedAssetName(fetched.finalURL, fetched.mediaType)
	}
	sum := sha256.Sum256(fetched.data)
	return FetchedExternalImage{
		Name:      name,
		MediaType: fetched.mediaType,
		Data:      fetched.data,
		SHA256:    hex.EncodeToString(sum[:]),
	}, nil, nil
}

// callerAuthFromHTTP wraps HTTP session/bearer + CSRF authentication for use
// inside DomainRuntime without leaking net/http into domain_*.go.
func (a *API) callerAuthFromHTTP(req *http.Request, allowPasswordChange bool) CallerAuth {
	return CallerAuth{
		AllowPasswordChange: allowPasswordChange,
		Resolve: func(ctx context.Context, q rowQuerier, _ bool) (*CallerPrincipal, *DomainError, error) {
			auth, reject, err := a.httpKernel().authenticateQuery(ctx, q, req, httpAuthOptions{
				requireCSRF:    true,
				passwordExempt: allowPasswordChange,
			})
			if err != nil {
				return nil, nil, err
			}
			if reject != nil {
				return nil, projectResponseToDomainErr(reject), nil
			}
			return &CallerPrincipal{
				UserID:             auth.UserID,
				DisplayName:        auth.DisplayName,
				Email:              auth.Email,
				OrganizationScope:  auth.OrganizationScope,
				Method:             auth.Method,
				AccessScope:        auth.AccessScope,
				SessionID:          auth.SessionID,
				CredentialID:       auth.CredentialID,
				MustChangePassword: auth.MustChangePassword,
			}, nil, nil
		},
	}
}

// callerAuthFromMCP extracts the verified bearer token and caller UserID from
// MCP request context without referencing net/http inside domain_*.go.
func callerAuthFromMCP(ctx context.Context, caller mcp.CallerContext) CallerAuth {
	token, _ := ctx.Value(mcpTokenContextKey{}).(string)
	return CallerAuth{
		BearerToken:    token,
		ExpectedUserID: caller.UserID,
		MissingTokenError: &DomainError{
			Code:    "MCP_BEARER_MISSING",
			Title:   "Bearer credential missing",
			Message: "Bearer credential missing",
			Status:  http.StatusForbidden,
		},
	}
}

// domainErrToProjectResponse translates a lossless *DomainError into the REST
// Problem+JSON / structured conflict response expected by HTTP callers.
func domainErrToProjectResponse(dErr *DomainError) *projectResponse {
	if dErr == nil {
		return nil
	}
	if dErr.DocumentConflict != nil {
		c := dErr.DocumentConflict
		return &projectResponse{
			status: c.Status,
			body: coreapi.DocumentConflict{
				Type:    coreapi.DocumentConflictTypeUrnDocfabricProblemDocumentConflict,
				Title:   coreapi.DocumentConflictTitleDocumentChanged,
				Code:    coreapi.DocumentConflictCodeDOCUMENTCONFLICT,
				Status:  coreapi.DocumentConflictStatus(c.Status),
				TraceId: newTraceID(),
				Conflict: coreapi.ConflictContext{
					DocumentId:               c.LatestWorkingCopy.DocumentId,
					Locale:                   c.LatestWorkingCopy.Locale,
					ExpectedApprovedRevision: c.ExpectedApprovedRevision,
					LatestWorkingCopy:        c.LatestWorkingCopy,
					LatestETag:               strconv.Quote(c.LatestWorkingCopy.WorkingCopyVersion),
					ApprovedBase:             c.ApprovedBase,
					Comparable:               c.Comparable,
				},
			},
		}
	}
	if dErr.FaqConflict != nil {
		c := dErr.FaqConflict
		return &projectResponse{
			status: c.Status,
			body: coreapi.FaqConflict{
				Type:    "urn:docfabric:problem:faq-conflict",
				Title:   "FAQ changed",
				Code:    "FAQ_CONFLICT",
				Status:  coreapi.FaqConflictStatus(c.Status),
				TraceId: newTraceID(),
				Conflict: coreapi.FaqConflictContext{
					FaqId:                    c.LatestWorkingCopy.FaqId,
					Locale:                   c.LatestWorkingCopy.Locale,
					ExpectedApprovedRevision: c.ExpectedApprovedRevision,
					LatestWorkingCopy:        c.LatestWorkingCopy,
					LatestETag:               strconv.Quote(c.LatestWorkingCopy.WorkingCopyVersion),
					ApprovedBase:             c.ApprovedBase,
					Comparable:               c.Comparable,
				},
			},
		}
	}
	if dErr.ReadOnlyToken {
		return problem("FORBIDDEN")
	}
	code := dErr.Code
	if code == "" {
		code = "INTERNAL_ERROR"
	}
	resp := problem(code)
	if m, ok := resp.body.(map[string]any); ok {
		if len(dErr.Fields) > 0 {
			errs := make([]map[string]string, len(dErr.Fields))
			for i, f := range dErr.Fields {
				errs[i] = map[string]string{"pointer": f.Pointer, "code": f.Code}
			}
			m["errors"] = errs
		}
		if len(dErr.ForbiddenUserIDs) > 0 {
			m["forbiddenUserIds"] = append([]string(nil), dErr.ForbiddenUserIDs...)
		}
		if dErr.UnresolvedCount != nil {
			m["unresolvedCount"] = *dErr.UnresolvedCount
		}
	}
	return resp
}

// domainErrToToolError translates a lossless *DomainError into the MCP ToolError
// format preserving precondition ETags, lossy block confirmation, and mention details.
func domainErrToToolError(dErr *DomainError) *mcp.ToolError {
	if dErr == nil {
		return nil
	}
	if dErr.ReadOnlyToken {
		return &mcp.ToolError{
			Code:      mcp.ToolErrTokenScopeReadOnly,
			Message:   nonEmpty(dErr.Message, "API token accessScope is read_only; write tools are forbidden"),
			Retryable: false,
		}
	}
	if dErr.Code == "MCP_BEARER_MISSING" {
		return &mcp.ToolError{
			Code:      mcp.ToolErrForbidden,
			Message:   nonEmpty(dErr.Message, "Bearer credential missing"),
			Retryable: false,
		}
	}
	if dErr.Code == "LOSSY_OVERWRITE" {
		return mcpLossyOverwriteError(dErr.LossyBlocks)
	}
	if dErr.DocumentConflict != nil {
		tag := strconv.Quote(dErr.DocumentConflict.LatestWorkingCopy.WorkingCopyVersion)
		return mcpPreconditionFailedError("WorkingCopy etag does not match; re-read get_document before retrying", tag)
	}
	if dErr.FaqConflict != nil {
		tag := strconv.Quote(dErr.FaqConflict.LatestWorkingCopy.WorkingCopyVersion)
		return mcpPreconditionFailedError("WorkingCopy etag does not match; re-read get_faq before retrying", tag)
	}
	if dErr.CurrentETag != "" && (dErr.Status == http.StatusPreconditionFailed || dErr.Code == "RESOURCE_CONFLICT") {
		return mcpPreconditionFailedError(nonEmpty(dErr.Message, "Precondition failed"), dErr.CurrentETag)
	}
	switch dErr.Status {
	case http.StatusUnauthorized:
		return toolNotFoundError()
	case http.StatusNotFound:
		return toolNotFoundError()
	case http.StatusForbidden:
		if dErr.Code == "PASSWORD_CHANGE_REQUIRED" {
			return &mcp.ToolError{
				Code:      mcp.ToolErrForbidden,
				Message:   "Password change required",
				Retryable: false,
			}
		}
		return &mcp.ToolError{
			Code:      mcp.ToolErrForbidden,
			Message:   "Action denied",
			Retryable: false,
		}
	case http.StatusPreconditionFailed:
		return &mcp.ToolError{
			Code:      mcp.ToolErrPreconditionFailed,
			Message:   nonEmpty(dErr.Title, "Precondition failed"),
			Retryable: true,
		}
	case http.StatusConflict:
		if dErr.Code == "ARCHIVED" {
			return &mcp.ToolError{
				Code:      mcp.ToolErrArchived,
				Message:   "Resource is archived",
				Retryable: false,
			}
		}
		var conflictDetails any
		if dErr.Code != "" {
			conflictDetails = map[string]any{"reason": dErr.Code}
		}
		return &mcp.ToolError{
			Code:      mcp.ToolErrValidationFailed,
			Message:   nonEmpty(dErr.Title, "Conflict"),
			Retryable: false,
			Details:   conflictDetails,
		}
	case http.StatusTooManyRequests:
		return &mcp.ToolError{
			Code:      mcp.ToolErrRateLimited,
			Message:   nonEmpty(dErr.Title, "Rate limited"),
			Retryable: true,
		}
	case http.StatusServiceUnavailable:
		var unavailableDetails any
		if dErr.Code != "" {
			unavailableDetails = map[string]any{"reason": dErr.Code}
		}
		return &mcp.ToolError{
			Code:      mcp.ToolErrSearchUnavailable,
			Message:   nonEmpty(dErr.Title, "Service unavailable"),
			Retryable: true,
			Details:   unavailableDetails,
		}
	default:
		if dErr.Code == "INVALID_CURSOR" {
			return &mcp.ToolError{
				Code:      mcp.ToolErrValidationFailed,
				Message:   "Cursor unavailable or expired",
				Retryable: false,
				Details:   map[string]any{"reason": "INVALID_CURSOR"},
			}
		}
		if dErr.Code == "ANNOTATION_MENTION_FORBIDDEN" {
			mentionDetails := map[string]any{"reason": "ANNOTATION_MENTION_FORBIDDEN"}
			if len(dErr.ForbiddenUserIDs) > 0 {
				mentionDetails["forbiddenUserIds"] = append([]string(nil), dErr.ForbiddenUserIDs...)
			}
			return &mcp.ToolError{
				Code:      mcp.ToolErrForbidden,
				Message:   nonEmpty(dErr.Title, "One or more mentioned users cannot access this document"),
				Retryable: false,
				Details:   mentionDetails,
			}
		}
		var details any
		if len(dErr.Fields) > 0 {
			errs := make([]map[string]string, len(dErr.Fields))
			for i, f := range dErr.Fields {
				errs[i] = map[string]string{"pointer": f.Pointer, "code": f.Code}
			}
			details = map[string]any{"errors": errs}
		}
		msg := nonEmpty(dErr.Message, nonEmpty(dErr.Title, "Invalid input"))
		return &mcp.ToolError{
			Code:      mcp.ToolErrValidationFailed,
			Message:   msg,
			Retryable: false,
			Details:   details,
		}
	}
}

// projectResponseToDomainErr wraps legacy helper *projectResponse errors into a
// DomainError so helpers not yet converted can still surface cleanly.
func projectResponseToDomainErr(resp *projectResponse) *DomainError {
	if resp == nil {
		return nil
	}
	if docConflict, ok := resp.body.(coreapi.DocumentConflict); ok {
		return &DomainError{
			Code:   "DOCUMENT_CONFLICT",
			Title:  string(docConflict.Title),
			Status: int(docConflict.Status),
			DocumentConflict: &DocumentConflictDetail{
				Status:                   int(docConflict.Status),
				Comparable:               docConflict.Conflict.Comparable,
				ExpectedApprovedRevision: docConflict.Conflict.ExpectedApprovedRevision,
				LatestWorkingCopy:        docConflict.Conflict.LatestWorkingCopy,
				ApprovedBase:             docConflict.Conflict.ApprovedBase,
			},
		}
	}
	if faqConflict, ok := resp.body.(coreapi.FaqConflict); ok {
		return &DomainError{
			Code:   "FAQ_CONFLICT",
			Title:  string(faqConflict.Title),
			Status: int(faqConflict.Status),
			FaqConflict: &FaqConflictDetail{
				Status:                   int(faqConflict.Status),
				Comparable:               faqConflict.Conflict.Comparable,
				ExpectedApprovedRevision: faqConflict.Conflict.ExpectedApprovedRevision,
				LatestWorkingCopy:        faqConflict.Conflict.LatestWorkingCopy,
				ApprovedBase:             faqConflict.Conflict.ApprovedBase,
			},
		}
	}
	dErr := &DomainError{
		Status: resp.status,
	}
	if m, ok := resp.body.(map[string]any); ok {
		dErr.Code, _ = m["code"].(string)
		dErr.Title, _ = m["title"].(string)
		if errs, ok := m["errors"].([]map[string]string); ok {
			fields := make([]FieldViolation, len(errs))
			for i, item := range errs {
				fields[i] = FieldViolation{Pointer: item["pointer"], Code: item["code"]}
			}
			dErr.Fields = fields
		}
		if ids, ok := m["forbiddenUserIds"].([]string); ok {
			dErr.ForbiddenUserIDs = append([]string(nil), ids...)
		}
	}
	if dErr.Code == "" {
		dErr.Code = "INTERNAL_ERROR"
	}
	return dErr
}

// mapDomainResultToTool maps (res, err) returned by a DomainRuntime operation to
// an MCP tool response / *mcp.ToolError.
func mapDomainResultToTool(res any, err error) (any, error) {
	if err == nil {
		return res, nil
	}
	var tErr *mcp.ToolError
	if errors.As(err, &tErr) {
		return nil, tErr
	}
	if dErr, ok := asDomainError(err); ok {
		if dErr.Status >= http.StatusInternalServerError && dErr.Status != http.StatusServiceUnavailable {
			return nil, dErr
		}
		return nil, domainErrToToolError(dErr)
	}
	return nil, err
}

// domainErrToHTTPProblem translates a *DomainError cleanly to *mcp.HTTPError for
// bearer lookup paths.
func domainErrToMCPHTTPError(dErr *DomainError) *mcp.HTTPError {
	if dErr == nil {
		return nil
	}
	switch dErr.Code {
	case "PASSWORD_CHANGE_REQUIRED":
		return &mcp.HTTPError{
			Status: http.StatusForbidden,
			Code:   "PASSWORD_CHANGE_REQUIRED",
			Title:  "Password change required",
		}
	default:
		return &mcp.HTTPError{
			Status:          http.StatusUnauthorized,
			Code:            "UNAUTHENTICATED",
			Title:           "Authentication required",
			WWWAuthenticate: "Bearer",
		}
	}
}

func restIdempotencyKey(req *http.Request) string {
	if req == nil {
		return ""
	}
	keys := req.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return ""
	}
	return keys[0]
}

func parseIfMatchPrecondition(req *http.Request) (tag string, has bool, count int) {
	if req == nil {
		return "", false, 0
	}
	headers := req.Header.Values("If-Match")
	if len(headers) == 0 {
		return "", false, 0
	}
	return headers[0], true, len(headers)
}

func (a *API) restAuthForOp(operation string, wire *projectWire) CallerAuth {
	auth := a.callerAuthFromHTTP(wire.request, passwordChangeExempt(operation))
	auth.AfterAuth = func() *DomainError {
		query, reject := validateAllowedQuery(operation, wire.request)
		if reject != nil {
			return projectResponseToDomainErr(reject)
		}
		if operation == "document-get" && query.Has("projectId") && !idPattern.MatchString(query.Get("projectId")) {
			return projectResponseToDomainErr(invalid("/projectId"))
		}
		return nil
	}
	return auth
}

func finishDomainHTTP(wire *projectWire, operation string, resp *projectResponse, err error) (*projectResponse, bool, error) {
	if err != nil {
		if dErr, ok := asDomainError(err); ok {
			return domainErrToProjectResponse(dErr), true, nil
		}
		return nil, true, err
	}
	if resp != nil && resp.status == http.StatusOK && resp.deferred == nil &&
		conditionalGET[operation] && wire != nil && wire.request != nil &&
		(wire.request.Method == http.MethodGet || wire.request.Method == http.MethodHead) &&
		resp.etag != "" && wire.request.Header.Get("If-None-Match") == resp.etag {
		resp = notModifiedResponse(resp.etag, "")
	}
	return resp, true, nil
}

func parseEditorialActionREST(body map[string]json.RawMessage) (parsedEditorialActionInput, *DomainError) {
	var zero parsedEditorialActionInput
	for k := range body {
		if !slices.Contains([]string{"action", "revision", "expectedApprovedRevision", "reason", "reviewerUserId"}, k) {
			return zero, domainInvalid("")
		}
	}
	action := field(body, "action")
	if !slices.Contains([]string{"submit", "approve", "return", "archive"}, action) {
		return zero, domainInvalid("/action")
	}
	target, ok := revisionInput(body, "revision")
	if !ok || (action == "archive") != target.IsNull() {
		return zero, domainInvalid("/revision")
	}
	expected, ok := revisionInput(body, "expectedApprovedRevision")
	if !ok {
		return zero, domainInvalid("/expectedApprovedRevision")
	}
	var reason *string
	if raw, has := body["reason"]; has {
		var text string
		if json.Unmarshal(raw, &text) != nil || strings.TrimSpace(text) == "" || utf8.RuneCountInString(text) > 4000 {
			return zero, domainInvalid("/reason")
		}
		reason = &text
	}
	if action == "return" && reason == nil {
		return zero, domainInvalid("/reason")
	}
	var reviewer *string
	if raw, has := body["reviewerUserId"]; has {
		if action != "submit" && string(raw) != "null" {
			return zero, domainInvalid("/reviewerUserId")
		}
		if action == "submit" && string(raw) != "null" {
			id := field(body, "reviewerUserId")
			if !idPattern.MatchString(id) {
				return zero, domainInvalid("/reviewerUserId")
			}
			reviewer = &id
		}
	}
	return parsedEditorialActionInput{
		action:   action,
		revision: target,
		expected: expected,
		reason:   reason,
		reviewer: reviewer,
	}, nil
}

func (a *API) dispatchDomainOperation(ctx context.Context, wire *projectWire, operation, id string, request any) (*projectResponse, bool, error) {
	if wire == nil || wire.request == nil {
		return nil, false, nil
	}
	auth := a.restAuthForOp(operation, wire)
	query, _ := url.ParseQuery(wire.request.URL.RawQuery)
	rt := a.domainRuntime()

	switch operation {
	case "create":
		res, err := rt.CreateProject(ctx, auth, CreateProjectInput{
			OrganizationID: field(wire.body, "organizationId"),
			Name:           field(wire.body, "name"),
			DefaultLocale:  field(wire.body, "defaultLocale"),
			IdempotencyKey: restIdempotencyKey(wire.request),
			Fingerprint:    canonicalFingerprint(wire.body),
			Operation:      "create",
			ValidateBody: func() *DomainError {
				return projectResponseToDomainErr(validateBody(wire.body, true))
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Project, etag: res.ETag}, nil)

	case "space-create":
		res, err := rt.CreateSpace(ctx, auth, CreateSpaceInput{
			ProjectID:      id,
			IdempotencyKey: restIdempotencyKey(wire.request),
			Fingerprint:    canonicalFingerprint(wire.body),
			Operation:      "space-create",
			ParseBody: func() (spaceMetadata, string, *DomainError) {
				meta, slug, reject := parseSpaceMetadata(wire.body, spaceMetadata{audience: "Customer"}, true)
				return meta, slug, projectResponseToDomainErr(reject)
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Space, etag: res.ETag}, nil)

	case "space-folder-create":
		res, err := rt.CreateSpaceFolder(ctx, auth, CreateSpaceFolderInput{
			SpaceID:        id,
			IdempotencyKey: restIdempotencyKey(wire.request),
			Fingerprint:    canonicalFingerprint(wire.body),
			Operation:      "space-folder-create",
			ParseBody: func() (parsedFolderBody, *DomainError) {
				var out parsedFolderBody
				for k := range wire.body {
					if k != "name" && k != "labels" && k != "slug" && k != "parentNodeId" && k != "position" {
						return out, domainInvalid("")
					}
				}
				name, reject := parseSpaceFolderName(wire.body["name"])
				if reject != nil {
					return out, projectResponseToDomainErr(reject)
				}
				out.name = name
				if rawLabels, hasLabels := wire.body["labels"]; hasLabels {
					labels, labelsReject := parseSpaceFolderLabels(rawLabels)
					if labelsReject != nil {
						return out, projectResponseToDomainErr(labelsReject)
					}
					out.labels = labels
				}
				explicitSlug, reject := requestedContentSlug(wire.body)
				if reject != nil {
					return out, projectResponseToDomainErr(reject)
				}
				out.slug = explicitSlug
				parentID, reject := parseOptionalParentNodeID(wire.body["parentNodeId"])
				if reject != nil {
					return out, projectResponseToDomainErr(reject)
				}
				out.parentID = parentID
				if rawPos, hasPos := wire.body["position"]; hasPos {
					pos, posReject := parseSpacePosition(rawPos)
					if posReject != nil {
						return out, projectResponseToDomainErr(posReject)
					}
					out.position = &pos
				}
				return out, nil
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Node, etag: res.ETag}, nil)

	case "document-get":
		res, err := rt.GetDocument(ctx, auth, id, query.Get("projectId"), "document-get")
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: res.Document, etag: res.ETag}, nil)

	case "document-create":
		res, err := rt.CreateDocumentDraft(ctx, auth, CreateDocumentDraftInput{
			SpaceID:        id,
			HasIdempotency: true,
			IdempotencyKey: restIdempotencyKey(wire.request),
			Fingerprint:    canonicalFingerprint(wire.body),
			Operation:      "document-create",
			ValidateBody: func(d *DomainTx, project, space string) (*parsedDocCreateInput, error) {
				body := wire.body
				for k := range body {
					if !slices.Contains([]string{"locale", "title", "audience", "ownerUserId", "body", "parentNodeId", "position", "slug"}, k) {
						return nil, domainInvalid("")
					}
				}
				loc, title, audience := field(body, "locale"), field(body, "title"), field(body, "audience")
				if !localePattern.MatchString(loc) {
					return nil, domainInvalid("/locale")
				}
				if title == "" {
					return nil, domainInvalid("/title")
				}
				if !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, audience) {
					return nil, domainInvalid("/audience")
				}
				var ownerPtr *string
				if raw, ok := body["ownerUserId"]; ok && string(raw) != "null" {
					owner := field(body, "ownerUserId")
					if !idPattern.MatchString(owner) {
						return nil, domainInvalid("/ownerUserId")
					}
					var exists bool
					if err := d.Tx().QueryRow(d.Context(), `SELECT EXISTS(SELECT 1 FROM project_memberships m JOIN projects p ON p.id=m.project_id JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=m.user_id WHERE m.project_id=$1 AND m.user_id=$2)`, project, owner).Scan(&exists); err != nil {
						return nil, err
					}
					if !exists {
						return nil, domainInvalid("/ownerUserId")
					}
					ownerPtr = &owner
				}
				parentID, reject := parseOptionalParentNodeID(body["parentNodeId"])
				if reject != nil {
					return nil, projectResponseToDomainErr(reject)
				}
				if err := validateTargetParentTx(d, space, "", "document", parentID, 1); err != nil {
					return nil, err
				}
				explicitSlug, reject := requestedContentSlug(body)
				if reject != nil {
					return nil, projectResponseToDomainErr(reject)
				}
				var posPtr *int
				if rawPos, hasPos := body["position"]; hasPos {
					pos, posReject := parseSpacePosition(rawPos)
					if posReject != nil {
						return nil, projectResponseToDomainErr(posReject)
					}
					posPtr = &pos
				}
				var docBody any
				if json.Unmarshal(body["body"], &docBody) != nil {
					return nil, domainInvalid("/body")
				}
				if !validKDocForWriteTx(a.inlineDocumentLinks, docBody) {
					return nil, domainInvalid("/body")
				}
				if err := validateInlineDocumentTargetsTx(d.Context(), d.Tx(), d.Principal().UserID, project, docBody, "/body"); err != nil {
					return nil, err
				}
				if err := validateSnippetRefsTx(d.Context(), d.Tx(), project, loc, docBody, "/body"); err != nil {
					return nil, err
				}
				return &parsedDocCreateInput{
					locale:       loc,
					title:        title,
					audience:     audience,
					owner:        ownerPtr,
					parentNodeID: parentID,
					position:     posPtr,
					explicitSlug: explicitSlug,
					body:         docBody,
				}, nil
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Document, etag: res.ETag}, nil)

	case "draft-get":
		res, err := rt.GetDocumentWorkingCopy(ctx, auth, id, query.Get("locale"), "draft-get")
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: res.WorkingCopy, etag: res.ETag}, nil)

	case "draft-save":
		loc := query.Get("locale")
		tag, hasIfMatch, count := parseIfMatchPrecondition(wire.request)
		_, hasBodyField := wire.body["body"]
		hasAuthCredentials := hasPlausibleAuthCredentials(wire.request)
		res, err := rt.SaveDocumentWorkingCopy(ctx, auth, SaveDocumentWorkingCopyInput{
			DocumentID:              id,
			Locale:                  &loc,
			IfMatch:                 tag,
			HasIfMatch:              hasIfMatch,
			IfMatchCount:            count,
			HasAuthCredentials:      hasAuthCredentials,
			HasBodyField:            hasBodyField,
			UseETagPreconditionOnly: false,
			Operation:               "draft-save",
			PrepareRESTBody: func() (*preparedSaveWorkingCopy, *DomainError) {
				return parseAndPrepareSaveWorkingCopyBody(wire.body, a.inlineDocumentLinks)
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		var headers map[string]string
		if res.DocumentETag != "" || res.GovernanceETag != "" {
			headers = make(map[string]string, 2)
			if res.DocumentETag != "" {
				headers["X-Document-ETag"] = res.DocumentETag
			}
			if res.GovernanceETag != "" {
				headers["X-Document-Governance-ETag"] = res.GovernanceETag
			}
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: res.WorkingCopy, etag: res.ETag, headers: headers}, nil)

	case "revision-create":
		body, status, err := rt.FreezeDocumentRevision(ctx, auth, FreezeDocumentRevisionInput{
			DocumentID:     id,
			Locale:         query.Get("locale"),
			IdempotencyKey: restIdempotencyKey(wire.request),
			Operation:      "revision-create",
			ParseRESTBody: func() (nullable.Nullable[coreapi.NullableRevisionNumber], string, *DomainError) {
				var zero nullable.Nullable[coreapi.NullableRevisionNumber]
				if len(wire.body) != 2 {
					return zero, "", domainInvalid("")
				}
				expected, ok := revisionInput(wire.body, "expectedApprovedRevision")
				if !ok {
					return zero, "", domainInvalid("/expectedApprovedRevision")
				}
				token := field(wire.body, "expectedWorkingCopyVersion")
				if len(token) < 1 || len(token) > 128 || !etagPattern.MatchString(strconv.Quote(token)) {
					return zero, "", domainInvalid("/expectedWorkingCopyVersion")
				}
				return expected, token, nil
			},
		}, wire.body)
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: status, body: body}, nil)

	case "editorial-action":
		tag, hasIfMatch, count := parseIfMatchPrecondition(wire.request)
		body, etag, err := rt.ActOnDocumentRevision(ctx, auth, ActOnDocumentRevisionInput{
			DocumentID:     id,
			Locale:         query.Get("locale"),
			IfMatch:        tag,
			HasIfMatch:     hasIfMatch,
			IfMatchCount:   count,
			HintAction:     field(wire.body, "action"),
			IdempotencyKey: restIdempotencyKey(wire.request),
			Operation:      "editorial-action",
			ParseRESTBody: func() (parsedEditorialActionInput, *DomainError) {
				return parseEditorialActionREST(wire.body)
			},
		}, wire.body)
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: body, etag: etag}, nil)

	case opAnnotationThreadCreate:
		res, err := rt.CreateAnnotationThread(ctx, auth, CreateAnnotationThreadInput{
			DocumentID:     id,
			HasIdempotency: true,
			IdempotencyKey: restIdempotencyKey(wire.request),
			Fingerprint:    canonicalFingerprint(wire.body),
			Operation:      opAnnotationThreadCreate,
			ParseRESTBody: func() (parsedAnnotationThreadREST, *DomainError) {
				var zero parsedAnnotationThreadREST
				body := wire.body
				for k := range body {
					if k != "locale" && k != "anchor" && k != "anchorContext" && k != "body" && k != "mentionedUserIds" {
						return zero, domainInvalid("")
					}
				}
				rawLocale, reject := parseStrictString(body["locale"], "/locale")
				if reject != nil || !localePattern.MatchString(rawLocale) {
					return zero, domainInvalid("/locale")
				}
				anchorKind, anchorPayload, reject := parseAnnotationAnchor(body["anchor"])
				if reject != nil {
					return zero, projectResponseToDomainErr(reject)
				}
				anchorContext, reject := parseAnnotationAnchorContext(body)
				if reject != nil {
					return zero, projectResponseToDomainErr(reject)
				}
				commentBody, reject := parseAnnotationBodyText(body["body"], "/body")
				if reject != nil {
					return zero, projectResponseToDomainErr(reject)
				}
				mentionedIDs, _, reject := parseMentionedUserIDs(body)
				if reject != nil {
					return zero, projectResponseToDomainErr(reject)
				}
				return parsedAnnotationThreadREST{
					locale:        rawLocale,
					anchorKind:    anchorKind,
					anchorPayload: anchorPayload,
					anchorContext: anchorContext,
					body:          commentBody,
					mentionedIDs:  mentionedIDs,
				}, nil
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Thread, etag: res.ETag}, nil)

	case opAnnotationCommentCreate:
		res, err := rt.ReplyAnnotationComment(ctx, auth, ReplyAnnotationCommentInput{
			DocumentID:     id,
			ThreadID:       request.(string),
			HasIdempotency: true,
			IdempotencyKey: restIdempotencyKey(wire.request),
			Fingerprint:    canonicalFingerprint(wire.body),
			Operation:      opAnnotationCommentCreate,
			ParseRESTBody: func() (string, []string, *DomainError) {
				body := wire.body
				for k := range body {
					if k != "body" && k != "mentionedUserIds" {
						return "", nil, domainInvalid("")
					}
				}
				commentBody, reject := parseAnnotationBodyText(body["body"], "/body")
				if reject != nil {
					return "", nil, projectResponseToDomainErr(reject)
				}
				mentionedIDs, _, reject := parseMentionedUserIDs(body)
				if reject != nil {
					return "", nil, projectResponseToDomainErr(reject)
				}
				return commentBody, mentionedIDs, nil
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Comment, etag: res.ETag}, nil)

	case "faq-get":
		res, err := rt.GetFaq(ctx, auth, id, "faq-get")
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: res.Faq, etag: res.ETag}, nil)

	case "faq-create", "faq-locale-create":
		in := CreateFaqDraftInput{
			IsLocaleCreate: operation == "faq-locale-create",
			HasIdempotency: true,
			IdempotencyKey: restIdempotencyKey(wire.request),
			Fingerprint:    canonicalFingerprint(wire.body),
			Operation:      operation,
			ParseRESTBody: func() (string, coreapi.FaqSaveWorkingCopy, *DomainError) {
				var zero coreapi.FaqSaveWorkingCopy
				locale := field(wire.body, "locale")
				if !localePattern.MatchString(locale) {
					return "", zero, domainInvalid("/locale")
				}
				for k := range wire.body {
					if !slices.Contains([]string{"locale", "question", "answer", "audience"}, k) {
						return "", zero, domainInvalid("")
					}
				}
				input := make(map[string]json.RawMessage, len(wire.body))
				for k, v := range wire.body {
					if k != "locale" {
						input[k] = v
					}
				}
				input["expectedApprovedRevision"] = json.RawMessage("null")
				parsed, reject := parseFaqSaveWorkingCopyBody(input, a.inlineDocumentLinks)
				if reject != nil {
					return "", zero, projectResponseToDomainErr(reject)
				}
				return locale, parsed, nil
			},
		}
		if in.IsLocaleCreate {
			in.FaqID = id
		} else {
			in.ProjectID = id
		}
		res, err := rt.CreateFaqDraft(ctx, auth, in)
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Faq}, nil)

	case "faq-draft-get":
		res, err := rt.GetFaqWorkingCopy(ctx, auth, id, query.Get("locale"), "faq-draft-get")
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: res.WorkingCopy, etag: res.ETag}, nil)

	case "faq-draft-save":
		loc := query.Get("locale")
		tag, hasIfMatch, count := parseIfMatchPrecondition(wire.request)
		res, err := rt.SaveFaqWorkingCopy(ctx, auth, SaveFaqWorkingCopyInput{
			FaqID:                   id,
			Locale:                  &loc,
			IfMatch:                 tag,
			HasIfMatch:              hasIfMatch,
			IfMatchCount:            count,
			UseETagPreconditionOnly: false,
			Operation:               "faq-draft-save",
			ParseRESTBody: func() (coreapi.FaqSaveWorkingCopy, *DomainError) {
				in, reject := parseFaqSaveWorkingCopyBody(wire.body, a.inlineDocumentLinks)
				return in, projectResponseToDomainErr(reject)
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: res.WorkingCopy, etag: res.ETag}, nil)

	case "faq-revision-create":
		body, status, err := rt.FreezeFaqRevision(ctx, auth, FreezeFaqRevisionInput{
			FaqID:          id,
			Locale:         query.Get("locale"),
			IdempotencyKey: restIdempotencyKey(wire.request),
			Operation:      "faq-revision-create",
			ParseRESTBody: func() (nullable.Nullable[coreapi.NullableRevisionNumber], string, *DomainError) {
				var zero nullable.Nullable[coreapi.NullableRevisionNumber]
				if len(wire.body) != 2 {
					return zero, "", domainInvalid("")
				}
				expected, ok := revisionInput(wire.body, "expectedApprovedRevision")
				if !ok {
					return zero, "", domainInvalid("/expectedApprovedRevision")
				}
				token := field(wire.body, "expectedWorkingCopyVersion")
				if len(token) < 1 || len(token) > 128 || !etagPattern.MatchString(strconv.Quote(token)) {
					return zero, "", domainInvalid("/expectedWorkingCopyVersion")
				}
				return expected, token, nil
			},
		}, wire.body)
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: status, body: body}, nil)

	case "faq-editorial-action":
		tag, hasIfMatch, count := parseIfMatchPrecondition(wire.request)
		body, etag, err := rt.ActOnFaqRevision(ctx, auth, ActOnFaqRevisionInput{
			FaqID:          id,
			Locale:         query.Get("locale"),
			IfMatch:        tag,
			HasIfMatch:     hasIfMatch,
			IfMatchCount:   count,
			HintAction:     field(wire.body, "action"),
			IdempotencyKey: restIdempotencyKey(wire.request),
			Operation:      "faq-editorial-action",
			ParseRESTBody: func() (parsedEditorialActionInput, *DomainError) {
				return parseEditorialActionREST(wire.body)
			},
		}, wire.body)
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: body, etag: etag}, nil)

	case "asset-create":
		res, err := rt.CreateAsset(ctx, auth, CreateAssetInput{
			ProjectID:        id,
			HasIdempotency:   true,
			IdempotencyKey:   restIdempotencyKey(wire.request),
			Fingerprint:      canonicalFingerprint(wire.body),
			DeduplicateBySHA: false,
			PlannedSlot:      "asset-create",
			Operation:        "asset-create",
			ParseUpload: func() (assetUpload, json.RawMessage, bool, *DomainError) {
				in, reject := validateAssetInput(wire.body, true)
				if reject != nil {
					return in, nil, false, projectResponseToDomainErr(reject)
				}
				rawFolder, hasFolder := wire.body["folderId"]
				return in, rawFolder, hasFolder, nil
			},
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusCreated, body: res.Asset, etag: res.ETag}, nil)

	case "asset-get":
		res, err := rt.GetAsset(ctx, auth, GetAssetInput{
			AssetID:        id,
			ExcludeRetired: false,
			Operation:      "asset-get",
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: res.Asset, etag: res.ETag}, nil)

	case "asset-query":
		var cursorPtr *string
		if query.Has("cursor") {
			c := query.Get("cursor")
			cursorPtr = &c
		}
		page, err := rt.QueryAssetsREST(ctx, auth, QueryAssetsRESTInput{
			ProjectID: id,
			ParseQuery: func() (assetQuery, *DomainError) {
				parsed, reject := parseAssetQuery(query)
				return parsed, projectResponseToDomainErr(reject)
			},
			FolderRaw: query.Get("folderId"),
			HasFolder: query.Has("folderId"),
			ScopeRaw:  query.Get("scope"),
			HasScope:  query.Has("scope"),
			Cursor:    cursorPtr,
		})
		if err != nil {
			return finishDomainHTTP(wire, operation, nil, err)
		}
		return finishDomainHTTP(wire, operation, &projectResponse{status: http.StatusOK, body: page}, nil)
	}

	return nil, false, nil
}
