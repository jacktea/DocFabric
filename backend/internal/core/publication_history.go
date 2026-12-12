package core

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// rollbackObject builds one rollback JSON value over a publication_rollbacks
// row, for the single-row rollbackJSON and the per-build batch of the history.
const rollbackObject = `jsonb_build_object('rollbackId',id,'siteId',site_id,'projectId',project_id,'publicationId',publication_id,'buildId',build_id,'previousPublicationId',previous_publication_id,'previousBuildId',previous_build_id,'rolledBackByUserId',rolled_back_by,'rolledBackAt',rolled_back_at,'policyChanged',policy_changed,'policyConfirmed',policy_confirmed,'reason',reason)`

const rollbackJSON = `SELECT ` + rollbackObject + ` FROM publication_rollbacks`

// This is a comparison of frozen access configuration and content classification,
// not a new ACL. Manifest V1 currently permits public access only.
func rollbackPolicy(row publicationRow) (map[string]any, error) {
	var manifest struct {
		Site struct {
			Access map[string]any `json:"access"`
		} `json:"site"`
		Documents []struct {
			Audience string `json:"audience"`
		} `json:"documents"`
	}
	if err := json.Unmarshal(row.manifest, &manifest); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, d := range manifest.Documents {
		seen[d.Audience] = true
	}
	audiences := []string{}
	for a := range seen {
		audiences = append(audiences, a)
	}
	sort.Strings(audiences)
	return map[string]any{"access": manifest.Site.Access, "audiences": audiences}, nil
}
func (s *projectSession) rollbackToken(site, build string, h activationHead) string {
	return digest("rollback/" + s.activationToken(site, build, h))
}
func (s *projectSession) rollbackComparison(site, build string) (*projectResponse, error) {
	if _, reject, err := s.activationScope(site, false); reject != nil || err != nil {
		return reject, err
	}
	h, err := s.activationHead(site)
	if err != nil {
		return nil, err
	}
	if h.publication != "" && h.build == "" {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	if h.publication == "" || h.build == build {
		return problem("ACTIVATION_CONFLICT"), nil
	}
	target, tb, reject, err := s.activationCandidate(site, build)
	if reject != nil || err != nil {
		return reject, err
	}
	current, cb, reject, err := s.activationCandidate(site, h.build)
	if reject != nil || err != nil {
		return reject, err
	}
	if current.id != h.publication {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	cp, err := rollbackPolicy(current)
	if err != nil {
		return nil, err
	}
	tp, err := rollbackPolicy(target)
	if err != nil {
		return nil, err
	}
	a, err := json.Marshal(cp)
	if err != nil {
		return nil, err
	}
	b, err := json.Marshal(tp)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: map[string]any{"siteId": site, "projectId": target.project, "comparisonToken": s.rollbackToken(site, build, h), "current": activationDetail(current), "currentBuild": cb, "target": activationDetail(target), "targetBuild": tb, "currentPolicy": cp, "targetPolicy": tp, "policyChanged": !jsonEqual(a, b)}}, nil
}
func (s *projectSession) rollbackPublication(site, build string) (*projectResponse, error) {
	if _, reject, err := s.activationScope(site, true); reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(build) {
		return invalid("/buildId"), nil
	}
	var belongs bool
	if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM publication_builds WHERE site_id=$1 AND id=$2)`, site, build).Scan(&belongs); err != nil {
		return nil, err
	}
	if !belongs {
		return problem("NOT_FOUND"), nil
	}
	var confirmed, policyConfirmed bool
	var reason string
	if len(s.wire.body) != 4 || json.Unmarshal(s.wire.body["confirmed"], &confirmed) != nil || !confirmed || field(s.wire.body, "comparisonToken") == "" || json.Unmarshal(s.wire.body["policyConfirmed"], &policyConfirmed) != nil || string(s.wire.body["policyConfirmed"]) == "null" || json.Unmarshal(s.wire.body["reason"], &reason) != nil || string(s.wire.body["reason"]) == "null" || utf8.RuneCountInString(reason) > 500 {
		return invalid("/confirmed"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fp := digest(build + canonicalFingerprint(s.wire.body))
	var old string
	var raw []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body FROM publication_rollback_requests WHERE principal_id=$1 AND site_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, site, key).Scan(&old, &raw)
	if err == nil {
		if old != fp {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var v map[string]any
		err = json.Unmarshal(raw, &v)
		return &projectResponse{status: 201, body: v}, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	h, err := s.activationHead(site)
	if err != nil {
		return nil, err
	}
	if field(s.wire.body, "comparisonToken") != s.rollbackToken(site, build, h) {
		return problem("ACTIVATION_CONFLICT"), nil
	}
	comparison, err := s.rollbackComparison(site, build)
	if err != nil || comparison.status >= 400 {
		return comparison, err
	}
	v := comparison.body.(map[string]any)
	changed := v["policyChanged"].(bool)
	if changed && !policyConfirmed {
		return invalid("/policyConfirmed"), nil
	}
	target := v["target"].(map[string]any)
	publication := target["publicationId"].(string)
	// Keep the authenticated rollback context for both events/audit entries.
	if _, err = s.tx.Exec(s.ctx, `UPDATE sites SET current_publication_id=$2 WHERE id=$1`, site, publication); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES($1,$2,$3) ON CONFLICT(site_id) DO UPDATE SET build_id=excluded.build_id,metadata_version=excluded.metadata_version`, site, build, randomSecretToken()); err != nil {
		return nil, err
	}
	id := newEntityID("rb")
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO publication_rollbacks(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,rolled_back_by,policy_changed,policy_confirmed,reason,metadata_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, id, site, v["projectId"], publication, build, h.publication, h.build, s.principal, changed, policyConfirmed, reason, randomSecretToken()); err != nil {
		return nil, err
	}
	if err = s.tx.QueryRow(s.ctx, rollbackJSON+` WHERE id=$1`, id).Scan(&raw); err != nil {
		return nil, err
	}
	var out map[string]any
	if err = json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO publication_rollback_requests(principal_id,site_id,request_key,fingerprint,response_body) VALUES($1,$2,$3,$4,$5) ON CONFLICT(principal_id,site_id,request_key) DO UPDATE SET fingerprint=excluded.fingerprint,response_body=excluded.response_body,completed_at=clock_timestamp()`, s.principal, site, key, fp, raw)
	if err == nil {
		s.scheduleSiteInvalidation(site, "publication-rollback")
	}
	return &projectResponse{status: 201, body: out}, err
}
func (s *projectSession) publicationHistory(site string, q url.Values) (*projectResponse, error) {
	r, reject, err := s.activationScope(site, false)
	if reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if q.Has("limit") {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	generation, err := s.projectPermissionGeneration(r.site.ProjectId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("publication-history", site)
	hasCursor := q.Has("cursor")
	beforeBuildNo := 0
	beforeBuildID := ""
	if hasCursor {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "publication-history", site, generation, limit, filterDigest, 2)
		if cursorReject != nil {
			return cursorReject, nil
		}
		parsedNo, parseErr := strconv.Atoi(keys[0])
		if parseErr != nil || parsedNo < 1 {
			return problem("INVALID_CURSOR"), nil
		}
		beforeBuildNo = parsedNo
		beforeBuildID = keys[1]
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM publication_builds WHERE site_id=$1`, site).Scan(&total); err != nil {
		return nil, err
	}
	type histBuildKey struct {
		id      string
		buildNo int
	}
	rows, e := s.tx.Query(s.ctx, `SELECT id, build_no FROM publication_builds WHERE site_id=$1 AND ($2=0 OR (build_no, id COLLATE "C") < ($2, $3 COLLATE "C")) ORDER BY build_no DESC, id COLLATE "C" DESC LIMIT $4`,
		site, beforeBuildNo, beforeBuildID, limit+1)
	if e != nil {
		return nil, e
	}
	picked := []histBuildKey{}
	for rows.Next() {
		var k histBuildKey
		if e = rows.Scan(&k.id, &k.buildNo); e != nil {
			rows.Close()
			return nil, e
		}
		picked = append(picked, k)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(picked) > limit
	if hasMore {
		picked = picked[:limit]
	}
	ids := make([]string, len(picked))
	for i, k := range picked {
		ids[i] = k.id
	}
	h, err := s.activationHead(site)
	if err != nil {
		return nil, err
	}
	// One statement per kind of row assembles the page: the builds (and the
	// current build when it sits on another page), their Publications without
	// the manifest and theme, the activations and the rollbacks. No artifact is
	// downloaded here: artifactStatus follows the recorded metadata, and the
	// archive itself is verified by activationCandidate when a rollback runs.
	lookupIDs := append(append([]string{}, ids...), h.build)
	builds, err := s.buildDetails(lookupIDs)
	if err != nil {
		return nil, err
	}
	publications, err := s.publicationSummaries(site, buildPublicationIDs(builds))
	if err != nil {
		return nil, err
	}
	// As the per-build loadPublication did, a build that names no Publication
	// of its Site is an error rather than an entry.
	checked := append([]string{}, ids...)
	if h.publication != "" && h.build != "" {
		checked = append(checked, h.build)
	}
	for _, id := range checked {
		if b := builds[id]; b != nil {
			if _, ok := publications[b["publicationId"].(string)]; !ok {
				return nil, pgx.ErrNoRows
			}
		}
	}
	currentAvailable := h.publication == ""
	if h.publication != "" && h.build != "" {
		currentBuild := builds[h.build]
		currentAvailable = s.artifactMetadataAvailable(site, h.build, currentBuild, publicationOf(publications, buildPublicationID(currentBuild))) && buildPublicationID(currentBuild) == h.publication
	}
	activations, err := s.activationsByBuild(site, ids)
	if err != nil {
		return nil, err
	}
	rollbacks, err := s.rollbacksByBuild(site, ids)
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, id := range ids {
		b := builds[id]
		if b == nil {
			continue
		}
		publication := publications[b["publicationId"].(string)]
		status := "not_built"
		var reason any = "not_succeeded"
		if b["state"] == "succeeded" {
			status = "unavailable"
			reason = "artifact_unavailable"
			if s.artifactMetadataAvailable(site, id, b, publicationOf(publications, publication.id)) {
				status = "available"
				reason = nil
				if h.build == id {
					reason = "current"
				} else if h.publication == "" {
					reason = "no_current"
				} else if !currentAvailable {
					reason = "artifact_unavailable"
				}
			}
		}
		// The activation detail without manifest and effectiveTheme, which the
		// listing never returned.
		snapshot := map[string]any{"publicationId": publication.id, "siteId": publication.site, "projectId": publication.project, "snapshotNo": publication.snapshotNo, "createdByUserId": publication.createdBy, "createdAt": publication.createdAt, "summary": json.RawMessage(publication.summary)}
		acts, rolls := activations[id], rollbacks[id]
		items = append(items, map[string]any{"build": b, "snapshot": snapshot, "isCurrent": h.build == id, "artifactStatus": status, "rollbackEligible": reason == nil, "disabledReason": reason, "activations": acts, "rollbacks": rolls})
	}
	var cursor any
	if hasMore && len(picked) > 0 {
		last := picked[len(picked)-1]
		cursor = s.encodeKeysetCursor("publication-history", site, generation, limit, filterDigest, strconv.Itoa(last.buildNo), last.id)
	}
	var pub, build, curSnapNo, curBuildNo any
	if h.publication != "" {
		pub = h.publication
		var snapNo int
		if err = s.tx.QueryRow(s.ctx, `SELECT snapshot_no FROM publications WHERE site_id=$1 AND id=$2`, site, h.publication).Scan(&snapNo); err == nil {
			curSnapNo = snapNo
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	if h.build != "" {
		build = h.build
		var buildNo int
		if err = s.tx.QueryRow(s.ctx, `SELECT build_no FROM publication_builds WHERE site_id=$1 AND id=$2`, site, h.build).Scan(&buildNo); err == nil {
			curBuildNo = buildNo
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	return &projectResponse{status: 200, body: map[string]any{"siteId": site, "projectId": r.site.ProjectId, "currentPublicationId": pub, "currentBuildId": build, "currentSnapshotNo": curSnapNo, "currentBuildNo": curBuildNo, "items": items, "nextCursor": cursor, "total": total}}, nil
}

// activationObject builds one activation JSON value over a publication_activations row.
const activationObject = `jsonb_build_object('activationId',id,'siteId',site_id,'projectId',project_id,'publicationId',publication_id,'buildId',build_id,'previousPublicationId',previous_publication_id,'previousBuildId',previous_build_id,'mode',mode,'activatedByUserId',activated_by,'activatedAt',activated_at)`

// buildDetails is the batch form of buildDetail: one statement returns every
// build of ids that exists, keyed by buildId.
func (s *projectSession) buildDetails(ids []string) (map[string]map[string]any, error) {
	out := map[string]map[string]any{}
	rows, err := s.tx.Query(s.ctx, buildJSON+` WHERE b.id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		var v map[string]any
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		out[v["buildId"].(string)] = v
	}
	return out, rows.Err()
}

// publicationOf returns the loaded Publication id or nil when it is absent.
func publicationOf(publications map[string]publicationRow, id string) *publicationRow {
	if r, ok := publications[id]; ok {
		return &r
	}
	return nil
}

func buildPublicationID(build map[string]any) string {
	if build == nil {
		return ""
	}
	id, _ := build["publicationId"].(string)
	return id
}

// buildPublicationIDs lists the distinct Publications the builds name.
func buildPublicationIDs(builds map[string]map[string]any) []string {
	seen := map[string]bool{}
	ids := []string{}
	for _, build := range builds {
		if id := buildPublicationID(build); id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids
}

// publicationSummaries loads the Publications of ids without the manifest and
// effective_theme columns, which listings strip before responding.
func (s *projectSession) publicationSummaries(site string, ids []string) (map[string]publicationRow, error) {
	out := map[string]publicationRow{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.tx.Query(s.ctx, selectPublicationSummary+` WHERE site_id=$1 AND id = ANY($2)`, site, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var r publicationRow
		if err = rows.Scan(&r.id, &r.site, &r.project, &r.snapshotNo, &r.summary, &r.createdBy, &r.createdAt); err != nil {
			return nil, err
		}
		out[r.id] = r
	}
	return out, rows.Err()
}

// activationsByBuild and rollbacksByBuild read the activations and the
// rollbacks of every build of ids in one statement each, in the chronological
// order of the per-build reads they replace.
func (s *projectSession) activationsByBuild(site string, ids []string) (map[string][]json.RawMessage, error) {
	out := map[string][]json.RawMessage{}
	rows, err := s.tx.Query(s.ctx, `SELECT build_id, `+activationObject+` FROM publication_activations WHERE site_id=$1 AND build_id = ANY($2) ORDER BY build_id, activated_at, id`, site, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var build string
		var raw []byte
		if err = rows.Scan(&build, &raw); err != nil {
			return nil, err
		}
		out[build] = append(out[build], json.RawMessage(raw))
	}
	for _, id := range ids {
		if out[id] == nil {
			out[id] = []json.RawMessage{}
		}
	}
	return out, rows.Err()
}

func (s *projectSession) rollbacksByBuild(site string, ids []string) (map[string][]json.RawMessage, error) {
	out := map[string][]json.RawMessage{}
	rows, err := s.tx.Query(s.ctx, `SELECT build_id, `+rollbackObject+` FROM publication_rollbacks WHERE site_id=$1 AND build_id = ANY($2) ORDER BY build_id, rolled_back_at, id`, site, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var build string
		var raw []byte
		if err = rows.Scan(&build, &raw); err != nil {
			return nil, err
		}
		out[build] = append(out[build], json.RawMessage(raw))
	}
	for _, id := range ids {
		if out[id] == nil {
			out[id] = []json.RawMessage{}
		}
	}
	return out, rows.Err()
}

func (s *projectSession) deleteRollback(site, rollback string) (*projectResponse, error) {
	if _, reject, err := s.activationScope(site, true); reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(rollback) {
		return invalid("/rollbackId"), nil
	}
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.publication_delete_confirmed', 'true', true)`); err != nil {
		return nil, err
	}
	tag, err := s.tx.Exec(s.ctx, `DELETE FROM publication_rollbacks WHERE site_id=$1 AND id=$2`, site, rollback)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return problem("NOT_FOUND"), nil
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}
