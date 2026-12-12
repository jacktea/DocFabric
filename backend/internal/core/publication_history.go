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

const rollbackJSON = `SELECT jsonb_build_object('rollbackId',id,'siteId',site_id,'projectId',project_id,'publicationId',publication_id,'buildId',build_id,'previousPublicationId',previous_publication_id,'previousBuildId',previous_build_id,'rolledBackByUserId',rolled_back_by,'rolledBackAt',rolled_back_at,'policyChanged',policy_changed,'policyConfirmed',policy_confirmed,'reason',reason) FROM publication_rollbacks`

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
	a, _ := json.Marshal(cp)
	b, _ := json.Marshal(tp)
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
	currentAvailable := h.publication == ""
	if h.publication != "" && h.build != "" {
		p, _, rej, e := s.activationCandidate(site, h.build)
		if e != nil {
			return nil, e
		}
		currentAvailable = rej == nil && p.id == h.publication
	}
	items := []map[string]any{}
	for _, id := range ids {
		b, e := s.buildDetail(id)
		if errors.Is(e, pgx.ErrNoRows) {
			continue
		}
		if e != nil {
			return nil, e
		}
		p, e := s.loadPublication(site, b["publicationId"].(string))
		if e != nil {
			return nil, e
		}
		status := "not_built"
		var reason any = "not_succeeded"
		if b["state"] == "succeeded" {
			_, _, rej, e := s.activationCandidate(site, id)
			if e != nil {
				return nil, e
			}
			status = "available"
			reason = nil
			if rej != nil {
				status = "unavailable"
				reason = "artifact_unavailable"
			} else if h.build == id {
				reason = "current"
			} else if h.publication == "" {
				reason = "no_current"
			} else if !currentAvailable {
				reason = "artifact_unavailable"
			}
		}
		acts := []json.RawMessage{}
		rolls := []json.RawMessage{}
		rows, e := s.tx.Query(s.ctx, `SELECT jsonb_build_object('activationId',id,'siteId',site_id,'projectId',project_id,'publicationId',publication_id,'buildId',build_id,'previousPublicationId',previous_publication_id,'previousBuildId',previous_build_id,'mode',mode,'activatedByUserId',activated_by,'activatedAt',activated_at) FROM publication_activations WHERE site_id=$1 AND build_id=$2 ORDER BY activated_at,id`, site, id)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var raw []byte
			if e = rows.Scan(&raw); e != nil {
				rows.Close()
				return nil, e
			}
			acts = append(acts, json.RawMessage(raw))
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return nil, e
		}
		rows, e = s.tx.Query(s.ctx, rollbackJSON+` WHERE site_id=$1 AND build_id=$2 ORDER BY rolled_back_at,id`, site, id)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var raw []byte
			if e = rows.Scan(&raw); e != nil {
				rows.Close()
				return nil, e
			}
			rolls = append(rolls, json.RawMessage(raw))
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return nil, e
		}
		snapshot := activationDetail(p)
		delete(snapshot, "manifest")
		delete(snapshot, "effectiveTheme")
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
