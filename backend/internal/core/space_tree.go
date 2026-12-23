package core

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const (
	maxSpaceTreeDepth  = 10
	maxSpaceFolderName = 200
)

// canManageSpaceTree centralizes Space unified-tree write authorization so it
// can be tightened independently if folder governance is split later (ADR-056).
func canManageSpaceTree(spaceRole string) bool {
	return slices.Contains(actionsFor(spaceRole), coreapi.PermissionAction("edit"))
}

type spaceNodeRow struct {
	id, space, project, kind, version string
	parent, name, slug, documentID    *string
	labels                            map[string]string
	position                          int
}

const selectSpaceNode = `SELECT n.id,n.space_id,s.project_id,n.kind,n.parent_node_id,n.position,n.name,n.labels,n.slug,n.document_id,n.metadata_version
 FROM space_nodes n JOIN spaces s ON s.id=n.space_id`

func decodeFolderLabels(raw []byte) (map[string]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var m map[string]string
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	if len(m) == 0 {
		return nil, nil
	}
	return m, nil
}

func encodeFolderLabels(labels map[string]string) ([]byte, error) {
	if len(labels) == 0 {
		return []byte("{}"), nil
	}
	return json.Marshal(labels)
}

func folderLabelsPtr(labels map[string]string) *map[string]string {
	if len(labels) == 0 {
		return nil
	}
	cloned := maps.Clone(labels)
	return &cloned
}

func canonicalFolderLabelsString(labels map[string]string) string {
	if len(labels) == 0 {
		return ""
	}
	keys := make([]string, 0, len(labels))
	for k := range labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for i, k := range keys {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(k)
		b.WriteByte('=')
		b.WriteString(labels[k])
	}
	return b.String()
}

func scanSpaceNode(row pgx.Row) (spaceNodeRow, error) {
	var r spaceNodeRow
	var rawLabels []byte
	err := row.Scan(&r.id, &r.space, &r.project, &r.kind, &r.parent, &r.position, &r.name, &rawLabels, &r.slug, &r.documentID, &r.version)
	if err != nil {
		return r, err
	}
	r.labels, err = decodeFolderLabels(rawLabels)
	return r, err
}

func parentKey(parent *string) string {
	if parent == nil {
		return ""
	}
	return *parent
}

func nullableIDOf(v *string) nullable.Nullable[coreapi.NullableId] {
	if v == nil {
		return nullable.NewNullNullable[coreapi.NullableId]()
	}
	return nullable.NewNullableWithValue(coreapi.NullableId(*v))
}

func spaceNodeAuth(organization, principal, project, space, role string) coreapi.AuthorizationContext {
	return coreapi.AuthorizationContext{
		PrincipalId:    principal,
		OrganizationId: organization,
		ProjectId:      project,
		SpaceId:        nullable.NewNullableWithValue(space),
		Role:           coreapi.AuthorizationContextRole(role),
	}
}

// spaceNodeETag hashes the stored row version, coordinates and caller role
// context so GET /spaces/{spaceId}/tree, POST /folders, PATCH and DELETE share
// one deterministic strong ETag without leaking hidden parent identifiers.
func spaceNodeETag(r spaceNodeRow, auth coreapi.AuthorizationContext) string {
	authDigest := etagFromJSON("", auth)
	raw := strings.Join([]string{
		r.version,
		r.id,
		r.space,
		r.kind,
		parentKey(r.parent),
		strconv.Itoa(r.position),
		stringOrEmpty(r.name),
		canonicalFolderLabelsString(r.labels),
		stringOrEmpty(r.slug),
		authDigest,
	}, "|")
	return `"` + digest(raw) + `"`
}

func spaceNodeOf(r spaceNodeRow, visibleParent *string, effectivePos int, auth coreapi.AuthorizationContext) coreapi.SpaceNode {
	name := nullable.NewNullNullable[coreapi.Name]()
	if r.kind == "folder" && r.name != nil {
		name = nullable.NewNullableWithValue(coreapi.Name(*r.name))
	}
	var labels *map[string]string
	if r.kind == "folder" {
		labels = folderLabelsPtr(r.labels)
	}
	var slug *coreapi.ContentSlug
	if r.kind == "folder" && r.slug != nil {
		s := coreapi.ContentSlug(*r.slug)
		slug = &s
	}
	return coreapi.SpaceNode{
		NodeId:        r.id,
		SpaceId:       r.space,
		ProjectId:     r.project,
		Kind:          coreapi.SpaceNodeKind(r.kind),
		ParentNodeId:  nullableIDOf(visibleParent),
		Position:      effectivePos,
		Name:          name,
		Labels:        labels,
		Slug:          slug,
		DocumentId:    nullableIDOf(r.documentID),
		Authorization: auth,
	}
}

func parseSpaceFolderName(raw json.RawMessage) (string, *projectResponse) {
	var name string
	if raw == nil || string(raw) == "null" || json.Unmarshal(raw, &name) != nil {
		return "", invalid("/name")
	}
	trimmed := strings.TrimSpace(name)
	runes := utf8.RuneCountInString(trimmed)
	if runes < 1 || runes > maxSpaceFolderName || strings.ContainsRune(trimmed, 0) {
		return "", invalid("/name")
	}
	return trimmed, nil
}

func parseSpaceFolderLabels(raw json.RawMessage) (map[string]string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return nil, invalid("/labels")
	}
	var incoming map[string]string
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&incoming) != nil || dec.More() || incoming == nil || len(incoming) > 50 {
		return nil, invalid("/labels")
	}
	if len(incoming) == 0 {
		return nil, nil
	}
	out := make(map[string]string, len(incoming))
	for loc, val := range incoming {
		if !localePattern.MatchString(loc) {
			return nil, invalid("/labels")
		}
		norm := normalizeLocale(loc)
		if _, dup := out[norm]; dup {
			return nil, invalid("/labels")
		}
		trimmed := strings.TrimSpace(val)
		runes := utf8.RuneCountInString(trimmed)
		if runes < 1 || runes > maxSpaceFolderName || strings.ContainsRune(trimmed, 0) {
			return nil, invalid("/labels")
		}
		out[norm] = trimmed
	}
	return out, nil
}

func parseSpacePosition(raw json.RawMessage) (int, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return 0, invalid("/position")
	}
	var pos int
	if json.Unmarshal(raw, &pos) != nil || pos < 1 {
		return 0, invalid("/position")
	}
	return pos, nil
}

func parseOptionalParentNodeID(raw json.RawMessage) (*string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return nil, nil
	}
	var id string
	if json.Unmarshal(raw, &id) != nil || !idPattern.MatchString(id) {
		return nil, invalid("/parentNodeId")
	}
	return &id, nil
}

func (s *projectSession) checkIfMatchETag(expected string) *projectResponse {
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED")
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST")
	}
	if conditions[0] != expected {
		return problem("RESOURCE_CONFLICT")
	}
	return nil
}

func (s *projectSession) spaceDefaultLocale(space string) (string, error) {
	var spaceLocale *string
	var projectLocale string
	err := s.tx.QueryRow(s.ctx, `SELECT s.default_locale,p.default_locale FROM spaces s JOIN projects p ON p.id=s.project_id WHERE s.id=$1`, space).
		Scan(&spaceLocale, &projectLocale)
	if err != nil {
		return "", err
	}
	if spaceLocale != nil && *spaceLocale != "" {
		return normalizeLocale(*spaceLocale), nil
	}
	return normalizeLocale(projectLocale), nil
}

func (s *projectSession) spaceNodeDepth(spaceID, nodeID string) (int, error) {
	var depth int
	err := s.tx.QueryRow(s.ctx, `WITH RECURSIVE anc AS (
  SELECT id,parent_node_id,1 AS depth FROM space_nodes WHERE space_id=$1 AND id=$2
  UNION ALL
  SELECT p.id,p.parent_node_id,anc.depth+1 FROM space_nodes p JOIN anc ON p.space_id=$1 AND p.id=anc.parent_node_id WHERE anc.depth<32
)
SELECT COALESCE(MAX(depth),0) FROM anc`, spaceID, nodeID).Scan(&depth)
	return depth, err
}

func (s *projectSession) spaceSubtreeHeight(spaceID, rootID string) (int, error) {
	var height int
	err := s.tx.QueryRow(s.ctx, `WITH RECURSIVE sub AS (
  SELECT id,1 AS depth FROM space_nodes WHERE space_id=$1 AND id=$2
  UNION ALL
  SELECT c.id,sub.depth+1 FROM space_nodes c JOIN sub ON c.space_id=$1 AND c.parent_node_id=sub.id WHERE sub.depth<32
)
SELECT COALESCE(MAX(depth),0) FROM sub`, spaceID, rootID).Scan(&height)
	return height, err
}

func (s *projectSession) spaceNodeInSubtree(spaceID, ancestorID, targetID string) (bool, error) {
	for current := targetID; current != ""; {
		if current == ancestorID {
			return true, nil
		}
		var parent *string
		if err := s.tx.QueryRow(s.ctx, "SELECT parent_node_id FROM space_nodes WHERE space_id=$1 AND id=$2", spaceID, current).Scan(&parent); err != nil {
			return false, err
		}
		if parent == nil {
			return false, nil
		}
		current = *parent
	}
	return false, nil
}

// validateTargetParent checks same-Space parent existence, folder-under-document
// prohibition, readable parent document check, cycle prevention and depth cap.
func (s *projectSession) validateTargetParent(spaceID, movingID, movingKind string, newParent *string, subtreeHeight int) (*projectResponse, error) {
	if newParent == nil {
		return nil, nil
	}
	if movingID != "" && *newParent == movingID {
		return invalid("/parentNodeId"), nil
	}
	var parentKind string
	var parentDocID *string
	err := s.tx.QueryRow(s.ctx, "SELECT kind,document_id FROM space_nodes WHERE space_id=$1 AND id=$2", spaceID, *newParent).Scan(&parentKind, &parentDocID)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("/parentNodeId"), nil
	}
	if err != nil {
		return nil, err
	}
	if movingKind == "folder" && parentKind != "folder" {
		return invalid("/parentNodeId"), nil
	}
	if parentKind == "document" && parentDocID != nil {
		doc, reject, e := s.loadDocument(*parentDocID, false)
		if e != nil {
			return nil, e
		}
		if reject != nil || !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("read")) {
			return invalid("/parentNodeId"), nil
		}
		if doc.documentKind == "file" || doc.documentKind == "board" {
			return invalid("/parentNodeId"), nil
		}
	}
	if movingID != "" {
		cyclic, e := s.spaceNodeInSubtree(spaceID, movingID, *newParent)
		if e != nil {
			return nil, e
		}
		if cyclic {
			return invalid("/parentNodeId"), nil
		}
	}
	depth, e := s.spaceNodeDepth(spaceID, *newParent)
	if e != nil {
		return nil, e
	}
	if depth == 0 || depth+subtreeHeight > maxSpaceTreeDepth {
		return invalid("/parentNodeId"), nil
	}
	return nil, nil
}

type treeSibling struct {
	id  string
	pos int
}

func (s *projectSession) listSiblingNodes(spaceID string, parentID *string, excludeID string) ([]treeSibling, error) {
	rows, err := s.tx.Query(s.ctx, `SELECT id,position FROM space_nodes
 WHERE space_id=$1 AND parent_node_id IS NOT DISTINCT FROM $2 AND ($3='' OR id<>$3)
 ORDER BY position ASC,id COLLATE "C" ASC`, spaceID, parentID, excludeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []treeSibling
	for rows.Next() {
		var sib treeSibling
		if err = rows.Scan(&sib.id, &sib.pos); err != nil {
			return nil, err
		}
		list = append(list, sib)
	}
	return list, rows.Err()
}

// spaceNodeMove is one row of a batched Space tree repositioning: the node,
// its new position and the fresh metadata_version written with it. parent is
// only written when reparent is set; nil then means the Space root.
type spaceNodeMove struct {
	id       string
	position int
	version  string
	reparent bool
	parent   *string
}

// renumberSpaceNodes applies a batch of position changes as one UPDATE over
// UNNEST instead of one statement per node; the parent of every row is left
// as is. The hierarchy and change triggers still fire once per affected row,
// exactly like the per-node updates they replace. Moves that also change the
// parent go through reparentSpaceNodes.
func (s *projectSession) renumberSpaceNodes(spaceID string, moves []spaceNodeMove) error {
	if len(moves) == 0 {
		return nil
	}
	ids, positions, versions := make([]string, len(moves)), make([]int, len(moves)), make([]string, len(moves))
	for i, move := range moves {
		ids[i], positions[i], versions[i] = move.id, move.position, move.version
	}
	_, err := s.tx.Exec(s.ctx, `UPDATE space_nodes AS n SET position=k.position,metadata_version=k.version
 FROM unnest($1::text[],$2::int[],$3::text[]) AS k(id,position,version)
 WHERE n.space_id=$4 AND n.id=k.id`, ids, positions, versions, spaceID)
	return err
}

// reparentSpaceNodes is renumberSpaceNodes for moves that also change the
// parent, in one statement for the whole batch.
func (s *projectSession) reparentSpaceNodes(spaceID string, moves []spaceNodeMove) error {
	if len(moves) == 0 {
		return nil
	}
	ids, parents := make([]string, len(moves)), make([]*string, len(moves))
	positions, versions := make([]int, len(moves)), make([]string, len(moves))
	for i, move := range moves {
		ids[i], parents[i], positions[i], versions[i] = move.id, move.parent, move.position, move.version
	}
	_, err := s.tx.Exec(s.ctx, `UPDATE space_nodes AS n SET parent_node_id=k.parent,position=k.position,metadata_version=k.version
 FROM unnest($1::text[],$2::text[],$3::int[],$4::text[]) AS k(id,parent,position,version)
 WHERE n.space_id=$5 AND n.id=k.id`, ids, parents, positions, versions, spaceID)
	return err
}

func (s *projectSession) insertAndRenumberSiblings(spaceID string, parentID *string, insertPos int) error {
	siblings, err := s.listSiblingNodes(spaceID, parentID, "")
	if err != nil {
		return err
	}
	moves := make([]spaceNodeMove, 0, max(0, len(siblings)-insertPos+1))
	for idx := insertPos - 1; idx < len(siblings); idx++ {
		moves = append(moves, spaceNodeMove{id: siblings[idx].id, position: idx + 2, version: randomSecretToken()})
	}
	return s.renumberSpaceNodes(spaceID, moves)
}

func (s *projectSession) renumberSiblingGroup(spaceID string, group []treeSibling, skipID string) error {
	moves := make([]spaceNodeMove, 0, len(group))
	for idx, sib := range group {
		if sib.id == skipID || sib.pos == idx+1 {
			continue
		}
		moves = append(moves, spaceNodeMove{id: sib.id, position: idx + 1, version: randomSecretToken()})
	}
	return s.renumberSpaceNodes(spaceID, moves)
}

type rawTreeDocumentMeta struct {
	role, ownerUserID *string
	slug              *string
	documentKind      string
	description       string
	title             string
	editorialState    coreapi.EditorialState
	file              *coreapi.DocumentFileSummary
	board             *coreapi.DocumentBoardSummary
	variants          []coreapi.VariantSummary
}

func findFolderLabel(labels map[string]string, target string) (string, bool) {
	if len(labels) == 0 || target == "" {
		return "", false
	}
	if v, ok := labels[target]; ok && strings.TrimSpace(v) != "" {
		return v, true
	}
	for loc, v := range labels {
		if strings.EqualFold(loc, target) && strings.TrimSpace(v) != "" {
			return v, true
		}
	}
	return "", false
}

// selectFolderDisplayTitle resolves the folder display title for an optional
// requestedLocale, marking missingRequestedLocale when requestedLocale differs
// from the Space defaultLocale and has no localized entry in labels.
func selectFolderDisplayTitle(name string, labels map[string]string, defaultLocale string, requestedLocale *string) (string, bool) {
	defaultTitle := name
	if v, ok := findFolderLabel(labels, defaultLocale); ok {
		defaultTitle = v
	}
	if requestedLocale != nil && *requestedLocale != "" {
		if v, ok := findFolderLabel(labels, *requestedLocale); ok {
			return v, false
		}
		if defaultLocale != "" && strings.EqualFold(*requestedLocale, defaultLocale) {
			return name, false
		}
		return defaultTitle, true
	}
	return defaultTitle, false
}

// selectDocumentDisplayTitle chooses the display title and editorial state for a
// document node under the optional requestedLocale with deterministic fallback.
func selectDocumentDisplayTitle(variants []coreapi.VariantSummary, defaultLocale string, requestedLocale *string) (string, bool, coreapi.EditorialState) {
	find := func(target string) (coreapi.VariantSummary, bool) {
		for _, v := range variants {
			if v.Locale == target {
				return v, true
			}
		}
		for _, v := range variants {
			if strings.EqualFold(v.Locale, target) {
				return v, true
			}
		}
		return coreapi.VariantSummary{}, false
	}
	if len(variants) == 0 {
		return "", false, coreapi.EditorialState("draft")
	}
	if requestedLocale != nil && *requestedLocale != "" {
		if v, ok := find(*requestedLocale); ok {
			return v.Title, false, coreapi.EditorialState(v.EditorialState)
		}
		if v, ok := find(defaultLocale); ok {
			return v.Title, true, coreapi.EditorialState(v.EditorialState)
		}
		return variants[0].Title, true, coreapi.EditorialState(variants[0].EditorialState)
	}
	if v, ok := find(defaultLocale); ok {
		return v.Title, false, coreapi.EditorialState(v.EditorialState)
	}
	return variants[0].Title, false, coreapi.EditorialState(variants[0].EditorialState)
}

type projectedTreePlacement struct {
	visibleParent *string
	position      int
	ancestors     []coreapi.SpaceNodeAncestor
}

// projectVisibleSpaceTree filters out unreadable documents and floats readable
// descendants up to their nearest visible ancestor (or Space root), assigning
// dense 1-based positions and collecting ordered SpaceTreeNode entries.
func projectVisibleSpaceTree(
	nodes []spaceNodeRow,
	visibleDocs map[string]rawTreeDocumentMeta,
	organization, principal, spaceRole, defaultLocale string,
	requestedLocale *string,
) ([]coreapi.SpaceTreeNode, map[string]projectedTreePlacement) {
	children := make(map[string][]spaceNodeRow)
	for _, n := range nodes {
		children[parentKey(n.parent)] = append(children[parentKey(n.parent)], n)
	}
	siblingCounts := make(map[string]int)
	projected := make([]coreapi.SpaceTreeNode, 0, len(nodes))
	placements := make(map[string]projectedTreePlacement, len(visibleDocs))

	var visit func(rawParent string, visibleParent *string, trail []coreapi.SpaceNodeAncestor)
	visit = func(rawParent string, visibleParent *string, trail []coreapi.SpaceNodeAncestor) {
		for _, n := range children[rawParent] {
			if n.kind == "folder" {
				pk := parentKey(visibleParent)
				siblingCounts[pk]++
				pos := siblingCounts[pk]
				auth := spaceNodeAuth(organization, principal, n.project, n.space, spaceRole)
				var slug *coreapi.ContentSlug
				if n.slug != nil {
					s := coreapi.ContentSlug(*n.slug)
					slug = &s
				}
				name := coreapi.Name("")
				if n.name != nil {
					name = coreapi.Name(*n.name)
				}
				displayTitle, missing := selectFolderDisplayTitle(string(name), n.labels, defaultLocale, requestedLocale)
				defaultDisplayTitle, _ := selectFolderDisplayTitle(string(name), n.labels, defaultLocale, nil)
				projected = append(projected, coreapi.SpaceTreeNode{
					NodeId:                 n.id,
					Kind:                   coreapi.SpaceNodeKind("folder"),
					ParentNodeId:           nullableIDOf(visibleParent),
					Position:               pos,
					Etag:                   spaceNodeETag(n, auth),
					Name:                   nullable.NewNullableWithValue(name),
					Labels:                 folderLabelsPtr(n.labels),
					Slug:                   slug,
					DocumentId:             nullable.NewNullNullable[coreapi.NullableId](),
					OwnerUserId:            nullable.NewNullNullable[coreapi.NullableId](),
					DisplayTitle:           nullable.NewNullableWithValue(coreapi.Name(displayTitle)),
					MissingRequestedLocale: missing,
					EditorialState:         nullable.NewNullNullable[coreapi.EditorialState](),
					Variants:               []coreapi.VariantSummary{},
				})
				nextTrail := append(slices.Clone(trail), coreapi.SpaceNodeAncestor{
					NodeId: n.id,
					Kind:   coreapi.SpaceNodeKind("folder"),
					Title:  coreapi.Name(defaultDisplayTitle),
					Slug:   slug,
				})
				idCopy := n.id
				visit(n.id, &idCopy, nextTrail)
				continue
			}

			docID := stringOrEmpty(n.documentID)
			meta, visible := visibleDocs[docID]
			if !visible {
				// Hidden parent document: omit completely and float readable
				// descendants directly under visibleParent/trail.
				visit(n.id, visibleParent, trail)
				continue
			}
			pk := parentKey(visibleParent)
			siblingCounts[pk]++
			pos := siblingCounts[pk]
			auth := spaceNodeAuth(organization, principal, n.project, n.space, stringOrEmpty(meta.role))
			docKind := coreapi.DocumentKind(meta.documentKind)
			if docKind == "" {
				docKind = coreapi.Kdoc
			}
			desc := meta.description
			title, missing, state := docID, false, coreapi.EditorialState("draft")
			defaultTitle := docID
			variants := meta.variants
			if variants == nil {
				variants = []coreapi.VariantSummary{}
			}
			if docKind == coreapi.File || docKind == coreapi.Board {
				if strings.TrimSpace(meta.title) != "" {
					title = meta.title
					defaultTitle = meta.title
				} else if meta.slug != nil && *meta.slug != "" {
					title = *meta.slug
					defaultTitle = *meta.slug
				}
				missing = false
				if meta.editorialState != "" {
					state = meta.editorialState
				}
				variants = []coreapi.VariantSummary{}
			} else if len(variants) > 0 {
				title, missing, state = selectDocumentDisplayTitle(variants, defaultLocale, requestedLocale)
				defaultTitle, _, _ = selectDocumentDisplayTitle(variants, defaultLocale, nil)
			}
			var slug *coreapi.ContentSlug
			if meta.slug != nil {
				s := coreapi.ContentSlug(*meta.slug)
				slug = &s
			}
			var parentCopy *string
			if visibleParent != nil {
				v := *visibleParent
				parentCopy = &v
			}
			placements[docID] = projectedTreePlacement{
				visibleParent: parentCopy,
				position:      pos,
				ancestors:     slices.Clone(trail),
			}
			projected = append(projected, coreapi.SpaceTreeNode{
				NodeId:                 n.id,
				Kind:                   coreapi.SpaceNodeKind("document"),
				DocumentKind:           &docKind,
				Description:            &desc,
				File:                   meta.file,
				Board:                  meta.board,
				ParentNodeId:           nullableIDOf(visibleParent),
				Position:               pos,
				Etag:                   spaceNodeETag(n, auth),
				Name:                   nullable.NewNullNullable[coreapi.Name](),
				Slug:                   slug,
				DocumentId:             nullableIDOf(n.documentID),
				OwnerUserId:            nullableIDOf(meta.ownerUserID),
				DisplayTitle:           nullable.NewNullableWithValue(coreapi.Name(title)),
				MissingRequestedLocale: missing,
				EditorialState:         nullable.NewNullableWithValue(state),
				Variants:               variants,
			})
			nextTrail := append(slices.Clone(trail), coreapi.SpaceNodeAncestor{
				NodeId: n.id,
				Kind:   coreapi.SpaceNodeKind("document"),
				Title:  coreapi.Name(defaultTitle),
				Slug:   slug,
			})
			idCopy := n.id
			visit(n.id, &idCopy, nextTrail)
		}
	}

	visit("", nil, nil)

	// Sort strictly by (parentNodeId NULLS FIRST, position ASC, nodeId ASC).
	sort.SliceStable(projected, func(i, j int) bool {
		pi := nullableIDStr(projected[i].ParentNodeId)
		pj := nullableIDStr(projected[j].ParentNodeId)
		if pi != pj {
			return pi < pj
		}
		if projected[i].Position != projected[j].Position {
			return projected[i].Position < projected[j].Position
		}
		return projected[i].NodeId < projected[j].NodeId
	})
	return projected, placements
}

func nullableIDStr(v nullable.Nullable[coreapi.NullableId]) string {
	if v.IsNull() {
		return ""
	}
	id, err := v.Get()
	if err != nil {
		return ""
	}
	return string(id)
}

func (s *projectSession) loadSpaceTreePlacements(spaceID, organization, defaultLocale string) (map[string]projectedTreePlacement, error) {
	var spaceRole string
	err := s.tx.QueryRow(s.ctx, `SELECT CASE WHEN core_project_role(s.project_id,$2) IS NULL THEN ''
 ELSE COALESCE(core_space_role(s.id,$2),'') END FROM spaces s WHERE s.id=$1`, spaceID, s.principal).Scan(&spaceRole)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(actionsFor(spaceRole), coreapi.PermissionAction("read")) {
		return map[string]projectedTreePlacement{}, nil
	}
	nodes, visibleDocs, err := s.loadSpaceTreeInputs(spaceID)
	if err != nil {
		return nil, err
	}
	_, placements := projectVisibleSpaceTree(nodes, visibleDocs, organization, s.principal, spaceRole, defaultLocale, nil)
	return placements, nil
}

// documentPlacementInput carries what projectVisibleSpaceTree needs to place
// one Document; trailDocs are the readable ancestor chain Documents whose
// display titles still have to be attached as variants.
type documentPlacementInput struct {
	nodes                    []spaceNodeRow
	visibleDocs              map[string]rawTreeDocumentMeta
	spaceRole, defaultLocale string
	trailDocs                []string
}

// documentPlacementInput resolves the visible Space tree coordinates (visible
// parent, position, ancestor path) of one Document without loading the whole
// Space tree. One recursive statement gathers only what can influence that
// result: the node's ancestor chain, every earlier sibling along the chain and
// the descendants those earlier siblings float up through hidden Documents.
// Later siblings and the subtrees of visible earlier siblings are never visited
// before the target, so omitting them cannot change its placement, and
// projectVisibleSpaceTree remains the single implementation of the rules.
// Readability inside the statement is readableDocumentPredicateSQL, the SQL
// form of documentRow.role() pinned by TestP8T014KeysetIntegration.
//
// A nil input (with a nil error) means the Document has no placement: it is
// outside the tree, or the caller cannot read the Space.
func (s *projectSession) documentPlacementInput(r documentRow) (*documentPlacementInput, error) {
	readable := readableDocumentPredicateSQL(r.memberRole == "administrator", "$2")
	rows, err := s.tx.Query(s.ctx, `WITH RECURSIVE
chain AS (
  SELECT n.id,n.parent_node_id,n.position,0 AS depth FROM space_nodes n
  WHERE n.space_id=$1 AND n.kind='document' AND n.document_id=$3
  UNION ALL
  SELECT p.id,p.parent_node_id,p.position,c.depth+1 FROM space_nodes p JOIN chain c ON p.space_id=$1 AND p.id=c.parent_node_id
  WHERE c.depth<32),
seeds AS (
  SELECT sib.id FROM space_nodes sib JOIN chain c ON sib.space_id=$1 AND sib.parent_node_id IS NOT DISTINCT FROM c.parent_node_id
  WHERE (sib.position,sib.id COLLATE "C") < (c.position,c.id COLLATE "C")),
walk AS (
  SELECT n.id,n.parent_node_id,n.kind,n.document_id FROM space_nodes n WHERE n.space_id=$1 AND n.id IN (SELECT id FROM seeds)
  UNION ALL
  SELECT ch.id,ch.parent_node_id,ch.kind,ch.document_id FROM space_nodes ch JOIN walk w ON ch.space_id=$1 AND ch.parent_node_id=w.id
  WHERE w.kind='document' AND NOT EXISTS (
    SELECT 1 FROM documents d JOIN spaces s ON s.id=d.space_id
    WHERE d.id=w.document_id AND d.deleted_at IS NULL AND d.project_id=$4 AND `+readable+`)),
members AS (
  SELECT c.id,TRUE AS in_chain FROM chain c
  UNION
  SELECT w.id,FALSE FROM walk w)
SELECT n.id,n.space_id,s.project_id,n.kind,n.parent_node_id,n.position,n.name,n.labels,n.slug,n.document_id,n.metadata_version,
 x.in_chain,d.slug,
 CASE WHEN n.kind<>'document' THEN NULL WHEN d.id IS NULL THEN FALSE ELSE (d.project_id=$4 AND `+readable+`) END,
 (SELECT CASE WHEN core_project_role(sp.project_id,$2) IS NULL THEN '' ELSE COALESCE(core_space_role(sp.id,$2),'') END
  FROM spaces sp WHERE sp.id=$1),
 (SELECT COALESCE(NULLIF(sp.default_locale,''),pr.default_locale) FROM spaces sp JOIN projects pr ON pr.id=sp.project_id WHERE sp.id=$1)
FROM members x
JOIN space_nodes n ON n.space_id=$1 AND n.id=x.id
JOIN spaces s ON s.id=n.space_id
LEFT JOIN documents d ON n.kind='document' AND d.id=n.document_id AND d.deleted_at IS NULL
ORDER BY n.position,n.id COLLATE "C"`, r.space, s.principal, r.id, r.project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	in := &documentPlacementInput{visibleDocs: map[string]rawTreeDocumentMeta{}}
	for rows.Next() {
		var n spaceNodeRow
		var rawLabels []byte
		var inChain, isReadable *bool
		var documentSlug, locale *string
		if err = rows.Scan(&n.id, &n.space, &n.project, &n.kind, &n.parent, &n.position, &n.name, &rawLabels, &n.slug, &n.documentID, &n.version,
			&inChain, &documentSlug, &isReadable, &in.spaceRole, &locale); err != nil {
			return nil, err
		}
		if n.labels, err = decodeFolderLabels(rawLabels); err != nil {
			return nil, err
		}
		in.nodes = append(in.nodes, n)
		in.defaultLocale = *locale
		if n.documentID != nil && isReadable != nil && *isReadable {
			docID := *n.documentID
			meta := rawTreeDocumentMeta{}
			if *inChain {
				// Ancestor Documents lend their slug and display title to the path.
				meta.slug = documentSlug
				in.trailDocs = append(in.trailDocs, docID)
			}
			in.visibleDocs[docID] = meta
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(in.nodes) == 0 || !slices.Contains(actionsFor(in.spaceRole), coreapi.PermissionAction("read")) {
		return nil, nil
	}
	return in, nil
}

// loadSpaceTreePlacementsForSpaces resolves the placements of many Spaces in a
// constant number of statements: one role/default-Locale lookup for the whole
// batch, then one nodes, one readable-document and one variant query shared by
// every readable Space. A Space without read access resolves to an empty set,
// exactly like loadSpaceTreePlacements.
func (s *projectSession) loadSpaceTreePlacementsForSpaces(spaceIDs []string, organization string) (map[string]map[string]projectedTreePlacement, error) {
	out := make(map[string]map[string]projectedTreePlacement, len(spaceIDs))
	if len(spaceIDs) == 0 {
		return out, nil
	}
	rows, err := s.tx.Query(s.ctx, spaceRolesByIDsCTE("$1", "$2")+`SELECT s.id,
 CASE WHEN pr.role IS NULL THEN '' ELSE COALESCE(sr.role,'') END,
 s.default_locale,p.default_locale
 FROM spaces s JOIN projects p ON p.id=s.project_id
 JOIN project_roles pr ON pr.project_id=s.project_id
 LEFT JOIN space_roles sr ON sr.space_id=s.id
 WHERE s.id = ANY($1)`, spaceIDs, s.principal)
	if err != nil {
		return nil, err
	}
	type spacePlacementMeta struct{ role, defaultLocale string }
	metas := map[string]spacePlacementMeta{}
	var readable []string
	for rows.Next() {
		var id, role, projectLocale string
		var spaceLocale *string
		if err = rows.Scan(&id, &role, &spaceLocale, &projectLocale); err != nil {
			rows.Close()
			return nil, err
		}
		// Same effective default Locale rule as spaceDefaultLocale.
		defaultLocale := projectLocale
		if spaceLocale != nil && *spaceLocale != "" {
			defaultLocale = *spaceLocale
		}
		if slices.Contains(actionsFor(role), coreapi.PermissionAction("read")) {
			metas[id] = spacePlacementMeta{role: role, defaultLocale: normalizeLocale(defaultLocale)}
			readable = append(readable, id)
		}
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	nodes, visibleDocs, err := s.loadSpaceTreeInputsForSpaces(readable)
	if err != nil {
		return nil, err
	}
	nodesBySpace := make(map[string][]spaceNodeRow, len(readable))
	for _, n := range nodes {
		nodesBySpace[n.space] = append(nodesBySpace[n.space], n)
	}
	for _, spaceID := range readable {
		meta := metas[spaceID]
		_, placements := projectVisibleSpaceTree(nodesBySpace[spaceID], visibleDocs, organization, s.principal, meta.role, meta.defaultLocale, nil)
		out[spaceID] = placements
	}
	return out, nil
}

func (s *projectSession) loadSpaceTreeInputs(spaceID string) ([]spaceNodeRow, map[string]rawTreeDocumentMeta, error) {
	return s.loadSpaceTreeInputsForSpaces([]string{spaceID})
}

// loadSpaceTreeInputsForSpaces is the batch form of loadSpaceTreeInputs: nodes
// come back grouped by Space in tree order, and the readable-document map is
// shared because a document node only ever references its own Space.
func (s *projectSession) loadSpaceTreeInputsForSpaces(spaceIDs []string) ([]spaceNodeRow, map[string]rawTreeDocumentMeta, error) {
	if len(spaceIDs) == 0 {
		return nil, map[string]rawTreeDocumentMeta{}, nil
	}
	rows, err := s.tx.Query(s.ctx, selectSpaceNode+` WHERE n.space_id = ANY($1) ORDER BY n.space_id COLLATE "C" ASC,n.position ASC,n.id COLLATE "C" ASC`, spaceIDs)
	if err != nil {
		return nil, nil, err
	}
	var nodes []spaceNodeRow
	for rows.Next() {
		n, e := scanSpaceNode(rows)
		if e != nil {
			rows.Close()
			return nil, nil, e
		}
		nodes = append(nodes, n)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, nil, err
	}

	drows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.space_id = ANY($1) AND d.deleted_at IS NULL ORDER BY d.space_id COLLATE "C" ASC,d.id COLLATE "C" ASC`, spaceIDs, s.principal)
	if err != nil {
		return nil, nil, err
	}
	visibleDocs := make(map[string]rawTreeDocumentMeta)
	for drows.Next() {
		d, e := scanDocument(drows)
		if e != nil {
			drows.Close()
			return nil, nil, e
		}
		role := d.role()
		if !slices.Contains(actionsFor(role), coreapi.PermissionAction("read")) {
			continue
		}
		rCopy := role
		visibleDocs[d.id] = rawTreeDocumentMeta{
			role:         &rCopy,
			ownerUserID:  d.owner,
			slug:         d.slug,
			documentKind: d.documentKind,
			description:  d.description,
		}
	}
	err = drows.Err()
	drows.Close()
	if err != nil {
		return nil, nil, err
	}

	if len(visibleDocs) > 0 {
		vrows, err := s.tx.Query(s.ctx, `SELECT v.document_id,v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.title,w.audience,w.has_unapproved_changes
 FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 JOIN documents d ON d.id=v.document_id
 WHERE d.space_id = ANY($1) AND d.deleted_at IS NULL AND v.deleted_at IS NULL
 ORDER BY v.document_id COLLATE "C",v.locale COLLATE "C"`, spaceIDs)
		if err != nil {
			return nil, nil, err
		}
		for vrows.Next() {
			var docID string
			var v coreapi.VariantSummary
			var approved, review *int
			var audience coreapi.Audience
			var hasUnapproved bool
			if err = vrows.Scan(&docID, &v.Locale, &v.EditorialState, &approved, &review, &v.Title, &audience, &hasUnapproved); err != nil {
				vrows.Close()
				return nil, nil, err
			}
			meta, ok := visibleDocs[docID]
			if !ok {
				continue
			}
			v.Audience = &audience
			v.HasUnapprovedChanges = &hasUnapproved
			v.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if approved != nil {
				v.ApprovedRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approved))
			}
			v.ReviewRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if review != nil {
				v.ReviewRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*review))
			}
			meta.variants = append(meta.variants, v)
			visibleDocs[docID] = meta
		}
		err = vrows.Err()
		vrows.Close()
		if err != nil {
			return nil, nil, err
		}
		if err = loadNonKdocTreeMetaTx(s.ctx, s.tx, visibleDocs); err != nil {
			return nil, nil, err
		}
		var boardIDs []string
		for docID, meta := range visibleDocs {
			if meta.documentKind == "board" {
				boardIDs = append(boardIDs, docID)
			}
		}
		if len(boardIDs) > 0 {
			var orgID string
			if err = s.tx.QueryRow(s.ctx, `SELECT p.organization_id FROM projects p JOIN spaces s ON s.project_id=p.id WHERE s.id=$1`, spaceIDs[0]).Scan(&orgID); err != nil {
				return nil, nil, err
			}
			boardMap, bErr := s.loadBoardSummariesTx(boardIDs, orgID)
			if bErr != nil {
				return nil, nil, bErr
			}
			for docID, summary := range boardMap {
				meta := visibleDocs[docID]
				meta.board = summary
				visibleDocs[docID] = meta
			}
		}
	}
	return nodes, visibleDocs, nil
}

func (s *projectSession) getSpaceTree(spaceID string, q url.Values) (*projectResponse, error) {
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	owner, reject, err := s.loadSpace(spaceID, project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	var requestedLocale *string
	requestedField := nullable.NewNullNullable[coreapi.Locale]()
	if rawLocale, ok := q["locale"]; ok {
		if len(rawLocale) != 1 || !localePattern.MatchString(rawLocale[0]) {
			return invalid("/locale"), nil
		}
		norm := normalizeLocale(rawLocale[0])
		requestedLocale = &norm
		requestedField = nullable.NewNullableWithValue(coreapi.Locale(norm))
	}
	defaultLocale := normalizeLocale(p.DefaultLocale)
	if owner.locale != nil && *owner.locale != "" {
		defaultLocale = normalizeLocale(*owner.locale)
	}
	nodes, visibleDocs, err := s.loadSpaceTreeInputs(spaceID)
	if err != nil {
		return nil, err
	}
	projected, _ := projectVisibleSpaceTree(nodes, visibleDocs, p.OrganizationId, s.principal, owner.role, defaultLocale, requestedLocale)
	folders, docs := 0, 0
	for _, item := range projected {
		if item.Kind == "folder" {
			folders++
		} else {
			docs++
		}
	}
	resp := coreapi.SpaceTreeResponse{
		SpaceId:         spaceID,
		ProjectId:       project,
		DefaultLocale:   coreapi.Locale(defaultLocale),
		RequestedLocale: requestedField,
		Nodes:           projected,
		Summary: coreapi.SpaceTreeSummary{
			TotalNodes:    len(projected),
			FolderCount:   folders,
			DocumentCount: docs,
		},
		Authorization: spaceNodeAuth(p.OrganizationId, s.principal, project, spaceID, owner.role),
	}
	return &projectResponse{status: 200, body: resp}, nil
}

func (s *projectSession) createSpaceFolder(spaceID string) (*projectResponse, error) {
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	owner, reject, err := s.loadSpace(spaceID, project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !canManageSpaceTree(owner.role) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || owner.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint, storedNodeID, storedETag string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,node_id,response_body,response_etag FROM space_folder_create_requests
 WHERE principal_id=$1 AND space_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, spaceID, key).Scan(&storedFingerprint, &storedNodeID, &storedBody, &storedETag)
	if err == nil {
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.SpaceNode
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		currentAuth := spaceNodeAuth(p.OrganizationId, s.principal, project, spaceID, owner.role)
		if original.Authorization.Role != currentAuth.Role {
			original.Authorization = currentAuth
			if row, rowErr := scanSpaceNode(s.tx.QueryRow(s.ctx, selectSpaceNode+" WHERE n.id=$1 AND n.space_id=$2", storedNodeID, spaceID)); rowErr == nil {
				storedETag = spaceNodeETag(row, currentAuth)
			}
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	body := s.wire.body
	for k := range body {
		if k != "name" && k != "labels" && k != "slug" && k != "parentNodeId" && k != "position" {
			return invalid(""), nil
		}
	}
	name, reject := parseSpaceFolderName(body["name"])
	if reject != nil {
		return reject, nil
	}
	var labels map[string]string
	if rawLabels, hasLabels := body["labels"]; hasLabels {
		var labelsReject *projectResponse
		labels, labelsReject = parseSpaceFolderLabels(rawLabels)
		if labelsReject != nil {
			return labelsReject, nil
		}
	}
	explicitSlug, reject := requestedContentSlug(body)
	if reject != nil {
		return reject, nil
	}
	parentID, reject := parseOptionalParentNodeID(body["parentNodeId"])
	if reject != nil {
		return reject, nil
	}
	var targetPos *int
	if rawPos, hasPos := body["position"]; hasPos {
		pos, posReject := parseSpacePosition(rawPos)
		if posReject != nil {
			return posReject, nil
		}
		targetPos = &pos
	}
	if reject, err = s.validateTargetParent(spaceID, "", "folder", parentID, 1); reject != nil || err != nil {
		return reject, err
	}
	siblings, err := s.listSiblingNodes(spaceID, parentID, "")
	if err != nil {
		return nil, err
	}
	pos := len(siblings) + 1
	if targetPos != nil {
		if *targetPos > len(siblings)+1 {
			return invalid("/position"), nil
		}
		pos = *targetPos
	}

	if _, err = s.tx.Exec(s.ctx, "DELETE FROM space_folder_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3",
		s.principal, spaceID, key); err != nil {
		return nil, err
	}
	slug, err := s.allocateContentSlug(spaceID, name, "folder", explicitSlug)
	if err != nil {
		return nil, err
	}
	if pos <= len(siblings) {
		if err = s.insertAndRenumberSiblings(spaceID, parentID, pos); err != nil {
			return nil, err
		}
	}
	labelsJSON, err := encodeFolderLabels(labels)
	if err != nil {
		return nil, err
	}
	id := newEntityID("f")
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,labels,slug,document_id,metadata_version)
 VALUES($1,$2,'folder',$3,$4,$5,$6::jsonb,$7,NULL,$8)`, id, spaceID, parentID, pos, name, string(labelsJSON), slug, version); err != nil {
		return contentSlugWriteError(err)
	}
	row, err := scanSpaceNode(s.tx.QueryRow(s.ctx, selectSpaceNode+" WHERE n.id=$1 AND n.space_id=$2", id, spaceID))
	if err != nil {
		return nil, err
	}
	auth := spaceNodeAuth(p.OrganizationId, s.principal, project, spaceID, owner.role)
	created := spaceNodeOf(row, row.parent, row.position, auth)
	tag := spaceNodeETag(row, auth)
	data, err := json.Marshal(created)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_folder_create_requests(principal_id,space_id,request_key,fingerprint,node_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, spaceID, key, fingerprint, id, data, tag); err != nil {
		return nil, err
	}
	return &projectResponse{status: 201, body: created, etag: tag}, nil
}

func (s *projectSession) updateSpaceNode(spaceID, nodeID string) (*projectResponse, error) {
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	owner, reject, err := s.loadSpace(spaceID, project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !canManageSpaceTree(owner.role) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || owner.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if !idPattern.MatchString(nodeID) {
		return invalid("/nodeId"), nil
	}
	row, err := scanSpaceNode(s.tx.QueryRow(s.ctx, selectSpaceNode+" WHERE n.id=$1 AND n.space_id=$2 FOR UPDATE OF n", nodeID, spaceID))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}

	nodeRole := owner.role
	if row.kind == "document" {
		docRow, reject, err := s.loadDocument(stringOrEmpty(row.documentID), true)
		if reject != nil || err != nil {
			return reject, err
		}
		if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		nodeRole = docRow.role()
	}

	auth := spaceNodeAuth(p.OrganizationId, s.principal, project, spaceID, nodeRole)
	currentTag := spaceNodeETag(row, auth)
	if reject = s.checkIfMatchETag(currentTag); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	for k := range body {
		if k != "name" && k != "labels" && k != "slug" && k != "parentNodeId" && k != "position" {
			return invalid(""), nil
		}
	}

	newName := row.name
	if rawName, hasName := body["name"]; hasName {
		if row.kind != "folder" {
			return invalid("/name"), nil
		}
		parsed, reject := parseSpaceFolderName(rawName)
		if reject != nil {
			return reject, nil
		}
		newName = &parsed
	}
	newLabels := row.labels
	if rawLabels, hasLabels := body["labels"]; hasLabels {
		if row.kind != "folder" {
			return invalid("/labels"), nil
		}
		parsed, reject := parseSpaceFolderLabels(rawLabels)
		if reject != nil {
			return reject, nil
		}
		newLabels = parsed
	}
	newSlug := row.slug
	if _, hasSlug := body["slug"]; hasSlug {
		if row.kind != "folder" {
			return invalid("/slug"), nil
		}
		parsed, reject := requestedContentSlug(body)
		if reject != nil {
			return reject, nil
		}
		newSlug = parsed
	}

	newParent := row.parent
	hasParent := false
	if rawParent, ok := body["parentNodeId"]; ok {
		hasParent = true
		parsedParent, reject := parseOptionalParentNodeID(rawParent)
		if reject != nil {
			return reject, nil
		}
		newParent = parsedParent
	}

	var reqPos *int
	if rawPos, hasPos := body["position"]; hasPos {
		parsedPos, reject := parseSpacePosition(rawPos)
		if reject != nil {
			return reject, nil
		}
		reqPos = &parsedPos
	}

	moving := parentKey(row.parent) != parentKey(newParent)
	if moving {
		height, err := s.spaceSubtreeHeight(spaceID, row.id)
		if err != nil {
			return nil, err
		}
		if reject, err = s.validateTargetParent(spaceID, row.id, row.kind, newParent, height); reject != nil || err != nil {
			return reject, err
		}
	} else if hasParent && newParent != nil {
		// Prevent probing a restricted hidden parent by passing its ID as parentNodeId.
		if reject, err = s.validateTargetParent(spaceID, row.id, row.kind, newParent, 1); reject != nil || err != nil {
			return reject, err
		}
	}

	targetOthers, err := s.listSiblingNodes(spaceID, newParent, row.id)
	if err != nil {
		return nil, err
	}
	targetPos := row.position
	if reqPos != nil {
		if *reqPos > len(targetOthers)+1 {
			return invalid("/position"), nil
		}
		targetPos = *reqPos
	} else if moving {
		targetPos = len(targetOthers) + 1
	}

	nameChanged := stringOrEmpty(newName) != stringOrEmpty(row.name)
	labelsChanged := !maps.Equal(newLabels, row.labels)
	slugChanged := stringOrEmpty(newSlug) != stringOrEmpty(row.slug)
	if !moving && targetPos == row.position && !nameChanged && !labelsChanged && !slugChanged {
		return s.spaceNodeResponse(row, auth, currentTag, p.OrganizationId)
	}

	labelsJSON, err := encodeFolderLabels(newLabels)
	if err != nil {
		return nil, err
	}

	if !moving && targetPos == row.position {
		row.name = newName
		row.labels = newLabels
		row.slug = newSlug
		row.version = randomSecretToken()
		if _, err = s.tx.Exec(s.ctx, `UPDATE space_nodes SET name=$2,labels=$3::jsonb,slug=$4,metadata_version=$5 WHERE id=$1`,
			row.id, row.name, string(labelsJSON), row.slug, row.version); err != nil {
			return contentSlugWriteError(err)
		}
		return s.spaceNodeResponse(row, auth, spaceNodeETag(row, auth), p.OrganizationId)
	}

	if moving {
		oldOthers, err := s.listSiblingNodes(spaceID, row.parent, row.id)
		if err != nil {
			return nil, err
		}
		if err = s.renumberSiblingGroup(spaceID, oldOthers, ""); err != nil {
			return nil, err
		}
	}

	merged := make([]treeSibling, 0, len(targetOthers)+1)
	insertIdx := targetPos - 1
	merged = append(merged, targetOthers[:insertIdx]...)
	merged = append(merged, treeSibling{id: row.id, pos: targetPos})
	merged = append(merged, targetOthers[insertIdx:]...)
	if err = s.renumberSiblingGroup(spaceID, merged, row.id); err != nil {
		return nil, err
	}

	row.parent = newParent
	row.position = targetPos
	row.name = newName
	row.labels = newLabels
	row.slug = newSlug
	row.version = randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE space_nodes SET parent_node_id=$2,position=$3,name=$4,labels=$5::jsonb,slug=$6,metadata_version=$7 WHERE id=$1`,
		row.id, row.parent, row.position, row.name, string(labelsJSON), row.slug, row.version); err != nil {
		return contentSlugWriteError(err)
	}
	return s.spaceNodeResponse(row, auth, spaceNodeETag(row, auth), p.OrganizationId)
}

func (s *projectSession) spaceNodeResponse(row spaceNodeRow, auth coreapi.AuthorizationContext, tag, organization string) (*projectResponse, error) {
	visibleParent := row.parent
	effectivePos := row.position
	if row.kind == "document" && row.documentID != nil {
		defaultLocale, err := s.spaceDefaultLocale(row.space)
		if err != nil {
			return nil, err
		}
		placements, err := s.loadSpaceTreePlacements(row.space, organization, defaultLocale)
		if err != nil {
			return nil, err
		}
		if placement, ok := placements[*row.documentID]; ok {
			visibleParent = placement.visibleParent
			effectivePos = placement.position
		}
	}
	return &projectResponse{status: 200, body: spaceNodeOf(row, visibleParent, effectivePos, auth), etag: tag}, nil
}

func (s *projectSession) nodeReferencedBySites(projectID, spaceID, nodeID string) (bool, error) {
	var inSources bool
	if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(
  SELECT 1 FROM site_sources ss
  JOIN sites s ON s.id=ss.site_id
  CROSS JOIN LATERAL jsonb_array_elements(ss.sources) AS elem
  WHERE s.project_id=$1
    AND elem->>'kind'='subtree'
    AND elem->>'spaceId'=$2
    AND elem->>'rootNodeId'=$3
)`, projectID, spaceID, nodeID).Scan(&inSources); err != nil {
		return false, err
	}
	if inSources {
		return true, nil
	}
	var inNavigation bool
	if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(
  WITH RECURSIVE walk AS (
    SELECT elem AS node,1 AS depth
    FROM site_navigation sn
    JOIN sites s ON s.id=sn.site_id
    CROSS JOIN LATERAL jsonb_array_elements(sn.nodes) AS elem
    WHERE s.project_id=$1
    UNION ALL
    SELECT child,w.depth+1
    FROM walk w
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(w.node->'children')='array'
        THEN w.node->'children' ELSE '[]'::jsonb END
    ) AS child
    WHERE w.depth<32
  )
  SELECT 1 FROM walk
  WHERE node->>'kind'='subtree'
    AND node->>'spaceId'=$2
    AND node->>'rootNodeId'=$3
)`, projectID, spaceID, nodeID).Scan(&inNavigation); err != nil {
		return false, err
	}
	return inNavigation, nil
}

func (s *projectSession) deleteSpaceFolder(spaceID, nodeID string) (*projectResponse, error) {
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	owner, reject, err := s.loadSpace(spaceID, project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !canManageSpaceTree(owner.role) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || owner.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if !idPattern.MatchString(nodeID) {
		return invalid("/nodeId"), nil
	}
	row, err := scanSpaceNode(s.tx.QueryRow(s.ctx, selectSpaceNode+" WHERE n.id=$1 AND n.space_id=$2 FOR UPDATE OF n", nodeID, spaceID))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}

	nodeRole := owner.role
	if row.kind == "document" {
		docRow, reject, err := s.loadDocument(stringOrEmpty(row.documentID), false)
		if reject != nil || err != nil {
			return reject, err
		}
		if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
			return problem("NOT_FOUND"), nil
		}
		nodeRole = docRow.role()
	}

	auth := spaceNodeAuth(p.OrganizationId, s.principal, project, spaceID, nodeRole)
	if reject = s.checkIfMatchETag(spaceNodeETag(row, auth)); reject != nil {
		return reject, nil
	}
	if row.kind != "folder" {
		return invalid("/nodeId"), nil
	}

	var hasChildren bool
	if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM space_nodes WHERE space_id=$1 AND parent_node_id=$2)", spaceID, nodeID).Scan(&hasChildren); err != nil {
		return nil, err
	}
	if hasChildren {
		return problem("FOLDER_NOT_EMPTY"), nil
	}

	inUse, err := s.nodeReferencedBySites(project, spaceID, nodeID)
	if err != nil {
		return nil, err
	}
	if inUse {
		return problem("NODE_IN_USE"), nil
	}

	if _, err = s.tx.Exec(s.ctx, "DELETE FROM space_nodes WHERE id=$1 AND space_id=$2", nodeID, spaceID); err != nil {
		return nil, err
	}
	remaining, err := s.listSiblingNodes(spaceID, row.parent, "")
	if err != nil {
		return nil, err
	}
	if err = s.renumberSiblingGroup(spaceID, remaining, ""); err != nil {
		return nil, err
	}
	return &projectResponse{status: 204}, nil
}
