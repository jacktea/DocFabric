package core

// P3-T012 explicit Site serving deactivation (ADR-029). One-way public-serving
// pause: drafts, builds, activation and rollback keep their semantics, the
// anonymous public reads join the same-shaped 404 set. Archive keeps sites
// serving, so deactivation is deliberately still admitted on an archived
// Project — it is the explicit take-down path, not another frozen write.
import (
	"context"
	"encoding/json"
	"errors"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const deactivationJSON = `SELECT jsonb_build_object('deactivationId',sd.id,'siteId',sd.site_id,'projectId',sd.project_id,'publicationId',sd.publication_id,'buildId',sd.build_id,'deactivatedByUserId',sd.deactivated_by,'deactivatedByDisplayName',COALESCE((SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN projects pr ON pr.id=sd.project_id JOIN users u ON u.id=om.user_id WHERE om.organization_id=pr.organization_id AND om.user_id=sd.deactivated_by), '已移除成员'),'deactivatedAt',sd.deactivated_at,'reason',sd.reason) FROM site_deactivations sd`

func (s *projectSession) deactivateSite(id string) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	// Project archive intentionally does not block deactivation (ADR-029).
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, true)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	var confirmed bool
	var reason string
	if len(s.wire.body) != 2 || json.Unmarshal(s.wire.body["confirmed"], &confirmed) != nil || !confirmed || json.Unmarshal(s.wire.body["reason"], &reason) != nil || string(s.wire.body["reason"]) == "null" || utf8.RuneCountInString(reason) > 500 {
		return invalid("/confirmed"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := digest(id + canonicalFingerprint(s.wire.body))
	var savedFP string
	var saved []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body FROM site_deactivate_requests WHERE principal_id=$1 AND site_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, id, key).Scan(&savedFP, &saved)
	if err == nil {
		if savedFP != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var v map[string]any
		if err = json.Unmarshal(saved, &v); err != nil {
			return nil, err
		}
		if v["deactivatedByDisplayName"] == nil {
			if uid, ok := v["deactivatedByUserId"].(string); ok {
				if name, e := s.resolveProjectMemberDisplayName(project, uid); e == nil {
					v["deactivatedByDisplayName"] = name
				}
			}
		}
		return &projectResponse{status: 201, body: v}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	// Repeat with a fresh key on a deactivated Site is an authorized no-op:
	// the original record answers, no second row and no new event.
	var existing []byte
	err = s.tx.QueryRow(s.ctx, deactivationJSON+` WHERE sd.site_id=$1`, id).Scan(&existing)
	if err == nil {
		var v map[string]any
		if err = json.Unmarshal(existing, &v); err != nil {
			return nil, err
		}
		return &projectResponse{status: 200, body: v}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	h, err := s.activationHead(id)
	if err != nil {
		return nil, err
	}
	if (h.publication == "") != (h.build == "") {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	// projectOperation already established the site-deactivate actor/operation/
	// mutation context, so both events share one mutation. The serving-state
	// guard requires the record to exist before the state moves: the immutable
	// row commits first and captures the live head.
	record := newEntityID("deact")
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_deactivations(id,site_id,project_id,publication_id,build_id,deactivated_by,reason,metadata_version) VALUES($1,$2,$3,nullif($4,''),nullif($5,''),$6,$7,$8)`,
		record, id, project, h.publication, h.build, s.principal, reason, randomSecretToken()); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE sites SET serving_state='deactivated' WHERE id=$1`, id); err != nil {
		return nil, err
	}
	var raw []byte
	if err = s.tx.QueryRow(s.ctx, deactivationJSON+` WHERE sd.id=$1`, record).Scan(&raw); err != nil {
		return nil, err
	}
	var out map[string]any
	if err = json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO site_deactivate_requests(principal_id,site_id,request_key,fingerprint,response_body) VALUES($1,$2,$3,$4,$5) ON CONFLICT(principal_id,site_id,request_key) DO UPDATE SET fingerprint=excluded.fingerprint,response_body=excluded.response_body,completed_at=clock_timestamp()`, s.principal, id, key, fingerprint, raw)
	if err == nil {
		s.scheduleSiteInvalidation(id, "site-deactivate")
	}
	return &projectResponse{status: 201, body: out}, err
}

func (a *API) DeactivateSite(ctx context.Context, r coreapi.DeactivateSiteRequestObject) (coreapi.DeactivateSiteResponseObject, error) {
	return a.projectOperation(ctx, "site-deactivate", r.SiteId, nil)
}
