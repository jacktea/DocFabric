package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// P1-T003: Collection structure operations and Document membership. A
// Collection organizes references inside exactly one Space: it is neither an
// ACL nor a Site navigation and never copies a Document. Structure governance
// (create/rename/move/sort) belongs to Project administrators like the other
// Space lifecycle writes (ADR-010/011/012); membership replacement is a
// Document-scope edit. Every operation reuses the ADR-010 visibility chain and
// rechecks archive state inside its own commit transaction.

type collectionRow struct {
	slug                                  *string
	id, space, project, name, version     string
	parent                                *string
	position                              int
	spaceLifecycle                        string
	memberRole, grantRole, teamRole, mode string
}

// Collection visibility equals its Space's: effective Project admission,
// administrator/inherit applicability plus direct or Team Space grants. The
// label is the highest applicable source on the strict chain (ADR-011).
func (r collectionRow) role() string {
	if r.memberRole == "" {
		return ""
	}
	applicable := ""
	if r.memberRole == "administrator" || r.mode == "inherit" {
		applicable = r.memberRole
	}
	return highestRole(applicable, r.grantRole, r.teamRole)
}

const selectCollection = `SELECT c.id,c.space_id,s.project_id,c.parent_id,c.name,c.position,c.metadata_version,
 s.lifecycle,COALESCE(core_project_role(s.project_id,$2),''),COALESCE(g.role::text,''),COALESCE(tg.role::text,''),s.permission_mode,c.slug
 FROM collections c JOIN spaces s ON s.id=c.space_id
 LEFT JOIN space_role_grants g ON g.space_id=s.id AND g.user_id=$2
 LEFT JOIN space_team_role_grants tg ON tg.space_id=s.id
   AND EXISTS(SELECT 1 FROM team_memberships tm WHERE tm.team_id=tg.team_id AND tm.user_id=$2)`

func scanCollection(row pgx.Row) (collectionRow, error) {
	var r collectionRow
	err := row.Scan(&r.id, &r.space, &r.project, &r.parent, &r.name, &r.position, &r.version,
		&r.spaceLifecycle, &r.memberRole, &r.grantRole, &r.teamRole, &r.mode, &r.slug)
	return r, err
}

func collectionOf(r collectionRow, organization, principal string) coreapi.Collection {
	parent := nullable.NewNullNullable[coreapi.NullableId]()
	if r.parent != nil {
		parent = nullable.NewNullableWithValue(coreapi.NullableId(*r.parent))
	}
	return coreapi.Collection{
		CollectionId: r.id, SpaceId: r.space, ProjectId: r.project,
		ParentId: parent, Name: r.name, Position: r.position, Slug: r.slug,
		Authorization: coreapi.AuthorizationContext{
			PrincipalId: principal, OrganizationId: organization, ProjectId: r.project,
			SpaceId: nullable.NewNullableWithValue(r.space),
			Role:    coreapi.AuthorizationContextRole(r.role()),
		},
	}
}

func collectionETag(c coreapi.Collection, version string) string {
	b, _ := json.Marshal(c)
	return `"` + digest(version+string(b)) + `"`
}

func parentKey(parent *string) string {
	if parent == nil {
		return ""
	}
	return *parent
}

// collectionProject resolves the owning Space and its Project for a Collection
// by identity only; clients cannot steer structure across Spaces.
func (s *projectSession) collectionProject(id string) (space string, project string, reject *projectResponse, err error) {
	if !idPattern.MatchString(id) {
		return "", "", invalid("/collectionId"), nil
	}
	err = s.tx.QueryRow(s.ctx, `SELECT c.space_id,s.project_id FROM collections c
 JOIN spaces s ON s.id=c.space_id WHERE c.id=$1`, id).Scan(&space, &project)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", "", nil, err
	}
	return space, project, nil, nil
}

// loadCollection resolves one Collection with the Space's visibility inputs.
// loadProject beforehand supplies organization admission and the masked-404
// boundary; write locks the Collection row itself.
func (s *projectSession) loadCollection(id string, write bool) (collectionRow, *projectResponse, error) {
	var zero collectionRow
	if !idPattern.MatchString(id) {
		return zero, invalid("/collectionId"), nil
	}
	lock := " FOR SHARE OF c"
	if write {
		lock = " FOR UPDATE OF c"
	}
	r, err := scanCollection(s.tx.QueryRow(s.ctx, selectCollection+" WHERE c.id=$1"+lock, id, s.principal))
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	if r.role() == "" {
		return zero, problem("NOT_FOUND"), nil
	}
	return r, nil, nil
}

func (s *projectSession) getCollection(id string) (*projectResponse, error) {
	_, project, reject, err := s.collectionProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadCollection(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	current := collectionOf(r, p.OrganizationId, s.principal)
	return &projectResponse{status: 200, body: current, etag: collectionETag(current, r.version)}, nil
}

// structureGovernance is the shared write boundary of create/update
// Collection: Project administrators govern Space structure, Space direct
// grants never confer it, and an archived Project or Space freezes the write.
func structureGovernance(p coreapi.Project, spaceLifecycle string) *projectResponse {
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN")
	}
	if p.Lifecycle == "archived" || spaceLifecycle == "archived" {
		return problem("ARCHIVED")
	}
	return nil
}

// resolveStructureParent validates a referenced parent Collection of one
// Space. Absent and foreign IDs are uniform invalid input, disclosing
// nothing about other Spaces.
func (s *projectSession) resolveStructureParent(space string, raw json.RawMessage) (*string, *projectResponse, error) {
	if raw == nil || string(raw) == "null" {
		return nil, nil, nil
	}
	var value string
	if json.Unmarshal(raw, &value) != nil || !idPattern.MatchString(value) {
		return nil, invalid("/parentId"), nil
	}
	var exists bool
	if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND space_id=$2)", value, space).Scan(&exists); err != nil {
		return nil, nil, err
	}
	if !exists {
		return nil, invalid("/parentId"), nil
	}
	return &value, nil, nil
}

// isInSubtree reports whether node sits inside ancestor's subtree by walking
// node's parent chain upward within one Space.
func (s *projectSession) isInSubtree(space, ancestor, node string) (bool, error) {
	for current := node; current != ""; {
		if current == ancestor {
			return true, nil
		}
		var parent *string
		if err := s.tx.QueryRow(s.ctx, "SELECT parent_id FROM collections WHERE id=$1 AND space_id=$2", current, space).Scan(&parent); err != nil {
			return false, err
		}
		if parent == nil {
			return false, nil
		}
		current = *parent
	}
	return false, nil
}

// validateCreateCollectionBody accepts the name, optional parent and optional slug.
func validateCreateCollectionBody(body map[string]json.RawMessage) (name string, parent json.RawMessage, reject *projectResponse) {
	for k := range body {
		if k != "name" && k != "parentId" && k != "slug" {
			return "", nil, invalid("")
		}
	}
	raw, exists := body["name"]
	if !exists || json.Unmarshal(raw, &name) != nil || name == "" {
		return "", nil, invalid("/name")
	}
	if parent, ok := body["parentId"]; ok {
		return name, parent, nil
	}
	return name, nil, nil
}

func (s *projectSession) createCollection(space string) (*projectResponse, error) {
	project, reject, err := s.spaceProject(space)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	owner, reject, err := s.loadSpace(space, project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = structureGovernance(p, owner.lifecycle); reject != nil {
		return reject, nil
	}
	name, parentRaw, reject := validateCreateCollectionBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint, collectionID, storedETag string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,collection_id,response_body,response_etag FROM collection_create_requests
 WHERE principal_id=$1 AND space_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, key, space).Scan(&storedFingerprint, &collectionID, &storedBody, &storedETag)
	if err == nil {
		// Governance and archive checks above already re-ran on the locked rows
		// of this transaction; refresh the represented role like createSpace.
		current, reject, e := s.loadCollection(collectionID, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Collection
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		now := collectionOf(current, p.OrganizationId, s.principal)
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = collectionETag(original, current.version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM collection_create_requests WHERE principal_id=$1 AND space_id=$3 AND request_key=$2", s.principal, key, space); err != nil {
		return nil, err
	}
	parent, reject, err := s.resolveStructureParent(space, parentRaw)
	if reject != nil || err != nil {
		return reject, err
	}
	var siblings int
	if err = s.tx.QueryRow(s.ctx, "SELECT count(*) FROM collections WHERE space_id=$1 AND COALESCE(parent_id,'')=$2", space, parentKey(parent)).Scan(&siblings); err != nil {
		return nil, err
	}
	explicit, reject := requestedContentSlug(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	slug, err := s.allocateContentSlug(space, name, "collection", explicit)
	if err != nil {
		return nil, err
	}
	id := newEntityID("c")
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO collections(id,space_id,parent_id,name,position,metadata_version,slug)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, id, space, parent, name, siblings+1, version, slug); err != nil {
		return contentSlugWriteError(err)
	}
	r, reject, err := s.loadCollection(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created := collectionOf(r, p.OrganizationId, s.principal)
	response := &projectResponse{status: 201, body: created, etag: collectionETag(created, version)}
	b, _ := json.Marshal(created)
	_, err = s.tx.Exec(s.ctx, `INSERT INTO collection_create_requests(principal_id,space_id,request_key,fingerprint,collection_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, space, key, fingerprint, id, b, response.etag)
	return response, err
}

func (s *projectSession) listCollections(space string, q url.Values) (*projectResponse, error) {
	project, reject, err := s.spaceProject(space)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	// The Space is the sole visibility input: an invisible restricted Space is
	// the same masked 404 as an absent one, never an empty authorized list.
	if _, reject, err = s.loadSpace(space, project, false); reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if raw, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	// Lock the Space visibility input before reading the generation, mirroring
	// the Space list: no titles from an older authorization state are returned.
	rows, err := s.tx.Query(s.ctx, selectCollection+` WHERE c.space_id=$1 ORDER BY c.id COLLATE "C" FOR SHARE OF s`, space, s.principal)
	if err != nil {
		return nil, err
	}
	items := []coreapi.Collection{}
	for rows.Next() {
		r, e := scanCollection(rows)
		if e != nil {
			rows.Close()
			return nil, e
		}
		if r.role() != "" {
			items = append(items, collectionOf(r, p.OrganizationId, s.principal))
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	var generation int64
	err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation)
	if err != nil {
		return nil, err
	}
	offset := 0
	expiry := time.Now().Add(15 * time.Minute)
	if cursor, present := q["cursor"]; present {
		var savedPrincipal, savedSpace string
		var savedLimit int
		var savedGeneration int64
		var data []byte
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,space_id,page_limit,permission_generation,items,page_offset,expires_at FROM collection_list_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, cursor[0]).Scan(&savedPrincipal, &savedSpace, &savedLimit, &savedGeneration, &data, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if savedPrincipal != s.principal || savedSpace != space || savedLimit != limit || savedGeneration != generation {
			return problem("INVALID_CURSOR"), nil
		}
		if err = json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
	}
	end := offset + limit
	if end > len(items) {
		end = len(items)
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	result := coreapi.CollectionList{Items: items[offset:end], NextCursor: nullable.NewNullNullable[string]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		_, err = s.tx.Exec(s.ctx, `INSERT INTO collection_list_snapshots(handle,principal_id,space_id,page_limit,permission_generation,items,page_offset,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, handle, s.principal, space, limit, generation, data, end, expiry)
		if err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(handle)
	}
	// Lazy bounded-lifetime cleanup; operational sweeps can also remove rows.
	_, err = s.tx.Exec(s.ctx, "DELETE FROM collection_list_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}

// updateCollection applies rename/move/sort in one transaction. The
// loadProject/loadCollection locks serialize structure writes, so the sibling
// groups read here are stable. Affected sibling groups are renumbered densely
// and every Collection whose represented position changed has its concurrency
// basis rotated (PROTOCOL: any represented value change rotates the ETag).
func (s *projectSession) updateCollection(id string) (*projectResponse, error) {
	space, project, reject, err := s.collectionProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadCollection(id, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = structureGovernance(p, r.spaceLifecycle); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	for k := range body {
		if k != "name" && k != "parentId" && k != "slug" && k != "position" {
			return invalid(""), nil
		}
	}
	name := r.name
	if raw, ok := body["name"]; ok {
		if json.Unmarshal(raw, &name) != nil || name == "" {
			return invalid("/name"), nil
		}
	}
	var position int64
	hasPosition := false
	if raw, ok := body["position"]; ok {
		if json.Unmarshal(raw, &position) != nil || position < 1 {
			return invalid("/position"), nil
		}
		hasPosition = true
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	current := collectionOf(r, p.OrganizationId, s.principal)
	if conditions[0] != collectionETag(current, r.version) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	slug, reject := requestedContentSlug(body)
	if reject != nil {
		return reject, nil
	}
	if slug == nil {
		slug = r.slug
	}
	slugOnly := len(body) == 1 && body["slug"] != nil
	if slugOnly {
		if stringOrEmpty(slug) == stringOrEmpty(r.slug) {
			return &projectResponse{status: 200, body: current, etag: conditions[0]}, nil
		}
		r.slug = slug
		return s.saveCollection(r, p.OrganizationId)
	}
	oldParent, newParent := r.parent, r.parent
	moving := false
	if raw, ok := body["parentId"]; ok {
		parent, reject, err := s.resolveStructureParent(space, raw)
		if reject != nil || err != nil {
			return reject, err
		}
		if parent != nil && *parent == r.id {
			return invalid("/parentId"), nil
		}
		if parent != nil {
			cyclic, err := s.isInSubtree(space, r.id, *parent)
			if err != nil {
				return nil, err
			}
			if cyclic {
				return invalid("/parentId"), nil
			}
		}
		newParent = parent
		moving = parentKey(oldParent) != parentKey(newParent)
	}
	rows, err := s.tx.Query(s.ctx, "SELECT id,COALESCE(parent_id,''),position FROM collections WHERE space_id=$1 ORDER BY position,id", space)
	if err != nil {
		return nil, err
	}
	type sibling struct {
		id string
		p  int
	}
	groups := map[string][]sibling{}
	for rows.Next() {
		var cid, parent string
		var pos int
		if err = rows.Scan(&cid, &parent, &pos); err != nil {
			rows.Close()
			return nil, err
		}
		if cid == r.id {
			continue
		}
		groups[parent] = append(groups[parent], sibling{cid, pos})
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	renumber := func(group []sibling) error {
		for index, node := range group {
			if node.p == index+1 {
				continue
			}
			if _, err := s.tx.Exec(s.ctx, "UPDATE collections SET position=$2,metadata_version=$3 WHERE id=$1", node.id, index+1, randomSecretToken()); err != nil {
				return err
			}
		}
		return nil
	}
	if moving {
		if err = renumber(groups[parentKey(oldParent)]); err != nil {
			return nil, err
		}
	}
	target := groups[parentKey(newParent)]
	if hasPosition && int(position) > len(target)+1 {
		return invalid("/position"), nil
	}
	if !hasPosition {
		if moving {
			position = int64(len(target)) + 1
		} else {
			// Rename only: keep the current slot, so no sibling moves.
			position = int64(r.position)
		}
	}
	ordered := make([]sibling, 0, len(target)+1)
	ordered = append(ordered, target[:position-1]...)
	ordered = append(ordered, sibling{r.id, 0})
	ordered = append(ordered, target[position-1:]...)
	if err = renumber(ordered); err != nil {
		return nil, err
	}
	r.name, r.slug, r.parent, r.position = name, slug, newParent, int(position)
	return s.saveCollection(r, p.OrganizationId)
}

func (s *projectSession) saveCollection(r collectionRow, organization string) (*projectResponse, error) {
	version := randomSecretToken()
	if _, err := s.tx.Exec(s.ctx, "UPDATE collections SET name=$2,parent_id=$3,position=$4,metadata_version=$5,slug=$6 WHERE id=$1",
		r.id, r.name, r.parent, r.position, version, r.slug); err != nil {
		return contentSlugWriteError(err)
	}
	representation := collectionOf(r, organization, s.principal)
	return &projectResponse{status: 200, body: representation, etag: collectionETag(representation, version)}, nil
}

// ---- Document identity read and membership replacement ----

type documentRow struct {
	slug                                            *string
	owner                                           *string
	reviewDate, expirationDate                      *time.Time
	id, project, space, version, docMode, spaceMode string
	projectArchived, spaceArchived                  bool
	memberRole, grantRole, docGrant                 string
}

// Document visibility per ADR-010: admission membership gates everything; the
// Project role applies for administrators or inherit-mode chains, Space grants
// supplement unless the Document is custom, Document direct grants always
// apply, and custom Documents keep Project administrators.
func (r documentRow) role() string {
	if r.memberRole == "" {
		return ""
	}
	applicable := ""
	if r.memberRole == "administrator" || (r.spaceMode == "inherit" && r.docMode != "custom") {
		applicable = r.memberRole
	}
	spaceGrant := ""
	if r.docMode != "custom" {
		spaceGrant = r.grantRole
	}
	return highestRole(applicable, spaceGrant, r.docGrant)
}

const selectDocument = `SELECT d.owner_user_id,d.review_date,d.expiration_date,d.id,d.project_id,d.space_id,d.metadata_version,d.permission_mode,
 s.permission_mode,(s.lifecycle='archived'),(p.lifecycle='archived'),
 COALESCE(m.role::text,''),COALESCE(g.role::text,''),COALESCE(dg.role::text,''),d.slug
 FROM documents d
 JOIN spaces s ON s.id=d.space_id JOIN projects p ON p.id=d.project_id
 LEFT JOIN project_memberships m ON m.project_id=d.project_id AND m.user_id=$2
 LEFT JOIN space_role_grants g ON g.space_id=d.space_id AND g.user_id=$2
 LEFT JOIN document_role_grants dg ON dg.document_id=d.id AND dg.user_id=$2`

func scanDocument(row pgx.Row) (documentRow, error) {
	var r documentRow
	err := row.Scan(&r.owner, &r.reviewDate, &r.expirationDate, &r.id, &r.project, &r.space, &r.version, &r.docMode,
		&r.spaceMode, &r.spaceArchived, &r.projectArchived, &r.memberRole, &r.grantRole, &r.docGrant, &r.slug)
	return r, err
}

func documentOf(r documentRow, organization, principal string, membership coreapi.Membership, variants []coreapi.VariantSummary) coreapi.Document {
	owner := nullable.NewNullNullable[coreapi.NullableId]()
	if r.owner != nil {
		owner = nullable.NewNullableWithValue(coreapi.NullableId(*r.owner))
	}
	spaceLifecycle := coreapi.Lifecycle("active")
	if r.spaceArchived {
		spaceLifecycle = coreapi.Lifecycle("archived")
	}
	return coreapi.Document{
		OwnerUserId: owner,
		Slug:        r.slug,
		DocumentId:  r.id, ProjectId: r.project, SpaceId: r.space,
		SpaceLifecycle: &spaceLifecycle,
		Membership:     membership, Variants: variants,
		Authorization: coreapi.AuthorizationContext{
			PrincipalId: principal, OrganizationId: organization, ProjectId: r.project,
			SpaceId: nullable.NewNullableWithValue(r.space),
			Role:    coreapi.AuthorizationContextRole(r.role()),
		},
	}
}

func documentETag(d coreapi.Document, version string) string {
	b, _ := json.Marshal(d)
	return `"` + digest(version+string(b)) + `"`
}

// loadDocument resolves one Document with its full ADR-010 role inputs. The
// masked 404 covers absent, cross-Project and invisible targets; write locks
// the Document row for the membership replacement.
func (s *projectSession) loadDocument(id string, write bool) (documentRow, *projectResponse, error) {
	var zero documentRow
	if !idPattern.MatchString(id) {
		return zero, invalid("/documentId"), nil
	}
	lock := " FOR SHARE OF d"
	if write {
		lock = " FOR UPDATE OF d"
	}
	r, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+" WHERE d.id=$1"+lock, id, s.principal))
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	if r.role() == "" {
		return zero, problem("NOT_FOUND"), nil
	}
	return r, nil, nil
}

// documentRepresentation assembles the identity view: same-Space membership
// ordered by collectionId with the single nullable Primary, and Locale
// variants with their working-copy titles. Removal of membership never
// touches the Document row itself.
func (s *projectSession) documentRepresentation(r documentRow, organization string) (coreapi.Document, error) {
	members := coreapi.Membership{CollectionIds: []coreapi.Id{}, PrimaryCollectionId: nullable.NewNullNullable[coreapi.NullableId]()}
	rows, err := s.tx.Query(s.ctx, "SELECT collection_id,is_primary FROM collection_documents WHERE document_id=$1 ORDER BY collection_id", r.id)
	if err != nil {
		return coreapi.Document{}, err
	}
	for rows.Next() {
		var id coreapi.Id
		var primary bool
		if err = rows.Scan(&id, &primary); err != nil {
			rows.Close()
			return coreapi.Document{}, err
		}
		members.CollectionIds = append(members.CollectionIds, id)
		if primary {
			members.PrimaryCollectionId = nullable.NewNullableWithValue(coreapi.NullableId(id))
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return coreapi.Document{}, err
	}
	variants := []coreapi.VariantSummary{}
	vrows, err := s.tx.Query(s.ctx, `SELECT v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.title,w.audience,w.applicable_product_version_ids
 FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 ORDER BY v.locale`, r.id)
	if err != nil {
		return coreapi.Document{}, err
	}
	for vrows.Next() {
		var v coreapi.VariantSummary
		var approved, review *int
		var audience coreapi.Audience
		var versions []byte
		if err = vrows.Scan(&v.Locale, &v.EditorialState, &approved, &review, &v.Title, &audience, &versions); err != nil {
			vrows.Close()
			return coreapi.Document{}, err
		}
		v.Audience = &audience
		var ids coreapi.ProductVersionIds
		if err = json.Unmarshal(versions, &ids); err != nil {
			vrows.Close()
			return coreapi.Document{}, err
		}
		v.ApplicableProductVersionIds = &ids
		v.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if approved != nil {
			v.ApprovedRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approved))
		}
		v.ReviewRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if review != nil {
			v.ReviewRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*review))
		}
		variants = append(variants, v)
	}
	err = vrows.Err()
	vrows.Close()
	if err != nil {
		return coreapi.Document{}, err
	}
	return documentOf(r, organization, s.principal, members, variants), nil
}

// document serves getDocument (read) and updateDocument (membership
// replacement, edit action). Owner Project/Space are resolved server-side;
// the identity itself never moves and no content is copied.
func (s *projectSession) document(id string, write bool, expectedProject string) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/documentId"), nil
	}
	var project string
	if err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1", id).Scan(&project); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	if expectedProject != "" && project != expectedProject {
		return problem("NOT_FOUND"), nil
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadDocument(id, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if !write {
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
			return problem("NOT_FOUND"), nil
		}
		representation, err := s.documentRepresentation(r, p.OrganizationId)
		if err != nil {
			return nil, err
		}
		return &projectResponse{status: 200, body: representation, etag: documentETag(representation, r.version)}, nil
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if r.projectArchived || r.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	body := s.wire.body
	if _, ok := body["collectionIds"]; !ok {
		return invalid("/collectionIds"), nil
	}
	if _, ok := body["primaryCollectionId"]; !ok {
		return invalid("/primaryCollectionId"), nil
	}
	for k := range body {
		if k != "collectionIds" && k != "primaryCollectionId" {
			return invalid(""), nil
		}
	}
	var ids []string
	if json.Unmarshal(body["collectionIds"], &ids) != nil {
		return invalid("/collectionIds"), nil
	}
	seen := map[string]bool{}
	for _, value := range ids {
		if !idPattern.MatchString(value) || seen[value] {
			return invalid("/collectionIds"), nil
		}
		seen[value] = true
	}
	primary := ""
	if string(body["primaryCollectionId"]) != "null" {
		if json.Unmarshal(body["primaryCollectionId"], &primary) != nil || !idPattern.MatchString(primary) {
			return invalid("/primaryCollectionId"), nil
		}
		if !seen[primary] {
			return invalid("/primaryCollectionId"), nil
		}
	}
	// Same-Space existence for every referenced Collection; absent and foreign
	// IDs are uniform invalid input, disclosing nothing about other Spaces.
	for _, value := range ids {
		var exists bool
		if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND space_id=$2)", value, r.space).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return invalid("/collectionIds"), nil
		}
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	representation, err := s.documentRepresentation(r, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	if conditions[0] != documentETag(representation, r.version) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM collection_documents WHERE document_id=$1", r.id); err != nil {
		return nil, err
	}
	for _, value := range ids {
		if _, err = s.tx.Exec(s.ctx, "INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES($1,$2,$3,$4)", r.space, value, r.id, value == primary); err != nil {
			return nil, err
		}
	}
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, "UPDATE documents SET metadata_version=$2 WHERE id=$1", r.id, version); err != nil {
		return nil, err
	}
	updated, err := s.documentRepresentation(r, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: updated, etag: documentETag(updated, version)}, err
}
