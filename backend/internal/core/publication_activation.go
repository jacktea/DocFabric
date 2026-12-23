package core

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// Activation compares exact immutable candidates. It does not run source resolution
// or reinterpret a frozen Audience confirmation against today's editorial draft.
type activationHead struct{ publication, build, version string }

func (s *projectSession) activationScope(site string, write bool) (siteRow, *projectResponse, error) {
	project, reject, err := s.siteProject(site)
	if reject != nil || err != nil {
		return siteRow{}, reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return siteRow{}, reject, err
	}
	r, err := s.loadSite(site, p, write)
	if err != nil {
		return r, nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return r, problem("FORBIDDEN"), nil
	}
	if write && (p.Lifecycle == "archived" || r.site.Lifecycle == "archived") {
		return r, problem("ARCHIVED"), nil
	}
	return r, nil, nil
}
func (s *projectSession) activationHead(site string) (activationHead, error) {
	h := activationHead{version: "empty"}
	var pub, build, version *string
	err := s.tx.QueryRow(s.ctx, `SELECT s.current_publication_id,h.build_id,h.metadata_version FROM sites s LEFT JOIN site_activation_heads h ON h.site_id=s.id WHERE s.id=$1`, site).Scan(&pub, &build, &version)
	if err != nil {
		return h, err
	}
	if pub != nil {
		h.publication = *pub
	}
	if build != nil {
		h.build = *build
	}
	if version != nil {
		h.version = *version
	}
	return h, nil
}
func activationBasis(h activationHead) string {
	return digest(h.publication + "/" + h.build + "/" + h.version)
}
func (s *projectSession) activationToken(site, build string, h activationHead) string {
	return digest(site + "/" + build + "/" + s.principal + "/" + activationBasis(h))
}
func jsonEqual(a, b []byte) bool {
	var x, y any
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && reflect.DeepEqual(x, y)
}

// activationArtifact is the committed identity of one build archive: the
// recorded object together with the immutable manifest and theme it must
// carry. None of it changes once the build succeeded, so an archive verified
// against this identity stays verified while the activation transaction
// re-reads the same identity.
type activationArtifact struct {
	row      publicationRow
	build    map[string]any
	key, sha string
	size     int64
	identity string
}

// activationCandidateMetadata resolves a build to its Publication and its
// recorded archive without reading the archive.
func (s *projectSession) activationCandidateMetadata(site, id string) (activationArtifact, *projectResponse, error) {
	var artifact activationArtifact
	if !idPattern.MatchString(id) {
		return artifact, invalid("/buildId"), nil
	}
	v, err := s.buildDetail(id)
	if errors.Is(err, pgx.ErrNoRows) {
		return artifact, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return artifact, nil, err
	}
	if v["siteId"] != site {
		return artifact, problem("NOT_FOUND"), nil
	}
	if v["state"] != "succeeded" {
		return artifact, problem("BUILD_NOT_READY"), nil
	}
	row, err := s.loadPublication(site, v["publicationId"].(string))
	if err != nil {
		return artifact, nil, err
	}
	if row.project != v["projectId"] {
		return artifact, problem("STORAGE_UNAVAILABLE"), nil
	}
	var key, sha, media string
	var size int64
	err = s.tx.QueryRow(s.ctx, `SELECT object_key,sha256,byte_size,media_type FROM publication_build_artifacts WHERE build_id=$1`, id).Scan(&key, &sha, &size, &media)
	if errors.Is(err, pgx.ErrNoRows) {
		return artifact, problem("STORAGE_UNAVAILABLE"), nil
	}
	if err != nil {
		return artifact, nil, err
	}
	maxBytes := int64(0)
	if s.api != nil {
		maxBytes = s.api.publicationMaxBytes
	}
	if s.storage == nil || size < 1 || (maxBytes > 0 && size > maxBytes) || media != "application/zip" {
		return artifact, problem("STORAGE_UNAVAILABLE"), nil
	}
	return activationArtifact{
		row: row, build: v, key: key, sha: sha, size: size,
		identity: digest(key + "\x00" + sha + "\x00" + strconv.FormatInt(size, 10) + "\x00" + digest(string(row.manifest)) + "\x00" + digest(string(row.theme))),
	}, nil, nil
}

// verifyActivationArchive reads the archive in O(1) memory and proves it:
// digest, size, the manifest and theme binding of its Publication and every
// pinned resource. It runs with no transaction open.
func verifyActivationArchive(ctx context.Context, storage ObjectStore, artifact activationArtifact, maxBytes int64) *projectResponse {
	if _, err := verifyAndIndexPublicationArchive(ctx, storage, artifact.key, artifact.sha, artifact.size, maxBytes, artifact.row.manifest, artifact.row.theme); err != nil {
		return problem("STORAGE_UNAVAILABLE")
	}
	return nil
}

// activationCandidate verifies the stored artifact, including its immutable
// manifest/theme and every pinned resource. The archive is read outside every
// transaction: inside projectOperation the operation runs once to record the
// archive's identity, the archive is verified, and the authoritative
// transaction confirms the identity before it changes anything.
func (s *projectSession) activationCandidate(site, id string) (publicationRow, map[string]any, *projectResponse, error) {
	artifact, reject, err := s.activationCandidateMetadata(site, id)
	if reject != nil || err != nil {
		return publicationRow{}, nil, reject, err
	}
	maxBytes := int64(0)
	if s.api != nil {
		maxBytes = s.api.publicationMaxBytes
	}
	if reject, err = s.verifyObject(artifact.identity, func(ctx context.Context, storage ObjectStore) *projectResponse {
		return verifyActivationArchive(ctx, storage, artifact, maxBytes)
	}); reject != nil || err != nil {
		return publicationRow{}, nil, reject, err
	}
	return artifact.row, artifact.build, nil, nil
}

// artifactMetadataAvailable is the metadata part of activationCandidate: the
// build id is well-formed, the build belongs to the Site and succeeded, its
// Publication belongs to the build's Project, and the recorded artifact is a
// ZIP of a supported size. It answers "recorded as usable" for listings
// without touching storage; activationCandidate still proves the archive
// (digest, manifest and theme binding) before an activation or rollback
// changes the head.
func (s *projectSession) artifactMetadataAvailable(site, id string, build map[string]any, publication *publicationRow) bool {
	if !idPattern.MatchString(id) || build == nil || s.storage == nil {
		return false
	}
	if build["siteId"] != site || build["state"] != "succeeded" {
		return false
	}
	if publication == nil || publication.project != build["projectId"] {
		return false
	}
	artifact, _ := build["artifact"].(map[string]any)
	if artifact == nil {
		return false
	}
	size, _ := artifact["byteSize"].(float64)
	media, _ := artifact["mediaType"].(string)
	maxBytes := int64(0)
	if s.api != nil {
		maxBytes = s.api.publicationMaxBytes
	}
	return size >= 1 && (maxBytes <= 0 || int64(size) <= maxBytes) && media == "application/zip"
}

func activationDetail(row publicationRow) map[string]any {
	return map[string]any{"publicationId": row.id, "siteId": row.site, "projectId": row.project, "snapshotNo": row.snapshotNo, "createdByUserId": row.createdBy, "createdAt": row.createdAt, "summary": json.RawMessage(row.summary), "effectiveTheme": json.RawMessage(row.theme), "manifest": json.RawMessage(row.manifest)}
}
func (s *projectSession) compareActivation(site, build string) (*projectResponse, error) {
	_, reject, err := s.activationScope(site, false)
	if reject != nil || err != nil {
		return reject, err
	}
	target, tb, reject, err := s.activationCandidate(site, build)
	if reject != nil || err != nil {
		return reject, err
	}
	h, err := s.activationHead(site)
	if err != nil {
		return nil, err
	}
	var current, cb any
	if h.publication != "" {
		if h.build == "" {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		r, b, reject, e := s.activationCandidate(site, h.build)
		if reject != nil || e != nil {
			return reject, e
		}
		if r.id != h.publication {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		current = activationDetail(r)
		cb = b
	} else if h.build != "" {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	auto, status := false, "not_requested"
	err = s.tx.QueryRow(s.ctx, `SELECT auto_activate,status FROM publication_build_intents WHERE id=$1`, build).Scan(&auto, &status)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	return &projectResponse{status: 200, body: map[string]any{"siteId": site, "projectId": target.project, "comparisonToken": s.activationToken(site, build, h), "current": current, "currentBuild": cb, "target": activationDetail(target), "targetBuild": tb, "autoActivate": auto, "autoActivationStatus": status}}, nil
}
func (s *projectSession) switchActivation(site, build, mode string, h activationHead, row publicationRow) (map[string]any, error) {
	op := "publication-activate"
	if mode == "automatic" {
		op = "publication-auto-activate"
	}
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.actor_id',$1,true),set_config('docfabric.operation',$2,true),set_config('docfabric.mutation_id',$3,true)`, s.principal, op, randomSecretToken()); err != nil {
		return nil, err
	}
	// Preserve draft metadata: a pointer switch must not fabricate a draft edit.
	if _, err := s.tx.Exec(s.ctx, `UPDATE sites SET current_publication_id=$2 WHERE id=$1`, site, row.id); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES($1,$2,$3) ON CONFLICT(site_id) DO UPDATE SET build_id=excluded.build_id,metadata_version=excluded.metadata_version`, site, build, randomSecretToken()); err != nil {
		return nil, err
	}
	id := newEntityID("act")
	var raw []byte
	err := s.tx.QueryRow(s.ctx, `INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
 VALUES($1,$2,$3,$4,$5,nullif($6,''),nullif($7,''),$8,$9,$10) RETURNING jsonb_build_object('activationId',id,'siteId',site_id,'projectId',project_id,'publicationId',publication_id,'buildId',build_id,'previousPublicationId',previous_publication_id,'previousBuildId',previous_build_id,'mode',mode,'activatedByUserId',activated_by,'activatedAt',activated_at)`, id, site, row.project, row.id, build, h.publication, h.build, mode, s.principal, randomSecretToken()).Scan(&raw)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	err = json.Unmarshal(raw, &out)
	if err == nil {
		s.scheduleSiteInvalidation(site, "publication-activate")
	}
	return out, err
}
func (s *projectSession) activatePublication(site, build string) (*projectResponse, error) {
	_, reject, err := s.activationScope(site, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(build) {
		return invalid("/buildId"), nil
	}
	// Scope first, before consulting a replay; never disclose another Site's build.
	var belongs bool
	err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM publication_builds WHERE id=$1 AND site_id=$2)`, build, site).Scan(&belongs)
	if err != nil {
		return nil, err
	}
	if !belongs {
		return problem("NOT_FOUND"), nil
	}
	var confirmed bool
	if len(s.wire.body) != 2 || json.Unmarshal(s.wire.body["confirmed"], &confirmed) != nil || !confirmed || field(s.wire.body, "comparisonToken") == "" {
		return invalid("/confirmed"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := digest(build + canonicalFingerprint(s.wire.body))
	var raw []byte
	var old string
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body FROM publication_activation_requests WHERE principal_id=$1 AND site_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, site, key).Scan(&old, &raw)
	if err == nil {
		if old != fingerprint {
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
	if field(s.wire.body, "comparisonToken") != s.activationToken(site, build, h) {
		return problem("ACTIVATION_CONFLICT"), nil
	}
	row, _, reject, err := s.activationCandidate(site, build)
	if reject != nil || err != nil {
		return reject, err
	}
	if h.publication != "" {
		if h.build == "" {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		r, _, rej, e := s.activationCandidate(site, h.build)
		if rej != nil || e != nil {
			return rej, e
		}
		if r.id != h.publication {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
	}
	v, err := s.switchActivation(site, build, "explicit", h, row)
	if err != nil {
		return nil, err
	}
	raw, err = json.Marshal(v)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO publication_activation_requests(principal_id,site_id,request_key,fingerprint,response_body) VALUES($1,$2,$3,$4,$5) ON CONFLICT(principal_id,site_id,request_key) DO UPDATE SET fingerprint=excluded.fingerprint,response_body=excluded.response_body,completed_at=clock_timestamp()`, s.principal, site, key, fingerprint, raw)
	return &projectResponse{status: 201, body: v}, err
}

// Versioned queue: no legacy or preview POST can acquire auto intent by accident.
func (s *projectSession) createActivationBuild(site, publication string) (*projectResponse, error) {
	_, reject, err := s.buildScope(site, publication, true)
	if reject != nil || err != nil {
		return reject, err
	}
	var auto bool
	if len(s.wire.body) != 2 || json.Unmarshal(s.wire.body["autoActivate"], &auto) != nil || string(s.wire.body["autoActivate"]) == "null" || s.wire.body["retryOf"] == nil {
		return invalid("/autoActivate"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fp := canonicalFingerprint(s.wire.body)
	var old string
	var raw []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body FROM publication_build_intents WHERE principal_id=$1 AND publication_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, publication, key).Scan(&old, &raw)
	if err == nil {
		if old != fp {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var v map[string]any
		err = json.Unmarshal(raw, &v)
		if err == nil && v["buildNo"] == nil {
			if bid, ok := v["buildId"].(string); ok && bid != "" {
				var buildNo int
				if e := s.tx.QueryRow(s.ctx, `SELECT build_no FROM publication_builds WHERE id=$1 AND site_id=$2`, bid, site).Scan(&buildNo); e == nil {
					v["buildNo"] = buildNo
				}
			}
		}
		return &projectResponse{status: 201, body: v}, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	h, err := s.activationHead(site)
	if err != nil {
		return nil, err
	}
	savedBody := s.wire.body
	savedKey := s.wire.request.Header.Get("Idempotency-Key")
	defer func() { s.wire.body = savedBody; s.wire.request.Header.Set("Idempotency-Key", savedKey) }()
	s.wire.body = map[string]json.RawMessage{"retryOf": savedBody["retryOf"]}
	s.wire.request.Header.Set("Idempotency-Key", randomSecretToken())
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','publication-build-create',true)`); err != nil {
		return nil, err
	}
	response, err := s.createBuild(site, publication)
	if err != nil || response.status >= 400 {
		return response, err
	}
	v := response.body.(map[string]any)
	id := v["buildId"].(string)
	raw, err = json.Marshal(v)
	if err != nil {
		return nil, err
	}
	status := "not_requested"
	if auto {
		status = "pending"
	}
	_, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','publication-build-intent',true)`)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO publication_build_intents(id,project_id,site_id,publication_id,principal_id,request_key,fingerprint,auto_activate,comparison_basis,status,response_body,metadata_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, id, v["projectId"], site, publication, s.principal, key, fp, auto, activationBasis(h), status, raw, randomSecretToken())
	return response, err
}

// errActivationVerificationStale reports that an auto-activation transaction
// observed an active head or candidate artifact whose identity was not in the
// pre-verified set, so the caller should re-prepare outside the transaction.
var errActivationVerificationStale = errors.New("activation verification stale")

// pendingBuildArtifact carries a newly built ZIP's committed metadata before
// its transaction inserts publication_build_artifacts, letting Core verify
// the candidate archive outside any database transaction.
type pendingBuildArtifact struct {
	ObjectKey string
	SHA256    string
	ByteSize  int64
	Manifest  []byte
	Theme     []byte
}

// prepareAutoActivationVerification checks whether build has a pending
// auto_activate intent and verifies both the candidate archive and the current
// active head's archive (if any) with NO database transaction open.
func prepareAutoActivationVerification(ctx context.Context, db *pgxpool.Pool, store ObjectStore, actor, site, build string, candidate *pendingBuildArtifact) (verified, verifyFailed map[string]bool, err error) {
	verified = map[string]bool{}
	verifyFailed = map[string]bool{}
	if db == nil || store == nil {
		return verified, verifyFailed, nil
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var auto bool
	var basis, status string
	err = tx.QueryRow(ctx, `SELECT auto_activate,comparison_basis,status FROM publication_build_intents WHERE id=$1`, build).Scan(&auto, &basis, &status)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (!auto || status != "pending")) {
		_ = tx.Rollback(ctx)
		return verified, verifyFailed, nil
	}
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, nil, err
	}
	s := &projectSession{ctx: ctx, tx: tx, storage: store, principal: actor}
	h, err := s.activationHead(site)
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, nil, err
	}
	var artifacts []activationArtifact
	if candidate != nil && candidate.ObjectKey != "" && candidate.ByteSize >= 1 {
		// Read manifest/effective_theme from PostgreSQL so identity hashes the exact
		// jsonb-formatted bytes that activationCandidateMetadata will compute in tx.
		manifestBytes := candidate.Manifest
		themeBytes := candidate.Theme
		if e := tx.QueryRow(ctx, `SELECT p.manifest, p.effective_theme FROM publication_builds b JOIN publications p ON p.id = b.publication_id WHERE b.id=$1 AND b.site_id=$2`, build, site).Scan(&manifestBytes, &themeBytes); e != nil {
			_ = tx.Rollback(ctx)
			return nil, nil, e
		}
		artifacts = append(artifacts, activationArtifact{
			row:  publicationRow{manifest: manifestBytes, theme: themeBytes},
			key:  candidate.ObjectKey,
			sha:  candidate.SHA256,
			size: candidate.ByteSize,
			identity: digest(candidate.ObjectKey + "\x00" + candidate.SHA256 + "\x00" + strconv.FormatInt(candidate.ByteSize, 10) + "\x00" +
				digest(string(manifestBytes)) + "\x00" + digest(string(themeBytes))),
		})
	} else if cand, reject, e := s.activationCandidateMetadata(site, build); e == nil && reject == nil {
		artifacts = append(artifacts, cand)
	} else if e != nil {
		_ = tx.Rollback(ctx)
		return nil, nil, e
	}
	if h.publication != "" && activationBasis(h) == basis {
		if cur, reject, e := s.activationCandidateMetadata(site, h.build); e == nil && reject == nil {
			artifacts = append(artifacts, cur)
		} else if e != nil {
			_ = tx.Rollback(ctx)
			return nil, nil, e
		}
	}
	_ = tx.Rollback(ctx)
	for _, artifact := range artifacts {
		if verifyActivationArchive(ctx, store, artifact, 0) == nil {
			verified[artifact.identity] = true
		} else {
			verifyFailed[artifact.identity] = true
		}
	}
	return verified, verifyFailed, nil
}

// completeBuildActivationWithVerified runs inside the finish transaction using
// archive identities pre-verified outside any DB transaction, so no storage.Get
// executes while holding sites FOR UPDATE.
func completeBuildActivationWithVerified(ctx context.Context, tx pgx.Tx, store ObjectStore, actor, site, build string, succeeded bool, verified, verifyFailed map[string]bool) error {
	if verified == nil {
		verified = map[string]bool{}
	}
	if verifyFailed == nil {
		verifyFailed = map[string]bool{}
	}
	return completeBuildActivation(ctx, tx, store, actor, site, build, succeeded, &objectWriteState{
		uploaded:     map[string]bool{},
		verified:     verified,
		verifyFailed: verifyFailed,
	})
}

func completeBuildActivation(ctx context.Context, tx pgx.Tx, store ObjectStore, actor, site, build string, succeeded bool, objects *objectWriteState) error {
	s := &projectSession{ctx: ctx, tx: tx, storage: store, principal: actor, objects: objects}
	var auto bool
	var basis, status string
	err := tx.QueryRow(ctx, `SELECT auto_activate,comparison_basis,status FROM publication_build_intents WHERE id=$1`, build).Scan(&auto, &basis, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !auto || status != "pending" {
		return nil
	}
	outcome := "build_failed"
	if succeeded {
		_, reject, e := s.activationScope(site, true)
		if e != nil {
			return e
		}
		outcome = "unavailable"
		if reject == nil {
			h, e := s.activationHead(site)
			if e != nil {
				return e
			}
			outcome = "superseded"
			if activationBasis(h) == basis {
				row, b, reject, e := s.activationCandidate(site, build)
				if e != nil {
					if errors.Is(e, errStagedObjectsChanged) {
						return errActivationVerificationStale
					}
					return e
				}
				outcome = "unavailable"
				if reject == nil {
					derived, e := publicationBuildWarnings(row.summary)
					if e != nil {
						return e
					}
					warn := len(derived) > 0
					warnings, _ := b["warnings"].([]any)
					warn = warn || len(warnings) > 0
					outcome = "warnings"
					if !warn {
						if h.publication != "" {
							cur, _, rej, e := s.activationCandidate(site, h.build)
							if e != nil {
								if errors.Is(e, errStagedObjectsChanged) {
									return errActivationVerificationStale
								}
								return e
							}
							if rej != nil || cur.id != h.publication {
								outcome = "unavailable"
								goto recordOutcome
							}
						}
						if _, e = s.switchActivation(site, build, "automatic", h, row); e != nil {
							return e
						}
						outcome = "activated"
					}
				}
			}
		}
	}
recordOutcome:
	_, err = tx.Exec(ctx, `UPDATE publication_build_intents SET status=$2 WHERE id=$1`, build, outcome)
	return err
}
func activeAppearanceFromManifest(raw []byte) coreapi.SiteAppearance {
	var envelope struct {
		Theme struct {
			Name       string `json:"name"`
			PresetKey  string `json:"presetKey"`
			Appearance *struct {
				ColorMode     coreapi.SiteColorMode     `json:"colorMode"`
				HomeMode      coreapi.SiteHomeMode      `json:"homeMode"`
				ContentWidth  coreapi.SiteContentWidth  `json:"contentWidth"`
				BrandSubtitle nullable.Nullable[string] `json:"brandSubtitle"`
				Logo          *struct {
					AssetId string `json:"assetId"`
				} `json:"logo"`
				DarkLogo *struct {
					AssetId string `json:"assetId"`
				} `json:"darkLogo"`
				Favicon *struct {
					AssetId string `json:"assetId"`
				} `json:"favicon"`
				Announcement nullable.Nullable[coreapi.SiteAppearanceAnnouncement] `json:"announcement"`
				Hero         nullable.Nullable[coreapi.SiteAppearanceHero]         `json:"hero"`
				HeaderLinks  *[]coreapi.SiteAppearanceLink                         `json:"headerLinks"`
				Footer       nullable.Nullable[coreapi.SiteAppearanceFooter]       `json:"footer"`
			} `json:"appearance"`
		} `json:"theme"`
	}
	if json.Unmarshal(raw, &envelope) != nil {
		return defaultSiteAppearance("help-center")
	}
	presetKey := envelope.Theme.PresetKey
	if presetKey == "" {
		presetKey = envelope.Theme.Name
	}
	if presetKey == "" {
		presetKey = "help-center"
	}
	out := defaultSiteAppearance(presetKey)
	if envelope.Theme.Appearance == nil {
		return out
	}
	a := envelope.Theme.Appearance
	if a.ColorMode != "" {
		out.ColorMode = a.ColorMode
	}
	if a.HomeMode != "" {
		out.HomeMode = a.HomeMode
	}
	if a.ContentWidth != "" {
		out.ContentWidth = a.ContentWidth
	}
	if a.BrandSubtitle.IsSpecified() {
		out.BrandSubtitle = a.BrandSubtitle
	}
	if a.Logo != nil && a.Logo.AssetId != "" {
		out.LogoAssetId = nullable.NewNullableWithValue(a.Logo.AssetId)
	}
	if a.DarkLogo != nil && a.DarkLogo.AssetId != "" {
		out.DarkLogoAssetId = nullable.NewNullableWithValue(a.DarkLogo.AssetId)
	}
	if a.Favicon != nil && a.Favicon.AssetId != "" {
		out.FaviconAssetId = nullable.NewNullableWithValue(a.Favicon.AssetId)
	}
	if a.Announcement.IsSpecified() {
		out.Announcement = a.Announcement
	}
	if a.Hero.IsSpecified() {
		out.Hero = a.Hero
	}
	if a.HeaderLinks != nil {
		out.HeaderLinks = a.HeaderLinks
	}
	if a.Footer.IsSpecified() {
		out.Footer = a.Footer
	}
	return out
}

func (s *projectSession) siteThemeResolutionV2(site string) (*projectResponse, error) {
	response, err := s.siteThemeResolution(site)
	if err != nil || response.status >= 400 {
		return response, err
	}
	b, err := json.Marshal(response.body)
	if err != nil {
		return nil, err
	}
	var v map[string]any
	if err = json.Unmarshal(b, &v); err != nil {
		return nil, err
	}
	h, err := s.activationHead(site)
	if err != nil {
		return nil, err
	}
	v["version"] = 2
	v["activeBuildId"] = nil
	v["activeSnapshotNo"] = nil
	v["activeBuildNo"] = nil
	v["activeAppearance"] = nil
	if h.publication != "" {
		if h.build == "" {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		row, err := s.loadPublication(site, h.publication)
		if err != nil {
			return nil, err
		}
		var buildNo int
		if err := s.tx.QueryRow(s.ctx, `SELECT build_no FROM publication_builds WHERE id=$1 AND site_id=$2`, h.build, site).Scan(&buildNo); err != nil {
			return nil, err
		}
		v["activeTokens"] = json.RawMessage(row.theme)
		v["activeAppearance"] = activeAppearanceFromManifest(row.manifest)
		v["activeBuildId"] = h.build
		v["activeSnapshotNo"] = row.snapshotNo
		v["activeBuildNo"] = buildNo
	}
	response.body = v
	return response, nil
}

// frozenPublicationResources is the closed resource set a frozen Publication
// archive may declare. ADR-064 D5 adds drawings; ADR-082 / P2-T174 adds
// optional files and boards. V1/V2/older-V3 manifests simply leave those slices
// empty, so one type serves every Publication version.
type frozenPublicationResources struct {
	Assets []struct {
		Resource struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"resource"`
	} `json:"assets"`
	Drawings []struct {
		DrawingID string `json:"drawingId"`
		Version   int    `json:"version"`
		Resource  struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"resource"`
	} `json:"drawings"`
	Files []struct {
		DocumentID string `json:"documentId"`
		Version    int    `json:"version"`
		Extension  string `json:"extension"`
		Resource   struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"resource"`
	} `json:"files"`
	Boards []struct {
		DocumentID     string `json:"documentId"`
		Version        int    `json:"version"`
		DrawingID      string `json:"drawingId"`
		DrawingVersion int    `json:"drawingVersion"`
		SVG            struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"svg"`
		PNG *struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"png"`
	} `json:"boards"`
	Faqs []struct {
		Payload struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"payload"`
	} `json:"faqs"`
	Apis []struct {
		Payload struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"payload"`
	} `json:"apis"`
}

// collectExpectedResources builds the deduplicated map of archive resource
// paths to expected SHA-256 digests. Language-independent files and boards may
// appear once per target locale in the manifest while sharing one immutable
// archive entry; conflicting metadata for the same path is rejected.
func collectExpectedResources(m frozenPublicationResources) (map[string]string, bool) {
	expected := make(map[string]string, len(m.Assets)+len(m.Drawings)+len(m.Files)+len(m.Boards)*2+len(m.Faqs)+len(m.Apis))
	mediaByPath := make(map[string]string, len(expected))
	add := func(p, sha, mediaType string, allowDup bool) bool {
		if p == "" || p == "manifest.json" || p == "effective-theme.json" || !sha256Pattern.MatchString(sha) {
			return false
		}
		if prev, dup := expected[p]; dup {
			if !allowDup || prev != sha || (mediaType != "" && mediaByPath[p] != "" && mediaByPath[p] != mediaType) {
				return false
			}
			return true
		}
		expected[p] = sha
		mediaByPath[p] = mediaType
		return true
	}
	for _, a := range m.Assets {
		if !add(a.Resource.Path, a.Resource.SHA, a.Resource.MediaType, false) {
			return nil, false
		}
	}
	for _, d := range m.Drawings {
		if d.Resource.MediaType != "image/svg+xml" || d.Version < 1 ||
			d.Resource.Path != PublicationDrawingPath(d.DrawingID, int64(d.Version)) {
			return nil, false
		}
		if !add(d.Resource.Path, d.Resource.SHA, d.Resource.MediaType, true) {
			return nil, false
		}
	}
	for _, f := range m.Files {
		if f.Version < 1 || f.Resource.Path != PublicationFilePath(f.DocumentID, int64(f.Version), f.Extension) {
			return nil, false
		}
		if !add(f.Resource.Path, f.Resource.SHA, f.Resource.MediaType, true) {
			return nil, false
		}
	}
	for _, b := range m.Boards {
		if b.Version < 1 || b.DrawingVersion < 1 ||
			b.SVG.MediaType != "image/svg+xml" ||
			b.SVG.Path != PublicationDrawingPath(b.DrawingID, int64(b.DrawingVersion)) {
			return nil, false
		}
		if !add(b.SVG.Path, b.SVG.SHA, b.SVG.MediaType, true) {
			return nil, false
		}
		if b.PNG != nil {
			if b.PNG.Path != PublicationDrawingPNGPath(b.DrawingID, int64(b.DrawingVersion)) {
				return nil, false
			}
			if !add(b.PNG.Path, b.PNG.SHA, b.PNG.MediaType, true) {
				return nil, false
			}
		}
	}
	for _, f := range m.Faqs {
		if !add(f.Payload.Path, f.Payload.SHA, f.Payload.MediaType, false) {
			return nil, false
		}
	}
	for _, a := range m.Apis {
		if !add(a.Payload.Path, a.Payload.SHA, a.Payload.MediaType, false) {
			return nil, false
		}
	}
	return expected, true
}

// archiveMatchesManifest is the single admission rule shared by activation,
// rollback comparison and the public reader endpoint: the frozen archive must
// hold exactly the manifest's declared resources plus manifest.json and
// effective-theme.json, each resource digest-intact, and every drawing/file/board
// pinned to its canonical archive path.
func archiveMatchesManifest(m frozenPublicationResources, manifest, theme json.RawMessage, files map[string][]byte) bool {
	if !jsonEqual(files["manifest.json"], manifest) {
		return false
	}
	if !jsonEqual(files["effective-theme.json"], theme) {
		return false
	}
	expected, ok := collectExpectedResources(m)
	if !ok || len(files) != len(expected)+2 {
		return false
	}
	for p, sha := range expected {
		b, exists := files[p]
		if !exists || digest(string(b)) != sha {
			return false
		}
	}
	return true
}

// activationArchiveMatches is the activation/rollback entry point: it parses the
// snapshot manifest and applies archiveMatchesManifest.
func activationArchiveMatches(manifest, theme json.RawMessage, files map[string][]byte) bool {
	var m frozenPublicationResources
	if json.Unmarshal(manifest, &m) != nil {
		return false
	}
	return archiveMatchesManifest(m, manifest, theme, files)
}
