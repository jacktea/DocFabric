package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/pkg/kdoc"
)

const maxRemapIDAttempts = 1024

func parseRequiredText(raw json.RawMessage, pointer string) (string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "", invalid(pointer)
	}
	var value string
	if json.Unmarshal(raw, &value) != nil || !utf8.ValidString(value) || strings.TrimSpace(value) == "" || strings.ContainsRune(value, 0) {
		return "", invalid(pointer)
	}
	return value, nil
}

func parseStrictBool(raw json.RawMessage, pointer string) (bool, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return false, invalid(pointer)
	}
	var value bool
	if json.Unmarshal(raw, &value) != nil {
		return false, invalid(pointer)
	}
	return value, nil
}

func parseRequiredLocale(raw json.RawMessage, pointer string) (string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "", invalid(pointer)
	}
	var value string
	if json.Unmarshal(raw, &value) != nil || !localePattern.MatchString(value) {
		return "", invalid(pointer)
	}
	return value, nil
}

func cloneKDocMap(body any) (map[string]any, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	var cloned map[string]any
	if err = json.Unmarshal(raw, &cloned); err != nil {
		return nil, err
	}
	if cloned == nil {
		return nil, errors.New("kdoc root must be an object")
	}
	return cloned, nil
}

// remapKDocForDuplicate deep-copies a KDoc body, allocates collision-free block
// and documentLink occurrence IDs, rewrites #oldBlockId anchors, and retargets
// self-referencing documentLink/documentRef nodes to newDocID.
func remapKDocForDuplicate(
	body any,
	sourceDocID, newDocID string,
	nextBlockID, nextOccID func() string,
) (map[string]any, map[string]string, error) {
	cloned, err := cloneKDocMap(body)
	if err != nil {
		return nil, nil, err
	}
	if nextBlockID == nil {
		nextBlockID = func() string { return newEntityID("b") }
	}
	if nextOccID == nil {
		nextOccID = func() string { return newEntityID("occ") }
	}

	usedBlockIDs := map[string]bool{}
	usedOccIDs := map[string]bool{}
	var collectUsed func(node map[string]any)
	collectUsed = func(node map[string]any) {
		if nodeType, _ := node["type"].(string); nodeType != "document" {
			if id, ok := node["id"].(string); ok && id != "" {
				usedBlockIDs[id] = true
			}
		}
		if marks, ok := node["marks"].([]any); ok {
			for _, rawMark := range marks {
				mark, ok := rawMark.(map[string]any)
				if !ok || mark["type"] != "documentLink" {
					continue
				}
				attrs, _ := mark["attrs"].(map[string]any)
				if occID, ok := attrs["occurrenceId"].(string); ok && occID != "" {
					usedOccIDs[occID] = true
				}
			}
		}
		content, _ := node["content"].([]any)
		for _, item := range content {
			if child, ok := item.(map[string]any); ok {
				collectUsed(child)
			}
		}
	}
	collectUsed(cloned)

	allocateID := func(used map[string]bool, gen func() string, label string) (string, error) {
		for attempt := 0; attempt < maxRemapIDAttempts; attempt++ {
			candidate := gen()
			if candidate != "" && !used[candidate] {
				used[candidate] = true
				return candidate, nil
			}
		}
		return "", fmt.Errorf("failed to allocate unique %s after %d attempts", label, maxRemapIDAttempts)
	}

	blockMap := map[string]string{}
	var remapBlocks func(node map[string]any) error
	remapBlocks = func(node map[string]any) error {
		if nodeType, _ := node["type"].(string); nodeType != "document" {
			if oldID, ok := node["id"].(string); ok && oldID != "" {
				newID, err := allocateID(usedBlockIDs, nextBlockID, "blockId")
				if err != nil {
					return err
				}
				blockMap[oldID] = newID
				node["id"] = newID
			}
		}
		content, _ := node["content"].([]any)
		for _, item := range content {
			if child, ok := item.(map[string]any); ok {
				if err := remapBlocks(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err = remapBlocks(cloned); err != nil {
		return nil, nil, err
	}

	occMap := map[string]string{}
	var rewriteRefs func(node map[string]any) error
	rewriteRefs = func(node map[string]any) error {
		if node["type"] == "documentRef" {
			if attrs, ok := node["attrs"].(map[string]any); ok {
				if docID, _ := attrs["documentId"].(string); docID == sourceDocID {
					attrs["documentId"] = newDocID
					if blockID, ok := attrs["blockId"].(string); ok {
						if mapped, exists := blockMap[blockID]; exists {
							attrs["blockId"] = mapped
						}
					}
				}
			}
		}
		if marks, ok := node["marks"].([]any); ok {
			for _, rawMark := range marks {
				mark, ok := rawMark.(map[string]any)
				if !ok {
					continue
				}
				attrs, ok := mark["attrs"].(map[string]any)
				if !ok {
					continue
				}
				switch mark["type"] {
				case "link":
					if href, ok := attrs["href"].(string); ok && strings.HasPrefix(href, "#") {
						anchor := strings.TrimPrefix(href, "#")
						if mapped, exists := blockMap[anchor]; exists {
							attrs["href"] = "#" + mapped
						}
					}
				case "documentLink":
					if oldOcc, ok := attrs["occurrenceId"].(string); ok && oldOcc != "" {
						mappedOcc, exists := occMap[oldOcc]
						if !exists {
							var err error
							mappedOcc, err = allocateID(usedOccIDs, nextOccID, "occurrenceId")
							if err != nil {
								return err
							}
							occMap[oldOcc] = mappedOcc
						}
						attrs["occurrenceId"] = mappedOcc
					}
					if docID, _ := attrs["documentId"].(string); docID == sourceDocID {
						attrs["documentId"] = newDocID
						if blockID, ok := attrs["blockId"].(string); ok {
							if mapped, exists := blockMap[blockID]; exists {
								attrs["blockId"] = mapped
							}
						}
					}
				}
			}
		}
		content, _ := node["content"].([]any)
		for _, item := range content {
			if child, ok := item.(map[string]any); ok {
				if err := rewriteRefs(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err = rewriteRefs(cloned); err != nil {
		return nil, nil, err
	}

	return cloned, blockMap, nil
}

type duplicateWorkingCopySource struct {
	locale   string
	title    string
	audience string
	body     any
}

func (s *projectSession) duplicateDocument(docID string) (*projectResponse, error) {
	if !idPattern.MatchString(docID) {
		return invalid("/documentId"), nil
	}
	var projectID, srcSpaceID string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id, space_id FROM documents WHERE id=$1 AND deleted_at IS NULL", docID).Scan(&projectID, &srcSpaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	scope, reject, err := s.openProjectScope(projectID, AccessWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	p := scope.Project

	// Probe source readability lock-free before parsing body so unauthorized
	// callers still receive masked 404 prior to 422 validation while keeping
	// the lock order Org -> Project -> Space -> Document.
	probeDoc, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+" WHERE d.id=$1 AND d.deleted_at IS NULL", docID, s.principal))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if probeDoc.role() == "" || !slices.Contains(actionsFor(probeDoc.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	if probeDoc.documentKind == "file" {
		return s.duplicateFileDocument(scope, probeDoc, docID, srcSpaceID)
	}
	if probeDoc.documentKind == "board" {
		return s.duplicateBoardDocument(docID, projectID, srcSpaceID, scope, p, probeDoc)
	}
	if probeDoc.documentKind != "kdoc" {
		return problem("NOT_FOUND"), nil
	}

	body := s.wire.body
	for k := range body {
		if !slices.Contains([]string{"targetSpaceId", "parentNodeId", "position", "title", "localeMode", "sourceLocale", "copyGovernanceOwner"}, k) {
			return invalid(""), nil
		}
	}

	targetSpaceID := srcSpaceID
	explicitTargetSpace := false
	if rawTarget, hasTarget := body["targetSpaceId"]; hasTarget && string(rawTarget) != "null" {
		var parsed string
		if json.Unmarshal(rawTarget, &parsed) != nil || !idPattern.MatchString(parsed) {
			return invalid("/targetSpaceId"), nil
		}
		targetSpaceID = parsed
		explicitTargetSpace = true
	}

	targetSpace, spaceReject, err := scope.OpenSpace(targetSpaceID, true)
	if err != nil {
		return nil, err
	}
	if spaceReject != nil {
		if explicitTargetSpace {
			return invalid("/targetSpaceId"), nil
		}
		return problem("FORBIDDEN"), nil
	}
	if !slices.Contains(actionsFor(targetSpace.role), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || targetSpace.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	srcDoc, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(srcDoc.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(body)
	var storedFingerprint, createdDocID, storedETag string
	var storedData []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,created_document_id,response_body,response_etag FROM document_duplicate_requests
 WHERE principal_id=$1 AND document_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, docID, key).Scan(&storedFingerprint, &createdDocID, &storedData, &storedETag)
	if err == nil {
		createdRow, rowReject, rowErr := s.loadDocument(createdDocID, false)
		if rowReject != nil || rowErr != nil {
			return rowReject, rowErr
		}
		if !slices.Contains(actionsFor(createdRow.role()), coreapi.PermissionAction("read")) {
			return problem("NOT_FOUND"), nil
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(storedData, &original); err != nil {
			return nil, err
		}
		now := documentOf(createdRow, p.OrganizationId, s.principal, original.ParentNodeId, original.Position, original.AncestorPath, original.Variants)
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = documentETag(original, createdRow.version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	var explicitTitle *string
	if rawTitle, hasTitle := body["title"]; hasTitle {
		parsedTitle, titleReject := parseRequiredText(rawTitle, "/title")
		if titleReject != nil {
			return titleReject, nil
		}
		explicitTitle = &parsedTitle
	}

	localeMode := "all"
	if rawMode, hasMode := body["localeMode"]; hasMode {
		if rawMode == nil || string(rawMode) == "null" {
			return invalid("/localeMode"), nil
		}
		var parsedMode string
		if json.Unmarshal(rawMode, &parsedMode) != nil || (parsedMode != "all" && parsedMode != "single") {
			return invalid("/localeMode"), nil
		}
		localeMode = parsedMode
	}

	var sourceLocale string
	if rawSrcLocale, hasSrcLocale := body["sourceLocale"]; hasSrcLocale {
		parsedLocale, locReject := parseRequiredLocale(rawSrcLocale, "/sourceLocale")
		if locReject != nil {
			return locReject, nil
		}
		sourceLocale = parsedLocale
	} else if localeMode == "single" {
		return invalid("/sourceLocale"), nil
	}

	copyGovernanceOwner := false
	if rawCopyOwner, hasCopyOwner := body["copyGovernanceOwner"]; hasCopyOwner {
		parsedCopyOwner, ownerReject := parseStrictBool(rawCopyOwner, "/copyGovernanceOwner")
		if ownerReject != nil {
			return ownerReject, nil
		}
		copyGovernanceOwner = parsedCopyOwner
	}

	_, hasParentNodeID := body["parentNodeId"]
	var parsedParent *string
	if hasParentNodeID {
		var parentReject *projectResponse
		parsedParent, parentReject = parseOptionalParentNodeID(body["parentNodeId"])
		if parentReject != nil {
			return parentReject, nil
		}
	}

	var reqPos *int
	if rawPos, hasPos := body["position"]; hasPos {
		parsedPos, posReject := parseSpacePosition(rawPos)
		if posReject != nil {
			return posReject, nil
		}
		reqPos = &parsedPos
	}

	rows, err := s.tx.Query(s.ctx, `SELECT v.locale,w.title,w.audience,w.body
 FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.deleted_at IS NULL
 ORDER BY v.locale COLLATE "C" ASC`, docID)
	if err != nil {
		return nil, err
	}
	var allVariants []duplicateWorkingCopySource
	for rows.Next() {
		var item duplicateWorkingCopySource
		var rawBody []byte
		if err = rows.Scan(&item.locale, &item.title, &item.audience, &rawBody); err != nil {
			rows.Close()
			return nil, err
		}
		if err = json.Unmarshal(rawBody, &item.body); err != nil {
			rows.Close()
			return nil, err
		}
		allVariants = append(allVariants, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	if len(allVariants) == 0 {
		return nil, errors.New("source document has no working copies")
	}

	selectedVariants := allVariants
	if localeMode == "single" {
		var matched *duplicateWorkingCopySource
		for i := range allVariants {
			if allVariants[i].locale == sourceLocale {
				matched = &allVariants[i]
				break
			}
		}
		if matched == nil {
			for i := range allVariants {
				if strings.EqualFold(allVariants[i].locale, sourceLocale) {
					matched = &allVariants[i]
					break
				}
			}
		}
		if matched == nil {
			return invalid("/sourceLocale"), nil
		}
		selectedVariants = []duplicateWorkingCopySource{*matched}
	}

	var targetParent *string
	var siblings []treeSibling
	var targetPos int

	switch {
	case hasParentNodeID:
		targetParent = parsedParent
		if reject, err = s.validateTargetParent(targetSpaceID, "", "document", targetParent, 1); reject != nil || err != nil {
			return reject, err
		}
		siblings, err = s.listSiblingNodes(targetSpaceID, targetParent, "")
		if err != nil {
			return nil, err
		}
		targetPos = len(siblings) + 1
		if reqPos != nil {
			if *reqPos > len(siblings)+1 {
				return invalid("/position"), nil
			}
			targetPos = *reqPos
		}
	case targetSpaceID != srcDoc.space:
		targetParent = nil
		siblings, err = s.listSiblingNodes(targetSpaceID, nil, "")
		if err != nil {
			return nil, err
		}
		targetPos = len(siblings) + 1
		if reqPos != nil {
			if *reqPos > len(siblings)+1 {
				return invalid("/position"), nil
			}
			targetPos = *reqPos
		}
	default:
		var rawParent *string
		if err = s.tx.QueryRow(s.ctx, "SELECT parent_node_id FROM space_nodes WHERE space_id=$1 AND id=$2", srcDoc.space, srcDoc.id).Scan(&rawParent); err != nil {
			return nil, err
		}
		defaultLocale, localeErr := s.spaceDefaultLocale(srcDoc.space)
		if localeErr != nil {
			return nil, localeErr
		}
		placements, placeErr := s.loadSpaceTreePlacements(srcDoc.space, p.OrganizationId, defaultLocale)
		if placeErr != nil {
			return nil, placeErr
		}
		if placement, ok := placements[srcDoc.id]; ok {
			targetParent = placement.visibleParent
		}
		if reject, err = s.validateTargetParent(targetSpaceID, "", "document", targetParent, 1); reject != nil || err != nil {
			return reject, err
		}
		siblings, err = s.listSiblingNodes(targetSpaceID, targetParent, "")
		if err != nil {
			return nil, err
		}
		if reqPos != nil {
			if *reqPos > len(siblings)+1 {
				return invalid("/position"), nil
			}
			targetPos = *reqPos
		} else if parentKey(targetParent) == parentKey(rawParent) {
			targetPos = len(siblings) + 1
			for idx, sib := range siblings {
				if sib.id == srcDoc.id {
					targetPos = idx + 2
					break
				}
			}
		} else {
			targetPos = len(siblings) + 1
		}
	}

	var ownerUserID *string
	if copyGovernanceOwner && srcDoc.owner != nil {
		exists, memberErr := s.projectMemberExists(projectID, *srcDoc.owner)
		if memberErr != nil {
			return nil, memberErr
		}
		if exists {
			ownerCopy := *srcDoc.owner
			ownerUserID = &ownerCopy
		}
	}

	slugSeed := selectedVariants[0].title
	if explicitTitle != nil {
		slugSeed = *explicitTitle
	} else if srcDoc.slug != nil && *srcDoc.slug != "" {
		slugSeed = *srcDoc.slug
	} else {
		targetDefaultLocale := normalizeLocale(p.DefaultLocale)
		if targetSpace.locale != nil && *targetSpace.locale != "" {
			targetDefaultLocale = normalizeLocale(*targetSpace.locale)
		}
		for _, v := range selectedVariants {
			if strings.EqualFold(v.locale, targetDefaultLocale) {
				slugSeed = v.title
				break
			}
		}
	}

	newDocID := newEntityID("d")
	docVersion := randomSecretToken()

	type preparedVariant struct {
		locale   string
		title    string
		audience string
		bodyJSON []byte
	}
	prepared := make([]preparedVariant, 0, len(selectedVariants))
	for _, v := range selectedVariants {
		newTitle := v.title + "（副本）"
		if explicitTitle != nil {
			newTitle = *explicitTitle
		}
		remappedBody, _, remapErr := remapKDocForDuplicate(v.body, srcDoc.id, newDocID, nil, nil)
		if remapErr != nil {
			return nil, remapErr
		}
		if verdict, _ := documentValidator.Validate(remappedBody); verdict != kdoc.VerdictValid {
			return invalid("/body"), nil
		}
		bodyBytes, marshalErr := json.Marshal(remappedBody)
		if marshalErr != nil {
			return nil, marshalErr
		}
		prepared = append(prepared, preparedVariant{
			locale:   v.locale,
			title:    newTitle,
			audience: v.audience,
			bodyJSON: bodyBytes,
		})
	}

	if _, err = s.tx.Exec(s.ctx, "DELETE FROM document_duplicate_requests WHERE principal_id=$1 AND document_id=$2 AND request_key=$3",
		s.principal, docID, key); err != nil {
		return nil, err
	}
	slug, err := s.allocateContentSlug(targetSpaceID, slugSeed, "document", nil)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug)
 VALUES($1,$2,$3,$4,$5,$6)`, newDocID, projectID, targetSpaceID, ownerUserID, docVersion, slug); err != nil {
		return contentSlugWriteError(err)
	}
	for _, item := range prepared {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, newDocID, item.locale); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)`, newDocID, item.locale, randomSecretToken(), item.title, item.audience, item.bodyJSON); err != nil {
			return nil, err
		}
	}
	if targetPos <= len(siblings) {
		if err = s.insertAndRenumberSiblings(targetSpaceID, targetParent, targetPos); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, newDocID, targetSpaceID, targetParent, targetPos, randomSecretToken()); err != nil {
		return nil, err
	}

	newRow, reject, err := s.loadDocument(newDocID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created, err := s.documentRepresentation(newRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	tag := documentETag(created, docVersion)
	respData, err := json.Marshal(created)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_duplicate_requests(principal_id,document_id,request_key,fingerprint,created_document_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, docID, key, fingerprint, newDocID, respData, tag); err != nil {
		return nil, err
	}
	return &projectResponse{status: 201, body: created, etag: tag}, nil
}

func (s *projectSession) createDocumentVariant(docID string) (*projectResponse, error) {
	if !idPattern.MatchString(docID) {
		return invalid("/documentId"), nil
	}
	var projectID string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL", docID).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	doc, reject, err := s.loadDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if doc.documentKind != "kdoc" {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), nil
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	body := s.wire.body
	fingerprint := canonicalFingerprint(body)
	var storedFingerprint, storedETag string
	var storedData []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body,response_etag FROM document_variant_create_requests
 WHERE principal_id=$1 AND document_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, docID, key).Scan(&storedFingerprint, &storedData, &storedETag)
	if err == nil {
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(storedData, &original); err != nil {
			return nil, err
		}
		now := documentOf(doc, p.OrganizationId, s.principal, original.ParentNodeId, original.Position, original.AncestorPath, original.Variants)
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = documentETag(original, doc.version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	for k := range body {
		if !slices.Contains([]string{"locale", "copyFromLocale", "copyBasis", "title", "audience", "body"}, k) {
			return invalid(""), nil
		}
	}

	targetLocale, reject := parseRequiredLocale(body["locale"], "/locale")
	if reject != nil {
		return reject, nil
	}

	var copyFromLocale *string
	if rawCopyFrom, hasCopyFrom := body["copyFromLocale"]; hasCopyFrom && string(rawCopyFrom) != "null" {
		parsedFrom, fromReject := parseRequiredLocale(rawCopyFrom, "/copyFromLocale")
		if fromReject != nil {
			return fromReject, nil
		}
		copyFromLocale = &parsedFrom
	}

	var copyBasis *string
	if rawBasis, hasBasis := body["copyBasis"]; hasBasis {
		if rawBasis == nil || string(rawBasis) == "null" {
			return invalid("/copyBasis"), nil
		}
		var parsedBasis string
		if json.Unmarshal(rawBasis, &parsedBasis) != nil || (parsedBasis != "working_copy" && parsedBasis != "approved_revision") {
			return invalid("/copyBasis"), nil
		}
		copyBasis = &parsedBasis
		if copyFromLocale == nil {
			return invalid("/copyFromLocale"), nil
		}
	}

	var existingLocale string
	var existingDeletedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT locale,deleted_at FROM document_variants
 WHERE document_id=$1 AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1 FOR UPDATE`, docID, targetLocale).Scan(&existingLocale, &existingDeletedAt)
	if err == nil {
		if existingDeletedAt == nil {
			return problem("VARIANT_ALREADY_EXISTS"), nil
		}
		targetLocale = existingLocale
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	var title, audience string
	var docBody any

	if copyFromLocale != nil {
		var srcLocale string
		var approvedRev *int
		err = s.tx.QueryRow(s.ctx, `SELECT locale,approved_revision FROM document_variants
 WHERE document_id=$1 AND deleted_at IS NULL AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1`, docID, *copyFromLocale).Scan(&srcLocale, &approvedRev)
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("/copyFromLocale"), nil
		}
		if err != nil {
			return nil, err
		}

		basis := "working_copy"
		if copyBasis != nil {
			basis = *copyBasis
		}
		var rawBody []byte
		if basis == "approved_revision" {
			if approvedRev == nil {
				return invalid("/copyBasis"), nil
			}
			err = s.tx.QueryRow(s.ctx, `SELECT title,audience,body
 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3`,
				docID, srcLocale, *approvedRev).Scan(&title, &audience, &rawBody)
		} else {
			err = s.tx.QueryRow(s.ctx, `SELECT title,audience,body
 FROM document_working_copies WHERE document_id=$1 AND locale=$2`,
				docID, srcLocale).Scan(&title, &audience, &rawBody)
		}
		if err != nil {
			return nil, err
		}
		if err = json.Unmarshal(rawBody, &docBody); err != nil {
			return nil, err
		}

		if rawTitle, hasTitle := body["title"]; hasTitle {
			overrideTitle, titleReject := parseRequiredText(rawTitle, "/title")
			if titleReject != nil {
				return titleReject, nil
			}
			title = overrideTitle
		}
		if rawAud, hasAud := body["audience"]; hasAud {
			if rawAud == nil || string(rawAud) == "null" {
				return invalid("/audience"), nil
			}
			var parsedAud string
			if json.Unmarshal(rawAud, &parsedAud) != nil || !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, parsedAud) {
				return invalid("/audience"), nil
			}
			audience = parsedAud
		}
		if rawOverrideBody, hasOverrideBody := body["body"]; hasOverrideBody {
			if rawOverrideBody == nil || string(rawOverrideBody) == "null" || json.Unmarshal(rawOverrideBody, &docBody) != nil {
				return invalid("/body"), nil
			}
			if !s.validKDocForWrite(docBody) {
				return invalid("/body"), nil
			}
			if reject, err = s.validateInlineDocumentTargets(projectID, docBody, "/body"); reject != nil || err != nil {
				return reject, err
			}
			if reject, err = s.validateSnippetRefs(projectID, targetLocale, docBody); reject != nil || err != nil {
				return reject, err
			}
		} else {
			if verdict, _ := documentValidator.Validate(docBody); verdict != kdoc.VerdictValid {
				return invalid("/body"), nil
			}
		}
	} else {
		var titleReject *projectResponse
		title, titleReject = parseRequiredText(body["title"], "/title")
		if titleReject != nil {
			return titleReject, nil
		}
		rawAud, hasAud := body["audience"]
		if !hasAud || rawAud == nil || string(rawAud) == "null" {
			return invalid("/audience"), nil
		}
		if json.Unmarshal(rawAud, &audience) != nil || !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, audience) {
			return invalid("/audience"), nil
		}
		rawBody, hasBody := body["body"]
		if !hasBody || rawBody == nil || string(rawBody) == "null" || json.Unmarshal(rawBody, &docBody) != nil {
			return invalid("/body"), nil
		}
		if !s.validKDocForWrite(docBody) {
			return invalid("/body"), nil
		}
		if reject, err = s.validateInlineDocumentTargets(projectID, docBody, "/body"); reject != nil || err != nil {
			return reject, err
		}
		if reject, err = s.validateSnippetRefs(projectID, targetLocale, docBody); reject != nil || err != nil {
			return reject, err
		}
	}

	if _, err = s.tx.Exec(s.ctx, "DELETE FROM document_variant_create_requests WHERE principal_id=$1 AND document_id=$2 AND request_key=$3",
		s.principal, docID, key); err != nil {
		return nil, err
	}
	bodyJSON, err := json.Marshal(docBody)
	if err != nil {
		return nil, err
	}
	if existingDeletedAt != nil {
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants
 SET deleted_at=NULL,deleted_by=NULL,editorial_state='draft',review_revision=NULL,approved_revision=NULL
 WHERE document_id=$1 AND locale=$2`, docID, targetLocale); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT (document_id,locale) DO UPDATE
 SET version=excluded.version,title=excluded.title,audience=excluded.audience,body=excluded.body,updated_at=clock_timestamp()`,
			docID, targetLocale, randomSecretToken(), title, audience, bodyJSON); err != nil {
			return nil, err
		}
	} else {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, docID, targetLocale); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)`, docID, targetLocale, randomSecretToken(), title, audience, bodyJSON); err != nil {
			return nil, err
		}
	}
	newMetaVersion := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, "UPDATE documents SET metadata_version=$2 WHERE id=$1", docID, newMetaVersion); err != nil {
		return nil, err
	}

	updatedRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	rep, err := s.documentRepresentation(updatedRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	tag := documentETag(rep, newMetaVersion)
	respData, err := json.Marshal(rep)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variant_create_requests(principal_id,document_id,request_key,fingerprint,locale,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, docID, key, fingerprint, targetLocale, respData, tag); err != nil {
		return nil, err
	}
	return &projectResponse{status: 201, body: rep, etag: tag}, nil
}
