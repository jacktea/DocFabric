package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/oapi-codegen/nullable"
)

// Compiled into the binary from the formal schema by the checked generator;
// no runtime cwd dependency or privately maintained body format.
var documentValidator = kdoc.NewFormal()

// documentValidatorV2 is the KDoc V2 schema validator (P3-T017). Reading V2
// always works; writing only after the authorized switch (P3-T019).
var documentValidatorV2 = kdoc.NewFormalV2()

type documentInput struct {
	locale, title, audience string
	owner                   *string
	versions                []string
	membership              coreapi.Membership
	body                    any
}

func (s *projectSession) documentInput(project, space string) (documentInput, *projectResponse, error) {
	var in documentInput
	body := s.wire.body
	for k := range body {
		if !slices.Contains([]string{"locale", "title", "audience", "ownerUserId", "applicableProductVersionIds", "body", "membership", "slug"}, k) {
			return in, invalid(""), nil
		}
	}
	in.locale, in.title, in.audience = field(body, "locale"), field(body, "title"), field(body, "audience")
	if !localePattern.MatchString(in.locale) {
		return in, invalid("/locale"), nil
	}
	if in.title == "" {
		return in, invalid("/title"), nil
	}
	if !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, in.audience) {
		return in, invalid("/audience"), nil
	}
	if raw, ok := body["ownerUserId"]; ok && string(raw) != "null" {
		owner := field(body, "ownerUserId")
		if !idPattern.MatchString(owner) {
			return in, invalid("/ownerUserId"), nil
		}
		exists, err := s.projectMemberExists(project, owner)
		if err != nil {
			return in, nil, err
		}
		if !exists {
			return in, invalid("/ownerUserId"), nil
		}
		in.owner = &owner
	}
	in.versions = []string{}
	if raw, ok := body["applicableProductVersionIds"]; ok {
		if json.Unmarshal(raw, &in.versions) != nil || in.versions == nil {
			return in, invalid("/applicableProductVersionIds"), nil
		}
	} else {
		var defaultID *string
		if err := s.tx.QueryRow(s.ctx, "SELECT default_product_version_id FROM projects WHERE id=$1", project).Scan(&defaultID); err != nil {
			return in, nil, err
		}
		if defaultID != nil {
			in.versions = append(in.versions, *defaultID)
		}
	}
	if reject, err := s.validateDocumentVersions(project, in.versions); reject != nil || err != nil {
		return in, reject, err
	}
	var members map[string]json.RawMessage
	if json.Unmarshal(body["membership"], &members) != nil || len(members) != 2 || members["collectionIds"] == nil || members["primaryCollectionId"] == nil {
		return in, invalid("/membership"), nil
	}
	var ids []string
	if json.Unmarshal(members["collectionIds"], &ids) != nil || ids == nil {
		return in, invalid("/membership/collectionIds"), nil
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if !idPattern.MatchString(id) || seen[id] {
			return in, invalid("/membership/collectionIds"), nil
		}
		seen[id] = true
		var exists bool
		if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND space_id=$2)", id, space).Scan(&exists); err != nil {
			return in, nil, err
		}
		if !exists {
			return in, invalid("/membership/collectionIds"), nil
		}
	}
	in.membership = coreapi.Membership{CollectionIds: ids, PrimaryCollectionId: nullable.NewNullNullable[coreapi.NullableId]()}
	if string(members["primaryCollectionId"]) != "null" {
		var primary string
		if json.Unmarshal(members["primaryCollectionId"], &primary) != nil || !seen[primary] {
			return in, invalid("/membership/primaryCollectionId"), nil
		}
		in.membership.PrimaryCollectionId = nullable.NewNullableWithValue(coreapi.NullableId(primary))
	}
	if json.Unmarshal(body["body"], &in.body) != nil {
		return in, invalid("/body"), nil
	}
	if !s.validKDocForWrite(in.body) {
		return in, invalid("/body"), nil
	}
	if reject, err := s.validateInlineDocumentTargets(project, in.body, "/body"); reject != nil || err != nil {
		return in, reject, err
	}
	if reject, err := s.validateSnippetRefs(project, in.locale, in.body); reject != nil || err != nil {
		return in, reject, err
	}
	return in, nil, nil
}

func (s *projectSession) createDocument(space string) (*projectResponse, error) {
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
	if !slices.Contains(actionsFor(owner.role), coreapi.PermissionAction("edit")) {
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
	var storedFingerprint, id, storedETag string
	var data []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,document_id,response_body,response_etag FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, space, key).Scan(&storedFingerprint, &id, &data, &storedETag)
	if err == nil {
		// Replays preserve the original selection, even if the Project default or
		// referenced metadata changed. Reauthorize the created identity as well.
		r, reject, e := s.loadDocument(id, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(data, &original); err != nil {
			return nil, err
		}
		now := documentOf(r, p.OrganizationId, s.principal, original.Membership, original.Variants)
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = documentETag(original, r.version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	in, reject, err := s.documentInput(project, space)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3", s.principal, space, key); err != nil {
		return nil, err
	}
	explicit, reject := requestedContentSlug(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	slug, err := s.allocateContentSlug(space, in.title, "document", explicit)
	if err != nil {
		return nil, err
	}
	id = newEntityID("d")
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug) VALUES($1,$2,$3,$4,$5,$6)`, id, project, space, in.owner, version, slug); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, id, in.locale); err != nil {
		return nil, err
	}
	versions, _ := json.Marshal(in.versions)
	body, _ := json.Marshal(in.body)
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES($1,$2,$3,$4,$5,$6,$7)`, id, in.locale, randomSecretToken(), in.title, in.audience, versions, body); err != nil {
		return nil, err
	}
	primary := ""
	if !in.membership.PrimaryCollectionId.IsNull() {
		value, _ := in.membership.PrimaryCollectionId.Get()
		primary = string(value)
	}
	for _, collection := range in.membership.CollectionIds {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES($1,$2,$3,$4)`, space, collection, id, collection == primary); err != nil {
			return nil, err
		}
	}
	r, reject, err := s.loadDocument(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created, err := s.documentRepresentation(r, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	response := &projectResponse{status: 201, body: created, etag: documentETag(created, version)}
	data, _ = json.Marshal(created)
	_, err = s.tx.Exec(s.ctx, `INSERT INTO document_create_requests(principal_id,space_id,request_key,fingerprint,document_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, space, key, fingerprint, id, data, response.etag)
	return response, err
}

func (s *projectSession) listDocuments(id string, q url.Values, spaceRoute bool) (*projectResponse, error) {
	project, space := id, q.Get("spaceId")
	if spaceRoute {
		space = id
		var reject *projectResponse
		var err error
		project, reject, err = s.spaceProject(space)
		if reject != nil || err != nil {
			return reject, err
		}
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, present := q["spaceId"]; present && !idPattern.MatchString(space) {
		return invalid("/spaceId"), nil
	}
	if space != "" {
		if _, reject, err = s.loadSpace(space, project, false); reject != nil || err != nil {
			return reject, err
		}
	}
	collection := q.Get("collectionId")
	rawKeyword := q.Get("q")
	if !utf8.ValidString(rawKeyword) || utf8.RuneCountInString(rawKeyword) > 160 || strings.ContainsRune(rawKeyword, 0) {
		return invalid("/q"), nil
	}
	keyword := strings.TrimSpace(rawKeyword)
	_, hasCursor := q["cursor"]
	// On a continuation, the saved scope decides validity. A changed filter
	// must give the same INVALID_CURSOR even if its Collection does not exist.
	if _, present := q["collectionId"]; present && !hasCursor {
		if space == "" || !idPattern.MatchString(collection) {
			return invalid("/collectionId"), nil
		}
		var exists bool
		if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND space_id=$2)", collection, space).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return invalid("/collectionId"), nil
		}
	}
	limit := 50
	if raw, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	// loadProject holds the Organization generation lock through commit. ACL
	// and mode changes cannot race a page or a new snapshot in this transaction.
	var generation int64
	if err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation); err != nil {
		return nil, err
	}
	filters := url.Values{}
	for _, key := range []string{"spaceId", "collectionId"} {
		if values, present := q[key]; present {
			filters[key] = values
		}
	}
	if keyword != "" {
		filters.Set("q", keyword)
	}
	scope := strconv.FormatBool(spaceRoute) + "|" + space + "|" + filters.Encode()
	items := []coreapi.Document{}
	offset := 0
	expiry := time.Now().Add(15 * time.Minute)
	if cursor, ok := q["cursor"]; ok {
		var principal, savedProject, savedScope string
		var savedLimit int
		var savedGeneration int64
		var data []byte
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,project_id,scope,page_limit,permission_generation,items,page_offset,expires_at FROM document_list_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, cursor[0]).Scan(&principal, &savedProject, &savedScope, &savedLimit, &savedGeneration, &data, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if principal != s.principal || savedProject != project || savedScope != scope || savedLimit != limit || savedGeneration != generation {
			return problem("INVALID_CURSOR"), nil
		}
		if err = json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
	} else {
		rows, e := s.tx.Query(s.ctx, selectDocument+` WHERE d.project_id=$1
		  AND ($3='' OR d.space_id=$3)
		  AND ($4='' OR EXISTS(SELECT 1 FROM collection_documents cd WHERE cd.document_id=d.id AND cd.collection_id=$4))
		  AND ($5='' OR strpos(lower(d.id),lower($5))>0 OR EXISTS(
		    SELECT 1 FROM document_working_copies w WHERE w.document_id=d.id
		    AND strpos(lower(w.title),lower($5))>0))
		  ORDER BY d.id COLLATE "C" FOR SHARE OF d,s`, project, s.principal, space, collection, keyword)
		if e != nil {
			return nil, e
		}
		visible := []documentRow{}
		for rows.Next() {
			r, e := scanDocument(rows)
			if e != nil {
				rows.Close()
				return nil, e
			}
			if r.role() != "" {
				visible = append(visible, r)
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
		for _, r := range visible {
			view, e := s.documentRepresentation(r, p.OrganizationId)
			if e != nil {
				return nil, e
			}
			items = append(items, view)
		}
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	end := min(offset+limit, len(items))
	result := coreapi.DocumentList{Items: items[offset:end], NextCursor: nullable.NewNullNullable[string]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_list_snapshots(handle,principal_id,project_id,scope,page_limit,permission_generation,items,page_offset,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, handle, s.principal, project, scope, limit, generation, data, end, expiry); err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(handle)
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM document_list_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}
