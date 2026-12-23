package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type bulkDocumentRequest struct {
	action           coreapi.BulkDocumentAction
	documentIDs      []string
	locale           string
	hasLocale        bool
	targetParent     *string
	owner            *string
	ownerSet         bool
	reviewDate       *string
	reviewDateSet    bool
	expirationDate   *string
	expDateSet       bool
	audience         string
	audienceSet      bool
	applyAllVariants bool
	reviewer         *string
	reviewerSet      bool
	clearFields      map[coreapi.BulkClearField]bool
}

func bulkActionOperation(action coreapi.BulkDocumentAction) string {
	switch action {
	case coreapi.BulkDocumentActionAssignOwner:
		return "document-bulk-assign-owner"
	case coreapi.BulkDocumentActionSetGovernanceDates:
		return "document-bulk-set-governance-dates"
	case coreapi.BulkDocumentActionSetAudience:
		return "document-bulk-set-audience"
	case coreapi.BulkDocumentActionMoveToNode:
		return "document-bulk-move-to-node"
	case coreapi.BulkDocumentActionSubmitReview:
		return "document-bulk-submit-review"
	case coreapi.BulkDocumentActionMoveToTrash:
		return "document-bulk-move-to-trash"
	default:
		return "document-bulk"
	}
}

func parseBulkNullableID(body map[string]json.RawMessage, key string) (bool, *string, *projectResponse) {
	raw, ok := body[key]
	if !ok {
		return false, nil, nil
	}
	if string(raw) == "null" {
		return true, nil, nil
	}
	var id string
	if json.Unmarshal(raw, &id) != nil || !idPattern.MatchString(id) {
		return true, nil, invalid("/" + key)
	}
	return true, &id, nil
}

func parseBulkDocumentRequest(body map[string]json.RawMessage) (bulkDocumentRequest, *projectResponse) {
	var out bulkDocumentRequest
	out.clearFields = map[coreapi.BulkClearField]bool{}
	for k := range body {
		if !slices.Contains([]string{
			"action", "documentIds", "locale", "targetParentNodeId", "ownerUserId",
			"reviewDate", "expirationDate", "audience", "applyAllVariants",
			"reviewerUserId", "clearFields",
		}, k) {
			return out, invalid("")
		}
	}
	actionRaw, ok := body["action"]
	if !ok || string(actionRaw) == "null" {
		return out, invalid("/action")
	}
	var action string
	if json.Unmarshal(actionRaw, &action) != nil {
		return out, invalid("/action")
	}
	switch coreapi.BulkDocumentAction(action) {
	case coreapi.BulkDocumentActionAssignOwner,
		coreapi.BulkDocumentActionSetGovernanceDates,
		coreapi.BulkDocumentActionSetAudience,
		coreapi.BulkDocumentActionMoveToNode,
		coreapi.BulkDocumentActionSubmitReview,
		coreapi.BulkDocumentActionMoveToTrash:
		out.action = coreapi.BulkDocumentAction(action)
	default:
		return out, invalid("/action")
	}
	idsRaw, ok := body["documentIds"]
	if !ok || string(idsRaw) == "null" {
		return out, invalid("/documentIds")
	}
	var ids []string
	if json.Unmarshal(idsRaw, &ids) != nil || len(ids) < 1 || len(ids) > 50 {
		return out, invalid("/documentIds")
	}
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if !idPattern.MatchString(id) {
			return out, invalid("/documentIds")
		}
		if _, dup := seen[id]; dup {
			return out, invalid("/documentIds")
		}
		seen[id] = struct{}{}
	}
	out.documentIDs = ids

	if raw, has := body["locale"]; has {
		if string(raw) == "null" {
			return out, invalid("/locale")
		}
		var loc string
		if json.Unmarshal(raw, &loc) != nil || !localePattern.MatchString(loc) {
			return out, invalid("/locale")
		}
		out.locale = normalizeLocale(loc)
		out.hasLocale = true
	}
	parentSet, parent, reject := parseBulkNullableID(body, "targetParentNodeId")
	if reject != nil {
		return out, reject
	}
	if parentSet {
		out.targetParent = parent
	}
	ownerSet, owner, reject := parseBulkNullableID(body, "ownerUserId")
	if reject != nil {
		return out, reject
	}
	out.owner, out.ownerSet = owner, ownerSet
	reviewerSet, reviewer, reject := parseBulkNullableID(body, "reviewerUserId")
	if reject != nil {
		return out, reject
	}
	out.reviewer, out.reviewerSet = reviewer, reviewerSet
	for key, target := range map[string]struct {
		ptr **string
		set *bool
	}{
		"reviewDate":     {&out.reviewDate, &out.reviewDateSet},
		"expirationDate": {&out.expirationDate, &out.expDateSet},
	} {
		raw, has := body[key]
		if !has {
			continue
		}
		*target.set = true
		if string(raw) == "null" {
			*target.ptr = nil
			continue
		}
		var value string
		if json.Unmarshal(raw, &value) != nil || !validBusinessDate(value) {
			return out, invalid("/" + key)
		}
		*target.ptr = &value
	}
	if raw, has := body["audience"]; has {
		if string(raw) == "null" {
			return out, invalid("/audience")
		}
		var audience string
		if json.Unmarshal(raw, &audience) != nil || !slices.Contains([]string{"Customer", "Partner", "Internal", "Public", "Private"}, audience) {
			return out, invalid("/audience")
		}
		out.audience, out.audienceSet = audience, true
	}
	if raw, has := body["applyAllVariants"]; has {
		parsed, boolReject := parseStrictBool(raw, "/applyAllVariants")
		if boolReject != nil {
			return out, boolReject
		}
		out.applyAllVariants = parsed
	}
	if raw, has := body["clearFields"]; has {
		var fields []coreapi.BulkClearField
		if string(raw) == "null" || json.Unmarshal(raw, &fields) != nil || len(fields) > 3 {
			return out, invalid("/clearFields")
		}
		for _, fieldName := range fields {
			switch fieldName {
			case coreapi.BulkClearFieldOwnerUserId, coreapi.BulkClearFieldReviewDate, coreapi.BulkClearFieldExpirationDate:
			default:
				return out, invalid("/clearFields")
			}
			if out.clearFields[fieldName] {
				return out, invalid("/clearFields")
			}
			out.clearFields[fieldName] = true
		}
	}
	switch out.action {
	case coreapi.BulkDocumentActionAssignOwner:
		if len(out.clearFields) > 0 && !out.clearFields[coreapi.BulkClearFieldOwnerUserId] {
			return out, invalid("/clearFields")
		}
		if out.owner != nil && out.clearFields[coreapi.BulkClearFieldOwnerUserId] {
			return out, invalid("/ownerUserId")
		}
		if !out.ownerSet && !out.clearFields[coreapi.BulkClearFieldOwnerUserId] {
			return out, invalid("/ownerUserId")
		}
	case coreapi.BulkDocumentActionSetGovernanceDates:
		if out.clearFields[coreapi.BulkClearFieldOwnerUserId] {
			return out, invalid("/clearFields")
		}
		if out.reviewDate != nil && out.clearFields[coreapi.BulkClearFieldReviewDate] ||
			out.expirationDate != nil && out.clearFields[coreapi.BulkClearFieldExpirationDate] {
			return out, invalid("/clearFields")
		}
		if !out.reviewDateSet && !out.expDateSet && !out.clearFields[coreapi.BulkClearFieldReviewDate] && !out.clearFields[coreapi.BulkClearFieldExpirationDate] {
			return out, invalid("")
		}
	case coreapi.BulkDocumentActionSetAudience:
		if len(out.clearFields) > 0 {
			return out, invalid("/clearFields")
		}
		if !out.audienceSet {
			return out, invalid("/audience")
		}
		if !out.applyAllVariants && !out.hasLocale {
			return out, invalid("/locale")
		}
	case coreapi.BulkDocumentActionSubmitReview:
		if len(out.clearFields) > 0 {
			return out, invalid("/clearFields")
		}
	}
	return out, nil
}

func bulkProblemCode(resp *projectResponse) string {
	if resp == nil {
		return "INTERNAL_ERROR"
	}
	if body, ok := resp.body.(map[string]any); ok {
		if code, ok := body["code"].(string); ok && code != "" {
			return code
		}
	}
	return "INTERNAL_ERROR"
}

func bulkProblemDetail(resp *projectResponse) string {
	if resp == nil {
		return "Internal error"
	}
	if body, ok := resp.body.(map[string]any); ok {
		if errs, ok := body["errors"].([]map[string]string); ok && len(errs) > 0 {
			detail := "Invalid input"
			if errs[0]["pointer"] != "" {
				detail = "Invalid " + errs[0]["pointer"]
			}
			return truncateRunes(detail, 500)
		}
		if title, ok := body["title"].(string); ok && title != "" {
			return truncateRunes(title, 500)
		}
	}
	return "Request failed"
}

func (s *projectSession) loadBulkProject(projectID string) (coreapi.Project, *projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return coreapi.Project{}, reject, err
	}
	if p.Lifecycle == "archived" {
		return p, problem("ARCHIVED"), nil
	}
	return p, nil, nil
}

func (s *projectSession) loadBulkDocument(projectID, docID string, write bool) (documentRow, *projectResponse, error) {
	r, reject, err := s.loadDocument(docID, write)
	if reject != nil || err != nil {
		return r, reject, err
	}
	if r.project != projectID {
		return documentRow{}, problem("NOT_FOUND"), nil
	}
	return r, nil, nil
}

func bulkOK(locale string) (*projectResponse, error) {
	body := map[string]any{"ok": true}
	if locale != "" {
		body["locale"] = locale
	}
	return &projectResponse{status: http.StatusOK, body: body}, nil
}

func (s *projectSession) bulkAssignOwner(projectID string, req bulkDocumentRequest, docID string) (*projectResponse, string, error) {
	doc, reject, err := s.loadBulkDocument(projectID, docID, true)
	if reject != nil || err != nil {
		return reject, "", err
	}
	if !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), "", nil
	}
	if doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), "", nil
	}
	owner := req.owner
	if owner != nil {
		exists, err := s.projectMemberExists(projectID, *owner)
		if err != nil {
			return nil, "", err
		}
		if !exists {
			return invalid("/ownerUserId"), "", nil
		}
	}
	if stringOrEmpty(doc.owner) == stringOrEmpty(owner) {
		resp, err := bulkOK("")
		return resp, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET owner_user_id=$2,metadata_version=$3 WHERE id=$1`,
		doc.id, owner, randomSecretToken()); err != nil {
		return nil, "", err
	}
	resp, err := bulkOK("")
	return resp, "", err
}

func (s *projectSession) bulkSetGovernanceDates(projectID string, req bulkDocumentRequest, docID string) (*projectResponse, string, error) {
	doc, reject, err := s.loadBulkDocument(projectID, docID, true)
	if reject != nil || err != nil {
		return reject, "", err
	}
	if !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), "", nil
	}
	if doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), "", nil
	}
	review := doc.reviewDate
	if req.reviewDateSet {
		if req.reviewDate == nil {
			review = nil
		} else if parsed, e := time.Parse(time.DateOnly, *req.reviewDate); e == nil {
			review = &parsed
		}
	}
	if req.clearFields[coreapi.BulkClearFieldReviewDate] {
		review = nil
	}
	expiration := doc.expirationDate
	if req.expDateSet {
		if req.expirationDate == nil {
			expiration = nil
		} else if parsed, e := time.Parse(time.DateOnly, *req.expirationDate); e == nil {
			expiration = &parsed
		}
	}
	if req.clearFields[coreapi.BulkClearFieldExpirationDate] {
		expiration = nil
	}
	if dateText(doc.reviewDate) == dateText(review) && dateText(doc.expirationDate) == dateText(expiration) {
		resp, err := bulkOK("")
		return resp, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET review_date=$2,expiration_date=$3,metadata_version=$4 WHERE id=$1`,
		doc.id, review, expiration, randomSecretToken()); err != nil {
		return nil, "", err
	}
	resp, err := bulkOK("")
	return resp, "", err
}

func (s *projectSession) bulkSetAudience(projectID string, req bulkDocumentRequest, docID string) (*projectResponse, string, error) {
	doc, reject, err := s.loadBulkDocument(projectID, docID, true)
	if reject != nil || err != nil {
		return reject, "", err
	}
	if !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), "", nil
	}
	if doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), "", nil
	}
	if doc.documentKind != "kdoc" {
		return documentKindNotSupportedProblem("/documentIds"), "", nil
	}
	if req.applyAllVariants {
		var archived bool
		if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM document_variants WHERE document_id=$1 AND deleted_at IS NULL AND editorial_state='archived')`, doc.id).Scan(&archived); err != nil {
			return nil, "", err
		}
		if archived {
			return problem("ARCHIVED"), "", nil
		}
		rows, err := s.tx.Query(s.ctx, `SELECT v.locale,v.editorial_state::text,w.audience::text
 FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.deleted_at IS NULL
 ORDER BY v.locale COLLATE "C" FOR UPDATE OF v,w`, doc.id)
		if err != nil {
			return nil, "", err
		}
		type variantAudience struct {
			locale, state, audience string
		}
		var variants []variantAudience
		for rows.Next() {
			var item variantAudience
			if err = rows.Scan(&item.locale, &item.state, &item.audience); err != nil {
				rows.Close()
				return nil, "", err
			}
			variants = append(variants, item)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, "", err
		}
		if len(variants) == 0 {
			return problem("NOT_FOUND"), "", nil
		}
		for _, item := range variants {
			if item.state == "archived" {
				return problem("ARCHIVED"), "", nil
			}
		}
		changed := false
		for _, item := range variants {
			if item.audience == req.audience {
				continue
			}
			if _, err = s.tx.Exec(s.ctx, `UPDATE document_working_copies
 SET audience=$3,version=$4,updated_at=clock_timestamp()
 WHERE document_id=$1 AND locale=$2`, doc.id, item.locale, req.audience, randomSecretToken()); err != nil {
				return nil, "", err
			}
			changed = true
		}
		if changed {
			if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, doc.id, randomSecretToken()); err != nil {
				return nil, "", err
			}
		}
		resp, err := bulkOK("")
		return resp, "", err
	}
	var locale, state, currentAudience string
	err = s.tx.QueryRow(s.ctx, `SELECT v.locale,v.editorial_state::text,w.audience::text
 FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.deleted_at IS NULL AND lower(v.locale)=lower($2)
 ORDER BY (v.locale=$2) DESC, v.locale COLLATE "C" ASC
 LIMIT 1 FOR UPDATE OF v,w`, doc.id, req.locale).Scan(&locale, &state, &currentAudience)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), "", nil
	}
	if err != nil {
		return nil, "", err
	}
	if state == "archived" {
		return problem("ARCHIVED"), locale, nil
	}
	if currentAudience != req.audience {
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_working_copies
 SET audience=$3,version=$4,updated_at=clock_timestamp()
 WHERE document_id=$1 AND locale=$2`, doc.id, locale, req.audience, randomSecretToken()); err != nil {
			return nil, "", err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, doc.id, randomSecretToken()); err != nil {
			return nil, "", err
		}
	}
	resp, err := bulkOK(locale)
	return resp, locale, err
}

func (s *projectSession) bulkMoveToNode(projectID string, req bulkDocumentRequest, docID string) (*projectResponse, string, error) {
	p, _, doc, reject, err := s.authorizeDocumentMutation(docID, false, AccessWrite)
	if reject != nil || err != nil {
		return reject, "", err
	}
	if p.ProjectId != projectID {
		return problem("NOT_FOUND"), "", nil
	}
	if p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), "", nil
	}
	var nodeID string
	var currentParent *string
	var currentPos int
	err = s.tx.QueryRow(s.ctx, `SELECT id,parent_node_id,position FROM space_nodes
 WHERE space_id=$1 AND document_id=$2 FOR UPDATE`, doc.space, doc.id).Scan(&nodeID, &currentParent, &currentPos)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), "", nil
	}
	if err != nil {
		return nil, "", err
	}
	targetParent := req.targetParent
	if parentKey(currentParent) == parentKey(targetParent) {
		resp, err := bulkOK("")
		return resp, "", err
	}
	height, err := s.spaceSubtreeHeight(doc.space, nodeID)
	if err != nil {
		return nil, "", err
	}
	if reject, err = s.validateTargetParent(doc.space, nodeID, "document", targetParent, height); reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusUnprocessableEntity {
			return invalid("/targetParentNodeId"), "", nil
		}
		return reject, "", err
	}
	oldOthers, err := s.listSiblingNodes(doc.space, currentParent, nodeID)
	if err != nil {
		return nil, "", err
	}
	if err = s.renumberSiblingGroup(doc.space, oldOthers, ""); err != nil {
		return nil, "", err
	}
	targetOthers, err := s.listSiblingNodes(doc.space, targetParent, nodeID)
	if err != nil {
		return nil, "", err
	}
	targetPos := len(targetOthers) + 1
	merged := make([]treeSibling, 0, len(targetOthers)+1)
	merged = append(merged, targetOthers...)
	merged = append(merged, treeSibling{id: nodeID, pos: targetPos})
	if err = s.renumberSiblingGroup(doc.space, merged, nodeID); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE space_nodes
 SET parent_node_id=$2,position=$3,metadata_version=$4
 WHERE space_id=$1 AND id=$5`, doc.space, targetParent, targetPos, randomSecretToken(), nodeID); err != nil {
		return nil, "", err
	}
	resp, err := bulkOK("")
	return resp, "", err
}

func (s *projectSession) bulkMoveToTrash(projectID string, docID string) (*projectResponse, string, error) {
	p, sp, docRow, reject, err := s.authorizeDocumentMutation(docID, true, AccessWrite)
	if reject != nil || err != nil {
		return reject, "", err
	}
	if p.ProjectId != projectID {
		return problem("NOT_FOUND"), "", nil
	}
	if p.Lifecycle == "archived" || sp.lifecycle == "archived" {
		return problem("ARCHIVED"), "", nil
	}
	if docRow.deletedAt != nil {
		return problem("ALREADY_IN_TRASH"), "", nil
	}
	subtree, err := s.collectDocumentSubtree(docRow.space, docID)
	if err != nil {
		return nil, "", err
	}
	if len(subtree) == 0 {
		return nil, "", errors.New("active document missing from space_nodes")
	}
	targetDocIDs := []string{docID}
	bindings, _, err := s.activeSiteBindings(docRow.project, docRow.space, targetDocIDs, string(p.Authorization.Role))
	if err != nil {
		return nil, "", err
	}
	if len(bindings) > 0 {
		return problem("NODE_IN_USE"), "", nil
	}
	rootNode := subtree[0]
	if _, err = s.promoteSpaceChildren(docRow.space, rootNode); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `DELETE FROM space_nodes WHERE id=$1 AND space_id=$2`, rootNode.id, docRow.space); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants SET assigned_reviewer_user_id=NULL
 WHERE document_id=$1 AND assigned_reviewer_user_id IS NOT NULL`, docID); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_file_states SET assigned_reviewer_user_id=NULL, assigned_at=NULL
 WHERE document_id=$1 AND assigned_reviewer_user_id IS NOT NULL`, docID); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states SET assigned_reviewer_user_id=NULL
 WHERE document_id=$1 AND assigned_reviewer_user_id IS NOT NULL`, docID); err != nil {
		return nil, "", err
	}
	var deletedAt time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&deletedAt); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents
 SET deleted_at=$2,deleted_by=$3,deleted_from_parent_node_id=$4,metadata_version=$5
 WHERE id=$1`, docID, deletedAt, s.principal, rootNode.parent, randomSecretToken()); err != nil {
		return nil, "", err
	}
	if err = s.cancelDocumentAIJobs(docRow.project, targetDocIDs); err != nil {
		return nil, "", err
	}
	resp, err := bulkOK("")
	return resp, "", err
}

func bulkSubmitChildKey(requestKey, docID string) string {
	sum := sha256.Sum256([]byte(requestKey + "\x00" + docID))
	return hex.EncodeToString(sum[:])
}

func (s *projectSession) bulkSubmitReview(projectID, docID, requestKey, fingerprint string, req bulkDocumentRequest) (*projectResponse, string, error) {
	doc, reject, err := s.loadBulkDocument(projectID, docID, true)
	if reject != nil || err != nil {
		return reject, "", err
	}
	if !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("submit_review")) {
		return problem("FORBIDDEN"), "", nil
	}
	if doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), "", nil
	}
	if doc.documentKind == "file" {
		var curVer int
		var state string
		err = s.tx.QueryRow(s.ctx, `SELECT current_version, editorial_state::text
 FROM document_file_states WHERE document_id=$1 FOR UPDATE`, doc.id).Scan(&curVer, &state)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), "", nil
		}
		if err != nil {
			return nil, "", err
		}
		if state == "archived" {
			return problem("ARCHIVED"), "", nil
		}
		if state != "draft" && state != "approved" {
			return problem("EDITORIAL_CONFLICT"), "", nil
		}
		reviewer := req.reviewer
		if reviewer != nil {
			eligible, eligErr := s.reviewerEligibleForDocument(doc, *reviewer)
			if eligErr != nil {
				return nil, "", eligErr
			}
			if !eligible {
				return invalid("/reviewerUserId"), "", nil
			}
		}
		var nextSeq int
		if err = s.tx.QueryRow(s.ctx, `SELECT COALESCE(MAX(sequence_no),0)+1 FROM document_file_editorial_decisions WHERE document_id=$1`, doc.id).Scan(&nextSeq); err != nil {
			return nil, "", err
		}
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
			return nil, "", err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_editorial_decisions(id,document_id,sequence_no,action,version,actor_id,reviewer_user_id,reason)
 VALUES($1,$2,$3,'submit',$4,$5,$6,NULL)`, newEntityID("fed"), doc.id, nextSeq, curVer, s.principal, reviewer); err != nil {
			return nil, "", err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_file_states
 SET editorial_state='in_review', review_version=$2,
     assigned_reviewer_user_id=$3,
     assigned_at=CASE WHEN $3::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1`, doc.id, curVer, reviewer); err != nil {
			return nil, "", err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, doc.id); err != nil {
			return nil, "", err
		}
		resp, err := bulkOK("")
		return resp, "", err
	}
	if doc.documentKind == "board" {
		return s.bulkSubmitBoardReview(doc, req)
	}
	if !req.hasLocale {
		return invalid("/locale"), "", nil
	}
	var locale string
	err = s.tx.QueryRow(s.ctx, `SELECT locale FROM document_variants
 WHERE document_id=$1 AND deleted_at IS NULL AND lower(locale)=lower($2)
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1`, doc.id, req.locale).Scan(&locale)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), "", nil
	}
	if err != nil {
		return nil, "", err
	}
	e, _, err := editorialRepresentationWithTx(s.ctx, s.tx, doc.id, locale, s.principal, doc.role())
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), locale, nil
	}
	if err != nil {
		return nil, "", err
	}
	if e.EditorialState == "archived" {
		return problem("ARCHIVED"), locale, nil
	}
	childKey := bulkSubmitChildKey(requestKey, docID)
	var locked bool
	if err = s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))",
		s.principal+"|"+docID+"|"+locale+"|bulk-submit-review|"+childKey).Scan(&locked); err != nil {
		return nil, "", err
	}
	if !locked {
		return problem("IDEMPOTENCY_IN_PROGRESS"), locale, nil
	}
	var storedFingerprint string
	var storedBody []byte
	var storedETag string
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body,response_etag FROM revision_action_requests
 WHERE principal_id=$1 AND document_id=$2 AND locale=$3 AND operation='bulk-submit-review' AND request_key=$4
 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, doc.id, locale, childKey).Scan(&storedFingerprint, &storedBody, &storedETag)
	if err == nil {
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), locale, nil
		}
		resp, err := bulkOK(locale)
		return resp, locale, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `DELETE FROM revision_action_requests
 WHERE principal_id=$1 AND document_id=$2 AND locale=$3 AND operation='bulk-submit-review' AND request_key=$4`,
		s.principal, doc.id, locale, childKey); err != nil {
		return nil, "", err
	}
	if e.EditorialState != "draft" && e.EditorialState != "approved" {
		return problem("EDITORIAL_CONFLICT"), locale, nil
	}
	reviewer := req.reviewer
	if reviewer != nil {
		eligible, err := s.reviewerEligibleForDocument(doc, *reviewer)
		if err != nil {
			return nil, "", err
		}
		if !eligible {
			return invalid("/reviewerUserId"), locale, nil
		}
	}
	w, err := draftRepresentationTx(s.ctx, s.tx, doc.id, locale, s.principal, doc.role(), true)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), locale, nil
	}
	if err != nil {
		return nil, "", err
	}
	if reject, err = s.validateConsumerSnippetRefs(doc.id, locale, w.Body); reject != nil || err != nil {
		return reject, locale, err
	}
	var revision int
	if err = s.tx.QueryRow(s.ctx, "SELECT COALESCE(MAX(revision_no),0)+1 FROM document_revisions WHERE document_id=$1 AND locale=$2",
		doc.id, locale).Scan(&revision); err != nil {
		return nil, "", err
	}
	bodyJSON, err := json.Marshal(w.Body)
	if err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, doc.id, locale, revision, w.WorkingCopyVersion, w.Title, w.Audience, bodyJSON); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reviewer_user_id,reason)
 VALUES($1,$2,$3,$4,'submit',$5,$6,$7,NULL)`,
		newEntityID("ed"), doc.id, locale, len(e.Decisions)+1, revision, s.principal, reviewer); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants
 SET editorial_state='in_review',review_revision=$3,
     assigned_reviewer_user_id=$4,
     assigned_at=CASE WHEN $4::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1 AND locale=$2`, doc.id, locale, revision, reviewer); err != nil {
		return nil, "", err
	}
	response := map[string]any{"documentId": doc.id, "locale": locale, "revision": revision}
	responseBytes, _ := json.Marshal(response)
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO revision_action_requests(principal_id,document_id,locale,operation,request_key,fingerprint,response_body,response_etag)
 VALUES($1,$2,$3,'bulk-submit-review',$4,$5,$6,'')`,
		s.principal, doc.id, locale, childKey, fingerprint, responseBytes); err != nil {
		return nil, "", err
	}
	resp, err := bulkOK(locale)
	return resp, locale, err
}

func (s *projectSession) bulkOperateItem(projectID string, req bulkDocumentRequest, docID, requestKey, fingerprint string) (*projectResponse, string, error) {
	switch req.action {
	case coreapi.BulkDocumentActionMoveToNode:
		return s.bulkMoveToNode(projectID, req, docID)
	case coreapi.BulkDocumentActionMoveToTrash:
		return s.bulkMoveToTrash(projectID, docID)
	}
	if _, reject, err := s.loadBulkProject(projectID); reject != nil || err != nil {
		return reject, "", err
	}
	switch req.action {
	case coreapi.BulkDocumentActionAssignOwner:
		return s.bulkAssignOwner(projectID, req, docID)
	case coreapi.BulkDocumentActionSetGovernanceDates:
		return s.bulkSetGovernanceDates(projectID, req, docID)
	case coreapi.BulkDocumentActionSetAudience:
		return s.bulkSetAudience(projectID, req, docID)
	case coreapi.BulkDocumentActionSubmitReview:
		return s.bulkSubmitReview(projectID, docID, requestKey, fingerprint, req)
	default:
		return invalid("/action"), "", nil
	}
}

func (a *API) bulkOperateDocuments(ctx context.Context, projectID string) (*projectResponse, error) {
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok || wire == nil || wire.request == nil {
		return nil, errors.New("project transport context missing")
	}
	if _, reject := validateAllowedQuery(opBulkOperateDocuments, wire.request); reject != nil {
		return reject, nil
	}
	// Outer short transaction: authenticate, verify live Project membership and
	// archive state before any per-document work. It holds no locks across items.
	outerTx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return nil, err
	}
	outer := &projectSession{ctx: ctx, tx: outerTx, wire: wire, api: a, storage: a.storage}
	auth, reject, err := a.httpKernel().authenticateTx(ctx, outerTx, wire.request, httpAuthOptions{
		operation: opBulkOperateDocuments, requireCSRF: true, setSessionConfig: true,
	})
	if reject != nil || err != nil {
		_ = outerTx.Rollback(ctx)
		return reject, err
	}
	outer.auth, outer.principal = auth, auth.UserID
	p, _, reject, err := outer.loadProject(projectID, false)
	if reject == nil && err == nil && p.Lifecycle == "archived" {
		reject = problem("ARCHIVED")
	}
	_ = outerTx.Rollback(ctx)
	if reject != nil || err != nil {
		return reject, err
	}
	req, reject := parseBulkDocumentRequest(wire.body)
	if reject != nil {
		return reject, nil
	}
	requestKey := ""
	if req.action == coreapi.BulkDocumentActionSubmitReview {
		keys := wire.request.Header.Values("Idempotency-Key")
		if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
			return problem("MALFORMED_REQUEST"), nil
		}
		requestKey = keys[0]
	}
	canonical, err := canonicalJSONBytes(wire.body)
	if err != nil {
		return nil, err
	}
	fingerprint := digest(string(canonical) + "|bulk-submit-review")
	ids := append([]string(nil), req.documentIDs...)
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	mutationID := randomSecretToken()
	actionOp := bulkActionOperation(req.action)
	items := make([]coreapi.BulkDocumentOperationItem, 0, len(ids))
	succeeded, failed := 0, 0
	for index, docID := range ids {
		if ctx.Err() != nil {
			for _, remainingID := range ids[index:] {
				code := "REQUEST_CANCELLED"
				detail := "Request cancelled before processing"
				items = append(items, coreapi.BulkDocumentOperationItem{
					DocumentId: coreapi.Id(remainingID), Ok: false, Status: http.StatusServiceUnavailable,
					Code: &code, Detail: &detail,
				})
				failed++
			}
			break
		}
		tx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
		if err != nil {
			return nil, err
		}
		s := &projectSession{ctx: ctx, tx: tx, wire: wire, api: a, storage: a.storage}
		itemAuth, reject, err := a.httpKernel().authenticateTx(ctx, tx, wire.request, httpAuthOptions{
			operation: actionOp, requireCSRF: true, setSessionConfig: true,
		})
		if err != nil {
			_ = tx.Rollback(ctx)
			return nil, err
		}
		if reject != nil {
			_ = tx.Rollback(ctx)
			code := bulkProblemCode(reject)
			detail := bulkProblemDetail(reject)
			items = append(items, coreapi.BulkDocumentOperationItem{
				DocumentId: coreapi.Id(docID), Ok: false, Status: reject.status, Code: &code, Detail: &detail,
			})
			failed++
			continue
		}
		s.auth, s.principal = itemAuth, itemAuth.UserID
		if _, err = tx.Exec(ctx, "SELECT set_config('docfabric.mutation_id',$1,true)", mutationID); err != nil {
			_ = tx.Rollback(ctx)
			return nil, err
		}
		resp, locale, err := s.bulkOperateItem(projectID, req, docID, requestKey, fingerprint)
		if err != nil {
			_ = tx.Rollback(ctx)
			return nil, err
		}
		if resp != nil && resp.status >= 400 {
			_ = tx.Rollback(ctx)
			code := bulkProblemCode(resp)
			detail := bulkProblemDetail(resp)
			item := coreapi.BulkDocumentOperationItem{
				DocumentId: coreapi.Id(docID), Ok: false, Status: resp.status, Code: &code, Detail: &detail,
			}
			if locale != "" {
				loc := coreapi.Locale(locale)
				item.Locale = &loc
			}
			items = append(items, item)
			failed++
			continue
		}
		if err = tx.Commit(ctx); err != nil {
			return nil, err
		}
		item := coreapi.BulkDocumentOperationItem{DocumentId: coreapi.Id(docID), Ok: true, Status: http.StatusOK}
		if locale != "" {
			loc := coreapi.Locale(locale)
			item.Locale = &loc
		}
		items = append(items, item)
		succeeded++
	}
	return &projectResponse{status: http.StatusOK, body: coreapi.BulkDocumentOperationResult{
		Action: req.action, Total: len(ids), Succeeded: succeeded, Failed: failed, Items: items,
	}}, nil
}

func (a *API) BulkOperateDocuments(ctx context.Context, r coreapi.BulkOperateDocumentsRequestObject) (coreapi.BulkOperateDocumentsResponseObject, error) {
	return a.projectOperation(ctx, opBulkOperateDocuments, r.ProjectId, r)
}

func (p *projectResponse) VisitBulkOperateDocumentsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
