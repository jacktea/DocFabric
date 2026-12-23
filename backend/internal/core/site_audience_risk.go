package core

import (
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// P3-T011: public-access Audience risk confirmation (ADR-003 rule 7, frozen
// decision B.4). The advisory read derives the exact (document, audience)
// pairs an anonymous public site would publish right now; the confirmation
// stores the administrator's attestation of exactly the pairs they saw. The
// snapshot gate — not this read — enforces coverage under the Site write
// lock, so a stale confirmation simply stops authorizing instead of silently
// widening the anonymous exposure. Nothing here publishes, activates, or
// changes the draft, the owner or the current Publication pointer.
const selectAudienceConfirmation = `SELECT id,covered,confirmed_by,confirmed_at,metadata_version FROM site_audience_confirmations`

type audienceConfirmationRow struct {
	id      string
	covered []byte
	by      string
	at      time.Time
	version string
}

// loadAudienceConfirmation returns the zero row when none is stored; that is
// the pre-T011 default under which every non-Public exposure stays rejected.
func (s *projectSession) loadAudienceConfirmation(site string) (audienceConfirmationRow, error) {
	var r audienceConfirmationRow
	err := s.tx.QueryRow(s.ctx, selectAudienceConfirmation+" WHERE site_id=$1", site).
		Scan(&r.id, &r.covered, &r.by, &r.at, &r.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return audienceConfirmationRow{}, nil
	}
	return r, err
}

func parseAudienceCoverage(raw []byte) ([]coreapi.SiteAudienceCoverage, error) {
	var pairs []coreapi.SiteAudienceCoverage
	err := json.Unmarshal(raw, &pairs)
	return pairs, err
}

// loadAudienceCoverage returns the stored confirmation's covered pairs; a
// missing confirmation covers nothing, which is exactly the pre-T011 default
// under which every non-Public exposure stays rejected.
func (s *projectSession) loadAudienceCoverage(site string) ([]coreapi.SiteAudienceCoverage, error) {
	row, err := s.loadAudienceConfirmation(site)
	if err != nil || row.id == "" {
		return nil, err
	}
	return parseAudienceCoverage(row.covered)
}

// siteAudienceRisk serves the GET advisory read and the POST confirmation.
// Reads require administrator or the currently admitted Site owner — the same
// admission as sources reads — so restricted-scope titles never reach
// ordinary members. Only a Project administrator may confirm, because the
// frozen rule refuses to let a site owner stand in for this decision even
// though the owner may build and preview.
func (s *projectSession) siteAudienceRisk(id string, confirm bool) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, confirm)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, confirm)
	if err != nil {
		return nil, err
	}
	if !confirm {
		if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
			return problem("FORBIDDEN"), nil
		}
		// Reads stay available after archive; the exposure report is exactly
		// what an operator needs to see on an archived public site.
		return s.audienceRiskRead(id, project, r.site.Draft)
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || r.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	return s.confirmAudienceRisk(id, project, r.site.Draft)
}

// audienceRiskRead derives the current exposure report. It writes nothing and
// emits no events; the `stale` flag is advisory — enforcement re-derives
// coverage under the Site lock at generation time.
func (s *projectSession) audienceRiskRead(id, project string, draft coreapi.SiteDraft) (*projectResponse, error) {
	flagged := []coreapi.SiteAudienceExposure{}
	if draft.AccessMode == "public" {
		funnel, err := s.resolvePinnedFunnel(id, project, draft)
		if err != nil {
			return nil, err
		}
		extras, err := s.excerptAudienceExposures(id, project, draft, funnel)
		if err != nil {
			return nil, err
		}
		extras = append(extras, nonKdocAudienceExposures(funnel.files, funnel.boards)...)
		for _, exposure := range audienceExposures(funnel.pinned, faqPins(funnel.faqs), extras) {
			value := coreapi.SiteAudienceExposure{
				Title: exposure.title, Audience: coreapi.Audience(exposure.audience),
			}
			id := coreapi.Id(exposure.id)
			if exposure.kind == "faq" {
				value.FaqId = &id
			} else {
				value.DocumentId = &id
			}
			flagged = append(flagged, value)
		}
	}
	row, err := s.loadAudienceConfirmation(id)
	if err != nil {
		return nil, err
	}
	stale := false
	body := coreapi.SiteAudienceRisk{
		SiteId:       coreapi.Id(id),
		ProjectId:    coreapi.Id(project),
		AccessMode:   coreapi.SiteAudienceRiskAccessMode(draft.AccessMode),
		Flagged:      flagged,
		Confirmation: nullable.NewNullNullable[coreapi.SiteAudienceConfirmation](),
	}
	if row.id != "" {
		covered, err := parseAudienceCoverage(row.covered)
		if err != nil {
			return nil, err
		}
		set := make(map[audiencePair]bool, len(covered))
		for _, pair := range covered {
			if key, ok := coveragePair(pair); ok {
				set[key] = true
			}
		}
		for _, exposure := range flagged {
			value := ""
			kind := "document"
			if exposure.FaqId != nil {
				value, kind = string(*exposure.FaqId), "faq"
			} else if exposure.DocumentId != nil {
				value = string(*exposure.DocumentId)
			}
			if !set[audiencePair{kind: kind, id: value, audience: string(exposure.Audience)}] {
				stale = true
				break
			}
		}
		confirmedByName, err := s.resolveProjectMemberDisplayName(project, row.by)
		if err != nil {
			return nil, err
		}
		body.Confirmation = nullable.NewNullableWithValue(coreapi.SiteAudienceConfirmation{
			ConfirmedByUserId:      coreapi.Id(row.by),
			ConfirmedByDisplayName: nullable.NewNullableWithValue(confirmedByName),
			ConfirmedAt:            row.at,
			Covered:                covered,
		})
	}
	body.Stale = stale
	tag := `"` + etagFromJSON(row.version+id, flagged) + `"`
	return &projectResponse{status: 200, body: body, etag: tag}, nil
}

// confirmAudienceRisk stores the administrator attestation. The submitted
// covered set must equal the exposure recomputed under the held Site lock, so
// the confirmation records exactly what the administrator saw; a view that
// went stale mid-dialog is rejected instead of silently covering more.
func (s *projectSession) confirmAudienceRisk(id, project string, draft coreapi.SiteDraft) (*projectResponse, error) {
	raw, ok := s.wire.body["covered"]
	if len(s.wire.body) != 1 || !ok {
		return invalid(""), nil
	}
	var submitted []coreapi.SiteAudienceCoverage
	if json.Unmarshal(raw, &submitted) != nil || len(submitted) == 0 {
		return invalid("/covered"), nil
	}
	seen := map[audiencePair]bool{}
	for i := range submitted {
		pair := &submitted[i]
		key, ok := coveragePair(*pair)
		if !ok || !idPattern.MatchString(key.id) || !pair.Audience.Valid() || seen[key] {
			return invalid("/covered"), nil
		}
		seen[key] = true
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var savedFingerprint string
	var savedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body FROM site_audience_confirmation_requests WHERE principal_id=$1 AND site_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, id, key).Scan(&savedFingerprint, &savedBody)
	if err == nil {
		if savedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.SiteAudienceConfirmationRecord
		if e := json.Unmarshal(savedBody, &original); e != nil {
			return nil, e
		}
		if original.ConfirmedByDisplayName.IsNull() {
			if name, e := s.resolveProjectMemberDisplayName(project, string(original.ConfirmedByUserId)); e == nil {
				original.ConfirmedByDisplayName = nullable.NewNullableWithValue(name)
			}
		}
		return &projectResponse{status: 201, body: original, etag: audienceRecordETag(id, original)}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	current := []audiencePair{}
	if draft.AccessMode == "public" {
		funnel, err := s.resolvePinnedFunnel(id, project, draft)
		if err != nil {
			return nil, err
		}
		extras, err := s.excerptAudienceExposures(id, project, draft, funnel)
		if err != nil {
			return nil, err
		}
		extras = append(extras, nonKdocAudienceExposures(funnel.files, funnel.boards)...)
		current = audiencePairs(funnel.pinned, faqPins(funnel.faqs), extras)
	}
	known := make(map[audiencePair]bool, len(current))
	for _, pair := range current {
		known[pair] = true
	}
	var issues [][2]string
	for i := range submitted {
		pair, ok := coveragePair(submitted[i])
		if !ok || !known[pair] {
			issues = append(issues, [2]string{"/covered/" + strconv.Itoa(i), "inconsistent"})
		}
	}
	if len(issues) > 0 {
		return snapshotIssues(issues...), nil
	}
	if len(submitted) != len(current) {
		return snapshotIssues([2]string{"/covered", "inconsistent"}), nil
	}
	var happened time.Time
	if err = s.tx.QueryRow(s.ctx, "SELECT clock_timestamp()").Scan(&happened); err != nil {
		return nil, err
	}
	coveredJSON, err := json.Marshal(submitted)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,confirmed_at,metadata_version) VALUES($1,$2,$3,$4,$5,$6,$7)
	 ON CONFLICT(site_id) DO UPDATE SET id=excluded.id,covered=excluded.covered,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at,metadata_version=excluded.metadata_version`,
		newEntityID("sac"), id, project, coveredJSON, s.principal, happened, randomSecretToken()); err != nil {
		return nil, err
	}
	confirmedByName, err := s.resolveProjectMemberDisplayName(project, s.principal)
	if err != nil {
		return nil, err
	}
	record := coreapi.SiteAudienceConfirmationRecord{
		SiteId: coreapi.Id(id), ConfirmedByUserId: coreapi.Id(s.principal), ConfirmedByDisplayName: nullable.NewNullableWithValue(confirmedByName), ConfirmedAt: happened, Covered: submitted,
	}
	encoded, err := json.Marshal(record)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_audience_confirmation_requests(principal_id,site_id,request_key,fingerprint,response_body,completed_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())
	 ON CONFLICT(principal_id,site_id,request_key) DO UPDATE SET fingerprint=excluded.fingerprint,response_body=excluded.response_body,completed_at=clock_timestamp()`,
		s.principal, id, key, fingerprint, encoded); err != nil {
		return nil, err
	}
	return &projectResponse{status: 201, body: record, etag: audienceRecordETag(id, record)}, nil
}

// coveragePair maps one stored/submitted coverage entry to the internal pair;
// exactly one identity key must be present (ADR-034 additive FAQ shape).
func coveragePair(pair coreapi.SiteAudienceCoverage) (audiencePair, bool) {
	if pair.DocumentId != nil && pair.FaqId == nil {
		return audiencePair{kind: "document", id: string(*pair.DocumentId), audience: string(pair.Audience)}, true
	}
	if pair.FaqId != nil && pair.DocumentId == nil {
		return audiencePair{kind: "faq", id: string(*pair.FaqId), audience: string(pair.Audience)}, true
	}
	return audiencePair{}, false
}

func audienceRecordETag(site string, body any) string {
	return `"` + etagFromJSON(site, body) + `"`
}
